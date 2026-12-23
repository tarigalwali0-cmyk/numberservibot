export interface HeroAppItem {
  code: string;
  name: string;
  arabicName: string;
}

export interface HeroCountryItem {
  id: string;
  eng: string;
  rus?: string;
  arabicName: string;
  visible: boolean;
}

export interface HeroCountryPriceItem {
  countryId: string;
  countryName: string;
  arabicCountryName: string;
  cost: number; // Provider base cost ($)
  sellPrice: number; // After admin profit margin ($)
  count: number; // Available numbers count
}

export interface JapServiceItem {
  service: string;
  name: string;
  type: string;
  category: string;
  rate: number; // Provider rate per 1000 ($)
  sellRate: number; // After admin profit margin per 1000 ($)
  min: number;
  max: number;
  refill: boolean;
  cancel: boolean;
}

const ARABIC_APP_NAMES: Record<string, string> = {
  wa: 'واتساب (WhatsApp)',
  tg: 'تليجرام (Telegram)',
  go: 'جوجل / يوتيوب / جيميل',
  ig: 'إنستغرام + ثريدز',
  fb: 'فيسبوك (Facebook)',
  lf: 'تيك توك (TikTok)',
  tw: 'إكس / تويتر (X)',
  dr: 'أوبن إيه آي (ChatGPT / OpenAI)',
  fu: 'سناب شات (Snapchat)',
  ds: 'ديسكورد (Discord)',
  am: 'أمازون (Amazon)',
  ts: 'باي بال (PayPal)',
  mm: 'مايكروسوفت (Microsoft)',
  wx: 'آبل (Apple)',
  ub: 'أوبر (Uber)',
  vi: 'فايبر (Viber)',
  me: 'لاين (Line)',
  wb: 'وي شات (WeChat)',
  oi: 'تيندر (Tinder)',
  nf: 'نتفليكس (Netflix)',
  dh: 'إيباي (eBay)',
  ka: 'شوبي (Shopee)',
  hw: 'علي باي (Alipay)',
  nv: 'نيفر (Naver)',
  tn: 'لينكد إن (LinkedIn)',
  vk: 'في كي (VK)',
  ok: 'أوكي (OK.ru)',
  ya: 'ياندكس (Yandex)',
  ot: 'أي تطبيق آخر (Any other)',
  full: 'تأجير رقم كامل (Full rent)',
};

const ARABIC_COUNTRY_NAMES: Record<string, string> = {
  '0': 'روسيا',
  '1': 'أوكرانيا',
  '2': 'كازاخستان',
  '3': 'الصين',
  '4': 'الفلبين',
  '5': 'ميانمار',
  '6': 'إندونيسيا',
  '7': 'ماليزيا',
  '10': 'فيتنام',
  '12': 'الولايات المتحدة (افتراضي)',
  '15': 'بولندا',
  '16': 'المملكة المتحدة (بريطانيا)',
  '21': 'مصر',
  '22': 'الهند',
  '23': 'أيرلندا',
  '30': 'اليمن',
  '31': 'جنوب أفريقيا',
  '32': 'رومانيا',
  '33': 'كولومبيا',
  '36': 'كندا',
  '37': 'المغرب',
  '43': 'ألمانيا',
  '45': 'فرنسا',
  '48': 'هولندا',
  '52': 'تايلاند',
  '53': 'السعودية',
  '54': 'المكسيك',
  '56': 'إسبانيا',
  '58': 'الجزائر',
  '62': 'تركيا',
  '66': 'باكستان',
  '73': 'البرازيل',
  '78': 'فرنسا',
  '86': 'إيطاليا',
  '95': 'الإمارات',
  '98': 'العراق',
  '100': 'الكويت',
  '107': 'عُمان',
  '111': 'قطر',
  '116': 'الأردن',
  '129': 'اليونان',
  '145': 'البحرين',
  '153': 'لبنان',
  '175': 'أستراليا',
  '187': 'الولايات المتحدة (USA)',
};

export function applyProfitMargin(basePrice: number, marginPercent: number): number {
  const safeBase = Number.isFinite(basePrice) && basePrice > 0 ? basePrice : 0;
  const safeMargin = Number.isFinite(marginPercent) && marginPercent >= 0 ? marginPercent : 0;
  const withMargin = safeBase * (1 + safeMargin / 100);
  const rounded = Math.round((withMargin + Number.EPSILON) * 100_000) / 100_000;
  return safeBase > 0 ? Math.max(0.00001, rounded) : 0;
}

export function calculateSmmTotalCost(
  ratePer1000: number,
  quantity: number,
  marginPercent: number
): number {
  const safeRate = Number.isFinite(ratePer1000) && ratePer1000 > 0 ? ratePer1000 : 0;
  const safeQty = Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
  const safeMargin = Number.isFinite(marginPercent) && marginPercent >= 0 ? marginPercent : 0;
  const rawCost = (safeRate / 1000) * safeQty * (1 + safeMargin / 100);
  const rounded = Math.round((rawCost + Number.EPSILON) * 100_000) / 100_000;
  return safeRate > 0 && safeQty > 0 ? Math.max(0.00001, rounded) : 0;
}

export function getArabicAppName(code: string, fallbackName: string): string {
  const key = code.trim().toLowerCase();
  return ARABIC_APP_NAMES[key] || fallbackName.trim() || code;
}

export function getArabicCountryName(countryId: string, fallbackName: string): string {
  return ARABIC_COUNTRY_NAMES[String(countryId)] || fallbackName.trim() || `دولة #${countryId}`;
}

export function parseHeroServicesList(raw: unknown): HeroAppItem[] {
  let list: Array<{ code?: string; name?: string }> = [];
  if (raw && typeof raw === 'object' && Array.isArray((raw as { services?: unknown }).services)) {
    list = (raw as { services: Array<{ code?: string; name?: string }> }).services;
  } else if (Array.isArray(raw)) {
    list = raw as Array<{ code?: string; name?: string }>;
  }

  const seen = new Set<string>();
  const parsed: HeroAppItem[] = [];
  for (const item of list) {
    const code = String(item?.code ?? '').trim();
    const name = String(item?.name ?? '').trim();
    if (!code || !name || seen.has(code)) continue;
    seen.add(code);
    parsed.push({
      code,
      name,
      arabicName: getArabicAppName(code, name),
    });
  }

  // Put popular messaging & social apps first, then alphabetical
  const priorityOrder = ['wa', 'tg', 'go', 'ig', 'lf', 'fb', 'tw', 'dr', 'fu', 'ds', 'ts', 'am', 'mm', 'wx', 'ub', 'vi', 'ot'];
  parsed.sort((a, b) => {
    const ia = priorityOrder.indexOf(a.code.toLowerCase());
    const ib = priorityOrder.indexOf(b.code.toLowerCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.name.localeCompare(b.name);
  });

  return parsed;
}

export function getFallbackHeroApps(): HeroAppItem[] {
  const englishLabels: Record<string, string> = {
    wa: 'WhatsApp',
    tg: 'Telegram',
    go: 'Google, YouTube, Gmail',
    ig: 'Instagram + Threads',
    fb: 'Facebook',
    lf: 'TikTok / Douyin',
    tw: 'X (Twitter)',
    dr: 'OpenAI / ChatGPT',
    fu: 'Snapchat',
    ds: 'Discord',
    am: 'Amazon',
    ts: 'PayPal',
    mm: 'Microsoft',
    wx: 'Apple',
    ub: 'Uber',
    vi: 'Viber',
    me: 'Line Messenger',
    wb: 'WeChat',
    oi: 'Tinder',
    nf: 'Netflix',
    dh: 'eBay',
    ka: 'Shopee',
    hw: 'Alipay',
    nv: 'Naver',
    tn: 'LinkedIn',
    vk: 'VK.com',
    ok: 'OK.ru',
    ya: 'Yandex',
    ot: 'Any other',
    full: 'Full rent',
  };
  return Object.entries(ARABIC_APP_NAMES).map(([code, arabicName]) => ({
    code,
    name: englishLabels[code] || code.toUpperCase(),
    arabicName,
  }));
}

export function parseHeroCountries(raw: unknown): Map<string, HeroCountryItem> {
  const map = new Map<string, HeroCountryItem>();
  if (!raw || typeof raw !== 'object') return map;

  const entries = Array.isArray(raw)
    ? raw.map((item, idx) => [String((item as { id?: unknown })?.id ?? idx), item] as const)
    : Object.entries(raw as Record<string, unknown>);

  for (const [key, val] of entries) {
    if (!val || typeof val !== 'object') continue;
    const obj = val as { id?: number | string; eng?: string; rus?: string; visible?: number | boolean };
    const id = String(obj.id ?? key).trim();
    const eng = String(obj.eng ?? obj.rus ?? `Country ${id}`).trim();
    const visible = obj.visible === undefined ? true : Boolean(Number(obj.visible));
    map.set(id, {
      id,
      eng,
      rus: obj.rus,
      arabicName: getArabicCountryName(id, eng),
      visible,
    });
  }
  return map;
}

/**
 * Parses either Hero-SMS `getTopCountriesByService` (object keyed by rank or countryId)
 * or `getPrices&service=<code>` (object keyed by countryId -> { [service]: { cost, count } }).
 */
export function parseHeroServiceCountries(
  raw: unknown,
  serviceCode: string,
  countriesMap: Map<string, HeroCountryItem>,
  marginPercent: number
): HeroCountryPriceItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const results: HeroCountryPriceItem[] = [];
  const seen = new Set<string>();

  const values = Array.isArray(raw) ? raw : Object.entries(raw as Record<string, unknown>);

  for (const entry of values) {
    let countryId = '';
    let cost = 0;
    let count = 0;

    if (Array.isArray(entry)) {
      const [key, value] = entry;
      if (!value || typeof value !== 'object') continue;
      const obj = value as Record<string, unknown>;

      // Format A: getTopCountriesByService -> { "0": { country: 187, count: 500, price: 0.45, retail_price: 0.55 } }
      if ('country' in obj && ('price' in obj || 'retail_price' in obj || 'cost' in obj)) {
        countryId = String(obj.country);
        cost = Number.parseFloat(String(obj.price ?? obj.retail_price ?? obj.cost ?? '0'));
        count = Number.parseInt(String(obj.count ?? '0'), 10) || 0;
      } else {
        // Format B: getPrices&service=wa -> { "187": { "wa": { cost: 0.45, count: 500 } } }
        const svcData = (obj[serviceCode] ?? Object.values(obj)[0]) as
          | { cost?: number | string; price?: number | string; count?: number | string }
          | undefined;
        if (svcData && typeof svcData === 'object') {
          countryId = String(key);
          cost = Number.parseFloat(String(svcData.cost ?? svcData.price ?? '0'));
          count = Number.parseInt(String(svcData.count ?? '0'), 10) || 0;
        }
      }
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      countryId = String(obj.country ?? obj.id ?? '');
      cost = Number.parseFloat(String(obj.price ?? obj.retail_price ?? obj.cost ?? '0'));
      count = Number.parseInt(String(obj.count ?? '0'), 10) || 0;
    }

    if (!countryId || seen.has(countryId) || !Number.isFinite(cost) || cost <= 0) continue;
    seen.add(countryId);

    const countryMeta = countriesMap.get(countryId);
    const engName = countryMeta?.eng ?? `Country #${countryId}`;
    results.push({
      countryId,
      countryName: engName,
      arabicCountryName: getArabicCountryName(countryId, engName),
      cost: Number(cost.toFixed(4)),
      sellPrice: applyProfitMargin(cost, marginPercent),
      count: Math.max(0, count),
    });
  }

  // Sort by available stock > 0 first, then lowest sellPrice
  results.sort((a, b) => {
    if (a.count > 0 && b.count === 0) return -1;
    if (a.count === 0 && b.count > 0) return 1;
    return a.sellPrice - b.sellPrice;
  });

  return results;
}

export function parseJapServices(raw: unknown, marginPercent: number): JapServiceItem[] {
  if (!Array.isArray(raw)) return [];
  const parsed: JapServiceItem[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const service = String(obj.service ?? '').trim();
    const name = String(obj.name ?? '').trim();
    const category = String(obj.category ?? 'أخرى').trim();
    const rate = Number.parseFloat(String(obj.rate ?? '0'));
    const min = Number.parseInt(String(obj.min ?? '1'), 10) || 1;
    const max = Number.parseInt(String(obj.max ?? '1000'), 10) || min;

    if (!service || !name || !Number.isFinite(rate) || rate < 0) continue;
    parsed.push({
      service,
      name,
      type: String(obj.type ?? 'Default'),
      category,
      rate: Number(rate.toFixed(4)),
      sellRate: applyProfitMargin(rate, marginPercent),
      min: Math.max(1, min),
      max: Math.max(min, max),
      refill: Boolean(obj.refill),
      cancel: Boolean(obj.cancel),
    });
  }

  return parsed;
}

export function filterHeroApps(apps: ReadonlyArray<HeroAppItem>, query: string): HeroAppItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...apps];
  return apps.filter(
    (app) =>
      app.code.toLowerCase().includes(q) ||
      app.name.toLowerCase().includes(q) ||
      app.arabicName.toLowerCase().includes(q)
  );
}

export function filterJapServices(
  services: ReadonlyArray<JapServiceItem>,
  category: string,
  query: string
): JapServiceItem[] {
  const cleanCat = category.trim();
  const q = query.trim().toLowerCase();
  return services.filter((s) => {
    if (cleanCat && cleanCat !== 'all' && s.category !== cleanCat) return false;
    if (!q) return true;
    return (
      s.service.toLowerCase().includes(q) ||
      s.name.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q)
    );
  });
}

export function translateHeroSmsError(rawText: string): string {
  const code = rawText.trim().toUpperCase();
  if (code.includes('NO_BALANCE')) {
    return 'الخدمة غير متاحة مؤقتاً بسبب الرصيد التشغيلي للخدمة (NO_BALANCE). يرجى المحاولة لاحقاً أو التواصل مع الدعم.';
  }
  if (code.includes('NO_NUMBERS')) {
    return 'لا تتوفر أرقام شاغرة لهذه الدولة والبرنامج حالياً (NO_NUMBERS). جرّب دولة أخرى.';
  }
  if (code.includes('BAD_KEY')) {
    return 'إعدادات الربط غير صالحة حالياً (BAD_KEY). يرجى مراجعة الإدارة.';
  }
  if (code.includes('BAD_SERVICE')) {
    return 'كود البرنامج غير مدعوم حالياً (BAD_SERVICE).';
  }
  if (code.includes('WRONG_MAX_PRICE')) {
    return 'السعر الحالي أعلى من الحد المسموح به للطلب.';
  }
  if (code.includes('NO_ACTIVATION')) {
    return 'معرّف التفعيل غير موجود أو انتهت صلاحيته (NO_ACTIVATION).';
  }
  if (code.includes('BAD_STATUS')) {
    return 'حالة التفعيل تغيرت بالفعل لدى المزود (BAD_STATUS).';
  }
  if (code.includes('BAD_ACTION')) {
    return 'الطلب غير مدعوم من واجهة المزود (BAD_ACTION).';
  }
  if (code.includes('ERROR_SQL')) {
    return 'خطأ مؤقت في خادم مزود الأرقام (ERROR_SQL). يرجى المحاولة بعد لحظات.';
  }
  return rawText ? `تعذر تنفيذ الطلب: ${rawText}` : 'تعذر حجز رقم حالياً.';
}

export function translateJapError(rawError: string): string {
  const lower = rawError.trim().toLowerCase();
  if (lower.includes('not enough funds') || lower.includes('balance')) {
    return 'الخدمة غير متاحة مؤقتاً بسبب الرصيد التشغيلي. يرجى المحاولة لاحقاً أو التواصل مع الدعم.';
  }
  if (lower.includes('invalid api key') || lower.includes('bad key')) {
    return 'إعدادات الربط غير صالحة حالياً.';
  }
  if (lower.includes('link')) {
    return `الرابط المدخل غير مقبول: ${rawError}`;
  }
  if (lower.includes('quantity') || lower.includes('min') || lower.includes('max')) {
    return `الكمية غير مطابقة لحدود الخدمة: ${rawError}`;
  }
  return rawError ? `تعذر تنفيذ الطلب: ${rawError}` : 'تعذر تنفيذ الطلب حالياً.';
}
