import test from 'node:test';
import assert from 'node:assert/strict';
import type { DepositRecord, WalletTransactionRecord } from '../types.ts';
import {
  buildFinancialLedgerCsv,
  countActiveFinancialFilters,
  DEFAULT_FINANCIAL_FILTERS,
  filterDepositRequests,
  filterWalletTransactions,
  summarizeFinancialLedger,
} from './financialLedger.ts';

const NOW = new Date('2026-12-17T16:00:00.000Z');

const SAMPLE_TXS: WalletTransactionRecord[] = [
  {
    id: 1,
    user_id: 501,
    user_name: 'أحمد',
    account_id: 1001,
    type: 'deposit',
    direction: 'credit',
    amount: 25,
    balance_after: 25,
    status: 'approved',
    method_or_source: 'بنك الكريمي (USD)',
    reference_type: 'deposit',
    reference_id: 11,
    note: 'حوالة 99123',
    created_at: '2026-12-17T10:00:00.000Z',
  },
  {
    id: 2,
    user_id: 501,
    user_name: 'أحمد',
    account_id: 1001,
    type: 'order_debit',
    direction: 'debit',
    amount: 2.5,
    balance_after: 22.5,
    status: 'completed',
    method_or_source: 'رقم واتساب (+1)',
    reference_type: 'order',
    reference_id: 101,
    note: '+12025550199',
    created_at: '2026-12-17T12:30:00.000Z',
  },
  {
    id: 3,
    user_id: 502,
    user_name: 'سارة',
    account_id: 1002,
    type: 'deposit',
    direction: 'credit',
    amount: 15,
    balance_after: 0,
    status: 'pending',
    method_or_source: 'Binance USDT',
    reference_type: 'deposit',
    reference_id: 12,
    note: 'TXID-8841',
    created_at: '2026-12-14T09:00:00.000Z',
  },
  {
    id: 4,
    user_id: 503,
    user_name: 'خالد',
    account_id: 1003,
    type: 'deposit',
    direction: 'credit',
    amount: 40,
    balance_after: 0,
    status: 'rejected',
    method_or_source: 'حوالة محلية',
    reference_type: 'deposit',
    reference_id: 13,
    note: 'إيصال غير مطابق',
    created_at: '2026-11-05T08:00:00.000Z',
  },
  {
    id: 5,
    user_id: 501,
    user_name: 'أحمد',
    account_id: 1001,
    type: 'order_refund',
    direction: 'credit',
    amount: 2.5,
    balance_after: 25,
    status: 'completed',
    method_or_source: 'استرداد تلقائي',
    reference_type: 'order',
    reference_id: 101,
    note: 'إلغاء رقم',
    created_at: '2026-12-17T13:00:00.000Z',
  },
];

const SAMPLE_DEPOSITS: DepositRecord[] = [
  {
    id: 11,
    user_id: 501,
    user_name: 'أحمد',
    account_id: 1001,
    method: 'بنك الكريمي (USD)',
    amount: 25,
    receipt_note: 'حوالة 99123',
    receipt_file_id: 'web',
    status: 'approved',
    created_at: '2026-12-17T10:00:00.000Z',
  },
  {
    id: 12,
    user_id: 502,
    user_name: 'سارة',
    account_id: 1002,
    method: 'Binance USDT',
    amount: 15,
    receipt_note: 'TXID-8841',
    receipt_file_id: 'web',
    status: 'pending',
    created_at: '2026-12-14T09:00:00.000Z',
  },
  {
    id: 13,
    user_id: 503,
    user_name: 'خالد',
    account_id: 1003,
    method: 'حوالة محلية',
    amount: 40,
    receipt_note: 'إيصال غير مطابق',
    receipt_file_id: 'web',
    status: 'rejected',
    created_at: '2026-11-05T08:00:00.000Z',
  },
];

test('filterWalletTransactions filters accurately by status, type, direction, date preset, custom range, and search', () => {
  const pending = filterWalletTransactions(
    SAMPLE_TXS,
    { ...DEFAULT_FINANCIAL_FILTERS, status: 'pending' },
    NOW
  );
  assert.deepEqual(
    pending.map((t) => t.id),
    [3]
  );

  const todayDebits = filterWalletTransactions(
    SAMPLE_TXS,
    { ...DEFAULT_FINANCIAL_FILTERS, direction: 'debit', datePreset: 'today' },
    NOW
  );
  assert.deepEqual(
    todayDebits.map((t) => t.id),
    [2]
  );

  const last7Days = filterWalletTransactions(
    SAMPLE_TXS,
    { ...DEFAULT_FINANCIAL_FILTERS, datePreset: '7d' },
    NOW
  );
  assert.deepEqual(
    last7Days.map((t) => t.id),
    [1, 2, 3, 5]
  );

  const customNovember = filterWalletTransactions(
    SAMPLE_TXS,
    {
      ...DEFAULT_FINANCIAL_FILTERS,
      datePreset: 'custom',
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
    },
    NOW
  );
  assert.deepEqual(
    customNovember.map((t) => t.id),
    [4]
  );

  const searchTx = filterWalletTransactions(
    SAMPLE_TXS,
    { ...DEFAULT_FINANCIAL_FILTERS, search: 'txid-8841' },
    NOW
  );
  assert.deepEqual(
    searchTx.map((t) => t.id),
    [3]
  );
});

test('filterDepositRequests filters wallet top-ups by status and date range', () => {
  const pending = filterDepositRequests(
    SAMPLE_DEPOSITS,
    {
      search: '',
      status: 'pending',
      datePreset: '7d',
      dateFrom: '',
      dateTo: '',
    },
    NOW
  );
  assert.deepEqual(
    pending.map((d) => d.id),
    [12]
  );

  const approvedToday = filterDepositRequests(
    SAMPLE_DEPOSITS,
    {
      search: '',
      status: 'approved',
      datePreset: 'today',
      dateFrom: '',
      dateTo: '',
    },
    NOW
  );
  assert.deepEqual(
    approvedToday.map((d) => d.id),
    [11]
  );
});

test('summarizeFinancialLedger excludes pending and rejected deposits from realized credits', () => {
  const summary = summarizeFinancialLedger(SAMPLE_TXS);
  assert.equal(summary.count, 5);
  assert.equal(summary.approvedDepositsUsd, 25);
  assert.equal(summary.pendingDepositsUsd, 15);
  assert.equal(summary.refundsUsd, 2.5);
  assert.equal(summary.totalCreditsUsd, 27.5);
  assert.equal(summary.totalDebitsUsd, 2.5);
  assert.equal(summary.netFlowUsd, 25);
  assert.equal(summary.pendingCount, 1);
  assert.equal(summary.approvedCount, 1);
  assert.equal(summary.rejectedCount, 1);
  assert.equal(summary.completedCount, 2);
});

test('countActiveFinancialFilters and buildFinancialLedgerCsv format accurately', () => {
  assert.equal(countActiveFinancialFilters(DEFAULT_FINANCIAL_FILTERS), 0);
  assert.equal(
    countActiveFinancialFilters({
      ...DEFAULT_FINANCIAL_FILTERS,
      status: 'approved',
      datePreset: '30d',
      search: 'أحمد',
    }),
    3
  );

  const csv = buildFinancialLedgerCsv(SAMPLE_TXS.slice(0, 2));
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('شحن محفظة'));
  assert.ok(csv.includes('بنك الكريمي (USD)'));
  assert.ok(csv.includes('+25.00'));
  assert.ok(csv.includes('-2.50'));
});
