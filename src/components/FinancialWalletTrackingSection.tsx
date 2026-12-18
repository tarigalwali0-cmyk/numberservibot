import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  Check,
  Download,
  Eye,
  Filter,
  RefreshCw,
  RotateCcw,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import type {
  DepositRecord,
  WalletTransactionRecord,
  WalletTransactionStatus,
  WalletTransactionType,
} from '../types';
import {
  buildFinancialLedgerCsv,
  countActiveFinancialFilters,
  DEFAULT_FINANCIAL_FILTERS,
  filterDepositRequests,
  filterWalletTransactions,
  getFinancialLedgerCsvFilename,
  summarizeFinancialLedger,
  WALLET_TX_STATUS_LABELS,
  WALLET_TX_TYPE_LABELS,
  type FinancialDatePreset,
  type FinancialFilterCriteria,
} from '../utils/financialLedger';
import { formatOrderDateTime } from '../utils/orderExport';
import type { NotifyFn } from '../utils/toastQueue';

interface Props {
  transactions: WalletTransactionRecord[];
  deposits: DepositRecord[];
  onRefresh: () => Promise<void>;
  onApproveDeposit: (depositId: number) => Promise<void>;
  onRejectDeposit: (depositId: number) => Promise<void>;
  onNotify?: NotifyFn;
  initialView?: 'ledger' | 'deposits';
}

type FinancialSubView = 'ledger' | 'deposits';

const STATUS_STYLE: Record<WalletTransactionStatus, string> = {
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  approved: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  rejected: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  completed: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
};

const DEPOSIT_STATUS_LABELS: Record<DepositRecord['status'], string> = {
  pending: 'قيد المراجعة',
  approved: 'مقبول ومضاف',
  rejected: 'مرفوض',
};

export default function FinancialWalletTrackingSection({
  transactions,
  deposits,
  onRefresh,
  onApproveDeposit,
  onRejectDeposit,
  onNotify,
  initialView = 'ledger',
}: Props) {
  const [subView, setSubView] = useState<FinancialSubView>(initialView);
  const [filters, setFilters] = useState<FinancialFilterCriteria>(DEFAULT_FINANCIAL_FILTERS);
  const [refreshing, setRefreshing] = useState(false);
  const [busyDepositId, setBusyDepositId] = useState<number | null>(null);
  const [selectedTx, setSelectedTx] = useState<WalletTransactionRecord | null>(null);

  const filteredTransactions = useMemo(
    () => filterWalletTransactions(transactions, filters),
    [transactions, filters]
  );

  const filteredDeposits = useMemo(
    () => filterDepositRequests(deposits, filters),
    [deposits, filters]
  );

  const summary = useMemo(
    () => summarizeFinancialLedger(filteredTransactions),
    [filteredTransactions]
  );

  const pendingDepositsCount = useMemo(
    () => deposits.filter((d) => d.status === 'pending').length,
    [deposits]
  );

  const activeFilterCount = useMemo(
    () => countActiveFinancialFilters(filters),
    [filters]
  );

  const updateFilter = <K extends keyof FinancialFilterCriteria>(
    key: K,
    value: FinancialFilterCriteria[K]
  ) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const resetFilters = () => {
    setFilters(DEFAULT_FINANCIAL_FILTERS);
    onNotify?.('تمت إعادة ضبط جميع فلاتر السجل المالي.', 'info', {
      title: 'إعادة ضبط الفلاتر',
      duration: 2400,
    });
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleApprove = async (depositId: number) => {
    setBusyDepositId(depositId);
    try {
      await onApproveDeposit(depositId);
      setSelectedTx((prev) =>
        prev && prev.reference_type === 'deposit' && prev.reference_id === depositId
          ? { ...prev, status: 'approved' }
          : prev
      );
    } finally {
      setBusyDepositId(null);
    }
  };

  const handleReject = async (depositId: number) => {
    setBusyDepositId(depositId);
    try {
      await onRejectDeposit(depositId);
      setSelectedTx((prev) =>
        prev && prev.reference_type === 'deposit' && prev.reference_id === depositId
          ? { ...prev, status: 'rejected' }
          : prev
      );
    } finally {
      setBusyDepositId(null);
    }
  };

  const handleExportCsv = () => {
    if (filteredTransactions.length === 0) {
      onNotify?.('لا توجد عمليات مالية مطابقة للتصدير حالياً.', 'warning', {
        title: 'تعذر التصدير',
      });
      return;
    }

    const csv = buildFinancialLedgerCsv(filteredTransactions);
    const filename = getFinancialLedgerCsvFilename();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    onNotify?.(
      `تم تصدير ${filteredTransactions.length} عملية مالية إلى الملف ${filename}.`,
      'success',
      { title: 'تم تصدير التقرير المالي' }
    );
  };

  return (
    <div className="space-y-4">
      {/* KPI Financial Strip */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">شحن المحفظة المقبول</div>
          <div
            className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-emerald-400"
            dir="ltr"
          >
            +${formatUsdPrice(summary.approvedDepositsUsd)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            <span className="font-mono tabular-nums text-slate-300">{summary.approvedCount}</span>{' '}
            عملية شحن معتمدة ضمن التصفية
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">طلبات شحن قيد المراجعة</div>
          <div
            className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-amber-400"
            dir="ltr"
          >
            ${formatUsdPrice(summary.pendingDepositsUsd)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            <span className="font-mono tabular-nums text-amber-300">{summary.pendingCount}</span>{' '}
            طلب بانتظار الاعتماد
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">إجمالي الخصومات والمشتريات</div>
          <div
            className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-rose-400"
            dir="ltr"
          >
            -${formatUsdPrice(summary.totalDebitsUsd)}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            المسترد للعملاء:{' '}
            <span className="font-mono tabular-nums text-sky-300" dir="ltr">
              +${formatUsdPrice(summary.refundsUsd)}
            </span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">صافي التدفق المالي</div>
          <div
            className={`mt-1.5 font-mono text-2xl font-bold tabular-nums ${
              summary.netFlowUsd >= 0 ? 'text-sky-400' : 'text-rose-400'
            }`}
            dir="ltr"
          >
            {summary.netFlowUsd >= 0 ? '+' : '-'}${formatUsdPrice(Math.abs(summary.netFlowUsd))}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            إجمالي الحركات المعروضة:{' '}
            <span className="font-mono tabular-nums text-slate-300">{summary.count}</span>
          </div>
        </div>
      </div>

      {/* Main Financial Ledger Card */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        {/* Top Bar: Sub-view Switcher + Action Controls */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1">
              <button
                type="button"
                onClick={() => setSubView('ledger')}
                className={`whitespace-nowrap shrink-0 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                  subView === 'ledger'
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                السجل المالي الشامل ({filteredTransactions.length})
              </button>
              <button
                type="button"
                onClick={() => setSubView('deposits')}
                className={`whitespace-nowrap shrink-0 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                  subView === 'deposits'
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                طلبات شحن المحفظة ({filteredDeposits.length})
                {pendingDepositsCount > 0 ? ` · ${pendingDepositsCount} معلق` : ''}
              </button>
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

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredTransactions.length === 0}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5" />
              <span>تصدير CSV ({filteredTransactions.length})</span>
            </button>

            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        </div>

        {/* Status Quick Segmented Tabs + Date Preset Chips */}
        <div className="space-y-3 border-y border-slate-800/80 py-3.5">
          <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center xl:justify-between">
            {/* Quick Status Selector */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-400 ml-1">الحالة:</span>
              {(
                [
                  { id: 'all', label: 'الكل' },
                  { id: 'pending', label: 'قيد المراجعة' },
                  { id: 'approved', label: 'مقبول' },
                  { id: 'rejected', label: 'مرفوض' },
                  ...(subView === 'ledger' ? [{ id: 'completed', label: 'مكتمل' }] : []),
                ] as Array<{ id: FinancialFilterCriteria['status']; label: string }>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => updateFilter('status', item.id)}
                  className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    filters.status === item.id
                      ? 'bg-sky-500 text-slate-950 font-bold'
                      : 'border border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Quick Date Range Selector */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-400 ml-1">الفترة:</span>
              {(
                [
                  { id: 'all', label: 'كل الأوقات' },
                  { id: 'today', label: 'اليوم' },
                  { id: '7d', label: 'آخر 7 أيام' },
                  { id: '30d', label: 'آخر 30 يوماً' },
                  { id: 'custom', label: 'نطاق مخصص' },
                ] as Array<{ id: FinancialDatePreset; label: string }>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    setFilters((prev) => ({
                      ...prev,
                      datePreset: item.id,
                      ...(item.id !== 'custom' ? { dateFrom: '', dateTo: '' } : {}),
                    }))
                  }
                  className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    filters.datePreset === item.id
                      ? 'bg-emerald-500 text-slate-950 font-bold'
                      : 'border border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Search, Type, Direction, and Custom Date Controls */}
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative">
              <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                aria-label="بحث في السجل المالي"
                placeholder="بحث برقم العملية، المستخدم، الملاحظة أو الحوالة..."
                value={filters.search}
                onChange={(e) => updateFilter('search', e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>

            {subView === 'ledger' && (
              <>
                <div className="relative">
                  <Filter className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                  <select
                    aria-label="تصفية حسب نوع العملية"
                    value={filters.type}
                    onChange={(e) =>
                      updateFilter('type', e.target.value as 'all' | WalletTransactionType)
                    }
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white focus:border-sky-500 focus:outline-none"
                  >
                    <option value="all">النوع: جميع العمليات المالية</option>
                    <option value="deposit">شحن المحفظة فقط</option>
                    <option value="order_debit">خصومات الطلبات</option>
                    <option value="order_refund">الاستردادات المالية</option>
                    <option value="admin_adjustment">تعديلات الإدارة اليدوية</option>
                    <option value="referral_bonus">مكافآت الإحالة</option>
                  </select>
                </div>

                <select
                  aria-label="تصفية حسب حركة الرصيد"
                  value={filters.direction}
                  onChange={(e) =>
                    updateFilter('direction', e.target.value as 'all' | 'credit' | 'debit')
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                >
                  <option value="all">الحركة: إيداع وخصم (الكل)</option>
                  <option value="credit">إضافات للمحفظة (+ Credit)</option>
                  <option value="debit">خصومات من المحفظة (- Debit)</option>
                </select>
              </>
            )}

            <div className="relative">
              <Calendar className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <select
                aria-label="تصفية حسب الحالة من القائمة"
                value={filters.status}
                onChange={(e) =>
                  updateFilter('status', e.target.value as FinancialFilterCriteria['status'])
                }
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                <option value="all">الحالة: جميع الحالات</option>
                <option value="pending">قيد المراجعة</option>
                <option value="approved">مقبول ومضاف</option>
                <option value="rejected">مرفوض</option>
                {subView === 'ledger' && <option value="completed">مكتمل</option>}
              </select>
            </div>
          </div>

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

        {/* Sub-view 1: Comprehensive Financial Ledger Table */}
        {subView === 'ledger' && (
          <>
            {filteredTransactions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center space-y-3">
                <Wallet className="mx-auto h-7 w-7 text-slate-500" />
                <p className="text-sm text-slate-400">
                  لا توجد عمليات مالية مطابقة لمعايير التصفية أو البحث المحددة حالياً.
                </p>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> إعادة ضبط الفلاتر
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-800">
                <table className="w-full min-w-[980px] text-right text-sm">
                  <thead className="border-b border-slate-800 bg-slate-950/90 text-xs font-bold text-slate-300">
                    <tr>
                      <th className="px-4 py-3">#</th>
                      <th className="px-4 py-3">التاريخ والوقت</th>
                      <th className="px-4 py-3">المستخدم</th>
                      <th className="px-4 py-3">نوع العملية</th>
                      <th className="px-4 py-3">المصدر / التفاصيل</th>
                      <th className="px-4 py-3">المبلغ</th>
                      <th className="px-4 py-3">الرصيد بعد</th>
                      <th className="px-4 py-3">الحالة</th>
                      <th className="px-4 py-3">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 bg-slate-900/40">
                    {filteredTransactions.map((tx) => {
                      const statusStyle = STATUS_STYLE[tx.status] ?? STATUS_STYLE.completed;
                      const statusLabel = WALLET_TX_STATUS_LABELS[tx.status] ?? tx.status;
                      const typeLabel = WALLET_TX_TYPE_LABELS[tx.type] ?? tx.type;
                      const isCredit = tx.direction === 'credit';
                      const isPendingDeposit =
                        tx.type === 'deposit' &&
                        tx.status === 'pending' &&
                        tx.reference_id != null;

                      return (
                        <tr key={tx.id} className="transition hover:bg-slate-800/35">
                          <td className="px-4 py-3 font-mono tabular-nums text-xs text-slate-400">
                            #{tx.id}
                          </td>
                          <td
                            className="px-4 py-3 font-mono tabular-nums text-xs text-slate-400 whitespace-nowrap"
                            dir="ltr"
                          >
                            {formatOrderDateTime(tx.created_at)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-white">
                              {tx.user_name || `مستخدم #${tx.user_id}`}
                            </div>
                            <div className="font-mono tabular-nums text-[11px] text-slate-400">
                              ID #{tx.account_id ?? tx.user_id}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                              {isCredit ? (
                                <ArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                              ) : (
                                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                              )}
                              <span>{typeLabel}</span>
                            </div>
                            {tx.reference_id != null && (
                              <div className="font-mono tabular-nums text-[11px] text-slate-500">
                                مرجع #{tx.reference_id}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 max-w-[260px]">
                            <div className="truncate font-semibold text-slate-200 text-xs">
                              {tx.method_or_source}
                            </div>
                            {tx.note && (
                              <div className="truncate text-[11px] text-slate-400">{tx.note}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div
                              className={`font-mono tabular-nums font-bold ${
                                isCredit ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                              dir="ltr"
                            >
                              {isCredit ? '+' : '-'}${formatUsdPrice(tx.amount)}
                            </div>
                            {tx.original_amount !== undefined && tx.currency_code && tx.currency_code !== 'USD' && (
                              <div
                                className="font-mono tabular-nums text-[11px] text-slate-400"
                                dir="ltr"
                              >
                                {tx.original_amount} {tx.currency_symbol || tx.currency_code}
                              </div>
                            )}
                          </td>
                          <td
                            className="px-4 py-3 font-mono tabular-nums text-xs text-slate-300 whitespace-nowrap"
                            dir="ltr"
                          >
                            {tx.balance_after !== undefined && tx.balance_after !== null
                              ? `$${formatUsdPrice(tx.balance_after)}`
                              : '—'}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold ${statusStyle}`}
                            >
                              {statusLabel}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5">
                              {isPendingDeposit && tx.reference_id != null && (
                                <>
                                  <button
                                    type="button"
                                    disabled={busyDepositId === tx.reference_id}
                                    onClick={() => void handleApprove(tx.reference_id!)}
                                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                                  >
                                    <Check className="h-3 w-3" /> موافقة
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyDepositId === tx.reference_id}
                                    onClick={() => void handleReject(tx.reference_id!)}
                                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-1.5 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                                  >
                                    <X className="h-3 w-3" /> رفض
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() => setSelectedTx(tx)}
                                aria-label={`تفاصيل العملية ${tx.id}`}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 px-2 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                              >
                                <Eye className="h-3 w-3" /> تفاصيل
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {/* Sub-view 2: Dedicated Wallet Top-Up Requests Table */}
        {subView === 'deposits' && (
          <>
            {filteredDeposits.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center space-y-3">
                <Wallet className="mx-auto h-7 w-7 text-slate-500" />
                <p className="text-sm text-slate-400">
                  لا توجد طلبات شحن محفظة مطابقة للفلاتر المحددة حالياً.
                </p>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> إعادة ضبط الفلاتر
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-800">
                <table className="w-full min-w-[920px] text-right text-sm">
                  <thead className="border-b border-slate-800 bg-slate-950/90 text-xs font-bold text-slate-300">
                    <tr>
                      <th className="px-4 py-3">#</th>
                      <th className="px-4 py-3">تاريخ الطلب</th>
                      <th className="px-4 py-3">المستخدم</th>
                      <th className="px-4 py-3">وسيلة الدفع</th>
                      <th className="px-4 py-3">بيان الحوالة / الإيصال</th>
                      <th className="px-4 py-3">المبلغ (USD)</th>
                      <th className="px-4 py-3">الحالة</th>
                      <th className="px-4 py-3">المعالجة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 bg-slate-900/40">
                    {filteredDeposits.map((dep) => {
                      const statusStyle = STATUS_STYLE[dep.status] ?? STATUS_STYLE.pending;
                      const statusLabel = DEPOSIT_STATUS_LABELS[dep.status] ?? dep.status;
                      return (
                        <tr key={dep.id} className="transition hover:bg-slate-800/35">
                          <td className="px-4 py-3 font-mono tabular-nums text-xs text-slate-400">
                            #{dep.id}
                          </td>
                          <td
                            className="px-4 py-3 font-mono tabular-nums text-xs text-slate-400 whitespace-nowrap"
                            dir="ltr"
                          >
                            {formatOrderDateTime(dep.created_at)}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-white">
                              {dep.user_name || `مستخدم #${dep.user_id}`}
                            </div>
                            <div className="font-mono tabular-nums text-[11px] text-slate-400">
                              ID #{dep.account_id ?? dep.user_id}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs font-semibold text-slate-200">
                            {dep.method}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-300 max-w-[260px] truncate">
                            {dep.receipt_note || '—'}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-mono tabular-nums font-bold text-emerald-400" dir="ltr">
                              ${formatUsdPrice(dep.amount)}
                            </div>
                            {dep.original_amount !== undefined &&
                              dep.currency_code &&
                              dep.currency_code !== 'USD' && (
                                <div
                                  className="font-mono tabular-nums text-[11px] text-slate-400"
                                  dir="ltr"
                                >
                                  {dep.original_amount} {dep.currency_symbol || dep.currency_code}
                                </div>
                              )}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-semibold ${statusStyle}`}
                            >
                              {statusLabel}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            {dep.status === 'pending' ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={busyDepositId === dep.id}
                                  onClick={() => void handleApprove(dep.id)}
                                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                                >
                                  <Check className="h-3.5 w-3.5" /> موافقة وإيداع
                                </button>
                                <button
                                  type="button"
                                  disabled={busyDepositId === dep.id}
                                  onClick={() => void handleReject(dep.id)}
                                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                                >
                                  <X className="h-3.5 w-3.5" /> رفض
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-500">تمت المعالجة</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      {/* Transaction Details Modal */}
      {selectedTx && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="تفاصيل العملية المالية"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-white">
                تفاصيل العملية المالية #{selectedTx.id}
              </h4>
              <button
                type="button"
                aria-label="إغلاق التفاصيل"
                onClick={() => setSelectedTx(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950 p-4 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">المستخدم:</span>
                <span className="font-semibold text-white">
                  {selectedTx.user_name || `مستخدم #${selectedTx.user_id}`} (ID #
                  {selectedTx.account_id ?? selectedTx.user_id})
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">النوع:</span>
                <span className="font-semibold text-slate-100">
                  {WALLET_TX_TYPE_LABELS[selectedTx.type]}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">الحالة:</span>
                <span className="font-semibold text-slate-100">
                  {WALLET_TX_STATUS_LABELS[selectedTx.status]}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">المبلغ (USD):</span>
                <span
                  className={`font-mono font-bold tabular-nums ${
                    selectedTx.direction === 'credit' ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                  dir="ltr"
                >
                  {selectedTx.direction === 'credit' ? '+' : '-'}$
                  {formatUsdPrice(selectedTx.amount)}
                </span>
              </div>
              {selectedTx.original_amount !== undefined && selectedTx.currency_code && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">المبلغ بالعملة المختارة:</span>
                  <span className="font-mono tabular-nums text-slate-200" dir="ltr">
                    {selectedTx.original_amount} {selectedTx.currency_symbol || selectedTx.currency_code}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">الرصيد بعد العملية:</span>
                <span className="font-mono tabular-nums text-slate-200" dir="ltr">
                  {selectedTx.balance_after !== undefined && selectedTx.balance_after !== null
                    ? `$${formatUsdPrice(selectedTx.balance_after)}`
                    : 'غير مسجل تاريخياً'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">المصدر / الوسيلة:</span>
                <span className="text-slate-200">{selectedTx.method_or_source}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">التاريخ والوقت:</span>
                <span className="font-mono tabular-nums text-slate-300" dir="ltr">
                  {formatOrderDateTime(selectedTx.created_at)}
                </span>
              </div>
              {selectedTx.note && (
                <div className="border-t border-slate-800 pt-2 text-slate-300">
                  <span className="block text-slate-400 mb-1">الملاحظة / المرجع:</span>
                  <span className="break-words">{selectedTx.note}</span>
                </div>
              )}
            </div>

            {selectedTx.type === 'deposit' &&
              selectedTx.status === 'pending' &&
              selectedTx.reference_id != null && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busyDepositId === selectedTx.reference_id}
                    onClick={() => void handleApprove(selectedTx.reference_id!)}
                    className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                  >
                    موافقة وإيداع
                  </button>
                  <button
                    type="button"
                    disabled={busyDepositId === selectedTx.reference_id}
                    onClick={() => void handleReject(selectedTx.reference_id!)}
                    className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    رفض الطلب
                  </button>
                </div>
              )}

            <button
              type="button"
              onClick={() => setSelectedTx(null)}
              className="w-full rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
