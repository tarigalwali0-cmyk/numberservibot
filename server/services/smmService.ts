import { JAP_API_KEY, isPlaceholderValue } from '../config.ts';
import { db } from '../db.ts';
import { getActivePrimaryProvider, getProviderApiKey } from './providerRegistry.ts';
import { providerFetch } from './providerFetch.ts';
import {
  parseJapServices,
  translateJapError,
  type JapServiceItem,
} from '../../src/utils/providerCatalog.ts';
import { roundUsdPrecision } from '../../shared/currencies.ts';

export interface JapOrderResult {
  ok: boolean;
  orderId?: string;
  rawError?: string;
  error?: string;
}

export interface JapOrderStatusResult {
  ok: boolean;
  status?: string;
  charge?: string;
  startCount?: string;
  remains?: string;
  currency?: string;
  error?: string;
}

const CACHE_TTL_MS = 10 * 60 * 1000;

class JustAnotherPanelClient {
  private servicesCache: { raw: unknown[]; fetchedAt: number } | null = null;

  get apiUrl(): string {
    return getActivePrimaryProvider('smm').endpointUrl;
  }

  getActiveProviderName(): string {
    return getActivePrimaryProvider('smm').name;
  }

  getApiKey(): string {
    const active = getActivePrimaryProvider('smm');
    const resolved = getProviderApiKey(active);
    if (resolved) return resolved;
    if (active.id === 'jap' && JAP_API_KEY && !isPlaceholderValue(JAP_API_KEY)) {
      return JAP_API_KEY;
    }
    return '';
  }

  setApiKey(apiKey: string): void {
    db.setSetting('jap_api_key', apiKey.trim());
    this.clearCache();
  }

  clearCache(): void {
    this.servicesCache = null;
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  getProfitMargin(): number {
    const raw = Number.parseFloat(db.getSetting('provider_profit_margin', '20'));
    return Number.isFinite(raw) && raw >= 0 ? raw : 20;
  }

  async getBalance(): Promise<{ ok: boolean; balance?: number; error?: string }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.' };
    }

    try {
      const body = new URLSearchParams({ key: apiKey, action: 'balance' });
      const res = await providerFetch(this.apiUrl, {
        method: 'POST',
        body,
        timeoutMs: 15000,
        retries: 2,
      });
      const data = (await res.json()) as { balance?: string | number; error?: string };
      if (data.balance !== undefined) {
        const val = Number.parseFloat(String(data.balance));
        if (Number.isFinite(val)) {
          return { ok: true, balance: val };
        }
      }
      return { ok: false, error: translateJapError(data.error || '') };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'فشل الاتصال بخدمة السوشيال ميديا.')
          : 'فشل الاتصال بخدمة السوشيال ميديا.',
      };
    }
  }

  private applyOverrides(
    services: JapServiceItem[],
    includeDisabled: boolean
  ): JapServiceItem[] {
    const out: JapServiceItem[] = [];
    for (const svc of services) {
      const ov = db.getProviderOverride('jap', svc.service);
      if (ov?.isDisabled && !includeDisabled) continue;
      out.push({
        ...svc,
        name: ov?.customName ? ov.customName : svc.name,
        sellRate: ov?.customPrice !== undefined ? roundUsdPrecision(ov.customPrice) : svc.sellRate,
      });
    }
    return out;
  }

  /**
   * Fetches ALL live services provided by JustAnotherPanel (`action=services`).
   */
  async getServices(
    forceRefresh = false,
    includeDisabled = false
  ): Promise<{ ok: boolean; services: JapServiceItem[]; categories: string[]; error?: string }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return {
        ok: false,
        services: [],
        categories: [],
        error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.',
      };
    }

    const margin = this.getProfitMargin();
    if (!forceRefresh && this.servicesCache && Date.now() - this.servicesCache.fetchedAt < CACHE_TTL_MS) {
      const services = this.applyOverrides(
        parseJapServices(this.servicesCache.raw, margin),
        includeDisabled
      );
      const categories = Array.from(new Set(services.map((s) => s.category)));
      return { ok: true, services, categories };
    }

    try {
      const body = new URLSearchParams({ key: apiKey, action: 'services' });
      const res = await providerFetch(this.apiUrl, {
        method: 'POST',
        body,
        timeoutMs: 25000,
        retries: 2,
      });
      const data = (await res.json()) as unknown;
      if (Array.isArray(data)) {
        this.servicesCache = { raw: data, fetchedAt: Date.now() };
        const services = this.applyOverrides(parseJapServices(data, margin), includeDisabled);
        const categories = Array.from(new Set(services.map((s) => s.category)));
        return { ok: true, services, categories };
      }
      const errObj = data as { error?: string };
      return {
        ok: false,
        services: [],
        categories: [],
        error: translateJapError(errObj?.error || 'تعذر جلب خدمات السوشيال ميديا حالياً'),
      };
    } catch (err) {
      return {
        ok: false,
        services: [],
        categories: [],
        error: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'فشل الاتصال بخدمة السوشيال ميديا.')
          : 'فشل الاتصال بخدمة السوشيال ميديا.',
      };
    }
  }

  async getServiceById(serviceId: string, includeDisabled = false): Promise<JapServiceItem | null> {
    const res = await this.getServices(false, includeDisabled);
    if (!res.ok) return null;
    return res.services.find((s) => s.service === String(serviceId)) ?? null;
  }

  async addOrderDetailed(
    serviceId: string,
    link: string,
    quantity: number
  ): Promise<JapOrderResult> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.' };
    }

    try {
      const body = new URLSearchParams({
        key: apiKey,
        action: 'add',
        service: serviceId,
        link,
        quantity: String(quantity),
      });
      const res = await providerFetch(this.apiUrl, {
        method: 'POST',
        body,
        timeoutMs: 20000,
        retries: 0,
      });
      const data = (await res.json()) as { order?: number | string; error?: string };
      if (data.order !== undefined) {
        return { ok: true, orderId: String(data.order) };
      }
      return {
        ok: false,
        rawError: data.error,
        error: translateJapError(data.error || ''),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'فشل الاتصال بخدمة السوشيال ميديا.')
          : 'فشل الاتصال بخدمة السوشيال ميديا.',
      };
    }
  }

  async addOrder(serviceId: string, link: string, quantity: number): Promise<string | null> {
    const res = await this.addOrderDetailed(serviceId, link, quantity);
    return res.ok && res.orderId ? res.orderId : null;
  }

  async getOrderStatus(externalOrderId: string): Promise<JapOrderStatusResult> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.' };
    }

    try {
      const body = new URLSearchParams({
        key: apiKey,
        action: 'status',
        order: externalOrderId,
      });
      const res = await providerFetch(this.apiUrl, {
        method: 'POST',
        body,
        timeoutMs: 15000,
        retries: 2,
      });
      const data = (await res.json()) as {
        status?: string;
        charge?: string;
        start_count?: string;
        remains?: string;
        currency?: string;
        error?: string;
      };
      if (data.error) {
        return { ok: false, error: translateJapError(data.error) };
      }
      return {
        ok: true,
        status: data.status,
        charge: data.charge,
        startCount: data.start_count,
        remains: data.remains,
        currency: data.currency,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'تعذر فحص حالة الطلب حالياً.')
          : 'تعذر فحص حالة الطلب حالياً.',
      };
    }
  }

  getCachedStats(): { servicesCount: number; categoriesCount: number } {
    if (!this.servicesCache) return { servicesCount: 0, categoriesCount: 0 };
    const services = parseJapServices(this.servicesCache.raw, this.getProfitMargin());
    const categories = new Set(services.map((s) => s.category));
    return { servicesCount: services.length, categoriesCount: categories.size };
  }
}

export const smmClient = new JustAnotherPanelClient();
