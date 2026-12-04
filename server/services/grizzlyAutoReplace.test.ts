import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db.ts';
import {
  computeCooldownRemainingSeconds,
  evaluateAutoReplaceTrigger,
  evaluateDeferredCancelJob,
  isPreviouslyRejectedPhone,
  normalizeReplacementPolicy,
  parseSmsCallbackOrderId,
  updateSmsReplacementPolicy,
} from './grizzlyAutoReplace.ts';
import {
  replaceHeroSmsOrderNumber,
  runAutoReplaceWatchdogSweep,
  runDeferredCancelBackgroundWorker,
} from './smsOrderActions.ts';

test('normalizeReplacementPolicy clamps timeoutSec and maxFreeReplacements safely', () => {
  const clampedLow = normalizeReplacementPolicy({
    autoReplaceTimeoutSec: 5,
    maxFreeReplacements: 0,
  });
  assert.equal(clampedLow.autoReplaceTimeoutSec, 30);
  assert.equal(clampedLow.maxFreeReplacements, 1);

  const clampedHigh = normalizeReplacementPolicy({
    autoReplaceTimeoutSec: 9999,
    maxFreeReplacements: 50,
  });
  assert.equal(clampedHigh.autoReplaceTimeoutSec, 600);
  assert.equal(clampedHigh.maxFreeReplacements, 10);
});

test('parseSmsCallbackOrderId supports both single-segment and legacy two-segment callbacks', () => {
  assert.deepEqual(parseSmsCallbackOrderId('42'), { orderId: 42 });
  assert.deepEqual(parseSmsCallbackOrderId('ACT7788_42'), {
    orderId: 42,
    activationHint: 'ACT7788',
  });
  assert.deepEqual(parseSmsCallbackOrderId('SIM_100_88'), {
    orderId: 88,
    activationHint: 'SIM_100',
  });
});

test('evaluateAutoReplaceTrigger handles pending banned queue, timeout trigger, and cap', () => {
  const policy = normalizeReplacementPolicy({
    autoReplaceEnabled: true,
    autoReplaceTimeoutSec: 120,
    maxFreeReplacements: 3,
  });
  const now = Date.parse('2026-12-03T12:05:00.000Z');

  // 30s elapsed, not queued -> should NOT run yet
  const freshOrder = {
    api_type: 'sms' as const,
    status: 'processing' as const,
    sms_code: null,
    activation_id: 'GRZ1',
    replace_count: 0,
    last_number_assigned_at: '2026-12-03T12:04:30.000Z',
    created_at: '2026-12-03T12:04:30.000Z',
    pending_auto_replace: false,
    auto_replace_reason: null,
  };
  const d1 = evaluateAutoReplaceTrigger(freshOrder, policy, now);
  assert.equal(d1.shouldRun, false);
  assert.equal(d1.remainingSeconds, 90);

  // 130s elapsed -> timeout_no_code triggers!
  const timedOutOrder = {
    ...freshOrder,
    last_number_assigned_at: '2026-12-03T12:02:50.000Z',
  };
  const d2 = evaluateAutoReplaceTrigger(timedOutOrder, policy, now);
  assert.equal(d2.shouldRun, true);
  assert.equal(d2.reason, 'no_code');

  // Queued banned order after cooldown -> triggers as banned
  const queuedOrder = {
    ...timedOutOrder,
    pending_auto_replace: true,
    auto_replace_reason: 'banned' as const,
  };
  const d3 = evaluateAutoReplaceTrigger(queuedOrder, policy, now);
  assert.equal(d3.shouldRun, true);
  assert.equal(d3.reason, 'banned');

  // Max replacements reached -> blocked
  const cappedOrder = {
    ...timedOutOrder,
    replace_count: 3,
  };
  const d4 = evaluateAutoReplaceTrigger(cappedOrder, policy, now);
  assert.equal(d4.shouldRun, false);
  assert.equal(d4.limitReached, true);

  assert.equal(
    computeCooldownRemainingSeconds('2026-12-03T12:04:00.000Z', 120, now),
    60
  );
  assert.equal(isPreviouslyRejectedPhone('+966501112222', ['966501112222']), true);
});

test('GrizzlySMS zero-fee replacement cancels via status=8 first, skips duplicate banned numbers, and charges $0 extra', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-key';
  updateSmsReplacementPolicy({
    autoReplaceEnabled: true,
    autoReplaceTimeoutSec: 120,
    maxFreeReplacements: 5,
    avoidDuplicateNumbers: true,
    queueEarlyCancelAutoRetry: true,
  });

  try {
    const userId = 500100200;
    const balanceBeforeOrder = db.getUser(userId)!.balance;
    const order = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp Saudi Arabia (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+966500001111',
      quantity: 1,
      cost: 1.5,
      activationId: 'GRZ100',
      phoneNumber: '+966500001111',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order);
    const balanceAfterOrder = db.getUser(userId)!.balance;
    assert.equal(balanceAfterOrder, Number((balanceBeforeOrder - 1.5).toFixed(2)));

    // Unauthorized user cannot replace someone else's order
    const unauthRes = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'banned',
      requestingUserId: 999888777,
      isAdmin: false,
    });
    assert.equal(unauthRes.status, 'error');

    // Mock GrizzlySMS API:
    // 1) getStatus(GRZ100) -> STATUS_WAIT_CODE
    // 2) setStatus(GRZ100, 8) -> ACCESS_CANCEL
    // 3) getNumber -> returns duplicate banned phone 966500001111 (GRZ101)
    // 4) setStatus(GRZ101, 8) -> ACCESS_CANCEL (duplicate rejected automatically!)
    // 5) getNumber -> returns fresh phone 966509998888 (GRZ102)
    const calls: string[] = [];
    let getNumberCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const action = url.searchParams.get('action') ?? '';
      const id = url.searchParams.get('id') ?? '';
      const status = url.searchParams.get('status') ?? '';
      calls.push(`${action}:${id}:${status}`);

      if (action === 'getStatus') {
        return new Response('STATUS_WAIT_CODE', { status: 200 });
      }
      if (action === 'setStatus' && status === '8') {
        return new Response('ACCESS_CANCEL', { status: 200 });
      }
      if (action === 'getNumber') {
        getNumberCalls += 1;
        if (getNumberCalls === 1) {
          return new Response('ACCESS_NUMBER:GRZ101:966500001111', { status: 200 });
        }
        return new Response('ACCESS_NUMBER:GRZ102:966509998888', { status: 200 });
      }
      return new Response('BAD_ACTION', { status: 400 });
    };

    const result = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'banned',
      requestingUserId: userId,
      isAdmin: false,
      fetchImpl: mockFetch,
    });

    assert.equal(result.status, 'replaced');
    assert.equal(result.newActivationId, 'GRZ102');
    assert.equal(result.newPhone, '+966509998888');
    assert.equal(result.replaceCount, 1);
    assert.equal(db.getUser(userId)!.balance, balanceAfterOrder); // $0 extra deducted!
    assert.deepEqual(calls, [
      'getStatus:GRZ100:',
      'setStatus:GRZ100:8',
      'getNumber::',
      'setStatus:GRZ101:8',
      'getNumber::',
    ]);
    assert.deepEqual(db.getOrderById(order.id)?.replaced_phones, ['+966500001111']);
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('GrizzlySMS strict mode (instantSwapWithBackgroundCancel=false) queues EARLY_CANCEL_DENIED without double-booking', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-key';
  updateSmsReplacementPolicy({
    instantSwapWithBackgroundCancel: false,
    queueEarlyCancelAutoRetry: true,
  });

  try {
    const userId = 500100200;
    const order = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp Saudi Arabia (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+966501234567',
      quantity: 1,
      cost: 1.5,
      activationId: 'GRZ200',
      phoneNumber: '+966501234567',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order);
    const balanceBefore = db.getUser(userId)!.balance;

    let getNumberCalledDuringEarlyCancel = false;
    const earlyCancelFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const action = url.searchParams.get('action') ?? '';
      if (action === 'getStatus') return new Response('STATUS_WAIT_CODE', { status: 200 });
      if (action === 'setStatus') return new Response('EARLY_CANCEL_DENIED', { status: 200 });
      if (action === 'getNumber') {
        getNumberCalledDuringEarlyCancel = true;
        return new Response('ACCESS_NUMBER:GRZ999:966500000000', { status: 200 });
      }
      return new Response('ERR', { status: 400 });
    };

    const res = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'banned',
      queueIfEarlyCancel: true,
      fetchImpl: earlyCancelFetch,
    });

    assert.equal(res.status, 'queued_for_auto_replace');
    assert.equal(getNumberCalledDuringEarlyCancel, false); // ZERO double-booking in strict mode!
    assert.equal(db.getOrderById(order.id)?.pending_auto_replace, true);
    assert.equal(db.getUser(userId)!.balance, balanceBefore);

    // Now simulate 130 seconds passing -> watchdog automatically cancels via status=8 and books fresh number!
    const futureNow = Date.now() + 130_000;
    const readyFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const action = url.searchParams.get('action') ?? '';
      if (action === 'getStatus') return new Response('STATUS_WAIT_CODE', { status: 200 });
      if (action === 'setStatus') return new Response('ACCESS_CANCEL', { status: 200 });
      if (action === 'getNumber') return new Response('ACCESS_NUMBER:GRZ201:966507777777', { status: 200 });
      return new Response('ERR', { status: 400 });
    };

    const events = await runAutoReplaceWatchdogSweep(undefined, {
      nowMs: futureNow,
      fetchImpl: readyFetch,
    });
    const swappedEvent = events.find((e) => e.order.id === order.id);
    assert.ok(swappedEvent);
    assert.equal(swappedEvent.type, 'auto_replaced');
    assert.equal(swappedEvent.newPhone, '+966507777777');
    assert.equal(db.getOrderById(order.id)?.pending_auto_replace, false);
    assert.equal(db.getUser(userId)!.balance, balanceBefore); // Still $0 extra!
  } finally {
    updateSmsReplacementPolicy({ instantSwapWithBackgroundCancel: true });
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('evaluateDeferredCancelJob transitions cleanly between wait, execute_cancel, and expire', () => {
  const baseNow = Date.parse('2026-12-03T13:00:00.000Z');
  const job = {
    status: 'pending' as const,
    attempts: 0,
    max_attempts: 25,
    unlock_at: '2026-12-03T13:02:00.000Z',
    expires_at: '2026-12-03T13:25:00.000Z',
  };

  const dWait = evaluateDeferredCancelJob(job, baseNow + 30_000);
  assert.equal(dWait.action, 'wait');
  assert.equal(dWait.remainingSeconds, 90);

  const dReady = evaluateDeferredCancelJob(job, baseNow + 125_000);
  assert.equal(dReady.action, 'execute_cancel');
  assert.equal(dReady.remainingSeconds, 0);

  const dExpiredTime = evaluateDeferredCancelJob(job, baseNow + 26 * 60_000);
  assert.equal(dExpiredTime.action, 'expire');

  const dExpiredAttempts = evaluateDeferredCancelJob(
    { ...job, attempts: 25 },
    baseNow + 125_000
  );
  assert.equal(dExpiredAttempts.action, 'expire');
});

test('Instant Swap + Background Auto-Cancel immediately books a new number at $0 and cancels old activation after 120s cooldown', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-key';
  updateSmsReplacementPolicy({
    instantSwapWithBackgroundCancel: true,
    autoReplaceEnabled: true,
    maxFreeReplacements: 5,
    avoidDuplicateNumbers: true,
  });

  try {
    const userId = 500100200;
    const order = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp Saudi Arabia (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+966503334444',
      quantity: 1,
      cost: 1.5,
      activationId: 'GRZ300',
      phoneNumber: '+966503334444',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order);
    const balanceBefore = db.getUser(userId)!.balance;

    // During EARLY_CANCEL_DENIED: system immediately calls getNumber for user & enqueues GRZ300 for background cancel
    const instantSwapFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const action = url.searchParams.get('action') ?? '';
      if (action === 'getStatus') return new Response('STATUS_WAIT_CODE', { status: 200 });
      if (action === 'setStatus') return new Response('EARLY_CANCEL_DENIED', { status: 200 });
      if (action === 'getNumber') {
        return new Response('ACCESS_NUMBER:GRZ301:966508889999', { status: 200 });
      }
      return new Response('ERR', { status: 400 });
    };

    const swapRes = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'no_code',
      requestingUserId: userId,
      fetchImpl: instantSwapFetch,
    });

    assert.equal(swapRes.status, 'replaced');
    assert.equal(swapRes.backgroundCancelQueued, true);
    assert.ok(swapRes.deferredCancelJobId);
    assert.equal(swapRes.newPhone, '+966508889999');
    assert.equal(swapRes.newActivationId, 'GRZ301');
    assert.equal(db.getUser(userId)!.balance, balanceBefore); // $0 extra user fee!

    // Verify GRZ300 is queued in background deferred cancellation queue
    const pendingBefore = db.getPendingDeferredCancels();
    const jobBefore = pendingBefore.find((j) => j.id === swapRes.deferredCancelJobId);
    assert.ok(jobBefore);
    assert.equal(jobBefore.activation_id, 'GRZ300');
    assert.equal(jobBefore.status, 'pending');

    // Run background worker 10s later (cooldown NOT elapsed yet) -> must wait without calling setStatus
    let bgSetStatusCalls = 0;
    const bgFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const action = url.searchParams.get('action') ?? '';
      const id = url.searchParams.get('id') ?? '';
      const status = url.searchParams.get('status') ?? '';
      if (action === 'setStatus' && id === 'GRZ300' && status === '8') {
        bgSetStatusCalls += 1;
        return new Response('ACCESS_CANCEL', { status: 200 });
      }
      return new Response('ERR', { status: 400 });
    };

    const earlySummary = await runDeferredCancelBackgroundWorker({
      nowMs: Date.now() + 10_000,
      fetchImpl: bgFetch,
    });
    assert.equal(bgSetStatusCalls, 0);
    assert.ok(earlySummary.checked >= 1);
    assert.equal(earlySummary.cancelled, 0);

    // Run background worker after 130s (cooldown elapsed) -> automatically sends setStatus(status=8) and cancels!
    const readySummary = await runDeferredCancelBackgroundWorker({
      nowMs: Date.now() + 130_000,
      fetchImpl: bgFetch,
    });
    assert.equal(bgSetStatusCalls, 1);
    assert.ok(readySummary.cancelled >= 1);

    const updatedJob = db.listDeferredCancels(50).find((j) => j.id === swapRes.deferredCancelJobId);
    assert.ok(updatedJob);
    assert.equal(updatedJob.status, 'cancelled');
    assert.ok(updatedJob.completed_at);
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});
