import { db } from '../db.ts';

export const KRAB_BASE_URL = 'https://api.krab.gg/v1';
export const KRAB_PROVIDER_ID = 'krab';
export const KRAB_PROVIDER_NAME = 'KRAB.GG';
export const KRAB_AUTO_FULFILL_SETTING_KEY = 'krab_auto_fulfill';
export const STARS_SUPPLIER_SETTING_KEY = 'stars_supplier_provider';

export type KrabNormalizedStatus = 'completed' | 'processing' | 'failed';

export type KrabBalanceResult =
  | { ok: true; balance: number; currency: string; raw: Record<string, unknown> }
  | { ok: false; error: string; statusCode?: number };

export type KrabPriceResult =
  | { ok: true; price: number; currency: string }
  | { ok: false; error: string; statusCode?: number };

export type KrabCheckResult =
  | { ok: true; valid: boolean; name?: string; raw: Record<string, unknown> }
  | { ok: false; error: string; statusCode?: number };

export type KrabPurchaseResult =
  | {
      ok: true;
      orderId: string;
      rawStatus: string;
      status: KrabNormalizedStatus;
      price?: number;
      settlement?: string;
    }
  | { ok: false; error: string; statusCode?: number };

export type KrabOrderStatusResult =
  | {
      ok: true;
      orderId: string;
      rawStatus: string;
      status: KrabNormalizedStatus;
      price?: number;
      settlement?: string;
    }
  | { ok: false; error: string; statusCode?: number };

export type KrabFetchTransport = (
  url: string,
  init: RequestInit
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export function normalizeKrabStatus(rawStatus: unknown): KrabNormalizedStatus {
  const s = String(rawStatus ?? '')
    .trim()
    .toLowerCase();
  if (s === 'completed' || s === 'complete' || s === 'success' || s === 'succeeded' || s === 'delivered' || s === 'done') {
    return 'completed';
  }
  if (s === 'failed' || s === 'fail' || s === 'error' || s === 'cancelled' || s === 'canceled' || s === 'rejected' || s === 'refunded') {
    return 'failed';
  }
  return 'processing';
}

function redactErrorText(raw: string, apiKey: string): string {
  let msg = raw || 'Unknown error';
  if (apiKey && apiKey.length >= 4 && msg.includes(apiKey)) {
    msg = msg.split(apiKey).join('[REDACTED]');
  }
  return db.redactProviderSensitiveText(msg) ?? 'خطأ غير معروف من مزوّد النجوم';
}

function extractErrorMessage(bodyText: string, statusCode: number, apiKey: string): string {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const detail =
      (typeof parsed.message === 'string' && parsed.message) ||
      (typeof parsed.error === 'string' && parsed.error) ||
      (typeof parsed.detail === 'string' && parsed.detail) ||
      '';
    if (detail) return redactErrorText(detail, apiKey);
  } catch {
    // Non-JSON response body
  }
  const snippet = bodyText.trim().slice(0, 200);
  return redactErrorText(snippet || `HTTP ${statusCode}`, apiKey);
}

export class KrabClient {
  private customFetch: KrabFetchTransport | null = null;

  setFetchTransport(transport: KrabFetchTransport | null): void {
    this.customFetch = transport;
  }

  getApiKey(): string {
    const direct = (process.env.KRAB_API_KEY ?? '').trim();
    if (direct.startsWith('sk_live_')) {
      return direct;
    }
    const secondary = (process.env.GRAMIX_API_KEY ?? '').trim();
    if (secondary.startsWith('sk_live_') && (!direct || direct.startsWith('sk_test_'))) {
      return secondary;
    }
    return direct;
  }

  isConfigured(): boolean {
    return this.getApiKey().length >= 8;
  }

  isTestMode(): boolean {
    return this.getApiKey().startsWith('sk_test_');
  }

  isAutoFulfillEnabled(): boolean {
    return this.isConfigured() && db.getSetting(KRAB_AUTO_FULFILL_SETTING_KEY, '1') !== '0';
  }

  private async request(
    method: 'GET' | 'POST',
    endpointPath: string,
    opts?: { body?: Record<string, unknown>; timeoutMs?: number }
  ): Promise<{ ok: true; data: Record<string, unknown>; status: number } | { ok: false; error: string; statusCode?: number }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: 'مفتاح KRAB_API_KEY غير مضبوط في متغيرات البيئة.' };
    }

    const url = `${KRAB_BASE_URL}${endpointPath}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    };
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 20000);
    try {
      const init: RequestInit = {
        method,
        headers,
        signal: controller.signal,
        ...(opts?.body ? { body: JSON.stringify(opts.body) } : {}),
      };
      const res = this.customFetch ? await this.customFetch(url, init) : await fetch(url, init);
      const rawText = await res.text();
      if (!res.ok) {
        return {
          ok: false,
          statusCode: res.status,
          error: extractErrorMessage(rawText, res.status, apiKey),
        };
      }
      if (!rawText.trim()) {
        return { ok: true, data: {}, status: res.status };
      }
      const parsed = JSON.parse(rawText) as unknown;
      const obj =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      if (obj.ok === false) {
        return {
          ok: false,
          statusCode: res.status,
          error: extractErrorMessage(rawText, res.status, apiKey),
        };
      }
      return { ok: true, data: obj, status: res.status };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: redactErrorText(message, apiKey) };
    } finally {
      clearTimeout(timer);
    }
  }

  async getBalance(): Promise<KrabBalanceResult> {
    const res = await this.request('GET', '/balance');
    if (!res.ok) return res;
    const rawBal = res.data.balance ?? res.data.available ?? res.data.usdt ?? 0;
    const num = Number.parseFloat(String(rawBal));
    return {
      ok: true,
      balance: Number.isFinite(num) ? num : 0,
      currency: String(res.data.currency ?? 'USDT'),
      raw: res.data,
    };
  }

  async quoteStarsPrice(stars: number): Promise<KrabPriceResult> {
    const qty = Math.trunc(stars);
    if (!Number.isInteger(qty) || qty < 50) {
      return { ok: false, error: 'عدد النجوم يجب أن يكون 50 على الأقل.' };
    }
    const res = await this.request('GET', `/price?type=stars&qty=${encodeURIComponent(String(qty))}`);
    if (!res.ok) return res;
    const num = Number.parseFloat(String(res.data.price ?? 0));
    return {
      ok: true,
      price: Number.isFinite(num) ? num : 0,
      currency: String(res.data.currency ?? 'USDT'),
    };
  }

  async checkRecipient(username: string): Promise<KrabCheckResult> {
    const clean = username.trim().replace(/^@+/, '');
    if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(clean)) {
      return { ok: false, error: 'معرف المستلم غير صالح.' };
    }
    const handle = `@${clean}`;
    const res = await this.request(
      'GET',
      `/check?type=stars&username=${encodeURIComponent(handle)}`
    );
    if (!res.ok) return res;
    const valid = res.data.valid !== false && res.data.found !== false && res.data.ok !== false;
    return {
      ok: true,
      valid,
      ...(typeof res.data.name === 'string' ? { name: res.data.name } : {}),
      raw: res.data,
    };
  }

  async purchaseStars(params: {
    username: string;
    stars: number;
    orderId: string;
  }): Promise<KrabPurchaseResult> {
    const clean = params.username.trim().replace(/^@+/, '');
    if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(clean)) {
      return { ok: false, error: 'معرف المستلم غير صالح لطلب نجوم تيليجرام.' };
    }
    const qty = Math.trunc(params.stars);
    if (!Number.isInteger(qty) || qty < 50 || qty > 1000000) {
      return { ok: false, error: 'عدد النجوم يجب أن يكون بين 50 و 1,000,000 نجمة.' };
    }
    const safeOrderId = params.orderId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
    if (!safeOrderId) {
      return { ok: false, error: 'معرف الطلب غير صالح.' };
    }

    const res = await this.request('POST', '/orders', {
      body: {
        type: 'stars',
        qty,
        username: `@${clean}`,
        orderId: safeOrderId,
      },
    });
    if (!res.ok) return res;

    const orderId = String(res.data.orderId ?? res.data.id ?? safeOrderId).trim();
    const rawStatus = String(res.data.status ?? 'processing').trim();
    const priceNum = res.data.price !== undefined ? Number.parseFloat(String(res.data.price)) : NaN;
    return {
      ok: true,
      orderId,
      rawStatus,
      status: normalizeKrabStatus(rawStatus),
      ...(Number.isFinite(priceNum) ? { price: priceNum } : {}),
      ...(typeof res.data.settlement === 'string' ? { settlement: res.data.settlement } : {}),
    };
  }

  async getOrder(orderId: string): Promise<KrabOrderStatusResult> {
    const cleanId = orderId.trim();
    if (!cleanId) {
      return { ok: false, error: 'معرف الطلب الخارجي فارغ.' };
    }
    const res = await this.request('GET', `/orders/${encodeURIComponent(cleanId)}`);
    if (!res.ok) return res;
    const rawStatus = String(res.data.status ?? 'processing').trim();
    const priceNum = res.data.price !== undefined ? Number.parseFloat(String(res.data.price)) : NaN;
    return {
      ok: true,
      orderId: String(res.data.orderId ?? res.data.id ?? cleanId),
      rawStatus,
      status: normalizeKrabStatus(rawStatus),
      ...(Number.isFinite(priceNum) ? { price: priceNum } : {}),
      ...(typeof res.data.settlement === 'string' ? { settlement: res.data.settlement } : {}),
    };
  }
}

export const krabClient = new KrabClient();
