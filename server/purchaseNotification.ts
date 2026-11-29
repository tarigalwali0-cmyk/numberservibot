import type { OrderRecord, ServiceApiType } from './db.ts';

export function getOrderStatusLabel(status: OrderRecord['status']): string {
  switch (status) {
    case 'pending':
      return '⏳ قيد الانتظار';
    case 'processing':
      return '⚙️ قيد التنفيذ';
    case 'completed':
      return '✅ مكتمل';
    case 'cancelled':
      return '❌ ملغي ومسترد';
    default:
      return status;
  }
}

export function getServiceTypeLabel(apiType?: ServiceApiType): string {
  switch (apiType) {
    case 'sms':
      return 'أرقام افتراضية (SMS)';
    case 'smm':
      return 'خدمات سوشيال ميديا (SMM)';
    case 'manual':
    default:
      return 'تنفيذ مباشر';
  }
}

export interface PurchaseChannelPayload {
  orderId: number;
  serviceName: string;
  apiType?: ServiceApiType;
  cost: number;
  quantity: number;
  status: OrderRecord['status'];
}

export function formatPublicChannelPurchaseMessage(payload: PurchaseChannelPayload): string {
  const typeLabel = getServiceTypeLabel(payload.apiType);
  const statusLabel = getOrderStatusLabel(payload.status);

  return [
    '🛒 عملية شراء جديدة في البوت!',
    '━━━━━━━━━━━━━━━━━━',
    `🔢 رقم الطلب: #${payload.orderId}`,
    `🏷️ نوع الخدمة: ${payload.serviceName} (${typeLabel})`,
    `💰 السعر: $${payload.cost.toFixed(2)}`,
    `📊 الكمية: ${payload.quantity}`,
    `📌 الحالة: ${statusLabel}`,
    '━━━━━━━━━━━━━━━━━━',
    '⚡ تم التنفيذ عبر Number Servi Bot',
  ].join('\n');
}
