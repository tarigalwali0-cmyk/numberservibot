import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Download,
  Eye,
  Filter,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import { computeSmmTrackingSummary } from '../../shared/smmTracking';
import type { OrderRecord, ServiceApiType } from '../types';
import type { NotifyFn } from '../utils/toastQueue';
import {
  buildOrdersCsv,
  countActiveOrderFilters,
  DEFAULT_ORDER_FILTERS,
  filterAdminOrders,
  formatOrderDateTime,
  getOrdersCsvFilename,
  ORDER_PROVIDER_LABELS,
  ORDER_STATUS_LABELS,
  resolveOrderProvider,
  summarizeFilteredOrders,
  type OrderDatePreset,
  type OrderFilterCriteria,
  type OrderProviderFilter,
} from '../utils/orderExport';

interface Props {
  orders: OrderRecord[];
  publicChannelId: string;
  onRefresh: () => Promise<void>;
  onSavePublicChannelId: (channelId: string) => Promise<void>;
  onOpenChannelTemplate?: () => void;
  onCheckSmmOrder?: (orderId: number) => Promise<void>;
  onCheckActiveSmmOrders?: () => Promise<void>;
  onNotify?: NotifyFn;
}

const STATUS_STYLE: Record<OrderRecord['status'], string> = {
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  processing: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  completed: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  cancelled: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
};

const PROVIDER_STYLE: Record<ServiceApiType, string> = {
  sms: 'text-emerald-300',
  smm: 'text-sky-300',
  manual: 'text-amber-300',
};

export default function TransactionHistoryTable({
  orders,
  publicChannelId,
  onRefresh,
  onSavePublicChannelId,
  onOpenChannelTemplate,
  onCheckSmmOrder,
  onCheckActiveSmmOrders,
  onNotify,
}: Props) {
  const [filters, setFilters] = useState<OrderFilterCriteria>(DEFAULT_ORDER_FILTERS);
  const [channelInput, setChannelInput] = useState(publicChannelId);
  const [savingChannel, setSavingChannel] = useState(false);
  const [previewOrder, setPreviewOrder] = useState<OrderRecord | null>(null);
  const [checkingOrderId, setCheckingOrderId] = useState<number | null>(null);
  const [checkingAllSmm, setCheckingAllSmm] = useState(false);

  useEffect(() => {
    setChannelInput(publicChannelId);
  }, [publicChannelId]);

  const filteredOrders = useMemo(() => filterAdminOrders(orders, filters), [orders, filters]);
  const summary = useMemo(() => summarizeFilteredOrders(filteredOrders), [filteredOrders]);
  const activeFilterCount = useMemo(() => countActiveOrderFilters(filters), [filters]);
  const activeSmmCount = useMemo(
    () =>
      orders.filter(
        (order) =>
          (order.api_type === 'smm' || Boolean(order.external_order_id)) &&
          (order.status === 'pending' || order.status === 'processing')
      ).length,
    [orders]
  );

  const handleCheckSmmRow = async (orderId: number) => {
    if (!onCheckSmmOrder) return;
    setCheckingOrderId(orderId);
    try {
      await onCheckSmmOrder(orderId);
    } finally {
      setCheckingOrderId(null);
    }
  };

  const handleCheckAllActiveSmm = async () => {
    if (!onCheckActiveSmmOrders) return;
    setCheckingAllSmm(true);
    try {
      await onCheckActiveSmmOrders();
    } finally {
      setCheckingAllSmm(false);
    }
  };

  const updateFilter = <K extends keyof OrderFilterCriteria>(
    key: K,
    value: OrderFilterCriteria[K]
  ) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const resetFilters = () => {
    setFilters(DEFAULT_ORDER_FILTERS);
    onNotify?.('تمت إعادة ضبط جميع فلاتر سجل الطلبات.', 'info', {
      title: 'إعادة ضبط الفلاتر',
      duration: 2500,
    });
  };

  const handleExportCsv = () => {
    if (filteredOrders.length === 0) {
      onNotify?.('لا توجد طلبات مطابقة للتصدير حالياً.', 'warning', {
        title: 'تعذر التصدير',
      });
      return;
    }

    const csvContent = buildOrdersCsv(filteredOrders);
    const filename = getOrdersCsvFilename();
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    onNotify?.(`تم تصدير ${filteredOrders.length} طلب بنجاح إلى ملف ${filename}.`, 'success', {
      title: 'تم تصدير ملف CSV',
    });
  };

  const handleSaveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!channelInput.trim()) return;
    setSavingChannel(true);
    try {
      await onSavePublicChannelId(channelInput.trim());
    } finally {
      setSavingChannel(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Public Channel Forwarding Configuration Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <form
          onSubmit={handleSaveChannel}
          className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <Radio className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <div>
              <div className="text-sm font-bold text-white">
                تحويل إشعارات الشراء التلقائي إلى القناة العامة للبوت
              </div>
              <p className="text-xs text-slate-400">
                عند تنفيذ أي عملية شراء يتم إرسال رسالة تلقائياً للقناة تتضمن: نوع الخدمة، السعر، الكمية، والحالة.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="public-channel-id" className="sr-only">
              معرّف القناة العامة
            </label>
            <input
              id="public-channel-id"
              type="text"
              dir="ltr"
              value={channelInput}
              onChange={(e) => setChannelInput(e.target.value)}
              placeholder="-1006030566028 أو @channel"
              className="w-52 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingChannel}
              className="whitespace-nowrap shrink-0 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              {savingChannel ? 'جاري الحفظ...' : 'حفظ القناة'}
            </button>
            {onOpenChannelTemplate && (
              <button
                type="button"
                onClick={onOpenChannelTemplate}
                className="whitespace-nowrap shrink-0 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/20"
              >
                تخصيص قالب الرسالة والأزرار
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Transaction History Table Card */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        {/* Header Row + Primary CSV Export & Refresh Actions */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <h3 className="text-lg font-bold text-white">سجل الطلبات والعمليات</h3>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>
                عرض <strong className="font-mono tabular-nums text-slate-200">{summary.count}</strong> من أصل{' '}
                <strong className="font-mono tabular-nums text-slate-200">{orders.length}</strong> طلب
              </span>
              <span aria-hidden="true">·</span>
              <span>
                صافي القيمة:{' '}
                <strong className="font-mono tabular-nums text-emerald-400">
                  ${formatUsdPrice(summary.totalRevenue)}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                مكتمل: <strong className="font-mono tabular-nums text-slate-200">{summary.completedCount}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                نشط: <strong className="font-mono tabular-nums text-sky-300">{summary.activeCount}</strong>
              </span>
              {summary.cancelledCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    ملغي: <strong className="font-mono tabular-nums text-rose-300">{summary.cancelledCount}</strong>
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:bg-slate-800 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>إعادة ضبط ({activeFilterCount})</span>
              </button>
            )}

            {onCheckActiveSmmOrders && activeSmmCount > 0 && (
              <button
                type="button"
                disabled={checkingAllSmm}
                onClick={() => void handleCheckAllActiveSmm()}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checkingAllSmm ? 'animate-spin' : ''}`} />
                <span>
                  {checkingAllSmm
                    ? 'جاري فحص طلبات SMM...'
                    : `فحص طلبات SMM النشطة (${activeSmmCount})`}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredOrders.length === 0}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5" />
              <span>تصدير CSV ({filteredOrders.length})</span>
            </button>

            <button
              type="button"
              onClick={() => void onRefresh()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>تحديث</span>
            </button>
          </div>
        </div>

        {/* Advanced Filter Bar */}
        <div className="space-y-3 border-y border-slate-800/80 py-3.5">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {/* Search Input */}
            <div className="relative">
              <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                aria-label="بحث في سجل الطلبات"
                placeholder="بحث برقم الطلب، المستخدم، الخدمة، أو الرقم..."
                value={filters.search}
                onChange={(e) => updateFilter('search', e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>

            {/* Status Filter */}
            <div className="relative">
              <Filter className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <select
                aria-label="تصفية حسب الحالة"
                value={filters.status}
                onChange={(e) => updateFilter('status', e.target.value as OrderFilterCriteria['status'])}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                <option value="all">الحالة: جميع الحالات</option>
                <option value="processing">قيد التنفيذ</option>
                <option value="completed">مكتمل</option>
                <option value="pending">قيد الانتظار</option>
                <option value="cancelled">ملغي ومسترد</option>
              </select>
            </div>

            {/* Provider Filter */}
            <select
              aria-label="تصفية حسب نوع المزود"
              value={filters.provider}
              onChange={(e) => updateFilter('provider', e.target.value as OrderProviderFilter)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
            >
              <option value="all">المزود: جميع المزودين</option>
              <option value="sms">Hero-SMS (أرقام افتراضية)</option>
              <option value="smm">JustAnotherPanel (سوشيال ميديا)</option>
              <option value="manual">تنفيذ مباشر (يدوي)</option>
            </select>

            {/* Date Range Preset Filter */}
            <div className="relative">
              <Calendar className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <select
                aria-label="تصفية حسب التاريخ"
                value={filters.datePreset}
                onChange={(e) => {
                  const preset = e.target.value as OrderDatePreset;
                  setFilters((prev) => ({
                    ...prev,
                    datePreset: preset,
                    ...(preset !== 'custom' ? { dateFrom: '', dateTo: '' } : {}),
                  }));
                }}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                <option value="all">التاريخ: كل الأوقات</option>
                <option value="today">اليوم فقط</option>
                <option value="7d">آخر 7 أيام</option>
                <option value="30d">آخر 30 يوماً</option>
                <option value="custom">نطاق تاريخ مخصص...</option>
              </select>
            </div>
          </div>

          {/* Custom Date Range Pickers */}
          {filters.datePreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <span className="whitespace-nowrap text-slate-400">من تاريخ:</span>
                <input
                  type="date"
                  aria-label="من تاريخ"
                  dir="ltr"
                  value={filters.dateFrom}
                  onChange={(e) => updateFilter('dateFrom', e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white [color-scheme:dark] focus:border-sky-500 focus:outline-none"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <span className="whitespace-nowrap text-slate-400">إلى تاريخ:</span>
                <input
                  type="date"
                  aria-label="إلى تاريخ"
                  dir="ltr"
                  value={filters.dateTo}
                  onChange={(e) => updateFilter('dateTo', e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white [color-scheme:dark] focus:border-sky-500 focus:outline-none"
                />
              </label>
            </div>
          )}
        </div>

        {/* Orders Table / Empty State */}
        {filteredOrders.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center space-y-3">
            <p className="text-sm text-slate-400">
              لا توجد طلبات مطابقة للفلاتر أو معايير البحث المحددة حالياً.
            </p>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400"
              >
                <RotateCcw className="h-3.5 w-3.5" /> إعادة ضبط جميع الفلاتر
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full min-w-[1020px] text-right text-sm">
              <thead className="border-b border-slate-800 bg-slate-950/90 text-xs font-bold text-slate-300">
                <tr>
                  <th className="px-4 py-3">#</th>
                  <th className="px-4 py-3">التاريخ</th>
                  <th className="px-4 py-3">المستخدم</th>
                  <th className="px-4 py-3">الخدمة والمزود</th>
                  <th className="px-4 py-3">الكمية</th>
                  <th className="px-4 py-3">تتبع الوصول / المتبقي</th>
                  <th className="px-4 py-3">التكلفة</th>
                  <th className="px-4 py-3">الحالة</th>
                  <th className="px-4 py-3">إشعار القناة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 bg-slate-900/40">
                {filteredOrders.map((order) => {
                  const providerKey = resolveOrderProvider(order);
                  const statusLabel = ORDER_STATUS_LABELS[order.status] ?? order.status;
                  const statusStyle = STATUS_STYLE[order.status] ?? STATUS_STYLE.processing;
                  const isSmmOrder = providerKey === 'smm' || Boolean(order.external_order_id);
                  const hasSmmTelemetry =
                    isSmmOrder &&
                    Boolean(
                      order.smm_last_checked_at ||
                        (order.smm_remains !== undefined && order.smm_remains !== null) ||
                        (order.smm_delivered !== undefined && order.smm_delivered !== null) ||
                        order.smm_provider_status ||
                        order.status === 'completed'
                    );
                  const smmSummary = isSmmOrder
                    ? computeSmmTrackingSummary({
                        quantity: order.quantity,
                        startCount: order.smm_start_count,
                        remains: order.smm_remains,
                        providerStatus: order.smm_provider_status,
                        fallbackOrderStatus: order.status,
                      })
                    : null;

                  return (
                    <tr key={order.id} className="transition hover:bg-slate-800/35">
                      <td className="px-4 py-3 font-mono tabular-nums text-xs text-slate-400">
                        #{order.id}
                      </td>
                      <td
                        className="px-4 py-3 font-mono tabular-nums text-xs text-slate-400 whitespace-nowrap"
                        dir="ltr"
                      >
                        {formatOrderDateTime(order.created_at)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">
                          {order.user_name || `مستخدم #${order.user_id}`}
                        </div>
                        <div className="font-mono tabular-nums text-[11px] text-slate-400">
                          ID #{order.user_account_id ?? order.user_id}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-100">{order.service_name}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          <span className={`font-semibold ${PROVIDER_STYLE[providerKey]}`}>
                            {ORDER_PROVIDER_LABELS[providerKey]}
                          </span>
                          {(order.phone_number || order.external_order_id) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums text-slate-400" dir="ltr">
                                {order.phone_number || `#${order.external_order_id}`}
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-xs text-slate-200">
                        {order.quantity}
                      </td>
                      <td className="px-4 py-3 min-w-[205px]">
                        {smmSummary ? (
                          <div className="space-y-1.5">
                            {hasSmmTelemetry ? (
                              <>
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="text-emerald-300 font-semibold">
                                    الوصول:{' '}
                                    <span className="font-mono tabular-nums">
                                      {smmSummary.deliveredCount !== null
                                        ? smmSummary.deliveredCount.toLocaleString('en-US')
                                        : '-'}
                                    </span>
                                  </span>
                                  <span className="text-amber-300 font-semibold">
                                    المتبقي:{' '}
                                    <span className="font-mono tabular-nums">{smmSummary.remainsText}</span>
                                  </span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <svg
                                    viewBox="0 0 100 6"
                                    preserveAspectRatio="none"
                                    className="h-1.5 flex-1 overflow-hidden rounded-full"
                                    aria-hidden="true"
                                  >
                                    <rect width="100" height="6" rx="3" className="fill-slate-800" />
                                    <rect
                                      width={smmSummary.progressPct}
                                      height="6"
                                      rx="3"
                                      className={
                                        smmSummary.progressPct >= 100 ? 'fill-emerald-400' : 'fill-sky-400'
                                      }
                                    />
                                  </svg>
                                  <span className="font-mono text-[10px] font-bold tabular-nums text-slate-300">
                                    {smmSummary.progressPct}%
                                  </span>
                                </div>
                              </>
                            ) : (
                              <span className="block text-[11px] text-slate-400">بانتظار الفحص</span>
                            )}
                            {onCheckSmmOrder && order.external_order_id && (
                              <button
                                type="button"
                                disabled={checkingOrderId === order.id}
                                onClick={() => void handleCheckSmmRow(order.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                              >
                                <RefreshCw
                                  className={`h-3 w-3 ${checkingOrderId === order.id ? 'animate-spin' : ''}`}
                                />
                                {checkingOrderId === order.id ? 'جاري الفحص...' : 'فحص الحالة'}
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums font-bold text-emerald-400">
                        ${formatUsdPrice(order.cost)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold ${statusStyle}`}
                        >
                          {statusLabel}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold ${
                              order.channel_notified ? 'text-emerald-400' : 'text-amber-300'
                            }`}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {order.channel_notified ? 'تم التحويل' : 'مسجّل'}
                          </span>
                          {order.channel_message && (
                            <button
                              type="button"
                              onClick={() => setPreviewOrder(order)}
                              aria-label={`معاينة رسالة القناة للطلب ${order.id}`}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                            >
                              <Eye className="h-3 w-3" /> الرسالة
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Public Channel Message Preview Modal */}
      {previewOrder && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="معاينة رسالة القناة العامة"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-white">
                رسالة القناة العامة — طلب #{previewOrder.id}
              </h4>
              <button
                type="button"
                aria-label="إغلاق المعاينة"
                onClick={() => setPreviewOrder(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <pre className="whitespace-pre-wrap rounded-xl border border-slate-800 bg-slate-950 p-4 font-sans text-sm leading-relaxed text-slate-100">
              {previewOrder.channel_message}
            </pre>
            {previewOrder.channel_notification_error && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                ملاحظة الإرسال: {previewOrder.channel_notification_error}
              </div>
            )}
            <button
              type="button"
              onClick={() => setPreviewOrder(null)}
              className="w-full rounded-xl bg-sky-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-sky-400"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
