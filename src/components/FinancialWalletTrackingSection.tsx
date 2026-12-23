import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Filter,
  Image as ImageIcon,
  RefreshCw,
  RotateCcw,
  Search,
  Wallet,
  X,
  ZoomIn,
} from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import { api } from '../api';
import type {
  DepositRecord,
  UserRecord,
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
  users?: UserRecord[];
  onRefresh: () => Promise<void>;
  onApproveDeposit: (depositId: number) => Promise<void>;
  onRejectDeposit: (depositId: number, reason?: string) => Promise<void>;
  onNotify?: NotifyFn;
  initialView?: 'ledger' | 'deposits';
}

type FinancialSubView = 'ledger' | 'deposits';
type DepositQueueMode = 'queue' | 'all';

const REJECTION_REASON_PRESETS = [
  'إيصال غير واضح',
  'لم يصل المبلغ',
  'المبلغ غير مطابق',
  'إيصال مكرر',
] as const;

const MAX_REJECTION_REASON_LENGTH = 300;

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

function normalizeReceiptNote(note?: string | null): string {
  return (note ?? '').trim().toLowerCase();
}

export default function FinancialWalletTrackingSection({
  transactions,
  deposits,
  users = [],
  onRefresh,
  onApproveDeposit,
  onRejectDeposit,
  onNotify,
  initialView = 'ledger',
}: Props) {
  const [subView, setSubView] = useState<FinancialSubView>(initialView);
  const [depositQueueMode, setDepositQueueMode] = useState<DepositQueueMode>('all');
  const [filters, setFilters] = useState<FinancialFilterCriteria>(DEFAULT_FINANCIAL_FILTERS);
  const [refreshing, setRefreshing] = useState(false);
  const [busyDepositId, setBusyDepositId] = useState<number | null>(null);
  const [selectedTx, setSelectedTx] = useState<WalletTransactionRecord | null>(null);
  const [reviewDepositId, setReviewDepositId] = useState<number | null>(null);
  const [rejectionReasonDraft, setRejectionReasonDraft] = useState('');
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [receiptZoomed, setReceiptZoomed] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const filteredTransactions = useMemo(
    () => filterWalletTransactions(transactions, filters),
    [transactions, filters]
  );

  const filteredDeposits = useMemo(
    () => filterDepositRequests(deposits, filters),
    [deposits, filters]
  );

  const pendingQueueDeposits = useMemo(() => {
    return [...deposits]
      .filter((d) => d.status === 'pending')
      .sort((a, b) => {
        const ta = new Date(a.created_at).getTime();
        const tb = new Date(b.created_at).getTime();
        return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0) || a.id - b.id;
      });
  }, [deposits]);

  const displayedDeposits = useMemo(() => {
    if (depositQueueMode === 'queue') {
      return [...filteredDeposits]
        .filter((d) => d.status === 'pending')
        .sort((a, b) => {
          const ta = new Date(a.created_at).getTime();
          const tb = new Date(b.created_at).getTime();
          return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0) || a.id - b.id;
        });
    }
    return filteredDeposits;
  }, [depositQueueMode, filteredDeposits]);

  const duplicateReceiptMap = useMemo(() => {
    const counts = new Map<string, number[]>();
    for (const dep of deposits) {
      const key = normalizeReceiptNote(dep.receipt_note);
      if (key.length < 3) continue;
      const list = counts.get(key) ?? [];
      list.push(dep.id);
      counts.set(key, list);
    }
    const dupes = new Map<string, number[]>();
    for (const [key, ids] of counts.entries()) {
      if (ids.length > 1) {
        dupes.set(key, ids);
      }
    }
    return dupes;
  }, [deposits]);

  const userMap = useMemo(() => {
    const map = new Map<number, UserRecord>();
    for (const user of users) {
      map.set(user.telegram_id, user);
    }
    return map;
  }, [users]);

  const userDepositStats = useMemo(() => {
    const map = new Map<
      number,
      { totalCount: number; approvedCount: number; approvedTotal: number; rejectedCount: number }
    >();
    for (const dep of deposits) {
      const cur = map.get(dep.user_id) ?? {
        totalCount: 0,
        approvedCount: 0,
        approvedTotal: 0,
        rejectedCount: 0,
      };
      cur.totalCount += 1;
      if (dep.status === 'approved') {
        cur.approvedCount += 1;
        cur.approvedTotal += Number(dep.amount || 0);
      } else if (dep.status === 'rejected') {
        cur.rejectedCount += 1;
      }
      map.set(dep.user_id, cur);
    }
    return map;
  }, [deposits]);

  const reviewDeposit = useMemo(
    () => (reviewDepositId !== null ? deposits.find((d) => d.id === reviewDepositId) ?? null : null),
    [deposits, reviewDepositId]
  );

  const reviewPendingIndex = useMemo(() => {
    if (!reviewDeposit) return -1;
    return pendingQueueDeposits.findIndex((d) => d.id === reviewDeposit.id);
  }, [pendingQueueDeposits, reviewDeposit]);

  const summary = useMemo(
    () => summarizeFinancialLedger(filteredTransactions),
    [filteredTransactions]
  );

  const pendingDepositsCount = pendingQueueDeposits.length;

  const activeFilterCount = useMemo(
    () => countActiveFinancialFilters(filters),
    [filters]
  );

  useEffect(() => {
    if (!reviewDeposit) {
      setReceiptUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setReceiptLoading(false);
      setReceiptError(null);
      setReceiptZoomed(false);
      return;
    }

    setRejectionReasonDraft(reviewDeposit.rejection_reason ?? '');
    setReceiptZoomed(false);

    if (!reviewDeposit.receipt_file_id) {
      setReceiptUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setReceiptLoading(false);
      setReceiptError(null);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    setReceiptLoading(true);
    setReceiptError(null);
    setReceiptUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });

    void api
      .fetchDepositReceiptBlobUrl(reviewDeposit.id)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        objectUrl = url;
        setReceiptUrl(url);
      })
      .catch((err) => {
        if (cancelled) return;
        setReceiptError(
          err instanceof Error ? err.message : 'تعذر تحميل صورة الإيصال من تيليجرام.'
        );
      })
      .finally(() => {
        if (!cancelled) {
          setReceiptLoading(false);
        }
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [reviewDeposit?.id, reviewDeposit?.receipt_file_id]);

  const openDepositReview = useCallback((depositId: number) => {
    setReviewDepositId(depositId);
  }, []);

  const navigatePending = useCallback(
    (delta: 1 | -1) => {
      if (pendingQueueDeposits.length === 0) return;
      if (reviewPendingIndex === -1) {
        setReviewDepositId(pendingQueueDeposits[0].id);
        return;
      }
      const nextIdx =
        (reviewPendingIndex + delta + pendingQueueDeposits.length) % pendingQueueDeposits.length;
      setReviewDepositId(pendingQueueDeposits[nextIdx].id);
    },
    [pendingQueueDeposits, reviewPendingIndex]
  );

  useEffect(() => {
    if (!reviewDeposit) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (event.key === 'Escape') {
        event.preventDefault();
        if (receiptZoomed) {
          setReceiptZoomed(false);
        } else {
          setReviewDepositId(null);
        }
        return;
      }
      if (isTyping) return;
      if (event.key === 'ArrowDown' || event.key === 'j' || event.key === 'J') {
        event.preventDefault();
        navigatePending(1);
      } else if (event.key === 'ArrowUp' || event.key === 'k' || event.key === 'K') {
        event.preventDefault();
        navigatePending(-1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [reviewDeposit, receiptZoomed, navigatePending]);

  const handleCopyText = async (field: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 1500);
      onNotify?.('تم النسخ إلى الحافظة.', 'info', { title: 'تم النسخ', duration: 1600 });
    } catch {
      onNotify?.('تعذر النسخ تلقائياً.', 'warning');
    }
  };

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

  const getNextPendingIdAfter = (depositId: number): number | null => {
    const remaining = pendingQueueDeposits.filter((d) => d.id !== depositId);
    if (remaining.length === 0) return null;
    const currentIdx = pendingQueueDeposits.findIndex((d) => d.id === depositId);
    if (currentIdx === -1) return remaining[0].id;
    const nextCandidate = remaining[Math.min(currentIdx, remaining.length - 1)];
    return nextCandidate?.id ?? remaining[0].id;
  };

  const handleApprove = async (depositId: number, advanceQueue = false) => {
    setBusyDepositId(depositId);
    const nextId = advanceQueue ? getNextPendingIdAfter(depositId) : null;
    try {
      await onApproveDeposit(depositId);
      setSelectedTx((prev) =>
        prev && prev.reference_type === 'deposit' && prev.reference_id === depositId
          ? { ...prev, status: 'approved' }
          : prev
      );
      if (advanceQueue) {
        setReviewDepositId(nextId);
        setRejectionReasonDraft('');
      }
    } finally {
      setBusyDepositId(null);
    }
  };

  const handleReject = async (depositId: number, reason?: string, advanceQueue = false) => {
    const cleanReason = (reason ?? '').trim().slice(0, MAX_REJECTION_REASON_LENGTH);
    setBusyDepositId(depositId);
    const nextId = advanceQueue ? getNextPendingIdAfter(depositId) : null;
    try {
      await onRejectDeposit(depositId, cleanReason || undefined);
      setSelectedTx((prev) =>
        prev && prev.reference_type === 'deposit' && prev.reference_id === depositId
          ? { ...prev, status: 'rejected' }
          : prev
      );
      if (advanceQueue) {
        setReviewDepositId(nextId);
        setRejectionReasonDraft('');
      }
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
                                    onClick={() => openDepositReview(tx.reference_id!)}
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

        {/* Sub-view 2: Dedicated Wallet Top-Up Requests Queue & Table */}
        {subView === 'deposits' && (
          <div className="space-y-3">
            {/* Queue Mode Switcher + Start Fast Review */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => setDepositQueueMode('queue')}
                  className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    depositQueueMode === 'queue'
                      ? 'bg-amber-400 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  قائمة الانتظار المعلقة ({pendingDepositsCount})
                </button>
                <button
                  type="button"
                  onClick={() => setDepositQueueMode('all')}
                  className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    depositQueueMode === 'all'
                      ? 'bg-amber-400 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  جميع الطلبات ({filteredDeposits.length})
                </button>
              </div>

              {pendingDepositsCount > 0 && (
                <button
                  type="button"
                  onClick={() => openDepositReview(pendingQueueDeposits[0].id)}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-sky-400"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>مراجعة الطلبات المعلقة ({pendingDepositsCount})</span>
                </button>
              )}
            </div>

            {displayedDeposits.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center space-y-3">
                <Wallet className="mx-auto h-7 w-7 text-slate-500" />
                <p className="text-sm text-slate-400">
                  {depositQueueMode === 'queue'
                    ? 'لا توجد طلبات شحن معلقة حالياً — جميع الطلبات تمت مراجعتها.'
                    : 'لا توجد طلبات شحن محفظة مطابقة للفلاتر المحددة حالياً.'}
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
                <table className="w-full min-w-[960px] text-right text-sm">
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
                    {displayedDeposits.map((dep) => {
                      const statusStyle = STATUS_STYLE[dep.status] ?? STATUS_STYLE.pending;
                      const statusLabel = DEPOSIT_STATUS_LABELS[dep.status] ?? dep.status;
                      const normReceipt = normalizeReceiptNote(dep.receipt_note);
                      const dupIds =
                        normReceipt.length >= 3
                          ? (duplicateReceiptMap.get(normReceipt) ?? []).filter((id) => id !== dep.id)
                          : [];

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
                          <td className="px-4 py-3 text-xs text-slate-300 max-w-[280px]">
                            <div className="flex items-center gap-1.5">
                              {dep.receipt_file_id && (
                                <ImageIcon
                                  className="h-3.5 w-3.5 shrink-0 text-sky-400"
                                  aria-label="يوجد مرفق صورة إيصال"
                                />
                              )}
                              <span className="truncate">{dep.receipt_note || '—'}</span>
                            </div>
                            {dupIds.length > 0 && (
                              <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>
                                  إيصال مكرر مع الطلب{' '}
                                  <span className="font-mono tabular-nums">
                                    #{dupIds.slice(0, 3).join(', #')}
                                  </span>
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div
                              className="font-mono tabular-nums font-bold text-emerald-400"
                              dir="ltr"
                            >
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
                            {dep.status === 'rejected' && dep.rejection_reason && (
                              <div className="mt-1 max-w-[180px] truncate text-[11px] text-rose-300">
                                {dep.rejection_reason}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openDepositReview(dep.id)}
                                className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800 hover:text-white"
                              >
                                <Eye className="h-3.5 w-3.5" /> مراجعة
                              </button>
                              {dep.status === 'pending' && (
                                <>
                                  <button
                                    type="button"
                                    disabled={busyDepositId === dep.id}
                                    onClick={() => void handleApprove(dep.id)}
                                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-500 px-2.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                                  >
                                    <Check className="h-3.5 w-3.5" /> موافقة
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyDepositId === dep.id}
                                    onClick={() => openDepositReview(dep.id)}
                                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                                  >
                                    <X className="h-3.5 w-3.5" /> رفض
                                  </button>
                                </>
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
                    onClick={() => {
                      const depId = selectedTx.reference_id!;
                      setSelectedTx(null);
                      openDepositReview(depId);
                    }}
                    className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    رفض مع سبب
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

      {/* Focused Deposit Review Queue Modal */}
      {reviewDeposit && (() => {
        const customer = userMap.get(reviewDeposit.user_id) ?? null;
        const stats = userDepositStats.get(reviewDeposit.user_id) ?? {
          totalCount: 1,
          approvedCount: 0,
          approvedTotal: 0,
          rejectedCount: 0,
        };
        const currentBalance = customer ? Number(customer.balance || 0) : null;
        const projectedBalance =
          currentBalance !== null ? currentBalance + Number(reviewDeposit.amount || 0) : null;
        const normReceipt = normalizeReceiptNote(reviewDeposit.receipt_note);
        const dupIds =
          normReceipt.length >= 3
            ? (duplicateReceiptMap.get(normReceipt) ?? []).filter((id) => id !== reviewDeposit.id)
            : [];
        const isPending = reviewDeposit.status === 'pending';
        const isBusy = busyDepositId === reviewDeposit.id;
        const statusStyle = STATUS_STYLE[reviewDeposit.status] ?? STATUS_STYLE.pending;
        const statusLabel = DEPOSIT_STATUS_LABELS[reviewDeposit.status] ?? reviewDeposit.status;

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`مراجعة طلب الشحن ${reviewDeposit.id}`}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-3 sm:p-5 backdrop-blur-sm"
            onClick={(e) => {
              if (e.target === e.currentTarget) setReviewDepositId(null);
            }}
          >
            <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
              {/* Modal Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h4 className="text-base font-bold text-white">
                    مراجعة طلب الشحن{' '}
                    <span className="font-mono tabular-nums text-amber-300">
                      #{reviewDeposit.id}
                    </span>
                  </h4>
                  <span
                    className={`inline-flex items-center whitespace-nowrap rounded-md border px-2.5 py-0.5 text-xs font-semibold ${statusStyle}`}
                  >
                    {statusLabel}
                  </span>
                  {pendingQueueDeposits.length > 0 && reviewPendingIndex !== -1 && (
                    <span className="font-mono tabular-nums text-xs text-slate-400">
                      {reviewPendingIndex + 1} / {pendingQueueDeposits.length} معلق
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {pendingQueueDeposits.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => navigatePending(-1)}
                        aria-label="الطلب المعلق السابق"
                        title="السابق (↑ / K)"
                        className="rounded-lg border border-slate-700 bg-slate-950 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => navigatePending(1)}
                        aria-label="الطلب المعلق التالي"
                        title="التالي (↓ / J)"
                        className="rounded-lg border border-slate-700 bg-slate-950 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    aria-label="إغلاق المراجعة"
                    onClick={() => setReviewDepositId(null)}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Modal Body */}
              <div className="grid flex-1 gap-4 overflow-y-auto p-5 lg:grid-cols-12">
                {/* Receipt Image & Full Note */}
                <div className="space-y-3 lg:col-span-7">
                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-300">صورة الإيصال المرفقة</span>
                      {receiptUrl && (
                        <button
                          type="button"
                          onClick={() => setReceiptZoomed(true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
                        >
                          <ZoomIn className="h-3 w-3" /> تكبير
                        </button>
                      )}
                    </div>

                    {!reviewDeposit.receipt_file_id ? (
                      <div className="flex h-44 items-center justify-center rounded-lg border border-dashed border-slate-800 text-xs text-slate-500">
                        لم يرفق العميل صورة إيصال مع هذا الطلب
                      </div>
                    ) : receiptLoading ? (
                      <div className="flex h-56 items-center justify-center gap-2 rounded-lg border border-slate-800 bg-slate-900/50 text-xs text-slate-400">
                        <RefreshCw className="h-4 w-4 animate-spin" />
                        <span>جاري تحميل صورة الإيصال بشكل آمن...</span>
                      </div>
                    ) : receiptError ? (
                      <div className="flex h-44 flex-col items-center justify-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/5 p-4 text-center text-xs text-rose-300">
                        <AlertTriangle className="h-5 w-5" />
                        <span>{receiptError}</span>
                      </div>
                    ) : receiptUrl ? (
                      <button
                        type="button"
                        onClick={() => setReceiptZoomed(true)}
                        className="block w-full overflow-hidden rounded-lg border border-slate-800 bg-slate-900/40"
                      >
                        <img
                          src={receiptUrl}
                          alt={`إيصال طلب الشحن #${reviewDeposit.id}`}
                          className="max-h-72 w-full object-contain"
                        />
                      </button>
                    ) : null}
                  </div>

                  {/* Full Receipt Text */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-300">
                        بيان الحوالة / نص الإيصال الكامل
                      </span>
                      {reviewDeposit.receipt_note && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText('receipt', reviewDeposit.receipt_note)
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                        >
                          <Copy className="h-3 w-3" />
                          <span>{copiedField === 'receipt' ? 'تم النسخ' : 'نسخ'}</span>
                        </button>
                      )}
                    </div>
                    <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-100">
                      {reviewDeposit.receipt_note || 'لا توجد ملاحظة نصية.'}
                    </div>
                    {dupIds.length > 0 && (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                        <span>
                          تحذير: نفس نص الإيصال أو رقم الحوالة مستخدم في طلبات أخرى:{' '}
                          <span className="font-mono font-bold tabular-nums">
                            #{dupIds.join(', #')}
                          </span>
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Amount, Customer Summary & Decision Controls */}
                <div className="space-y-3 lg:col-span-5">
                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">المبلغ (USD):</span>
                      <div className="flex items-center gap-1.5">
                        <span
                          className="font-mono text-lg font-extrabold tabular-nums text-emerald-400"
                          dir="ltr"
                        >
                          ${formatUsdPrice(reviewDeposit.amount)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText('amount', String(reviewDeposit.amount))
                          }
                          aria-label="نسخ المبلغ"
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {reviewDeposit.original_amount !== undefined &&
                      reviewDeposit.currency_code &&
                      reviewDeposit.currency_code !== 'USD' && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-400">المبلغ بالعملة الأصلية:</span>
                          <span className="font-mono tabular-nums text-slate-200" dir="ltr">
                            {reviewDeposit.original_amount}{' '}
                            {reviewDeposit.currency_symbol || reviewDeposit.currency_code}
                            {reviewDeposit.exchange_rate
                              ? ` (×${reviewDeposit.exchange_rate})`
                              : ''}
                          </span>
                        </div>
                      )}

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">وسيلة الدفع:</span>
                      <span className="font-semibold text-white">{reviewDeposit.method}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">تاريخ الطلب:</span>
                      <span className="font-mono tabular-nums text-slate-300" dir="ltr">
                        {formatOrderDateTime(reviewDeposit.created_at)}
                      </span>
                    </div>
                    {reviewDeposit.reviewed_at && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-400">تاريخ المراجعة:</span>
                        <span className="font-mono tabular-nums text-slate-300" dir="ltr">
                          {formatOrderDateTime(reviewDeposit.reviewed_at)}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Customer Context */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">العميل:</span>
                      <span className="font-bold text-white">
                        {reviewDeposit.user_name ||
                          customer?.first_name ||
                          `مستخدم #${reviewDeposit.user_id}`}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">رقم الحساب:</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono tabular-nums text-slate-200" dir="ltr">
                          #{reviewDeposit.account_id ?? customer?.account_id ?? reviewDeposit.user_id}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(
                              'account',
                              String(
                                reviewDeposit.account_id ??
                                  customer?.account_id ??
                                  reviewDeposit.user_id
                              )
                            )
                          }
                          aria-label="نسخ رقم الحساب"
                          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    {currentBalance !== null && (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-400">الرصيد الحالي:</span>
                          <span className="font-mono tabular-nums text-slate-200" dir="ltr">
                            ${formatUsdPrice(currentBalance)}
                          </span>
                        </div>
                        {isPending && projectedBalance !== null && (
                          <div className="flex items-center justify-between gap-2 border-t border-slate-800 pt-2">
                            <span className="text-slate-400">الرصيد بعد الموافقة:</span>
                            <span
                              className="font-mono font-bold tabular-nums text-emerald-400"
                              dir="ltr"
                            >
                              ${formatUsdPrice(projectedBalance)}
                            </span>
                          </div>
                        )}
                      </>
                    )}
                    <div className="flex items-center justify-between gap-2 border-t border-slate-800 pt-2 text-[11px]">
                      <span className="text-slate-400">سجل الشحن السابق:</span>
                      <span className="font-mono tabular-nums text-slate-300">
                        {stats.approvedCount} مقبول (${formatUsdPrice(stats.approvedTotal)}) ·{' '}
                        {stats.rejectedCount} مرفوض
                      </span>
                    </div>
                  </div>

                  {/* Decision Section */}
                  {isPending ? (
                    <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-3">
                      <div className="space-y-2">
                        <label
                          htmlFor="deposit-rejection-reason"
                          className="block text-xs font-bold text-slate-300"
                        >
                          سبب الرفض (اختياري — يُرسل للعميل في تيليجرام)
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {REJECTION_REASON_PRESETS.map((preset) => {
                            const active = rejectionReasonDraft.trim() === preset;
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => setRejectionReasonDraft(preset)}
                                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                                  active
                                    ? 'border-rose-400 bg-rose-500/20 text-rose-200'
                                    : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white'
                                }`}
                              >
                                {preset}
                              </button>
                            );
                          })}
                        </div>
                        <textarea
                          id="deposit-rejection-reason"
                          rows={2}
                          maxLength={MAX_REJECTION_REASON_LENGTH}
                          value={rejectionReasonDraft}
                          onChange={(e) => setRejectionReasonDraft(e.target.value)}
                          placeholder="اكتب سبباً مخصصاً إن رغبت..."
                          className="w-full resize-none rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-rose-400 focus:outline-none"
                        />
                        <div className="text-left font-mono text-[10px] tabular-nums text-slate-500">
                          {rejectionReasonDraft.length}/{MAX_REJECTION_REASON_LENGTH}
                        </div>
                      </div>

                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleApprove(reviewDeposit.id, true)}
                          className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                        >
                          <Check className="h-4 w-4" />
                          <span>
                            {pendingQueueDeposits.length > 1
                              ? 'موافقة وإيداع والتالي'
                              : 'موافقة وإيداع'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleReject(reviewDeposit.id, rejectionReasonDraft, true)
                          }
                          className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-500/45 bg-rose-500/15 px-4 py-2.5 text-xs font-bold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
                        >
                          <X className="h-4 w-4" />
                          <span>
                            {pendingQueueDeposits.length > 1
                              ? 'رفض مع سبب والتالي'
                              : 'رفض الطلب مع سبب'}
                          </span>
                        </button>
                      </div>

                      <div className="text-center text-[10px] text-slate-500">
                        اختصارات: الأسهم ↑/↓ أو J/K للتنقل · Esc للإغلاق
                      </div>
                    </div>
                  ) : reviewDeposit.status === 'rejected' && reviewDeposit.rejection_reason ? (
                    <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-200 space-y-1">
                      <div className="font-bold text-rose-300">سبب الرفض المسجل:</div>
                      <div className="break-words">{reviewDeposit.rejection_reason}</div>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Fullscreen Receipt Lightbox */}
      {receiptZoomed && receiptUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="عرض مكبر لصورة الإيصال"
          onClick={() => setReceiptZoomed(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/95 p-4"
        >
          <button
            type="button"
            aria-label="إغلاق التكبير"
            onClick={() => setReceiptZoomed(false)}
            className="absolute left-4 top-4 rounded-xl border border-slate-700 bg-slate-900 p-2 text-slate-200 hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={receiptUrl}
            alt="صورة الإيصال بالحجم الكامل"
            className="max-h-[92vh] max-w-[94vw] rounded-xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
