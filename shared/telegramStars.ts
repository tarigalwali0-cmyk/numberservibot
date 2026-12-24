export const TELEGRAM_STARS_CATEGORY_NAME = 'نجوم تيليجرام (Telegram Stars)';
export const TELEGRAM_STARS_CATEGORY_ICON = '⭐';
export const TELEGRAM_STARS_PROVIDER_NAME = 'Telegram Stars';
export const TELEGRAM_STARS_BUILTIN_ACTION = 'stars_menu';

export interface TelegramStarsPackageDef {
  stars: number;
  priceUsd: number;
  apiServiceId: string;
  name: string;
  description: string;
}

export const DEFAULT_TELEGRAM_STARS_PACKAGES: ReadonlyArray<TelegramStarsPackageDef> = [
  {
    stars: 50,
    priceUsd: 0.99,
    apiServiceId: 'stars:50',
    name: '50 نجمة تيليجرام',
    description: 'شحن 50 نجمة تيليجرام مباشرة إلى @username بدون كلمة مرور.',
  },
  {
    stars: 100,
    priceUsd: 1.85,
    apiServiceId: 'stars:100',
    name: '100 نجمة تيليجرام',
    description: 'شحن 100 نجمة تيليجرام مباشرة إلى @username بدون كلمة مرور.',
  },
  {
    stars: 250,
    priceUsd: 4.5,
    apiServiceId: 'stars:250',
    name: '250 نجمة تيليجرام',
    description: 'شحن 250 نجمة تيليجرام مباشرة إلى @username بدون كلمة مرور.',
  },
  {
    stars: 500,
    priceUsd: 8.9,
    apiServiceId: 'stars:500',
    name: '500 نجمة تيليجرام',
    description: 'شحن 500 نجمة تيليجرام مباشرة إلى @username بدون كلمة مرور.',
  },
  {
    stars: 1000,
    priceUsd: 17.5,
    apiServiceId: 'stars:1000',
    name: '1,000 نجمة تيليجرام',
    description: 'شحن 1,000 نجمة تيليجرام مباشرة إلى @username بدون كلمة مرور.',
  },
  {
    stars: 2500,
    priceUsd: 43.0,
    apiServiceId: 'stars:2500',
    name: '2,500 نجمة تيليجرام',
    description: 'شحن 2,500 نجمة تيليجرام مباشرة إلى @username بدون كلمة مرور.',
  },
  {
    stars: 5000,
    priceUsd: 85.0,
    apiServiceId: 'stars:5000',
    name: '5,000 نجمة تيليجرام',
    description: 'شحن 5,000 نجمة تيليجرام مباشرة إلى @username بدون كلمة مرور.',
  },
  {
    stars: 10000,
    priceUsd: 168.0,
    apiServiceId: 'stars:10000',
    name: '10,000 نجمة تيليجرام',
    description: 'شحن 10,000 نجمة تيليجرام مباشرة إلى @username بدون كلمة مرور.',
  },
];

export function parseStarsCountFromApiServiceId(apiServiceId?: string | null): number | null {
  const raw = (apiServiceId ?? '').trim().toLowerCase();
  const match = /^stars:(\d+)$/.exec(raw);
  if (!match) return null;
  const count = Number.parseInt(match[1], 10);
  return Number.isInteger(count) && count > 0 ? count : null;
}

export function isTelegramStarsService(svc: {
  api_service_id?: string | null;
  provider_name?: string | null;
}): boolean {
  if (parseStarsCountFromApiServiceId(svc.api_service_id) !== null) return true;
  return (svc.provider_name ?? '').trim().toLowerCase() === 'telegram stars';
}

export type TelegramStarsUsernameResult =
  | { ok: true; username: string; display: string }
  | { ok: false; error: string };

/**
 * Validates and normalizes a Telegram recipient username (accepts `@username`, `username`,
 * or `https://t.me/username`) strictly per Telegram username rules (5-32 chars,
 * starting with a letter, containing only letters, digits, and underscores).
 */
export function normalizeTelegramStarsUsername(raw: string): TelegramStarsUsernameResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'يرجى إرسال معرف تيليجرام المستلم (مثال: @username).' };
  }
  if (/^(javascript|data|vbscript):/i.test(trimmed)) {
    return { ok: false, error: 'الرابط غير صالح. أرسل معرف تيليجرام فقط مثل: @username.' };
  }

  let candidate = trimmed;
  if (/^https?:\/\//i.test(candidate) || /^t\.me\//i.test(candidate)) {
    const withProto = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
    try {
      const parsed = new URL(withProto);
      const host = parsed.hostname.toLowerCase();
      if (host !== 't.me' && host !== 'www.t.me' && host !== 'telegram.me') {
        return {
          ok: false,
          error: 'الرابط غير مدعوم. أرسل معرف تيليجرام (مثال: @username) أو رابط t.me/username فقط.',
        };
      }
      candidate = parsed.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
    } catch {
      return { ok: false, error: 'صيغة الرابط غير صحيحة. أرسل معرف تيليجرام مثل: @username.' };
    }
  }

  candidate = candidate.replace(/^@+/, '').trim();
  if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(candidate)) {
    return {
      ok: false,
      error:
        'معرف تيليجرام غير صالح. يجب أن يبدأ بحرف إنجليزي ويتكون من 5 إلى 32 حرفاً/رقماً/شرطة سفلية (_) فقط (مثال: @ahmed_store).',
    };
  }

  return {
    ok: true,
    username: candidate,
    display: `@${candidate}`,
  };
}

// ==================== Official Telegram Stars (XTR) Wallet Top-Up ====================
export const TELEGRAM_STARS_PAY_CURRENCY = 'XTR';
export const TELEGRAM_STARS_TOPUP_ENABLED_KEY = 'stars_topup_enabled';
export const TELEGRAM_STARS_TOPUP_RATE_KEY = 'stars_topup_usd_per_star';
export const DEFAULT_STARS_TOPUP_USD_PER_STAR = 0.013;
export const MIN_STARS_TOPUP_AMOUNT = 1;
export const MAX_STARS_TOPUP_AMOUNT = 100000;
export const DEFAULT_TELEGRAM_STARS_TOPUP_AMOUNTS: ReadonlyArray<number> = [
  50, 100, 250, 500, 1000, 2500, 5000,
];

export function resolveStarsTopupUsdPerStar(raw?: string | number | null): number {
  const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? '').trim());
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_STARS_TOPUP_USD_PER_STAR;
  return Math.min(0.5, Math.max(0.001, Math.round(num * 10000) / 10000));
}

export function computeUsdForStars(stars: number, usdPerStar?: string | number | null): number {
  const count = Math.floor(stars);
  if (!Number.isFinite(count) || count <= 0) return 0;
  const rate = resolveStarsTopupUsdPerStar(usdPerStar);
  return Math.max(0.01, Math.round(count * rate * 100) / 100);
}

export function buildStarsTopupPayload(userId: number, stars: number, nonce: string): string {
  const safeNonce = String(nonce || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 24);
  return `stars_topup:${Math.trunc(userId)}:${Math.trunc(stars)}:${safeNonce || '0'}`;
}

export function parseStarsTopupPayload(
  payload: string
): { userId: number; stars: number; nonce: string } | null {
  const raw = (payload ?? '').trim();
  const match = /^stars_topup:(\d+):(\d+):([a-zA-Z0-9_-]{1,24})$/.exec(raw);
  if (!match) return null;
  const userId = Number.parseInt(match[1], 10);
  const stars = Number.parseInt(match[2], 10);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  if (!Number.isInteger(stars) || stars < MIN_STARS_TOPUP_AMOUNT || stars > MAX_STARS_TOPUP_AMOUNT) {
    return null;
  }
  return { userId, stars, nonce: match[3] };
}

