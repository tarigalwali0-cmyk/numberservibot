import { db } from '../db.ts';
import {
  getProviderApiKey,
  getProviderDefinition,
  PROVIDER_REGISTRY,
} from './providerRegistry.ts';
import { smsClient } from './smsService.ts';
import { smmClient } from './smmService.ts';
import { providerFetch } from './providerFetch.ts';
import {
  getFallbackHeroApps,
  parseHeroCountries,
  parseHeroServiceCountries,
} from '../../src/utils/providerCatalog.ts';
import { roundUsdPrecision } from '../../shared/currencies.ts';
import {
  buildFallbackSmmCatalog,
  buildFallbackSmsAppsCatalog,
  buildFallbackSmsCountries,
  mergeAndFilterAllProviderCatalogs,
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
      const fullId = svc.api_service_id.trim().toLowerCase();
      keys.add(fullId);
      if (fullId.includes(':')) {
        const baseCode = fullId.split(':')[0]?.trim();
        if (baseCode) keys.add(baseCode);
      }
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
  liveApi: boolean;
  isFallbackPreview: boolean;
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
      liveApi: false,
      isFallbackPreview: false,
      envVar: '',
      marginPercent: getProfitMargin(),
      items: [],
      error: 'القسم غير متاح حالياً.',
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
        liveApi: cached.liveApi,
        isFallbackPreview: !cached.liveApi,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, cached.items),
      };
    }
  }

  try {
    // 1. Hero-SMS (uses existing smsClient live catalog + fallback popular apps)
    if (def.id === 'herosms') {
      const appsRes = await smsClient.getServicesList(forceRefresh);
      const isLive = configured && appsRes.ok && !appsRes.error;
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
        liveApi: isLive,
        isFallbackPreview: !isLive,
      }));
      if (items.length > 0 && isLive) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: items.length > 0,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: false,
        liveApi: isLive,
        isFallbackPreview: !isLive,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
        error: isLive ? undefined : appsRes.error,
      };
    }

    // 2. JustAnotherPanel (uses existing smmClient live catalog + fallback reference preview if key unconfigured)
    if (def.id === 'jap') {
      const japRes = configured ? await smmClient.getServices(forceRefresh) : { ok: false, services: [], categories: [], error: undefined };
      const isLive = configured && japRes.ok && japRes.services.length > 0;
      const items: ProviderCatalogServiceItem[] = isLive
        ? japRes.services.map((svc) => ({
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
            liveApi: true,
          }))
        : buildFallbackSmmCatalog('jap', 'JustAnotherPanel', margin);
      if (items.length > 0 && isLive) {
        catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
      }
      return {
        ok: items.length > 0,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: false,
        liveApi: isLive,
        isFallbackPreview: !isLive,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, items),
        error: isLive ? undefined : japRes.error,
      };
    }

    // 3. 5sim — Live public guest products API (1,350+ services, no key required to browse!)
    if (def.protocol === '5sim-rest') {
      try {
        const res = await providerFetch(`${def.endpointUrl}/guest/products/any/any`, {
          headers: { Accept: 'application/json' },
          timeoutMs: 15000,
          retries: 2,
          fetchImpl,
        });
        if (!res.ok) {
          throw new Error(`تعذر جلب القائمة حالياً (HTTP ${res.status})`);
        }
        const raw = (await res.json()) as unknown;
        const items = parseFiveSimProducts(raw, margin);
        if (items.length > 0) {
          catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
          return {
            ok: true,
            providerId: def.id,
            providerName: def.name,
            categoryType: def.category,
            configured,
            publicCatalogAvailable: true,
            liveApi: true,
            isFallbackPreview: false,
            envVar: def.envVar,
            marginPercent: margin,
            items: attachImportedFlags(def.name, items),
          };
        }
      } catch {
        // Fallback smoothly to curated apps list if offline / blocked
      }
      const fallbackItems = buildFallbackSmsAppsCatalog(
        def.id,
        def.name,
        getFallbackHeroApps(),
        'تفعيل سريع (معاينة مرجعية)'
      );
      return {
        ok: true,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: true,
        liveApi: false,
        isFallbackPreview: true,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, fallbackItems),
      };
    }

    // 4. SMSPool — Live public retrieve_all API (1,000+ Non-VoIP services, no key required to browse!)
    if (def.protocol === 'smspool-rest') {
      try {
        const res = await providerFetch(`${def.endpointUrl}/service/retrieve_all`, {
          headers: { Accept: 'application/json' },
          timeoutMs: 15000,
          retries: 2,
          fetchImpl,
        });
        if (!res.ok) {
          throw new Error(`تعذر جلب القائمة حالياً (HTTP ${res.status})`);
        }
        const raw = (await res.json()) as unknown;
        const items = parseSmsPoolServices(raw);
        if (items.length > 0) {
          catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
          return {
            ok: true,
            providerId: def.id,
            providerName: def.name,
            categoryType: def.category,
            configured,
            publicCatalogAvailable: true,
            liveApi: true,
            isFallbackPreview: false,
            envVar: def.envVar,
            marginPercent: margin,
            items: attachImportedFlags(def.name, items),
          };
        }
      } catch {
        // Fallback smoothly
      }
      const fallbackItems = buildFallbackSmsAppsCatalog(
        def.id,
        def.name,
        getFallbackHeroApps(),
        'أرقام Non-VoIP حقيقية (معاينة مرجعية)'
      );
      return {
        ok: true,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: true,
        liveApi: false,
        isFallbackPreview: true,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, fallbackItems),
      };
    }

    // 5. GrizzlySMS (SMS-Activate compatible API)
    if (def.protocol === 'sms-activate-compat') {
      if (apiKey) {
        const url = new URL(def.endpointUrl);
        url.searchParams.set('api_key', apiKey);
        url.searchParams.set('action', 'getServicesList');
        url.searchParams.set('lang', 'en');
        const res = await providerFetch(url, { timeoutMs: 15000, retries: 2, fetchImpl });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = (await res.text()).trim();
        const parsed = JSON.parse(text) as unknown;
        const items = parseSmsActivateCatalog(parsed, def.id, def.name);
        if (items.length > 0) {
          catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
          return {
            ok: true,
            providerId: def.id,
            providerName: def.name,
            categoryType: def.category,
            configured: true,
            publicCatalogAvailable: false,
            liveApi: true,
            isFallbackPreview: false,
            envVar: def.envVar,
            marginPercent: margin,
            items: attachImportedFlags(def.name, items),
          };
        }
      }
      const fallbackItems = buildFallbackSmsAppsCatalog(
        def.id,
        def.name,
        getFallbackHeroApps(),
        'تفعيل فوري ومضمون للتطبيقات'
      );
      return {
        ok: true,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: false,
        liveApi: false,
        isFallbackPreview: true,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, fallbackItems),
      };
    }

    // 6. Vak-SMS (live when key set, curated browseable preview otherwise)
    if (def.protocol === 'vaksms-rest') {
      if (apiKey) {
        const url = new URL(`${def.endpointUrl}/getCountNumberList/`);
        url.searchParams.set('apiKey', apiKey);
        url.searchParams.set('country', 'ru');
        url.searchParams.set('price', 'true');
        const res = await providerFetch(url, { timeoutMs: 15000, retries: 2, fetchImpl });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
            category: 'أرقام اقتصادية فورية',
            basePrice: price,
            sellPrice: price > 0 ? roundUsdPrecision(price * (1 + margin / 100)) : 0,
            currency: 'RUB',
            quantityAvailable: count,
            liveApi: true,
          });
        }
        if (items.length > 0) {
          catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
          return {
            ok: true,
            providerId: def.id,
            providerName: def.name,
            categoryType: def.category,
            configured: true,
            publicCatalogAvailable: false,
            liveApi: true,
            isFallbackPreview: false,
            envVar: def.envVar,
            marginPercent: margin,
            items: attachImportedFlags(def.name, items),
          };
        }
      }
      const fallbackItems = buildFallbackSmsAppsCatalog(
        def.id,
        def.name,
        getFallbackHeroApps(),
        'أرقام اقتصادية فورية (معاينة مرجعية)'
      );
      return {
        ok: true,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: false,
        liveApi: false,
        isFallbackPreview: true,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, fallbackItems),
      };
    }

    // 7. SMM Panel API v2 (Peakerr, SMMKings, BulkFollows)
    if (def.protocol === 'smm-v2') {
      if (apiKey) {
        const body = new URLSearchParams({ key: apiKey, action: 'services' });
        const res = await providerFetch(def.endpointUrl, {
          method: 'POST',
          body,
          timeoutMs: 25000,
          retries: 2,
          fetchImpl,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw = (await res.json()) as unknown;
        if (Array.isArray(raw)) {
          const items = parseSmmV2Catalog(raw, def.id, def.name, margin);
          if (items.length > 0) {
            catalogCache.set(def.id, { items, fetchedAt: Date.now(), liveApi: true });
            return {
              ok: true,
              providerId: def.id,
              providerName: def.name,
              categoryType: def.category,
              configured: true,
              publicCatalogAvailable: false,
              liveApi: true,
              isFallbackPreview: false,
              envVar: def.envVar,
              marginPercent: margin,
              items: attachImportedFlags(def.name, items),
            };
          }
        }
      }
      const fallbackItems = buildFallbackSmmCatalog(def.id, def.name, margin);
      return {
        ok: true,
        providerId: def.id,
        providerName: def.name,
        categoryType: def.category,
        configured,
        publicCatalogAvailable: false,
        liveApi: false,
        isFallbackPreview: true,
        envVar: def.envVar,
        marginPercent: margin,
        items: attachImportedFlags(def.name, fallbackItems),
      };
    }

    return {
      ok: false,
      providerId: def.id,
      providerName: def.name,
      categoryType: def.category,
      configured,
      publicCatalogAvailable: false,
      liveApi: false,
      isFallbackPreview: false,
      envVar: def.envVar,
      marginPercent: margin,
      items: [],
      error: 'الخدمة غير مدعومة حالياً.',
    };
  } catch (err) {
    // Even on transient network error, serve fallback reference catalog cleanly so Dashboard stays usable
    const fallbackItems =
      def.category === 'sms'
        ? buildFallbackSmsAppsCatalog(def.id, def.name, getFallbackHeroApps())
        : buildFallbackSmmCatalog(def.id, def.name, margin);
    return {
      ok: fallbackItems.length > 0,
      providerId: def.id,
      providerName: def.name,
      categoryType: def.category,
      configured,
      publicCatalogAvailable,
      liveApi: false,
      isFallbackPreview: fallbackItems.length > 0,
      envVar: def.envVar,
      marginPercent: margin,
      items: attachImportedFlags(def.name, fallbackItems),
      error:
        err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'تعذر جلب القائمة حالياً. يرجى المحاولة لاحقاً.')
          : 'تعذر جلب القائمة حالياً. يرجى المحاولة لاحقاً.',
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
    return { ok: false, countries: [], error: 'قسم الأرقام غير صالح.' };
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
      const res = await providerFetch(url, {
        headers: { Accept: 'application/json' },
        timeoutMs: 15000,
        retries: 2,
        fetchImpl,
      });
      if (!res.ok) throw new Error(`تعذر جلب الأسعار حالياً (HTTP ${res.status})`);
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
        countries.length === 0 ? 'لا تتوفر دول متاحة لهذه الخدمة حالياً.' : undefined
      );
    }

    if (def.protocol === 'smspool-rest') {
      const url = new URL(`${def.endpointUrl}/request/suggested_countries`);
      url.searchParams.set('service', cleanService);
      const res = await providerFetch(url, {
        headers: { Accept: 'application/json' },
        timeoutMs: 15000,
        retries: 2,
        fetchImpl,
      });
      if (!res.ok) throw new Error(`تعذر جلب الأسعار حالياً (HTTP ${res.status})`);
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
        countries.length === 0 ? 'لا تتوفر دول متاحة لهذه الخدمة حالياً.' : undefined
      );
    }

    if (def.protocol === 'sms-activate-compat') {
      const apiKey = getProviderApiKey(def);
      if (!apiKey) {
        return {
          ...finalizeCountryList(
            def.id,
            def.name,
            cleanService,
            buildFallbackSmsCountries(def.id, margin),
            includeHidden,
            true
          ),
          isFallbackPreview: true,
        } as ReturnType<typeof finalizeCountryList> & { isFallbackPreview?: boolean };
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
        providerFetch(countriesUrl, { timeoutMs: 15000, retries: 2, fetchImpl }).catch(() => null),
        providerFetch(pricesUrl, { timeoutMs: 15000, retries: 2, fetchImpl }),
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
        const topRes = await providerFetch(topUrl, { timeoutMs: 15000, retries: 1, fetchImpl });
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
          ? 'لا تتوفر دول شاغرة حالياً لهذه الخدمة.'
          : undefined
      );
    }

    if (def.protocol === 'vaksms-rest') {
      return finalizeCountryList(
        def.id,
        def.name,
        cleanService,
        buildFallbackSmsCountries('vaksms', margin),
        includeHidden,
        true
      );
    }

    return finalizeCountryList(
      def.id,
      def.name,
      cleanService,
      buildFallbackSmsCountries(def.id, margin),
      includeHidden,
      true
    );
  } catch (err) {
    // Graceful fallback countries so testing and browsing remain uninterrupted
    return finalizeCountryList(
      def.id,
      def.name,
      cleanService,
      buildFallbackSmsCountries(def.id, margin),
      includeHidden,
      true,
      err instanceof Error
        ? (db.redactProviderSensitiveText(err.message) ?? 'تعذر جلب الدول المباشرة، يتم عرض دول مرجعية للتجربة.')
        : 'تعذر جلب الدول المباشرة، يتم عرض دول مرجعية للتجربة.'
    );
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
    replyMessage?: string | null;
  }>,
  opts?: {
    categoryId?: number;
    allowDuplicateAcrossCategories?: boolean;
    customName?: string;
    replyMessage?: string | null;
    addToMainMenu?: boolean;
    buttonLabel?: string;
    buttonRowWidth?: 'full' | 'half';
  }
): {
  ok: boolean;
  addedCount: number;
  skippedCount: number;
  categoryId?: number;
  addedServiceIds?: number[];
  addedButtons?: number;
  error?: string;
} {
  const def = getProviderDefinition(providerId);
  if (!def) {
    return { ok: false, addedCount: 0, skippedCount: 0, error: 'القسم غير معروف.' };
  }
  if (!Array.isArray(servicesToImport) || servicesToImport.length === 0) {
    return { ok: false, addedCount: 0, skippedCount: 0, error: 'لم يتم تحديد أي خدمات للاستيراد.' };
  }

  const explicitCategoryId =
    opts?.categoryId !== undefined && Number.isFinite(opts.categoryId)
      ? Math.trunc(opts.categoryId)
      : undefined;

  let resolvedCategoryId = 0;
  if (explicitCategoryId === 0) {
    resolvedCategoryId = 0;
  } else if (explicitCategoryId && explicitCategoryId > 0) {
    const existingCat = db.getCategoryById(explicitCategoryId);
    if (!existingCat) {
      return { ok: false, addedCount: 0, skippedCount: 0, error: 'تعذر تحديد القسم المستهدف.' };
    }
    resolvedCategoryId = existingCat.id;
  } else if (opts?.addToMainMenu) {
    // Publishing directly as a bot button: keep standalone without linking to any category
    resolvedCategoryId = 0;
  } else {
    const targetCatName =
      def.category === 'sms' ? 'خدمات الأرقام الفورية' : 'خدمات السوشيال ميديا';
    const targetIcon = def.category === 'sms' ? '📲' : '🚀';

    let category = db
      .getAllCategoriesAdmin()
      .find((c) => c.name.trim().toLowerCase() === targetCatName.toLowerCase());
    if (!category) {
      const newCatId = db.addCategory(
        targetCatName,
        targetIcon,
        'جميع الخدمات المباشرة المضافة للبوت للتنفيذ الفوري.'
      );
      category = db.getCategoryById(newCatId) ?? undefined;
    }
    if (!category) {
      return { ok: false, addedCount: 0, skippedCount: 0, error: 'تعذر إنشاء أو تحديد القسم المستهدف.' };
    }
    resolvedCategoryId = category.id;
  }

  // Deduplicate within the target category (or globally across that provider if not attaching to a custom button section)
  const targetProviderKey = normalizeProviderKey(def.name);
  const existingKeys = new Set<string>();
  for (const svc of db.getAllServicesAdmin(true)) {
    const pName = normalizeProviderKey(svc.provider_name ?? '');
    if (pName !== targetProviderKey || !svc.api_service_id) continue;
    if (
      explicitCategoryId &&
      explicitCategoryId > 0 &&
      svc.category_id !== resolvedCategoryId &&
      opts?.allowDuplicateAcrossCategories !== false
    ) {
      continue;
    }
    existingKeys.add(svc.api_service_id.trim().toLowerCase());
  }

  let addedCount = 0;
  let skippedCount = 0;
  let addedButtons = 0;
  const addedServiceIds: number[] = [];
  const existingButtons = db.getBotButtons(true);
  const existingSvcBtnSet = new Set(
    existingButtons
      .filter((b) => b.target_type === 'service')
      .map((b) => b.target_value.trim())
  );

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
        ? Math.max(0.00001, roundUsdPrecision((rawRate / 1000) * minAmount))
        : Math.max(0.00001, roundUsdPrecision(rawRate));

    const customNameSingle =
      servicesToImport.length === 1 && opts?.customName?.trim()
        ? opts.customName.trim()
        : '';

    const displayName =
      customNameSingle ||
      (def.category === 'sms' ? `تفعيل ${cleanName}` : cleanName);

    const desc =
      def.category === 'sms'
        ? `خدمة تفعيل رسمية فورية (كود: ${cleanId})`
        : `${item.category ? `${item.category} • ` : ''}خدمة تنفيذ فوري (#${cleanId})`;

    const replyMsg = (item.replyMessage ?? opts?.replyMessage ?? '').trim() || null;

    const createdId = db.addService(
      resolvedCategoryId,
      displayName,
      desc,
      safePrice,
      minAmount,
      maxAmount,
      def.category,
      cleanId,
      def.name,
      replyMsg
    );
    existingKeys.add(cleanId.toLowerCase());
    addedCount += 1;
    addedServiceIds.push(createdId);

    if (opts?.addToMainMenu && !existingSvcBtnSet.has(String(createdId))) {
      db.addBotButton({
        label: opts.buttonLabel?.trim() || `${def.category === 'sms' ? '📲' : '⚡'} ${displayName.slice(0, 48)}`,
        target_type: 'service',
        target_value: String(createdId),
        reply_message: replyMsg,
        row_width: opts.buttonRowWidth === 'full' ? 'full' : 'half',
        is_active: true,
      });
      existingSvcBtnSet.add(String(createdId));
      addedButtons += 1;
    }
  }

  return {
    ok: true,
    addedCount,
    skippedCount,
    categoryId: resolvedCategoryId,
    addedServiceIds,
    addedButtons,
  };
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
    replyMessage?: string | null;
    addToMainMenu?: boolean;
    buttonLabel?: string;
    buttonRowWidth?: 'full' | 'half';
  }
): {
  ok: boolean;
  serviceId?: number;
  categoryId?: number;
  botButtonId?: number;
  alreadyExists?: boolean;
  error?: string;
} {
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'sms') {
    return { ok: false, error: 'قسم الأرقام غير معروف.' };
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

  const explicitCatId =
    opts.categoryId !== undefined && Number.isFinite(opts.categoryId)
      ? Math.trunc(opts.categoryId)
      : undefined;

  let resolvedCategoryId = 0;
  if (explicitCatId === 0) {
    resolvedCategoryId = 0;
  } else if (explicitCatId && explicitCatId > 0) {
    const existingCat = db.getCategoryById(explicitCatId);
    if (!existingCat) {
      return { ok: false, error: 'تعذر تحديد القسم المناسب لإضافة الخدمة.' };
    }
    resolvedCategoryId = existingCat.id;
  } else if (opts.addToMainMenu) {
    resolvedCategoryId = 0;
  } else {
    const targetCatName = 'خدمات الأرقام الفورية';
    let category = db
      .getAllCategoriesAdmin()
      .find((c) => c.name.trim().toLowerCase() === targetCatName.toLowerCase());
    if (!category) {
      const newCatId = db.addCategory(
        targetCatName,
        '📲',
        'خدمات الأرقام المخصصة للتفعيل الفوري.'
      );
      category = db.getCategoryById(newCatId) ?? undefined;
    }
    if (!category) {
      return { ok: false, error: 'تعذر تحديد القسم المناسب لإضافة الخدمة.' };
    }
    resolvedCategoryId = category.id;
  }

  const safePrice =
    Number.isFinite(opts.price) && opts.price > 0
      ? Math.max(0.00001, roundUsdPrecision(opts.price))
      : 0.75;

  const displayName =
    opts.customName?.trim() || `رقم ${cleanSvcName} — ${cleanCountryName}`;
  const description = `رقم تفعيل فوري لـ ${cleanSvcName} لدولة ${cleanCountryName} (كود: ${structuredApiId}) مع استبدال أو إلغاء فوري.`;
  const replyMsg = (opts.replyMessage ?? '').trim() || null;

  const createdId = db.addService(
    resolvedCategoryId,
    displayName,
    description,
    safePrice,
    1,
    1,
    'sms',
    structuredApiId,
    def.name,
    replyMsg
  );

  let botButtonId: number | undefined;
  if (opts.addToMainMenu) {
    const btn = db.addBotButton({
      label: opts.buttonLabel?.trim() || `📲 ${displayName.slice(0, 48)}`,
      target_type: 'service',
      target_value: String(createdId),
      reply_message: replyMsg,
      row_width: opts.buttonRowWidth === 'full' ? 'full' : 'half',
      is_active: true,
    });
    botButtonId = btn.id;
  }

  return {
    ok: true,
    serviceId: createdId,
    categoryId: resolvedCategoryId,
    botButtonId,
    alreadyExists: false,
  };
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
    return { ok: false, error: 'قسم الأرقام غير معروف.' };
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
 * Returns a quick summary of live API & preview service counts across all 9 providers.
 */
export async function fetchAllProvidersCatalogSummary(forceRefresh = false): Promise<
  Array<{
    providerId: string;
    providerName: string;
    category: 'sms' | 'smm';
    configured: boolean;
    publicCatalogAvailable: boolean;
    liveApi: boolean;
    isFallbackPreview: boolean;
    totalServices: number;
    ok: boolean;
    envVar: string;
    error?: string;
  }>
> {
  const results = await Promise.all(
    PROVIDER_REGISTRY.map(async (def) => {
      const cat = await fetchProviderFullCatalog(def.id, forceRefresh);
      return {
        providerId: def.id,
        providerName: def.name,
        category: def.category,
        configured: cat.configured,
        publicCatalogAvailable: cat.publicCatalogAvailable,
        liveApi: cat.liveApi,
        isFallbackPreview: cat.isFallbackPreview,
        totalServices: cat.items.length,
        ok: cat.ok,
        envVar: def.envVar,
        error: cat.error,
      };
    })
  );
  return results;
}

/**
 * Fetches & merges catalogs across ALL 9 linked provider websites into a single unified filterable feed.
 */
export async function fetchUnifiedAllProvidersCatalog(opts?: {
  providerId?: string;
  serviceType?: 'all' | 'sms' | 'smm';
  importedFilter?: 'all' | 'imported' | 'not_imported';
  category?: string;
  q?: string;
  page?: number;
  limit?: number;
  forceRefresh?: boolean;
}): Promise<{
  ok: boolean;
  items: ProviderCatalogServiceItem[];
  categories: string[];
  total: number;
  filteredTotal: number;
  importedTotal: number;
  smsTotal: number;
  smmTotal: number;
  page: number;
  limit: number;
  totalPages: number;
  providers: Awaited<ReturnType<typeof fetchAllProvidersCatalogSummary>>;
}> {
  const forceRefresh = Boolean(opts?.forceRefresh);
  const targetProvider = (opts?.providerId ?? 'all').trim().toLowerCase();

  const catalogs = await Promise.all(
    PROVIDER_REGISTRY.map((def) => fetchProviderFullCatalog(def.id, forceRefresh))
  );

  const providers = catalogs.map((cat) => ({
    providerId: cat.providerId,
    providerName: cat.providerName,
    category: cat.categoryType,
    configured: cat.configured,
    publicCatalogAvailable: cat.publicCatalogAvailable,
    liveApi: cat.liveApi,
    isFallbackPreview: cat.isFallbackPreview,
    totalServices: cat.items.length,
    ok: cat.ok,
    envVar: cat.envVar,
    error: cat.error,
  }));

  const combinedItems = catalogs.flatMap((cat) => cat.items);
  const filtered = mergeAndFilterAllProviderCatalogs(combinedItems, {
    providerId: targetProvider,
    serviceType: opts?.serviceType ?? 'all',
    importedFilter: opts?.importedFilter ?? 'all',
    category: opts?.category ?? 'all',
    q: opts?.q ?? '',
    page: opts?.page ?? 1,
    limit: opts?.limit ?? 30,
  });

  return {
    ok: true,
    ...filtered,
    providers,
  };
}
