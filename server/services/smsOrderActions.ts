import { db, type OrderRecord } from '../db.ts';
import { smsClient } from './smsService.ts';

export interface SmsReplaceResult {
  status: 'replaced' | 'code_already_arrived' | 'cancel_failed' | 'cancelled_and_refunded' | 'error';
  order?: OrderRecord;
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
  code?: string;
  refundedAmount?: number;
  newBalance?: number;
  earlyCancel?: boolean;
  error?: string;
}

export function resolveOrderSmsCoords(order: OrderRecord): { smsCode: string; countryId: string } {
  if (order.sms_service_code && order.sms_country_id !== null && order.sms_country_id !== undefined) {
    return { smsCode: order.sms_service_code, countryId: order.sms_country_id };
  }
  const name = (order.service_name || '').toLowerCase();
  const smsCode = name.includes('تليجرام') || name.includes('telegram') ? 'tg' : 'wa';
  let countryId = '0';
  if (name.includes('أمريكي') || name.includes('usa')) countryId = '187';
  else if (name.includes('بريطاني') || name.includes('uk')) countryId = '16';
  return { smsCode, countryId };
}

/**
 * Cancels an active Hero-SMS number safely and refunds the user's balance.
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

  const isLive = Boolean(
    order.activation_id && smsClient.isConfigured() && !order.activation_id.startsWith('SIM')
  );

  if (isLive && order.activation_id) {
    const check = await smsClient.getStatusAndCode(order.activation_id);
    if (check.status === 'ok' && check.code) {
      await smsClient.setStatus(order.activation_id, 6);
      const completed = db.completeSmsOrder(order.id, check.code) ?? order;
      return { status: 'code_already_arrived', code: check.code, order: completed };
    }

    const cancelRes = await smsClient.setStatusDetailed(order.activation_id, 8);
    if (!cancelRes.ok) {
      return {
        status: 'cancel_failed',
        earlyCancel: cancelRes.earlyCancel,
        error: cancelRes.error || 'تعذر إلغاء الحجز لدى موقع Hero-SMS حالياً.',
        order,
      };
    }
  }

  const cancelled = db.cancelAndRefundOrder(order.id);
  const user = db.getUser(order.user_id);
  return {
    status: 'cancelled',
    order: cancelled ?? order,
    refundedAmount: cancelled?.cost ?? order.cost,
    newBalance: user?.balance ?? 0,
  };
}

/**
 * Fast 1-tap number replacement for Hero-SMS:
 * 1. Checks if OTP already arrived (so user never loses an arrived code).
 * 2. Cancels the old reservation on Hero-SMS (`setStatus(oldId, 8)`).
 * 3. Immediately books a fresh number for the same app & country (`getNumberDetailed`).
 * 4. Updates the same order with the new number at $0 extra charge — OR refunds full balance if no new numbers are available.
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
  const isLive = smsClient.isConfigured() && !oldActivationId.startsWith('SIM');

  if (isLive) {
    // 1. Ensure code hasn't just arrived
    const check = await smsClient.getStatusAndCode(oldActivationId);
    if (check.status === 'ok' && check.code) {
      await smsClient.setStatus(oldActivationId, 6);
      const completed = db.completeSmsOrder(order.id, check.code) ?? order;
      return { status: 'code_already_arrived', code: check.code, order: completed };
    }

    // 2. Cancel old reservation on Hero-SMS
    const cancelRes = await smsClient.setStatusDetailed(oldActivationId, 8);
    if (!cancelRes.ok) {
      return {
        status: 'cancel_failed',
        earlyCancel: cancelRes.earlyCancel,
        error: cancelRes.error || 'تعذر إلغاء الحجز القديم من موقع Hero-SMS حالياً.',
        order,
      };
    }

    // 3. Immediately reserve a brand new number on Hero-SMS
    const freshRes = await smsClient.getNumberDetailed(smsCode, countryId);
    if (!freshRes.ok || !freshRes.data) {
      const refunded = db.cancelAndRefundOrder(order.id);
      const user = db.getUser(order.user_id);
      return {
        status: 'cancelled_and_refunded',
        order: refunded ?? order,
        oldPhone,
        refundedAmount: refunded?.cost ?? order.cost,
        newBalance: user?.balance ?? 0,
        error:
          freshRes.error ||
          'تم إلغاء الرقم القديم، لكن لا تتوفر أرقام بديلة لهذه الدولة حالياً في Hero-SMS. تم استرداد كامل المبلغ لرصيدك.',
      };
    }

    const updated = db.replaceSmsOrderNumber(order.id, freshRes.data.id, freshRes.data.phone);
    return {
      status: 'replaced',
      order: updated ?? order,
      oldPhone,
      newPhone: `+${freshRes.data.phone}`,
      newActivationId: freshRes.data.id,
    };
  }

  // Simulated fallback when Hero-SMS API key is not configured
  const newSimId = `SIM${Math.floor(100000 + Math.random() * 900000)}`;
  const dialPrefix = countryId === '187' ? '1' : countryId === '16' ? '44' : '7';
  const newSimPhone = `${dialPrefix}${Math.floor(2000000000 + Math.random() * 7000000000)}`;
  const updated = db.replaceSmsOrderNumber(order.id, newSimId, newSimPhone);
  return {
    status: 'replaced',
    order: updated ?? order,
    oldPhone,
    newPhone: `+${newSimPhone}`,
    newActivationId: newSimId,
  };
}
