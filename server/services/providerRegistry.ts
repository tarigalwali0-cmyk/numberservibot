import { isPlaceholderValue } from '../config.ts';
import { db } from '../db.ts';
import { providerFetch } from './providerFetch.ts';

export type ProviderCategory = 'sms' | 'smm';

export type ProviderProtocol =
  | 'sms-activate-compat'
  | '5sim-rest'
  | 'smspool-rest'
  | 'vaksms-rest'
  | 'smm-v2';

export interface ProviderDefinition {
  id: string;
  name: string;
  category: ProviderCategory;
  protocol: ProviderProtocol;
  protocolLabel: string;
  endpointUrl: string;
  endpointHost: string;
  website: string;
  envVar: string;
  legacyDbSettingKey?: string;
  supportsCatalogSwitch: boolean;
  summary: string;
  bestFor: string;
  highlights: string[];
}

export interface ProviderDirectoryItem {
  id: string;
  name: string;
  category: ProviderCategory;
  protocol: ProviderProtocol;
  protocolLabel: string;
  endpointHost: string;
  website: string;
  envVar: string;
  supportsCatalogSwitch: boolean;
  summary: string;
  bestFor: string;
  highlights: string[];
  configured: boolean;
  enabled: boolean;
  isPrimary: boolean;
}

export interface ProviderBalanceResult {
  ok: boolean;
  providerId: string;
  providerName?: string;
  balance?: number;
  currency?: string;
  error?: string;
}

/**
 * Strictly allowlisted registry of verified SMS & SMM providers.
 * All requests are pinned to these HTTPS endpoints (never user-supplied URLs)
 * and all API keys stay exclusively in server-side process.env.
 */
export const PROVIDER_REGISTRY: readonly ProviderDefinition[] = [
  // ---- SMS Virtual Numbers & OTP Verification Providers ----
  {
    id: 'herosms',
    name: 'Hero-SMS',
    category: 'sms',
    protocol: 'sms-activate-compat',
    protocolLabel: 'SMS-Activate Standard API',
    endpointUrl: 'https://hero-sms.com/stubs/handler_api.php',
    endpointHost: 'hero-sms.com/stubs/handler_api.php',
    website: 'https://hero-sms.com',
    envVar: 'HERO_SMS_API_KEY',
    legacyDbSettingKey: 'herosms_api_key',
    supportsCatalogSwitch: true,
    summary: 'أقوى بديل مباشر لـ SMS-Activate مع مخزون نظيف ومتجدد لأكثر من 800 تطبيق و180 دولة.',
    bestFor: 'واتساب، تيليجرام، جوجل، والتطبيقات الصارمة مع استبدال فوري للرقم.',
    highlights: ['متوافق بالكامل مع الكتالوج المباشر', 'استبدال فوري وإلغاء آمن', 'سرعة عالية في استلام OTP'],
  },
  {
    id: 'grizzlysms',
    name: 'GrizzlySMS',
    category: 'sms',
    protocol: 'sms-activate-compat',
    protocolLabel: 'SMS-Activate Standard API',
    endpointUrl: 'https://api.grizzlysms.com/stubs/handler_api.php',
    endpointHost: 'api.grizzlysms.com/stubs/handler_api.php',
    website: 'https://grizzlysms.com',
    envVar: 'GRIZZLY_SMS_API_KEY',
    supportsCatalogSwitch: true,
    summary: 'مزود عالي الموثوقية لأرقام التفعيل الافتراضية بنفس بروتوكول SMS-Activate لربط فوري ومباشر.',
    bestFor: 'أرقام دول Tier-1 (أمريكا، بريطانيا، أوروبا) بسرعة استلام ممتازة.',
    highlights: ['تبديل مباشر مكان Hero-SMS بنقرة واحدة', 'تغطية قوية لأمريكا وأوروبا', 'أسعار تنافسية ومستقرة'],
  },
  {
    id: 'fivesim',
    name: '5sim',
    category: 'sms',
    protocol: '5sim-rest',
    protocolLabel: '5sim REST JSON API v1',
    endpointUrl: 'https://5sim.net/v1',
    endpointHost: '5sim.net/v1',
    website: 'https://5sim.net',
    envVar: 'FIVESIM_API_KEY',
    supportsCatalogSwitch: false,
    summary: 'من أكبر منصات الأرقام الافتراضية عالمياً بمخزون ضخم وتعدد مشغّلي الشبكات داخل كل دولة.',
    bestFor: 'الطلبات الكثيفة والأسعار الاقتصادية مع إمكانية اختيار المشغّل.',
    highlights: ['أكثر من 180 دولة ومئات التطبيقات', 'فحص رصيد مباشر عبر Bearer API', 'أسعار منخفضة للكميات الكبيرة'],
  },
  {
    id: 'smspool',
    name: 'SMSPool',
    category: 'sms',
    protocol: 'smspool-rest',
    protocolLabel: 'SMSPool REST API',
    endpointUrl: 'https://api.smspool.net',
    endpointHost: 'api.smspool.net',
    website: 'https://www.smspool.net',
    envVar: 'SMSPOOL_API_KEY',
    supportsCatalogSwitch: false,
    summary: 'مزود متخصص في الأرقام الحقيقية (Non-VoIP) عالية الجودة من شركات اتصال فعلية.',
    bestFor: 'التحقق من الحسابات الحساسة التي ترفض أرقام VoIP (مثل OpenAI وPayPal وDiscord).',
    highlights: ['أرقام حقيقية Non-VoIP عالية النجاح', 'دعم تصفية شركات الاتصال', 'فحص رصيد مباشر عبر السيرفر'],
  },
  {
    id: 'vaksms',
    name: 'Vak-SMS',
    category: 'sms',
    protocol: 'vaksms-rest',
    protocolLabel: 'Vak-SMS HTTP API',
    endpointUrl: 'https://vak-sms.com/api',
    endpointHost: 'vak-sms.com/api',
    website: 'https://vak-sms.com',
    envVar: 'VAKSMS_API_KEY',
    supportsCatalogSwitch: false,
    summary: 'مزود أرقام اقتصادي وخفيف مناسب كقناة احتياطية إضافية لتوفير خيارات منخفضة التكلفة.',
    bestFor: 'الأرقام الاقتصادية وتوفير مخزون بديل عند ضغط المزود الأساسي.',
    highlights: ['واجهة API بسيطة وسريعة', 'أسعار اقتصادية للمستخدمين', 'قناة احتياطية موثوقة'],
  },

  // ---- SMM Social Media Panel Providers (100% API v2 compatible) ----
  {
    id: 'jap',
    name: 'JustAnotherPanel (JAP)',
    category: 'smm',
    protocol: 'smm-v2',
    protocolLabel: 'SMM Panel API v2',
    endpointUrl: 'https://justanotherpanel.com/api/v2',
    endpointHost: 'justanotherpanel.com/api/v2',
    website: 'https://justanotherpanel.com',
    envVar: 'JAP_API_KEY',
    legacyDbSettingKey: 'jap_api_key',
    supportsCatalogSwitch: true,
    summary: 'أكبر مزود جملة لخدمات السوشيال ميديا عالمياً بأكثر من 5,000 خدمة لجميع المنصات.',
    bestFor: 'الكتالوج الشامل (إنستغرام، تيك توك، تيليجرام، يوتيوب، X، فيسبوك).',
    highlights: ['متصل ومفعّل مع الكتالوج الكامل', 'دعم التتبع التلقائي والتعويض (Refill)', 'مخزون هائل ومستقر'],
  },
  {
    id: 'peakerr',
    name: 'Peakerr',
    category: 'smm',
    protocol: 'smm-v2',
    protocolLabel: 'SMM Panel API v2',
    endpointUrl: 'https://peakerr.com/api/v2',
    endpointHost: 'peakerr.com/api/v2',
    website: 'https://peakerr.com',
    envVar: 'PEAKERR_API_KEY',
    supportsCatalogSwitch: true,
    summary: 'مزود جملة سريع وموثوق متوافق 100% مع معيار SMM API v2 مع سرعة تنفيذ عالية.',
    bestFor: 'خدمات تيك توك وإنستغرام وتيليجرام بأسعار جملة منافسة.',
    highlights: ['متوافق 100% مع الكتالوج المباشر', 'سرعة عالية في بدء الطلبات', 'تبديل فوري كمزود أساسي'],
  },
  {
    id: 'smmkings',
    name: 'SMMKings',
    category: 'smm',
    protocol: 'smm-v2',
    protocolLabel: 'SMM Panel API v2',
    endpointUrl: 'https://smmkings.com/api/v2',
    endpointHost: 'smmkings.com/api/v2',
    website: 'https://smmkings.com',
    envVar: 'SMMKINGS_API_KEY',
    supportsCatalogSwitch: true,
    summary: 'مزود SMM متميز للوكالات والموزعين بخدمات ذات ثبات عالٍ ومعدل سقوط منخفض.',
    bestFor: 'المتابعين الثابتين والخدمات المضمونة للحسابات التجارية.',
    highlights: ['متوافق 100% مع الكتالوج المباشر', 'جودة وثبات عالي للخدمات', 'واجهة API v2 قياسية'],
  },
  {
    id: 'bulkfollows',
    name: 'BulkFollows',
    category: 'smm',
    protocol: 'smm-v2',
    protocolLabel: 'SMM Panel API v2',
    endpointUrl: 'https://bulkfollows.com/api/v2',
    endpointHost: 'bulkfollows.com/api/v2',
    website: 'https://bulkfollows.com',
    envVar: 'BULKFOLLOWS_API_KEY',
    supportsCatalogSwitch: true,
    summary: 'منصة جملة مخصصة للطلبات الضخمة واللوحات الفرعية بأقل تكلفة لكل ألف وحدة.',
    bestFor: 'الطلبات الكبيرة وإعادة البيع بهامش ربح أعلى.',
    highlights: ['متوافق 100% مع الكتالوج المباشر', 'أقل تكلفة جملة للكميات', 'توجيه آلي سريع للطلبات'],
  },
];

export function getProviderDefinition(providerId: string): ProviderDefinition | null {
  const cleanId = providerId.trim().toLowerCase();
  return PROVIDER_REGISTRY.find((p) => p.id === cleanId) ?? null;
}

export function getProviderApiKey(provider: ProviderDefinition): string {
  if (provider.legacyDbSettingKey) {
    const dbVal = db.getSetting(provider.legacyDbSettingKey, '').trim();
    if (dbVal && !isPlaceholderValue(dbVal)) return dbVal;
  }
  const envVal = (process.env[provider.envVar] ?? '').trim();
  if (envVal && !isPlaceholderValue(envVal)) return envVal;
  return '';
}

export function isProviderConfigured(provider: ProviderDefinition): boolean {
  return Boolean(getProviderApiKey(provider));
}

export function isProviderEnabled(providerId: string): boolean {
  return db.getSetting(`provider_enabled_${providerId}`, '1') !== '0';
}

export function toggleProviderEnabled(providerId: string): ProviderDirectoryItem | null {
  const def = getProviderDefinition(providerId);
  if (!def) return null;
  const current = isProviderEnabled(def.id);
  db.setSetting(`provider_enabled_${def.id}`, current ? '0' : '1');
  return toDirectoryItem(def);
}

export function getActivePrimaryProvider(category: ProviderCategory): ProviderDefinition {
  const settingKey = category === 'sms' ? 'active_sms_provider' : 'active_smm_provider';
  const fallbackId = category === 'sms' ? 'herosms' : 'jap';
  const savedId = db.getSetting(settingKey, fallbackId).trim().toLowerCase();
  const matched = getProviderDefinition(savedId);

  if (matched && matched.category === category && matched.supportsCatalogSwitch) {
    return matched;
  }
  return getProviderDefinition(fallbackId)!;
}

export function setActivePrimaryProvider(
  providerId: string
): { ok: true; provider: ProviderDirectoryItem } | { ok: false; error: string } {
  const def = getProviderDefinition(providerId);
  if (!def) {
    return { ok: false, error: 'المزود المطلوب غير موجود في قائمة المزودين المعتمدين.' };
  }
  if (!def.supportsCatalogSwitch) {
    return {
      ok: false,
      error: `مزود ${def.name} متاح حالياً لفحص الرصيد والمراقبة فقط، ولا يدعم تبديل الكتالوج المباشر تلقائياً.`,
    };
  }
  if (!isProviderConfigured(def)) {
    return {
      ok: false,
      error: `يرجى أولاً إضافة المتغير ${def.envVar} في إعدادات السيرفر (Secrets) قبل تفعيل ${def.name} كمزود أساسي.`,
    };
  }

  const settingKey = def.category === 'sms' ? 'active_sms_provider' : 'active_smm_provider';
  db.setSetting(settingKey, def.id);
  db.setSetting(`provider_enabled_${def.id}`, '1');
  return { ok: true, provider: toDirectoryItem(def) };
}

function toDirectoryItem(def: ProviderDefinition): ProviderDirectoryItem {
  const activePrimary = getActivePrimaryProvider(def.category);
  return {
    id: def.id,
    name: def.name,
    category: def.category,
    protocol: def.protocol,
    protocolLabel: def.protocolLabel,
    endpointHost: def.endpointHost,
    website: def.website,
    envVar: def.envVar,
    supportsCatalogSwitch: def.supportsCatalogSwitch,
    summary: def.summary,
    bestFor: def.bestFor,
    highlights: def.highlights,
    configured: isProviderConfigured(def),
    enabled: isProviderEnabled(def.id),
    isPrimary: activePrimary.id === def.id,
  };
}

export function listProviderDirectory(): ProviderDirectoryItem[] {
  return PROVIDER_REGISTRY.map(toDirectoryItem);
}

/**
 * Checks live balance directly on the server against the provider's allowlisted HTTPS endpoint.
 */
export async function checkProviderBalance(
  providerId: string,
  fetchImpl: typeof fetch = fetch
): Promise<ProviderBalanceResult> {
  const def = getProviderDefinition(providerId);
  if (!def) {
    return { ok: false, providerId, error: 'المزود غير معروف.' };
  }

  const startedAt = Date.now();
  const recordBalanceLog = (result: ProviderBalanceResult, httpStatus?: number, raw?: string, code?: string) => {
    try {
      db.recordProviderOrderLog({
        providerId: def.id,
        providerName: def.name,
        category: def.category,
        action: 'balance_check',
        status: result.ok ? 'success' : 'error',
        httpStatus: httpStatus ?? null,
        latencyMs: Date.now() - startedAt,
        rawResponse: raw ?? (result.ok ? `${result.balance} ${result.currency ?? ''}` : result.error),
        errorCode: result.ok ? null : code ?? 'BALANCE_ERROR',
        errorMessage: result.ok ? null : result.error ?? null,
      });
    } catch {
      // Ignore non-critical audit error
    }
    return result;
  };

  const apiKey = getProviderApiKey(def);
  if (!apiKey) {
    return recordBalanceLog(
      {
        ok: false,
        providerId: def.id,
        providerName: def.name,
        error: `المتغير ${def.envVar} غير مضبوط في إعدادات السيرفر (Secrets).`,
      },
      undefined,
      undefined,
      'MISSING_API_KEY'
    );
  }

  try {
    if (def.protocol === 'sms-activate-compat') {
      const url = new URL(def.endpointUrl);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('action', 'getBalance');
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 2, fetchImpl });
      const text = (await res.text()).trim();
      if (text.includes('ACCESS_BALANCE')) {
        const val = Number.parseFloat(text.split(':')[1]?.trim() ?? '');
        if (Number.isFinite(val)) {
          return recordBalanceLog(
            { ok: true, providerId: def.id, providerName: def.name, balance: val, currency: 'USD' },
            res.status,
            text
          );
        }
      }
      return recordBalanceLog(
        {
          ok: false,
          providerId: def.id,
          providerName: def.name,
          error: text || `تعذر قراءة رصيد ${def.name}.`,
        },
        res.status,
        text,
        text.split(':')[0] || `HTTP_${res.status}`
      );
    }

    if (def.protocol === 'smm-v2') {
      const body = new URLSearchParams({ key: apiKey, action: 'balance' });
      const res = await providerFetch(def.endpointUrl, {
        method: 'POST',
        body,
        timeoutMs: 15000,
        retries: 2,
        fetchImpl,
      });
      const data = (await res.json()) as { balance?: string | number; currency?: string; error?: string };
      if (data.balance !== undefined) {
        const val = Number.parseFloat(String(data.balance));
        if (Number.isFinite(val)) {
          return recordBalanceLog(
            {
              ok: true,
              providerId: def.id,
              providerName: def.name,
              balance: val,
              currency: data.currency || 'USD',
            },
            res.status,
            JSON.stringify(data)
          );
        }
      }
      return recordBalanceLog(
        {
          ok: false,
          providerId: def.id,
          providerName: def.name,
          error: data.error || `تعذر قراءة رصيد ${def.name}.`,
        },
        res.status,
        JSON.stringify(data),
        data.error ? String(data.error) : `HTTP_${res.status}`
      );
    }

    if (def.protocol === '5sim-rest') {
      const res = await providerFetch(`${def.endpointUrl}/user/profile`, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        timeoutMs: 15000,
        retries: 2,
        fetchImpl,
      });
      if (!res.ok) {
        return recordBalanceLog(
          {
            ok: false,
            providerId: def.id,
            providerName: def.name,
            error: `رفض 5sim الطلب (HTTP ${res.status}). تأكد من صحة مفتاح API.`,
          },
          res.status,
          `HTTP ${res.status}`,
          `HTTP_${res.status}`
        );
      }
      const data = (await res.json()) as { balance?: number | string };
      const val = Number.parseFloat(String(data.balance ?? ''));
      if (Number.isFinite(val)) {
        return recordBalanceLog(
          { ok: true, providerId: def.id, providerName: def.name, balance: val, currency: 'RUB' },
          res.status,
          JSON.stringify({ balance: val })
        );
      }
      return recordBalanceLog(
        { ok: false, providerId: def.id, providerName: def.name, error: 'استجابة غير متوقعة من 5sim.' },
        res.status,
        JSON.stringify(data),
        'UNEXPECTED_RESPONSE'
      );
    }

    if (def.protocol === 'smspool-rest') {
      const body = new URLSearchParams({ key: apiKey });
      const res = await providerFetch(`${def.endpointUrl}/request/balance`, {
        method: 'POST',
        body,
        timeoutMs: 15000,
        retries: 2,
        fetchImpl,
      });
      const data = (await res.json()) as { balance?: number | string; message?: string; error?: string };
      const val = Number.parseFloat(String(data.balance ?? ''));
      if (Number.isFinite(val)) {
        return recordBalanceLog(
          { ok: true, providerId: def.id, providerName: def.name, balance: val, currency: 'USD' },
          res.status,
          JSON.stringify(data)
        );
      }
      return recordBalanceLog(
        {
          ok: false,
          providerId: def.id,
          providerName: def.name,
          error: data.message || data.error || 'تعذر قراءة رصيد SMSPool.',
        },
        res.status,
        JSON.stringify(data),
        data.error ? String(data.error) : `HTTP_${res.status}`
      );
    }

    if (def.protocol === 'vaksms-rest') {
      const url = new URL(`${def.endpointUrl}/getBalance/`);
      url.searchParams.set('apiKey', apiKey);
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 2, fetchImpl });
      const data = (await res.json()) as { balance?: number | string; error?: string };
      const val = Number.parseFloat(String(data.balance ?? ''));
      if (Number.isFinite(val)) {
        return recordBalanceLog(
          { ok: true, providerId: def.id, providerName: def.name, balance: val, currency: 'RUB' },
          res.status,
          JSON.stringify(data)
        );
      }
      return recordBalanceLog(
        {
          ok: false,
          providerId: def.id,
          providerName: def.name,
          error: data.error || 'تعذر قراءة رصيد Vak-SMS.',
        },
        res.status,
        JSON.stringify(data),
        data.error ? String(data.error) : `HTTP_${res.status}`
      );
    }

    return { ok: false, providerId: def.id, providerName: def.name, error: 'بروتوكول مزود غير مدعوم.' };
  } catch (err) {
    return recordBalanceLog(
      {
        ok: false,
        providerId: def.id,
        providerName: def.name,
        error: err instanceof Error ? err.message : `فشل الاتصال بمزود ${def.name}.`,
      },
      undefined,
      undefined,
      'NETWORK_EXCEPTION'
    );
  }
}
