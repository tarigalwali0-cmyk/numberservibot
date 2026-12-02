import { db, type OrderRecord } from '../db.ts';
import { smsClient } from './smsService.ts';
import { isProviderConfigured } from './providerRegistry.ts';
import {
  cancelProviderSmsActivation,
  checkProviderSmsCode,
  executeProviderSmsOrder,
  resolveProviderForOrder,
} from './providerOrderRouter.ts';

export interface SmsReplaceResult {
  status: 'replaced' | 'code_already_arrived' | 'cancel_failed' | 'cancelled_and_refunded' | 'error';
  order?: OrderRecord;
  providerName?: string;
  oldPhone?: string | null;
  newPhone?: string;
  newActivationId?: string;
  code?: string;
  refundedAmount?: number;
  newBalance?: number;
  earlyCancel?: boolean;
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
  error?: string;
}

const COUNTRY_DIAL_PREFIX: Record<string, string> = {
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
  if (lower.includes('أمريكي') || lower.includes('usa') || lower.includes('non-voip')) countryId = '187';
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

/**
 * Cancels an active SMS number safely on its exact issuing provider and refunds the user's balance.
 * If the OTP already arrived right as cancel was clicked, delivers the OTP instead.
 */
export async function cancelHeroSmsOrder(orderId: number): Promise<SmsCancelResult> {
  const order = db.getOrderById(orderId);
  if (!order) {
    return { status: 'error', error: 'الطلب غير موجود.' };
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

  if (!isSimulated && order.activation_id) {
    if (providerId === 'herosms') {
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
            error: cancelRes.error || `تعذر إلغاء الحجز لدى موقع ${providerName} حالياً.`,
            order,
            providerName,
          };
        }
      }
    } else if (provider && isProviderConfigured(provider)) {
      const check = await checkProviderSmsCode(provider.id, order.activation_id);
      if (check.status === 'ok' && check.code) {
        const completed = db.completeSmsOrder(order.id, check.code) ?? order;
        return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
      }
      const cancelRes = await cancelProviderSmsActivation(provider.id, order.activation_id);
      if (!cancelRes.ok) {
        return {
          status: 'cancel_failed',
          earlyCancel: cancelRes.earlyCancel,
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
}

/**
 * Fast 1-tap number replacement across ALL connected SMS providers (Hero-SMS, GrizzlySMS, 5sim, SMSPool, Vak-SMS):
 * 1. Checks if OTP already arrived (so user never loses an arrived code).
 * 2. Cancels the old reservation on the exact issuing provider.
 * 3. Immediately books a fresh number for the same app & country on that exact provider.
 * 4. Updates the same order with the new number at $0 extra charge — OR refunds full balance if out of stock.
 */
export async function replaceHeroSmsOrderNumber(orderId: number): Promise<SmsReplaceResult> {
  const order = db.getOrderById(orderId);
  if (!order || order.api_type !== 'sms' || !order.activation_id) {
    return { status: 'error', error: 'طلب الرقم غير موجود أو غير قابل للاستبدال.' };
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

  const oldPhone = order.phone_number;
  const oldActivationId = order.activation_id;
  const { smsCode, countryId } = resolveOrderSmsCoords(order);
  const provider = resolveProviderForOrder(order);
  const providerId = provider?.id ?? 'herosms';
  const providerName = provider?.name ?? 'Hero-SMS';
  const isSimulated = oldActivationId.startsWith('SIM');

  if (!isSimulated && providerId === 'herosms' && smsClient.isConfigured()) {
    const check = await smsClient.getStatusAndCode(oldActivationId);
    if (check.status === 'ok' && check.code) {
      await smsClient.setStatus(oldActivationId, 6);
      const completed = db.completeSmsOrder(order.id, check.code) ?? order;
      return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
    }

    const cancelRes = await smsClient.setStatusDetailed(oldActivationId, 8);
    if (!cancelRes.ok) {
      return {
        status: 'cancel_failed',
        earlyCancel: cancelRes.earlyCancel,
        error: cancelRes.error || `تعذر إلغاء الحجز القديم من موقع ${providerName} حالياً.`,
        order,
        providerName,
      };
    }

    const freshRes = await smsClient.getNumberDetailed(smsCode, countryId);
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
          `تم إلغاء الرقم القديم، لكن لا تتوفر أرقام بديلة لهذه الدولة حالياً في ${providerName}. تم استرداد كامل المبلغ لرصيدك.`,
      };
    }

    const updated = db.replaceSmsOrderNumber(order.id, freshRes.data.id, freshRes.data.phone);
    return {
      status: 'replaced',
      order: updated ?? order,
      providerName,
      oldPhone,
      newPhone: `+${freshRes.data.phone}`,
      newActivationId: freshRes.data.id,
    };
  }

  if (!isSimulated && provider && providerId !== 'herosms' && isProviderConfigured(provider)) {
    const check = await checkProviderSmsCode(provider.id, oldActivationId);
    if (check.status === 'ok' && check.code) {
      const completed = db.completeSmsOrder(order.id, check.code) ?? order;
      return { status: 'code_already_arrived', code: check.code, order: completed, providerName };
    }

    const cancelRes = await cancelProviderSmsActivation(provider.id, oldActivationId);
    if (!cancelRes.ok) {
      return {
        status: 'cancel_failed',
        earlyCancel: cancelRes.earlyCancel,
        error: cancelRes.error || `تعذر إلغاء الحجز القديم من موقع ${providerName} حالياً.`,
        order,
        providerName,
      };
    }

    const freshRes = await executeProviderSmsOrder(provider.id, {
      serviceCode: smsCode,
      countryId,
      allowSimulationWhenUnconfigured: false,
    });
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
          `تم إلغاء الرقم القديم، لكن لا تتوفر أرقام بديلة لهذه الدولة حالياً في ${providerName}. تم استرداد كامل المبلغ لرصيدك.`,
      };
    }

    const updated = db.replaceSmsOrderNumber(order.id, freshRes.activationId, freshRes.phoneNumber);
    return {
      status: 'replaced',
      order: updated ?? order,
      providerName,
      oldPhone,
      newPhone: `+${freshRes.phoneNumber}`,
      newActivationId: freshRes.activationId,
    };
  }

  // Simulated fallback when provider API key is not configured
  const newSimId = `SIM${Math.floor(100000 + Math.random() * 900000)}`;
  const dialPrefix = COUNTRY_DIAL_PREFIX[countryId.toLowerCase()] ?? '7';
  const newSimPhone = `${dialPrefix}${Math.floor(2000000000 + Math.random() * 7000000000)}`;
  const updated = db.replaceSmsOrderNumber(order.id, newSimId, newSimPhone);
  return {
    status: 'replaced',
    order: updated ?? order,
    providerName,
    oldPhone,
    newPhone: `+${newSimPhone}`,
    newActivationId: newSimId,
  };
}

