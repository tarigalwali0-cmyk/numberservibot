import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTelegramProgressBar,
  computeSmmTrackingSummary,
  mapProviderStatusToArabic,
} from './smmTracking.ts';

test('computeSmmTrackingSummary calculates delivered, remains, percentage, and expected current count', () => {
  const summary = computeSmmTrackingSummary({
    quantity: 1000,
    startCount: '1500',
    remains: '400',
    providerStatus: 'In progress',
    fallbackOrderStatus: 'processing',
  });

  assert.equal(summary.quantity, 1000);
  assert.equal(summary.startCountNum, 1500);
  assert.equal(summary.startCountText, '1,500');
  assert.equal(summary.remainsCount, 400);
  assert.equal(summary.remainsText, '400');
  assert.equal(summary.deliveredCount, 600);
  assert.equal(summary.currentCount, 2100);
  assert.equal(summary.progressPct, 60);
  assert.equal(summary.statusLabelAr, 'جاري التنفيذ');
  assert.equal(summary.mappedOrderStatus, 'processing');
});

test('computeSmmTrackingSummary falls back to 100% delivered when status is Completed without remains', () => {
  const summary = computeSmmTrackingSummary({
    quantity: 500,
    startCount: '2,000',
    remains: null,
    providerStatus: 'Completed',
    fallbackOrderStatus: 'processing',
  });

  assert.equal(summary.deliveredCount, 500);
  assert.equal(summary.remainsCount, 0);
  assert.equal(summary.remainsText, '0');
  assert.equal(summary.currentCount, 2500);
  assert.equal(summary.progressPct, 100);
  assert.equal(summary.statusLabelAr, 'مكتمل بالكامل');
  assert.equal(summary.mappedOrderStatus, 'completed');
});

test('computeSmmTrackingSummary handles Partial status and clamps out-of-range remains', () => {
  const partialSummary = computeSmmTrackingSummary({
    quantity: 1000,
    startCount: 100,
    remains: 250,
    providerStatus: 'Partial',
  });

  assert.equal(partialSummary.deliveredCount, 750);
  assert.equal(partialSummary.progressPct, 75);
  assert.equal(partialSummary.statusLabelAr, 'مكتمل جزئياً');
  assert.equal(partialSummary.mappedOrderStatus, 'completed');

  const overRemains = computeSmmTrackingSummary({
    quantity: 200,
    startCount: 'not-a-number',
    remains: 500,
    providerStatus: 'Pending',
  });

  assert.equal(overRemains.remainsCount, 200);
  assert.equal(overRemains.deliveredCount, 0);
  assert.equal(overRemains.progressPct, 0);
  assert.equal(overRemains.startCountNum, null);
  assert.equal(overRemains.currentCount, null);
  assert.equal(overRemains.mappedOrderStatus, 'pending');
});

test('mapProviderStatusToArabic & buildTelegramProgressBar handle edge cases cleanly', () => {
  const cancelled = mapProviderStatusToArabic('Canceled', 'processing');
  assert.equal(cancelled.statusLabelAr, 'ملغي ومسترد');
  assert.equal(cancelled.mappedOrderStatus, 'cancelled');

  const barZero = buildTelegramProgressBar(-10, 5);
  assert.equal(barZero, '⬜⬜⬜⬜⬜ 0%');

  const barFull = buildTelegramProgressBar(120, 5);
  assert.equal(barFull, '🟩🟩🟩🟩🟩 100%');

  const barMid = buildTelegramProgressBar(60, 10);
  assert.equal(barMid, '🟩🟩🟩🟩🟩🟩⬜⬜⬜⬜ 60%');
});
