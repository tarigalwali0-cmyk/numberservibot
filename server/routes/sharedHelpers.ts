import crypto from 'node:crypto';
import type { Request } from 'express';
import { ADMIN_ID } from '../config.ts';
import { db, type OrderRecord, type UserRecord } from '../db.ts';
import { hasValidAdminSession } from '../security/auth.ts';
import { DEFAULT_SUBMENU_PROMPT, type BotButtonTargetType } from '../services/botMenuBuilder.ts';
import { fetchProviderFullCatalog, fetchProviderServiceCountries } from '../services/multiProviderCatalogService.ts';
import {
  checkProviderSmsCode,
  resolveProviderForOrder,
} from '../services/providerOrderRouter.ts';
import { getProviderApiKey, getProviderDefinition } from '../services/providerRegistry.ts';
import { smsClient } from '../services/smsService.ts';
import { telegramBot } from '../telegramBot.ts';
import { roundUsdPrecision } from '../../shared/currencies.ts';

export function parsePositiveInt(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) return null;
  const parsed = Number.parseInt(str, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function getDefaultCustomerUser(): UserRecord {
  const all = db.getAllUsers();
  const nonAdmin = all.find((u) => u.telegram_id !== ADMIN_ID);
  if (nonAdmin) return nonAdmin;
  return (
    db.getUser(ADMIN_ID) ??
    db.getOrCreateUser(500100200, 'customer_demo', 'عميل المنصة', null)
  );
}

/**
 * Resolves the caller user safely. Unauthenticated requests cannot assume ADMIN_ID privileges
 * or mutate ADMIN_ID balances.
 */
export function resolveCustomerContext(
  req: Request,
  rawUserId?: unknown
):
  | { ok: true; isAdmin: boolean; user: UserRecord }
  | { ok: false; status: number; error: string; requiresAdminAuth?: boolean } {
  const isAdmin = hasValidAdminSession(req);
  const parsedId = rawUserId !== undefined && rawUserId !== null && String(rawUserId).trim() !== ''
    ? parsePositiveInt(rawUserId)
    : null;

  if (parsedId === null) {
    const user = isAdmin ? db.getUser(ADMIN_ID) ?? getDefaultCustomerUser() : getDefaultCustomerUser();
    return { ok: true, isAdmin, user };
  }

  if (parsedId === ADMIN_ID && !isAdmin) {
    return {
      ok: false,
      status: 401,
      error: 'تنفيذ العمليات بحساب الإدارة يتطلب تسجيل دخول الإدارة أولاً.',
      requiresAdminAuth: true,
    };
  }

  const target = db.getUser(parsedId);
  if (!target) {
    return { ok: false, status: 404, error: 'المستخدم غير موجود.' };
  }
  return { ok: true, isAdmin, user: target };
}

export function checkMaintenanceForCaller(caller: { isAdmin: boolean }): string | null {
  if (!caller.isAdmin && db.isMaintenanceModeEnabled()) {
    return db.getMaintenanceMessage();
  }
  return null;
}

export function resolveBootstrapUser(req: Request, rawUserId?: unknown): {
  isAdmin: boolean;
  user: UserRecord;
} {
  const isAdmin = hasValidAdminSession(req);
  const parsedId = parsePositiveInt(rawUserId);
  if (parsedId !== null) {
    if (parsedId === ADMIN_ID && !isAdmin) {
      return { isAdmin: false, user: getDefaultCustomerUser() };
    }
    const found = db.getUser(parsedId);
    if (found) {
      return { isAdmin, user: found };
    }
  }
  return {
    isAdmin,
    user: isAdmin ? db.getUser(ADMIN_ID) ?? getDefaultCustomerUser() : getDefaultCustomerUser(),
  };
}

export function verifyOrderCallerAccess(
  req: Request,
  order: OrderRecord,
  rawUserId?: unknown
): { ok: true; isAdmin: boolean; requestingUserId?: number } | { ok: false; status: number; error: string } {
  const isAdmin = hasValidAdminSession(req);
  if (isAdmin) {
    return { ok: true, isAdmin: true, requestingUserId: ADMIN_ID };
  }

  if (order.user_id === ADMIN_ID) {
    return {
      ok: false,
      status: 401,
      error: 'الوصول إلى طلبات الإدارة يتطلب تسجيل دخول الإدارة.',
    };
  }

  const parsedUserId = parsePositiveInt(rawUserId);
  if (parsedUserId === null || parsedUserId !== order.user_id) {
    return {
      ok: false,
      status: 403,
      error: 'غير مصرح لك بالوصول إلى طلب لا يخص حسابك.',
    };
  }

  return {
    ok: true,
    isAdmin: false,
    requestingUserId: parsedUserId,
  };
}

export function sanitizePublicErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const redacted = (db.redactProviderSensitiveText(raw) ?? '').replace(/\s+/g, ' ').trim();
  if (!redacted) return fallback;
  if (/(?:\/app\/|node_modules|\.ts:\d+|at\s+\w+\s*\()/i.test(redacted)) {
    return fallback;
  }
  return redacted.slice(0, 260);
}

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;
const HTML_TAG_REGEX = /<[^>]*>/;

export function validateCleanText(
  raw: unknown,
  opts: {
    fieldLabel: string;
    minLength?: number;
    maxLength?: number;
    allowNewlines?: boolean;
    rejectHtml?: boolean;
  }
): { ok: true; value: string } | { ok: false; error: string } {
  const clean = String(raw ?? '').trim();
  const minLength = opts.minLength ?? 1;
  const maxLength = opts.maxLength ?? 500;

  if (clean.length < minLength) {
    return {
      ok: false,
      error:
        minLength <= 1
          ? `يرجى إدخال ${opts.fieldLabel}.`
          : `${opts.fieldLabel} يجب أن يحتوي على ${minLength} أحرف على الأقل.`,
    };
  }
  if (clean.length > maxLength) {
    return {
      ok: false,
      error: `${opts.fieldLabel} طويل جداً (الحد الأقصى ${maxLength} حرف).`,
    };
  }

  const forbiddenCtrl = opts.allowNewlines
    ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
    : CONTROL_CHAR_REGEX;
  if (forbiddenCtrl.test(clean)) {
    return {
      ok: false,
      error: `${opts.fieldLabel} يحتوي على محارف تحكم غير مسموح بها.`,
    };
  }

  if (opts.rejectHtml !== false && (/<[^>]*script/i.test(clean) || HTML_TAG_REGEX.test(clean))) {
    return {
      ok: false,
      error: `${opts.fieldLabel} يحتوي على وسوم أو شيفرات غير مسموح بها أمنياً.`,
    };
  }

  return { ok: true, value: clean };
}

export function validateIdentifierCode(
  raw: unknown,
  fieldLabel = 'المعرّف'
): { ok: true; value: string } | { ok: false; error: string } {
  const clean = String(raw ?? '').trim();
  if (!clean || !/^[a-zA-Z0-9_.:-]{1,64}$/.test(clean)) {
    return {
      ok: false,
      error: `${fieldLabel} غير صالح.`,
    };
  }
  return { ok: true, value: clean };
}

export function validateSafeTargetLink(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const clean = String(raw ?? '').trim();
  if (!clean) {
    return { ok: false, error: 'يرجى إدخال الرابط أو الحساب المستهدف.' };
  }
  if (clean.length < 2) {
    return { ok: false, error: 'الرابط أو المعرّف المستهدف قصير جداً.' };
  }
  if (clean.length > 500) {
    return { ok: false, error: 'الرابط المستهدف طويل جداً (الحد الأقصى 500 حرف).' };
  }
  if (CONTROL_CHAR_REGEX.test(clean)) {
    return { ok: false, error: 'الرابط أو النص المستهدف يحتوي على محارف غير صالحة.' };
  }
  if (
    /^(javascript|data|vbscript|file|about):/i.test(clean) ||
    /<[^>]*script/i.test(clean) ||
    HTML_TAG_REGEX.test(clean)
  ) {
    return { ok: false, error: 'تنسيق الرابط أو النص المستهدف غير مسموح به أمنياً.' };
  }
  if (/^https?:\/\//i.test(clean)) {
    if (/\s/.test(clean)) {
      return { ok: false, error: 'الرابط لا يجب أن يحتوي على مسافات.' };
    }
    try {
      const parsed = new URL(clean);
      if (!parsed.hostname || !parsed.hostname.includes('.')) {
        return { ok: false, error: 'صيغة رابط الموقع غير مكتملة.' };
      }
    } catch {
      return { ok: false, error: 'صيغة الرابط غير صالحة.' };
    }
  }
  return { ok: true, value: clean };
}

export function generateSecureNumericCode(digits = 6): string {
  const min = 10 ** (digits - 1);
  const max = 10 ** digits;
  return String(crypto.randomInt(min, max));
}

export function generateSecureDemoTelegramId(): number {
  return crypto.randomInt(600_000_000, 900_000_000);
}

export async function finalizeOrderPurchaseResponse(
  order: OrderRecord,
  userId: number,
  extra: Record<string, unknown> = {}
) {
  const channelNotification = await telegramBot.notifyPublicChannelOfPurchase(order);
  return {
    order: db.getOrderById(order.id) ?? order,
    channelNotification,
    remainingBalance: db.getUser(userId)?.balance ?? 0,
    ...extra,
  };
}

export async function checkSmsActivationCodeUnified(
  order: OrderRecord,
  opts?: { skipTelegramNotify?: boolean; fetchImpl?: typeof fetch }
): Promise<
  | { status: 'ok'; code: string; simulated?: boolean; order: OrderRecord }
  | { status: 'waiting' | 'cancelled' | 'error'; code?: string; message?: string; raw?: string; order: OrderRecord }
> {
  if (order.status === 'cancelled') {
    return { status: 'cancelled', message: 'تم إلغاء هذا الطلب مسبقاً.', order };
  }
  if (order.sms_code) {
    return { status: 'ok', code: order.sms_code, order };
  }
  if (!order.activation_id) {
    return { status: 'error', message: 'لا يوجد معرف تفعيل لهذا الطلب.', order };
  }

  const provider = resolveProviderForOrder(order);
  const providerId = provider?.id ?? 'herosms';
  const isSimulated = order.activation_id.startsWith('SIM');

  if (!isSimulated) {
    if (providerId === 'herosms' && !opts?.fetchImpl && smsClient.isConfigured()) {
      const statusRes = await smsClient.getStatusAndCode(order.activation_id);
      if (statusRes.status === 'ok' && statusRes.code) {
        await smsClient.setStatus(order.activation_id, 6).catch(() => {});
        const completedOrder = db.completeSmsOrder(order.id, statusRes.code) ?? order;
        if (!opts?.skipTelegramNotify) {
          void telegramBot.notifyCustomerOrderStatusUpdate(completedOrder, {
            code: statusRes.code,
            deduplicateKey: 'completed',
          });
        }
        return {
          status: 'ok',
          code: statusRes.code,
          order: completedOrder,
        };
      }
      if (statusRes.status === 'cancelled' && order.status === 'processing' && !order.sms_code) {
        const refunded = db.cancelAndRefundOrder(order.id);
        if (refunded) {
          if (!opts?.skipTelegramNotify) {
            void telegramBot.notifyCustomerOrderStatusUpdate(refunded, {
              deduplicateKey: 'cancelled',
            });
          }
          return {
            status: 'cancelled',
            message: 'تم إلغاء هذا الرقم لدى المزود وتم استرداد المبلغ تلقائياً لمحفظتك.',
            order: refunded,
          };
        }
      }
      return {
        ...statusRes,
        status: statusRes.status === 'ok' ? 'waiting' : statusRes.status,
        order,
      };
    }

    if (provider && getProviderApiKey(provider)) {
      const statusRes = await checkProviderSmsCode(provider.id, order.activation_id, opts?.fetchImpl);
      if (statusRes.status === 'ok' && statusRes.code) {
        const completedOrder = db.completeSmsOrder(order.id, statusRes.code) ?? order;
        if (!opts?.skipTelegramNotify) {
          void telegramBot.notifyCustomerOrderStatusUpdate(completedOrder, {
            code: statusRes.code,
            deduplicateKey: 'completed',
          });
        }
        return {
          status: 'ok',
          code: statusRes.code,
          order: completedOrder,
        };
      }
      if (statusRes.status === 'cancelled' && order.status === 'processing' && !order.sms_code) {
        const refunded = db.cancelAndRefundOrder(order.id);
        if (refunded) {
          if (!opts?.skipTelegramNotify) {
            void telegramBot.notifyCustomerOrderStatusUpdate(refunded, {
              deduplicateKey: 'cancelled',
            });
          }
          return {
            status: 'cancelled',
            message: 'تم إلغاء هذا الرقم لدى المزود وتم استرداد المبلغ تلقائياً لمحفظتك.',
            order: refunded,
          };
        }
      }
      return {
        ...statusRes,
        status: statusRes.status === 'ok' ? 'waiting' : statusRes.status,
        order,
      };
    }

    // Never fall back to fake simulated OTP codes for live provider activations
    return {
      status: 'error',
      message: 'تعذر التحقق من الكود لأن مزود الخدمة غير مفعّل أو غير متاح حالياً. لم يتم إغلاق الطلب.',
      order,
    };
  }

  const simulatedCode = generateSecureNumericCode(6);
  const completedSimOrder = db.completeSmsOrder(order.id, simulatedCode) ?? order;
  if (!opts?.skipTelegramNotify) {
    void telegramBot.notifyCustomerOrderStatusUpdate(completedSimOrder, {
      code: simulatedCode,
      deduplicateKey: 'completed',
    });
  }
  return {
    status: 'ok',
    simulated: true,
    code: simulatedCode,
    order: completedSimOrder,
  };
}

export function resolveValidParentButton(
  parentId: number | null,
  selfId?: number
): { ok: true } | { ok: false; error: string } {
  if (parentId == null) return { ok: true };
  if (selfId !== undefined && db.hasParentButtonCycle(selfId, parentId)) {
    return { ok: false, error: 'لا يمكن وضع الزر بداخل نفسه أو داخل أحد أزراره الفرعية.' };
  }
  const parentBtn = db.getBotButtonById(parentId);
  if (!parentBtn) {
    return { ok: false, error: 'الزر الأب المحدد غير موجود.' };
  }
  if (parentBtn.is_system || parentBtn.target_type === 'url' || parentBtn.target_type === 'builtin') {
    return {
      ok: false,
      error: 'لا يمكن إضافة خيارات فرعية داخل رابط خارجي أو زر إجراء افتراضي.',
    };
  }
  if (parentBtn.target_type !== 'submenu') {
    const promotedPrompt =
      parentBtn.reply_message?.trim() ||
      (parentBtn.target_type === 'text' ? parentBtn.target_value.trim() : '') ||
      DEFAULT_SUBMENU_PROMPT;
    db.updateBotButton(parentBtn.id, {
      target_type: 'submenu',
      target_value: promotedPrompt,
      reply_message: promotedPrompt,
    });
  }
  return { ok: true };
}

export function validateAndActivateButtonTarget(norm: {
  target_type: BotButtonTargetType;
  target_value: string;
  is_active: boolean;
}): { ok: true } | { ok: false; error: string } {
  if (norm.target_type === 'service') {
    const targetSvc = db.getServiceById(Number(norm.target_value));
    if (!targetSvc) {
      return { ok: false, error: 'الخدمة المحددة غير موجودة في قاعدة البيانات.' };
    }
    if (norm.is_active !== false && !targetSvc.is_active) {
      db.updateService(targetSvc.id, { is_active: true });
    }
  }
  if (norm.target_type === 'category') {
    const targetCat = db.getCategoryById(Number(norm.target_value));
    if (!targetCat) {
      return { ok: false, error: 'القسم المحدد غير موجود في قاعدة البيانات.' };
    }
    if (norm.is_active !== false && !targetCat.is_active) {
      db.updateCategory(targetCat.id, { is_active: true });
    }
  }
  if (norm.target_type === 'provider' && !getProviderDefinition(norm.target_value)) {
    return { ok: false, error: 'مزود الخدمة المحدد غير معروف.' };
  }
  return { ok: true };
}

/**
 * Resolves authoritative server-side price for provider catalog purchases so untrusted clients
 * cannot tamper with prices via client-supplied unitPrice / expectedPrice fields.
 */
export async function resolveServerCatalogUnitPrice(params: {
  providerId: string;
  serviceId: string;
  countryId?: string;
  categoryType: 'sms' | 'smm';
  fallbackPriceHint?: unknown;
  allowFallbackHint?: boolean;
}): Promise<{
  found: boolean;
  price: number;
  countryName?: string;
  min?: number;
  max?: number;
  source: 'live_country' | 'catalog' | 'minimum' | 'not_found';
}> {
  if (params.categoryType === 'sms' && params.countryId) {
    try {
      const countriesRes = await fetchProviderServiceCountries(
        params.providerId,
        params.serviceId,
        false
      );
      const matched = countriesRes.countries.find((c) => c.countryId === params.countryId);
      if (matched && Number.isFinite(matched.sellPrice) && matched.sellPrice > 0) {
        return {
          found: true,
          price: roundUsdPrecision(matched.sellPrice),
          countryName: matched.countryName,
          source: 'live_country',
        };
      }
    } catch {
      // Fall through to provider catalog lookup
    }
  }

  try {
    const catalog = await fetchProviderFullCatalog(params.providerId, false);
    const matchedItem = catalog.items.find(
      (it) => it.id.toLowerCase() === params.serviceId.toLowerCase()
    );
    if (matchedItem && Number.isFinite(matchedItem.sellPrice) && matchedItem.sellPrice > 0) {
      return {
        found: true,
        price: roundUsdPrecision(matchedItem.sellPrice),
        min: matchedItem.min,
        max: matchedItem.max,
        source: 'catalog',
      };
    }
  } catch {
    // Fall through
  }

  if (params.allowFallbackHint === true) {
    const parsedHint = Number(params.fallbackPriceHint);
    const floor = params.categoryType === 'sms' ? 0.5 : 0.00001;
    const safeFallback =
      Number.isFinite(parsedHint) && parsedHint >= floor ? roundUsdPrecision(parsedHint) : floor;
    return {
      found: true,
      price: safeFallback,
      source: 'minimum',
    };
  }

  return {
    found: false,
    price: 0,
    source: 'not_found',
  };
}
