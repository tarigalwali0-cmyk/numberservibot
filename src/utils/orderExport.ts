import { formatUsdPrice, roundUsdPrecision } from '../../shared/currencies';
import type { OrderRecord, ServiceApiType } from '../types';

export type OrderProviderFilter = 'all' | ServiceApiType;
export type OrderDatePreset = 'all' | 'today' | '7d' | '30d' | 'custom';

export interface OrderFilterCriteria {
  search: string;
  status: 'all' | OrderRecord['status'];
  provider: OrderProviderFilter;
  datePreset: OrderDatePreset;
  dateFrom: string;
  dateTo: string;
}

export const DEFAULT_ORDER_FILTERS: OrderFilterCriteria = {
  search: '',
  status: 'all',
  provider: 'all',
  datePreset: 'all',
  dateFrom: '',
  dateTo: '',
};

export interface FilteredOrderSummary {
  count: number;
  totalRevenue: number;
  completedCount: number;
  activeCount: number;
  cancelledCount: number;
}

export const ORDER_STATUS_LABELS: Record<OrderRecord['status'], string> = {
  pending: 'قيد الانتظار',
  processing: 'قيد التنفيذ',
  completed: 'مكتمل',
  cancelled: 'ملغي ومسترد',
};

export const ORDER_PROVIDER_LABELS: Record<ServiceApiType, string> = {
  sms: 'Hero-SMS (أرقام)',
  smm: 'JustAnotherPanel (SMM)',
  manual: 'تنفيذ مباشر',
};

function startOfDayMs(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).getTime();
}

function parseDateInputStart(ymd: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

function parseDateInputEnd(ymd: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

export function resolveOrderProvider(order: OrderRecord): ServiceApiType {
  return order.api_type ?? 'manual';
}

export function countActiveOrderFilters(criteria: OrderFilterCriteria): number {
  let active = 0;
  if (criteria.search.trim()) active += 1;
  if (criteria.status !== 'all') active += 1;
  if (criteria.provider !== 'all') active += 1;
  if (criteria.datePreset !== 'all') {
    if (criteria.datePreset !== 'custom' || criteria.dateFrom || criteria.dateTo) {
      active += 1;
    }
  }
  return active;
}

export function filterAdminOrders(
  orders: OrderRecord[],
  criteria: OrderFilterCriteria,
  now = new Date()
): OrderRecord[] {
  const q = criteria.search.trim().toLowerCase();

  let minTime: number | null = null;
  let maxTime: number | null = null;

  if (criteria.datePreset === 'today') {
    minTime = startOfDayMs(now);
  } else if (criteria.datePreset === '7d') {
    const d = new Date(now);
    d.setDate(d.getDate() - 6);
    minTime = startOfDayMs(d);
  } else if (criteria.datePreset === '30d') {
    const d = new Date(now);
    d.setDate(d.getDate() - 29);
    minTime = startOfDayMs(d);
  } else if (criteria.datePreset === 'custom') {
    minTime = parseDateInputStart(criteria.dateFrom);
    maxTime = parseDateInputEnd(criteria.dateTo);
  }

  return orders.filter((order) => {
    if (criteria.status !== 'all' && order.status !== criteria.status) {
      return false;
    }

    if (criteria.provider !== 'all' && resolveOrderProvider(order) !== criteria.provider) {
      return false;
    }

    if (minTime !== null || maxTime !== null) {
      const orderTs = Date.parse(order.created_at);
      if (Number.isNaN(orderTs)) return false;
      if (minTime !== null && orderTs < minTime) return false;
      if (maxTime !== null && orderTs > maxTime) return false;
    }

    if (!q) return true;

    return (
      String(order.id).includes(q) ||
      (order.user_name ?? '').toLowerCase().includes(q) ||
      String(order.user_account_id ?? order.user_id).includes(q) ||
      String(order.user_id).includes(q) ||
      (order.service_name ?? '').toLowerCase().includes(q) ||
      (order.provider_name ?? '').toLowerCase().includes(q) ||
      (order.phone_number ?? '').toLowerCase().includes(q) ||
      (order.target_link ?? '').toLowerCase().includes(q) ||
      (order.activation_id ?? '').toLowerCase().includes(q) ||
      (order.external_order_id ?? '').toLowerCase().includes(q)
    );
  });
}

export function summarizeFilteredOrders(orders: OrderRecord[]): FilteredOrderSummary {
  let totalRevenue = 0;
  let completedCount = 0;
  let activeCount = 0;
  let cancelledCount = 0;

  for (const order of orders) {
    if (order.status === 'cancelled') {
      cancelledCount += 1;
    } else {
      totalRevenue += order.cost;
      if (order.status === 'completed') {
        completedCount += 1;
      } else {
        activeCount += 1;
      }
    }
  }

  return {
    count: orders.length,
    totalRevenue: roundUsdPrecision(totalRevenue),
    completedCount,
    activeCount,
    cancelledCount,
  };
}

export function formatOrderDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || '—';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

/**
 * Escapes a single CSV cell per RFC 4180 while neutralizing spreadsheet formula injection.
 * Preserves legitimate international phone numbers (+1202...) and numeric values.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe =
    /^[=@\t\r]/.test(raw) || (/^[+-]/.test(raw) && !/^[+-]\d+(\.\d+)?$/.test(raw))
      ? `'${raw}`
      : raw;

  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildOrdersCsv(orders: OrderRecord[]): string {
  const headers = [
    'رقم الطلب',
    'التاريخ والوقت',
    'اسم المستخدم',
    'معرّف الحساب',
    'الخدمة',
    'المزود',
    'الهدف / الرقم',
    'الكمية',
    'التكلفة (USD)',
    'الحالة',
    'كود التفعيل (OTP)',
    'المرجع الخارجي',
    'إشعار القناة العامة',
  ];

  const rows = orders.map((order) => {
    const provider = order.provider_name?.trim() || ORDER_PROVIDER_LABELS[resolveOrderProvider(order)];
    const statusLabel = ORDER_STATUS_LABELS[order.status] ?? order.status;
    const externalRef = order.external_order_id || order.activation_id || '';
    const target = order.phone_number || order.target_link || '';

    return [
      order.id,
      formatOrderDateTime(order.created_at),
      order.user_name || `مستخدم #${order.user_id}`,
      order.user_account_id ?? order.user_id,
      order.service_name || `#${order.service_id}`,
      provider,
      target,
      order.quantity,
      formatUsdPrice(order.cost),
      statusLabel,
      order.sms_code || '',
      externalRef,
      order.channel_notified ? 'تم التحويل' : 'مسجّل',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  // Prepend UTF-8 BOM so Microsoft Excel renders Arabic columns cleanly
  return `\uFEFF${[headers.map(escapeCsvCell).join(','), ...rows].join('\r\n')}`;
}

export function getOrdersCsvFilename(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `numberservibot-orders-${y}-${m}-${d}.csv`;
}
