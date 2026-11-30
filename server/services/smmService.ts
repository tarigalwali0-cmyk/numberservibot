import { JAP_API_KEY, isPlaceholderValue } from '../config.ts';
import { db } from '../db.ts';

class JustAnotherPanelClient {
  private readonly apiUrl = 'https://justanotherpanel.com/api/v2';

  getApiKey(): string {
    const dbKey = db.getSetting('jap_api_key', '').trim();
    if (dbKey && !isPlaceholderValue(dbKey)) return dbKey;
    if (JAP_API_KEY && !isPlaceholderValue(JAP_API_KEY)) return JAP_API_KEY;
    return '';
  }

  setApiKey(apiKey: string): void {
    db.setSetting('jap_api_key', apiKey.trim());
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  async getBalance(): Promise<{ ok: boolean; balance?: number; error?: string }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: 'JAP_API_KEY غير مضبوط في إعدادات السيرفر.' };
    }

    try {
      const body = new URLSearchParams({ key: apiKey, action: 'balance' });
      const res = await fetch(this.apiUrl, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json()) as { balance?: string | number; error?: string };
      if (data.balance !== undefined) {
        const val = Number.parseFloat(String(data.balance));
        if (Number.isFinite(val)) {
          return { ok: true, balance: val };
        }
      }
      return { ok: false, error: data.error || 'تعذر التحقق من الرصيد في JustAnotherPanel' };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'فشل الاتصال بـ JustAnotherPanel',
      };
    }
  }

  async addOrder(serviceId: string, link: string, quantity: number): Promise<string | null> {
    const apiKey = this.getApiKey();
    if (!apiKey) return null;

    try {
      const body = new URLSearchParams({
        key: apiKey,
        action: 'add',
        service: serviceId,
        link,
        quantity: String(quantity),
      });
      const res = await fetch(this.apiUrl, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(20000),
      });
      const data = (await res.json()) as { order?: number | string };
      if (data.order !== undefined) {
        return String(data.order);
      }
      return null;
    } catch {
      return null;
    }
  }
}

export const smmClient = new JustAnotherPanelClient();
