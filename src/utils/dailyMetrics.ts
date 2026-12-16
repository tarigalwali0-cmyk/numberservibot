import { roundUsdPrecision } from '../../shared/currencies';

export interface DailyMetricOrderInput {
  cost: number;
  status: 'pending' | 'processing' | 'completed' | 'cancelled';
  created_at: string;
}

export interface DailyPerformancePoint {
  date: string; // YYYY-MM-DD (UTC)
  label: string; // Compact axis label e.g. "11/29"
  fullDate: string; // Readable Arabic date e.g. "29 نوفمبر 2026"
  orders: number;
  revenue: number;
  cancelledOrders: number;
}

export interface DailyMetricsSummary {
  totalOrders: number;
  totalRevenue: number;
  avgDailyRevenue: number;
  avgDailyOrders: number;
  peakDay: DailyPerformancePoint | null;
  trendPct: number | null;
}

const ARABIC_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

function toUtcDateKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatAxisLabel(date: Date): string {
  const d = date.getUTCDate();
  const m = date.getUTCMonth() + 1;
  return `${d}/${m}`;
}

function formatArabicDate(date: Date): string {
  const d = date.getUTCDate();
  const m = ARABIC_MONTHS[date.getUTCMonth()] ?? '';
  const y = date.getUTCFullYear();
  return `${d} ${m} ${y}`;
}

/**
 * Aggregates orders into a continuous N-day daily time series (oldest -> newest)
 * ending on `referenceDate`. Cancelled/refunded orders are excluded from active
 * order volume and revenue, and tracked separately in `cancelledOrders`.
 */
export function buildDailyPerformanceSeries(
  orders: ReadonlyArray<DailyMetricOrderInput>,
  days = 30,
  referenceDate: Date = new Date()
): DailyPerformancePoint[] {
  const safeDays = Math.max(1, Math.min(365, Math.floor(days)));
  const endUtc = new Date(
    Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), referenceDate.getUTCDate())
  );

  const buckets = new Map<string, DailyPerformancePoint>();
  const orderedKeys: string[] = [];

  for (let offset = safeDays - 1; offset >= 0; offset -= 1) {
    const dayDate = new Date(endUtc.getTime() - offset * 86_400_000);
    const key = toUtcDateKey(dayDate);
    orderedKeys.push(key);
    buckets.set(key, {
      date: key,
      label: formatAxisLabel(dayDate),
      fullDate: formatArabicDate(dayDate),
      orders: 0,
      revenue: 0,
      cancelledOrders: 0,
    });
  }

  for (const order of orders) {
    const parsed = new Date(order.created_at);
    if (Number.isNaN(parsed.getTime())) continue;
    const key = toUtcDateKey(parsed);
    const bucket = buckets.get(key);
    if (!bucket) continue;

    if (order.status === 'cancelled') {
      bucket.cancelledOrders += 1;
    } else {
      bucket.orders += 1;
      bucket.revenue = roundUsdPrecision(bucket.revenue + Math.max(0, Number(order.cost) || 0));
    }
  }

  return orderedKeys.map((k) => buckets.get(k)!);
}

/**
 * Computes period summary statistics from a daily performance series.
 */
export function summarizeDailyMetrics(
  series: ReadonlyArray<DailyPerformancePoint>
): DailyMetricsSummary {
  if (series.length === 0) {
    return {
      totalOrders: 0,
      totalRevenue: 0,
      avgDailyRevenue: 0,
      avgDailyOrders: 0,
      peakDay: null,
      trendPct: null,
    };
  }

  let totalOrders = 0;
  let totalRevenue = 0;
  let peakDay: DailyPerformancePoint | null = null;

  for (const point of series) {
    totalOrders += point.orders;
    totalRevenue += point.revenue;
    if (!peakDay || point.revenue > peakDay.revenue || (point.revenue === peakDay.revenue && point.orders > peakDay.orders)) {
      peakDay = point;
    }
  }

  if (peakDay && peakDay.orders === 0 && peakDay.revenue === 0) {
    peakDay = null;
  }

  const totalRevenueRounded = roundUsdPrecision(totalRevenue);
  const avgDailyRevenue = roundUsdPrecision(totalRevenue / series.length);
  const avgDailyOrders = Number((totalOrders / series.length).toFixed(1));

  let trendPct: number | null = null;
  if (series.length >= 2) {
    const mid = Math.floor(series.length / 2);
    const firstHalf = series.slice(0, mid).reduce((sum, p) => sum + p.revenue, 0);
    const secondHalf = series.slice(mid).reduce((sum, p) => sum + p.revenue, 0);
    if (firstHalf > 0) {
      trendPct = Number((((secondHalf - firstHalf) / firstHalf) * 100).toFixed(1));
    } else if (secondHalf > 0) {
      trendPct = 100;
    } else {
      trendPct = 0;
    }
  }

  return {
    totalOrders,
    totalRevenue: totalRevenueRounded,
    avgDailyRevenue,
    avgDailyOrders,
    peakDay,
    trendPct,
  };
}
