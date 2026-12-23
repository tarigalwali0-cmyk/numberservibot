import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Trash2,
  Wifi,
  XCircle,
} from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import { api } from '../api';
import type {
  AdminProviderLogsResponse,
  ProviderLogAction,
  ProviderOrderLogRecord,
} from '../types';
import type { NotifyFn } from '../utils/toastQueue';
import ConfirmModal from './ConfirmModal';

interface Props {
  initialProviderId?: string;
  onNotify: NotifyFn;
  onRefreshParent?: () => Promise<void>;
}

type LogsSubTab = 'logs' | 'orders' | 'deferred';

const ACTION_LABELS: Record<ProviderLogAction, string> = {
  sms_buy: 'شراء رقم SMS',
  sms_check: 'فحص كود التفعيل',
  sms_cancel: 'إلغاء رقم SMS',
  sms_replace: 'تغيير رقم SMS',
  smm_order: 'تنفيذ طلب SMM',
  smm_status: 'فحص حالة SMM',
  balance_check: 'فحص رصيد المزود',
  catalog_sync: 'مزامنة الكتالوج',
};

const ORDER_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  completed: { label: 'مكتمل', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  processing: { label: 'قيد التنفيذ', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  pending: { label: 'بانتظار المعالجة', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  cancelled: { label: 'ملغي / مرفوض', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
};

const DEFERRED_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'قيد الانتظار', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  cancelled: { label: 'تم الإلغاء', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  expired: { label: 'منتهي', cls: 'bg-slate-800 text-slate-300 border-slate-700' },
  failed: { label: 'فشل الإلغاء', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
};

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ar-SA', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function ProviderLogsSection({
  initialProviderId = 'all',
  onNotify,
  onRefreshParent,
}: Props) {
  const [selectedProvider, setSelectedProvider] = useState<string>(initialProviderId);
  const [statusFilter, setStatusFilter] = useState<'all' | 'error' | 'success'>('all');
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [subTab, setSubTab] = useState<LogsSubTab>('logs');

  const [data, setData] = useState<AdminProviderLogsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [checkingProvider, setCheckingProvider] = useState<boolean>(false);
  const [clearingLogs, setClearingLogs] = useState<boolean>(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState<boolean>(false);
  const [expandedLogIds, setExpandedLogIds] = useState<Record<number, boolean>>({});

  useEffect(() => {
    setSelectedProvider(initialProviderId);
  }, [initialProviderId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchText.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getProviderLogs({
        providerId: selectedProvider,
        status: statusFilter,
        action: actionFilter,
        search: debouncedSearch,
      });
      setData(res);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'تعذر تحميل سجلات وأخطاء المزودين.',
        'error'
      );
    } finally {
      setLoading(false);
    }
  }, [selectedProvider, statusFilter, actionFilter, debouncedSearch, onNotify]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  const summaries = useMemo(() => data?.providerSummaries ?? [], [data]);
  const logs = useMemo(() => data?.logs ?? [], [data]);
  const providerOrders = useMemo(() => data?.providerOrders ?? [], [data]);
  const deferredCancels = useMemo(() => data?.deferredCancels ?? [], [data]);

  const totals = useMemo(() => {
    return summaries.reduce(
      (acc, item) => ({
        logs: acc.logs + item.totalLogs,
        errors: acc.errors + item.errorLogs,
        orders: acc.orders + item.totalOrders,
        cancelled: acc.cancelled + item.cancelledOrders,
      }),
      { logs: 0, errors: 0, orders: 0, cancelled: 0 }
    );
  }, [summaries]);

  const smsReliabilityMetrics = useMemo(() => {
    const byProvider = new Map<
      string,
      { id: string; name: string; total: number; success: number; latencySum: number; latencyCount: number }
    >();
    for (const log of logs) {
      if (log.category !== 'sms') continue;
      const cur = byProvider.get(log.provider_id) ?? {
        id: log.provider_id,
        name: log.provider_name || log.provider_id,
        total: 0,
        success: 0,
        latencySum: 0,
        latencyCount: 0,
      };
      cur.total += 1;
      if (log.status === 'success') cur.success += 1;
      if (typeof log.latency_ms === 'number' && Number.isFinite(log.latency_ms) && log.latency_ms >= 0) {
        cur.latencySum += log.latency_ms;
        cur.latencyCount += 1;
      }
      byProvider.set(log.provider_id, cur);
    }
    return [...byProvider.values()]
      .map((item) => ({
        id: item.id,
        name: item.name,
        total: item.total,
        successRate: item.total > 0 ? Math.round((item.success / item.total) * 100) : 0,
        avgLatencyMs:
          item.latencyCount > 0 ? Math.round(item.latencySum / item.latencyCount) : null,
      }))
      .sort((a, b) => b.total - a.total);
  }, [logs]);

  const activeProviderSummary = useMemo(
    () => summaries.find((s) => s.id === selectedProvider) ?? null,
    [summaries, selectedProvider]
  );

  const testTargetProviderId = selectedProvider === 'all' ? 'fivesim' : selectedProvider;
  const testTargetProviderName =
    summaries.find((s) => s.id === testTargetProviderId)?.name ?? '5sim';

  const handleCheckConnection = async () => {
    setCheckingProvider(true);
    try {
      const res = await api.checkProviderBalance(testTargetProviderId);
      if (res.ok && res.balance !== undefined) {
        const suffix = res.currency === 'RUB' ? ' RUB' : ' USD';
        onNotify(
          `نجح فحص الاتصال بـ ${testTargetProviderName} — الرصيد: ${formatUsdPrice(res.balance)}${suffix}`,
          'success',
          { title: `اتصال ${testTargetProviderName} سليم` }
        );
      } else {
        onNotify(
          res.error || `تعذر الاتصال بـ ${testTargetProviderName} — تم تسجيل الخطأ في السجل.`,
          'error',
          { title: `تنبيه فحص ${testTargetProviderName}` }
        );
      }
      await fetchLogs();
      if (onRefreshParent) {
        await onRefreshParent();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'فشل اختبار اتصال المزود.', 'error');
    } finally {
      setCheckingProvider(false);
    }
  };

  const handleClearLogsConfirmed = async () => {
    setConfirmClearOpen(false);
    setClearingLogs(true);
    try {
      const res = await api.clearProviderLogs(selectedProvider);
      onNotify(
        selectedProvider === 'all'
          ? `تم مسح ${res.removed} سجل من جميع المزودين بنجاح.`
          : `تم مسح ${res.removed} سجل خاص بمزود ${activeProviderSummary?.name ?? selectedProvider}.`,
        'success'
      );
      await fetchLogs();
      if (onRefreshParent) {
        await onRefreshParent();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر مسح السجلات.', 'error');
    } finally {
      setClearingLogs(false);
    }
  };

  const toggleExpandLog = (id: number) => {
    setExpandedLogIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="space-y-5">
      {/* Top Maintenance Summary & Security Note */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-amber-400" />
              <h3 className="text-base font-extrabold text-white">
                مركز مراقبة وصيانة طلبات وأخطاء المزودين الـ 9
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-slate-400">
              متابعة فورية لاستدعاءات API، حالات الفشل، رموز أخطاء HTTP، طلبات العملاء، وطابور الإلغاء المؤجل لـ
              <span className="text-amber-300 font-semibold"> 5sim </span>
              وكافة المزودين (Hero-SMS، GrizzlySMS، SMSPool، Vak-SMS، Peakerr، SMMKings، BulkFollows، JustAnotherPanel) مع إخفاء تلقائي للمفاتيح السرية.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingProvider}
              onClick={() => void handleCheckConnection()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
            >
              <Wifi className={`h-3.5 w-3.5 ${checkingProvider ? 'animate-pulse' : ''}`} />
              <span>
                {checkingProvider
                  ? `جاري فحص ${testTargetProviderName}...`
                  : `فحص اتصال ${testTargetProviderName} الآن`}
              </span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchLogs()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>

            <button
              type="button"
              disabled={clearingLogs || totals.logs === 0}
              onClick={() => setConfirmClearOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs font-bold text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>
                {selectedProvider === 'all'
                  ? 'مسح جميع السجلات'
                  : `مسح سجلات ${activeProviderSummary?.name ?? selectedProvider}`}
              </span>
            </button>
          </div>
        </div>

        {/* Global KPI Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] text-slate-400">إجمالي استدعاءات API المسجلة</div>
            <div className="mt-1 font-mono text-lg font-extrabold text-white tabular-nums">
              {totals.logs}
            </div>
          </div>
          <div className="rounded-xl border border-rose-500/25 bg-rose-500/5 p-3">
            <div className="text-[11px] text-rose-300">إجمالي الأخطاء المسجلة</div>
            <div className="mt-1 font-mono text-lg font-extrabold text-rose-300 tabular-nums">
              {totals.errors}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] text-slate-400">إجمالي طلبات المزودين</div>
            <div className="mt-1 font-mono text-lg font-extrabold text-sky-300 tabular-nums">
              {totals.orders}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
            <div className="text-[11px] text-slate-400">طلبات الإلغاء المؤجل</div>
            <div className="mt-1 font-mono text-lg font-extrabold text-amber-300 tabular-nums">
              {deferredCancels.length}
            </div>
          </div>
        </div>

        {/* SMS Provider Reliability & Speed Summary Strip */}
        {smsReliabilityMetrics.length > 0 && (
          <div className="space-y-2 border-t border-slate-800 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-bold text-slate-300">
                ملخص موثوقية وسرعة مزودي أرقام SMS (حسب السجلات المعروضة)
              </span>
              <span className="text-slate-500">اضغط على أي مزود للتصفية السريعة</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {smsReliabilityMetrics.map((m) => {
                const isActive = selectedProvider === m.id;
                const rateCls =
                  m.successRate >= 90
                    ? 'text-emerald-400'
                    : m.successRate >= 70
                      ? 'text-amber-300'
                      : 'text-rose-400';
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedProvider((prev) => (prev === m.id ? 'all' : m.id))}
                    className={`text-right rounded-xl border px-3 py-2.5 transition ${
                      isActive
                        ? 'border-amber-400 bg-amber-400/10'
                        : 'border-slate-800 bg-slate-950/70 hover:border-slate-700'
                    }`}
                  >
                    <div className="truncate text-xs font-bold text-white">{m.name}</div>
                    <div className="mt-1.5 flex items-baseline justify-between gap-2 text-[11px]">
                      <span className={`font-mono font-bold tabular-nums ${rateCls}`} dir="ltr">
                        {m.successRate}%
                      </span>
                      <span className="font-mono tabular-nums text-slate-300" dir="ltr">
                        {m.avgLatencyMs !== null ? `${m.avgLatencyMs}ms` : '—'}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {m.total} طلب
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 9 Providers Clickable Health & Maintenance Grid */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-bold text-slate-300">
            حالة المزودين الـ 9 — اضغط على أي مزود لعرض سجلاته وأخطائه فقط
          </h4>
          <button
            type="button"
            onClick={() => setSelectedProvider('all')}
            className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
              selectedProvider === 'all'
                ? 'bg-amber-400 text-slate-950'
                : 'border border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
          >
            عرض الكل ({summaries.length} مزودين)
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {summaries.map((p) => {
            const isSelected = selectedProvider === p.id;
            const hasErrors = p.errorLogs > 0;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedProvider((prev) => (prev === p.id ? 'all' : p.id))}
                className={`text-right rounded-2xl border p-4 transition space-y-2.5 ${
                  isSelected
                    ? 'border-amber-400 bg-amber-400/10'
                    : hasErrors
                      ? 'border-rose-500/35 bg-slate-900 hover:border-rose-400/60'
                      : 'border-slate-800 bg-slate-900 hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-bold text-white">{p.name}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {p.category.toUpperCase()}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400" dir="ltr">
                      {p.envVar}
                    </div>
                  </div>

                  <span
                    className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold ${
                      p.configured
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {p.configured ? 'مفتاح مهيأ' : 'غير مهيأ'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-950/70 p-2 text-center text-[11px]">
                  <div>
                    <div className="text-slate-500">الاستدعاءات</div>
                    <div className="font-mono font-bold text-slate-200 tabular-nums">
                      {p.totalLogs}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">الأخطاء</div>
                    <div
                      className={`font-mono font-bold tabular-nums ${
                        hasErrors ? 'text-rose-400' : 'text-slate-300'
                      }`}
                    >
                      {p.errorLogs}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">الطلبات</div>
                    <div className="font-mono font-bold text-sky-300 tabular-nums">
                      {p.totalOrders}
                    </div>
                  </div>
                </div>

                {p.lastErrorMessage ? (
                  <div className="truncate rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
                    آخر خطأ: {p.lastErrorMessage}
                  </div>
                ) : (
                  <div className="truncate rounded-lg border border-slate-800/80 bg-slate-950/40 px-2.5 py-1.5 text-[11px] text-slate-500">
                    لا توجد أخطاء مسجلة حالياً
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Filters & Search Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-300">
          <Filter className="h-4 w-4 text-amber-400" />
          <span>تصفية السجلات والطلبات</span>
        </div>

        <div className="grid gap-3 md:grid-cols-4">
          <div>
            <label className="mb-1 block text-[11px] text-slate-400">المزود</label>
            <select
              value={selectedProvider}
              onChange={(e) => setSelectedProvider(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
            >
              <option value="all">جميع المزودين (9)</option>
              {summaries.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.category.toUpperCase()})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-400">الحالة</label>
            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'all' | 'error' | 'success')
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
            >
              <option value="all">جميع الحالات</option>
              <option value="error">الأخطاء والمشاكل فقط</option>
              <option value="success">العمليات الناجحة فقط</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-400">نوع العملية</label>
            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
            >
              <option value="all">جميع العمليات</option>
              <option value="sms_buy">شراء رقم SMS</option>
              <option value="sms_check">فحص كود التفعيل</option>
              <option value="sms_cancel">إلغاء رقم SMS</option>
              <option value="smm_order">تنفيذ طلب SMM</option>
              <option value="smm_status">فحص حالة SMM</option>
              <option value="balance_check">فحص رصيد المزود</option>
              <option value="catalog_sync">مزامنة الكتالوج</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-400">بحث سريع</label>
            <div className="relative">
              <Search className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="رقم الطلب، الهاتف، كود الخطأ..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-8 pl-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Sub-Tabs Navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
        <button
          type="button"
          onClick={() => setSubTab('logs')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition ${
            subTab === 'logs'
              ? 'bg-amber-400 text-slate-950'
              : 'border border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Activity className="h-3.5 w-3.5" />
          <span>سجل استدعاءات وأخطاء الـ API ({logs.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('orders')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition ${
            subTab === 'orders'
              ? 'bg-amber-400 text-slate-950'
              : 'border border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Server className="h-3.5 w-3.5" />
          <span>سجل طلبات المزودين ({providerOrders.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setSubTab('deferred')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition ${
            subTab === 'deferred'
              ? 'bg-amber-400 text-slate-950'
              : 'border border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800'
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          <span>طابور الإلغاء المؤجل ({deferredCancels.length})</span>
        </button>
      </div>

      {/* Sub-Tab 1: API Request & Error Logs */}
      {subTab === 'logs' && (
        <div className="space-y-3">
          {loading && logs.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center text-xs text-slate-400">
              جاري تحميل سجلات وأخطاء المزودين...
            </div>
          ) : logs.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center space-y-2">
              <AlertTriangle className="mx-auto h-7 w-7 text-slate-500" />
              <div className="text-sm font-bold text-slate-200">
                لا توجد سجلات مطابقة لعوامل التصفية الحالية
              </div>
              <p className="text-xs text-slate-400">
                يمكنك الضغط على «فحص اتصال {testTargetProviderName} الآن» بالأعلى أو إجراء أي طلب رقم/خدمة لتسجيل الاستجابات والأخطاء هنا فوراً.
              </p>
            </div>
          ) : (
            logs.map((log: ProviderOrderLogRecord) => {
              const isError = log.status === 'error';
              const isExpanded = Boolean(expandedLogIds[log.id]);
              return (
                <div
                  key={log.id}
                  className={`rounded-2xl border p-4 space-y-3 transition ${
                    isError
                      ? 'border-rose-500/35 bg-slate-900'
                      : 'border-slate-800 bg-slate-900'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold ${
                          isError
                            ? 'bg-rose-500/15 text-rose-300'
                            : 'bg-emerald-500/15 text-emerald-300'
                        }`}
                      >
                        {isError ? (
                          <XCircle className="h-3.5 w-3.5" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        {isError ? 'خطأ' : 'ناجح'}
                      </span>

                      <span className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs font-bold text-white">
                        {log.provider_name}
                      </span>

                      <span className="rounded-lg bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300">
                        {ACTION_LABELS[log.action] ?? log.action}
                      </span>

                      {log.http_status !== null && log.http_status !== undefined && (
                        <span
                          className={`rounded-lg px-2 py-1 font-mono text-[11px] font-bold ${
                            log.http_status >= 400
                              ? 'bg-rose-500/15 text-rose-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                          dir="ltr"
                        >
                          HTTP {log.http_status}
                        </span>
                      )}

                      {log.latency_ms !== null && log.latency_ms !== undefined && (
                        <span className="font-mono text-[11px] text-slate-400" dir="ltr">
                          {log.latency_ms}ms
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-slate-400">
                      <span>#{log.id}</span>
                      <span>·</span>
                      <span>{formatTimestamp(log.timestamp)}</span>
                    </div>
                  </div>

                  {/* Metadata Badges */}
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    {log.order_id && (
                      <span className="rounded-md bg-slate-950 px-2 py-1 font-mono text-slate-300">
                        طلب داخلي #{log.order_id}
                      </span>
                    )}
                    {log.external_id && (
                      <span className="rounded-md bg-slate-950 px-2 py-1 font-mono text-amber-300" dir="ltr">
                        ID: {log.external_id}
                      </span>
                    )}
                    {log.phone_number && (
                      <span className="rounded-md bg-slate-950 px-2 py-1 font-mono text-emerald-300" dir="ltr">
                        {log.phone_number}
                      </span>
                    )}
                    {log.service_code && (
                      <span className="rounded-md bg-slate-950 px-2 py-1 font-mono text-slate-300" dir="ltr">
                        service={log.service_code}
                      </span>
                    )}
                    {log.country_id && (
                      <span className="rounded-md bg-slate-950 px-2 py-1 font-mono text-slate-300" dir="ltr">
                        country={log.country_id}
                      </span>
                    )}
                  </div>

                  {/* Error Message Details */}
                  {(log.error_code || log.error_message) && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 space-y-1">
                      {log.error_code && (
                        <div className="font-mono text-[11px] font-bold text-rose-300" dir="ltr">
                          [{log.error_code}]
                        </div>
                      )}
                      {log.error_message && <div className="leading-relaxed">{log.error_message}</div>}
                    </div>
                  )}

                  {/* Raw Response Toggle */}
                  {log.raw_response && (
                    <div className="pt-0.5">
                      <button
                        type="button"
                        onClick={() => toggleExpandLog(log.id)}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 hover:text-amber-300 transition"
                      >
                        {isExpanded ? (
                          <>
                            <ChevronUp className="h-3.5 w-3.5" />
                            <span>إخفاء الاستجابة الخام</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown className="h-3.5 w-3.5" />
                            <span>عرض الاستجابة الخام من المزود (محمية)</span>
                          </>
                        )}
                      </button>
                      {isExpanded && (
                        <pre
                          dir="ltr"
                          className="mt-2 max-h-52 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300 whitespace-pre-wrap break-all"
                        >
                          {log.raw_response}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Sub-Tab 2: Enriched Provider Orders */}
      {subTab === 'orders' && (
        <div className="space-y-3">
          {providerOrders.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center text-xs text-slate-400">
              لا توجد طلبات مسجلة تطابق هذا المزود أو التصفية الحالية.
            </div>
          ) : (
            providerOrders.map((order) => {
              const st = ORDER_STATUS_LABELS[order.status] ?? {
                label: order.status,
                cls: 'bg-slate-800 text-slate-300 border-slate-700',
              };
              return (
                <div
                  key={order.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-amber-300">
                        #{order.id}
                      </span>
                      <span className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-xs font-bold text-white">
                        {order.resolved_provider_name}
                      </span>
                      <span className="text-xs font-semibold text-slate-200">
                        {order.service_name || 'خدمة غير مسماة'}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 text-[11px] font-bold ${st.cls}`}>
                        {st.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-slate-400">
                      <span className="font-mono font-bold text-emerald-300" dir="ltr">
                        ${formatUsdPrice(order.cost)}
                      </span>
                      <span>{formatTimestamp(order.created_at)}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
                    <span className="rounded bg-slate-950 px-2 py-1 font-mono">
                      المستخدم: {order.user_id}
                    </span>
                    {order.phone_number && (
                      <span className="rounded bg-slate-950 px-2 py-1 font-mono text-emerald-300" dir="ltr">
                        {order.phone_number}
                      </span>
                    )}
                    {order.activation_id && (
                      <span className="rounded bg-slate-950 px-2 py-1 font-mono text-sky-300" dir="ltr">
                        activation_id: {order.activation_id}
                      </span>
                    )}
                    {order.external_order_id && (
                      <span className="rounded bg-slate-950 px-2 py-1 font-mono text-sky-300" dir="ltr">
                        external_order: {order.external_order_id}
                      </span>
                    )}
                    {order.sms_code && (
                      <span className="rounded bg-emerald-500/15 px-2 py-1 font-mono font-bold text-emerald-300" dir="ltr">
                        CODE: {order.sms_code}
                      </span>
                    )}
                    {(order.replace_count ?? 0) > 0 && (
                      <span className="rounded bg-amber-500/15 px-2 py-1 font-semibold text-amber-300">
                        استبدالات: {order.replace_count}
                      </span>
                    )}
                  </div>

                  {order.channel_notification_error && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                      خطأ إشعار القناة: {order.channel_notification_error}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Sub-Tab 3: Deferred Cancel Queue */}
      {subTab === 'deferred' && (
        <div className="space-y-3">
          {deferredCancels.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center text-xs text-slate-400">
              لا توجد عمليات إلغاء مؤجلة في الطابور حالياً.
            </div>
          ) : (
            deferredCancels.map((dc) => {
              const st = DEFERRED_STATUS_LABELS[dc.status] ?? {
                label: dc.status,
                cls: 'bg-slate-800 text-slate-300 border-slate-700',
              };
              return (
                <div
                  key={dc.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-amber-300">
                        طلب #{dc.order_id}
                      </span>
                      <span className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-0.5 text-xs font-bold text-white">
                        {dc.provider_name}
                      </span>
                      <span className={`rounded-lg border px-2 py-0.5 text-[11px] font-bold ${st.cls}`}>
                        {st.label}
                      </span>
                      <span className="rounded bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                        محاولات: {dc.attempts}/{dc.max_attempts}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400">
                      {formatTimestamp(dc.created_at)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="rounded bg-slate-950 px-2 py-1 font-mono text-emerald-300" dir="ltr">
                      {dc.phone_number}
                    </span>
                    <span className="rounded bg-slate-950 px-2 py-1 font-mono text-sky-300" dir="ltr">
                      activation_id: {dc.activation_id}
                    </span>
                    <span className="rounded bg-slate-950 px-2 py-1 text-slate-300">
                      السبب: {dc.reason === 'banned' ? 'رقم محظور' : dc.reason === 'no_code' ? 'لم يصل الكود' : 'يدوي'}
                    </span>
                  </div>

                  {dc.last_error && (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                      آخر خطأ: {dc.last_error}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      <ConfirmModal
        isOpen={confirmClearOpen}
        title="تأكيد مسح سجلات المزودين"
        message={
          selectedProvider === 'all'
            ? 'هل أنت متأكد من مسح جميع سجلات استدعاءات وأخطاء المزودين بالكامل؟ لن يؤثر ذلك على طلبات العملاء المحفوظة.'
            : `هل أنت متأكد من مسح سجلات الأخطاء والاستدعاءات الخاصة بمزود ${activeProviderSummary?.name ?? selectedProvider}؟`
        }
        confirmText="تأكيد المسح"
        isDangerous={true}
        onConfirm={() => void handleClearLogsConfirmed()}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}
