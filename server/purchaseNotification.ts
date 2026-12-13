import type { OrderRecord, ServiceApiType } from './db.ts';
import {
  DEFAULT_CHANNEL_BROADCAST_TEMPLATE,
  getOrderStatusLabel,
  getServiceTypeLabel,
  renderChannelBroadcastMessage,
} from '../shared/channelBroadcastTemplate.ts';

export { getOrderStatusLabel, getServiceTypeLabel };

export interface PurchaseChannelPayload {
  orderId: number;
  serviceId?: number;
  serviceName: string;
  apiType?: ServiceApiType;
  providerName?: string | null;
  cost: number;
  quantity: number;
  status: OrderRecord['status'];
  customerName?: string | null;
  botUsername?: string | null;
  createdAt?: string;
}

export function formatPublicChannelPurchaseMessage(
  payload: PurchaseChannelPayload,
  customTemplate?: string | null
): string {
  return renderChannelBroadcastMessage(
    customTemplate ?? DEFAULT_CHANNEL_BROADCAST_TEMPLATE,
    payload
  );
}

