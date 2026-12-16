export type CurrencySymbolPosition = 'prefix' | 'suffix';

export interface CurrencyConfig {
  code: string;
  name: string;
  symbol: string;
  buttonLabel: string;
  ratePerUsd: number;
  decimals: number;
  symbolPosition: CurrencySymbolPosition;
  isActive: boolean;
  isDefault?: boolean;
}

export const DEFAULT_CURRENCIES: ReadonlyArray<CurrencyConfig> = [
  {
    code: 'USD',
    name: 'دولار أمريكي ($)',
    symbol: '$',
    buttonLabel: 'دولار أمريكي ($)',
    ratePerUsd: 1,
    decimals: 2,
    symbolPosition: 'prefix',
    isActive: true,
    isDefault: true,
  },
  {
    code: 'SAR',
    name: 'ريال سعودي 🇸🇦',
    symbol: 'ريال 🇸🇦',
    buttonLabel: 'ريال سعودي 🇸🇦 (ريال 🇸🇦)',
    ratePerUsd: 3.75,
    decimals: 2,
    symbolPosition: 'suffix',
    isActive: true,
    isDefault: false,
  },
  {
    code: 'YER_N',
    name: 'ريال يمني شمال 🇾🇪',
    symbol: 'ريال 🇾🇪',
    buttonLabel: 'ريال يمني شمال 🇾🇪 (ريال 🇾🇪)',
    ratePerUsd: 535,
    decimals: 2,
    symbolPosition: 'suffix',
    isActive: true,
    isDefault: false,
  },
  {
    code: 'YER_S',
    name: 'ريال يمني جنوب 🇾🇪',
    symbol: 'ريال.ج',
    buttonLabel: 'ريال يمني جنوب 🇾🇪 (ريال.ج)',
    ratePerUsd: 1620,
    decimals: 2,
    symbolPosition: 'suffix',
    isActive: true,
    isDefault: false,
  },
];

export function cloneDefaultCurrencies(): CurrencyConfig[] {
  return DEFAULT_CURRENCIES.map((c) => ({ ...c }));
}

export function normalizeCurrencyCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 12);
}

export const MAX_USD_DECIMALS = 5;

export function roundUsdPrecision(value: number, maxDecimals = MAX_USD_DECIMALS): number {
  if (!Number.isFinite(value)) return 0;
  const decimals = Math.min(8, Math.max(0, Math.trunc(maxDecimals)));
  const factor = 10 ** decimals;
  const sign = value >= 0 ? 1 : -1;
  return Math.round((value + sign * Number.EPSILON) * factor) / factor;
}

export function formatUsdPrice(value: number, maxDecimals = MAX_USD_DECIMALS): string {
  if (!Number.isFinite(value)) return '0.00';
  const decimals = Math.min(8, Math.max(2, Math.trunc(maxDecimals)));
  const rounded = roundUsdPrecision(value, decimals);
  const safeVal = Object.is(rounded, -0) ? 0 : rounded;
  return safeVal.toFixed(decimals).replace(/(\.\d{2,}?)0+$/, '$1');
}

export function formatCurrencyAmountNumeric(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '0.00';
  const safeDecimals = Math.min(MAX_USD_DECIMALS, Math.max(0, Math.trunc(decimals)));
  const rounded = roundUsdPrecision(value, MAX_USD_DECIMALS);
  if (rounded === 0) return (0).toFixed(safeDecimals);
  const fixedBase = roundUsdPrecision(value, safeDecimals);
  if (fixedBase === 0 && rounded !== 0) {
    return formatUsdPrice(value, MAX_USD_DECIMALS);
  }
  const str5 = formatUsdPrice(value, MAX_USD_DECIMALS);
  if (safeDecimals === 2 && /\.\d{3,}$/.test(str5)) {
    return str5;
  }
  return rounded.toFixed(safeDecimals);
}

export function parseLocalizedNumber(raw: string): number {
  if (!raw) return Number.NaN;
  const normalized = raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫]/g, '.')
    .replace(/[,٬]/g, '')
    .trim();
  const match = normalized.match(/[+-]?\d+(?:\.\d+)?/);
  if (!match) return Number.NaN;
  return Number.parseFloat(match[0]);
}

export function sanitizeCurrencyRecord(raw: Partial<CurrencyConfig>): CurrencyConfig | null {
  const code = normalizeCurrencyCode(String(raw.code ?? ''));
  const name = String(raw.name ?? '').trim();
  const symbol = String(raw.symbol ?? '').trim();
  if (!code || !name || !symbol) return null;

  const isUsd = code === 'USD';
  const parsedRate = Number(raw.ratePerUsd);
  const ratePerUsd = isUsd
    ? 1
    : Number.isFinite(parsedRate) && parsedRate > 0
      ? Number(parsedRate.toFixed(6))
      : 1;

  const parsedDecimals = Number.parseInt(String(raw.decimals ?? 2), 10);
  const decimals =
    Number.isFinite(parsedDecimals) && parsedDecimals >= 0 && parsedDecimals <= MAX_USD_DECIMALS
      ? parsedDecimals
      : 2;

  const symbolPosition: CurrencySymbolPosition =
    raw.symbolPosition === 'prefix' || raw.symbolPosition === 'suffix'
      ? raw.symbolPosition
      : symbol === '$' || symbol === '€' || symbol === '£'
        ? 'prefix'
        : 'suffix';

  const buttonLabel = String(raw.buttonLabel ?? '').trim() || `${name} (${symbol})`;

  return {
    code,
    name: name.slice(0, 60),
    symbol: symbol.slice(0, 20),
    buttonLabel: buttonLabel.slice(0, 64),
    ratePerUsd,
    decimals,
    symbolPosition,
    isActive: raw.isActive !== false,
    isDefault: Boolean(raw.isDefault),
  };
}

export function parseCurrenciesJson(raw?: string | null): CurrencyConfig[] {
  if (!raw || !raw.trim()) {
    return cloneDefaultCurrencies();
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return cloneDefaultCurrencies();
    }
    const deduped = new Map<string, CurrencyConfig>();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const clean = sanitizeCurrencyRecord(item as Partial<CurrencyConfig>);
      if (clean && !deduped.has(clean.code)) {
        deduped.set(clean.code, clean);
      }
    }
    const list = Array.from(deduped.values());
    if (list.length === 0) return cloneDefaultCurrencies();
    if (!list.some((c) => c.code === 'USD')) {
      list.unshift({ ...DEFAULT_CURRENCIES[0], isDefault: !list.some((c) => c.isDefault) });
    }
    ensureSingleDefaultCurrency(list);
    return list;
  } catch {
    return cloneDefaultCurrencies();
  }
}

export function ensureSingleDefaultCurrency(list: CurrencyConfig[]): CurrencyConfig[] {
  const active = list.filter((c) => c.isActive);
  let foundDefault = false;
  for (const c of list) {
    if (c.isDefault && c.isActive && !foundDefault) {
      foundDefault = true;
    } else {
      c.isDefault = false;
    }
  }
  if (!foundDefault) {
    const fallback = active.find((c) => c.code === 'USD') ?? active[0] ?? list[0];
    if (fallback) {
      fallback.isActive = true;
      fallback.isDefault = true;
    }
  }
  return list;
}

export function getDefaultCurrencyFromList(currencies: ReadonlyArray<CurrencyConfig>): CurrencyConfig {
  const list = currencies.length > 0 ? currencies : DEFAULT_CURRENCIES;
  return (
    list.find((c) => c.isDefault && c.isActive) ??
    list.find((c) => c.code === 'USD' && c.isActive) ??
    list.find((c) => c.isActive) ??
    list[0] ??
    DEFAULT_CURRENCIES[0]
  );
}

export function resolveCurrencyFromList(
  currencies: ReadonlyArray<CurrencyConfig>,
  preferredCode?: string | null
): CurrencyConfig {
  const list = currencies.length > 0 ? currencies : DEFAULT_CURRENCIES;
  const normalized = normalizeCurrencyCode(String(preferredCode ?? ''));
  if (normalized) {
    const match = list.find((c) => c.code === normalized && c.isActive);
    if (match) return match;
  }
  return getDefaultCurrencyFromList(list);
}

export function convertUsdToCurrency(amountUsd: number, currency: CurrencyConfig): number {
  const safeUsd = Number.isFinite(amountUsd) ? amountUsd : 0;
  const rate = Number.isFinite(currency.ratePerUsd) && currency.ratePerUsd > 0 ? currency.ratePerUsd : 1;
  return safeUsd * rate;
}

export function formatCurrencyNumericValue(amountUsd: number, currency: CurrencyConfig): string {
  const converted = convertUsdToCurrency(amountUsd, currency);
  const decimals = Math.min(MAX_USD_DECIMALS, Math.max(0, Math.round(currency.decimals ?? 2)));
  if (currency.code === 'USD' && decimals === 2) {
    return formatUsdPrice(converted, MAX_USD_DECIMALS);
  }
  const roundedAtDecimals = roundUsdPrecision(converted, decimals);
  if (converted !== 0 && roundedAtDecimals === 0 && decimals < MAX_USD_DECIMALS) {
    return formatUsdPrice(converted, MAX_USD_DECIMALS);
  }
  return converted.toFixed(decimals);
}

export function formatCurrencyAmount(amountUsd: number, currency: CurrencyConfig): string {
  const numeric = formatCurrencyNumericValue(amountUsd, currency);
  if (currency.symbolPosition === 'prefix') {
    return `${currency.symbol}${numeric}`;
  }
  return `${numeric} ${currency.symbol}`;
}

export function validateCurrencyInput(input: {
  code?: unknown;
  name?: unknown;
  symbol?: unknown;
  buttonLabel?: unknown;
  ratePerUsd?: unknown;
  decimals?: unknown;
  symbolPosition?: unknown;
  isActive?: unknown;
  isDefault?: unknown;
}): { ok: true; normalized: CurrencyConfig } | { ok: false; error: string } {
  const code = normalizeCurrencyCode(String(input.code ?? ''));
  if (!code || code.length < 2) {
    return {
      ok: false,
      error: 'يرجى إدخال رمز عملة إنجليزي صالح (حرفين إلى 12 حرفاً مثل SAR أو YER_N).',
    };
  }
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 60) {
    return {
      ok: false,
      error: 'يرجى إدخال اسم العملة (من 1 إلى 60 حرفاً).',
    };
  }
  const symbol = String(input.symbol ?? '').trim();
  if (!symbol || symbol.length > 20) {
    return {
      ok: false,
      error: 'يرجى إدخال رمز العرض أو الاختصار (مثل $ أو ريال 🇾🇪 أو ر.س).',
    };
  }

  const parsedRate = Number.parseFloat(String(input.ratePerUsd ?? ''));
  if (code !== 'USD' && (!Number.isFinite(parsedRate) || parsedRate <= 0 || parsedRate > 1_000_000)) {
    return {
      ok: false,
      error: 'سعر الصرف مقابل الدولار يجب أن يكون رقماً أكبر من 0.',
    };
  }

  const parsedDecimals = Number.parseInt(String(input.decimals ?? 2), 10);
  const decimals =
    Number.isFinite(parsedDecimals) && parsedDecimals >= 0 && parsedDecimals <= MAX_USD_DECIMALS
      ? parsedDecimals
      : 2;

  const buttonLabel = String(input.buttonLabel ?? '').trim() || `${name} (${symbol})`;
  if (buttonLabel.length > 64) {
    return {
      ok: false,
      error: 'نص زر العملة طويل جداً (الحد الأقصى 64 حرفاً).',
    };
  }

  const symbolPosition: CurrencySymbolPosition =
    input.symbolPosition === 'prefix' ? 'prefix' : 'suffix';

  return {
    ok: true,
    normalized: {
      code,
      name,
      symbol,
      buttonLabel,
      ratePerUsd: code === 'USD' ? 1 : Number(parsedRate.toFixed(6)),
      decimals,
      symbolPosition,
      isActive: input.isActive === undefined ? true : Boolean(input.isActive),
      isDefault: Boolean(input.isDefault),
    },
  };
}
