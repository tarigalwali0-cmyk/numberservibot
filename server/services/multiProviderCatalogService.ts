import { db } from '../db.ts';
import {
  getProviderApiKey,
  getProviderDefinition,
  PROVIDER_REGISTRY,
} from './providerRegistry.ts';
import { smsClient } from './smsService.ts';
import { smmClient } from './smmService.ts';
import {
  parseHeroCountries,
  parseHeroServiceCountries,
} from '../../src/utils/providerCatalog.ts';
import {
  parseFiveSimProductPrices,
  parseFiveSimProducts,
  parseSmmV2Catalog,
  parseSmsActivateCatalog,
  parseSmsPoolServices,
  parseSmsPoolSuggestedCountries,
  type ProviderCatalogServiceItem,
  type ProviderCountryPriceItem,
} from '../../src/utils/multiProviderCatalog.ts';
import {
  applySmsCountryRule,
  getSmsCountryRule,
  type AnnotatedProviderCountryItem,
  type SmsCountryRule,
} from './smsCountryRules.ts';

const CACHE_TTL_MS = 10 * 60 * 1000;
const COUNTRIES_CACHE_TTL_MS = 3 * 60 * 1000;

interface CachedCatalog {
  items: ProviderCatalogServiceItem[];
  fetchedAt: number;
  liveApi: boolean;
}

const catalogCache = new Map<string, CachedCatalog>();
const countryPriceCache = new Map<string, { countries: ProviderCountryPriceItem[]; fetchedAt: number }>();

function getProfitMargin(): number {
  const raw = Number.parseFloat(db.getSetting('provider_profit_margin', '20'));
  return Number.isFinite(raw) && raw >= 0 ? raw : 20;
}

function normalizeProviderKey(name: string): string {
  const clean = name.trim().toLowerCase();
  if (clean.includes('justanotherpanel') || clean === 'jap') return 'jap';
  if (clean.includes('hero')) return 'herosms';
  if (clean.includes('grizzly')) return 'grizzlysms';
  if (clean.includes('5sim') || clean === 'fivesim') return 'fivesim';
  if (clean.includes('smspool')) return 'smspool';
  if (clean.includes('vak')) return 'vaksms';
  if (clean.includes('peakerr')) return 'peakerr';
  if (clean.includes('smmkings')) return 'smmkings';
  if (clean.includes('bulkfollows')) return 'bulkfollows';
  return clean;
}

function getImportedServiceKeys(providerName: string): Set<string> {
  const keys = new Set<string>();
  const target = normalizeProviderKey(providerName);
  for (const svc of db.getAllServicesAdmin(true)) {
    const pName = normalizeProviderKey(svc.provider_name ?? '');
    if (pName === target && svc.api_service_id) {
      keys.add(svc.api_service_id.trim().toLowerCase());
    }
  }
  return keys;
}

function attachImportedFlags(
  providerName: string,
  items: ProviderCatalogServiceItem[]
): ProviderCatalogServiceItem[] {
  const imported = getImportedServiceKeys(providerName);
  return items.map((item) => ({
    ...item,
    imported: imported.has(item.id.trim().toLowerCase()),
  }));
}

function getImportedCountryServiceMap(
  providerName: string,
  serviceCode: string
): Map<string, number> {
  const map = new Map<string, number>();
  const targetProvider = normalizeProviderKey(providerName);
  const prefix = `${serviceCode.trim().toLowerCase()}:`;
  for (const svc of db.getAllServicesAdmin(true)) {
    const pName = normalizeProviderKey(svc.provider_name ?? '');
    const apiId = (svc.api_service_id ?? '').trim().toLowerCase();
    if (pName === targetProvider && apiId.startsWith(prefix)) {
      const countryPart = apiId.slice(prefix.length).trim();
      if (countryPart) {
        map.set(countryPart, svc.id);
      }
    }
  }
  return map;
}

function finalizeCountryList(
  providerId: string,
  providerName: string,
  serviceId: string,
  rawCountries: ProviderCountryPriceItem[],
  includeHidden: boolean,
  upstreamOk: boolean,
  upstreamError?: string
): {
  ok: boolean;
  countries: AnnotatedProviderCountryItem[];
  countryRule: SmsCountryRule;
  totalUnfilteredCount: number;
  error?: string;
} {
  const rule = getSmsCountryRule(providerId, serviceId);
  const importedMap = getImportedCountryServiceMap(providerName, serviceId);
  const ruled = applySmsCountryRule(rawCountries, rule, includeHidden);
  const countries: AnnotatedProviderCountryItem[] = ruled.map((c) => ({
    ...c,
    importedServiceId: importedMap.get(c.countryId.trim().toLowerCase()) ?? null,
  }));

  if (!upstreamOk && rawCountries.length === 0) {
    return {
      ok: false,
      countries: [],
      countryRule: rule,
      totalUnfilteredCount: 0,
      error: upstreamError,
    };
  }

  return {
    ok: true,
    countries,
    countryRule: rule,
    totalUnfilteredCount: rawCountries.length,
    error:
      countries.length === 0 && rawCountries.length > 0 && !includeHidden
        ? 'لم يتم تفعيل أي دولة متاحة لهذه الخدمة حالياً من قبل الإدارة.'
        : upstreamError,
  };
}

export interface FetchProviderCatalogResult {
  ok: boolean;
  providerId: string;
  providerName: string;
  categoryType: 'sms' | 'smm';
  configured: boolean;
  publicCatalogAvailable: boolean;
  envVar: string;
  marginPercent: number;
  items: ProviderCatalogServiceItem[];
  error?: string;
}

/**
 * Fetches ALL live services from any allowlisted provider in PROVIDER_REGISTRY.
 * Never accepts arbitrary URLs (strictly uses allowlisted HTTPS endpoints).
 */
export async function fetchProviderFullCatalog(
  providerId: string,
  forceRefresh = false,
  fetchImpl: typeof fetch = fetch
): Promise<FetchProviderCatalogResult> {
  const def = getProviderDefinition(providerId);
  if (!def) {
    return {
      ok: false,
      providerId,
      providerName: providerId,
      categoryType: 'sms',
      configured: false,
      publicCatalogAvailable: false,
      envVar: '',
      marginPercent: getProfitMargin(),
      items: [],
      error: 'المزود غير موجود في قائمة المزودين المعتمدين.',
    };
  }

  const apiKey = getProviderApiKey(def);
  const configured = Boolean(apiKey);
  const margin = getProfitMargin();
  const publicCatalogAvailable = def.id === 'fivesim' || def.id === 'smspool';

  if (!forceRefresh) {
    const cached = catalogCache.get(def.id);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return {
        ok: true,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, cached.items),
      };
    }
  }

  try {
    // 1. Hero-SMS (uses existing smsClient live catalog)
    if (def.id === 'herosms') {
      const appsRes = await smsClient.getServicesList(forceRefresh);
      const items: ProviderCatalogServiceItem[] = appsRes.apps.map((app) => ({
        id: app.code,
        providerId: 'herosms',
        providerName: 'Hero-SMS',
        categoryType: 'sms',
        name: app.arabicName,
        englishName: app.name,
        category: 'تفعيل SMS فوري',
        basePrice: 0,
        sellPrice: 0,
        currency: 'USD',
      }));
      if (items.length > 0) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: appsRes.ok,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: false,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
        error: appsRes.error,
      };
    }

    // 2. JustAnotherPanel (uses existing smmClient live catalog)
    if (def.id === 'jap') {
      const japRes = await smmClient.getServices(forceRefresh);
      const items: ProviderCatalogServiceItem[] = japRes.services.map((svc) => ({
        id: svc.service,
        providerId: 'jap',
        providerName: 'JustAnotherPanel',
        categoryType: 'smm',
        name: svc.name,
        category: svc.category,
        basePrice: svc.rate,
        sellPrice: svc.sellRate,
        currency: 'USD',
        min: svc.min,
        max: svc.max,
        refill: svc.refill,
        cancel: svc.cancel,
      }));
      if (items.length > 0) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: japRes.ok,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: false,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
        error: japRes.error,
      };
    }

    // 3. 5sim — Live public guest products API (1,350+ services, no key required to browse!)
    if (def.protocol === '5sim-rest') {
      const res = await fetchImpl(`${def.endpointUrl}/guest/products/any/any`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        throw new Error(`تعذر جلب كتالوج 5sim (HTTP ${res.status})`);
      }
      const raw = (await res.json()) as unknown;
      const items = parseFiveSimProducts(raw, margin);
      if (items.length > 0) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: items.length > 0,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: true,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
        error: items.length === 0 ? 'لم يتم العثور على خدمات في 5sim حالياً.' : undefined,
      };
    }

    // 4. SMSPool — Live public retrieve_all API (1,000+ Non-VoIP services, no key required to browse!)
    if (def.protocol === 'smspool-rest') {
      const res = await fetchImpl(`${def.endpointUrl}/service/retrieve_all`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        throw new Error(`تعذر جلب كتالوج SMSPool (HTTP ${res.status})`);
      }
      const raw = (await res.json()) as unknown;
      const items = parseSmsPoolServices(raw);
      if (items.length > 0) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: items.length > 0,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: true,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
        error: items.length === 0 ? 'لم يتم العثور على خدمات في SMSPool حالياً.' : undefined,
      };
    }

    // 5. GrizzlySMS (SMS-Activate compatible API)
    if (def.protocol === 'sms-activate-compat') {
      if (!apiKey) {
        return {
          ok: false,
          providerId: def.id,
          providerName: def.name,
          categoryType: def.category,
          configured: false,
          publicCatalogAvailable: false,
          envVar: def.envVar,
          marginPercent: margin,
          items: [],
          error: `يتطلب جلب جميع خدمات ${def.name} المباشرة عبر API إضافة المتغير ${def.envVar} في إعدادات السيرفر (Secrets).`,
        };
      }
      const url = new URL(def.endpointUrl);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('action', 'getServicesList');
      url.searchParams.set('lang', 'en');
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      const parsed = JSON.parse(text) as unknown;
      const items = parseSmsActivateCatalog(parsed, def.id, def.name);
      if (items.length > 0) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: items.length > 0,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured: true,
        publicCatalogAvailable: false,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
        error: items.length === 0 ? `لم يتم إرجاع خدمات من ${def.name}.` : undefined,
      };
    }

    // 6. Vak-SMS (requires VAKSMS_API_KEY)
    if (def.protocol === 'vaksms-rest') {
      if (!apiKey) {
        return {
          ok: false,
          providerId: def.id,
          providerName: def.name,
          categoryType: def.category,
          configured: false,
          publicCatalogAvailable: false,
          envVar: def.envVar,
          marginPercent: margin,
          items: [],
          error: `يتطلب جلب جميع خدمات ${def.name} المباشرة عبر API إضافة المتغير ${def.envVar} في إعدادات السيرفر (Secrets).`,
        };
      }
      const url = new URL(`${def.endpointUrl}/getCountNumberList/`);
      url.searchParams.set('apiKey', apiKey);
      url.searchParams.set('country', 'ru');
      url.searchParams.set('price', 'true');
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      const raw = (await res.json()) as Record<string, unknown>;
      const items: ProviderCatalogServiceItem[] = [];
      for (const [code, val] of Object.entries(raw)) {
        if (code === 'error' || !val || typeof val !== 'object') continue;
        const rec = val as Record<string, unknown>;
        const price = Number.parseFloat(String(rec.price ?? 0)) || 0;
        const count = Number.parseInt(String(rec.count ?? 0), 10) || 0;
        items.push({
          id: code,
          providerId: def.id,
          providerName: def.name,
          categoryType: 'sms',
          name: code.toUpperCase(),
          category: 'أرقام اقتصادية Vak-SMS',
          basePrice: price,
          sellPrice: price > 0 ? Number((price * (1 + margin / 100)).toFixed(2)) : 0,
          currency: 'RUB',
          quantityAvailable: count,
        });
      }
      if (items.length > 0) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: items.length > 0,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured: true,
        publicCatalogAvailable: false,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
        error: items.length === 0 ? 'تعذر جلب قائمة خدمات Vak-SMS.' : undefined,
      };
    }

    // 7. SMM Panel API v2 (Peakerr, SMMKings, BulkFollows)
    if (def.protocol === 'smm-v2') {
      if (!apiKey) {
        return {
          ok: false,
          providerId: def.id,
          providerName: def.name,
          categoryType: def.category,
          configured: false,
          publicCatalogAvailable: false,
          envVar: def.envVar,
          marginPercent: margin,
          items: [],
          error: `يتطلب جلب جميع خدمات ${def.name} المباشرة عبر SMM API v2 إضافة المتغير ${def.envVar} في إعدادات السيرفر (Secrets).`,
        };
      }
      const body = new URLSearchParams({ key: apiKey, action: 'services' });
      const res = await fetchImpl(def.endpointUrl, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(25000),
      });
      const raw = (await res.json()) as unknown;
      if (!Array.isArray(raw)) {
        const errMsg = (raw as { error?: string })?.error || `تعذر جلب خدمات ${def.name}.`;
        return {
          ok: false,
          providerId: def.id,
          providerName: def.name,
          categoryType: def.category,
          configured: true,
          publicCatalogAvailable: false,
          envVar: def.envVar,
          marginPercent: margin,
          items: [],
          error: errMsg,
        };
      }
      const items = parseSmmV2Catalog(raw, def.id, def.name, margin);
      if (items.length > 0) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: items.length > 0,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured: true,
        publicCatalogAvailable: false,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
      };
    }

    return {
      ok: false,
      providerId: def.id,
      providerName: def.name,
      categoryType: def.category,
      configured,
      publicCatalogAvailable: false,
      envVar: def.envVar,
      marginPercent: margin,
      items: [],
      error: 'بروتوكول المزود غير مدعوم.',
    };
  } catch (err) {
    return {
      ok: false,
      providerId: def.id,
      providerName: def.name,
      categoryType: def.category,
      configured,
      publicCatalogAvailable,
      envVar: def.envVar,
      marginPercent: margin,
      items: [],
      error: err instanceof Error ? err.message : `فشل الاتصال بواجهة API الخاصة بموقع ${def.name}.`,
    };
  }
}

/**
 * Fetches live countries & pricing for a specific SMS service on Hero-SMS, 5sim, SMSPool, or GrizzlySMS.
 */
export async function fetchProviderServiceCountries(
  providerId: string,
  serviceId: string,
  forceRefresh = false,
  fetchImpl: typeof fetch = fetch,
  includeHidden = false
): Promise<{
  ok: boolean;
  countries: AnnotatedProviderCountryItem[];
  countryRule?: SmsCountryRule;
  totalUnfilteredCount?: number;
  error?: string;
}> {
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'sms') {
    return { ok: false, countries: [], error: 'مزود الأرقام غير صالح.' };
  }

  const cleanService = serviceId.trim();
  if (!cleanService) {
    return { ok: false, countries: [], error: 'يرجى تحديد الخدمة المطلوبة.' };
  }

  const cacheKey = `${def.id}:${cleanService.toLowerCase()}`;
  if (!forceRefresh) {
    const cached = countryPriceCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < COUNTRIES_CACHE_TTL_MS) {
      return finalizeCountryList(
        def.id,
        def.name,
        cleanService,
        cached.countries,
        includeHidden,
        true
      );
    }
  }

  const margin = getProfitMargin();

  try {
    if (def.id === 'herosms') {
      const res = await smsClient.getCountriesForService(cleanService, forceRefresh);
      const countries: ProviderCountryPriceItem[] = res.countries.map((c) => ({
        countryId: c.countryId,
        countryName: `${c.arabicCountryName} (${c.countryName})`,
        cost: c.cost,
        sellPrice: c.sellPrice,
        count: c.count,
        currency: 'USD',
      }));
      if (countries.length > 0) {
        countryPriceCache.set(cacheKey, { countries, fetchedAt: Date.now() });
      }
      return finalizeCountryList(
        def.id,
        def.name,
        cleanService,
        countries,
        includeHidden,
        res.ok,
        res.error
      );
    }

    if (def.protocol === '5sim-rest') {
      const url = new URL(`${def.endpointUrl}/guest/prices`);
      url.searchParams.set('product', cleanService.toLowerCase());
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`تعذر جلب أسعار 5sim (HTTP ${res.status})`);
      const raw = (await res.json()) as unknown;
      const countries = parseFiveSimProductPrices(raw, cleanService.toLowerCase(), margin);
      if (countries.length > 0) {
        countryPriceCache.set(cacheKey, { countries, fetchedAt: Date.now() });
      }
      return finalizeCountryList(
        def.id,
        def.name,
        cleanService,
        countries,
        includeHidden,
        countries.length > 0,
        countries.length === 0 ? 'لا تتوفر دول متاحة لهذه الخدمة في 5sim حالياً.' : undefined
      );
    }

    if (def.protocol === 'smspool-rest') {
      const url = new URL(`${def.endpointUrl}/request/suggested_countries`);
      url.searchParams.set('service', cleanService);
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`تعذر جلب أسعار SMSPool (HTTP ${res.status})`);
      const raw = (await res.json()) as unknown;
      const countries = parseSmsPoolSuggestedCountries(raw, margin);
      if (countries.length > 0) {
        countryPriceCache.set(cacheKey, { countries, fetchedAt: Date.now() });
      }
      return finalizeCountryList(
        def.id,
        def.name,
        cleanService,
        countries,
        includeHidden,
        countries.length > 0,
        countries.length === 0 ? 'لا تتوفر دول متاحة لهذه الخدمة في SMSPool حالياً.' : undefined
      );
    }

    if (def.protocol === 'sms-activate-compat') {
      const apiKey = getProviderApiKey(def);
      if (!apiKey) {
        return {
          ok: false,
          countries: [],
          error: `أضف ${def.envVar} في إعدادات السيرفر لجلب أسعار ${def.name}.`,
        };
      }

      const safeParseJson = (text: string): unknown | null => {
        const trimmed = text.trim();
        if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return null;
        try {
          return JSON.parse(trimmed) as unknown;
        } catch {
          return null;
        }
      };

      const countriesUrl = new URL(def.endpointUrl);
      countriesUrl.searchParams.set('api_key', apiKey);
      countriesUrl.searchParams.set('action', 'getCountries');

      // GrizzlySMS natively supports action=getPrices&service=<code> (whereas getTopCountriesByService returns BAD_ACTION)
      const pricesUrl = new URL(def.endpointUrl);
      pricesUrl.searchParams.set('api_key', apiKey);
      pricesUrl.searchParams.set('action', 'getPrices');
      pricesUrl.searchParams.set('service', cleanService.toLowerCase());

      const [cRes, pRes] = await Promise.all([
        fetchImpl(countriesUrl, { signal: AbortSignal.timeout(15000) }).catch(() => null),
        fetchImpl(pricesUrl, { signal: AbortSignal.timeout(15000) }),
      ]);

      const rawCountries = cRes ? safeParseJson(await cRes.text()) : null;
      let countriesMap = rawCountries ? parseHeroCountries(rawCountries) : new Map();
      if (countriesMap.size === 0) {
        // Fallback to standard SMS-Activate country ID dictionary from smsClient
        countriesMap = await smsClient.getCountries(false).catch(() => new Map());
      }

      let rawPrices = safeParseJson(await pRes.text());
      if (!rawPrices) {
        // Secondary fallback for SMS-Activate clones that prefer getTopCountriesByService
        const topUrl = new URL(def.endpointUrl);
        topUrl.searchParams.set('api_key', apiKey);
        topUrl.searchParams.set('action', 'getTopCountriesByService');
        topUrl.searchParams.set('service', cleanService.toLowerCase());
        const topRes = await fetchImpl(topUrl, { signal: AbortSignal.timeout(15000) });
        rawPrices = safeParseJson(await topRes.text());
      }

      const items = rawPrices
        ? parseHeroServiceCountries(
            rawPrices,
            cleanService.toLowerCase(),
            countriesMap,
            margin
          )
        : [];

      const countries: ProviderCountryPriceItem[] = items.map((c) => ({
        countryId: c.countryId,
        countryName:
          c.arabicCountryName && c.arabicCountryName !== c.countryName
            ? `${c.arabicCountryName} (${c.countryName})`
            : c.countryName,
        cost: c.cost,
        sellPrice: c.sellPrice,
        count: c.count,
        currency: 'USD',
      }));
      if (countries.length > 0) {
        countryPriceCache.set(cacheKey, { countries, fetchedAt: Date.now() });
      }
      return finalizeCountryList(
        def.id,
        def.name,
        cleanService,
        countries,
        includeHidden,
        countries.length > 0,
        countries.length === 0
          ? `لا تتوفر دول شاغرة حالياً لهذه الخدمة في ${def.name}.`
          : undefined
      );
    }

    return { ok: false, countries: [], error: 'هذا المزود لا يدعم استعراض الدول المباشر.' };
  } catch (err) {
    return {
      ok: false,
      countries: [],
      error: err instanceof Error ? err.message : 'تعذر جلب الدول والأسعار.',
    };
  }
}

/**
 * Imports selected live API services from any provider directly into the bot's main catalog (`db`),
 * placing them into a chosen `categoryId` (e.g., «شراء أرقام واتساب») or creating/reusing a dedicated provider category.
 */
export function importProviderServicesToBot(
  providerId: string,
  servicesToImport: Array<{
    id: string;
    name: string;
    category?: string;
    price: number;
    min?: number;
    max?: number;
  }>,
  opts?: { categoryId?: number; allowDuplicateAcrossCategories?: boolean }
): {
  ok: boolean;
  addedCount: number;
  skippedCount: number;
  categoryId?: number;
  addedServiceIds?: number[];
  error?: string;
} {
  const def = getProviderDefinition(providerId);
  if (!def) {
    return { ok: false, addedCount: 0, skippedCount: 0, error: 'المزود غير معروف.' };
  }
  if (!Array.isArray(servicesToImport) || servicesToImport.length === 0) {
    return { ok: false, addedCount: 0, skippedCount: 0, error: 'لم يتم تحديد أي خدمات للاستيراد.' };
  }

  let category =
    opts?.categoryId && Number.isFinite(opts.categoryId)
      ? db.getCategoryById(opts.categoryId) ?? undefined
      : undefined;

  if (!category) {
    const targetCatName =
      def.category === 'sms' ? `خدمات أرقام ${def.name} (API)` : `خدمات سوشيال ${def.name} (API)`;
    const targetIcon = def.category === 'sms' ? '📲' : '🚀';

    category = db
      .getAllCategoriesAdmin()
      .find((c) => c.name.trim().toLowerCase() === targetCatName.toLowerCase());
    if (!category) {
      const newCatId = db.addCategory(
        targetCatName,
        targetIcon,
        `جميع الخدمات المستوردة مباشرة عبر API من موقع ${def.name}.`
      );
      category = db.getCategoryById(newCatId) ?? undefined;
    }
  }

  if (!category) {
    return { ok: false, addedCount: 0, skippedCount: 0, error: 'تعذر إنشاء أو تحديد القسم المستهدف.' };
  }

  // Deduplicate within the target category (or globally across that provider if not attaching to a custom button section)
  const targetProviderKey = normalizeProviderKey(def.name);
  const existingKeys = new Set<string>();
  for (const svc of db.getAllServicesAdmin(true)) {
    const pName = normalizeProviderKey(svc.provider_name ?? '');
    if (pName !== targetProviderKey || !svc.api_service_id) continue;
    if (opts?.categoryId && svc.category_id !== category.id) continue;
    existingKeys.add(svc.api_service_id.trim().toLowerCase());
  }

  let addedCount = 0;
  let skippedCount = 0;
  const addedServiceIds: number[] = [];

  for (const item of servicesToImport.slice(0, 500)) {
    const cleanId = String(item.id ?? '').trim();
    const cleanName = String(item.name ?? '').trim();
    if (!cleanId || !cleanName) continue;

    if (existingKeys.has(cleanId.toLowerCase())) {
      skippedCount += 1;
      continue;
    }

    const minAmount =
      def.category === 'sms' ? 1 : Math.max(1, Number.parseInt(String(item.min ?? 100), 10) || 100);
    const maxAmount =
      def.category === 'sms'
        ? 1
        : Math.max(minAmount, Number.parseInt(String(item.max ?? 50000), 10) || 50000);

    // Catalog prices represent the price per `min_amount` units:
    // For SMS (min=1), keep direct unit price. For SMM (API price is per 1000), scale accurately to `minAmount`.
    const rawRate = Number.isFinite(item.price) && item.price > 0 ? item.price : 0.5;
    const safePrice =
      def.category === 'smm'
        ? Math.max(0.01, Number(((rawRate / 1000) * minAmount).toFixed(2)))
        : Math.max(0.01, Number(rawRate.toFixed(2)));

    const displayName =
      def.category === 'sms'
        ? `تفعيل ${cleanName} (${def.name})`
        : cleanName;

    const desc =
      def.category === 'sms'
        ? `خدمة تفعيل رسمية مستوردة عبر API من ${def.name} (كود: ${cleanId})`
        : `${item.category ? `${item.category} • ` : ''}مستوردة عبر API من ${def.name} (#${cleanId})`;

    const createdId = db.addService(
      category.id,
      displayName,
      desc,
      safePrice,
      minAmount,
      maxAmount,
      def.category,
      cleanId,
      def.name
    );
    existingKeys.add(cleanId.toLowerCase());
    addedCount += 1;
    addedServiceIds.push(createdId);
  }

  return { ok: true, addedCount, skippedCount, categoryId: category.id, addedServiceIds };
}

/**
 * Imports ONE specific SMS app + specific country (e.g. GrizzlySMS WhatsApp + Saudi Arabia -> api_service_id = "wa:53")
 * directly into the bot's main catalog so the admin controls the exact country offered.
 */
export function importSmsCountryServiceToBot(
  providerId: string,
  opts: {
    serviceId: string;
    serviceName: string;
    countryId: string;
    countryName: string;
    price: number;
    customName?: string;
    categoryId?: number;
  }
): {
  ok: boolean;
  serviceId?: number;
  categoryId?: number;
  alreadyExists?: boolean;
  error?: string;
} {
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'sms') {
    return { ok: false, error: 'مزود الأرقام غير معروف.' };
  }
  const cleanSvc = String(opts.serviceId ?? '').trim().toLowerCase();
  const cleanCountry = String(opts.countryId ?? '').trim();
  const cleanSvcName = String(opts.serviceName ?? cleanSvc).trim();
  const cleanCountryName = String(opts.countryName ?? cleanCountry).trim();
  if (!cleanSvc || !cleanCountry) {
    return { ok: false, error: 'يرجى تحديد التطبيق والدولة المطلوبة.' };
  }

  const structuredApiId = `${cleanSvc}:${cleanCountry}`;
  const existingMap = getImportedCountryServiceMap(def.name, cleanSvc);
  const existingId = existingMap.get(cleanCountry.toLowerCase());
  if (existingId) {
    return { ok: true, serviceId: existingId, alreadyExists: true };
  }

  let category =
    opts.categoryId && Number.isFinite(opts.categoryId)
      ? db.getCategoryById(opts.categoryId) ?? undefined
      : undefined;

  if (!category) {
    const targetCatName = `خدمات أرقام ${def.name} (API)`;
    category = db
      .getAllCategoriesAdmin()
      .find((c) => c.name.trim().toLowerCase() === targetCatName.toLowerCase());
    if (!category) {
      const newCatId = db.addCategory(
        targetCatName,
        '📲',
        `خدمات الأرقام المخصصة المستوردة عبر API من موقع ${def.name}.`
      );
      category = db.getCategoryById(newCatId) ?? undefined;
    }
  }

  if (!category) {
    return { ok: false, error: 'تعذر تحديد القسم المناسب لإضافة الخدمة.' };
  }

  const safePrice =
    Number.isFinite(opts.price) && opts.price > 0
      ? Math.max(0.01, Number(opts.price.toFixed(2)))
      : 0.75;

  const displayName =
    opts.customName?.trim() || `رقم ${cleanSvcName} — ${cleanCountryName} (${def.name})`;
  const description = `رقم تفعيل فوري لـ ${cleanSvcName} لدولة ${cleanCountryName} عبر ${def.name} (كود API: ${structuredApiId}) مع استبدال أو إلغاء فوري.`;

  const createdId = db.addService(
    category.id,
    displayName,
    description,
    safePrice,
    1,
    1,
    'sms',
    structuredApiId,
    def.name
  );

  return { ok: true, serviceId: createdId, categoryId: category.id, alreadyExists: false };
}

/**
 * Removes an imported specific SMS app + country service from the bot's catalog.
 */
export function removeSmsCountryServiceFromBot(
  providerId: string,
  serviceId: string,
  countryId: string
): { ok: boolean; removedServiceId?: number; error?: string } {
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'sms') {
    return { ok: false, error: 'مزود الأرقام غير معروف.' };
  }
  const cleanSvc = String(serviceId ?? '').trim().toLowerCase();
  const cleanCountry = String(countryId ?? '').trim().toLowerCase();
  if (!cleanSvc || !cleanCountry) {
    return { ok: false, error: 'يرجى تحديد التطبيق والدولة.' };
  }
  const existingMap = getImportedCountryServiceMap(def.name, cleanSvc);
  const existingId = existingMap.get(cleanCountry);
  if (!existingId) {
    return { ok: false, error: 'هذه الخدمة غير مضافة للبوت حالياً.' };
  }
  const deleted = db.deleteService(existingId);
  if (!deleted) {
    return { ok: false, error: 'تعذر حذف الخدمة من البوت.' };
  }
  return { ok: true, removedServiceId: existingId };
}

/**
 * Returns a quick summary of live API service counts across all 9 providers.
 */
export async function fetchAllProvidersCatalogSummary(forceRefresh = false): Promise<
  Array<{
    providerId: string;
    providerName: string;
    category: 'sms' | 'smm';
    configured: boolean;
    publicCatalogAvailable: boolean;
    totalServices: number;
    ok: boolean;
    envVar: string;
    error?: string;
  }>
> {
  const results = await Promise.all(
    PROVIDER_REGISTRY.map(async (def) => {
      const apiKey = getProviderApiKey(def);
      const isPublic = def.id === 'fivesim' || def.id === 'smspool';
      if (!apiKey && !isPublic) {
        return {
          providerId: def.id,
          providerName: def.name,
          category: def.category,
          configured: false,
          publicCatalogAvailable: false,
          totalServices: 0,
          ok: false,
          envVar: def.envVar,
          error: `بانتظار مفتاح ${def.envVar}`,
        };
      }
      const cat = await fetchProviderFullCatalog(def.id, forceRefresh);
      return {
        providerId: def.id,
        providerName: def.name,
        category: def.category,
        configured: cat.configured,
        publicCatalogAvailable: cat.publicCatalogAvailable,
        totalServices: cat.items.length,
        ok: cat.ok,
        envVar: def.envVar,
        error: cat.error,
      };
    })
  );
  return results;
}
