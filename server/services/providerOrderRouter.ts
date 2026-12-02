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
  return DIAL_PREFIX_BY_COUNTRY[countryId.trim().toLowerCase()] ?? '1';
}

function normalizePhoneDigits(phone: string): string {
  return phone.trim().replace(/^\+/, '');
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

/**
 * Executes an SMS number reservation directly against the specified provider's allowlisted HTTPS API.
 */
export async function executeProviderSmsOrder(
  providerId: string,
  opts: {
    serviceCode: string;
    countryId: string;
    allowSimulationWhenUnconfigured?: boolean;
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
      error: 'مزود الأرقام المحدد غير مدعوم.',
    };
  }

  const apiKey = getProviderApiKey(def);
  const cleanService = opts.serviceCode.trim().toLowerCase();
  const cleanCountry = opts.countryId.trim();

  if (!apiKey) {
    if (opts.allowSimulationWhenUnconfigured) {
      const simId = `SIM${Math.floor(100000 + Math.random() * 900000)}`;
      const dial = getDialPrefix(cleanCountry);
      const simPhone = `${dial}${Math.floor(2000000000 + Math.random() * 7000000000)}`;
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
    return {
      ok: false,
      providerLive: false,
      providerId: def.id,
      providerName: def.name,
      error: `مفتاح مزود ${def.name} (${def.envVar}) غير مضبوط في إعدادات السيرفر (Secrets). لم يتم خصم أي رصيد.`,
    };
  }

  try {
    // 1. SMS-Activate compatible protocol (Hero-SMS, GrizzlySMS)
    if (def.protocol === 'sms-activate-compat') {
      const url = new URL(def.endpointUrl);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('action', 'getNumber');
      url.searchParams.set('service', cleanService);
      url.searchParams.set('country', cleanCountry);

      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      if (text.includes('ACCESS_NUMBER')) {
        const parts = text.split(':');
        if (parts.length >= 3) {
          return {
            ok: true,
            providerLive: true,
            providerId: def.id,
            providerName: def.name,
            activationId: parts[1].trim(),
            phoneNumber: normalizePhoneDigits(parts[2]),
            smsServiceCode: cleanService,
            smsCountryId: cleanCountry,
          };
        }
      }
      return {
        ok: false,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        error: `${translateHeroSmsError(text)} (${def.name}) — لم يتم خصم أي رصيد.`,
      };
    }

    // 2. 5sim REST API v1
    if (def.protocol === '5sim-rest') {
      const safeCountry = encodeURIComponent(cleanCountry.toLowerCase() || 'any');
      const safeProduct = encodeURIComponent(cleanService || 'whatsapp');
      const url = `${def.endpointUrl}/user/buy/activation/${safeCountry}/any/${safeProduct}`;
      const res = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15000),
      });
      const text = (await res.text()).trim();
      if (!res.ok) {
        return {
          ok: false,
          providerLive: true,
          providerId: def.id,
          providerName: def.name,
          error: `تعذر حجز الرقم من 5sim (${text || `HTTP ${res.status}`}). لم يتم خصم أي رصيد.`,
        };
      }
      const data = JSON.parse(text) as { id?: number | string; phone?: string };
      if (!data.id || !data.phone) {
        return {
          ok: false,
          providerLive: true,
          providerId: def.id,
          providerName: def.name,
          error: 'استجابة غير مكتملة من 5sim عند حجز الرقم. لم يتم خصم أي رصيد.',
        };
      }
      return {
        ok: true,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        activationId: String(data.id),
        phoneNumber: normalizePhoneDigits(String(data.phone)),
        smsServiceCode: cleanService,
        smsCountryId: cleanCountry.toLowerCase() || 'any',
      };
    }

    // 3. SMSPool REST API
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
      const phone = data.phonenumber || data.number;
      if (data.success && data.order_id && phone) {
        return {
          ok: true,
          providerLive: true,
          providerId: def.id,
          providerName: def.name,
          activationId: String(data.order_id),
          phoneNumber: normalizePhoneDigits(String(phone)),
          smsServiceCode: resolvedService,
          smsCountryId: cleanCountry || '1',
        };
      }
      return {
        ok: false,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        error: `${data.message || data.error || 'تعذر حجز الرقم من SMSPool'} — لم يتم خصم أي رصيد.`,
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
      if (data.idNum && data.tel) {
        return {
          ok: true,
          providerLive: true,
          providerId: def.id,
          providerName: def.name,
          activationId: String(data.idNum),
          phoneNumber: normalizePhoneDigits(String(data.tel)),
          smsServiceCode: cleanService,
          smsCountryId: cleanCountry.toLowerCase() || 'ru',
        };
      }
      return {
        ok: false,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        error: `${data.error || 'لا تتوفر أرقام شاغرة حالياً في Vak-SMS'} — لم يتم خصم أي رصيد.`,
      };
    }

    return {
      ok: false,
      providerLive: false,
      providerId: def.id,
      providerName: def.name,
      error: `بروتوكول مزود ${def.name} غير مدعوم.`,
    };
  } catch (err) {
    return {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      error:
        err instanceof Error
          ? `${err.message} (${def.name})`
          : `فشل الاتصال بـ ${def.name}. لم يتم خصم أي رصيد.`,
    };
  }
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
    return { status: 'error', message: 'مزود الأرقام غير معروف.' };
  }
  const apiKey = getProviderApiKey(def);
  if (!apiKey) {
    return {
      status: 'error',
      providerName: def.name,
      message: `مفتاح ${def.envVar} غير مضبوط في السيرفر.`,
    };
  }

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
        // Mark activation finished (status=6)
        const finishUrl = new URL(def.endpointUrl);
        finishUrl.searchParams.set('api_key', apiKey);
        finishUrl.searchParams.set('action', 'setStatus');
        finishUrl.searchParams.set('status', '6');
        finishUrl.searchParams.set('id', activationId);
        await fetchImpl(finishUrl, { signal: AbortSignal.timeout(10000) }).catch(() => {});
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
        return { status: 'ok', code: String(data.smsCode), providerName: def.name };
      }
      return { status: 'waiting', providerName: def.name };
    }

    return { status: 'error', providerName: def.name, message: 'بروتوكول غير مدعوم.' };
  } catch (err) {
    return {
      status: 'error',
      providerName: def.name,
      message: err instanceof Error ? err.message : `خطأ في الاتصال بمزود ${def.name}.`,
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
    return { ok: false, error: 'مزود الأرقام غير معروف.' };
  }
  const apiKey = getProviderApiKey(def);
  if (!apiKey) {
    return {
      ok: false,
      providerName: def.name,
      error: `مفتاح ${def.envVar} غير مضبوط في السيرفر.`,
    };
  }

  try {
    if (def.protocol === 'sms-activate-compat') {
      const url = new URL(def.endpointUrl);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('action', 'setStatus');
      url.searchParams.set('status', '8');
      url.searchParams.set('id', activationId);
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      if (text.includes('ACCESS') || text.includes('NO_ACTIVATION')) {
        return { ok: true, providerName: def.name };
      }
      if (text.includes('EARLY_CANCEL_DENIED')) {
        return {
          ok: false,
          earlyCancel: true,
          providerName: def.name,
          error: `مزود ${def.name} يشترط مرور دقيقتين على الأقل من وقت الحجز قبل إلغاء أو استبدال هذا الرقم.`,
        };
      }
      return { ok: false, providerName: def.name, error: translateHeroSmsError(text) };
    }

    if (def.protocol === '5sim-rest') {
      const safeId = encodeURIComponent(activationId);
      const res = await fetchImpl(`${def.endpointUrl}/user/cancel/${safeId}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) return { ok: true, providerName: def.name };
      return { ok: false, providerName: def.name, error: `تعذر إلغاء الحجز لدى 5sim (HTTP ${res.status}).` };
    }

    if (def.protocol === 'smspool-rest') {
      const body = new URLSearchParams({ key: apiKey, orderid: activationId });
      const res = await fetchImpl(`${def.endpointUrl}/sms/cancel`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json()) as { success?: number | boolean; message?: string };
      if (data.success) return { ok: true, providerName: def.name };
      return { ok: false, providerName: def.name, error: data.message || 'تعذر إلغاء الحجز لدى SMSPool.' };
    }

    if (def.protocol === 'vaksms-rest') {
      const url = new URL(`${def.endpointUrl}/setStatus/`);
      url.searchParams.set('apiKey', apiKey);
      url.searchParams.set('status', 'end');
      url.searchParams.set('idNum', activationId);
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const data = (await res.json()) as { status?: string; error?: string };
      if (data.status === 'update' || !data.error) return { ok: true, providerName: def.name };
      return { ok: false, providerName: def.name, error: data.error || 'تعذر إلغاء الحجز لدى Vak-SMS.' };
    }

    return { ok: false, providerName: def.name, error: 'بروتوكول مزود غير مدعوم.' };
  } catch (err) {
    return {
      ok: false,
      providerName: def.name,
      error: err instanceof Error ? err.message : `تعذر الاتصال بـ ${def.name}.`,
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
      error: 'مزود السوشيال ميديا المحدد غير مدعوم.',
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
    return {
      ok: false,
      providerLive: false,
      providerId: def.id,
      providerName: def.name,
      error: `مفتاح مزود ${def.name} (${def.envVar}) غير مضبوط في إعدادات السيرفر (Secrets). لم يتم خصم أي رصيد.`,
    };
  }

  const resolvedServiceId = await resolveLiveSmmServiceId(
    def,
    opts.apiServiceId,
    opts.serviceName,
    opts.quantity,
    fetchImpl
  );

  if (!resolvedServiceId) {
    return {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      error: `تعذر مطابقة رقم الخدمة (API Service ID) في موقع ${def.name}. يرجى مراجعة ربط الخدمة.`,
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
    if (data.order !== undefined) {
      return {
        ok: true,
        providerLive: true,
        providerId: def.id,
        providerName: def.name,
        externalOrderId: String(data.order),
        resolvedServiceId,
      };
    }
    return {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      resolvedServiceId,
      error: `${translateJapError(data.error || '')} (${def.name}) — لم يتم خصم أي رصيد.`,
    };
  } catch (err) {
    return {
      ok: false,
      providerLive: true,
      providerId: def.id,
      providerName: def.name,
      resolvedServiceId,
      error:
        err instanceof Error
          ? `${err.message} (${def.name})`
          : `فشل إرسال الطلب إلى ${def.name}. لم يتم خصم أي رصيد.`,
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
    return { ok: false, providerId, providerName: providerId, error: 'مزود السوشيال غير معروف.' };
  }
  const apiKey = getProviderApiKey(def);
  if (!apiKey) {
    return {
      ok: false,
      providerId: def.id,
      providerName: def.name,
      error: `مفتاح ${def.envVar} غير مضبوط في السيرفر.`,
    };
  }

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
    if (data.error) {
      return {
        ok: false,
        providerId: def.id,
        providerName: def.name,
        error: translateJapError(data.error),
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
    return {
      ok: false,
      providerId: def.id,
      providerName: def.name,
      error: err instanceof Error ? err.message : `تعذر فحص حالة الطلب من ${def.name}.`,
    };
  }
}
