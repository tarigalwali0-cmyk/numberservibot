import test from 'node:test';
import assert from 'node:assert/strict';
import type { OrderRecord } from '../types';
import {
  buildOrdersCsv,
  countActiveOrderFilters,
  DEFAULT_ORDER_FILTERS,
  escapeCsvCell,
  filterAdminOrders,
  getOrdersCsvFilename,
  summarizeFilteredOrders,
} from './orderExport';

const NOW = new Date('2026-11-30T15:00:00.000Z');

const SAMPLE_ORDERS: OrderRecord[] = [
  {
    id: 101,
    user_id: 1001,
    user_name: 'المشرف العام',
    user_account_id: 1001,
    service_id: 1,
    service_name: 'رقم واتساب أمريكي',
    api_type: 'sms',
    target_link: '+12025550199',
    phone_number: '+12025550199',
    activation_id: 'ACT_991',
    sms_code: '482910',
    quantity: 1,
    cost: 0.75,
    status: 'completed',
    channel_notified: true,
    created_at: '2026-11-30T10:15:00.000Z',
  },
  {
    id: 102,
    user_id: 1002,
    user_name: 'أحمد محمد',
    user_account_id: 1002,
    service_id: 5,
    service_name: 'متابعين إنستغرام مكس',
    api_type: 'smm',
    target_link: 'https://instagram.com/demo',
    external_order_id: 'JAP_5521',
    quantity: 500,
    cost: 4.0,
    status: 'processing',
    channel_notified: false,
    created_at: '2026-11-26T12:00:00.000Z',
  },
  {
    id: 103,
    user_id: 1002,
    user_name: 'أحمد محمد',
    user_account_id: 1002,
    service_id: 10,
    service_name: 'شحن 325 شدة ببجي, VIP',
    api_type: 'manual',
    target_link: '5192837465',
    quantity: 1,
    cost: 4.8,
    status: 'cancelled',
    channel_notified: false,
    created_at: '2026-10-15T09:30:00.000Z',
  },
];

test('filterAdminOrders filters accurately by status, provider, date preset, custom range, and search', () => {
  assert.equal(filterAdminOrders(SAMPLE_ORDERS, DEFAULT_ORDER_FILTERS, NOW).length, 3);

  // Filter by provider = sms (Hero-SMS)
  const smsOnly = filterAdminOrders(SAMPLE_ORDERS, { ...DEFAULT_ORDER_FILTERS, provider: 'sms' }, NOW);
  assert.deepEqual(
    smsOnly.map((o) => o.id),
    [101]
  );

  // Filter by provider = smm + status = processing
  const smmProcessing = filterAdminOrders(
    SAMPLE_ORDERS,
    { ...DEFAULT_ORDER_FILTERS, provider: 'smm', status: 'processing' },
    NOW
  );
  assert.deepEqual(
    smmProcessing.map((o) => o.id),
    [102]
  );

  // Filter by date preset = today
  const todayOnly = filterAdminOrders(SAMPLE_ORDERS, { ...DEFAULT_ORDER_FILTERS, datePreset: 'today' }, NOW);
  assert.deepEqual(
    todayOnly.map((o) => o.id),
    [101]
  );

  // Filter by date preset = 7d
  const last7d = filterAdminOrders(SAMPLE_ORDERS, { ...DEFAULT_ORDER_FILTERS, datePreset: '7d' }, NOW);
  assert.deepEqual(
    last7d.map((o) => o.id),
    [101, 102]
  );

  // Filter by custom date range covering October order only
  const octOnly = filterAdminOrders(
    SAMPLE_ORDERS,
    {
      ...DEFAULT_ORDER_FILTERS,
      datePreset: 'custom',
      dateFrom: '2026-10-01',
      dateTo: '2026-10-31',
    },
    NOW
  );
  assert.deepEqual(
    octOnly.map((o) => o.id),
    [103]
  );

  // Search by external reference or phone number
  const byRef = filterAdminOrders(SAMPLE_ORDERS, { ...DEFAULT_ORDER_FILTERS, search: 'JAP_5521' }, NOW);
  assert.deepEqual(
    byRef.map((o) => o.id),
    [102]
  );
});

test('summarizeFilteredOrders excludes cancelled orders from revenue and counts active filters', () => {
  const summary = summarizeFilteredOrders(SAMPLE_ORDERS);
  assert.equal(summary.count, 3);
  assert.equal(summary.totalRevenue, 4.75);
  assert.equal(summary.completedCount, 1);
  assert.equal(summary.activeCount, 1);
  assert.equal(summary.cancelledCount, 1);

  assert.equal(countActiveOrderFilters(DEFAULT_ORDER_FILTERS), 0);
  assert.equal(
    countActiveOrderFilters({
      ...DEFAULT_ORDER_FILTERS,
      status: 'completed',
      provider: 'sms',
      datePreset: '7d',
      search: 'واتساب',
    }),
    4
  );
});

test('buildOrdersCsv generates UTF-8 BOM CSV with RFC 4180 escaping and formula-injection safety', () => {
  assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvCell('+12025550199'), '+12025550199');
  assert.equal(escapeCsvCell('شحن, "VIP"'), '"شحن, ""VIP"""');

  const csv = buildOrdersCsv(SAMPLE_ORDERS);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM for Arabic Excel compatibility');
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^رقم الطلب,التاريخ والوقت,اسم المستخدم/);
  assert.ok(lines[1].includes('Hero-SMS (أرقام)'));
  assert.ok(lines[1].includes('+12025550199'));
  assert.ok(lines[1].includes('482910'));
  assert.ok(lines[2].includes('JustAnotherPanel (SMM)'));
  assert.ok(lines[3].includes('"شحن 325 شدة ببجي, VIP"'));

  assert.equal(getOrdersCsvFilename(NOW), 'numberservibot-orders-2026-11-30.csv');
});
