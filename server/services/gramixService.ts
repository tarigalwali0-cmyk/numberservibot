import { db } from '../db.ts';

export const GRAMIX_BASE_URL = 'https://api.gramix.io/api/v1';
export const GRAMIX_PROVIDER_ID = 'gramix';
export const GRAMIX_PROVIDER_NAME = 'Gramix';
export const GRAMIX_AUTO_FULFILL_SETTING_KEY = 'gramix_auto_fulfill';
export const GRAMIX_PAYMENT_CURRENCY_SETTING_KEY = 'gramix_payment_currency';

export type GramixPaymentCurrency = 'usdt' | 'gram';
export type GramixNormalizedStatus = 'completed' | 'processing' | 'failed';

export type GramixBalanceResult =
  | { ok: true; usdt: string; gram: string }
  | { ok: false; error: string; statusCode?: number };

export type GramixPurchaseResult =
  | {
      ok: true;
      orderId: string;
      rawStatus: string;
      status: GramixNormalizedStatus;
      amount?: string;
      paymentCurrency: GramixPaymentCurrency;
    }
  | { ok: false; error: string; statusCode?: number };

export type GramixOrderStatusResult =
  | {
      ok: true;
      orderId: string;
      rawStatus: string;
      status: GramixNormalizedStatus;
      amount?: string;
    }
  | { ok: false; error: string; statusCode?: number };

export type GramixFetchTransport = (
  url: string,
  init: RequestInit
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

function sanitizeIdempotencyKey(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64);
  if (cleaned.length >= 8) return cleaned;
  return `${cleaned}-stars-${Date.now().toString(36)}`.slice(0, 64);
}

export function normalizeGramixStatus(rawStatus: unknown): GramixNormalizedStatus {
  const s = String(rawStatus ?? '')
    .trim()
    .toLowerCase();
  if (s === 'completed' || s === 'complete' || s === 'success' || s === 'succeeded' || s === 'delivered' || s === 'done') {
    return 'completed';
  }
  if (s === 'failed' || s === 'fail' || s === 'error' || s === 'cancelled' || s === 'canceled' || s === 'rejected' || s === 'expired') {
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
    // Non-JSON error body
  }
  const snippet = bodyText.trim().slice(0, 200);
  return redactErrorText(snippet || `HTTP ${statusCode}`, apiKey);
}

export class GramixClient {
  private customFetch: GramixFetchTransport | null = null;

  setFetchTransport(transport: GramixFetchTransport | null): void {
    this.customFetch = transport;
  }

  getApiKey(): string {
    const raw = (process.env.GRAMIX_API_KEY ?? '').trim();
    if (raw.startsWith('sk_live_') || raw.startsWith('sk_test_')) {
      return '';
    }
    return raw;
  }

  isConfigured(): boolean {
    return this.getApiKey().length >= 8;
  }

  isAutoFulfillEnabled(): boolean {
    return this.isConfigured() && db.getSetting(GRAMIX_AUTO_FULFILL_SETTING_KEY, '1') !== '0';
  }

  getPaymentCurrency(): GramixPaymentCurrency {
    const raw = (
      db.getSetting(GRAMIX_PAYMENT_CURRENCY_SETTING_KEY, '') ||
      process.env.GRAMIX_PAYMENT_CURRENCY ||
      'usdt'
    )
      .trim()
      .toLowerCase();
    return raw === 'gram' ? 'gram' : 'usdt';
  }

  private async request(
    method: 'GET' | 'POST',
    endpointPath: string,
    opts?: {
      body?: Record<string, unknown>;
      idempotencyKey?: string;
      timeoutMs?: number;
    }
  ): Promise<{ ok: true; data: Record<string, unknown>; status: number } | { ok: false; error: string; statusCode?: number }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: 'مفتاح GRAMIX_API_KEY غير مضبوط في متغيرات البيئة.' };
    }

    const url = `${GRAMIX_BASE_URL}${endpointPath}`;
    const headers: Record<string, string> = {
      'x-api-key': apiKey,
      Accept: 'application/json',
    };
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
    }
    if (opts?.idempotencyKey) {
      headers['idempotency-key'] = sanitizeIdempotencyKey(opts.idempotencyKey);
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
      return { ok: true, data: obj, status: res.status };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: redactErrorText(message, apiKey) };
    } finally {
      clearTimeout(timer);
    }
  }

  async getBalance(): Promise<GramixBalanceResult> {
    const res = await this.request('GET', '/wallets/balance');
    if (!res.ok) return res;
    const payload =
      res.data.data && typeof res.data.data === 'object'
        ? (res.data.data as Record<string, unknown>)
        : res.data;
    return {
      ok: true,
      usdt: String(payload.usdt ?? '0.0000'),
      gram: String(payload.gram ?? '0.0000'),
    };
  }

  async purchaseStars(params: {
    recipientUsername: string;
    stars: number;
    idempotencyKey: string;
    paymentCurrency?: GramixPaymentCurrency;
  }): Promise<GramixPurchaseResult> {
    const cleanRecipient = params.recipientUsername.trim().replace(/^@+/, '').toLowerCase();
    if (!/^[a-z][a-z0-9_]{4,31}$/.test(cleanRecipient)) {
      return { ok: false, error: 'معرف المستلم غير صالح لطلب نجوم تيليجرام.' };
    }
    const starsCount = Math.trunc(params.stars);
    if (!Number.isInteger(starsCount) || starsCount < 50 || starsCount > 1000000) {
      return { ok: false, error: 'عدد النجوم يجب أن يكون بين 50 و 1,000,000 نجمة.' };
    }

    const paymentCurrency = params.paymentCurrency ?? this.getPaymentCurrency();
    const idemKey = sanitizeIdempotencyKey(params.idempotencyKey);
    const res = await this.request('POST', '/purchase/stars', {
      idempotencyKey: idemKey,
      body: {
        recipient_name: cleanRecipient,
        payment_currency: paymentCurrency,
        stars: starsCount,
        idempotency_key: idemKey,
      },
    });
    if (!res.ok) return res;

    const payload =
      res.data.data && typeof res.data.data === 'object'
        ? (res.data.data as Record<string, unknown>)
        : res.data;
    const orderId = String(payload.orderId ?? payload.order_id ?? payload.id ?? '').trim();
    const rawStatus = String(payload.status ?? 'processing').trim();
    const amount = payload.amount !== undefined ? String(payload.amount) : undefined;
    return {
      ok: true,
      orderId: orderId || idemKey,
      rawStatus,
      status: normalizeGramixStatus(rawStatus),
      ...(amount !== undefined ? { amount } : {}),
      paymentCurrency,
    };
  }

  async getOrder(orderId: string): Promise<GramixOrderStatusResult> {
    const cleanId = orderId.trim();
    if (!cleanId) {
      return { ok: false, error: 'معرف الطلب الخارجي فارغ.' };
    }
    const res = await this.request('GET', `/orders/${encodeURIComponent(cleanId)}`);
    if (!res.ok) return res;

    const payload =
      res.data.data && typeof res.data.data === 'object'
        ? (res.data.data as Record<string, unknown>)
        : res.data;
    const rawStatus = String(payload.status ?? 'processing').trim();
    const amount = payload.amount !== undefined ? String(payload.amount) : undefined;
    return {
      ok: true,
      orderId: String(payload.orderId ?? payload.order_id ?? payload.id ?? cleanId),
      rawStatus,
      status: normalizeGramixStatus(rawStatus),
      ...(amount !== undefined ? { amount } : {}),
    };
  }
}

export const gramixClient = new GramixClient();
