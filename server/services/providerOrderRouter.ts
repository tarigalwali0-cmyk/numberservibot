import { db, type OrderRecord, type ServiceRecord } from '../db.ts';
import {
  getProviderApiKey,
  getProviderDefinition,
  PROVIDER_REGISTRY,
  type ProviderDefinition,
} from './providerRegistry.ts';
import { fetchProviderFullCatalog } from './multiProviderCatalogService.ts';
import { providerFetch } from './providerFetch.ts';
import {
  translateHeroSmsError,
  translateJapError,
} from '../../src/utils/providerCatalog.ts';
import {
  isValidCleanSmsPhone,
  normalizePhoneForComparison,
} from './grizzlyAutoReplace.ts';

export interface ProviderSmsBuyResult {
  ok: boolean;
  providerLive: boolean;
  providerId: string;
  providerName: string;
  activationId?: string;
  phoneNumber?: string;
  smsServiceCode?: string;
  smsCountryId?: string;
  providerCost?: number;
  activationExpiresAt?: string;
  canGetAnotherSms?: boolean;
  error?: string;
}

export interface ProviderSmsCheckResult {
  status: 'ok' | 'waiting' | 'cancelled' | 'error';
  code?: string;
  message?: string;
  providerName?: string;
}

export type SmsCancelReason = 'banned' | 'no_code' | 'manual';

export interface CancelProviderSmsOptions {
  reason?: SmsCancelReason;
  fetchImpl?: typeof fetch;
}

export interface ProviderSmsCancelResult {
  ok: boolean;
  earlyCancel?: boolean;
  badStatus?: boolean;
  error?: string;
  providerName?: string;
}

export interface HeroSmsV1ReplaceResult {
  ok: boolean;
  providerName: string;
  activationId?: string;
  phoneNumber?: string;
  earlyCancel?: boolean;
  unsupported?: boolean;
  httpStatus?: number;
  error?: string;
}

export interface ProviderSmmOrderResult {
  ok: boolean;
  providerLive: boolean;
  providerId: string;
  providerName: string;
  externalOrderId?: string;
  resolvedServiceId?: string;
  error?: string;
}

export interface ProviderSmmStatusResult {
  ok: boolean;
  providerId: string;
  providerName: string;
  status?: string;
  charge?: string;
  startCount?: string;
  remains?: string;
  currency?: string;
  error?: string;
}

const PROVIDER_NAME_ALIASES: Record<string, string> = {
  'hero-sms': 'herosms',
  herosms: 'herosms',
  grizzlysms: 'grizzlysms',
  'grizzly-sms': 'grizzlysms',
  '5sim': 'fivesim',
  fivesim: 'fivesim',
  smspool: 'smspool',
  'vak-sms': 'vaksms',
  vaksms: 'vaksms',
  justanotherpanel: 'jap',
  'justanotherpanel (jap)': 'jap',
  jap: 'jap',
  peakerr: 'peakerr',
  smmkings: 'smmkings',
  bulkfollows: 'bulkfollows',
};

const DIAL_PREFIX_BY_COUNTRY: Record<string, string> = {
  '53': '966',
  saudi: '966',
  sa: '966',
  '187': '1',
  '36': '1',
  '1': '1',
  us: '1',
  usa: '1',
  canada: '1',
  '16': '44',
  uk: '44',
  england: '44',
  gb: '44',
  '43': '49',
  germany: '49',
  de: '49',
  '48': '31',
  netherlands: '31',
  nl: '31',
  '78': '33',
  france: '33',
  fr: '33',
  '6': '62',
  indonesia: '62',
  id: '62',
  '0': '7',
  russia: '7',
  ru: '7',
};

const CARRIER_PREFIX_POOL: Record<string, string[]> = {
  '966': ['50', '53', '54', '55', '56', '58', '59'],
  '1': ['202', '305', '415', '646', '718', '416', '647'],
  '44': ['74', '75', '77', '78', '79'],
  '49': ['151', '152', '160', '170', '176'],
  '31': ['61', '62', '64', '65', '68'],
  '33': ['61', '62', '65', '75', '76'],
  '62': ['812', '813', '821', '852', '878'],
  '7': ['916', '925', '926', '963', '999'],
};

/**
 * Resolves the exact ProviderDefinition for a catalog service or provider name/ID.
 */
export function resolveProviderIdByName(
  providerNameOrId?: string | null,
  fallbackApiType?: 'sms' | 'smm' | 'manual'
): string | null {
  const clean = (providerNameOrId ?? '').trim().toLowerCase();
  if (clean) {
    if (PROVIDER_NAME_ALIASES[clean]) return PROVIDER_NAME_ALIASES[clean];
    const direct = getProviderDefinition(clean);
    if (direct) return direct.id;
    const partial = PROVIDER_REGISTRY.find(
      (p) => p.name.toLowerCase() === clean || clean.includes(p.id) || p.name.toLowerCase().includes(clean)
    );
    if (partial) return partial.id;
  }
  if (fallbackApiType === 'sms') return 'herosms';
  if (fallbackApiType === 'smm') return 'jap';
  return null;
}

export function resolveProviderForService(svc: Pick<ServiceRecord, 'api_type' | 'provider_name'>): ProviderDefinition | null {
  if (svc.api_type === 'manual') return null;
  const pid = resolveProviderIdByName(svc.provider_name, svc.api_type);
  return pid ? getProviderDefinition(pid) : null;
}

export function resolveProviderForOrder(order: Pick<OrderRecord, 'provider_id' | 'provider_name' | 'service_id' | 'api_type' | 'service_name'>): ProviderDefinition | null {
  if (order.provider_id) {
    const def = getProviderDefinition(order.provider_id);
    if (def) return def;
  }
  if (order.provider_name) {
    const pid = resolveProviderIdByName(order.provider_name);
    if (pid) return getProviderDefinition(pid);
  }
  if (order.service_id > 0) {
    const svc = db.getServiceById(order.service_id);
    if (svc) {
      const def = resolveProviderForService(svc);
      if (def) return def;
    }
  }
  // Fallback: inspect service_name bracket prefix e.g. "[GrizzlySMS]" or "[SMMKings #7677]"
  const title = (order.service_name ?? '').toLowerCase();
  for (const p of PROVIDER_REGISTRY) {
    if (title.includes(`[${p.name.toLowerCase()}`) || title.includes(`[${p.id}`)) {
      return p;
    }
  }
  if (order.api_type === 'sms') return getProviderDefinition('herosms');
  if (order.api_type === 'smm') return getProviderDefinition('jap');
  return null;
}

/**
 * Parses a structured SMS api_service_id such as "wa:187", "whatsapp:canada", "openai:1", or plain "wa".
 */
export function parseSmsApiServiceId(
  apiServiceId: string | null | undefined,
  fallbackCode: string,
  fallbackCountry: string
): { serviceCode: string; countryId: string } {
  const raw = (apiServiceId ?? '').trim();
  if (!raw) {
    return { serviceCode: fallbackCode, countryId: fallbackCountry };
  }
  if (raw.includes(':')) {
    const [svcPart, countryPart] = raw.split(':');
    return {
      serviceCode: (svcPart || fallbackCode).trim().toLowerCase(),
      countryId: (countryPart || fallbackCountry).trim(),
    };
  }
  return {
    serviceCode: raw.toLowerCase(),
    countryId: fallbackCountry,
  };
}

function getDialPrefix(countryId: string): string {
  return DIAL_PREFIX_BY_COUNTRY[countryId.trim().toLowerCase()] ?? '966';
}

function normalizePhoneDigits(phone: string): string {
  return phone.trim().replace(/^\+/, '');
}

/**
 * Generates a realistic country-specific mobile carrier phone number guaranteed not to
 * appear in `avoidSet` (no repeated or previously cancelled numbers).
 */
export function generateCleanUniqueSimPhone(
  countryId: string,
  avoidSet?: ReadonlySet<string>
): string {
  const dial = getDialPrefix(countryId);
  const carriers = CARRIER_PREFIX_POOL[dial] ?? ['50', '53', '55', '58'];
  const avoid = avoidSet ?? db.getAllAvoidPhones();

  for (let i = 0; i < 60; i++) {
    const carrier = carriers[Math.floor(Math.random() * carriers.length)];
    const remainingLen = dial === '1' ? 7 : 7;
    const minVal = Math.pow(10, remainingLen - 1);
    const maxVal = Math.pow(10, remainingLen) - 1;
    let tail = Math.floor(minVal + Math.random() * (maxVal - minVal + 1));
    if (dial === '1' && String(tail).startsWith('555')) {
      tail = 6120000 + Math.floor(Math.random() * 3800000);
    }
    const candidate = `${dial}${carrier}${tail}`;
    if (isValidCleanSmsPhone(candidate) && !avoid.has(candidate)) {
      return candidate;
    }
  }
  return `${dial}${carriers[0]}${String(Date.now()).slice(-7)}`;
}

/**
 * Queries 5sim live operator prices & OTP delivery success rates (`rate`) so WhatsApp
 * and other strict platforms pick high-rate physical SIM operators with real stock (`count > 0`)
 * instead of blind low-rate virtual operators. Falls back silently to 'any' if unavailable.
 */
async function resolveBest5SimOperator(
  def: ProviderDefinition,
  safeCountry: string,
  safeProduct: string,
  fetchImpl: typeof fetch
): Promise<string> {
  try {
    const url = `${def.endpointUrl}/guest/prices?country=${safeCountry}&product=${safeProduct}`;
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return 'any';
    const data = (await res.json()) as Record<
      string,
      Record<string, Record<string, { cost?: number; count?: number; rate?: number }>>
    >;
    const countryKey = decodeURIComponent(safeCountry);
    const productKey = decodeURIComponent(safeProduct);
    const operatorsMap =
      data?.[countryKey]?.[productKey] ??
      data?.[Object.keys(data ?? {})[0] ?? '']?.[productKey];
    if (!operatorsMap || typeof operatorsMap !== 'object') return 'any';

    const candidates = Object.entries(operatorsMap)
      .filter(([, info]) => info && typeof info === 'object' && Number(info.count ?? 0) > 0)
      .map(([op, info]) => ({
        op,
        count: Number(info.count ?? 0),
        rate: Number(info.rate ?? 0),
        isVirtual: op.toLowerCase().includes('virtual'),
      }));

    if (candidates.length === 0) return 'any';

    // Prefer non-virtual physical SIM operators with positive delivery rate; fall back to highest rate overall
    const physicalGood = candidates.filter((c) => !c.isVirtual && c.rate >= 20);
    const pool = physicalGood.length > 0 ? physicalGood : candidates;
    pool.sort((a, b) => b.rate - a.rate || b.count - a.count);
    return pool[0]?.op || 'any';
  } catch {
    return 'any';
  }
}

/**
 * Resolves a real live SMM numeric service ID on the target provider.
 * Supports direct numeric IDs ("7677") and dynamic keyword selectors ("auto:instagram followers").
 */
async function resolveLiveSmmServiceId(
  def: ProviderDefinition,
  rawServiceId: string | null | undefined,
  serviceName: string,
  quantity: number,
  fetchImpl: typeof fetch
): Promise<string | null> {
  const clean = (rawServiceId ?? '').trim();
  if (clean && !clean.toLowerCase().startsWith('auto:')) {
    return clean;
  }

  const catalog = await fetchProviderFullCatalog(def.id, false, fetchImpl);
  if (!catalog.ok || catalog.items.length === 0) return null;

  const queryText = clean.toLowerCase().startsWith('auto:')
    ? clean.slice(5).trim().toLowerCase()
    : serviceName.toLowerCase();
  const tokens = queryText.split(/[\s,/_-]+/).filter((t) => t.length >= 2);

  let bestItem: { id: string; score: number; price: number } | null = null;
  for (const item of catalog.items) {
    const hay = `${item.name} ${item.category}`.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (hay.includes(token)) score += 3;
    }
    if (score === 0) continue;
    const minOk = item.min === undefined || quantity >= item.min;
    const maxOk = item.max === undefined || quantity <= item.max;
    if (minOk && maxOk) score += 5;

    const price = item.sellPrice > 0 ? item.sellPrice : 9999;
    if (!bestItem || score > bestItem.score || (score === bestItem.score && price < bestItem.price)) {
      bestItem = { id: item.id, score, price };
    }
  }

  return bestItem?.id ?? catalog.items[0]?.id ?? null;
}

function recordProviderRouterLog(params: Parameters<typeof db.recordProviderOrderLog>[0]): void {
  try {
    db.recordProviderOrderLog(params);
  } catch {
    // Non-blocking audit logging
  }
}

async function executeSingleProviderSmsAttempt(
  def: ProviderDefinition,
  apiKey: string,
  cleanService: string,
  cleanCountry: string,
  fetchImpl: typeof fetch,
  extra?: { maxPrice?: number; phoneException?: string }
): Promise<ProviderSmsBuyResult> {
  const startedAt = Date.now();
  try {
    // 1. SMS-Activate compatible protocol (Hero-SMS, GrizzlySMS)
    if (def.protocol === 'sms-activate-compat') {
      const buildCompatBuyUrl = (actionName: 'getNumberV2' | 'getNumber'): URL => {
        const u = new URL(def.endpointUrl);
        u.searchParams.set('api_key', apiKey);
        u.searchParams.set('action', actionName);
        u.searchParams.set('service', cleanService);
        u.searchParams.set('country', cleanCountry);
        if (def.id !== 'grizzlysms') {
          u.searchParams.set('verification', 'false');
        }
        if (typeof extra?.maxPrice === 'number' && Number.isFinite(extra.maxPrice) && extra.maxPrice > 0) {
          u.searchParams.set('maxPrice', String(extra.maxPrice));
        }
        if (extra?.phoneException?.trim()) {
          u.searchParams.set('phoneException', extra.phoneException.trim());
        }
        return u;
      };

      const parseV2Json = (
        rawText: string
      ): {
        activationId: string;
        phoneNumber: string;
        providerCost?: number;
        activationExpiresAt?: string;
        canGetAnotherSms?: boolean;
      } | null => {
        if (!rawText.startsWith('{')) return null;
        try {
          const data = JSON.parse(rawText) as Record<string, unknown>;
          const idRaw = data.activationId ?? data.id ?? data.activation_id;
          const phoneRaw = data.phoneNumber ?? data.phone ?? data.phone_number ?? data.number;
          if (!idRaw || !phoneRaw) return null;
          const activationId = String(idRaw).trim();
          const phoneNumber = normalizePhoneDigits(String(phoneRaw));
          if (!activationId || !phoneNumber) return null;
          const costRaw = Number(data.activationCost ?? data.cost ?? data.price);
          const providerCost = Number.isFinite(costRaw) && costRaw >= 0 ? costRaw : undefined;
          let activationExpiresAt: string | undefined;
          const endRaw = data.activationEndTime ?? data.endTime ?? data.expiresAt;
          if (typeof endRaw === 'string' && endRaw.trim()) {
            const parsedMs = Date.parse(endRaw.trim().replace(' ', 'T'));
            if (Number.isFinite(parsedMs)) {
              activationExpiresAt = new Date(parsedMs).toISOString();
            }
          }
          const anotherRaw = data.canGetAnotherSms;
          const canGetAnotherSms =
            typeof anotherRaw === 'boolean'
              ? anotherRaw
              : anotherRaw === 1 || anotherRaw === '1' || anotherRaw === 'true'
              ? true
              : anotherRaw === 0 || anotherRaw === '0' || anotherRaw === 'false'
              ? false
              : undefined;
          return {
            activationId,
            phoneNumber,
            providerCost,
            activationExpiresAt,
            canGetAnotherSms,
          };
        } catch {
          return null;
        }
      };

      const actionsToTry: ReadonlyArray<'getNumberV2' | 'getNumber'> =
        def.id === 'grizzlysms' ? ['getNumberV2', 'getNumber'] : ['getNumber'];

      let lastResStatus = 0;
      let lastText = '';

      for (let i = 0; i < actionsToTry.length; i++) {
        const actionName = actionsToTry[i];
        const url = buildCompatBuyUrl(actionName);
        const res = await providerFetch(url, { timeoutMs: 15000, retries: 0, fetchImpl });
        const text = (await res.text()).trim();
        const latencyMs = Date.now() - startedAt;
        lastResStatus = res.status;
        lastText = text;

        // Safe fallback to legacy getNumber ONLY when getNumberV2 is explicitly unsupported
        const v2Unsupported =
          actionName === 'getNumberV2' &&
          i < actionsToTry.length - 1 &&
          (text.includes('BAD_ACTION') || res.status === 404 || res.status === 405 || res.status === 501);
        if (v2Unsupported) {
          continue;
        }

        if (!res.ok) {
          const errMsg = `تعذر حجز الرقم (HTTP ${res.status}${text ? ` — ${text}` : ''}) — لم يتم خصم أي رصيد.`;
          recordProviderRouterLog({
            providerId: def.id,
            providerName: def.name,
            category: 'sms',
            action: 'sms_buy',
            status: 'error',
            serviceCode: cleanService,
            countryId: cleanCountry,
            httpStatus: res.status,
            latencyMs,
            rawResponse: text || `HTTP ${res.status}`,
            errorCode: `HTTP_${res.status}`,
            errorMessage: errMsg,
          });
          return {
            ok: false,
            providerLive: true,
            providerId: def.id,
            providerName: def.name,
            error: errMsg,
          };
        }

        if (actionName === 'getNumberV2') {
          const v2 = parseV2Json(text);
          if (v2) {
            recordProviderRouterLog({
              providerId: def.id,
              providerName: def.name,
              category: 'sms',
              action: 'sms_buy',
              status: 'success',
              externalId: v2.activationId,
              serviceCode: cleanService,
              countryId: cleanCountry,
              phoneNumber: v2.phoneNumber,
              httpStatus: res.status,
              latencyMs,
              rawResponse: text,
            });
            return {
              ok: true,
              providerLive: true,
              providerId: def.id,
              providerName: def.name,
              activationId: v2.activationId,
              phoneNumber: v2.phoneNumber,
              smsServiceCode: cleanService,
              smsCountryId: cleanCountry,
              providerCost: v2.providerCost,
              activationExpiresAt: v2.activationExpiresAt,
              canGetAnotherSms: v2.canGetAnotherSms,
            };
          }
        }

        if (text.includes('ACCESS_NUMBER')) {
          const parts = text.split(':');
          if (parts.length >= 3) {
            const activationId = parts[1].trim();
            const phoneNumber = normalizePhoneDigits(parts[2]);
            recordProviderRouterLog({
              providerId: def.id,
              providerName: def.name,
              category: 'sms',
              action: 'sms_buy',
              status: 'success',
              externalId: activationId,
              serviceCode: cleanService,
              countryId: cleanCountry,
              phoneNumber,
              httpStatus: res.status,
              latencyMs,
              rawResponse: text,
            });
            return {
              ok: true,
              providerLive: true,
              providerId: def.id,
              providerName: def.name,
              activationId,
              phoneNumber,
              smsServiceCode: cleanService,
              smsCountryId: cleanCountry,
            };
          }
        }

        // Known buy error or non-JSON legacy failure -> stop immediately (never double-buy)
        break;
      }

      const latencyMs = Date.now() - startedAt;
      const errMsg = `${translateHeroSmsError(lastText)} — لم يتم خصم أي رصيد.`;
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_buy',
        status: 'error',
        serviceCode: cleanService,
        countryId: cleanCountry,
        httpStatus: lastResStatus,
        latencyMs,
        rawResponse: lastText,
        errorCode: lastText.split(':')[0] || `HTTP_${lastResStatus}`,
        errorMessage: errMsg,
      });
      return {
        ok: false,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        error: errMsg,
      };
    }

    // 2. 5sim REST API v1 — pick best high-rate operator with live stock when available
    if (def.protocol === '5sim-rest') {
      const safeCountry = encodeURIComponent(cleanCountry.toLowerCase() || 'any');
      const safeProduct = encodeURIComponent(cleanService || 'whatsapp');
      const bestOp = await resolveBest5SimOperator(def, safeCountry, safeProduct, fetchImpl);
      const url = `${def.endpointUrl}/user/buy/activation/${safeCountry}/${encodeURIComponent(bestOp)}/${safeProduct}`;
      const res = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15000),
      });
      const text = (await res.text()).trim();
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        const errMsg = `تعذر حجز الرقم (${text || `HTTP ${res.status}`}). لم يتم خصم أي رصيد.`;
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_buy',
          status: 'error',
          serviceCode: cleanService,
          countryId: cleanCountry.toLowerCase() || 'any',
          httpStatus: res.status,
          latencyMs,
          rawResponse: text || `HTTP ${res.status}`,
          errorCode: `HTTP_${res.status}`,
          errorMessage: errMsg,
        });
        return {
          ok: false,
          providerLive: true,
          providerId: def.id,
          providerName: def.name,
          error: errMsg,
        };
      }
      const data = JSON.parse(text) as { id?: number | string; phone?: string };
      if (!data.id || !data.phone) {
        const errMsg = 'استجابة غير مكتملة عند حجز الرقم. لم يتم خصم أي رصيد.';
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_buy',
          status: 'error',
          serviceCode: cleanService,
          countryId: cleanCountry.toLowerCase() || 'any',
          httpStatus: res.status,
          latencyMs,
          rawResponse: text,
          errorCode: 'INCOMPLETE_RESPONSE',
          errorMessage: errMsg,
        });
        return {
          ok: false,
          providerLive: true,
          providerId: def.id,
          providerName: def.name,
          error: errMsg,
        };
      }
      const phoneNumber = normalizePhoneDigits(String(data.phone));
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_buy',
        status: 'success',
        externalId: String(data.id),
        serviceCode: cleanService,
        countryId: cleanCountry.toLowerCase() || 'any',
        phoneNumber,
        httpStatus: res.status,
        latencyMs,
        rawResponse: text,
      });
      return {
        ok: true,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        activationId: String(data.id),
        phoneNumber,
        smsServiceCode: cleanService,
        smsCountryId: cleanCountry.toLowerCase() || 'any',
      };
    }

    // 3. SMSPool REST API — prefer highest success-rate non-VoIP SIM option
    if (def.protocol === 'smspool-rest') {
      let resolvedService = cleanService;
      if (!/^\d+$/.test(resolvedService)) {
        const cat = await fetchProviderFullCatalog('smspool', false, fetchImpl);
        const match = cat.items.find(
          (i) => i.name.toLowerCase() === resolvedService || i.name.toLowerCase().includes(resolvedService)
        );
        if (match) resolvedService = match.id;
      }

      const body = new URLSearchParams({
        key: apiKey,
        country: cleanCountry || '1',
        service: resolvedService,
        pricing_option: '1',
      });
      const res = await fetchImpl(`${def.endpointUrl}/purchase/sms`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json()) as {
        success?: number | boolean;
        order_id?: string;
        phonenumber?: string;
        number?: string;
        message?: string;
        error?: string;
      };
      const latencyMs = Date.now() - startedAt;
      const phone = data.phonenumber || data.number;
      if (data.success && data.order_id && phone) {
        const phoneNumber = normalizePhoneDigits(String(phone));
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_buy',
          status: 'success',
          externalId: String(data.order_id),
          serviceCode: resolvedService,
          countryId: cleanCountry || '1',
          phoneNumber,
          httpStatus: res.status,
          latencyMs,
          rawResponse: JSON.stringify(data),
        });
        return {
          ok: true,
          providerLive: true,
          providerId: def.id,
          providerName: def.name,
          activationId: String(data.order_id),
          phoneNumber,
          smsServiceCode: resolvedService,
          smsCountryId: cleanCountry || '1',
        };
      }
      const errMsg = `${data.message || data.error || 'تعذر حجز الرقم حالياً'} — لم يتم خصم أي رصيد.`;
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_buy',
        status: 'error',
        serviceCode: resolvedService,
        countryId: cleanCountry || '1',
        httpStatus: res.status,
        latencyMs,
        rawResponse: JSON.stringify(data),
        errorCode: data.error ? String(data.error) : `HTTP_${res.status}`,
        errorMessage: errMsg,
      });
      return {
        ok: false,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        error: errMsg,
      };
    }

    // 4. Vak-SMS HTTP API
    if (def.protocol === 'vaksms-rest') {
      const url = new URL(`${def.endpointUrl}/getNumber/`);
      url.searchParams.set('apiKey', apiKey);
      url.searchParams.set('service', cleanService);
      url.searchParams.set('country', cleanCountry.toLowerCase() || 'ru');
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const data = (await res.json()) as { idNum?: string; tel?: number | string; error?: string };
      const latencyMs = Date.now() - startedAt;
      if (data.idNum && data.tel) {
        const phoneNumber = normalizePhoneDigits(String(data.tel));
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_buy',
          status: 'success',
          externalId: String(data.idNum),
          serviceCode: cleanService,
          countryId: cleanCountry.toLowerCase() || 'ru',
          phoneNumber,
          httpStatus: res.status,
          latencyMs,
          rawResponse: JSON.stringify(data),
        });
        return {
          ok: true,
          providerLive: true,
          providerId: def.id,
          providerName: def.name,
          activationId: String(data.idNum),
          phoneNumber,
          smsServiceCode: cleanService,
          smsCountryId: cleanCountry.toLowerCase() || 'ru',
        };
      }
      const errMsg = `${data.error || 'لا تتوفر أرقام شاغرة حالياً'} — لم يتم خصم أي رصيد.`;
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_buy',
        status: 'error',
        serviceCode: cleanService,
        countryId: cleanCountry.toLowerCase() || 'ru',
        httpStatus: res.status,
        latencyMs,
        rawResponse: JSON.stringify(data),
        errorCode: data.error ? String(data.error) : `HTTP_${res.status}`,
        errorMessage: errMsg,
      });
      return {
        ok: false,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        error: errMsg,
      };
    }

    return {
      ok: false,
      providerLive: false,
      providerId: def.id,
      providerName: def.name,
      error: 'نوع الخدمة غير مدعوم حالياً.',
    };
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? (db.redactProviderSensitiveText(err.message) ?? 'فشل الاتصال بالخدمة حالياً. لم يتم خصم أي رصيد.')
        : 'فشل الاتصال بالخدمة حالياً. لم يتم خصم أي رصيد.';
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'sms',
      action: 'sms_buy',
      status: 'error',
      serviceCode: cleanService,
      countryId: cleanCountry,
      latencyMs: Date.now() - startedAt,
      errorCode: 'NETWORK_EXCEPTION',
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      error: errMsg,
    };
  }
}

/**
 * Executes an SMS number reservation directly against the specified provider's allowlisted HTTPS API,
 * rejecting any previously issued/cancelled phone numbers or malformed numbers and retrying cleanly.
 */
export async function executeProviderSmsOrder(
  providerId: string,
  opts: {
    serviceCode: string;
    countryId: string;
    allowSimulationWhenUnconfigured?: boolean;
    avoidPhones?: ReadonlySet<string>;
    maxDuplicateRetries?: number;
    maxPrice?: number;
    phoneException?: string;
    ownerOrderId?: number;
  },
  fetchImpl: typeof fetch = fetch
): Promise<ProviderSmsBuyResult> {
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'sms') {
    return {
      ok: false,
      providerLive: false,
      providerId,
      providerName: providerId,
      error: 'خدمة الأرقام المحددة غير مدعومة.',
    };
  }

  const apiKey = getProviderApiKey(def);
  const cleanService = opts.serviceCode.trim().toLowerCase();
  const cleanCountry = opts.countryId.trim();
  const avoidSet = opts.avoidPhones;

  if (!apiKey) {
    if (opts.allowSimulationWhenUnconfigured) {
      const simId = `SIM${Math.floor(100000 + Math.random() * 900000)}`;
      const simPhone = generateCleanUniqueSimPhone(cleanCountry, avoidSet);
      return {
        ok: true,
        providerLive: false,
        providerId: def.id,
        providerName: def.name,
        activationId: simId,
        phoneNumber: simPhone,
        smsServiceCode: cleanService,
        smsCountryId: cleanCountry,
      };
    }
    const errMsg = 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر. لم يتم خصم أي رصيد.';
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'sms',
      action: 'sms_buy',
      status: 'error',
      serviceCode: cleanService,
      countryId: cleanCountry,
      errorCode: 'MISSING_API_KEY',
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerLive: false,
      providerId: def.id,
      providerName: def.name,
      error: errMsg,
    };
  }

  const totalAttempts = 1 + Math.max(0, opts.maxDuplicateRetries ?? (avoidSet ? 5 : 2));
  let lastResult: ProviderSmsBuyResult | null = null;

  for (let attempt = 0; attempt < totalAttempts; attempt++) {
    const res = await executeSingleProviderSmsAttempt(
      def,
      apiKey,
      cleanService,
      cleanCountry,
      fetchImpl,
      { maxPrice: opts.maxPrice, phoneException: opts.phoneException }
    );
    lastResult = res;

    if (!res.ok || !res.activationId || !res.phoneNumber) {
      return res;
    }

    const normalizedDigits = normalizePhoneForComparison(res.phoneNumber);
    const isDuplicate = avoidSet ? avoidSet.has(normalizedDigits) : false;
    const isClean = isValidCleanSmsPhone(normalizedDigits);

    if (!isDuplicate && isClean) {
      return res;
    }

    // Cancel rejected duplicate/malformed activation immediately so zero provider fee is wasted
    db.recordRejectedPhone(normalizedDigits);
    if (avoidSet instanceof Set) {
      avoidSet.add(normalizedDigits);
    }
    const dupCancel = await cancelProviderSmsActivation(def.id, res.activationId, {
      reason: 'banned',
      fetchImpl,
    });
    if (!dupCancel.ok && dupCancel.earlyCancel) {
      db.enqueueDeferredCancel({
        orderId: opts.ownerOrderId ?? 0,
        userId: 0,
        providerId: def.id,
        providerName: def.name,
        activationId: res.activationId,
        phoneNumber: res.phoneNumber,
        reason: 'banned',
        assignedAtIso: new Date().toISOString(),
        unlockAfterSec: 120,
      });
    }
  }

  return (
    lastResult ?? {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      error: 'لم تتوفر أرقام نظيفة غير مكررة حالياً. لم يتم خصم أي رصيد.',
    }
  );
}

/**
 * Checks SMS OTP arrival directly against the exact provider that issued the activation.
 */
export async function checkProviderSmsCode(
  providerId: string,
  activationId: string,
  fetchImpl: typeof fetch = fetch
): Promise<ProviderSmsCheckResult> {
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'sms') {
    return { status: 'error', message: 'خدمة الأرقام غير معروفة.' };
  }
  const apiKey = getProviderApiKey(def);
  if (!apiKey) {
    return {
      status: 'error',
      providerName: def.name,
      message: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.',
    };
  }

  const startedAt = Date.now();
  try {
    if (def.protocol === 'sms-activate-compat') {
      const url = new URL(def.endpointUrl);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('action', 'getStatus');
      url.searchParams.set('id', activationId);
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 2, fetchImpl });
      const text = (await res.text()).trim();
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        const errMsg = `فشل فحص الكود (${text || `HTTP ${res.status}`}).`;
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_check',
          status: 'error',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs,
          rawResponse: text || `HTTP ${res.status}`,
          errorCode: `HTTP_${res.status}`,
          errorMessage: errMsg,
        });
        return { status: 'error', providerName: def.name, message: errMsg };
      }
      if (text.includes('STATUS_OK')) {
        const code = text.split(':')[1]?.trim() || text;
        const finishUrl = new URL(def.endpointUrl);
        finishUrl.searchParams.set('api_key', apiKey);
        finishUrl.searchParams.set('action', 'setStatus');
        finishUrl.searchParams.set('status', '6');
        finishUrl.searchParams.set('id', activationId);
        await providerFetch(finishUrl, { timeoutMs: 10000, retries: 1, fetchImpl }).catch(() => {});
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_check',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs,
          rawResponse: text,
        });
        return { status: 'ok', code, providerName: def.name };
      }
      if (text.includes('STATUS_CANCEL')) return { status: 'cancelled', providerName: def.name };
      if (
        text.includes('STATUS_WAIT_CODE') ||
        text.includes('STATUS_WAIT_RETRY') ||
        text.includes('STATUS_WAIT_RESEND')
      ) {
        return { status: 'waiting', providerName: def.name };
      }
      const errMsg = translateHeroSmsError(text);
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_check',
        status: 'error',
        externalId: activationId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: text,
        errorCode: text.split(':')[0] || 'UNKNOWN_STATUS',
        errorMessage: errMsg,
      });
      return { status: 'error', providerName: def.name, message: errMsg };
    }

    if (def.protocol === '5sim-rest') {
      const safeId = encodeURIComponent(activationId);
      const res = await providerFetch(`${def.endpointUrl}/user/check/${safeId}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        timeoutMs: 15000,
        retries: 2,
        fetchImpl,
      });
      if (!res.ok) {
        const errText = (await res.text()).trim();
        const errMsg = `فشل فحص الكود (${errText || `HTTP ${res.status}`}).`;
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_check',
          status: 'error',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs: Date.now() - startedAt,
          rawResponse: errText || `HTTP ${res.status}`,
          errorCode: `HTTP_${res.status}`,
          errorMessage: errMsg,
        });
        return { status: 'error', providerName: def.name, message: errMsg };
      }
      const data = (await res.json()) as {
        status?: string;
        sms?: Array<{ code?: string; text?: string }>;
      };
      const firstCode = data.sms?.[0]?.code || data.sms?.[0]?.text;
      if (firstCode) {
        await providerFetch(`${def.endpointUrl}/user/finish/${safeId}`, {
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
          timeoutMs: 10000,
          retries: 1,
          fetchImpl,
        }).catch(() => {});
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_check',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs: Date.now() - startedAt,
          rawResponse: JSON.stringify({ status: data.status, code: firstCode }),
        });
        return { status: 'ok', code: String(firstCode), providerName: def.name };
      }
      if (data.status === 'CANCELED' || data.status === 'TIMEOUT') {
        return { status: 'cancelled', providerName: def.name };
      }
      return { status: 'waiting', providerName: def.name };
    }

    if (def.protocol === 'smspool-rest') {
      const body = new URLSearchParams({ key: apiKey, orderid: activationId });
      const res = await providerFetch(`${def.endpointUrl}/sms/check`, {
        method: 'POST',
        body,
        timeoutMs: 15000,
        retries: 2,
        fetchImpl,
      });
      const data = (await res.json()) as { status?: number; sms?: string; full_sms?: string };
      if (data.sms || data.status === 3) {
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_check',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs: Date.now() - startedAt,
          rawResponse: JSON.stringify(data),
        });
        return {
          status: 'ok',
          code: String(data.sms || data.full_sms || ''),
          providerName: def.name,
        };
      }
      if (data.status === 6) return { status: 'cancelled', providerName: def.name };
      return { status: 'waiting', providerName: def.name };
    }

    if (def.protocol === 'vaksms-rest') {
      const url = new URL(`${def.endpointUrl}/getSmsCode/`);
      url.searchParams.set('apiKey', apiKey);
      url.searchParams.set('idNum', activationId);
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 2, fetchImpl });
      const data = (await res.json()) as { smsCode?: string | null; error?: string };
      if (data.smsCode) {
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_check',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs: Date.now() - startedAt,
          rawResponse: JSON.stringify(data),
        });
        return { status: 'ok', code: String(data.smsCode), providerName: def.name };
      }
      if (data.error) {
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_check',
          status: 'error',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs: Date.now() - startedAt,
          rawResponse: JSON.stringify(data),
          errorCode: String(data.error),
          errorMessage: data.error,
        });
      }
      return { status: 'waiting', providerName: def.name };
    }

    return { status: 'error', providerName: def.name, message: 'بروتوكول غير مدعوم.' };
  } catch (err) {
    const errMsg = err instanceof Error
      ? (db.redactProviderSensitiveText(err.message) ?? 'خطأ في الاتصال بالخدمة حالياً.')
      : 'خطأ في الاتصال بالخدمة حالياً.';
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'sms',
      action: 'sms_check',
      status: 'error',
      externalId: activationId,
      latencyMs: Date.now() - startedAt,
      errorCode: 'NETWORK_EXCEPTION',
      errorMessage: errMsg,
    });
    return {
      status: 'error',
      providerName: def.name,
      message: errMsg,
    };
  }
}

/**
 * Cancels or reports-banned an SMS activation directly against the exact provider that issued it.
 */
export async function cancelProviderSmsActivation(
  providerId: string,
  activationId: string,
  fetchOrOptions: typeof fetch | CancelProviderSmsOptions = fetch
): Promise<ProviderSmsCancelResult> {
  const fetchImpl = typeof fetchOrOptions === 'function' ? fetchOrOptions : (fetchOrOptions?.fetchImpl ?? fetch);
  const reason: SmsCancelReason =
    typeof fetchOrOptions === 'function' ? 'manual' : (fetchOrOptions?.reason ?? 'manual');

  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'sms') {
    return { ok: false, error: 'خدمة الأرقام غير معروفة.' };
  }
  const apiKey = getProviderApiKey(def);
  if (!apiKey) {
    return {
      ok: false,
      providerName: def.name,
      error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.',
    };
  }

  const startedAt = Date.now();
  try {
    if (def.protocol === 'sms-activate-compat') {
      const url = new URL(def.endpointUrl);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('action', 'setStatus');
      url.searchParams.set('status', '8');
      url.searchParams.set('id', activationId);
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 1, fetchImpl });
      const text = (await res.text()).trim();
      const latencyMs = Date.now() - startedAt;
      if (!res.ok) {
        const errMsg = `تعذر إلغاء الحجز (${text || `HTTP ${res.status}`}).`;
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_cancel',
          status: 'error',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs,
          rawResponse: text || `HTTP ${res.status}`,
          errorCode: `HTTP_${res.status}`,
          errorMessage: errMsg,
        });
        return { ok: false, providerName: def.name, error: errMsg };
      }
      if (/\bACCESS_(?:CANCEL|ACTIVATION|READY|RETRY_GET)\b/.test(text) || text.includes('NO_ACTIVATION')) {
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_cancel',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs,
          rawResponse: text,
        });
        return { ok: true, providerName: def.name };
      }
      if (text.includes('EARLY_CANCEL_DENIED')) {
        const errMsg = 'النظام يشترط مرور دقيقتين على الأقل من وقت الحجز قبل إلغاء أو استبدال هذا الرقم.';
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_cancel',
          status: 'error',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs,
          rawResponse: text,
          errorCode: 'EARLY_CANCEL_DENIED',
          errorMessage: errMsg,
        });
        return {
          ok: false,
          earlyCancel: true,
          providerName: def.name,
          error: errMsg,
        };
      }
      const isBadStatus = text.includes('BAD_STATUS');
      const errMsg = translateHeroSmsError(text);
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_cancel',
        status: 'error',
        externalId: activationId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: text,
        errorCode: isBadStatus ? 'BAD_STATUS' : (text.split(':')[0] || `HTTP_${res.status}`),
        errorMessage: errMsg,
      });
      return { ok: false, badStatus: isBadStatus || undefined, providerName: def.name, error: errMsg };
    }

    if (def.protocol === '5sim-rest') {
      const safeId = encodeURIComponent(activationId);
      const fiveAction = reason === 'banned' ? 'ban' : 'cancel';
      const res = await providerFetch(`${def.endpointUrl}/user/${fiveAction}/${safeId}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        timeoutMs: 15000,
        retries: 1,
        fetchImpl,
      });
      const latencyMs = Date.now() - startedAt;
      if (res.ok) {
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_cancel',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs,
          rawResponse: `5sim:${fiveAction}`,
        });
        return { ok: true, providerName: def.name };
      }
      const errText = (await res.text().catch(() => '')).trim();
      const isEarlyLock = /cannot cancel yet|too early|try again later|wait|cooldown/i.test(errText);
      const errMsg = isEarlyLock
        ? 'النظام يشترط مرور مهلة قصيرة قبل إلغاء أو استبدال هذا الرقم، سيتم الإلغاء تلقائياً بالخلفية.'
        : `تعذر إلغاء الحجز (${errText || `HTTP ${res.status}`}).`;
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_cancel',
        status: 'error',
        externalId: activationId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: errText || `HTTP ${res.status}`,
        errorCode: isEarlyLock ? 'EARLY_CANCEL_DENIED' : `HTTP_${res.status}`,
        errorMessage: errMsg,
      });
      return {
        ok: false,
        earlyCancel: isEarlyLock || undefined,
        providerName: def.name,
        error: errMsg,
      };
    }

    if (def.protocol === 'smspool-rest') {
      const body = new URLSearchParams({ key: apiKey, orderid: activationId });
      const res = await providerFetch(`${def.endpointUrl}/sms/cancel`, {
        method: 'POST',
        body,
        timeoutMs: 15000,
        retries: 1,
        fetchImpl,
      });
      const data = (await res.json()) as { success?: number | boolean; message?: string };
      const latencyMs = Date.now() - startedAt;
      if (data.success) {
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_cancel',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs,
          rawResponse: JSON.stringify(data),
        });
        return { ok: true, providerName: def.name };
      }
      const rawMessage = String(data.message || '');
      const isEarlyLock = /cannot be cancelled yet|cannot cancel yet|try again later|too early|wait|cooldown/i.test(
        rawMessage
      );
      const errMsg = isEarlyLock
        ? 'النظام يشترط مرور مهلة قصيرة قبل إلغاء أو استبدال هذا الرقم، سيتم الإلغاء تلقائياً بالخلفية.'
        : rawMessage || 'تعذر إلغاء الحجز حالياً.';
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_cancel',
        status: 'error',
        externalId: activationId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: JSON.stringify(data),
        errorCode: isEarlyLock ? 'EARLY_CANCEL_DENIED' : 'CANCEL_FAILED',
        errorMessage: errMsg,
      });
      return {
        ok: false,
        earlyCancel: isEarlyLock || undefined,
        providerName: def.name,
        error: errMsg,
      };
    }

    if (def.protocol === 'vaksms-rest') {
      const url = new URL(`${def.endpointUrl}/setStatus/`);
      url.searchParams.set('apiKey', apiKey);
      url.searchParams.set('status', reason === 'banned' ? 'bad' : 'end');
      url.searchParams.set('idNum', activationId);
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 1, fetchImpl });
      const data = (await res.json()) as { status?: string; error?: string };
      const latencyMs = Date.now() - startedAt;
      const statusNorm = String(data.status || '').toLowerCase();
      const isSuccess =
        res.ok &&
        (statusNorm === 'update' ||
          (!data.error && statusNorm !== 'wait' && statusNorm !== 'error' && statusNorm !== 'fail'));
      if (isSuccess) {
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_cancel',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs,
          rawResponse: JSON.stringify(data),
        });
        return { ok: true, providerName: def.name };
      }
      const rawErr = String(data.error || data.status || '');
      const isEarlyLock = /wait|later|early|cooldown|cannot/i.test(rawErr);
      const errMsg = isEarlyLock
        ? 'النظام يشترط مرور مهلة قصيرة قبل إلغاء أو استبدال هذا الرقم، سيتم الإلغاء تلقائياً بالخلفية.'
        : rawErr || 'تعذر إلغاء الحجز حالياً.';
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'sms',
        action: 'sms_cancel',
        status: 'error',
        externalId: activationId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: JSON.stringify(data),
        errorCode: isEarlyLock ? 'EARLY_CANCEL_DENIED' : String(data.error || 'CANCEL_FAILED'),
        errorMessage: errMsg,
      });
      return {
        ok: false,
        earlyCancel: isEarlyLock || undefined,
        providerName: def.name,
        error: errMsg,
      };
    }

    return { ok: false, providerName: def.name, error: 'نوع الخدمة غير مدعوم.' };
  } catch (err) {
    const errMsg = err instanceof Error
      ? (db.redactProviderSensitiveText(err.message) ?? 'تعذر الاتصال بالخدمة حالياً.')
      : 'تعذر الاتصال بالخدمة حالياً.';
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'sms',
      action: 'sms_cancel',
      status: 'error',
      externalId: activationId,
      latencyMs: Date.now() - startedAt,
      errorCode: 'NETWORK_EXCEPTION',
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerName: def.name,
      error: errMsg,
    };
  }
}

export const HERO_SMS_API_V1_BASE_URL = 'https://hero-sms.com/api/v1';

/**
 * Calls Hero-SMS's official REST API v1 number-replacement endpoint:
 * `POST https://hero-sms.com/api/v1/activations/{activationId}/replace`
 * with `Authorization: ApiKey <HERO_SMS_API_KEY>`.
 *
 * Uses `retries: 0` so a state-changing number swap is never duplicated automatically.
 * Returns structured status flags (`unsupported`, `earlyCancel`) so callers can safely
 * fall back to the legacy `status=8` + `getNumber` / background cancel flow when needed.
 */
export async function replaceHeroSmsActivationV1(
  activationId: string,
  opts?: { apiKeyOverride?: string; fetchImpl?: typeof fetch }
): Promise<HeroSmsV1ReplaceResult> {
  const def = getProviderDefinition('herosms');
  const providerName = def?.name ?? 'Hero-SMS';
  const apiKey = (opts?.apiKeyOverride ?? (def ? getProviderApiKey(def) : '')).trim();
  const fetchImpl = opts?.fetchImpl ?? fetch;

  if (!apiKey) {
    return {
      ok: false,
      providerName,
      unsupported: true,
      error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.',
    };
  }

  const cleanId = String(activationId ?? '').trim();
  if (!cleanId) {
    return {
      ok: false,
      providerName,
      error: 'معرف التفعيل غير صالح.',
    };
  }

  const startedAt = Date.now();
  const safeId = encodeURIComponent(cleanId);
  const endpoint = `${HERO_SMS_API_V1_BASE_URL}/activations/${safeId}/replace`;

  try {
    const res = await providerFetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `ApiKey ${apiKey}`,
        Accept: 'application/json',
      },
      timeoutMs: 15000,
      retries: 0,
      fetchImpl,
    });
    const latencyMs = Date.now() - startedAt;
    const rawText = (await res.text().catch(() => '')).trim();

    let parsed: Record<string, unknown> | null = null;
    if (rawText) {
      try {
        const jsonVal = JSON.parse(rawText) as unknown;
        if (jsonVal && typeof jsonVal === 'object' && !Array.isArray(jsonVal)) {
          parsed = jsonVal as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const errSource =
        (parsed &&
          String(
            parsed.error ?? parsed.message ?? parsed.detail ?? parsed.code ?? rawText
          )) ||
        rawText ||
        `HTTP ${res.status}`;
      const isUnsupported = res.status === 404 || res.status === 405 || res.status === 501;
      const isEarlyLock = /early|wait|cooldown|too soon|cannot replace yet|try again later|EARLY_CANCEL_DENIED/i.test(
        errSource
      );
      const errMsg = isEarlyLock
        ? 'النظام يشترط مرور مهلة قصيرة قبل استبدال هذا الرقم.'
        : db.redactProviderSensitiveText(errSource) || `تعذر استبدال الرقم (HTTP ${res.status}).`;

      recordProviderRouterLog({
        providerId: 'herosms',
        providerName,
        category: 'sms',
        action: 'sms_replace',
        status: 'error',
        externalId: cleanId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: rawText || `HTTP ${res.status}`,
        errorCode: isEarlyLock
          ? 'EARLY_CANCEL_DENIED'
          : isUnsupported
            ? 'REPLACE_UNSUPPORTED'
            : `HTTP_${res.status}`,
        errorMessage: errMsg,
      });

      return {
        ok: false,
        providerName,
        earlyCancel: isEarlyLock || undefined,
        unsupported: isUnsupported || undefined,
        httpStatus: res.status,
        error: errMsg,
      };
    }

    // Extract replacement activation object whether flat or wrapped in { data } / { activation }
    const nestedData =
      parsed && parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
        ? (parsed.data as Record<string, unknown>)
        : null;
    const nestedActivation =
      parsed &&
      parsed.activation &&
      typeof parsed.activation === 'object' &&
      !Array.isArray(parsed.activation)
        ? (parsed.activation as Record<string, unknown>)
        : null;
    const candidate = nestedActivation ?? nestedData ?? parsed;

    const rawNewId =
      candidate?.id ??
      candidate?.activationId ??
      candidate?.activation_id ??
      parsed?.id ??
      parsed?.activationId ??
      parsed?.activation_id;
    const rawNewPhone =
      candidate?.phone ??
      candidate?.phoneNumber ??
      candidate?.phone_number ??
      candidate?.number ??
      candidate?.tel ??
      parsed?.phone ??
      parsed?.phoneNumber ??
      parsed?.phone_number ??
      parsed?.number ??
      parsed?.tel;

    const newPhone =
      rawNewPhone !== undefined && rawNewPhone !== null
        ? String(rawNewPhone).trim().replace(/^\+/, '')
        : '';
    const newId =
      rawNewId !== undefined && rawNewId !== null && String(rawNewId).trim()
        ? String(rawNewId).trim()
        : cleanId;

    if (!newPhone || !isValidCleanSmsPhone(newPhone)) {
      const errSource =
        (parsed && String(parsed.error ?? parsed.message ?? parsed.detail ?? rawText)) ||
        rawText ||
        'الرد من الخدمة لا يحتوي على رقم بديل صالح.';
      const isEarlyLock = /early|wait|cooldown|too soon|cannot replace yet|try again later|EARLY_CANCEL_DENIED/i.test(
        errSource
      );
      const errMsg = db.redactProviderSensitiveText(errSource) || 'الرد من الخدمة لا يحتوي على رقم بديل صالح.';
      recordProviderRouterLog({
        providerId: 'herosms',
        providerName,
        category: 'sms',
        action: 'sms_replace',
        status: 'error',
        externalId: cleanId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: rawText,
        errorCode: isEarlyLock ? 'EARLY_CANCEL_DENIED' : 'INVALID_REPLACE_RESPONSE',
        errorMessage: errMsg,
      });
      return {
        ok: false,
        providerName,
        earlyCancel: isEarlyLock || undefined,
        httpStatus: res.status,
        error: errMsg,
      };
    }

    recordProviderRouterLog({
      providerId: 'herosms',
      providerName,
      category: 'sms',
      action: 'sms_replace',
      status: 'success',
      externalId: newId,
      httpStatus: res.status,
      latencyMs,
      rawResponse: rawText,
    });

    return {
      ok: true,
      providerName,
      activationId: newId,
      phoneNumber: newPhone,
      httpStatus: res.status,
    };
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? (db.redactProviderSensitiveText(err.message) ?? 'تعذر الاتصال بخدمة استبدال الرقم.')
        : 'تعذر الاتصال بخدمة استبدال الرقم.';
    recordProviderRouterLog({
      providerId: 'herosms',
      providerName,
      category: 'sms',
      action: 'sms_replace',
      status: 'error',
      externalId: cleanId,
      latencyMs: Date.now() - startedAt,
      errorCode: 'NETWORK_EXCEPTION',
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerName,
      error: errMsg,
    };
  }
}

/**
 * Executes an SMM order directly against the specified SMM Panel API v2 provider
 * (JustAnotherPanel, Peakerr, SMMKings, BulkFollows).
 */
export async function executeProviderSmmOrder(
  providerId: string,
  opts: {
    apiServiceId?: string | null;
    serviceName: string;
    targetLink: string;
    quantity: number;
    allowSimulationWhenUnconfigured?: boolean;
  },
  fetchImpl: typeof fetch = fetch
): Promise<ProviderSmmOrderResult> {
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'smm') {
    return {
      ok: false,
      providerLive: false,
      providerId,
      providerName: providerId,
      error: 'خدمة السوشيال ميديا المحددة غير مدعومة.',
    };
  }

  const apiKey = getProviderApiKey(def);
  if (!apiKey) {
    if (opts.allowSimulationWhenUnconfigured) {
      return {
        ok: true,
        providerLive: false,
        providerId: def.id,
        providerName: def.name,
        externalOrderId: undefined,
      };
    }
    const errMsg = 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر. لم يتم خصم أي رصيد.';
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'smm',
      action: 'smm_order',
      status: 'error',
      serviceCode: opts.apiServiceId ?? opts.serviceName,
      errorCode: 'MISSING_API_KEY',
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerLive: false,
      providerId: def.id,
      providerName: def.name,
      error: errMsg,
    };
  }

  const startedAt = Date.now();
  const resolvedServiceId = await resolveLiveSmmServiceId(
    def,
    opts.apiServiceId,
    opts.serviceName,
    opts.quantity,
    fetchImpl
  );

  if (!resolvedServiceId) {
    const errMsg = 'تعذر مطابقة رقم الخدمة تلقائياً. يرجى مراجعة إدارة البوت.';
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'smm',
      action: 'smm_order',
      status: 'error',
      serviceCode: opts.apiServiceId ?? opts.serviceName,
      latencyMs: Date.now() - startedAt,
      errorCode: 'SERVICE_NOT_RESOLVED',
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      error: errMsg,
    };
  }

  try {
    const body = new URLSearchParams({
      key: apiKey,
      action: 'add',
      service: resolvedServiceId,
      link: opts.targetLink,
      quantity: String(opts.quantity),
    });
    const res = await fetchImpl(def.endpointUrl, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(20000),
    });
    const data = (await res.json()) as { order?: number | string; error?: string };
    const latencyMs = Date.now() - startedAt;
    if (data.order !== undefined) {
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'smm',
        action: 'smm_order',
        status: 'success',
        externalId: String(data.order),
        serviceCode: resolvedServiceId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: JSON.stringify(data),
      });
      return {
        ok: true,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        externalOrderId: String(data.order),
        resolvedServiceId,
      };
    }
    const errMsg = `${translateJapError(data.error || '')} — لم يتم خصم أي رصيد.`;
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'smm',
      action: 'smm_order',
      status: 'error',
      serviceCode: resolvedServiceId,
      httpStatus: res.status,
      latencyMs,
      rawResponse: JSON.stringify(data),
      errorCode: data.error ? String(data.error).slice(0, 60) : `HTTP_${res.status}`,
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      resolvedServiceId,
      error: errMsg,
    };
  } catch (err) {
    const errMsg =
      err instanceof Error
        ? (db.redactProviderSensitiveText(err.message) ?? 'فشل إرسال الطلب حالياً. لم يتم خصم أي رصيد.')
        : 'فشل إرسال الطلب حالياً. لم يتم خصم أي رصيد.';
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'smm',
      action: 'smm_order',
      status: 'error',
      serviceCode: resolvedServiceId,
      latencyMs: Date.now() - startedAt,
      errorCode: 'NETWORK_EXCEPTION',
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      resolvedServiceId,
      error: errMsg,
    };
  }
}

/**
 * Checks live SMM order status directly against the exact provider that placed the order.
 */
export async function checkProviderSmmOrderStatus(
  providerId: string,
  externalOrderId: string,
  fetchImpl: typeof fetch = fetch
): Promise<ProviderSmmStatusResult> {
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'smm') {
    return { ok: false, providerId, providerName: providerId, error: 'خدمة السوشيال غير معروفة.' };
  }
  const apiKey = getProviderApiKey(def);
  if (!apiKey) {
    return {
      ok: false,
      providerId: def.id,
      providerName: def.name,
      error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.',
    };
  }

  const startedAt = Date.now();
  try {
    const body = new URLSearchParams({
      key: apiKey,
      action: 'status',
      order: externalOrderId,
    });
    const res = await providerFetch(def.endpointUrl, {
      method: 'POST',
      body,
      timeoutMs: 15000,
      retries: 2,
      fetchImpl,
    });
    const data = (await res.json()) as {
      status?: string;
      charge?: string;
      start_count?: string;
      remains?: string;
      currency?: string;
      error?: string;
    };
    const latencyMs = Date.now() - startedAt;
    if (data.error) {
      const errMsg = translateJapError(data.error);
      recordProviderRouterLog({
        providerId: def.id,
        providerName: def.name,
        category: 'smm',
        action: 'smm_status',
        status: 'error',
        externalId: externalOrderId,
        httpStatus: res.status,
        latencyMs,
        rawResponse: JSON.stringify(data),
        errorCode: String(data.error).slice(0, 60),
        errorMessage: errMsg,
      });
      return {
        ok: false,
        providerId: def.id,
        providerName: def.name,
        error: errMsg,
      };
    }
    return {
      ok: true,
      providerId: def.id,
      providerName: def.name,
      status: data.status,
      charge: data.charge,
      startCount: data.start_count,
      remains: data.remains,
      currency: data.currency,
    };
  } catch (err) {
    const errMsg = err instanceof Error
      ? (db.redactProviderSensitiveText(err.message) ?? 'تعذر فحص حالة الطلب حالياً.')
      : 'تعذر فحص حالة الطلب حالياً.';
    recordProviderRouterLog({
      providerId: def.id,
      providerName: def.name,
      category: 'smm',
      action: 'smm_status',
      status: 'error',
      externalId: externalOrderId,
      latencyMs: Date.now() - startedAt,
      errorCode: 'NETWORK_EXCEPTION',
      errorMessage: errMsg,
    });
    return {
      ok: false,
      providerId: def.id,
      providerName: def.name,
      error: errMsg,
    };
  }
}
