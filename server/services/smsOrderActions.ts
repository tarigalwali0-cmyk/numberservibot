import { roundUsdPrecision } from '../../shared/currencies.ts';
import { db, type DeferredCancelRecord, type OrderRecord } from '../db.ts';
import { smsClient } from './smsService.ts';
import { getProviderDefinition, isProviderConfigured } from './providerRegistry.ts';
import {
  cancelProviderSmsActivation,
  checkProviderSmsCode,
  executeProviderSmsOrder,
  generateCleanUniqueSimPhone,
  replaceHeroSmsActivationV1,
  resolveProviderForOrder,
} from './providerOrderRouter.ts';
import {
  computeCooldownRemainingSeconds,
  evaluateAutoReplaceTrigger,
  evaluateDeferredCancelJob,
  getSmsReplacementPolicy,
  GRIZZLY_MIN_CANCEL_WINDOW_SEC,
  type SmsReplaceReason,
} from './grizzlyAutoReplace.ts';

export interface SmsReplaceResult {
  status:
    | 'replaced'
    | 'queued_for_auto_replace'
    | 'code_already_arrived'
    | 'cancel_failed'
    | 'cancelled_and_refunded'
    | 'limit_reached'
    | 'error';
  order?: OrderRecord;
  providerName?: string;
  oldPhone?: string | null;
  newPhone?: string;
  newActivationId?: string;
  code?: string;
  refundedAmount?: number;
  newBalance?: number;
  earlyCancel?: boolean;
  retryAfterSeconds?: number;
  backgroundCancelQueued?: boolean;
  deferredCancelJobId?: number;
  usedNativeReplace?: boolean;
  replaceCount?: number;
  maxFreeReplacements?: number;
  unlimitedReplacements?: boolean;
  stackedLimitReached?: boolean;
  pendingBackgroundCount?: number;
  maxStackedSwaps?: number;
  reason?: SmsReplaceReason;
  error?: string;
}

export interface SmsCancelResult {
  status: 'cancelled' | 'code_already_arrived' | 'cancel_failed' | 'error';
  order?: OrderRecord;
  providerName?: string;
  code?: string;
  refundedAmount?: number;
  newBalance?: number;
  providerCancelQueued?: boolean;
  deferredCancelJobId?: number;
  earlyCancel?: boolean;
  retryAfterSeconds?: number;
  error?: string;
}

export interface SmsOrderActionOptions {
  reason?: SmsReplaceReason;
  queueIfEarlyCancel?: boolean;
  requestingUserId?: number;
  isAdmin?: boolean;
  fetchImpl?: typeof fetch;
}

export interface WatchdogOrderEvent {
  type: 'code_received' | 'auto_replaced' | 'cancelled_and_refunded';
  order: OrderRecord;
  providerName: string;
  code?: string;
  oldPhone?: string | null;
  newPhone?: string;
  newActivationId?: string;
  reason?: SmsReplaceReason;
  refundedAmount?: number;
  newBalance?: number;
  error?: string;
}

export interface DeferredCancelSweepSummary {
  checked: number;
  cancelled: number;
  expired: number;
  failed: number;
  retried: number;
  jobs: DeferredCancelRecord[];
}

export const MAX_STACKED_DEFERRED_CANCELS_PER_ORDER = 5;
export const STACKED_LIMIT_WAIT_SECONDS = 120;

export type DeferredCancelAlertHandler = (
  job: DeferredCancelRecord,
  kind: 'failed' | 'expired'
) => Promise<void> | void;

let registeredDeferredCancelAlertHandler: DeferredCancelAlertHandler | null = null;

/**
 * Registers a global alert callback (e.g. Telegram admin notification) so both the watchdog
 * sweep and the fast 1.2s cancel retry timer notify the administrator on permanent failure/expiry.
 */
export function registerDeferredCancelAlertHandler(
  handler: DeferredCancelAlertHandler | null
): void {
  registeredDeferredCancelAlertHandler = handler;
}

// Per-order and per-job mutexes to prevent double-refund or double-booking on concurrent clicks/sweeps
const activeSmsOrderLocks = new Set<number>();
const activeDeferredCancelLocks = new Set<number>();
const lastOtpPollAtMs = new Map<number, number>();
const OTP_WATCHDOG_POLL_INTERVAL_MS = 10_000;
const OTP_WATCHDOG_INITIAL_DELAY_MS = 5_000;

const COUNTRY_DIAL_PREFIX: Record<string, string> = {
  '53': '966',
  saudi: '966',
  '187': '1',
  '36': '1',
  '1': '1',
  us: '1',
  canada: '1',
  '16': '44',
  uk: '44',
  '43': '49',
  germany: '49',
  '48': '31',
  netherlands: '31',
  '78': '33',
  france: '33',
  '6': '62',
  indonesia: '62',
  id: '62',
  '0': '7',
  ru: '7',
};

export function inferSmsCoordsFromName(serviceName: string): {
  smsCode: string;
  countryId: string;
  dialPrefix: string;
} {
  const lower = (serviceName || '').toLowerCase();

  let smsCode = 'wa';
  if (lower.includes('chatgpt') || lower.includes('openai')) smsCode = 'dr';
  else if (lower.includes('paypal') || lower.includes('باي بال')) smsCode = 'ts';
  else if (lower.includes('google') || lower.includes('gmail') || lower.includes('جوجل')) smsCode = 'go';
  else if (lower.includes('discord') || lower.includes('ديسكورد')) smsCode = 'ds';
  else if (lower.includes('سناب') || lower.includes('snapchat')) smsCode = 'fu';
  else if (lower.includes('تيك توك') || lower.includes('tiktok')) smsCode = 'lf';
  else if (lower.includes('إنستغرام') || lower.includes('انستغرام') || lower.includes('instagram')) smsCode = 'ig';
  else if (lower.includes('فيسبوك') || lower.includes('facebook')) smsCode = 'fb';
  else if (lower.includes('تويتر') || lower.includes('twitter') || lower.includes('منصة x')) smsCode = 'tw';
  else if (lower.includes('تليجرام') || lower.includes('تيليجرام') || lower.includes('telegram')) smsCode = 'tg';

  let countryId = '0';
  if (lower.includes('سعود') || lower.includes('saudi') || lower.includes('+966')) countryId = '53';
  else if (lower.includes('أمريكي') || lower.includes('usa') || lower.includes('non-voip')) countryId = '187';
  else if (lower.includes('كندي') || lower.includes('canada')) countryId = '36';
  else if (lower.includes('بريطاني') || lower.includes('uk') || lower.includes('+44')) countryId = '16';
  else if (lower.includes('ألماني') || lower.includes('germany') || lower.includes('+49')) countryId = '43';
  else if (lower.includes('هولندي') || lower.includes('netherlands') || lower.includes('+31')) countryId = '48';
  else if (lower.includes('فرنسي') || lower.includes('france') || lower.includes('+33')) countryId = '78';
  else if (lower.includes('إندونيسي') || lower.includes('indonesia') || lower.includes('+62')) countryId = '6';

  return {
    smsCode,
    countryId,
    dialPrefix: COUNTRY_DIAL_PREFIX[countryId] ?? '7',
  };
}

export function resolveOrderSmsCoords(order: OrderRecord): { smsCode: string; countryId: string } {
  if (order.sms_service_code && order.sms_country_id !== null && order.sms_country_id !== undefined) {
    return { smsCode: order.sms_service_code, countryId: order.sms_country_id };
  }
  const { smsCode, countryId } = inferSmsCoordsFromName(order.service_name || '');
  return { smsCode, countryId };
}

function checkOwnership(order: OrderRecord, options?: SmsOrderActionOptions): string | null {
  if (
    options?.requestingUserId !== undefined &&
    !options.isAdmin &&
    order.user_id !== options.requestingUserId
  ) {
    return 'لا تملك صلاحية تعديل هذا الطلب.';
  }
  return null;
}

/**
 * Instant Order Cancellation + Guaranteed Wallet Refund + Fast Automatic Provider Cancellation:
 * 1. Validates SMS order type, ownership, and guards against cancelling an order whose OTP already arrived.
 * 2. Immediately cancels the reservation on the provider site (status=8 / cancel API).
 * 3. Atomically cancels the order in DB and refunds 100% of `order.cost` to the customer's persisted wallet balance.
 * 4. If the provider enforces an early-cancel cooldown or returns a transient error, queues it in the rapid
 *    background worker so the site reservation is automatically cancelled without blocking the customer's refund.
 */
export async function cancelHeroSmsOrder(
  orderId: number,
  options?: SmsOrderActionOptions
): Promise<SmsCancelResult> {
  if (activeSmsOrderLocks.has(orderId)) {
    return { status: 'error', error: 'جاري معالجة إجراء آخر على هذا الطلب حالياً، يرجى الانتظار لحظة.' };
  }
  activeSmsOrderLocks.add(orderId);
  try {
    const order = db.getOrderById(orderId);
    if (!order) {
      return { status: 'error', error: 'الطلب غير موجود.' };
    }
    if (order.api_type !== 'sms') {
      return { status: 'error', error: 'هذا الطلب ليس طلب رقم تفعيل.' };
    }
    const authErr = checkOwnership(order, options);
    if (authErr) {
      return { status: 'error', error: authErr };
    }
    if (order.status === 'cancelled') {
      return { status: 'error', error: 'تم إلغاء هذا الطلب واسترداد قيمته مسبقاً.' };
    }
    if (order.status === 'completed' || order.sms_code) {
      return {
        status: 'code_already_arrived',
        code: order.sms_code ?? undefined,
        order,
        error: 'وصل كود التفعيل لهذا الرقم بالفعل ولا يمكن إلغاؤه.',
      };
    }

    const provider = resolveProviderForOrder(order);
    const providerId = provider?.id ?? 'herosms';
    const providerName = provider?.name ?? order.provider_name ?? 'Hero-SMS';
    const isSimulated = !order.activation_id || order.activation_id.startsWith('SIM');
    const fetchImpl = options?.fetchImpl ?? fetch;

    let providerCancelOk = true;
    let earlyCancel = false;
    let deferredJob: DeferredCancelRecord | null = null;
    let cancelErrMsg: string | undefined;

    if (!isSimulated && order.activation_id) {
      if (providerId === 'herosms' && !options?.fetchImpl) {
        if (smsClient.isConfigured()) {
          try {
            const check = await smsClient.getStatusAndCode(order.activation_id);
            if (check.status === 'ok' && check.code) {
              await smsClient.setStatus(order.activation_id, 6).catch(() => {});
              const completed = db.completeSmsOrder(order.id, check.code) ?? order;
              lastOtpPollAtMs.delete(order.id);
              return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
            }
          } catch {
            // Proceed directly to cancellation if OTP pre-check throws transiently
          }
          const cancelRes = await smsClient.setStatusDetailed(order.activation_id, 8);
          if (!cancelRes.ok && cancelRes.badStatus) {
            try {
              const recheck = await smsClient.getStatusAndCode(order.activation_id);
              if (recheck.status === 'ok' && recheck.code) {
                await smsClient.setStatus(order.activation_id, 6).catch(() => {});
                const completed = db.completeSmsOrder(order.id, recheck.code) ?? order;
                lastOtpPollAtMs.delete(order.id);
                return { status: 'code_already_arrived', code: recheck.code, order: completed, providerName };
              }
            } catch {
              // Proceed to cancel/refund if OTP recheck fails
            }
          }
          providerCancelOk = cancelRes.ok;
          earlyCancel = Boolean(cancelRes.earlyCancel);
          cancelErrMsg = cancelRes.error;
        }
      } else if (provider && isProviderConfigured(provider)) {
        try {
          const check = await checkProviderSmsCode(provider.id, order.activation_id, fetchImpl);
          if (check.status === 'ok' && check.code) {
            const completed = db.completeSmsOrder(order.id, check.code) ?? order;
            lastOtpPollAtMs.delete(order.id);
            return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
          }
        } catch {
          // Proceed directly to cancellation
        }
        const cancelRes = await cancelProviderSmsActivation(provider.id, order.activation_id, {
          reason: 'manual',
          fetchImpl,
        });
        if (!cancelRes.ok && cancelRes.badStatus) {
          try {
            const recheck = await checkProviderSmsCode(provider.id, order.activation_id, fetchImpl);
            if (recheck.status === 'ok' && recheck.code) {
              const completed = db.completeSmsOrder(order.id, recheck.code) ?? order;
              lastOtpPollAtMs.delete(order.id);
              return { status: 'code_already_arrived', code: recheck.code, order: completed, providerName };
            }
          } catch {
            // Proceed to cancel/refund if OTP recheck fails
          }
        }
        providerCancelOk = cancelRes.ok;
        earlyCancel = Boolean(cancelRes.earlyCancel);
        cancelErrMsg = cancelRes.error;
      }
    }

    const cancelled = db.cancelAndRefundOrder(order.id);
    if (!cancelled) {
      return { status: 'error', error: 'تعذر إتمام الإلغاء واسترداد الرصيد.' };
    }
    lastOtpPollAtMs.delete(order.id);

    // Enqueue deferred background cancellation ONLY after atomic DB cancel/refund succeeds
    if (!isSimulated && order.activation_id && !providerCancelOk) {
      deferredJob = db.enqueueDeferredCancel({
        orderId: order.id,
        userId: order.user_id,
        providerId,
        providerName,
        activationId: order.activation_id,
        phoneNumber: order.phone_number || order.activation_id,
        reason: 'manual',
        assignedAtIso: order.last_number_assigned_at || order.created_at,
        unlockAfterSec: earlyCancel ? GRIZZLY_MIN_CANCEL_WINDOW_SEC : 1,
      });
      if (!earlyCancel) {
        const fastTimer = setTimeout(() => {
          void runDeferredCancelBackgroundWorker({
            fetchImpl,
            onJobAlert: registeredDeferredCancelAlertHandler ?? undefined,
          }).catch(() => {});
        }, 1200);
        fastTimer.unref();
      }
    }

    const newBalance = roundUsdPrecision(db.getUser(order.user_id)?.balance ?? 0);

    return {
      status: 'cancelled',
      order: cancelled,
      providerName,
      refundedAmount: cancelled.cost,
      newBalance,
      providerCancelQueued: Boolean(deferredJob),
      deferredCancelJobId: deferredJob?.id,
      earlyCancel: earlyCancel || undefined,
      retryAfterSeconds: deferredJob
        ? earlyCancel
          ? computeCooldownRemainingSeconds(
              order.last_number_assigned_at || order.created_at,
              GRIZZLY_MIN_CANCEL_WINDOW_SEC
            )
          : 2
        : undefined,
      error: cancelErrMsg,
    };
  } finally {
    activeSmsOrderLocks.delete(orderId);
  }
}

/**
 * Effortless 1-Tap Number Replacement with Seamless Background Auto-Cancellation:
 * 1. Checks if OTP already arrived on the current number (so user never loses an arrived code).
 * 2. Attempts immediate zero-fee provider cancellation (status=8 on GrizzlySMS/Hero-SMS).
 * 3. If the provider enforces an early-cancel cooldown (EARLY_CANCEL_DENIED) AND
 *    `instantSwapWithBackgroundCancel` is enabled (default: true):
 *    - Books a brand-new number IMMEDIATELY for the user with ZERO wait & $0.00 extra fee!
 *    - Enqueues the old activation into the background Deferred Cancel Queue, where the
 *      background worker monitors its exact unlock timer and sends status=8 automatically
 *      the moment the provider unlocks cancellation — recovering 100% silently!
 * 4. If `instantSwapWithBackgroundCancel` is disabled (Strict Wait Mode):
 *    - Never double-books during early cancel; queues the order for auto-swap once cooldown ends.
 * 5. Skips duplicate/previously banned phone numbers automatically & refunds 100% if out of stock.
 */
export async function replaceHeroSmsOrderNumber(
  orderId: number,
  options?: SmsOrderActionOptions
): Promise<SmsReplaceResult> {
  if (activeSmsOrderLocks.has(orderId)) {
    return { status: 'error', error: 'جاري تنفيذ عملية استبدال لهذا الرقم حالياً، يرجى الانتظار لحظة.' };
  }
  activeSmsOrderLocks.add(orderId);
  try {
    const order = db.getOrderById(orderId);
    if (!order || order.api_type !== 'sms' || !order.activation_id) {
      return { status: 'error', error: 'طلب الرقم غير موجود أو غير قابل للاستبدال.' };
    }
    const authErr = checkOwnership(order, options);
    if (authErr) {
      return { status: 'error', error: authErr };
    }
    if (order.status === 'cancelled') {
      return { status: 'error', error: 'تم إلغاء هذا الطلب مسبقاً.' };
    }
    if (order.status === 'completed' || order.sms_code) {
      return {
        status: 'code_already_arrived',
        code: order.sms_code ?? undefined,
        order,
        error: 'وصل كود التفعيل لهذا الرقم بالفعل!',
      };
    }

    const policy = getSmsReplacementPolicy();
    const reason: SmsReplaceReason = options?.reason ?? 'banned';
    const currentReplaceCount = order.replace_count ?? 0;

    if (policy.unlimitedReplacements === false && currentReplaceCount >= policy.maxFreeReplacements) {
      return {
        status: 'limit_reached',
        order,
        replaceCount: currentReplaceCount,
        maxFreeReplacements: policy.maxFreeReplacements,
        unlimitedReplacements: false,
        error: `بلغت الحد الأقصى للاستبدالات المجانية لهذا الطلب (${currentReplaceCount}/${policy.maxFreeReplacements}). يمكنك إلغاء الطلب واسترداد 100% من الرصيد مجاناً.`,
      };
    }

    const oldPhone = order.phone_number;
    const oldActivationId = order.activation_id;
    const oldAssignedAt = order.last_number_assigned_at || order.created_at;
    const avoidSet = db.getAllAvoidPhones([...(order.replaced_phones ?? []), oldPhone]);
    const { smsCode, countryId } = resolveOrderSmsCoords(order);
    const provider = resolveProviderForOrder(order);
    const providerId = provider?.id ?? 'herosms';
    const providerName = provider?.name ?? order.provider_name ?? 'Hero-SMS';
    const isSimulated = oldActivationId.startsWith('SIM');
    const fetchImpl = options?.fetchImpl ?? fetch;
    const shouldQueueOnEarly =
      options?.queueIfEarlyCancel !== undefined
        ? options.queueIfEarlyCancel
        : policy.queueEarlyCancelAutoRetry;

    // Live provider execution (GrizzlySMS, Hero-SMS, 5sim, SMSPool, Vak-SMS)
    const useRouterLive =
      !isSimulated &&
      provider &&
      isProviderConfigured(provider) &&
      (providerId !== 'herosms' || Boolean(options?.fetchImpl));

    const useHeroLegacyLive =
      !isSimulated && providerId === 'herosms' && !options?.fetchImpl && smsClient.isConfigured();

    if (useHeroLegacyLive) {
      const check = await smsClient.getStatusAndCode(oldActivationId);
      if (check.status === 'ok' && check.code) {
        await smsClient.setStatus(oldActivationId, 6);
        const completed = db.completeSmsOrder(order.id, check.code) ?? order;
        lastOtpPollAtMs.delete(order.id);
        return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
      }

      // STEP 0: Try Hero-SMS official REST API v1 native replacement first
      let targetCancelActivationId = oldActivationId;
      let targetCancelPhone = oldPhone;
      const v1Res = await replaceHeroSmsActivationV1(oldActivationId, {
        apiKeyOverride: smsClient.getApiKey(),
        fetchImpl,
      });
      if (v1Res.ok && v1Res.activationId && v1Res.phoneNumber) {
        const cleanNewDigits = v1Res.phoneNumber.replace(/[^0-9]/g, '');
        if (!policy.avoidDuplicateNumbers || !avoidSet.has(cleanNewDigits)) {
          const updated = db.replaceSmsOrderNumber(order.id, v1Res.activationId, v1Res.phoneNumber, reason);
          lastOtpPollAtMs.delete(order.id);
          return {
            status: 'replaced',
            order: updated ?? order,
            providerName,
            oldPhone,
            newPhone: `+${v1Res.phoneNumber.replace(/^\+/, '')}`,
            newActivationId: v1Res.activationId,
            backgroundCancelQueued: false,
            usedNativeReplace: true,
            replaceCount: updated?.replace_count ?? currentReplaceCount + 1,
            maxFreeReplacements: policy.maxFreeReplacements,
            unlimitedReplacements: policy.unlimitedReplacements,
            reason,
          };
        }
        // Returned a previously rejected duplicate phone -> cancel this new activation via legacy fallback
        targetCancelActivationId = v1Res.activationId;
        targetCancelPhone = v1Res.phoneNumber;
      }

      const cancelRes = await smsClient.setStatusDetailed(targetCancelActivationId, 8);
      let deferredJob: DeferredCancelRecord | null = null;
      let retrySec: number | undefined;

      if (!cancelRes.ok) {
        if (cancelRes.badStatus) {
          try {
            const recheck = await smsClient.getStatusAndCode(oldActivationId);
            if (recheck.status === 'ok' && recheck.code) {
              await smsClient.setStatus(oldActivationId, 6).catch(() => {});
              const completed = db.completeSmsOrder(order.id, recheck.code) ?? order;
              lastOtpPollAtMs.delete(order.id);
              return { status: 'code_already_arrived', code: recheck.code, order: completed, providerName };
            }
          } catch {
            // Fall through to standard error handling
          }
        }
        retrySec = cancelRes.earlyCancel
          ? Math.max(10, computeCooldownRemainingSeconds(oldAssignedAt, GRIZZLY_MIN_CANCEL_WINDOW_SEC))
          : undefined;
        const pendingBgCount = db.countPendingDeferredCancelsForOrder(order.id);
        const stackedCapReached =
          Boolean(cancelRes.earlyCancel) &&
          policy.instantSwapWithBackgroundCancel &&
          pendingBgCount >= MAX_STACKED_DEFERRED_CANCELS_PER_ORDER;

        if (cancelRes.earlyCancel && policy.instantSwapWithBackgroundCancel && !stackedCapReached) {
          // Seamless Instant Swap: book clean non-duplicate fresh number immediately, auto-cancel old activation in background!
          const freshRes = policy.avoidDuplicateNumbers
            ? await smsClient.getNumberCleanDetailed(smsCode, countryId, avoidSet, 6, order.id)
            : await smsClient.getNumberDetailed(smsCode, countryId);

          if (freshRes.ok && freshRes.data) {
            const updated = db.replaceSmsOrderNumber(
              order.id,
              freshRes.data.id,
              freshRes.data.phone,
              reason,
              {
                providerCost: freshRes.data.cost,
                activationExpiresAt: freshRes.data.expiresAt,
                canGetAnotherSms: freshRes.data.canGetAnotherSms,
              }
            );
            if (!updated) {
              await smsClient.setStatusDetailed(freshRes.data.id, 8).catch(() => {});
              return {
                status: 'error',
                error: 'تعذر تحديث بيانات الطلب أثناء الاستبدال، يرجى المحاولة مجدداً.',
                order,
                providerName,
              };
            }
            deferredJob = db.enqueueDeferredCancel({
              orderId: order.id,
              userId: order.user_id,
              providerId,
              providerName,
              activationId: targetCancelActivationId,
              phoneNumber: targetCancelPhone || targetCancelActivationId,
              reason,
              assignedAtIso: oldAssignedAt,
              unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
            });
            lastOtpPollAtMs.delete(order.id);
            return {
              status: 'replaced',
              order: updated,
              providerName,
              oldPhone,
              newPhone: `+${freshRes.data.phone.replace(/^\+/, '')}`,
              newActivationId: freshRes.data.id,
              backgroundCancelQueued: true,
              deferredCancelJobId: deferredJob.id,
              pendingBackgroundCount: pendingBgCount + 1,
              maxStackedSwaps: MAX_STACKED_DEFERRED_CANCELS_PER_ORDER,
              retryAfterSeconds: retrySec,
              replaceCount: updated.replace_count ?? currentReplaceCount + 1,
              maxFreeReplacements: policy.maxFreeReplacements,
              unlimitedReplacements: policy.unlimitedReplacements,
              reason,
            };
          }
          // Out of stock while old number still in early-cancel cooldown -> fall back to auto-queue
        }

        if (stackedCapReached) {
          if (shouldQueueOnEarly) {
            const queued = db.markOrderPendingAutoReplace(order.id, true, reason) ?? order;
            return {
              status: 'queued_for_auto_replace',
              order: queued,
              providerName,
              earlyCancel: true,
              stackedLimitReached: true,
              pendingBackgroundCount: pendingBgCount,
              maxStackedSwaps: MAX_STACKED_DEFERRED_CANCELS_PER_ORDER,
              retryAfterSeconds: STACKED_LIMIT_WAIT_SECONDS,
              reason,
              replaceCount: currentReplaceCount,
              maxFreeReplacements: policy.maxFreeReplacements,
              unlimitedReplacements: policy.unlimitedReplacements,
              error: `تم تكديس ${pendingBgCount} أرقام قيد الإلغاء بالخلفية. يرجى الانتظار لمدة دقيقتين ثم المحاولة مرة أخرى.`,
            };
          }
          return {
            status: 'cancel_failed',
            earlyCancel: true,
            stackedLimitReached: true,
            pendingBackgroundCount: pendingBgCount,
            maxStackedSwaps: MAX_STACKED_DEFERRED_CANCELS_PER_ORDER,
            retryAfterSeconds: STACKED_LIMIT_WAIT_SECONDS,
            error: `تم الوصول للحد الأقصى للأرقام المكدسة قيد الإلغاء (${pendingBgCount}/${MAX_STACKED_DEFERRED_CANCELS_PER_ORDER}). يرجى الانتظار لمدة دقيقتين ثم المحاولة مرة أخرى.`,
            order,
            providerName,
          };
        }

        if (cancelRes.earlyCancel && shouldQueueOnEarly) {
          const queued = db.markOrderPendingAutoReplace(order.id, true, reason) ?? order;
          return {
            status: 'queued_for_auto_replace',
            order: queued,
            providerName,
            earlyCancel: true,
            retryAfterSeconds: retrySec,
            reason,
            replaceCount: currentReplaceCount,
            maxFreeReplacements: policy.maxFreeReplacements,
            unlimitedReplacements: policy.unlimitedReplacements,
            error: `النظام يشترط مهلة قصيرة قبل الإلغاء المجاني (متبقي ~${retrySec} ثانية). تم جدولة الاستبدال التلقائي وسيستبدل البوت الرقم فوراً بدون أي رسوم ($0.00)!`,
          };
        }
        return {
          status: 'cancel_failed',
          earlyCancel: cancelRes.earlyCancel,
          retryAfterSeconds: retrySec,
          error: cancelRes.error || 'تعذر إلغاء الحجز القديم حالياً.',
          order,
          providerName,
        };
      }

      if (oldPhone) {
        db.recordRejectedPhone(oldPhone);
      }
      const freshRes = policy.avoidDuplicateNumbers
        ? await smsClient.getNumberCleanDetailed(smsCode, countryId, avoidSet, 6, order.id)
        : await smsClient.getNumberDetailed(smsCode, countryId);

      if (!freshRes.ok || !freshRes.data) {
        const refunded = db.cancelAndRefundOrder(order.id);
        lastOtpPollAtMs.delete(order.id);
        const user = db.getUser(order.user_id);
        return {
          status: 'cancelled_and_refunded',
          order: refunded ?? order,
          providerName,
          oldPhone,
          refundedAmount: refunded?.cost ?? order.cost,
          newBalance: user?.balance ?? 0,
          error:
            freshRes.error ||
            'تم إلغاء الرقم القديم مجاناً، لكن لا تتوفر أرقام بديلة لهذه الدولة حالياً. تم استرداد 100% من المبلغ لرصيدك.',
        };
      }

      const updated = db.replaceSmsOrderNumber(
        order.id,
        freshRes.data.id,
        freshRes.data.phone,
        reason,
        {
          providerCost: freshRes.data.cost,
          activationExpiresAt: freshRes.data.expiresAt,
          canGetAnotherSms: freshRes.data.canGetAnotherSms,
        }
      );
      if (!updated) {
        await smsClient.setStatusDetailed(freshRes.data.id, 8).catch(() => {});
        return {
          status: 'error',
          error: 'تعذر تحديث بيانات الطلب أثناء الاستبدال، يرجى المحاولة مجدداً.',
          order,
          providerName,
        };
      }
      lastOtpPollAtMs.delete(order.id);
      return {
        status: 'replaced',
        order: updated,
        providerName,
        oldPhone,
        newPhone: `+${freshRes.data.phone.replace(/^\+/, '')}`,
        newActivationId: freshRes.data.id,
        backgroundCancelQueued: false,
        replaceCount: updated.replace_count ?? currentReplaceCount + 1,
        maxFreeReplacements: policy.maxFreeReplacements,
        unlimitedReplacements: policy.unlimitedReplacements,
        reason,
      };
    }

    if (useRouterLive && provider) {
      const check = await checkProviderSmsCode(provider.id, oldActivationId, fetchImpl);
      if (check.status === 'ok' && check.code) {
        const completed = db.completeSmsOrder(order.id, check.code) ?? order;
        lastOtpPollAtMs.delete(order.id);
        return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
      }

      // STEP 0 (Hero-SMS only): Try official REST API v1 native replacement first
      let targetCancelActivationId = oldActivationId;
      let targetCancelPhone = oldPhone;
      if (provider.id === 'herosms') {
        const v1Res = await replaceHeroSmsActivationV1(oldActivationId, { fetchImpl });
        if (v1Res.ok && v1Res.activationId && v1Res.phoneNumber) {
          const cleanNewDigits = v1Res.phoneNumber.replace(/[^0-9]/g, '');
          if (!policy.avoidDuplicateNumbers || !avoidSet.has(cleanNewDigits)) {
            const updated = db.replaceSmsOrderNumber(
              order.id,
              v1Res.activationId,
              v1Res.phoneNumber,
              reason
            );
            lastOtpPollAtMs.delete(order.id);
            return {
              status: 'replaced',
              order: updated ?? order,
              providerName,
              oldPhone,
              newPhone: `+${v1Res.phoneNumber.replace(/^\+/, '')}`,
              newActivationId: v1Res.activationId,
              backgroundCancelQueued: false,
              usedNativeReplace: true,
              replaceCount: updated?.replace_count ?? currentReplaceCount + 1,
              maxFreeReplacements: policy.maxFreeReplacements,
              unlimitedReplacements: policy.unlimitedReplacements,
              reason,
            };
          }
          targetCancelActivationId = v1Res.activationId;
          targetCancelPhone = v1Res.phoneNumber;
        }
      }

      // Fast-path: on rapid repeat swaps for GrizzlySMS while still inside the 120s lock window
      // (already has pending background cancels < 5), skip the doomed setStatus(8) round-trip
      const existingPendingBg = db.countPendingDeferredCancelsForOrder(order.id);
      const remainingLockSec = computeCooldownRemainingSeconds(
        oldAssignedAt,
        GRIZZLY_MIN_CANCEL_WINDOW_SEC
      );
      const skipDoomedEarlyCancel =
        provider.id === 'grizzlysms' &&
        policy.instantSwapWithBackgroundCancel &&
        existingPendingBg > 0 &&
        existingPendingBg < MAX_STACKED_DEFERRED_CANCELS_PER_ORDER &&
        remainingLockSec > 0;

      // STEP 1: Try immediate zero-fee cancellation (or short-circuit known early-lock repeat swap)
      const cancelRes = skipDoomedEarlyCancel
        ? {
            ok: false,
            earlyCancel: true,
            providerName,
            error: 'تخطي طلب الإلغاء المباشر داخل مهلة القفل السريعة — جاري الإلغاء بالخلفية تلقائياً.',
          }
        : await cancelProviderSmsActivation(provider.id, targetCancelActivationId, {
            reason,
            fetchImpl,
          });
      if (!cancelRes.ok) {
        if (cancelRes.badStatus) {
          try {
            const recheck = await checkProviderSmsCode(provider.id, oldActivationId, fetchImpl);
            if (recheck.status === 'ok' && recheck.code) {
              const completed = db.completeSmsOrder(order.id, recheck.code) ?? order;
              lastOtpPollAtMs.delete(order.id);
              return { status: 'code_already_arrived', code: recheck.code, order: completed, providerName };
            }
          } catch {
            // Fall through to standard error handling
          }
        }
        const retrySec = cancelRes.earlyCancel
          ? Math.max(10, computeCooldownRemainingSeconds(oldAssignedAt, GRIZZLY_MIN_CANCEL_WINDOW_SEC))
          : undefined;
        const pendingBgCount = existingPendingBg;
        const stackedCapReached =
          Boolean(cancelRes.earlyCancel) &&
          policy.instantSwapWithBackgroundCancel &&
          pendingBgCount >= MAX_STACKED_DEFERRED_CANCELS_PER_ORDER;

        // Seamless Instant Swap Mode: book clean unique fresh number immediately and monitor old activation in background!
        if (cancelRes.earlyCancel && policy.instantSwapWithBackgroundCancel && !stackedCapReached) {
          const freshRes = await executeProviderSmsOrder(
            provider.id,
            {
              serviceCode: smsCode,
              countryId,
              allowSimulationWhenUnconfigured: false,
              avoidPhones: policy.avoidDuplicateNumbers ? avoidSet : undefined,
              maxDuplicateRetries: 5,
              ownerOrderId: order.id,
            },
            fetchImpl
          );

          if (freshRes.ok && freshRes.activationId && freshRes.phoneNumber) {
            const updated = db.replaceSmsOrderNumber(
              order.id,
              freshRes.activationId,
              freshRes.phoneNumber,
              reason,
              {
                providerCost: freshRes.providerCost,
                activationExpiresAt: freshRes.activationExpiresAt,
                canGetAnotherSms: freshRes.canGetAnotherSms,
              }
            );
            if (!updated) {
              await cancelProviderSmsActivation(provider.id, freshRes.activationId, {
                reason: 'manual',
                fetchImpl,
              }).catch(() => {});
              return {
                status: 'error',
                error: 'تعذر تحديث بيانات الطلب أثناء الاستبدال، يرجى المحاولة مجدداً.',
                order,
                providerName,
              };
            }
            const deferredJob = db.enqueueDeferredCancel({
              orderId: order.id,
              userId: order.user_id,
              providerId: provider.id,
              providerName,
              activationId: targetCancelActivationId,
              phoneNumber: targetCancelPhone || targetCancelActivationId,
              reason,
              assignedAtIso: oldAssignedAt,
              unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
            });
            lastOtpPollAtMs.delete(order.id);
            return {
              status: 'replaced',
              order: updated,
              providerName,
              oldPhone,
              newPhone: `+${freshRes.phoneNumber.replace(/^\+/, '')}`,
              newActivationId: freshRes.activationId,
              backgroundCancelQueued: true,
              deferredCancelJobId: deferredJob.id,
              pendingBackgroundCount: pendingBgCount + 1,
              maxStackedSwaps: MAX_STACKED_DEFERRED_CANCELS_PER_ORDER,
              retryAfterSeconds: retrySec,
              replaceCount: updated.replace_count ?? currentReplaceCount + 1,
              maxFreeReplacements: policy.maxFreeReplacements,
              unlimitedReplacements: policy.unlimitedReplacements,
              reason,
            };
          }
          // If fresh stock failed during early cancel, fall through to queue/error without losing user's order
        }

        if (stackedCapReached) {
          if (shouldQueueOnEarly) {
            const queued = db.markOrderPendingAutoReplace(order.id, true, reason) ?? order;
            return {
              status: 'queued_for_auto_replace',
              order: queued,
              providerName,
              earlyCancel: true,
              stackedLimitReached: true,
              pendingBackgroundCount: pendingBgCount,
              maxStackedSwaps: MAX_STACKED_DEFERRED_CANCELS_PER_ORDER,
              retryAfterSeconds: STACKED_LIMIT_WAIT_SECONDS,
              reason,
              replaceCount: currentReplaceCount,
              maxFreeReplacements: policy.maxFreeReplacements,
              unlimitedReplacements: policy.unlimitedReplacements,
              error: `تم تكديس ${pendingBgCount} أرقام قيد الإلغاء بالخلفية. يرجى الانتظار لمدة دقيقتين ثم المحاولة مرة أخرى.`,
            };
          }
          return {
            status: 'cancel_failed',
            earlyCancel: true,
            stackedLimitReached: true,
            pendingBackgroundCount: pendingBgCount,
            maxStackedSwaps: MAX_STACKED_DEFERRED_CANCELS_PER_ORDER,
            retryAfterSeconds: STACKED_LIMIT_WAIT_SECONDS,
            error: `تم الوصول للحد الأقصى للأرقام المكدسة قيد الإلغاء (${pendingBgCount}/${MAX_STACKED_DEFERRED_CANCELS_PER_ORDER}). يرجى الانتظار لمدة دقيقتين ثم المحاولة مرة أخرى.`,
            order,
            providerName,
          };
        }

        if (cancelRes.earlyCancel && shouldQueueOnEarly) {
          const queued = db.markOrderPendingAutoReplace(order.id, true, reason) ?? order;
          return {
            status: 'queued_for_auto_replace',
            order: queued,
            providerName,
            earlyCancel: true,
            retryAfterSeconds: retrySec,
            reason,
            replaceCount: currentReplaceCount,
            maxFreeReplacements: policy.maxFreeReplacements,
            unlimitedReplacements: policy.unlimitedReplacements,
            error: `النظام يشترط مرور المهلة النظامية قبل الإلغاء المجاني (متبقي ~${retrySec} ثانية). تم جدولة الاستبدال التلقائي وسيتم منحك رقماً جديداً فوراً بدون خصم أي رسوم ($0.00)!`,
          };
        }
        return {
          status: 'cancel_failed',
          earlyCancel: cancelRes.earlyCancel,
          retryAfterSeconds: retrySec,
          error: cancelRes.error || 'تعذر إلغاء الحجز القديم حالياً.',
          order,
          providerName,
        };
      }

      if (oldPhone) {
        db.recordRejectedPhone(oldPhone);
      }
      // STEP 2: Immediate cancel succeeded -> request fresh clean non-repeated number (up to 6 tries)
      const freshRes = await executeProviderSmsOrder(
        provider.id,
        {
          serviceCode: smsCode,
          countryId,
          allowSimulationWhenUnconfigured: false,
          avoidPhones: policy.avoidDuplicateNumbers ? avoidSet : undefined,
          maxDuplicateRetries: 5,
          ownerOrderId: order.id,
        },
        fetchImpl
      );

      if (!freshRes.ok || !freshRes.activationId || !freshRes.phoneNumber) {
        const refunded = db.cancelAndRefundOrder(order.id);
        lastOtpPollAtMs.delete(order.id);
        const user = db.getUser(order.user_id);
        return {
          status: 'cancelled_and_refunded',
          order: refunded ?? order,
          providerName,
          oldPhone,
          refundedAmount: refunded?.cost ?? order.cost,
          newBalance: user?.balance ?? 0,
          error:
            freshRes.error ||
            'تم إلغاء الرقم القديم مجاناً، لكن لا تتوفر أرقام بديلة لهذه الدولة حالياً. تم استرداد 100% من المبلغ لرصيدك.',
        };
      }

      const updated = db.replaceSmsOrderNumber(
        order.id,
        freshRes.activationId,
        freshRes.phoneNumber,
        reason,
        {
          providerCost: freshRes.providerCost,
          activationExpiresAt: freshRes.activationExpiresAt,
          canGetAnotherSms: freshRes.canGetAnotherSms,
        }
      );
      if (!updated) {
        await cancelProviderSmsActivation(provider.id, freshRes.activationId, {
          reason: 'manual',
          fetchImpl,
        }).catch(() => {});
        return {
          status: 'error',
          error: 'تعذر تحديث بيانات الطلب أثناء الاستبدال، يرجى المحاولة مجدداً.',
          order,
          providerName,
        };
      }
      lastOtpPollAtMs.delete(order.id);
      return {
        status: 'replaced',
        order: updated,
        providerName,
        oldPhone,
        newPhone: `+${freshRes.phoneNumber.replace(/^\+/, '')}`,
        newActivationId: freshRes.activationId,
        backgroundCancelQueued: false,
        replaceCount: updated.replace_count ?? currentReplaceCount + 1,
        maxFreeReplacements: policy.maxFreeReplacements,
        unlimitedReplacements: policy.unlimitedReplacements,
        reason,
      };
    }

    // Simulated fallback when provider API key is not configured — clean carrier prefix + guaranteed non-repeat
    const remainingSimCooldown = computeCooldownRemainingSeconds(
      oldAssignedAt,
      GRIZZLY_MIN_CANCEL_WINDOW_SEC
    );
    let simDeferredJob: DeferredCancelRecord | null = null;
    if (policy.instantSwapWithBackgroundCancel && remainingSimCooldown > 0 && oldPhone) {
      simDeferredJob = db.enqueueDeferredCancel({
        orderId: order.id,
        userId: order.user_id,
        providerId,
        providerName,
        activationId: oldActivationId,
        phoneNumber: oldPhone,
        reason,
        assignedAtIso: oldAssignedAt,
        unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
      });
    }

    const newSimId = `SIM${Math.floor(100000 + Math.random() * 900000)}`;
    const newSimPhone = generateCleanUniqueSimPhone(countryId, avoidSet);
    const updated = db.replaceSmsOrderNumber(order.id, newSimId, newSimPhone, reason);
    return {
      status: 'replaced',
      order: updated ?? order,
      providerName,
      oldPhone,
      newPhone: `+${newSimPhone}`,
      newActivationId: newSimId,
      backgroundCancelQueued: Boolean(simDeferredJob),
      deferredCancelJobId: simDeferredJob?.id,
      retryAfterSeconds: simDeferredJob ? remainingSimCooldown : undefined,
      replaceCount: updated?.replace_count ?? currentReplaceCount + 1,
      maxFreeReplacements: policy.maxFreeReplacements,
      unlimitedReplacements: policy.unlimitedReplacements,
      reason,
    };
  } finally {
    activeSmsOrderLocks.delete(orderId);
  }
}

/**
 * Background Deferred Cancellation Worker:
 * Silently monitors every replaced/old activation queued during a provider's early-cancel lock,
 * waits until the required provider time window (e.g. GrizzlySMS 120s) completes, and automatically
 * sends `status=8` in the background to release the reservation & recover 100% of provider funds.
 */
export async function runDeferredCancelBackgroundWorker(opts?: {
  nowMs?: number;
  fetchImpl?: typeof fetch;
  onJobAlert?: DeferredCancelAlertHandler;
}): Promise<DeferredCancelSweepSummary> {
  const nowMs = opts?.nowMs ?? Date.now();
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const alertHandler = opts?.onJobAlert ?? registeredDeferredCancelAlertHandler;
  const pendingJobs = db.getPendingDeferredCancels();
  const summary: DeferredCancelSweepSummary = {
    checked: pendingJobs.length,
    cancelled: 0,
    expired: 0,
    failed: 0,
    retried: 0,
    jobs: [],
  };

  for (const job of pendingJobs) {
    if (activeDeferredCancelLocks.has(job.id)) continue;
    activeDeferredCancelLocks.add(job.id);

    try {
      const evalRes = evaluateDeferredCancelJob(job, nowMs);
      if (evalRes.action === 'wait') {
        summary.jobs.push(job);
        continue;
      }

      if (evalRes.action === 'expire') {
        const expired =
          db.updateDeferredCancel(job.id, {
            status: 'expired',
            completed_at: new Date(nowMs).toISOString(),
            last_error: job.last_error || 'انتهت مدة مراقبة الإلغاء الخلفي تلقائياً.',
          }) ?? job;
        summary.expired += 1;
        summary.jobs.push(expired);
        if (alertHandler) {
          await Promise.resolve(alertHandler(expired, 'expired')).catch(() => {});
        }
        continue;
      }

      const nextAttempts = job.attempts + 1;
      const isSim = job.activation_id.startsWith('SIM');
      const providerDef = getProviderDefinition(job.provider_id);

      let cancelOk = false;
      let earlyCancel = false;
      let errMsg: string | null = null;

      if (isSim) {
        cancelOk = true;
      } else if (job.provider_id === 'herosms' && !opts?.fetchImpl) {
        if (smsClient.isConfigured()) {
          const res = await smsClient.setStatusDetailed(job.activation_id, 8);
          cancelOk = res.ok;
          earlyCancel = Boolean(res.earlyCancel);
          errMsg = res.error ?? null;
        } else {
          cancelOk = true;
        }
      } else if (providerDef && isProviderConfigured(providerDef)) {
        const res = await cancelProviderSmsActivation(providerDef.id, job.activation_id, {
          reason: job.reason,
          fetchImpl,
        });
        cancelOk = res.ok;
        earlyCancel = Boolean(res.earlyCancel);
        errMsg = res.error ?? null;
      } else {
        cancelOk = true;
      }

      if (cancelOk) {
        const done =
          db.updateDeferredCancel(job.id, {
            status: 'cancelled',
            attempts: nextAttempts,
            last_attempt_at: new Date(nowMs).toISOString(),
            completed_at: new Date(nowMs).toISOString(),
            last_error: null,
          }) ?? job;
        summary.cancelled += 1;
        summary.jobs.push(done);
      } else if (earlyCancel && nextAttempts < job.max_attempts) {
        // Provider still reports cooldown (e.g. slight clock skew) -> retry silently in 15s
        const delayed =
          db.updateDeferredCancel(job.id, {
            attempts: nextAttempts,
            last_attempt_at: new Date(nowMs).toISOString(),
            unlock_at: new Date(nowMs + 15_000).toISOString(),
            last_error: errMsg,
          }) ?? job;
        summary.retried += 1;
        summary.jobs.push(delayed);
      } else if (nextAttempts >= job.max_attempts) {
        const failed =
          db.updateDeferredCancel(job.id, {
            status: 'failed',
            attempts: nextAttempts,
            last_attempt_at: new Date(nowMs).toISOString(),
            completed_at: new Date(nowMs).toISOString(),
            last_error: errMsg || 'تعذر إلغاء التفعيل في الخلفية بعد استنفاد المحاولات.',
          }) ?? job;
        summary.failed += 1;
        summary.expired += 1;
        summary.jobs.push(failed);
        if (alertHandler) {
          await Promise.resolve(alertHandler(failed, 'failed')).catch(() => {});
        }
      } else {
        const retrying =
          db.updateDeferredCancel(job.id, {
            attempts: nextAttempts,
            last_attempt_at: new Date(nowMs).toISOString(),
            unlock_at: new Date(nowMs + 15_000).toISOString(),
            last_error: errMsg,
          }) ?? job;
        summary.retried += 1;
        summary.jobs.push(retrying);
      }
    } finally {
      activeDeferredCancelLocks.delete(job.id);
    }
  }

  return summary;
}

/**
 * Polls a live (non-simulated) active SMS order for arrived OTP on a safe interval,
 * preventing customers on Telegram from having to manually press "Check Code" repeatedly.
 */
async function pollLiveOrderOtpIfDue(
  order: OrderRecord,
  nowMs: number,
  opts?: { fetchImpl?: typeof fetch; forceCheck?: boolean }
): Promise<WatchdogOrderEvent | null> {
  if (
    order.api_type !== 'sms' ||
    order.status !== 'processing' ||
    order.sms_code ||
    !order.activation_id ||
    order.activation_id.startsWith('SIM') ||
    activeSmsOrderLocks.has(order.id)
  ) {
    return null;
  }

  const lastChecked = lastOtpPollAtMs.get(order.id) ?? 0;
  const assignedAtMs = Date.parse(order.last_number_assigned_at || order.created_at);
  const dueByInterval =
    lastChecked > 0
      ? nowMs - lastChecked >= OTP_WATCHDOG_POLL_INTERVAL_MS
      : !Number.isFinite(assignedAtMs) || nowMs - assignedAtMs >= OTP_WATCHDOG_INITIAL_DELAY_MS;

  if (!opts?.forceCheck && !dueByInterval) {
    return null;
  }

  const provider = resolveProviderForOrder(order);
  const providerId = provider?.id ?? 'herosms';
  const providerName = provider?.name ?? order.provider_name ?? 'Hero-SMS';
  const useHeroLegacy = providerId === 'herosms' && !opts?.fetchImpl && smsClient.isConfigured();
  const useRouter = Boolean(provider && isProviderConfigured(provider));

  if (!useHeroLegacy && !useRouter) {
    return null;
  }

  activeSmsOrderLocks.add(order.id);
  lastOtpPollAtMs.set(order.id, nowMs);
  try {
    const freshOrder = db.getOrderById(order.id);
    if (!freshOrder || freshOrder.status !== 'processing' || freshOrder.sms_code || !freshOrder.activation_id) {
      return null;
    }

    if (useHeroLegacy) {
      const check = await smsClient.getStatusAndCode(freshOrder.activation_id);
      if (check.status === 'ok' && check.code) {
        await smsClient.setStatus(freshOrder.activation_id, 6).catch(() => {});
        const completed = db.completeSmsOrder(freshOrder.id, check.code) ?? freshOrder;
        lastOtpPollAtMs.delete(freshOrder.id);
        return {
          type: 'code_received',
          order: completed,
          providerName,
          code: check.code,
        };
      }
      if (check.status === 'cancelled') {
        const refunded = db.cancelAndRefundOrder(freshOrder.id);
        lastOtpPollAtMs.delete(freshOrder.id);
        if (refunded) {
          const newBalance = roundUsdPrecision(db.getUser(refunded.user_id)?.balance ?? 0);
          return {
            type: 'cancelled_and_refunded',
            order: refunded,
            providerName,
            oldPhone: refunded.phone_number,
            refundedAmount: refunded.cost,
            newBalance,
            error: 'تم إلغاء الرقم أو انتهت صلاحيته لدى المزود وتم استرداد 100% من المبلغ تلقائياً لمحفظتك.',
          };
        }
      }
      return null;
    }

    if (useRouter && provider) {
      const check = await checkProviderSmsCode(
        provider.id,
        freshOrder.activation_id,
        opts?.fetchImpl ?? fetch
      );
      if (check.status === 'ok' && check.code) {
        const completed = db.completeSmsOrder(freshOrder.id, check.code) ?? freshOrder;
        lastOtpPollAtMs.delete(freshOrder.id);
        return {
          type: 'code_received',
          order: completed,
          providerName,
          code: check.code,
        };
      }
      if (check.status === 'cancelled') {
        const refunded = db.cancelAndRefundOrder(freshOrder.id);
        lastOtpPollAtMs.delete(freshOrder.id);
        if (refunded) {
          const newBalance = roundUsdPrecision(db.getUser(refunded.user_id)?.balance ?? 0);
          return {
            type: 'cancelled_and_refunded',
            order: refunded,
            providerName,
            oldPhone: refunded.phone_number,
            refundedAmount: refunded.cost,
            newBalance,
            error: 'تم إلغاء الرقم أو انتهت صلاحيته لدى المزود وتم استرداد 100% من المبلغ تلقائياً لمحفظتك.',
          };
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    activeSmsOrderLocks.delete(order.id);
  }
}

/**
 * Background watchdog sweep for:
 * 1. Background deferred cancellations (cancelling old numbers silently once provider cooldown ends)
 * 2. Active SMS orders (delivering arrived OTPs automatically or auto-replacing numbers with $0 extra fee)
 */
export async function runAutoReplaceWatchdogSweep(
  onEvent?: (event: WatchdogOrderEvent) => Promise<void> | void,
  opts?: {
    nowMs?: number;
    fetchImpl?: typeof fetch;
    checkLiveOtpNow?: boolean;
    onDeferredCancelAlert?: (job: DeferredCancelRecord, kind: 'failed' | 'expired') => Promise<void> | void;
  }
): Promise<WatchdogOrderEvent[]> {
  const events: WatchdogOrderEvent[] = [];
  const nowMs = opts?.nowMs ?? Date.now();

  // 1. Process all background deferred cancellations first
  await runDeferredCancelBackgroundWorker({
    nowMs,
    fetchImpl: opts?.fetchImpl,
    onJobAlert: opts?.onDeferredCancelAlert,
  });

  // 2. Process active processing SMS orders: deliver arrived OTPs automatically, then evaluate auto-replace
  const policy = getSmsReplacementPolicy();
  const activeOrders = db.getActiveProcessingSmsOrders();

  for (const order of activeOrders) {
    if (activeSmsOrderLocks.has(order.id)) continue;

    const otpEvent = await pollLiveOrderOtpIfDue(order, nowMs, {
      fetchImpl: opts?.fetchImpl,
      forceCheck: opts?.checkLiveOtpNow,
    });
    if (otpEvent) {
      events.push(otpEvent);
      if (onEvent) await onEvent(otpEvent);
      continue;
    }

    const trigger = evaluateAutoReplaceTrigger(order, policy, nowMs);
    if (!trigger.shouldRun || !trigger.reason) continue;

    const result = await replaceHeroSmsOrderNumber(order.id, {
      reason: trigger.reason,
      queueIfEarlyCancel: true,
      fetchImpl: opts?.fetchImpl,
    });

    if (result.status === 'code_already_arrived' && result.order && result.code) {
      const ev: WatchdogOrderEvent = {
        type: 'code_received',
        order: result.order,
        providerName: result.providerName || order.provider_name || 'GrizzlySMS',
        code: result.code,
      };
      events.push(ev);
      if (onEvent) await onEvent(ev);
    } else if (result.status === 'replaced' && result.order && result.newPhone && result.newActivationId) {
      const ev: WatchdogOrderEvent = {
        type: 'auto_replaced',
        order: result.order,
        providerName: result.providerName || order.provider_name || 'GrizzlySMS',
        oldPhone: result.oldPhone,
        newPhone: result.newPhone,
        newActivationId: result.newActivationId,
        reason: trigger.reason,
      };
      events.push(ev);
      if (onEvent) await onEvent(ev);
    } else if (result.status === 'cancelled_and_refunded' && result.order) {
      const ev: WatchdogOrderEvent = {
        type: 'cancelled_and_refunded',
        order: result.order,
        providerName: result.providerName || order.provider_name || 'GrizzlySMS',
        oldPhone: result.oldPhone,
        refundedAmount: result.refundedAmount,
        newBalance: result.newBalance,
        error: result.error,
      };
      events.push(ev);
      if (onEvent) await onEvent(ev);
    }
  }

  return events;
}
