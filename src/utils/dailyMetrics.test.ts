import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDailyPerformanceSeries, summarizeDailyMetrics } from './dailyMetrics';

test('buildDailyPerformanceSeries creates exact 30 consecutive days with zero-filled gaps', () => {
  const ref = new Date('2026-11-29T18:00:00.000Z');
  const series = buildDailyPerformanceSeries([], 30, ref);

  assert.equal(series.length, 30);
  assert.equal(series[0].date, '2026-10-31');
  assert.equal(series[29].date, '2026-11-29');
  assert.equal(series.every((p) => p.orders === 0 && p.revenue === 0), true);
});

test('buildDailyPerformanceSeries aggregates same-day orders, excludes cancelled and out-of-range orders', () => {
  const ref = new Date('2026-11-29T15:00:00.000Z');
  const orders = [
    { cost: 2.5, status: 'completed' as const, created_at: '2026-11-29T09:00:00.000Z' },
    { cost: 4.25, status: 'processing' as const, created_at: '2026-11-29T12:30:00.000Z' },
    { cost: 9.0, status: 'cancelled' as const, created_at: '2026-11-29T14:00:00.000Z' },
    { cost: 1.75, status: 'completed' as const, created_at: '2026-11-20T10:00:00.000Z' },
    // Older than 30 days (before 2026-10-31)
    { cost: 50.0, status: 'completed' as const, created_at: '2026-10-01T10:00:00.000Z' },
  ];

  const series = buildDailyPerformanceSeries(orders, 30, ref);
  const today = series[series.length - 1];
  const nov20 = series.find((p) => p.date === '2026-11-20');

  assert.equal(today.orders, 2);
  assert.equal(today.revenue, 6.75);
  assert.equal(today.cancelledOrders, 1);

  assert.ok(nov20);
  assert.equal(nov20.orders, 1);
  assert.equal(nov20.revenue, 1.75);

  const summary = summarizeDailyMetrics(series);
  assert.equal(summary.totalOrders, 3);
  assert.equal(summary.totalRevenue, 8.5);
  assert.equal(summary.peakDay?.date, '2026-11-29');
  assert.equal(summary.peakDay?.revenue, 6.75);
});

test('summarizeDailyMetrics computes positive growth trend and handles empty series safely', () => {
  const emptySummary = summarizeDailyMetrics([]);
  assert.equal(emptySummary.totalOrders, 0);
  assert.equal(emptySummary.peakDay, null);
  assert.equal(emptySummary.trendPct, null);

  const ref = new Date('2026-11-29T12:00:00.000Z');
  const orders = [
    // First half (10 days ago)
    { cost: 10, status: 'completed' as const, created_at: '2026-11-19T10:00:00.000Z' },
    // Second half (2 days ago)
    { cost: 15, status: 'completed' as const, created_at: '2026-11-27T10:00:00.000Z' },
  ];
  const series = buildDailyPerformanceSeries(orders, 14, ref);
  const summary = summarizeDailyMetrics(series);

  assert.equal(summary.totalOrders, 2);
  assert.equal(summary.totalRevenue, 25);
  assert.equal(summary.trendPct, 50);
});
