import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db.ts';
import {
  computeCooldownRemainingSeconds,
  DEFAULT_SMS_REPLACEMENT_POLICY,
  evaluateAutoReplaceTrigger,
  evaluateDeferredCancelJob,
  getSmsReplacementPolicy,
  isPreviouslyRejectedPhone,
  normalizeReplacementPolicy,
  parseSmsCallbackOrderId,
  updateSmsReplacementPolicy,
} from './grizzlyAutoReplace.ts';
import {
  cancelHeroSmsOrder,
  replaceHeroSmsOrderNumber,
  runAutoReplaceWatchdogSweep,
  runDeferredCancelBackgroundWorker,
} from './smsOrderActions.ts';
import { smsClient } from './smsService.ts';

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

test('evaluateAutoReplaceTrigger handles pending banned queue, timeout trigger, capped mode, and unlimited mode', () => {
  const policy = normalizeReplacementPolicy({
    autoReplaceEnabled: true,
    autoReplaceTimeoutSec: 120,
    maxFreeReplacements: 3,
    unlimitedReplacements: false,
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

  // Max replacements reached when unlimitedReplacements is false -> blocked
  const cappedOrder = {
    ...timedOutOrder,
    replace_count: 3,
  };
  const d4 = evaluateAutoReplaceTrigger(cappedOrder, policy, now);
  assert.equal(d4.shouldRun, false);
  assert.equal(d4.limitReached, true);

  // When unlimitedReplacements is true (default), even 15 swaps must NOT hit limitReached
  const unlimitedPolicy = normalizeReplacementPolicy({
    autoReplaceEnabled: true,
    autoReplaceTimeoutSec: 120,
    maxFreeReplacements: 3,
    unlimitedReplacements: true,
  });
  const dUnlimited = evaluateAutoReplaceTrigger(
    { ...timedOutOrder, replace_count: 15 },
    unlimitedPolicy,
    now
  );
  assert.equal(dUnlimited.limitReached, false);
  assert.equal(dUnlimited.shouldRun, true);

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
    updateSmsReplacementPolicy(DEFAULT_SMS_REPLACEMENT_POLICY);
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
    updateSmsReplacementPolicy(DEFAULT_SMS_REPLACEMENT_POLICY);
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
    updateSmsReplacementPolicy(DEFAULT_SMS_REPLACEMENT_POLICY);
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('Default SMS policy disables automatic replacement so watchdog never swaps without customer selection', async () => {
  const freshDefaults = normalizeReplacementPolicy();
  assert.equal(freshDefaults.autoReplaceEnabled, false);
  assert.equal(freshDefaults.queueEarlyCancelAutoRetry, false);

  const policy = getSmsReplacementPolicy();
  assert.equal(policy.autoReplaceEnabled, false);
  assert.equal(policy.queueEarlyCancelAutoRetry, false);

  const order = db.createOrder({
    userId: 500100200,
    serviceId: 0,
    serviceNameOverride: 'WhatsApp Saudi Arabia (GrizzlySMS)',
    apiTypeOverride: 'sms',
    targetLink: '+966505556666',
    quantity: 1,
    cost: 1.5,
    activationId: 'SIM_NOAUTO_1',
    phoneNumber: '+966505556666',
    smsServiceCode: 'wa',
    smsCountryId: '53',
    providerId: 'grizzlysms',
    providerName: 'GrizzlySMS',
  });
  assert.ok(order);

  // Even 10 minutes later, evaluateAutoReplaceTrigger and watchdog must NOT auto-replace
  const tenMinutesLater = Date.now() + 600_000;
  const decision = evaluateAutoReplaceTrigger(order, policy, tenMinutesLater);
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, null);

  const events = await runAutoReplaceWatchdogSweep(undefined, { nowMs: tenMinutesLater });
  assert.equal(
    events.some((e) => e.order.id === order.id && e.type === 'auto_replaced'),
    false
  );
  assert.equal(db.getOrderById(order.id)?.phone_number, '+966505556666');
});

test('cancelHeroSmsOrder immediately cancels, verifies 100% wallet refund, and auto-cancels provider via background queue on EARLY_CANCEL_DENIED or transient error', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-key';

  try {
    const userId = 500100200;
    const balanceBeforeStart = db.getUser(userId)!.balance;

    // Case 1: Provider returns EARLY_CANCEL_DENIED -> customer MUST get immediate refund + background provider cancel job
    const orderEarly = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp Saudi Arabia (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+966502223344',
      quantity: 1,
      cost: 2.25,
      activationId: 'GRZ_CNCL_1',
      phoneNumber: '+966502223344',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(orderEarly);
    assert.equal(
      db.getUser(userId)!.balance,
      Number((balanceBeforeStart - 2.25).toFixed(2))
    );

    const earlyDenyFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const action = url.searchParams.get('action') ?? '';
      if (action === 'getStatus') return new Response('STATUS_WAIT_CODE', { status: 200 });
      if (action === 'setStatus') return new Response('EARLY_CANCEL_DENIED', { status: 200 });
      return new Response('ERR', { status: 400 });
    };

    const resEarly = await cancelHeroSmsOrder(orderEarly.id, {
      requestingUserId: userId,
      fetchImpl: earlyDenyFetch,
    });

    assert.equal(resEarly.status, 'cancelled');
    assert.equal(resEarly.refundedAmount, 2.25);
    assert.equal(resEarly.newBalance, balanceBeforeStart);
    assert.equal(db.getUser(userId)!.balance, balanceBeforeStart);
    assert.equal(resEarly.providerCancelQueued, true);
    assert.ok(resEarly.deferredCancelJobId);
    assert.equal(db.getOrderById(orderEarly.id)?.status, 'cancelled');
    assert.equal(db.getAllAvoidPhones().has('966502223344'), true);

    // Background worker automatically cancels on provider once cooldown unlocks
    let workerCancelledId = '';
    const bgOkFetch: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.searchParams.get('action') === 'setStatus' && url.searchParams.get('status') === '8') {
        workerCancelledId = url.searchParams.get('id') ?? '';
        return new Response('ACCESS_CANCEL', { status: 200 });
      }
      return new Response('ERR', { status: 400 });
    };
    const sweep = await runDeferredCancelBackgroundWorker({
      nowMs: Date.now() + 130_000,
      fetchImpl: bgOkFetch,
    });
    assert.equal(workerCancelledId, 'GRZ_CNCL_1');
    assert.ok(sweep.cancelled >= 1);

    // Case 2: Transient network failure on provider cancel -> still refunds immediately + fast background retry
    const orderNetErr = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp Saudi Arabia (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+966504445566',
      quantity: 1,
      cost: 1.75,
      activationId: 'GRZ_CNCL_2',
      phoneNumber: '+966504445566',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(orderNetErr);

    const netFailFetch: typeof fetch = async () => {
      throw new Error('ECONNRESET');
    };
    const resNet = await cancelHeroSmsOrder(orderNetErr.id, {
      requestingUserId: userId,
      fetchImpl: netFailFetch,
    });

    assert.equal(resNet.status, 'cancelled');
    assert.equal(resNet.refundedAmount, 1.75);
    assert.equal(resNet.newBalance, balanceBeforeStart);
    assert.equal(db.getUser(userId)!.balance, balanceBeforeStart);
    assert.equal(resNet.providerCancelQueued, true);
    assert.ok(resNet.deferredCancelJobId);

    // Verify fast background job unlocks cleanly after 1.5s
    let netRetryCancelled = '';
    const sweepFast = await runDeferredCancelBackgroundWorker({
      nowMs: Date.now() + 2_000,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        netRetryCancelled = url.searchParams.get('id') ?? '';
        return new Response('ACCESS_CANCEL', { status: 200 });
      },
    });
    assert.equal(netRetryCancelled, 'GRZ_CNCL_2');
    assert.ok(sweepFast.cancelled >= 1);
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('Unlimited number swaps (> 6 consecutive replacements) work at $0 extra fee with zero repeated phones and clean initial booking', async () => {
  updateSmsReplacementPolicy({
    ...DEFAULT_SMS_REPLACEMENT_POLICY,
    unlimitedReplacements: true,
    maxFreeReplacements: 2,
    avoidDuplicateNumbers: true,
  });

  const userId = 500100200;
  const order = db.createOrder({
    userId,
    serviceId: 0,
    serviceNameOverride: 'WhatsApp USA (+1)',
    apiTypeOverride: 'sms',
    targetLink: '+12025550101',
    quantity: 1,
    cost: 1.5,
    activationId: 'SIM_UNLIM_0',
    phoneNumber: '+12025550101',
    smsServiceCode: 'wa',
    smsCountryId: '187',
    providerId: 'herosms',
    providerName: 'Hero-SMS',
  });
  assert.ok(order);
  const balanceAfterPurchase = db.getUser(userId)!.balance;

  const seenPhones = new Set<string>(['12025550101']);
  for (let i = 1; i <= 7; i++) {
    const swap = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'manual',
      requestingUserId: userId,
    });
    assert.equal(swap.status, 'replaced');
    assert.equal(swap.unlimitedReplacements, true);
    assert.equal(swap.replaceCount, i);
    assert.ok(swap.newPhone);
    const digits = swap.newPhone.replace(/[^0-9]/g, '');
    assert.equal(seenPhones.has(digits), false, `Swap #${i} repeated phone ${digits}`);
    seenPhones.add(digits);
  }
  assert.equal(db.getUser(userId)!.balance, balanceAfterPurchase); // $0.00 extra across 7 swaps!

  // Clean booking rejects dummy/previously cancelled phones via smsClient.getNumberCleanDetailed
  const prevHeroKey = process.env.HERO_SMS_API_KEY;
  process.env.HERO_SMS_API_KEY = 'test-hero-clean';
  const origFetch = globalThis.fetch;
  let attempt = 0;
  const cancelledCalls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const action = url.searchParams.get('action') ?? '';
    if (action === 'getNumber') {
      attempt += 1;
      if (attempt === 1) return new Response('ACCESS_NUMBER:BAD_1:0000000000', { status: 200 }); // invalid all-zeros
      if (attempt === 2) return new Response('ACCESS_NUMBER:DUP_2:12025550101', { status: 200 }); // already in avoid set
      return new Response('ACCESS_NUMBER:CLEAN_3:13058881122', { status: 200 });
    }
    if (action === 'setStatus' && url.searchParams.get('status') === '8') {
      cancelledCalls.push(url.searchParams.get('id') ?? '');
      return new Response('ACCESS_CANCEL', { status: 200 });
    }
    return new Response('ERR', { status: 400 });
  }) as typeof fetch;

  try {
    const cleanRes = await smsClient.getNumberCleanDetailed('wa', '187', db.getAllAvoidPhones(), 6);
    assert.equal(cleanRes.ok, true);
    assert.equal(cleanRes.data?.id, 'CLEAN_3');
    assert.equal(cleanRes.data?.phone, '13058881122');
    assert.deepEqual(cancelledCalls, ['BAD_1', 'DUP_2']);
  } finally {
    globalThis.fetch = origFetch;
    if (prevHeroKey === undefined) delete process.env.HERO_SMS_API_KEY;
    else process.env.HERO_SMS_API_KEY = prevHeroKey;
    updateSmsReplacementPolicy(DEFAULT_SMS_REPLACEMENT_POLICY);
  }
});
