import { useMemo, useState } from 'react';
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, TrendingDown, TrendingUp } from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import type { DailyPerformancePoint } from '../types';
import { summarizeDailyMetrics } from '../utils/dailyMetrics';

type RangeWindow = 7 | 14 | 30;
type MetricMode = 'both' | 'revenue' | 'orders';

interface Props {
  dailyMetrics: DailyPerformancePoint[];
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{
    dataKey?: string;
    value?: number;
    payload?: DailyPerformancePoint;
  }>;
}

function PerformanceTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  return (
    <div
      dir="rtl"
      className="min-w-[180px] rounded-xl border border-slate-700 bg-slate-950/95 p-3 text-xs shadow-xl"
    >
      <div className="mb-2 border-b border-slate-800 pb-1.5 font-bold text-slate-100">
        {point.fullDate}
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">الأرباح اليومية</span>
          <span className="font-mono font-bold tabular-nums text-emerald-400">
            ${formatUsdPrice(point.revenue)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-400">حجم الطلبات</span>
          <span className="font-mono font-bold tabular-nums text-sky-400">
            {point.orders} طلب
          </span>
        </div>
        {point.cancelledOrders > 0 && (
          <div className="flex items-center justify-between gap-4 border-t border-slate-800/80 pt-1">
            <span className="text-slate-500">طلبات ملغاة</span>
            <span className="font-mono tabular-nums text-rose-400">{point.cancelledOrders}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export default function AdminAnalyticsChart({ dailyMetrics }: Props) {
  const [range, setRange] = useState<RangeWindow>(30);
  const [metricMode, setMetricMode] = useState<MetricMode>('both');

  const visibleSeries = useMemo(() => {
    if (dailyMetrics.length <= range) return dailyMetrics;
    return dailyMetrics.slice(dailyMetrics.length - range);
  }, [dailyMetrics, range]);

  const summary = useMemo(() => summarizeDailyMetrics(visibleSeries), [visibleSeries]);
  const hasAnyData = summary.totalOrders > 0 || summary.totalRevenue > 0;

  const showRevenue = metricMode === 'both' || metricMode === 'revenue';
  const showOrders = metricMode === 'both' || metricMode === 'orders';

  return (
    <section
      aria-label="تحليل الأداء اليومي للطلبات والأرباح"
      className="rounded-2xl border border-slate-800 bg-slate-900 p-5"
    >
      {/* Header Row: Title + Segmented Controls */}
      <div className="flex flex-col gap-3 border-b border-slate-800/80 pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-sky-400 shrink-0" aria-hidden="true" />
            <h2 className="text-base font-bold text-white">
              حجم الطلبات والأرباح اليومية — آخر {range} {range === 7 ? 'أيام' : 'يوماً'}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400">
            <span>
              إجمالي الأرباح:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-emerald-400">
                ${formatUsdPrice(summary.totalRevenue)}
              </strong>
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span>
              إجمالي الطلبات:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-sky-400">
                {summary.totalOrders}
              </strong>
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span>
              المتوسط اليومي:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-slate-200">
                ${formatUsdPrice(summary.avgDailyRevenue)}
              </strong>
            </span>
            {summary.peakDay && (
              <>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span>
                  أعلى يوم: <strong className="text-amber-300">{summary.peakDay.fullDate}</strong>{' '}
                  <strong dir="ltr" className="inline-block font-mono tabular-nums text-amber-300">
                    (${formatUsdPrice(summary.peakDay.revenue)})
                  </strong>
                </span>
              </>
            )}
            {summary.trendPct !== null && hasAnyData && (
              <>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span
                  className={`inline-flex items-center gap-1 font-semibold ${
                    summary.trendPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {summary.trendPct >= 0 ? (
                    <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <TrendingDown className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span dir="ltr" className="font-mono tabular-nums">
                    {summary.trendPct >= 0 ? `+${summary.trendPct}%` : `${summary.trendPct}%`}
                  </span>
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Metric series toggle */}
          <div
            role="group"
            aria-label="تصفية المؤشرات المعروضة"
            className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1 shrink-0"
          >
            {(
              [
                { id: 'both', label: 'الكل' },
                { id: 'revenue', label: 'الأرباح ($)' },
                { id: 'orders', label: 'الطلبات' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={metricMode === opt.id}
                onClick={() => setMetricMode(opt.id)}
                className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  metricMode === opt.id
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Date range selector */}
          <div
            role="group"
            aria-label="تحديد النطاق الزمني"
            className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1 shrink-0"
          >
            {([7, 14, 30] as const).map((daysOption) => (
              <button
                key={daysOption}
                type="button"
                aria-pressed={range === daysOption}
                onClick={() => setRange(daysOption)}
                className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                  range === daysOption
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {daysOption === 7 ? '7 أيام' : `${daysOption} يوماً`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Inline Legend */}
      <div className="mt-3 mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex items-center gap-4">
          {showRevenue && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" aria-hidden="true" />
              <span>الأرباح اليومية ($)</span>
            </span>
          )}
          {showOrders && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-sky-400" aria-hidden="true" />
              <span>عدد الطلبات</span>
            </span>
          )}
        </div>
        <span className="text-[11px] text-slate-500">باستثناء الطلبات الملغاة والمستردة</span>
      </div>

      {/* Chart Canvas */}
      {!hasAnyData ? (
        <div className="flex h-[280px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 text-center">
          <p className="text-sm font-semibold text-slate-300">لا توجد بيانات مبيعات خلال هذه الفترة بعد</p>
          <p className="mt-1 text-xs text-slate-500">
            ستظهر حركة الطلبات والأرباح اليومية تلقائياً فور تنفيذ أول عملية شراء.
          </p>
        </div>
      ) : (
        <div dir="ltr" className="h-[300px] w-full pt-2" data-testid="admin-performance-chart">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={visibleSeries} margin={{ top: 10, right: 12, left: 4, bottom: 4 }}>
              <defs>
                <linearGradient id="dailyRevenueGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.32} />
                  <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#64748b"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                tickLine={false}
                axisLine={{ stroke: '#1e293b' }}
                minTickGap={range === 30 ? 18 : 8}
              />
              {showRevenue && (
                <YAxis
                  yAxisId="revenue"
                  orientation="left"
                  stroke="#10b981"
                  tick={{ fill: '#34d399', fontSize: 11 }}
                  tickLine={false}
                  axisLine={false}
                  width={48}
                  tickFormatter={(val: number) => `$${val}`}
                />
              )}
              {showOrders && (
                <YAxis
                  yAxisId="orders"
                  orientation={showRevenue ? 'right' : 'left'}
                  allowDecimals={false}
                  stroke="#38bdf8"
                  tick={{ fill: '#38bdf8', fontSize: 11 }}
                  tickLine={false}
                  axisLine={false}
                  width={36}
                />
              )}
              <Tooltip
                content={<PerformanceTooltip />}
                cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
              />
              {showOrders && (
                <Bar
                  yAxisId="orders"
                  dataKey="orders"
                  name="عدد الطلبات"
                  fill="#38bdf8"
                  fillOpacity={0.78}
                  radius={[4, 4, 0, 0]}
                  maxBarSize={range === 7 ? 36 : range === 14 ? 22 : 14}
                  isAnimationActive={false}
                />
              )}
              {showRevenue && (
                <Area
                  yAxisId="revenue"
                  type="monotone"
                  dataKey="revenue"
                  name="الأرباح اليومية"
                  stroke="#10b981"
                  strokeWidth={2.25}
                  fill="url(#dailyRevenueGradient)"
                  activeDot={{ r: 5, fill: '#10b981', stroke: '#020617', strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
