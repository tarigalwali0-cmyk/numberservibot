import {
  applyProfitMargin,
  parseHeroServicesList,
  parseJapServices,
} from './providerCatalog.ts';

export interface ProviderCatalogServiceItem {
  id: string;
  providerId: string;
  providerName: string;
  categoryType: 'sms' | 'smm';
  name: string;
  englishName?: string;
  category: string;
  basePrice: number;
  sellPrice: number;
  currency: string;
  quantityAvailable?: number;
  min?: number;
  max?: number;
  refill?: boolean;
  cancel?: boolean;
  imported?: boolean;
}

export interface ProviderCountryPriceItem {
  countryId: string;
  countryName: string;
  operator?: string;
  cost: number;
  sellPrice: number;
  count: number;
  currency: string;
}

const POPULAR_SMS_SLUGS = [
  'whatsapp',
  'telegram',
  'google',
  'openai',
  'chatgpt',
  'facebook',
  'instagram',
  'tiktok',
  'twitter',
  'discord',
  'paypal',
  'snapchat',
  'amazon',
  'microsoft',
  'apple',
  'uber',
  'steam',
  'viber',
];

function prettifySlug(raw: string): string {
  const clean = raw.trim();
  if (!clean) return raw;
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Parses 5sim GET /v1/guest/products/any/any response:
 * { "whatsapp": { "Category": "activation", "Qty": 82892448, "Price": 0.06 }, ... }
 */
export function parseFiveSimProducts(
  raw: unknown,
  marginPercent: number
): ProviderCatalogServiceItem[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const entries = Object.entries(raw as Record<string, unknown>);
  const items: ProviderCatalogServiceItem[] = [];

  for (const [slug, val] of entries) {
    if (!val || typeof val !== 'object') continue;
    const rec = val as Record<string, unknown>;
    const qty = Number.parseInt(String(rec.Qty ?? rec.qty ?? 0), 10) || 0;
    const price = Number.parseFloat(String(rec.Price ?? rec.price ?? 0)) || 0;
    const cat = String(rec.Category ?? rec.category ?? 'activation').trim() || 'activation';
    if (!slug.trim()) continue;

    items.push({
      id: slug.trim().toLowerCase(),
      providerId: 'fivesim',
      providerName: '5sim',
      categoryType: 'sms',
      name: prettifySlug(slug),
      englishName: slug.trim(),
      category: cat === 'hosting' ? 'تأجير طويل (Hosting)' : 'تفعيل فوري (Activation)',
      basePrice: Number(price.toFixed(4)),
      sellPrice: price > 0 ? applyProfitMargin(price, marginPercent) : 0,
      currency: 'USD',
      quantityAvailable: qty,
    });
  }

  return items.sort((a, b) => {
    const aPop = POPULAR_SMS_SLUGS.indexOf(a.id);
    const bPop = POPULAR_SMS_SLUGS.indexOf(b.id);
    if (aPop !== -1 && bPop !== -1) return aPop - bPop;
    if (aPop !== -1) return -1;
    if (bPop !== -1) return 1;
    return (b.quantityAvailable ?? 0) - (a.quantityAvailable ?? 0);
  });
}

/**
 * Parses 5sim GET /v1/guest/prices?product=<slug> response:
 * { "whatsapp": { "afghanistan": { "virtual34": { "cost": 0.7692, "count": 277300 } } } }
 */
export function parseFiveSimProductPrices(
  raw: unknown,
  productSlug: string,
  marginPercent: number
): ProviderCountryPriceItem[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const root = raw as Record<string, unknown>;
  const productData = (root[productSlug] ?? root[productSlug.toLowerCase()]) as
    | Record<string, unknown>
    | undefined;
  if (!productData || typeof productData !== 'object') return [];

  const result: ProviderCountryPriceItem[] = [];
  for (const [countryKey, operatorsObj] of Object.entries(productData)) {
    if (!operatorsObj || typeof operatorsObj !== 'object') continue;
    let bestCost = Number.POSITIVE_INFINITY;
    let totalCount = 0;
    let bestOperator = '';

    for (const [opName, opVal] of Object.entries(operatorsObj as Record<string, unknown>)) {
      if (!opVal || typeof opVal !== 'object') continue;
      const rec = opVal as Record<string, unknown>;
      const count = Number.parseInt(String(rec.count ?? 0), 10) || 0;
      const cost = Number.parseFloat(String(rec.cost ?? 0)) || 0;
      if (count > 0) {
        totalCount += count;
        if (cost > 0 && cost < bestCost) {
          bestCost = cost;
          bestOperator = opName;
        }
      }
    }

    if (totalCount > 0 && Number.isFinite(bestCost)) {
      result.push({
        countryId: countryKey,
        countryName: prettifySlug(countryKey),
        operator: bestOperator || undefined,
        cost: Number(bestCost.toFixed(4)),
        sellPrice: applyProfitMargin(bestCost, marginPercent),
        count: totalCount,
        currency: 'USD',
      });
    }
  }

  return result.sort((a, b) => a.sellPrice - b.sellPrice);
}

/**
 * Parses SMSPool GET /service/retrieve_all response:
 * [ { "ID": 1012, "name": "WhatsApp", "favourite": 0 }, ... ]
 */
export function parseSmsPoolServices(raw: unknown): ProviderCatalogServiceItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ProviderCatalogServiceItem[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = String(rec.ID ?? rec.id ?? '').trim();
    const name = String(rec.name ?? '').trim();
    if (!id || !name) continue;

    items.push({
      id,
      providerId: 'smspool',
      providerName: 'SMSPool',
      categoryType: 'sms',
      name,
      englishName: name,
      category: 'أرقام Non-VoIP حقيقية',
      basePrice: 0,
      sellPrice: 0,
      currency: 'USD',
    });
  }

  return items.sort((a, b) => {
    const aLower = a.name.toLowerCase();
    const bLower = b.name.toLowerCase();
    const aPop = POPULAR_SMS_SLUGS.findIndex((p) => aLower.includes(p));
    const bPop = POPULAR_SMS_SLUGS.findIndex((p) => bLower.includes(p));
    if (aPop !== -1 && bPop !== -1) return aPop - bPop;
    if (aPop !== -1) return -1;
    if (bPop !== -1) return 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Parses SMSPool GET /request/suggested_countries?service=<id> response:
 * [ { "pool": 7, "country_id": 1, "name": "United States", "short_name": "US", "price": "1.56" }, ... ]
 */
export function parseSmsPoolSuggestedCountries(
  raw: unknown,
  marginPercent: number
): ProviderCountryPriceItem[] {
  if (!Array.isArray(raw)) return [];
  const bestByCountry = new Map<string, ProviderCountryPriceItem>();

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const countryId = String(rec.country_id ?? rec.ID ?? '').trim();
    const countryName = String(rec.name ?? '').trim();
    const cost = Number.parseFloat(String(rec.price ?? 0)) || 0;
    const pool = rec.pool !== undefined ? `Pool #${rec.pool}` : undefined;
    if (!countryId || !countryName || cost <= 0) continue;

    const existing = bestByCountry.get(countryId);
    if (!existing || cost < existing.cost) {
      bestByCountry.set(countryId, {
        countryId,
        countryName,
        operator: pool,
        cost: Number(cost.toFixed(4)),
        sellPrice: applyProfitMargin(cost, marginPercent),
        count: 100,
        currency: 'USD',
      });
    }
  }

  return Array.from(bestByCountry.values()).sort((a, b) => a.sellPrice - b.sellPrice);
}

/**
 * Parses SMS-Activate compatible service lists (Hero-SMS & GrizzlySMS) into unified items.
 */
export function parseSmsActivateCatalog(
  raw: unknown,
  providerId: string,
  providerName: string
): ProviderCatalogServiceItem[] {
  const apps = parseHeroServicesList(raw);
  return apps.map((app) => ({
    id: app.code,
    providerId,
    providerName,
    categoryType: 'sms',
    name: app.arabicName,
    englishName: app.name,
    category: 'تفعيل SMS فوري',
    basePrice: 0,
    sellPrice: 0,
    currency: 'USD',
  }));
}

/**
 * Parses SMM Panel API v2 service lists (JAP, Peakerr, SMMKings, BulkFollows) into unified items.
 */
export function parseSmmV2Catalog(
  raw: unknown,
  providerId: string,
  providerName: string,
  marginPercent: number
): ProviderCatalogServiceItem[] {
  const services = parseJapServices(raw, marginPercent);
  return services.map((svc) => ({
    id: svc.service,
    providerId,
    providerName,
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
}

export function filterAndPaginateCatalog(
  items: ProviderCatalogServiceItem[],
  opts: { category?: string; q?: string; page?: number; limit?: number }
): {
  items: ProviderCatalogServiceItem[];
  categories: string[];
  total: number;
  filteredTotal: number;
  page: number;
  limit: number;
  totalPages: number;
} {
  const categories = Array.from(new Set(items.map((i) => i.category).filter(Boolean)));
  const cleanCat = (opts.category ?? 'all').trim();
  const cleanQ = (opts.q ?? '').trim().toLowerCase();

  const filtered = items.filter((item) => {
    if (cleanCat && cleanCat !== 'all' && item.category !== cleanCat) return false;
    if (
      cleanQ &&
      !item.name.toLowerCase().includes(cleanQ) &&
      !(item.englishName ?? '').toLowerCase().includes(cleanQ) &&
      !item.id.toLowerCase().includes(cleanQ) &&
      !item.category.toLowerCase().includes(cleanQ)
    ) {
      return false;
    }
    return true;
  });

  const limit = Math.min(100, Math.max(10, opts.limit ?? 24));
  const totalPages = Math.max(1, Math.ceil(filtered.length / limit));
  const page = Math.min(totalPages, Math.max(1, opts.page ?? 1));
  const start = (page - 1) * limit;

  return {
    items: filtered.slice(start, start + limit),
    categories,
    total: items.length,
    filteredTotal: filtered.length,
    page,
    limit,
    totalPages,
  };
}
