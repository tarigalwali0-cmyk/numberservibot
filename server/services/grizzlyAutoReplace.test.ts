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
  MAX_STACKED_DEFERRED_CANCELS_PER_ORDER,
  registerDeferredCancelAlertHandler,
  replaceHeroSmsOrderNumber,
  runAutoReplaceWatchdogSweep,
  runDeferredCancelBackgroundWorker,
  STACKED_LIMIT_WAIT_SECONDS,
} from './smsOrderActions.ts';
import { smsClient } from './smsService.ts';
import {
  cancelProviderSmsActivation,
  checkProviderSmsCode,
  executeProviderSmsOrder,
} from './providerOrderRouter.ts';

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
      if (action === 'getNumberV2') {
        return new Response('BAD_ACTION', { status: 200 });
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
      'getNumberV2::',
      'getNumber::',
      'setStatus:GRZ101:8',
      'getNumberV2::',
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
      if (action === 'getNumber' || action === 'getNumberV2') {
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
      if (action === 'getNumberV2') return new Response('BAD_ACTION', { status: 200 });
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
      if (action === 'getNumberV2') {
        return new Response(
          JSON.stringify({
            activationId: 'GRZ301',
            phoneNumber: '966508889999',
            activationCost: '0.42',
            activationEndTime: '2026-12-23T00:00:00.000Z',
            canGetAnotherSms: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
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

test('Step 2: allows up to 5 stacked background-pending numbers then enforces 2-minute wait until cleared, and triggers admin alert on failed deferred cancel', async () => {
  const prevPoolKey = process.env.SMSPOOL_API_KEY;
  process.env.SMSPOOL_API_KEY = 'test-smspool-cap-key';
  updateSmsReplacementPolicy({
    ...DEFAULT_SMS_REPLACEMENT_POLICY,
    instantSwapWithBackgroundCancel: true,
    unlimitedReplacements: true,
    avoidDuplicateNumbers: true,
  });

  try {
    assert.equal(MAX_STACKED_DEFERRED_CANCELS_PER_ORDER, 5);
    assert.equal(STACKED_LIMIT_WAIT_SECONDS, 120);

    const userId = 500100200;
    db.updateBalance(userId, 20);
    const order = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp USA (SMSPool)',
      apiTypeOverride: 'sms',
      targetLink: '+12025550000',
      quantity: 1,
      cost: 1.5,
      activationId: 'SP_CAP_0',
      phoneNumber: '+12025550000',
      smsServiceCode: '991',
      smsCountryId: '1',
      providerId: 'smspool',
      providerName: 'SMSPool',
    });
    assert.ok(order);

    let buyIndex = 0;
    const earlySwapFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/sms/check')) {
        return new Response(JSON.stringify({ status: 1 }), { status: 200 });
      }
      if (url.includes('/sms/cancel')) {
        return new Response(
          JSON.stringify({
            success: 0,
            message: 'Your order cannot be cancelled yet, please try again later.',
          }),
          { status: 200 }
        );
      }
      if (url.includes('/purchase/sms')) {
        buyIndex += 1;
        return new Response(
          JSON.stringify({
            success: 1,
            order_id: `SP_CAP_${buyIndex}`,
            phonenumber: `1305555010${buyIndex}`,
          }),
          { status: 200 }
        );
      }
      return new Response('ERR', { status: 400 });
    };

    // Swaps 1..5 succeed immediately & stack 5 background deferred-cancel jobs
    for (let i = 1; i <= 5; i++) {
      const res = await replaceHeroSmsOrderNumber(order.id, {
        reason: 'banned',
        queueIfEarlyCancel: false,
        requestingUserId: userId,
        fetchImpl: earlySwapFetch,
      });
      assert.equal(res.status, 'replaced', `Swap #${i} should succeed within 5 stacked limit`);
      assert.equal(res.backgroundCancelQueued, true);
      assert.equal(res.pendingBackgroundCount, i);
      assert.equal(db.countPendingDeferredCancelsForOrder(order.id), i);
    }

    // Attempt #6 while 5 stacked numbers are still pending -> MUST NOT book a 6th number, MUST enforce 2-min wait!
    const buysBeforeCap = buyIndex;
    const cappedRes = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'banned',
      queueIfEarlyCancel: false,
      requestingUserId: userId,
      fetchImpl: earlySwapFetch,
    });
    assert.equal(cappedRes.status, 'cancel_failed');
    assert.equal(cappedRes.stackedLimitReached, true);
    assert.equal(cappedRes.pendingBackgroundCount, 5);
    assert.equal(cappedRes.maxStackedSwaps, 5);
    assert.equal(cappedRes.retryAfterSeconds, 120);
    assert.match(String(cappedRes.error), /دقيقتين/);
    assert.equal(buyIndex, buysBeforeCap, 'Must NOT purchase a 6th number while 5 are stacked');

    // After 130s, background worker cancels all 5 stacked SMSPool numbers cleanly -> stack drops to 0
    const cancelledOldIds: string[] = [];
    const bgReleaseFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/sms/cancel')) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        cancelledOldIds.push(params.get('orderid') ?? '');
        return new Response(JSON.stringify({ success: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 1 }), { status: 200 });
    };

    const bgSweep = await runDeferredCancelBackgroundWorker({
      nowMs: Date.now() + 130_000,
      fetchImpl: bgReleaseFetch,
    });
    assert.ok(bgSweep.cancelled >= 5);
    assert.equal(db.countPendingDeferredCancelsForOrder(order.id), 0);
    for (let i = 0; i < 5; i++) {
      assert.equal(cancelledOldIds.includes(`SP_CAP_${i}`), true);
    }

    // Now customer can swap again cleanly
    const postWaitRes = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'banned',
      queueIfEarlyCancel: false,
      requestingUserId: userId,
      fetchImpl: earlySwapFetch,
    });
    assert.equal(postWaitRes.status, 'replaced');

    // Drain any pending jobs before testing failed-job admin alert
    await runDeferredCancelBackgroundWorker({
      nowMs: Date.now() + 130_000,
      fetchImpl: bgReleaseFetch,
    });

    // Test admin alert callback on failed deferred cancel after max attempts
    const failJob = db.enqueueDeferredCancel({
      orderId: order.id,
      userId,
      providerId: 'smspool',
      providerName: 'SMSPool',
      activationId: 'SP_FAIL_JOB_99',
      phoneNumber: '+13055559999',
      reason: 'banned',
      unlockAfterSec: 1,
      maxAttempts: 5,
    });
    db.updateDeferredCancel(failJob.id, { attempts: 4 });

    const alerts: Array<{ id: number; kind: string }> = [];
    const failSweep = await runDeferredCancelBackgroundWorker({
      nowMs: Date.now() + 5_000,
      fetchImpl: async () =>
        new Response(JSON.stringify({ success: 0, message: 'Hard cancel failure' }), {
          status: 200,
        }),
      onJobAlert: (job, kind) => {
        alerts.push({ id: job.id, kind });
      },
    });
    assert.equal(failSweep.failed, 1);
    assert.deepEqual(alerts, [{ id: failJob.id, kind: 'failed' }]);
  } finally {
    updateSmsReplacementPolicy(DEFAULT_SMS_REPLACEMENT_POLICY);
    if (prevPoolKey === undefined) delete process.env.SMSPOOL_API_KEY;
    else process.env.SMSPOOL_API_KEY = prevPoolKey;
  }
});

test('Step 3: cancelHeroSmsOrder guards non-SMS orders, returns exact persisted balance, uses 2s retryAfterSeconds on transient errors, and triggers global alert handler', async () => {
  const prevGrizzlyKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-step3-key';

  const capturedAlerts: Array<{ id: number; kind: string }> = [];
  registerDeferredCancelAlertHandler((job, kind) => {
    capturedAlerts.push({ id: job.id, kind });
  });

  try {
    const userId = 500100200;
    db.updateBalance(userId, 25);

    // 1. Non-SMS (SMM) order MUST be rejected by cancelHeroSmsOrder
    const smmOrder = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'Instagram Followers (SMM)',
      apiTypeOverride: 'smm',
      targetLink: 'https://instagram.com/example',
      quantity: 100,
      cost: 1.0,
      providerId: 'jap',
      providerName: 'JAP',
    });
    assert.ok(smmOrder);
    const smmCancelRes = await cancelHeroSmsOrder(smmOrder.id, {
      requestingUserId: userId,
    });
    assert.equal(smmCancelRes.status, 'error');
    assert.equal(db.getOrderById(smmOrder.id)?.status, 'processing');

    // 2. Transient provider cancel error -> instant refund matches persisted balance & retryAfterSeconds is 2 (not 120)
    const balanceBeforeSms = db.getUser(userId)!.balance;
    const smsOrder = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp USA (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+12025557777',
      quantity: 1,
      cost: 2.5,
      activationId: 'GRZ_STEP3_NET',
      phoneNumber: '+12025557777',
      smsServiceCode: 'wa',
      smsCountryId: '187',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(smsOrder);

    const netErrRes = await cancelHeroSmsOrder(smsOrder.id, {
      requestingUserId: userId,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        if (url.searchParams.get('action') === 'getStatus') {
          return new Response('STATUS_WAIT_CODE', { status: 200 });
        }
        throw new Error('ECONNRESET');
      },
    });
    assert.equal(netErrRes.status, 'cancelled');
    assert.equal(netErrRes.refundedAmount, 2.5);
    assert.equal(netErrRes.newBalance, balanceBeforeSms);
    assert.equal(db.getUser(userId)!.balance, balanceBeforeSms);
    assert.equal(netErrRes.providerCancelQueued, true);
    assert.equal(netErrRes.retryAfterSeconds, 2);

    // Confirm refund ledger entry was persisted cleanly
    const refundTx = db
      .getWalletTransactions(userId)
      .find((t) => t.type === 'order_refund' && t.reference_id === smsOrder.id);
    assert.ok(refundTx, 'order_refund wallet transaction must be recorded');
    assert.equal(refundTx.amount, 2.5);

    // 3. Double-cancel MUST NOT double-refund
    const secondCancel = await cancelHeroSmsOrder(smsOrder.id, { requestingUserId: userId });
    assert.equal(secondCancel.status, 'error');
    assert.equal(db.getUser(userId)!.balance, balanceBeforeSms);

    // 4. Clean up queued job with global alert handler test
    const jobId = netErrRes.deferredCancelJobId!;
    db.updateDeferredCancel(jobId, { attempts: 24, max_attempts: 25 } as never);
    const sweepRes = await runDeferredCancelBackgroundWorker({
      nowMs: Date.now() + 5_000,
      fetchImpl: async () => new Response('BAD_STATUS', { status: 200 }),
    });
    assert.equal(sweepRes.failed, 1);
    assert.ok(capturedAlerts.some((a) => a.id === jobId && a.kind === 'failed'));
  } finally {
    registerDeferredCancelAlertHandler(null);
    if (prevGrizzlyKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevGrizzlyKey;
  }
});

test('Hero-SMS replaceHeroSmsOrderNumber uses native API v1 /replace first and falls back to status=8 + getNumber if v1 fails', async () => {
  const prevHeroKey = process.env.HERO_SMS_API_KEY;
  process.env.HERO_SMS_API_KEY = 'test-hero-e2e-v1-key';

  try {
    const userId = 500100200;
    db.updateBalance(userId, 20);
    const order = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp USA (Hero-SMS)',
      apiTypeOverride: 'sms',
      targetLink: '+12025551100',
      quantity: 1,
      cost: 1.5,
      activationId: 'HERO_V1_100',
      phoneNumber: '+12025551100',
      smsServiceCode: 'wa',
      smsCountryId: '187',
      providerId: 'herosms',
      providerName: 'Hero-SMS',
    });
    assert.ok(order);
    const balanceBeforeSwap = db.getUser(userId)!.balance;

    // 1. Native v1 replace succeeds immediately without calling legacy setStatus(8) or getNumber
    const v1Calls: string[] = [];
    const nativeSuccessFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      v1Calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('action=getStatus')) {
        return new Response('STATUS_WAIT_CODE', { status: 200 });
      }
      if (url.includes('/api/v1/activations/HERO_V1_100/replace')) {
        const auth = new Headers(init?.headers).get('Authorization');
        assert.equal(auth, 'ApiKey test-hero-e2e-v1-key');
        return new Response(JSON.stringify({ id: 'HERO_V1_200', phone: '+13055552200' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('UNEXPECTED', { status: 500 });
    };

    const res1 = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'banned',
      requestingUserId: userId,
      fetchImpl: nativeSuccessFetch,
    });
    assert.equal(res1.status, 'replaced');
    assert.equal(res1.usedNativeReplace, true);
    assert.equal(res1.backgroundCancelQueued, false);
    assert.equal(res1.newActivationId, 'HERO_V1_200');
    assert.equal(res1.newPhone, '+13055552200');
    assert.equal(db.getUser(userId)!.balance, balanceBeforeSwap);
    assert.equal(v1Calls.some((c) => c.includes('action=setStatus')), false);

    // 2. When native v1 returns 404/error -> automatically falls back to status=8 + getNumber
    const fallbackCalls: string[] = [];
    const fallbackFetch: typeof fetch = async (input) => {
      const url = String(input);
      fallbackCalls.push(url);
      if (url.includes('action=getStatus')) {
        return new Response('STATUS_WAIT_CODE', { status: 200 });
      }
      if (url.includes('/api/v1/activations/HERO_V1_200/replace')) {
        return new Response(JSON.stringify({ error: 'Not supported' }), { status: 404 });
      }
      if (url.includes('action=setStatus') && url.includes('status=8')) {
        return new Response('ACCESS_CANCEL', { status: 200 });
      }
      if (url.includes('action=getNumber')) {
        return new Response('ACCESS_NUMBER:HERO_LEG_300:13055553300', { status: 200 });
      }
      return new Response('ERR', { status: 400 });
    };

    const res2 = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'no_code',
      requestingUserId: userId,
      fetchImpl: fallbackFetch,
    });
    assert.equal(res2.status, 'replaced');
    assert.equal(res2.usedNativeReplace, undefined);
    assert.equal(res2.newActivationId, 'HERO_LEG_300');
    assert.equal(res2.newPhone, '+13055553300');
    assert.equal(db.getUser(userId)!.balance, balanceBeforeSwap);
    assert.ok(fallbackCalls.some((u) => u.includes('/api/v1/activations/HERO_V1_200/replace')));
    assert.ok(fallbackCalls.some((u) => u.includes('action=setStatus')));
    assert.ok(fallbackCalls.some((u) => u.includes('action=getNumber')));
  } finally {
    if (prevHeroKey === undefined) delete process.env.HERO_SMS_API_KEY;
    else process.env.HERO_SMS_API_KEY = prevHeroKey;
  }
});

test('GrizzlySMS getNumber omits verification=false, forwards maxPrice/phoneException, and checks HTTP status', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-params-key';
  try {
    let seenUrl = '';
    const okRes = await executeProviderSmsOrder(
      'grizzlysms',
      {
        serviceCode: 'wa',
        countryId: '187',
        maxPrice: 1.75,
        phoneException: '1202,1305',
      },
      async (input) => {
        seenUrl = String(input);
        return new Response('ACCESS_NUMBER:GRZ_P_1:14155550199', { status: 200 });
      }
    );
    assert.equal(okRes.ok, true);
    const parsed = new URL(seenUrl);
    assert.equal(parsed.searchParams.get('verification'), null);
    assert.equal(parsed.searchParams.get('maxPrice'), '1.75');
    assert.equal(parsed.searchParams.get('phoneException'), '1202,1305');

    const httpErrRes = await executeProviderSmsOrder(
      'grizzlysms',
      { serviceCode: 'wa', countryId: '187' },
      async () => new Response('Bad Gateway', { status: 502 })
    );
    assert.equal(httpErrRes.ok, false);
    assert.ok(httpErrRes.error?.includes('502'));
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('GrizzlySMS checkProviderSmsCode and cancelProviderSmsActivation parse statuses strictly', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-strict-key';
  try {
    const waitRes = await checkProviderSmsCode(
      'grizzlysms',
      'GRZ_W_1',
      async () => new Response('STATUS_WAIT_RETRY:123', { status: 200 })
    );
    assert.equal(waitRes.status, 'waiting');

    const badKeyRes = await checkProviderSmsCode(
      'grizzlysms',
      'GRZ_W_2',
      async () => new Response('BAD_KEY', { status: 200 })
    );
    assert.equal(badKeyRes.status, 'error');

    const http503Res = await checkProviderSmsCode(
      'grizzlysms',
      'GRZ_W_3',
      async () => new Response('Service Unavailable', { status: 503 })
    );
    assert.equal(http503Res.status, 'error');

    const falseAccessCancel = await cancelProviderSmsActivation('grizzlysms', 'GRZ_C_1', {
      reason: 'manual',
      fetchImpl: async () => new Response('ACCESS_DENIED', { status: 200 }),
    });
    assert.equal(falseAccessCancel.ok, false);

    const badStatusCancel = await cancelProviderSmsActivation('grizzlysms', 'GRZ_C_2', {
      reason: 'manual',
      fetchImpl: async () => new Response('BAD_STATUS', { status: 200 }),
    });
    assert.equal(badStatusCancel.ok, false);
    assert.equal(badStatusCancel.badStatus, true);
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('GrizzlySMS BAD_STATUS triggers OTP recheck and STATUS_CANCEL auto-refunds in watchdog', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-recheck-key';
  try {
    const userId = 500100200;
    db.updateBalance(userId, 20);
    const startBal = db.getUser(userId)!.balance;

    // 1. Replace hits BAD_STATUS -> re-checks getStatus -> delivers arrived OTP instead of blacklisting/swapping
    const uniquePhone = '19175558811';
    const order1 = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'Telegram USA (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: `+${uniquePhone}`,
      quantity: 1,
      cost: 1.5,
      activationId: 'GRZ_BADST_1',
      phoneNumber: `+${uniquePhone}`,
      smsServiceCode: 'tg',
      smsCountryId: '187',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order1);

    let getStatusCalls = 0;
    const badStatusSwap = await replaceHeroSmsOrderNumber(order1.id, {
      reason: 'banned',
      requestingUserId: userId,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        if (url.searchParams.get('action') === 'getStatus') {
          getStatusCalls += 1;
          return new Response(getStatusCalls === 1 ? 'STATUS_WAIT_CODE' : 'STATUS_OK:778899', {
            status: 200,
          });
        }
        if (url.searchParams.get('action') === 'setStatus' && url.searchParams.get('status') === '8') {
          return new Response('BAD_STATUS', { status: 200 });
        }
        return new Response('ACCESS_ACTIVATION', { status: 200 });
      },
    });
    assert.equal(badStatusSwap.status, 'code_already_arrived');
    assert.equal(badStatusSwap.code, '778899');
    assert.equal(db.getOrderById(order1.id)!.status, 'completed');
    assert.equal(db.getOrderById(order1.id)!.replace_count ?? 0, 0);

    // 2. Watchdog receives STATUS_CANCEL -> cancels and refunds order automatically
    const balBeforeOrder2 = db.getUser(userId)!.balance;
    const order2 = db.createOrder({
      userId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp USA (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+19175558822',
      quantity: 1,
      cost: 2.0,
      activationId: 'GRZ_EXPIRED_2',
      phoneNumber: '+19175558822',
      smsServiceCode: 'wa',
      smsCountryId: '187',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order2);

    const events = await runAutoReplaceWatchdogSweep(undefined, {
      checkLiveOtpNow: true,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        if (url.searchParams.get('id') === 'GRZ_EXPIRED_2') {
          return new Response('STATUS_CANCEL', { status: 200 });
        }
        return new Response('STATUS_WAIT_CODE', { status: 200 });
      },
    });
    const cancelEv = events.find((e) => e.type === 'cancelled_and_refunded' && e.order.id === order2.id);
    assert.ok(cancelEv, 'watchdog must emit cancelled_and_refunded on STATUS_CANCEL');
    assert.equal(cancelEv.refundedAmount, 2.0);
    assert.equal(db.getOrderById(order2.id)!.status, 'cancelled');
    assert.equal(db.getUser(userId)!.balance, balBeforeOrder2);
    assert.ok(startBal >= balBeforeOrder2);

    // 3. Duplicate-buy early-cancel job is attributed to ownerOrderId
    const ownerOrderId = 987654;
    let dupBuyCount = 0;
    const dupRes = await executeProviderSmsOrder(
      'grizzlysms',
      {
        serviceCode: 'wa',
        countryId: '187',
        avoidPhones: new Set(['19175559999']),
        maxDuplicateRetries: 2,
        ownerOrderId,
      },
      async (input) => {
        const url = new URL(String(input));
        if (url.searchParams.get('action') === 'getNumberV2') {
          return new Response('BAD_ACTION', { status: 200 });
        }
        if (url.searchParams.get('action') === 'getNumber') {
          dupBuyCount += 1;
          return new Response(
            dupBuyCount === 1
              ? 'ACCESS_NUMBER:GRZ_DUP_1:19175559999'
              : 'ACCESS_NUMBER:GRZ_DUP_2:19175559988',
            { status: 200 }
          );
        }
        return new Response('EARLY_CANCEL_DENIED', { status: 200 });
      }
    );
    assert.equal(dupRes.ok, true);
    assert.equal(dupRes.activationId, 'GRZ_DUP_2');
    assert.equal(db.countPendingDeferredCancelsForOrder(ownerOrderId), 1);
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('GrizzlySMS getNumberV2 parses metadata JSON and safely falls back only on BAD_ACTION/404', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-v2-key';
  try {
    // 1. Happy path JSON response from getNumberV2
    const v2Calls: string[] = [];
    const v2Res = await executeProviderSmsOrder(
      'grizzlysms',
      { serviceCode: 'wa', countryId: '187' },
      async (input) => {
        const url = new URL(String(input));
        v2Calls.push(url.searchParams.get('action') ?? '');
        return new Response(
          JSON.stringify({
            activationId: 998877,
            phoneNumber: '19175550123',
            activationCost: 0.65,
            activationEndTime: '2026-12-23T01:20:00Z',
            canGetAnotherSms: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    );
    assert.equal(v2Res.ok, true);
    assert.equal(v2Res.activationId, '998877');
    assert.equal(v2Res.phoneNumber, '19175550123');
    assert.equal(v2Res.providerCost, 0.65);
    assert.equal(v2Res.activationExpiresAt, '2026-12-23T01:20:00.000Z');
    assert.equal(v2Res.canGetAnotherSms, true);
    assert.deepEqual(v2Calls, ['getNumberV2']);

    // 2. Fallback to getNumber when getNumberV2 returns HTTP 404
    const fallback404Calls: string[] = [];
    const fbRes = await executeProviderSmsOrder(
      'grizzlysms',
      { serviceCode: 'wa', countryId: '187' },
      async (input) => {
        const url = new URL(String(input));
        const action = url.searchParams.get('action') ?? '';
        fallback404Calls.push(action);
        if (action === 'getNumberV2') {
          return new Response('Not Found', { status: 404 });
        }
        return new Response('ACCESS_NUMBER:GRZ_FB_1:19175550456', { status: 200 });
      }
    );
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.activationId, 'GRZ_FB_1');
    assert.deepEqual(fallback404Calls, ['getNumberV2', 'getNumber']);

    // 3. NO_NUMBERS must NOT trigger fallback to getNumber (no double-buy)
    const noNumCalls: string[] = [];
    const noNumRes = await executeProviderSmsOrder(
      'grizzlysms',
      { serviceCode: 'wa', countryId: '187' },
      async (input) => {
        const url = new URL(String(input));
        noNumCalls.push(url.searchParams.get('action') ?? '');
        return new Response('NO_NUMBERS', { status: 200 });
      }
    );
    assert.equal(noNumRes.ok, false);
    assert.deepEqual(noNumCalls, ['getNumberV2']);

    // 4. Timeout/network error must NOT trigger fallback to getNumber (no double-buy)
    const timeoutCalls: string[] = [];
    const timeoutRes = await executeProviderSmsOrder(
      'grizzlysms',
      { serviceCode: 'wa', countryId: '187' },
      async (input) => {
        const url = new URL(String(input));
        timeoutCalls.push(url.searchParams.get('action') ?? '');
        throw new Error('Request timed out');
      }
    );
    assert.equal(timeoutRes.ok, false);
    assert.deepEqual(timeoutCalls, ['getNumberV2']);
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('GrizzlySMS repeat rapid swap inside 120s lock skips setStatus(8) and stacks deferred cancel', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-fast-swap';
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
      serviceNameOverride: 'WhatsApp USA (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+19175557001',
      quantity: 1,
      cost: 1.5,
      activationId: 'GRZ_FAST_1',
      phoneNumber: '+19175557001',
      smsServiceCode: 'wa',
      smsCountryId: '187',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order);

    // Seed 1 pending deferred cancel job (as if first swap already happened inside 120s window)
    db.enqueueDeferredCancel({
      orderId: order.id,
      userId,
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
      activationId: 'GRZ_FAST_0',
      phoneNumber: '+19175557000',
      reason: 'no_code',
      unlockAfterSec: 120,
    });

    const calls: string[] = [];
    const swapRes = await replaceHeroSmsOrderNumber(order.id, {
      reason: 'no_code',
      requestingUserId: userId,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        const action = url.searchParams.get('action') ?? '';
        calls.push(action);
        if (action === 'getStatus') return new Response('STATUS_WAIT_CODE', { status: 200 });
        if (action === 'getNumberV2') {
          return new Response(
            JSON.stringify({
              activationId: 'GRZ_FAST_2',
              phoneNumber: '19175557002',
              activationCost: 0.55,
              canGetAnotherSms: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('SHOULD_NOT_BE_CALLED', { status: 500 });
      },
    });

    assert.equal(swapRes.status, 'replaced');
    assert.equal(swapRes.newActivationId, 'GRZ_FAST_2');
    assert.equal(swapRes.backgroundCancelQueued, true);
    assert.equal(calls.includes('setStatus'), false, 'fast repeat swap must skip doomed setStatus(8)');
    assert.equal(db.countPendingDeferredCancelsForOrder(order.id), 2);
    const updatedOrder = db.getOrderById(order.id)!;
    assert.equal(updatedOrder.provider_cost, 0.55);
    assert.equal(updatedOrder.can_get_another_sms, true);
  } finally {
    updateSmsReplacementPolicy(DEFAULT_SMS_REPLACEMENT_POLICY);
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('db.rejectDeposit persists rejection_reason, reviewed_at, and wallet tx note; db.approveDeposit sets reviewed_at', () => {
  const userId = 500100200;
  const dep1 = db.createDeposit(
    userId,
    'Binance Pay',
    10,
    'TX-REJ-REASON-001',
    'AgACAgIAAxkBAAIB'
  );
  const rejected = db.rejectDeposit(dep1.id, 'إيصال غير واضح');
  assert.ok(rejected);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.rejection_reason, 'إيصال غير واضح');
  assert.ok(rejected.reviewed_at);

  const tx = db
    .getWalletTransactions()
    .find((t) => t.reference_type === 'deposit' && t.reference_id === dep1.id);
  assert.ok(tx);
  assert.equal(tx.status, 'rejected');
  assert.ok((tx.note ?? '').includes('إيصال غير واضح'));

  const dep2 = db.createDeposit(userId, 'USDT TRC20', 5, 'TX-APP-002', '');
  const approved = db.approveDeposit(dep2.id);
  assert.ok(approved);
  assert.equal(approved.status, 'approved');
  assert.equal(approved.rejection_reason ?? null, null);
  assert.ok(approved.reviewed_at);
});
