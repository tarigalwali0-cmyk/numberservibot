import { db } from '../db.ts';
import {
  getProviderApiKey,
  getProviderDefinition,
  isProviderConfigured,
  PROVIDER_REGISTRY,
  type ProviderDefinition,
  type ProviderProtocol,
} from './providerRegistry.ts';
import {
  cancelProviderSmsActivation,
  checkProviderSmsCode,
  executeProviderSmsOrder,
  type ProviderSmsBuyResult,
  type SmsCancelReason,
} from './providerOrderRouter.ts';
import { roundUsdPrecision } from '../../shared/currencies.ts';

export type SmsButtonRowWidth = 'full' | 'half';

export interface SmsEndpointMapping {
  id: string;
  buttonLabel: string;
  providerId: string;
  providerName: string;
  endpointUrl: string;
  protocol: ProviderProtocol;
  country_id: string;
  countryName: string;
  service_id: string;
  serviceName: string;
  priceUsd: number;
  rowWidth: SmsButtonRowWidth;
  commandCallback: string;
  isActive: boolean;
  createdAt: string;
}

export interface CreateSmsEndpointMappingInput {
  buttonLabel: string;
  providerId: string;
  endpointUrl?: string;
  country_id: string;
  countryName?: string;
  service_id: string;
  serviceName?: string;
  priceUsd?: number;
  rowWidth?: SmsButtonRowWidth;
  isActive?: boolean;
}

export interface PurchaseNumberParams {
  providerId: string;
  country_id: string;
  service_id: string;
  endpointUrl?: string;
  maxPrice?: number;
  phoneException?: string;
  operator?: string;
}

export interface ParameterizedRequestPreview {
  providerId: string;
  providerName: string;
  protocol: ProviderProtocol;
  method: 'GET' | 'POST';
  endpointUrl: string;
  queryParams: Record<string, string>;
  bodyParams: Record<string, string>;
  country_id: string;
  service_id: string;
  apiKeyConfigured: boolean;
  envVar: string;
}

export interface ISmsProviderClient {
  purchaseNumber(params: PurchaseNumberParams): Promise<ProviderSmsBuyResult>;
  getSmsCode(params: {
    providerId: string;
    activation_id: string;
  }): Promise<{ ok: boolean; status: 'waiting' | 'received' | 'cancelled' | 'error'; code?: string; error?: string }>;
  cancelActivation(params: {
    providerId: string;
    activation_id: string;
  }): Promise<{ ok: boolean; earlyCancel?: boolean; error?: string }>;
  replaceNumber?(params: {
    providerId: string;
    activation_id: string;
    country_id: string;
    service_id: string;
  }): Promise<{
    ok: boolean;
    status: 'replaced' | 'code_already_arrived' | 'early_cancel_denied' | 'error';
    code?: string;
    activationId?: string;
    phoneNumber?: string;
    providerName?: string;
    error?: string;
  }>;
  buildPurchaseRequestPreview(params: PurchaseNumberParams): ParameterizedRequestPreview;
}

const MAPPINGS_SETTING_KEY = 'sms_endpoint_mappings_json';
const SAFE_PARAM_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\])/i;

const SMS_ALLOWLISTED_PROVIDERS = PROVIDER_REGISTRY.filter((p) => p.category === 'sms');

const DEFAULT_SMS_MAPPINGS: SmsEndpointMapping[] = [
  {
    id: 'map_grizzly_wa_sa',
    buttonLabel: '🇸🇦 WhatsApp Saudi Arabia (GrizzlySMS)',
    providerId: 'grizzlysms',
    providerName: 'GrizzlySMS',
    endpointUrl: 'https://api.grizzlysms.com/stubs/handler_api.php',
    protocol: 'sms-activate-compat',
    country_id: '53',
    countryName: 'Saudi Arabia',
    service_id: 'wa',
    serviceName: 'WhatsApp',
    priceUsd: 1.5,
    rowWidth: 'full',
    commandCallback: 'buy_sms:grizzlysms:wa:53',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'map_hero_wa_us',
    buttonLabel: '🇺🇸 WhatsApp USA (Hero-SMS)',
    providerId: 'herosms',
    providerName: 'Hero-SMS',
    endpointUrl: 'https://hero-sms.com/stubs/handler_api.php',
    protocol: 'sms-activate-compat',
    country_id: '187',
    countryName: 'United States',
    service_id: 'wa',
    serviceName: 'WhatsApp',
    priceUsd: 0.5,
    rowWidth: 'half',
    commandCallback: 'buy_sms:herosms:wa:187',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'map_smspool_tg_uk',
    buttonLabel: '🇬🇧 Telegram UK (SMSPool)',
    providerId: 'smspool',
    providerName: 'SMSPool',
    endpointUrl: 'https://api.smspool.net',
    protocol: 'smspool-rest',
    country_id: '16',
    countryName: 'United Kingdom',
    service_id: 'tg',
    serviceName: 'Telegram',
    priceUsd: 1.15,
    rowWidth: 'half',
    commandCallback: 'buy_sms:smspool:tg:16',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

export function validateSmsParameterId(value: string, fieldName: 'country_id' | 'service_id'): string {
  const clean = String(value ?? '').trim();
  if (!SAFE_PARAM_RE.test(clean)) {
    throw new Error(
      `Invalid ${fieldName}: must be 1–32 alphanumeric, underscore, or dash characters.`
    );
  }
  return clean;
}

/**
 * Validates that an SMS API endpoint URL uses HTTPS, is not a loopback/private host,
 * and matches one of the allowlisted SMS provider hosts to prevent SSRF.
 */
export function validateAllowlistedSmsEndpoint(
  endpointUrl: string,
  providerId?: string
): { url: string; provider: ProviderDefinition } {
  const trimmed = String(endpointUrl ?? '').trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid SMS API endpoint URL format.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('SMS API endpoint must use HTTPS.');
  }
  if (PRIVATE_HOST_RE.test(parsed.hostname)) {
    throw new Error('Private or loopback endpoint hosts are not permitted.');
  }

  const normalizedHost = parsed.hostname.toLowerCase();
  const matchedProvider = providerId
    ? getProviderDefinition(providerId)
    : SMS_ALLOWLISTED_PROVIDERS.find((p) => {
        const allowHost = new URL(p.endpointUrl).hostname.toLowerCase();
        return allowHost === normalizedHost;
      });

  if (!matchedProvider || matchedProvider.category !== 'sms') {
    throw new Error(`Unknown or non-SMS provider "${providerId || normalizedHost}".`);
  }

  const allowedHost = new URL(matchedProvider.endpointUrl).hostname.toLowerCase();
  if (normalizedHost !== allowedHost) {
    throw new Error(
      `Endpoint host "${normalizedHost}" does not match allowlisted host "${allowedHost}" for ${matchedProvider.name}.`
    );
  }

  return { url: parsed.toString(), provider: matchedProvider };
}

export function buildSmsBuyCallback(
  providerId: string,
  service_id: string,
  country_id: string
): string {
  const cb = `buy_sms:${providerId.trim().toLowerCase()}:${service_id.trim()}:${country_id.trim()}`;
  if (new TextEncoder().encode(cb).length > 64) {
    throw new Error('Telegram callback_data exceeds the 64-byte limit.');
  }
  return cb;
}

export function listAllowlistedSmsProviders() {
  return SMS_ALLOWLISTED_PROVIDERS.map((p) => ({
    id: p.id,
    name: p.name,
    protocol: p.protocol,
    protocolLabel: p.protocolLabel,
    endpointUrl: p.endpointUrl,
    envVar: p.envVar,
    configured: isProviderConfigured(p),
  }));
}

export function listSmsEndpointMappings(): SmsEndpointMapping[] {
  const raw = db.getSetting(MAPPINGS_SETTING_KEY, '').trim();
  if (!raw) {
    return DEFAULT_SMS_MAPPINGS.map((m) => ({ ...m }));
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_SMS_MAPPINGS.map((m) => ({ ...m }));
    return parsed as SmsEndpointMapping[];
  } catch {
    return DEFAULT_SMS_MAPPINGS.map((m) => ({ ...m }));
  }
}

function saveSmsEndpointMappings(mappings: SmsEndpointMapping[]): void {
  db.setSetting(MAPPINGS_SETTING_KEY, JSON.stringify(mappings));
}

export function createSmsEndpointMapping(input: CreateSmsEndpointMappingInput): SmsEndpointMapping {
  const provider = getProviderDefinition(input.providerId);
  if (!provider || provider.category !== 'sms') {
    throw new Error(`Unsupported SMS provider "${input.providerId}".`);
  }
  const targetEndpoint = input.endpointUrl?.trim() || provider.endpointUrl;
  const { url } = validateAllowlistedSmsEndpoint(targetEndpoint, provider.id);

  const country_id = validateSmsParameterId(input.country_id, 'country_id');
  const service_id = validateSmsParameterId(input.service_id, 'service_id');
  const buttonLabel = String(input.buttonLabel ?? '').trim();
  if (!buttonLabel || buttonLabel.length > 64) {
    throw new Error('Button label is required and must be 64 characters or fewer.');
  }

  const priceUsd = Number.isFinite(Number(input.priceUsd))
    ? Math.max(0.00001, roundUsdPrecision(Number(input.priceUsd)))
    : 1.0;

  const commandCallback = buildSmsBuyCallback(provider.id, service_id, country_id);
  const existing = listSmsEndpointMappings();
  const id = `map_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const record: SmsEndpointMapping = {
    id,
    buttonLabel,
    providerId: provider.id,
    providerName: provider.name,
    endpointUrl: url,
    protocol: provider.protocol,
    country_id,
    countryName: input.countryName?.trim() || `Country #${country_id}`,
    service_id,
    serviceName: input.serviceName?.trim() || service_id.toUpperCase(),
    priceUsd,
    rowWidth: input.rowWidth === 'half' ? 'half' : 'full',
    commandCallback,
    isActive: input.isActive !== false,
    createdAt: new Date().toISOString(),
  };

  saveSmsEndpointMappings([record, ...existing]);
  return record;
}

export function updateSmsEndpointMapping(
  id: string,
  patch: Partial<CreateSmsEndpointMappingInput>
): SmsEndpointMapping | null {
  const existing = listSmsEndpointMappings();
  const idx = existing.findIndex((m) => m.id === id);
  if (idx === -1) return null;

  const current = existing[idx];
  const nextProviderId = patch.providerId ?? current.providerId;
  const provider = getProviderDefinition(nextProviderId);
  if (!provider || provider.category !== 'sms') {
    throw new Error(`Unsupported SMS provider "${nextProviderId}".`);
  }

  const nextEndpointRaw =
    patch.endpointUrl !== undefined
      ? patch.endpointUrl
      : patch.providerId && patch.providerId !== current.providerId
      ? provider.endpointUrl
      : current.endpointUrl;
  const { url } = validateAllowlistedSmsEndpoint(nextEndpointRaw, provider.id);

  const country_id =
    patch.country_id !== undefined
      ? validateSmsParameterId(patch.country_id, 'country_id')
      : current.country_id;
  const service_id =
    patch.service_id !== undefined
      ? validateSmsParameterId(patch.service_id, 'service_id')
      : current.service_id;

  const buttonLabel =
    patch.buttonLabel !== undefined ? patch.buttonLabel.trim() : current.buttonLabel;
  if (!buttonLabel || buttonLabel.length > 64) {
    throw new Error('Button label is required and must be 64 characters or fewer.');
  }

  const priceUsd =
    patch.priceUsd !== undefined && Number.isFinite(Number(patch.priceUsd))
      ? Math.max(0.00001, roundUsdPrecision(Number(patch.priceUsd)))
      : current.priceUsd;

  const updated: SmsEndpointMapping = {
    ...current,
    buttonLabel,
    providerId: provider.id,
    providerName: provider.name,
    endpointUrl: url,
    protocol: provider.protocol,
    country_id,
    countryName: patch.countryName !== undefined ? patch.countryName.trim() : current.countryName,
    service_id,
    serviceName: patch.serviceName !== undefined ? patch.serviceName.trim() : current.serviceName,
    priceUsd,
    rowWidth: patch.rowWidth === 'half' || patch.rowWidth === 'full' ? patch.rowWidth : current.rowWidth,
    commandCallback: buildSmsBuyCallback(provider.id, service_id, country_id),
    isActive: patch.isActive !== undefined ? Boolean(patch.isActive) : current.isActive,
  };

  existing[idx] = updated;
  saveSmsEndpointMappings(existing);
  return updated;
}

export function deleteSmsEndpointMapping(id: string): boolean {
  const existing = listSmsEndpointMappings();
  const next = existing.filter((m) => m.id !== id);
  if (next.length === existing.length) return false;
  saveSmsEndpointMappings(next);
  return true;
}

export function setAllSmsEndpointMappingsActive(isActive: boolean): SmsEndpointMapping[] {
  const existing = listSmsEndpointMappings();
  const next = existing.map((m) => ({ ...m, isActive: Boolean(isActive) }));
  saveSmsEndpointMappings(next);
  return next;
}

export function findSmsMappingByParams(
  service_id: string,
  country_id: string,
  providerId?: string
): SmsEndpointMapping | null {
  const cleanSvc = service_id.trim().toLowerCase();
  const cleanCountry = country_id.trim().toLowerCase();
  const cleanProv = providerId?.trim().toLowerCase();
  const mappings = listSmsEndpointMappings();
  return (
    mappings.find(
      (m) =>
        m.isActive &&
        m.service_id.toLowerCase() === cleanSvc &&
        m.country_id.toLowerCase() === cleanCountry &&
        (!cleanProv || m.providerId.toLowerCase() === cleanProv)
    ) ?? null
  );
}

/**
 * Abstraction layer for external SMS provider API requests.
 * All purchase operations are strictly parameterized by `country_id` and `service_id`,
 * validated against allowlisted HTTPS provider endpoints, with keys kept server-side.
 */
export class SmsProviderService implements ISmsProviderClient {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  buildPurchaseRequestPreview(params: PurchaseNumberParams): ParameterizedRequestPreview {
    const provider = getProviderDefinition(params.providerId);
    if (!provider || provider.category !== 'sms') {
      throw new Error(`Unsupported SMS provider "${params.providerId}".`);
    }
    const country_id = validateSmsParameterId(params.country_id, 'country_id');
    const service_id = validateSmsParameterId(params.service_id, 'service_id');
    const { url } = validateAllowlistedSmsEndpoint(
      params.endpointUrl || provider.endpointUrl,
      provider.id
    );
    const configured = Boolean(getProviderApiKey(provider));

    if (provider.protocol === 'sms-activate-compat') {
      return {
        providerId: provider.id,
        providerName: provider.name,
        protocol: provider.protocol,
        method: 'GET',
        endpointUrl: url,
        queryParams: {
          api_key: configured ? '***SERVER_ENV***' : '<MISSING_API_KEY>',
          action: 'getNumber',
          service: service_id,
          country: country_id,
          ...(params.maxPrice ? { maxPrice: String(params.maxPrice) } : {}),
          ...(params.phoneException?.trim() ? { phoneException: params.phoneException.trim() } : {}),
        },
        bodyParams: {},
        country_id,
        service_id,
        apiKeyConfigured: configured,
        envVar: provider.envVar,
      };
    }

    if (provider.protocol === 'smspool-rest') {
      return {
        providerId: provider.id,
        providerName: provider.name,
        protocol: provider.protocol,
        method: 'POST',
        endpointUrl: `${url.replace(/\/+$/, '')}/purchase/sms`,
        queryParams: {},
        bodyParams: {
          key: configured ? '***SERVER_ENV***' : '<MISSING_API_KEY>',
          country: country_id,
          service: service_id,
        },
        country_id,
        service_id,
        apiKeyConfigured: configured,
        envVar: provider.envVar,
      };
    }

    if (provider.protocol === '5sim-rest') {
      const op = params.operator || 'any';
      return {
        providerId: provider.id,
        providerName: provider.name,
        protocol: provider.protocol,
        method: 'GET',
        endpointUrl: `${url.replace(/\/+$/, '')}/user/buy/activation/${encodeURIComponent(
          country_id
        )}/${encodeURIComponent(op)}/${encodeURIComponent(service_id)}`,
        queryParams: {},
        bodyParams: {},
        country_id,
        service_id,
        apiKeyConfigured: configured,
        envVar: provider.envVar,
      };
    }

    // Vak-SMS REST
    return {
      providerId: provider.id,
      providerName: provider.name,
      protocol: provider.protocol,
      method: 'GET',
      endpointUrl: `${url.replace(/\/+$/, '')}/getNumber/`,
      queryParams: {
        apiKey: configured ? '***SERVER_ENV***' : '<MISSING_API_KEY>',
        service: service_id,
        country: country_id,
      },
      bodyParams: {},
      country_id,
      service_id,
      apiKeyConfigured: configured,
      envVar: provider.envVar,
    };
  }

  async purchaseNumber(params: PurchaseNumberParams): Promise<ProviderSmsBuyResult> {
    const provider = getProviderDefinition(params.providerId);
    if (!provider || provider.category !== 'sms') {
      return {
        ok: false,
        providerLive: false,
        providerId: params.providerId,
        providerName: params.providerId,
        error: `Unsupported SMS provider "${params.providerId}".`,
      };
    }

    const country_id = validateSmsParameterId(params.country_id, 'country_id');
    const service_id = validateSmsParameterId(params.service_id, 'service_id');
    if (params.endpointUrl) {
      validateAllowlistedSmsEndpoint(params.endpointUrl, provider.id);
    }

    return executeProviderSmsOrder(
      provider.id,
      {
        serviceCode: service_id,
        countryId: country_id,
        allowSimulationWhenUnconfigured: false,
        avoidPhones: db.getAllAvoidPhones(),
        maxDuplicateRetries: 5,
        maxPrice: params.maxPrice,
        phoneException: params.phoneException,
      },
      this.fetchImpl
    );
  }

  async getSmsCode(params: {
    providerId: string;
    activation_id: string;
  }): Promise<{ ok: boolean; status: 'waiting' | 'received' | 'cancelled' | 'error'; code?: string; error?: string }> {
    const provider = getProviderDefinition(params.providerId);
    if (!provider || provider.category !== 'sms') {
      return { ok: false, status: 'error', error: `Unsupported SMS provider "${params.providerId}".` };
    }
    const res = await checkProviderSmsCode(provider.id, params.activation_id.trim(), this.fetchImpl);
    if (res.status === 'ok') {
      return { ok: true, status: 'received', code: res.code };
    }
    return {
      ok: res.status === 'waiting',
      status: res.status,
      code: res.code,
      error: res.message,
    };
  }

  async cancelActivation(params: { providerId: string; activation_id: string; reason?: SmsCancelReason }) {
    const provider = getProviderDefinition(params.providerId);
    if (!provider || provider.category !== 'sms') {
      return { ok: false, error: `Unsupported SMS provider "${params.providerId}".` };
    }
    const res = await cancelProviderSmsActivation(provider.id, params.activation_id.trim(), {
      reason: params.reason ?? 'manual',
      fetchImpl: this.fetchImpl,
    });
    return { ok: res.ok, earlyCancel: res.earlyCancel, error: res.error };
  }

  /**
   * Zero-fee replacement helper for direct Telegraf controller activations:
   * 1. Checks if OTP arrived first.
   * 2. Cancels old activation (status=8 on GrizzlySMS) BEFORE purchasing a replacement.
   * 3. Purchases a fresh non-repeated number only after confirmed free cancellation.
   */
  async replaceNumber(params: {
    providerId: string;
    activation_id: string;
    country_id: string;
    service_id: string;
    reason?: SmsCancelReason;
  }) {
    const provider = getProviderDefinition(params.providerId);
    if (!provider || provider.category !== 'sms') {
      return {
        ok: false,
        status: 'error' as const,
        error: `Unsupported SMS provider "${params.providerId}".`,
      };
    }

    const country_id = validateSmsParameterId(params.country_id, 'country_id');
    const service_id = validateSmsParameterId(params.service_id, 'service_id');
    const cleanActId = params.activation_id.trim();

    const check = await checkProviderSmsCode(provider.id, cleanActId, this.fetchImpl);
    if (check.status === 'ok' && check.code) {
      return {
        ok: true,
        status: 'code_already_arrived' as const,
        code: check.code,
        providerName: provider.name,
      };
    }

    const cancelRes = await cancelProviderSmsActivation(provider.id, cleanActId, {
      reason: params.reason ?? 'banned',
      fetchImpl: this.fetchImpl,
    });
    if (!cancelRes.ok) {
      return {
        ok: false,
        status: cancelRes.earlyCancel ? ('early_cancel_denied' as const) : ('error' as const),
        providerName: provider.name,
        error: cancelRes.error,
      };
    }

    const fresh = await executeProviderSmsOrder(
      provider.id,
      {
        serviceCode: service_id,
        countryId: country_id,
        allowSimulationWhenUnconfigured: false,
        avoidPhones: db.getAllAvoidPhones(),
        maxDuplicateRetries: 5,
      },
      this.fetchImpl
    );
    if (!fresh.ok || !fresh.activationId || !fresh.phoneNumber) {
      return {
        ok: false,
        status: 'error' as const,
        providerName: provider.name,
        error: fresh.error || 'Old number cancelled at $0 fee, but no replacement stock is available.',
      };
    }

    return {
      ok: true,
      status: 'replaced' as const,
      activationId: fresh.activationId,
      phoneNumber: fresh.phoneNumber,
      providerName: provider.name,
    };
  }
}

export const smsProviderService = new SmsProviderService();
