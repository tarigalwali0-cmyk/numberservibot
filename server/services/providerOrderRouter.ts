import { db, type OrderRecord, type ServiceRecord } from '../db.ts';
import {
  getProviderApiKey,
  getProviderDefinition,
  PROVIDER_REGISTRY,
  type ProviderDefinition,
} from './providerRegistry.ts';
import { fetchProviderFullCatalog } from './multiProviderCatalogService.ts';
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
  error?: string;
}

export interface ProviderSmsCheckResult {
  status: 'ok' | 'waiting' | 'cancelled' | 'error';
  code?: string;
  message?: string;
  providerName?: string;
}

export interface ProviderSmsCancelResult {
  ok: boolean;
  earlyCancel?: boolean;
  error?: string;
  providerName?: string;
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
  fetchImpl: typeof fetch
): Promise<ProviderSmsBuyResult> {
  const startedAt = Date.now();
  try {
    // 1. SMS-Activate compatible protocol (Hero-SMS, GrizzlySMS)
    if (def.protocol === 'sms-activate-compat') {
      const url = new URL(def.endpointUrl);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('action', 'getNumber');
      url.searchParams.set('service', cleanService);
      url.searchParams.set('country', cleanCountry);
      url.searchParams.set('verification', 'false');

      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      const latencyMs = Date.now() - startedAt;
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
      const errMsg = `${translateHeroSmsError(text)} — لم يتم خصم أي رصيد.`;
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
        rawResponse: text,
        errorCode: text.split(':')[0] || `HTTP_${res.status}`,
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
        ? `${err.message}`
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
      fetchImpl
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
    const dupCancel = await cancelProviderSmsActivation(def.id, res.activationId, fetchImpl);
    if (!dupCancel.ok && dupCancel.earlyCancel) {
      db.enqueueDeferredCancel({
        orderId: 0,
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
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      if (text.includes('STATUS_OK')) {
        const code = text.split(':')[1]?.trim() || text;
        const finishUrl = new URL(def.endpointUrl);
        finishUrl.searchParams.set('api_key', apiKey);
        finishUrl.searchParams.set('action', 'setStatus');
        finishUrl.searchParams.set('status', '6');
        finishUrl.searchParams.set('id', activationId);
        await fetchImpl(finishUrl, { signal: AbortSignal.timeout(10000) }).catch(() => {});
        recordProviderRouterLog({
          providerId: def.id,
          providerName: def.name,
          category: 'sms',
          action: 'sms_check',
          status: 'success',
          externalId: activationId,
          httpStatus: res.status,
          latencyMs: Date.now() - startedAt,
          rawResponse: text,
        });
        return { status: 'ok', code, providerName: def.name };
      }
      if (text.includes('STATUS_CANCEL')) return { status: 'cancelled', providerName: def.name };
      return { status: 'waiting', providerName: def.name };
    }

    if (def.protocol === '5sim-rest') {
      const safeId = encodeURIComponent(activationId);
      const res = await fetchImpl(`${def.endpointUrl}/user/check/${safeId}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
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
        await fetchImpl(`${def.endpointUrl}/user/finish/${safeId}`, {
          headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(10000),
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
      const res = await fetchImpl(`${def.endpointUrl}/sms/check`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(15000),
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
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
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
    const errMsg = err instanceof Error ? err.message : 'خطأ في الاتصال بالخدمة حالياً.';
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
 * Cancels an SMS activation directly against the exact provider that issued it.
 */
export async function cancelProviderSmsActivation(
  providerId: string,
  activationId: string,
  fetchImpl: typeof fetch = fetch
): Promise<ProviderSmsCancelResult> {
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
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      const latencyMs = Date.now() - startedAt;
      if (text.includes('ACCESS') || text.includes('NO_ACTIVATION')) {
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
        errorCode: text.split(':')[0] || `HTTP_${res.status}`,
        errorMessage: errMsg,
      });
      return { ok: false, providerName: def.name, error: errMsg };
    }

    if (def.protocol === '5sim-rest') {
      const safeId = encodeURIComponent(activationId);
      const res = await fetchImpl(`${def.endpointUrl}/user/cancel/${safeId}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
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
        });
        return { ok: true, providerName: def.name };
      }
      const errText = (await res.text().catch(() => '')).trim();
      const errMsg = `تعذر إلغاء الحجز (${errText || `HTTP ${res.status}`}).`;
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
        errorCode: `HTTP_${res.status}`,
        errorMessage: errMsg,
      });
      return { ok: false, providerName: def.name, error: errMsg };
    }

    if (def.protocol === 'smspool-rest') {
      const body = new URLSearchParams({ key: apiKey, orderid: activationId });
      const res = await fetchImpl(`${def.endpointUrl}/sms/cancel`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(15000),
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
      const errMsg = data.message || 'تعذر إلغاء الحجز حالياً.';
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
        errorCode: 'CANCEL_FAILED',
        errorMessage: errMsg,
      });
      return { ok: false, providerName: def.name, error: errMsg };
    }

    if (def.protocol === 'vaksms-rest') {
      const url = new URL(`${def.endpointUrl}/setStatus/`);
      url.searchParams.set('apiKey', apiKey);
      url.searchParams.set('status', 'end');
      url.searchParams.set('idNum', activationId);
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const data = (await res.json()) as { status?: string; error?: string };
      const latencyMs = Date.now() - startedAt;
      if (data.status === 'update' || !data.error) {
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
      const errMsg = data.error || 'تعذر إلغاء الحجز حالياً.';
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
        errorCode: String(data.error || 'CANCEL_FAILED'),
        errorMessage: errMsg,
      });
      return { ok: false, providerName: def.name, error: errMsg };
    }

    return { ok: false, providerName: def.name, error: 'نوع الخدمة غير مدعوم.' };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'تعذر الاتصال بالخدمة حالياً.';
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
        ? `${err.message}`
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
    const res = await fetchImpl(def.endpointUrl, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(15000),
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
    const errMsg = err instanceof Error ? err.message : 'تعذر فحص حالة الطلب حالياً.';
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
