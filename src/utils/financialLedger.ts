import { formatUsdPrice, roundUsdPrecision } from '../../shared/currencies';
import type {
  DepositRecord,
  WalletTransactionRecord,
  WalletTransactionStatus,
  WalletTransactionType,
} from '../types';
import { escapeCsvCell, formatOrderDateTime } from './orderExport';

export type FinancialDatePreset = 'all' | 'today' | '7d' | '30d' | 'custom';

export interface FinancialFilterCriteria {
  search: string;
  type: 'all' | WalletTransactionType;
  status: 'all' | WalletTransactionStatus;
  direction: 'all' | 'credit' | 'debit';
  datePreset: FinancialDatePreset;
  dateFrom: string;
  dateTo: string;
}

export const DEFAULT_FINANCIAL_FILTERS: FinancialFilterCriteria = {
  search: '',
  type: 'all',
  status: 'all',
  direction: 'all',
  datePreset: 'all',
  dateFrom: '',
  dateTo: '',
};

export const WALLET_TX_TYPE_LABELS: Record<WalletTransactionType, string> = {
  deposit: 'شحن محفظة',
  order_debit: 'خصم طلب خدمة',
  order_refund: 'استرداد مبلغ طلب',
  admin_adjustment: 'تعديل رصيد إداري',
  referral_bonus: 'مكافأة إحالة',
};

export const WALLET_TX_STATUS_LABELS: Record<WalletTransactionStatus, string> = {
  pending: 'قيد المراجعة',
  approved: 'مقبول ومضاف',
  rejected: 'مرفوض',
  completed: 'مكتمل',
};

export interface FinancialLedgerSummary {
  count: number;
  totalCreditsUsd: number;
  totalDebitsUsd: number;
  netFlowUsd: number;
  approvedDepositsUsd: number;
  pendingDepositsUsd: number;
  refundsUsd: number;
  pendingCount: number;
  approvedCount: number;
  rejectedCount: number;
  completedCount: number;
}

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

function resolveDateBounds(
  criteria: Pick<FinancialFilterCriteria, 'datePreset' | 'dateFrom' | 'dateTo'>,
  now: Date
): { minTime: number | null; maxTime: number | null } {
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

  return { minTime, maxTime };
}

export function countActiveFinancialFilters(criteria: FinancialFilterCriteria): number {
  let count = 0;
  if (criteria.search.trim()) count += 1;
  if (criteria.type !== 'all') count += 1;
  if (criteria.status !== 'all') count += 1;
  if (criteria.direction !== 'all') count += 1;
  if (criteria.datePreset !== 'all') {
    if (criteria.datePreset !== 'custom' || criteria.dateFrom || criteria.dateTo) {
      count += 1;
    }
  }
  return count;
}

export function filterWalletTransactions(
  records: WalletTransactionRecord[],
  criteria: FinancialFilterCriteria,
  now = new Date()
): WalletTransactionRecord[] {
  const q = criteria.search.trim().toLowerCase();
  const { minTime, maxTime } = resolveDateBounds(criteria, now);

  return records.filter((tx) => {
    if (criteria.type !== 'all' && tx.type !== criteria.type) return false;
    if (criteria.status !== 'all' && tx.status !== criteria.status) return false;
    if (criteria.direction !== 'all' && tx.direction !== criteria.direction) return false;

    if (minTime !== null || maxTime !== null) {
      const ts = Date.parse(tx.created_at);
      if (Number.isNaN(ts)) return false;
      if (minTime !== null && ts < minTime) return false;
      if (maxTime !== null && ts > maxTime) return false;
    }

    if (!q) return true;

    return (
      String(tx.id).includes(q) ||
      String(tx.user_id).includes(q) ||
      String(tx.account_id ?? tx.user_id).includes(q) ||
      (tx.reference_id != null && String(tx.reference_id).includes(q)) ||
      (tx.user_name ?? '').toLowerCase().includes(q) ||
      tx.method_or_source.toLowerCase().includes(q) ||
      (tx.note ?? '').toLowerCase().includes(q) ||
      (tx.currency_code ?? '').toLowerCase().includes(q)
    );
  });
}

export function filterDepositRequests(
  deposits: DepositRecord[],
  criteria: Pick<FinancialFilterCriteria, 'search' | 'status' | 'datePreset' | 'dateFrom' | 'dateTo'>,
  now = new Date()
): DepositRecord[] {
  const q = criteria.search.trim().toLowerCase();
  const { minTime, maxTime } = resolveDateBounds(criteria, now);

  return deposits.filter((dep) => {
    if (
      criteria.status !== 'all' &&
      criteria.status !== 'completed' &&
      dep.status !== criteria.status
    ) {
      return false;
    }
    if (criteria.status === 'completed' && dep.status !== 'approved') {
      return false;
    }

    if (minTime !== null || maxTime !== null) {
      const ts = Date.parse(dep.created_at);
      if (Number.isNaN(ts)) return false;
      if (minTime !== null && ts < minTime) return false;
      if (maxTime !== null && ts > maxTime) return false;
    }

    if (!q) return true;

    return (
      String(dep.id).includes(q) ||
      String(dep.user_id).includes(q) ||
      String(dep.account_id ?? dep.user_id).includes(q) ||
      (dep.user_name ?? '').toLowerCase().includes(q) ||
      dep.method.toLowerCase().includes(q) ||
      dep.receipt_note.toLowerCase().includes(q) ||
      (dep.currency_code ?? '').toLowerCase().includes(q)
    );
  });
}

export function summarizeFinancialLedger(
  records: WalletTransactionRecord[]
): FinancialLedgerSummary {
  let totalCreditsUsd = 0;
  let totalDebitsUsd = 0;
  let approvedDepositsUsd = 0;
  let pendingDepositsUsd = 0;
  let refundsUsd = 0;
  let pendingCount = 0;
  let approvedCount = 0;
  let rejectedCount = 0;
  let completedCount = 0;

  for (const tx of records) {
    if (tx.status === 'pending') pendingCount += 1;
    else if (tx.status === 'approved') approvedCount += 1;
    else if (tx.status === 'rejected') rejectedCount += 1;
    else if (tx.status === 'completed') completedCount += 1;

    if (tx.type === 'deposit') {
      if (tx.status === 'approved') {
        approvedDepositsUsd += tx.amount;
        totalCreditsUsd += tx.amount;
      } else if (tx.status === 'pending') {
        pendingDepositsUsd += tx.amount;
      }
      continue;
    }

    if (tx.status === 'rejected') continue;

    if (tx.direction === 'credit') {
      totalCreditsUsd += tx.amount;
      if (tx.type === 'order_refund') {
        refundsUsd += tx.amount;
      }
    } else {
      totalDebitsUsd += tx.amount;
    }
  }

  return {
    count: records.length,
    totalCreditsUsd: roundUsdPrecision(totalCreditsUsd),
    totalDebitsUsd: roundUsdPrecision(totalDebitsUsd),
    netFlowUsd: roundUsdPrecision(totalCreditsUsd - totalDebitsUsd),
    approvedDepositsUsd: roundUsdPrecision(approvedDepositsUsd),
    pendingDepositsUsd: roundUsdPrecision(pendingDepositsUsd),
    refundsUsd: roundUsdPrecision(refundsUsd),
    pendingCount,
    approvedCount,
    rejectedCount,
    completedCount,
  };
}

export function buildFinancialLedgerCsv(records: WalletTransactionRecord[]): string {
  const headers = [
    'رقم العملية',
    'التاريخ والوقت',
    'المستخدم',
    'معرّف الحساب',
    'نوع العملية',
    'الحركة',
    'المبلغ (USD)',
    'الرصيد بعد العملية (USD)',
    'الحالة',
    'المصدر / وسيلة الدفع',
    'رقم المرجع',
    'العملة الأصلية',
    'الملاحظات',
  ];

  const rows = records.map((tx) => {
    const typeLabel = WALLET_TX_TYPE_LABELS[tx.type] ?? tx.type;
    const statusLabel = WALLET_TX_STATUS_LABELS[tx.status] ?? tx.status;
    const directionLabel = tx.direction === 'credit' ? 'إضافة (+)' : 'خصم (-)';
    const signedAmount =
      tx.direction === 'credit'
        ? `+${formatUsdPrice(tx.amount)}`
        : `-${formatUsdPrice(tx.amount)}`;
    const originalCurrency =
      tx.original_amount !== undefined && tx.currency_code
        ? `${tx.original_amount} ${tx.currency_code}`
        : '';

    return [
      tx.id,
      formatOrderDateTime(tx.created_at),
      tx.user_name || `مستخدم #${tx.user_id}`,
      tx.account_id ?? tx.user_id,
      typeLabel,
      directionLabel,
      signedAmount,
      tx.balance_after !== undefined && tx.balance_after !== null
        ? formatUsdPrice(tx.balance_after)
        : '',
      statusLabel,
      tx.method_or_source,
      tx.reference_id ?? '',
      originalCurrency,
      tx.note ?? '',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return `\uFEFF${[headers.map(escapeCsvCell).join(','), ...rows].join('\r\n')}`;
}

export function getFinancialLedgerCsvFilename(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `numberservibot-financial-ledger-${y}-${m}-${d}.csv`;
}
