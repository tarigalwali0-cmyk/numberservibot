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
  if (parsedUserId !== null && parsedUserId !== order.user_id) {
    return {
      ok: false,
      status: 403,
      error: 'غير مصرح لك بالوصول إلى طلب مستخدم آخر.',
    };
  }

  return {
    ok: true,
    isAdmin: false,
    requestingUserId: parsedUserId ?? order.user_id,
  };
}

export function validateSafeTargetLink(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const clean = String(raw ?? '').trim();
  if (!clean) {
    return { ok: false, error: 'يرجى إدخال الرابط أو الحساب المستهدف.' };
  }
  if (clean.length > 500) {
    return { ok: false, error: 'الرابط المستهدف طويل جداً (الحد الأقصى 500 حرف).' };
  }
  if (/^(javascript|data|vbscript):/i.test(clean) || /<[^>]*script/i.test(clean)) {
    return { ok: false, error: 'تنسيق الرابط أو النص المستهدف غير مسموح به أمنياً.' };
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

export async function checkSmsActivationCodeUnified(order: OrderRecord): Promise<
  | { status: 'ok'; code: string; simulated?: boolean; order: OrderRecord }
  | { status: 'waiting' | 'cancelled' | 'error'; code?: string; message?: string; raw?: string; order: OrderRecord }
> {
  if (order.sms_code) {
    return { status: 'ok', code: order.sms_code, order };
  }

  const provider = resolveProviderForOrder(order);
  const providerId = provider?.id ?? 'herosms';
  const isSimulated = Boolean(order.activation_id?.startsWith('SIM'));

  if (!isSimulated && order.activation_id) {
    if (providerId === 'herosms' && smsClient.isConfigured()) {
      const statusRes = await smsClient.getStatusAndCode(order.activation_id);
      if (statusRes.status === 'ok' && statusRes.code) {
        await smsClient.setStatus(order.activation_id, 6).catch(() => {});
        db.completeSmsOrder(order.id, statusRes.code);
        return {
          status: 'ok',
          code: statusRes.code,
          order: db.getOrderById(order.id) ?? order,
        };
      }
      return {
        ...statusRes,
        status: statusRes.status === 'ok' ? 'waiting' : statusRes.status,
        order,
      };
    }

    if (provider && getProviderApiKey(provider)) {
      const statusRes = await checkProviderSmsCode(provider.id, order.activation_id);
      if (statusRes.status === 'ok' && statusRes.code) {
        db.completeSmsOrder(order.id, statusRes.code);
        return {
          status: 'ok',
          code: statusRes.code,
          order: db.getOrderById(order.id) ?? order,
        };
      }
      return {
        ...statusRes,
        status: statusRes.status === 'ok' ? 'waiting' : statusRes.status,
        order,
      };
    }
  }

  const simulatedCode = generateSecureNumericCode(6);
  db.completeSmsOrder(order.id, simulatedCode);
  return {
    status: 'ok',
    simulated: true,
    code: simulatedCode,
    order: db.getOrderById(order.id) ?? order,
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
    if (norm.is_active !== false) {
      if (!targetSvc.is_active) {
        db.updateService(targetSvc.id, { is_active: true });
      }
      const targetCat = db.getCategoryById(targetSvc.category_id);
      if (targetCat && !targetCat.is_active) {
        db.updateCategory(targetCat.id, { is_active: true });
      }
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
}): Promise<{ price: number; countryName?: string; min?: number; max?: number; source: 'live_country' | 'catalog' | 'minimum' }> {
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
          price: Number(matched.sellPrice.toFixed(2)),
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
        price: Number(matchedItem.sellPrice.toFixed(2)),
        min: matchedItem.min,
        max: matchedItem.max,
        source: 'catalog',
      };
    }
  } catch {
    // Fall through to safe minimum floor
  }

  const parsedHint = Number(params.fallbackPriceHint);
  const floor = params.categoryType === 'sms' ? 0.5 : 0.1;
  const safeFallback =
    Number.isFinite(parsedHint) && parsedHint >= floor ? Number(parsedHint.toFixed(2)) : floor;
  return {
    price: safeFallback,
    source: 'minimum',
  };
}
