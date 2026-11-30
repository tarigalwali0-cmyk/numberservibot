import { HERO_SMS_API_KEY, isPlaceholderValue } from '../config.ts';
import { db } from '../db.ts';

export interface HeroSmsNumber {
  id: string;
  phone: string;
}

export interface HeroSmsCodeStatus {
  status: 'ok' | 'waiting' | 'cancelled' | 'error';
  code?: string;
  message?: string;
  raw?: string;
}

class HeroSMSClient {
  private readonly baseUrl = 'https://hero-sms.com/stubs/handler_api.php';

  getApiKey(): string {
    const dbKey = db.getSetting('herosms_api_key', '').trim();
    if (dbKey && !isPlaceholderValue(dbKey)) return dbKey;
    if (HERO_SMS_API_KEY && !isPlaceholderValue(HERO_SMS_API_KEY)) return HERO_SMS_API_KEY;
    return '';
  }

  setApiKey(apiKey: string): void {
    db.setSetting('herosms_api_key', apiKey.trim());
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  async getBalance(): Promise<{ ok: boolean; balance?: number; error?: string }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: 'HERO_SMS_API_KEY غير مضبوط في إعدادات السيرفر.' };
    }
    const url = new URL(this.baseUrl);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'getBalance');

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      if (text.includes('ACCESS_BALANCE')) {
        const val = Number.parseFloat(text.split(':')[1]?.trim() ?? '');
        if (Number.isFinite(val)) {
          return { ok: true, balance: val };
        }
      }
      return { ok: false, error: text || 'تعذر قراءة الرصيد من Hero-SMS' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'فشل الاتصال بـ Hero-SMS' };
    }
  }

  async getNumber(service = 'wa', country = '0'): Promise<HeroSmsNumber | null> {
    const apiKey = this.getApiKey();
    if (!apiKey) return null;

    const url = new URL(this.baseUrl);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'getNumber');
    url.searchParams.set('service', service);
    url.searchParams.set('country', country);

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      if (text.includes('ACCESS_NUMBER')) {
        const parts = text.split(':');
        if (parts.length >= 3) {
          return { id: parts[1].trim(), phone: parts[2].trim() };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async getStatusAndCode(activationId: string): Promise<HeroSmsCodeStatus> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { status: 'error', message: 'HERO_SMS_API_KEY غير مضبوط على السيرفر.' };
    }

    const url = new URL(this.baseUrl);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'getStatus');
    url.searchParams.set('id', activationId);

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      if (text.includes('STATUS_OK')) {
        const parts = text.split(':');
        return { status: 'ok', code: parts[1]?.trim() || text };
      }
      if (text.includes('STATUS_WAIT_CODE')) {
        return { status: 'waiting' };
      }
      if (text.includes('STATUS_CANCEL')) {
        return { status: 'cancelled' };
      }
      return { status: 'waiting', raw: text };
    } catch (err) {
      return { status: 'error', message: err instanceof Error ? err.message : 'خطأ في الاتصال' };
    }
  }

  async setStatus(activationId: string, statusCode: number): Promise<boolean> {
    const apiKey = this.getApiKey();
    if (!apiKey) return false;

    const url = new URL(this.baseUrl);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'setStatus');
    url.searchParams.set('status', String(statusCode));
    url.searchParams.set('id', activationId);

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      const text = (await res.text()).trim();
      return text.includes('ACCESS');
    } catch {
      return false;
    }
  }
}

export const smsClient = new HeroSMSClient();
