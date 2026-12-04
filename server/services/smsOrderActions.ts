import { db, type DeferredCancelRecord, type OrderRecord } from '../db.ts';
import { smsClient } from './smsService.ts';
import { getProviderDefinition, isProviderConfigured } from './providerRegistry.ts';
import {
  cancelProviderSmsActivation,
  checkProviderSmsCode,
  executeProviderSmsOrder,
  resolveProviderForOrder,
} from './providerOrderRouter.ts';
import {
  computeCooldownRemainingSeconds,
  evaluateAutoReplaceTrigger,
  evaluateDeferredCancelJob,
  getSmsReplacementPolicy,
  GRIZZLY_MIN_CANCEL_WINDOW_SEC,
  isPreviouslyRejectedPhone,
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
  replaceCount?: number;
  maxFreeReplacements?: number;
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
  retried: number;
  jobs: DeferredCancelRecord[];
}

// Per-order and per-job mutexes to prevent double-refund or double-booking on concurrent clicks/sweeps
const activeSmsOrderLocks = new Set<number>();
const activeDeferredCancelLocks = new Set<number>();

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
 * Cancels an active SMS number safely on its exact issuing provider (status=8 on GrizzlySMS/Hero-SMS
 * for 100% zero-fee provider refund) and refunds the user's balance.
 * If the OTP already arrived right as cancel was clicked, delivers the OTP instead.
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
    const providerName = provider?.name ?? 'Hero-SMS';
    const isSimulated = !order.activation_id || order.activation_id.startsWith('SIM');
    const fetchImpl = options?.fetchImpl ?? fetch;

    if (!isSimulated && order.activation_id) {
      if (providerId === 'herosms' && !options?.fetchImpl) {
        if (smsClient.isConfigured()) {
          const check = await smsClient.getStatusAndCode(order.activation_id);
          if (check.status === 'ok' && check.code) {
            await smsClient.setStatus(order.activation_id, 6);
            const completed = db.completeSmsOrder(order.id, check.code) ?? order;
            return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
          }
          const cancelRes = await smsClient.setStatusDetailed(order.activation_id, 8);
          if (!cancelRes.ok) {
            return {
              status: 'cancel_failed',
              earlyCancel: cancelRes.earlyCancel,
              retryAfterSeconds: cancelRes.earlyCancel
                ? computeCooldownRemainingSeconds(
                    order.last_number_assigned_at || order.created_at,
                    GRIZZLY_MIN_CANCEL_WINDOW_SEC
                  )
                : undefined,
              error: cancelRes.error || `تعذر إلغاء الحجز لدى موقع ${providerName} حالياً.`,
              order,
              providerName,
            };
          }
        }
      } else if (provider && isProviderConfigured(provider)) {
        const check = await checkProviderSmsCode(provider.id, order.activation_id, fetchImpl);
        if (check.status === 'ok' && check.code) {
          const completed = db.completeSmsOrder(order.id, check.code) ?? order;
          return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
        }
        const cancelRes = await cancelProviderSmsActivation(provider.id, order.activation_id, fetchImpl);
        if (!cancelRes.ok) {
          return {
            status: 'cancel_failed',
            earlyCancel: cancelRes.earlyCancel,
            retryAfterSeconds: cancelRes.earlyCancel
              ? computeCooldownRemainingSeconds(
                  order.last_number_assigned_at || order.created_at,
                  GRIZZLY_MIN_CANCEL_WINDOW_SEC
                )
              : undefined,
            error: cancelRes.error || `تعذر إلغاء الحجز لدى موقع ${providerName} حالياً.`,
            order,
            providerName,
          };
        }
      }
    }

    const cancelled = db.cancelAndRefundOrder(order.id);
    const user = db.getUser(order.user_id);
    return {
      status: 'cancelled',
      order: cancelled ?? order,
      providerName,
      refundedAmount: cancelled?.cost ?? order.cost,
      newBalance: user?.balance ?? 0,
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

    if (currentReplaceCount >= policy.maxFreeReplacements) {
      return {
        status: 'limit_reached',
        order,
        replaceCount: currentReplaceCount,
        maxFreeReplacements: policy.maxFreeReplacements,
        error: `بلغت الحد الأقصى للاستبدالات المجانية لهذا الطلب (${currentReplaceCount}/${policy.maxFreeReplacements}). يمكنك إلغاء الطلب واسترداد 100% من الرصيد مجاناً.`,
      };
    }

    const oldPhone = order.phone_number;
    const oldActivationId = order.activation_id;
    const oldAssignedAt = order.last_number_assigned_at || order.created_at;
    const previouslyRejected = [...(order.replaced_phones ?? []), oldPhone].filter(Boolean);
    const { smsCode, countryId } = resolveOrderSmsCoords(order);
    const provider = resolveProviderForOrder(order);
    const providerId = provider?.id ?? 'herosms';
    const providerName = provider?.name ?? 'Hero-SMS';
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
        return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
      }

      const cancelRes = await smsClient.setStatusDetailed(oldActivationId, 8);
      let deferredJob: DeferredCancelRecord | null = null;
      let retrySec: number | undefined;

      if (!cancelRes.ok) {
        retrySec = cancelRes.earlyCancel
          ? Math.max(10, computeCooldownRemainingSeconds(oldAssignedAt, GRIZZLY_MIN_CANCEL_WINDOW_SEC))
          : undefined;

        if (cancelRes.earlyCancel && policy.instantSwapWithBackgroundCancel) {
          // Seamless Instant Swap: book fresh number immediately, auto-cancel old activation in background!
          let freshRes = await smsClient.getNumberDetailed(smsCode, countryId);
          if (policy.avoidDuplicateNumbers) {
            for (let attempt = 0; attempt < 2 && freshRes.ok && freshRes.data; attempt++) {
              if (!isPreviouslyRejectedPhone(freshRes.data.phone, previouslyRejected)) break;
              const dupCancel = await smsClient.setStatusDetailed(freshRes.data.id, 8);
              if (!dupCancel.ok && dupCancel.earlyCancel) {
                db.enqueueDeferredCancel({
                  orderId: order.id,
                  userId: order.user_id,
                  providerId,
                  providerName,
                  activationId: freshRes.data.id,
                  phoneNumber: freshRes.data.phone,
                  reason,
                  assignedAtIso: new Date().toISOString(),
                  unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
                });
              }
              freshRes = await smsClient.getNumberDetailed(smsCode, countryId);
            }
          }

          if (freshRes.ok && freshRes.data) {
            deferredJob = db.enqueueDeferredCancel({
              orderId: order.id,
              userId: order.user_id,
              providerId,
              providerName,
              activationId: oldActivationId,
              phoneNumber: oldPhone || oldActivationId,
              reason,
              assignedAtIso: oldAssignedAt,
              unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
            });
            const updated = db.replaceSmsOrderNumber(order.id, freshRes.data.id, freshRes.data.phone, reason);
            return {
              status: 'replaced',
              order: updated ?? order,
              providerName,
              oldPhone,
              newPhone: `+${freshRes.data.phone.replace(/^\+/, '')}`,
              newActivationId: freshRes.data.id,
              backgroundCancelQueued: true,
              deferredCancelJobId: deferredJob.id,
              retryAfterSeconds: retrySec,
              replaceCount: updated?.replace_count ?? currentReplaceCount + 1,
              maxFreeReplacements: policy.maxFreeReplacements,
              reason,
            };
          }
          // Out of stock while old number still in early-cancel cooldown -> fall back to auto-queue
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
            error: `مزود ${providerName} يشترط مهلة قصيرة قبل الإلغاء المجاني (متبقي ~${retrySec} ثانية). تم جدولة الاستبدال التلقائي وسيستبدل البوت الرقم فوراً بدون أي رسوم ($0.00)!`,
          };
        }
        return {
          status: 'cancel_failed',
          earlyCancel: cancelRes.earlyCancel,
          retryAfterSeconds: retrySec,
          error: cancelRes.error || `تعذر إلغاء الحجز القديم من موقع ${providerName} حالياً.`,
          order,
          providerName,
        };
      }

      let freshRes = await smsClient.getNumberDetailed(smsCode, countryId);
      if (policy.avoidDuplicateNumbers) {
        for (let attempt = 0; attempt < 2 && freshRes.ok && freshRes.data; attempt++) {
          if (!isPreviouslyRejectedPhone(freshRes.data.phone, previouslyRejected)) break;
          const dupCancel = await smsClient.setStatusDetailed(freshRes.data.id, 8);
          if (!dupCancel.ok && dupCancel.earlyCancel) {
            db.enqueueDeferredCancel({
              orderId: order.id,
              userId: order.user_id,
              providerId,
              providerName,
              activationId: freshRes.data.id,
              phoneNumber: freshRes.data.phone,
              reason,
              assignedAtIso: new Date().toISOString(),
              unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
            });
          }
          freshRes = await smsClient.getNumberDetailed(smsCode, countryId);
        }
      }

      if (!freshRes.ok || !freshRes.data) {
        const refunded = db.cancelAndRefundOrder(order.id);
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
            `تم إلغاء الرقم القديم مجاناً، لكن لا تتوفر أرقام بديلة لهذه الدولة حالياً في ${providerName}. تم استرداد 100% من المبلغ لرصيدك.`,
        };
      }

      const updated = db.replaceSmsOrderNumber(order.id, freshRes.data.id, freshRes.data.phone, reason);
      return {
        status: 'replaced',
        order: updated ?? order,
        providerName,
        oldPhone,
        newPhone: `+${freshRes.data.phone.replace(/^\+/, '')}`,
        newActivationId: freshRes.data.id,
        backgroundCancelQueued: false,
        replaceCount: updated?.replace_count ?? currentReplaceCount + 1,
        maxFreeReplacements: policy.maxFreeReplacements,
        reason,
      };
    }

    if (useRouterLive && provider) {
      const check = await checkProviderSmsCode(provider.id, oldActivationId, fetchImpl);
      if (check.status === 'ok' && check.code) {
        const completed = db.completeSmsOrder(order.id, check.code) ?? order;
        return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
      }

      // STEP 1: Try immediate zero-fee cancellation (status=8 on GrizzlySMS)
      const cancelRes = await cancelProviderSmsActivation(provider.id, oldActivationId, fetchImpl);
      if (!cancelRes.ok) {
        const retrySec = cancelRes.earlyCancel
          ? Math.max(10, computeCooldownRemainingSeconds(oldAssignedAt, GRIZZLY_MIN_CANCEL_WINDOW_SEC))
          : undefined;

        // Seamless Instant Swap Mode: book fresh number immediately and monitor old activation in background!
        if (cancelRes.earlyCancel && policy.instantSwapWithBackgroundCancel) {
          let freshRes = await executeProviderSmsOrder(
            provider.id,
            {
              serviceCode: smsCode,
              countryId,
              allowSimulationWhenUnconfigured: false,
            },
            fetchImpl
          );

          if (policy.avoidDuplicateNumbers) {
            for (
              let attempt = 0;
              attempt < 2 && freshRes.ok && freshRes.activationId && freshRes.phoneNumber;
              attempt++
            ) {
              if (!isPreviouslyRejectedPhone(freshRes.phoneNumber, previouslyRejected)) break;
              const dupCancel = await cancelProviderSmsActivation(
                provider.id,
                freshRes.activationId,
                fetchImpl
              );
              if (!dupCancel.ok && dupCancel.earlyCancel) {
                db.enqueueDeferredCancel({
                  orderId: order.id,
                  userId: order.user_id,
                  providerId: provider.id,
                  providerName,
                  activationId: freshRes.activationId,
                  phoneNumber: freshRes.phoneNumber,
                  reason,
                  assignedAtIso: new Date().toISOString(),
                  unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
                });
              }
              freshRes = await executeProviderSmsOrder(
                provider.id,
                {
                  serviceCode: smsCode,
                  countryId,
                  allowSimulationWhenUnconfigured: false,
                },
                fetchImpl
              );
            }
          }

          if (freshRes.ok && freshRes.activationId && freshRes.phoneNumber) {
            const deferredJob = db.enqueueDeferredCancel({
              orderId: order.id,
              userId: order.user_id,
              providerId: provider.id,
              providerName,
              activationId: oldActivationId,
              phoneNumber: oldPhone || oldActivationId,
              reason,
              assignedAtIso: oldAssignedAt,
              unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
            });
            const updated = db.replaceSmsOrderNumber(
              order.id,
              freshRes.activationId,
              freshRes.phoneNumber,
              reason
            );
            return {
              status: 'replaced',
              order: updated ?? order,
              providerName,
              oldPhone,
              newPhone: `+${freshRes.phoneNumber.replace(/^\+/, '')}`,
              newActivationId: freshRes.activationId,
              backgroundCancelQueued: true,
              deferredCancelJobId: deferredJob.id,
              retryAfterSeconds: retrySec,
              replaceCount: updated?.replace_count ?? currentReplaceCount + 1,
              maxFreeReplacements: policy.maxFreeReplacements,
              reason,
            };
          }
          // If fresh stock failed during early cancel, fall through to queue/error without losing user's order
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
            error: `موقع ${providerName} يشترط مرور المهلة النظامية قبل الإلغاء المجاني (متبقي ~${retrySec} ثانية). تم جدولة الاستبدال التلقائي وسيتم منحك رقماً جديداً فوراً بدون خصم أي رسوم ($0.00)!`,
          };
        }
        return {
          status: 'cancel_failed',
          earlyCancel: cancelRes.earlyCancel,
          retryAfterSeconds: retrySec,
          error: cancelRes.error || `تعذر إلغاء الحجز القديم من موقع ${providerName} حالياً.`,
          order,
          providerName,
        };
      }

      // STEP 2: Immediate cancel succeeded -> request fresh number
      let freshRes = await executeProviderSmsOrder(
        provider.id,
        {
          serviceCode: smsCode,
          countryId,
          allowSimulationWhenUnconfigured: false,
        },
        fetchImpl
      );

      if (policy.avoidDuplicateNumbers) {
        for (
          let attempt = 0;
          attempt < 2 && freshRes.ok && freshRes.activationId && freshRes.phoneNumber;
          attempt++
        ) {
          if (!isPreviouslyRejectedPhone(freshRes.phoneNumber, previouslyRejected)) break;
          const dupCancel = await cancelProviderSmsActivation(provider.id, freshRes.activationId, fetchImpl);
          if (!dupCancel.ok && dupCancel.earlyCancel) {
            db.enqueueDeferredCancel({
              orderId: order.id,
              userId: order.user_id,
              providerId: provider.id,
              providerName,
              activationId: freshRes.activationId,
              phoneNumber: freshRes.phoneNumber,
              reason,
              assignedAtIso: new Date().toISOString(),
              unlockAfterSec: GRIZZLY_MIN_CANCEL_WINDOW_SEC,
            });
          }
          freshRes = await executeProviderSmsOrder(
            provider.id,
            {
              serviceCode: smsCode,
              countryId,
              allowSimulationWhenUnconfigured: false,
            },
            fetchImpl
          );
        }
      }

      if (!freshRes.ok || !freshRes.activationId || !freshRes.phoneNumber) {
        const refunded = db.cancelAndRefundOrder(order.id);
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
            `تم إلغاء الرقم القديم مجاناً، لكن لا تتوفر أرقام بديلة لهذه الدولة حالياً في ${providerName}. تم استرداد 100% من المبلغ لرصيدك.`,
        };
      }

      const updated = db.replaceSmsOrderNumber(
        order.id,
        freshRes.activationId,
        freshRes.phoneNumber,
        reason
      );
      return {
        status: 'replaced',
        order: updated ?? order,
        providerName,
        oldPhone,
        newPhone: `+${freshRes.phoneNumber.replace(/^\+/, '')}`,
        newActivationId: freshRes.activationId,
        backgroundCancelQueued: false,
        replaceCount: updated?.replace_count ?? currentReplaceCount + 1,
        maxFreeReplacements: policy.maxFreeReplacements,
        reason,
      };
    }

    // Simulated fallback when provider API key is not configured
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
    const dialPrefix = COUNTRY_DIAL_PREFIX[countryId.toLowerCase()] ?? '966';
    let newSimPhone = `${dialPrefix}${Math.floor(500000000 + Math.random() * 499999999)}`;
    if (isPreviouslyRejectedPhone(newSimPhone, previouslyRejected)) {
      newSimPhone = `${dialPrefix}${Math.floor(500000000 + Math.random() * 499999999)}`;
    }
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
}): Promise<DeferredCancelSweepSummary> {
  const nowMs = opts?.nowMs ?? Date.now();
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const pendingJobs = db.getPendingDeferredCancels();
  const summary: DeferredCancelSweepSummary = {
    checked: pendingJobs.length,
    cancelled: 0,
    expired: 0,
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
        const res = await cancelProviderSmsActivation(providerDef.id, job.activation_id, fetchImpl);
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
        summary.expired += 1;
        summary.jobs.push(failed);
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
 * Background watchdog sweep for BOTH:
 * 1. Background deferred cancellations (cancelling old numbers silently once provider cooldown ends)
 * 2. Active SMS orders (delivering arrived OTPs or auto-replacing numbers with $0 extra fee)
 */
export async function runAutoReplaceWatchdogSweep(
  onEvent?: (event: WatchdogOrderEvent) => Promise<void> | void,
  opts?: { nowMs?: number; fetchImpl?: typeof fetch }
): Promise<WatchdogOrderEvent[]> {
  const events: WatchdogOrderEvent[] = [];
  const nowMs = opts?.nowMs ?? Date.now();

  // 1. Process all background deferred cancellations first
  await runDeferredCancelBackgroundWorker({ nowMs, fetchImpl: opts?.fetchImpl });

  // 2. Process active processing SMS orders for timeout / queued auto-replacement
  const policy = getSmsReplacementPolicy();
  const activeOrders = db.getActiveProcessingSmsOrders();

  for (const order of activeOrders) {
    if (activeSmsOrderLocks.has(order.id)) continue;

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
