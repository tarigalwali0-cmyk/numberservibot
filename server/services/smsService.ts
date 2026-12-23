import { HERO_SMS_API_KEY, isPlaceholderValue } from '../config.ts';
import { db } from '../db.ts';
import { getActivePrimaryProvider, getProviderApiKey } from './providerRegistry.ts';
import { providerFetch } from './providerFetch.ts';
import {
  getFallbackHeroApps,
  parseHeroCountries,
  parseHeroServiceCountries,
  parseHeroServicesList,
  translateHeroSmsError,
  type HeroAppItem,
  type HeroCountryItem,
  type HeroCountryPriceItem,
} from '../../src/utils/providerCatalog.ts';
import {
  isValidCleanSmsPhone,
  normalizePhoneForComparison,
} from './grizzlyAutoReplace.ts';
import { roundUsdPrecision } from '../../shared/currencies.ts';

export interface HeroSmsNumber {
  id: string;
  phone: string;
  cost?: number;
  expiresAt?: string;
  canGetAnotherSms?: boolean;
}

export interface HeroSmsOrderResult {
  ok: boolean;
  data?: HeroSmsNumber;
  rawError?: string;
  error?: string;
}

export interface HeroSmsCodeStatus {
  status: 'ok' | 'waiting' | 'cancelled' | 'error';
  code?: string;
  message?: string;
  raw?: string;
}

const CACHE_TTL_MS = 10 * 60 * 1000;

class HeroSMSClient {
  private appsCache: { data: HeroAppItem[]; fetchedAt: number } | null = null;
  private countriesCache: { data: Map<string, HeroCountryItem>; fetchedAt: number } | null = null;
  private pricesCache = new Map<string, { raw: unknown; fetchedAt: number }>();

  get baseUrl(): string {
    return getActivePrimaryProvider('sms').endpointUrl;
  }

  getActiveProviderName(): string {
    return getActivePrimaryProvider('sms').name;
  }

  getApiKey(): string {
    const active = getActivePrimaryProvider('sms');
    const resolved = getProviderApiKey(active);
    if (resolved) return resolved;
    if (active.id === 'herosms' && HERO_SMS_API_KEY && !isPlaceholderValue(HERO_SMS_API_KEY)) {
      return HERO_SMS_API_KEY;
    }
    return '';
  }

  setApiKey(apiKey: string): void {
    db.setSetting('herosms_api_key', apiKey.trim());
    this.clearCache();
  }

  clearCache(): void {
    this.appsCache = null;
    this.countriesCache = null;
    this.pricesCache.clear();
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
    const url = new URL(this.baseUrl);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'getBalance');

    try {
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 2 });
      const text = (await res.text()).trim();
      if (text.includes('ACCESS_BALANCE')) {
        const val = Number.parseFloat(text.split(':')[1]?.trim() ?? '');
        if (Number.isFinite(val)) {
          return { ok: true, balance: val };
        }
      }
      return { ok: false, error: translateHeroSmsError(text) };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'فشل الاتصال بخدمة الأرقام.')
          : 'فشل الاتصال بخدمة الأرقام.',
      };
    }
  }

  private applyAppsOverrides(apps: HeroAppItem[], includeDisabled: boolean): HeroAppItem[] {
    const out: HeroAppItem[] = [];
    for (const app of apps) {
      const ov = db.getProviderOverride('herosms', app.code);
      if (ov?.isDisabled && !includeDisabled) continue;
      out.push({
        ...app,
        arabicName: ov?.customName ? ov.customName : app.arabicName,
      });
    }
    return out;
  }

  /**
   * Fetches ALL applications/programs supported by Hero-SMS (`getServicesList`).
   */
  async getServicesList(
    forceRefresh = false,
    includeDisabled = false
  ): Promise<{ ok: boolean; apps: HeroAppItem[]; error?: string }> {
    if (!forceRefresh && this.appsCache && Date.now() - this.appsCache.fetchedAt < CACHE_TTL_MS) {
      return { ok: true, apps: this.applyAppsOverrides(this.appsCache.data, includeDisabled) };
    }

    const url = new URL(this.baseUrl);
    const apiKey = this.getApiKey();
    if (apiKey) url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'getServicesList');
    url.searchParams.set('lang', 'en');

    try {
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 2 });
      const text = (await res.text()).trim();
      const parsed = JSON.parse(text) as unknown;
      const apps = parseHeroServicesList(parsed);
      if (apps.length > 0) {
        this.appsCache = { data: apps, fetchedAt: Date.now() };
        return { ok: true, apps: this.applyAppsOverrides(apps, includeDisabled) };
      }
      const fallback = getFallbackHeroApps();
      return { ok: true, apps: this.applyAppsOverrides(fallback, includeDisabled) };
    } catch (err) {
      const fallback = this.appsCache?.data?.length
        ? this.appsCache.data
        : getFallbackHeroApps();
      return {
        ok: fallback.length > 0,
        apps: this.applyAppsOverrides(fallback, includeDisabled),
        error: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'تعذر جلب قائمة برمجيات الأرقام حالياً.')
          : 'تعذر جلب قائمة برمجيات الأرقام حالياً.',
      };
    }
  }

  /**
   * Fetches ALL countries supported by Hero-SMS (`getCountries`).
   */
  async getCountries(forceRefresh = false): Promise<Map<string, HeroCountryItem>> {
    if (!forceRefresh && this.countriesCache && Date.now() - this.countriesCache.fetchedAt < CACHE_TTL_MS) {
      return this.countriesCache.data;
    }

    const url = new URL(this.baseUrl);
    const apiKey = this.getApiKey();
    if (apiKey) url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'getCountries');

    try {
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 2 });
      const text = (await res.text()).trim();
      const parsed = JSON.parse(text) as unknown;
      const countries = parseHeroCountries(parsed);
      if (countries.size > 0) {
        this.countriesCache = { data: countries, fetchedAt: Date.now() };
      }
      return countries;
    } catch {
      return this.countriesCache?.data ?? new Map();
    }
  }

  /**
   * Fetches live country availability & prices for any Hero-SMS app code.
   */
  async getCountriesForService(
    serviceCode: string,
    forceRefresh = false
  ): Promise<{ ok: boolean; countries: HeroCountryPriceItem[]; error?: string }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, countries: [], error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.' };
    }

    const cleanCode = serviceCode.trim().toLowerCase();
    const countriesMap = await this.getCountries(forceRefresh);
    const margin = this.getProfitMargin();

    const override = db.getProviderOverride('herosms', cleanCode);
    const applyPriceOverride = (items: HeroCountryPriceItem[]): HeroCountryPriceItem[] => {
      if (override?.customPrice === undefined) return items;
      return items.map((item) => ({
        ...item,
        sellPrice: roundUsdPrecision(override.customPrice!),
      }));
    };

    const cached = this.pricesCache.get(cleanCode);
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 2 * 60 * 1000) {
      return {
        ok: true,
        countries: applyPriceOverride(
          parseHeroServiceCountries(cached.raw, cleanCode, countriesMap, margin)
        ),
      };
    }

    // Try getTopCountriesByService first, then fallback to getPrices
    for (const action of ['getTopCountriesByService', 'getPrices'] as const) {
      const url = new URL(this.baseUrl);
      url.searchParams.set('api_key', apiKey);
      url.searchParams.set('action', action);
      url.searchParams.set('service', cleanCode);

      try {
        const res = await providerFetch(url, { timeoutMs: 15000, retries: 1 });
        const text = (await res.text()).trim();
        if (!res.ok) continue;
        const parsed = JSON.parse(text) as unknown;
        const items = parseHeroServiceCountries(parsed, cleanCode, countriesMap, margin);
        if (items.length > 0) {
          this.pricesCache.set(cleanCode, { raw: parsed, fetchedAt: Date.now() });
          return { ok: true, countries: applyPriceOverride(items) };
        }
      } catch {
        // Try next action
      }
    }

    return {
      ok: false,
      countries: [],
      error: 'لا تتوفر دول أو أسعار حالياً لهذا البرنامج.',
    };
  }

  async getNumberDetailed(
    service = 'wa',
    country = '0',
    extra?: { maxPrice?: number; phoneException?: string }
  ): Promise<HeroSmsOrderResult> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.' };
    }

    const active = getActivePrimaryProvider('sms');
    const actionsToTry: ReadonlyArray<'getNumberV2' | 'getNumber'> =
      active.id === 'grizzlysms' ? ['getNumberV2', 'getNumber'] : ['getNumber'];

    try {
      let lastText = '';
      for (let i = 0; i < actionsToTry.length; i++) {
        const actionName = actionsToTry[i];
        const url = new URL(this.baseUrl);
        url.searchParams.set('api_key', apiKey);
        url.searchParams.set('action', actionName);
        url.searchParams.set('service', service);
        url.searchParams.set('country', country);
        if (active.id !== 'grizzlysms') {
          url.searchParams.set('verification', 'false');
        }
        if (typeof extra?.maxPrice === 'number' && Number.isFinite(extra.maxPrice) && extra.maxPrice > 0) {
          url.searchParams.set('maxPrice', String(extra.maxPrice));
        }
        if (extra?.phoneException?.trim()) {
          url.searchParams.set('phoneException', extra.phoneException.trim());
        }

        const res = await providerFetch(url, { timeoutMs: 15000, retries: 0 });
        const text = (await res.text()).trim();
        lastText = text;

        const v2Unsupported =
          actionName === 'getNumberV2' &&
          i < actionsToTry.length - 1 &&
          (text.includes('BAD_ACTION') || res.status === 404 || res.status === 405 || res.status === 501);
        if (v2Unsupported) continue;

        if (!res.ok) {
          return {
            ok: false,
            rawError: text || `HTTP_${res.status}`,
            error: `تعذر حجز الرقم (HTTP ${res.status}${text ? ` — ${text}` : ''}).`,
          };
        }

        if (actionName === 'getNumberV2' && text.startsWith('{')) {
          try {
            const data = JSON.parse(text) as Record<string, unknown>;
            const idRaw = data.activationId ?? data.id ?? data.activation_id;
            const phoneRaw = data.phoneNumber ?? data.phone ?? data.phone_number ?? data.number;
            if (idRaw && phoneRaw) {
              const costRaw = Number(data.activationCost ?? data.cost ?? data.price);
              let expiresAt: string | undefined;
              const endRaw = data.activationEndTime ?? data.endTime ?? data.expiresAt;
              if (typeof endRaw === 'string' && endRaw.trim()) {
                const ms = Date.parse(endRaw.trim().replace(' ', 'T'));
                if (Number.isFinite(ms)) expiresAt = new Date(ms).toISOString();
              }
              const anotherRaw = data.canGetAnotherSms;
              const canGetAnotherSms =
                typeof anotherRaw === 'boolean'
                  ? anotherRaw
                  : anotherRaw === 1 || anotherRaw === '1' || anotherRaw === 'true'
                  ? true
                  : anotherRaw === 0 || anotherRaw === '0' || anotherRaw === 'false'
                  ? false
                  : undefined;
              return {
                ok: true,
                data: {
                  id: String(idRaw).trim(),
                  phone: String(phoneRaw).trim(),
                  cost: Number.isFinite(costRaw) && costRaw >= 0 ? costRaw : undefined,
                  expiresAt,
                  canGetAnotherSms,
                },
              };
            }
          } catch {
            // Fall through to legacy text check / error
          }
        }

        if (text.includes('ACCESS_NUMBER')) {
          const parts = text.split(':');
          if (parts.length >= 3) {
            return {
              ok: true,
              data: { id: parts[1].trim(), phone: parts[2].trim() },
            };
          }
        }
        break;
      }
      return {
        ok: false,
        rawError: lastText,
        error: translateHeroSmsError(lastText),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'فشل الاتصال بخدمة الأرقام.')
          : 'فشل الاتصال بخدمة الأرقام.',
      };
    }
  }

  /**
   * Reserves an available non-repeated clean mobile number on Hero-SMS/active SMS provider.
   * Rejects duplicate or malformed phones (cancelling them immediately via status=8) up to `maxAttempts`.
   */
  async getNumberCleanDetailed(
    service = 'wa',
    country = '0',
    avoidPhones?: ReadonlySet<string>,
    maxAttempts = 6,
    ownerOrderId?: number
  ): Promise<HeroSmsOrderResult> {
    const avoid = avoidPhones ? new Set(avoidPhones) : db.getAllAvoidPhones();
    let lastRes: HeroSmsOrderResult = { ok: false, error: 'لا تتوفر أرقام متاحة حالياً.' };

    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt++) {
      const res = await this.getNumberDetailed(service, country);
      lastRes = res;
      if (!res.ok || !res.data) {
        return res;
      }
      const digits = normalizePhoneForComparison(res.data.phone);
      const isClean = isValidCleanSmsPhone(digits);
      const isDup = avoid.has(digits);
      if (isClean && !isDup) {
        return res;
      }

      db.recordRejectedPhone(digits);
      avoid.add(digits);
      const dupCancel = await this.setStatusDetailed(res.data.id, 8);
      if (!dupCancel.ok && dupCancel.earlyCancel) {
        db.enqueueDeferredCancel({
          orderId: ownerOrderId ?? 0,
          userId: 0,
          providerId: getActivePrimaryProvider('sms').id,
          providerName: this.getActiveProviderName(),
          activationId: res.data.id,
          phoneNumber: res.data.phone,
          reason: 'banned',
          assignedAtIso: new Date().toISOString(),
          unlockAfterSec: 120,
        });
      }
    }

    return {
      ok: false,
      rawError: lastRes.rawError,
      error: 'تعذر إيجاد رقم نظيف غير مكرر لهذه الدولة حالياً. لم يتم خصم أي رصيد.',
    };
  }

  async getNumber(service = 'wa', country = '0'): Promise<HeroSmsNumber | null> {
    const res = await this.getNumberDetailed(service, country);
    return res.ok && res.data ? res.data : null;
  }

  async getStatusAndCode(activationId: string): Promise<HeroSmsCodeStatus> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { status: 'error', message: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.' };
    }

    const url = new URL(this.baseUrl);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'getStatus');
    url.searchParams.set('id', activationId);

    try {
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 2 });
      const text = (await res.text()).trim();
      if (!res.ok) {
        return {
          status: 'error',
          raw: text || `HTTP_${res.status}`,
          message: `فشل فحص الكود (${text || `HTTP ${res.status}`}).`,
        };
      }
      if (text.includes('STATUS_OK')) {
        const parts = text.split(':');
        return { status: 'ok', code: parts[1]?.trim() || text };
      }
      if (
        text.includes('STATUS_WAIT_CODE') ||
        text.includes('STATUS_WAIT_RETRY') ||
        text.includes('STATUS_WAIT_RESEND')
      ) {
        return { status: 'waiting' };
      }
      if (text.includes('STATUS_CANCEL')) {
        return { status: 'cancelled' };
      }
      return { status: 'error', raw: text, message: translateHeroSmsError(text) };
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'خطأ في الاتصال')
          : 'خطأ في الاتصال',
      };
    }
  }

  async setStatus(activationId: string, statusCode: number): Promise<boolean> {
    const res = await this.setStatusDetailed(activationId, statusCode);
    return res.ok;
  }

  async setStatusDetailed(
    activationId: string,
    statusCode: number
  ): Promise<{ ok: boolean; raw: string; earlyCancel?: boolean; badStatus?: boolean; error?: string }> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { ok: false, raw: 'NO_KEY', error: 'الخدمة قيد التجهيز حالياً من إعدادات السيرفر.' };
    }

    const url = new URL(this.baseUrl);
    url.searchParams.set('api_key', apiKey);
    url.searchParams.set('action', 'setStatus');
    url.searchParams.set('status', String(statusCode));
    url.searchParams.set('id', activationId);

    try {
      const res = await providerFetch(url, { timeoutMs: 15000, retries: 1 });
      const text = (await res.text()).trim();
      if (!res.ok) {
        return {
          ok: false,
          raw: text || `HTTP_${res.status}`,
          error: `تعذر تحديث حالة التفعيل (${text || `HTTP ${res.status}`}).`,
        };
      }
      if (/\bACCESS_(?:CANCEL|ACTIVATION|READY|RETRY_GET)\b/.test(text) || text.includes('NO_ACTIVATION')) {
        return { ok: true, raw: text };
      }
      if (text.includes('EARLY_CANCEL_DENIED')) {
        return {
          ok: false,
          raw: text,
          earlyCancel: true,
          error:
            'النظام يشترط مرور دقيقتين على الأقل من وقت الحجز قبل إلغاء أو استبدال هذا الرقم. حاول مرة أخرى بعد لحظات.',
        };
      }
      return {
        ok: false,
        raw: text,
        badStatus: text.includes('BAD_STATUS') || undefined,
        error: translateHeroSmsError(text),
      };
    } catch (err) {
      return {
        ok: false,
        raw: 'NETWORK_ERROR',
        error: err instanceof Error
          ? (db.redactProviderSensitiveText(err.message) ?? 'تعذر الاتصال بخدمة الأرقام حالياً.')
          : 'تعذر الاتصال بخدمة الأرقام حالياً.',
      };
    }
  }

  getCachedStats(): { appsCount: number; countriesCount: number } {
    return {
      appsCount: this.appsCache?.data.length ?? 0,
      countriesCount: this.countriesCache?.data.size ?? 0,
    };
  }
}

export const smsClient = new HeroSMSClient();
