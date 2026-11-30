import fs from 'node:fs';
import path from 'node:path';

export function isPlaceholderValue(value: string): boolean {
  const v = value.trim();
  if (!v) return true;
  return (
    /^(your_|placeholder|example|changeme|-100x+|xxx+)/i.test(v) ||
    /xxxxxx|your_channel|your_bot|your_api/i.test(v)
  );
}

export function normalizeChannelId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // Telegram channel/supergroup numeric IDs beginning with 100... require a leading minus sign
  if (/^100\d{7,}$/.test(trimmed)) {
    return `-${trimmed}`;
  }
  return trimmed;
}

// Load local .env file if present, overriding empty or placeholder env vars
const envFile = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envFile)) {
  try {
    const raw = fs.readFileSync(envFile, 'utf-8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const idx = trimmed.indexOf('=');
        const key = trimmed.slice(0, idx).trim();
        const val = trimmed.slice(idx + 1).trim();
        const existing = process.env[key];
        if (!existing || isPlaceholderValue(existing)) {
          process.env[key] = val;
        }
      }
    }
  } catch {
    // Ignore unreadable .env file
  }
}

export const BOT_TOKEN = (process.env.BOT_TOKEN ?? '').trim();
export const ADMIN_ID = Number.parseInt(process.env.ADMIN_ID || '1790537848', 10) || 1790537848;
export const CHANNEL_ID = normalizeChannelId(
  !isPlaceholderValue(process.env.CHANNEL_ID || '') ? process.env.CHANNEL_ID! : '-1006030566028'
);
export const CHANNEL_USERNAME = (
  !isPlaceholderValue(process.env.CHANNEL_USERNAME || '')
    ? process.env.CHANNEL_USERNAME!
    : 'numberservicbot'
).trim();
export const CHANNEL_INVITE_LINK = (
  !isPlaceholderValue(process.env.CHANNEL_INVITE_LINK || '')
    ? process.env.CHANNEL_INVITE_LINK!
    : `https://t.me/${CHANNEL_USERNAME || 'numberservicbot'}`
).trim();
export const HERO_SMS_API_KEY = (process.env.HERO_SMS_API_KEY ?? '').trim();
export const JAP_API_KEY = (process.env.JAP_API_KEY ?? '').trim();

export const REFERRAL_REWARD = 0.05;

export interface PaymentMethod {
  title: string;
  details: string;
}

export const DEFAULT_PAYMENT_METHODS: Record<string, PaymentMethod> = {
  kuraimi: {
    title: 'بنك الكريمي (حساب / محفظة مميز)',
    details: 'رقم الحساب: 3001234567\nالاسم: خدمات نمبر برو\nالعملة: ريال يمني / ريال سعودي / دولار',
  },
  jeeb: {
    title: 'محفظة جيب / كاش',
    details: 'رقم المحفظة: 777000111\nالاسم: خدمات نمبر',
  },
  binance: {
    title: 'Binance Pay / USDT (TRC20)',
    details: 'Binance Pay ID: 1790537848\nأو شبكة USDT TRC20:\nTYDzsPxxxxxxSampleWalletAddressxxxxxx',
  },
  asia_zain: {
    title: 'آسيا سيل / زين كاش / فودافون كاش',
    details: 'تواصل مع الإدارة أو أرسل كرت التعبئة مباشرة مع الإشعار',
  },
};
