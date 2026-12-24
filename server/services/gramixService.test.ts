import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';
import { telegramBot, type TelegramApiResponse } from '../telegramBot.ts';
import {
  GRAMIX_AUTO_FULFILL_SETTING_KEY,
  GRAMIX_BASE_URL,
  GRAMIX_PROVIDER_ID,
  GRAMIX_PROVIDER_NAME,
  gramixClient,
  normalizeGramixStatus,
} from './gramixService.ts';

function extractInlineCallbacks(payload: Record<string, unknown>): string[] {
  const markup = payload.reply_markup as
    | { inline_keyboard?: Array<Array<{ callback_data?: string }>> }
    | undefined;
  if (!markup?.inline_keyboard) return [];
  return markup.inline_keyboard
    .flat()
    .map((btn) => btn.callback_data)
    .filter((cb): cb is string => typeof cb === 'string');
}

test('normalizeGramixStatus maps supplier statuses reliably', () => {
  assert.equal(normalizeGramixStatus('completed'), 'completed');
  assert.equal(normalizeGramixStatus('DELIVERED'), 'completed');
  assert.equal(normalizeGramixStatus('failed'), 'failed');
  assert.equal(normalizeGramixStatus('rejected'), 'failed');
  assert.equal(normalizeGramixStatus('pending'), 'processing');
  assert.equal(normalizeGramixStatus('processing'), 'processing');
});

test('GramixClient sends x-api-key and idempotency-key, lowercases username, and redacts secrets on error', async () => {
  const prevKey = process.env.GRAMIX_API_KEY;
  const fakeSecret = 'gmx_live_supersecret_987654';
  process.env.GRAMIX_API_KEY = fakeSecret;

  const seen: Array<{ url: string; init: RequestInit }> = [];
  gramixClient.setFetchTransport(async (url, init) => {
    seen.push({ url, init });
    if (url.endsWith('/wallets/balance')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ usdt: '42.5000', gram: '12.0000' }),
      };
    }
    if (url.endsWith('/purchase/stars')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            orderId: 'gmx_ord_101',
            status: 'completed',
            amount: '1.5000',
          }),
      };
    }
    return {
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ message: `Invalid key ${fakeSecret}` }),
    };
  });

  try {
    const bal = await gramixClient.getBalance();
    assert.deepEqual(bal, { ok: true, usdt: '42.5000', gram: '12.0000' });
    assert.equal(seen[0]?.url, `${GRAMIX_BASE_URL}/wallets/balance`);
    assert.equal((seen[0]?.init.headers as Record<string, string>)['x-api-key'], fakeSecret);

    const buy = await gramixClient.purchaseStars({
      recipientUsername: '@Ahmed_VIP',
      stars: 100,
      idempotencyKey: 'order-55-stars-100',
      paymentCurrency: 'usdt',
    });
    assert.equal(buy.ok, true);
    if (buy.ok) {
      assert.equal(buy.orderId, 'gmx_ord_101');
      assert.equal(buy.status, 'completed');
    }
    const headers = seen[1]?.init.headers as Record<string, string>;
    assert.equal(headers['x-api-key'], fakeSecret);
    assert.equal(headers['idempotency-key'], 'order-55-stars-100');
    const body = JSON.parse(String(seen[1]?.init.body)) as Record<string, unknown>;
    assert.equal(body.recipient_name, 'ahmed_vip');
    assert.equal(body.payment_currency, 'usdt');
    assert.equal(body.stars, 100);
    assert.equal(body.idempotency_key, 'order-55-stars-100');

    // Error must redact GRAMIX_API_KEY
    const errRes = await gramixClient.getOrder('missing_order');
    assert.equal(errRes.ok, false);
    if (!errRes.ok) {
      assert.equal(errRes.error.includes(fakeSecret), false, 'API key must be redacted');
      assert.equal(errRes.error.includes('[REDACTED]'), true);
    }
  } finally {
    gramixClient.setFetchTransport(null);
    if (prevKey === undefined) delete process.env.GRAMIX_API_KEY;
    else process.env.GRAMIX_API_KEY = prevKey;
  }
});

test('Telegram Stars auto-fulfillment via Gramix completes orders, handles async check, and alerts admin on failure without leaking provider name', async () => {
  const prevKey = process.env.GRAMIX_API_KEY;
  const prevAuto = db.getSetting(GRAMIX_AUTO_FULFILL_SETTING_KEY, '1');
  process.env.GRAMIX_API_KEY = 'gmx_live_test_key_12345';
  db.setSetting(GRAMIX_AUTO_FULFILL_SETTING_KEY, '1');

  const pkg50 = db.getAllServicesAdmin(true).find((s) => s.api_service_id === 'stars:50');
  assert.ok(pkg50);
  const customerId = 66554433;
  const user = db.getOrCreateUser(customerId, 'gmx_buyer', 'مشتري جرامكس');
  const prevBal = user.balance;
  db.updateBalance(customerId, Number((20 - prevBal).toFixed(4)), 'test_setup');

  const tgCalls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    tgCalls.push({ method, payload });
    return { ok: true, result: { message_id: tgCalls.length } };
  });

  try {
    // 1. Instant completion via Gramix
    gramixClient.setFetchTransport(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ orderId: 'gmx_done_1', status: 'completed' }),
    }));
    const order1 = db.createOrder({
      userId: customerId,
      serviceId: pkg50.id,
      targetLink: '@gmx_buyer',
      quantity: 1,
      cost: pkg50.price,
      providerName: GRAMIX_PROVIDER_NAME,
    })!;
    const out1 = await telegramBot.dispatchStarsOrderFulfillment(order1);
    assert.equal(out1.attempted, true);
    assert.equal(out1.status, 'completed');
    assert.equal(db.getOrderById(order1.id)?.status, 'completed');
    assert.equal(db.getOrderById(order1.id)?.external_order_id, 'gmx_done_1');
    assert.equal(db.getOrderById(order1.id)?.provider_id, GRAMIX_PROVIDER_ID);

    // Ensure customer message never leaks provider name
    const custMsg1 = tgCalls.find(
      (c) => c.method === 'sendMessage' && c.payload.chat_id === customerId
    );
    assert.ok(custMsg1);
    assert.equal(String(custMsg1.payload.text || '').toLowerCase().includes('gramix'), false);

    // 2. Async processing -> excluded from SMM poll index, admin checks status -> completes!
    gramixClient.setFetchTransport(async (url) => {
      if (url.endsWith('/purchase/stars')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ orderId: 'gmx_proc_2', status: 'processing' }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ orderId: 'gmx_proc_2', status: 'completed' }),
      };
    });
    const order2 = db.createOrder({
      userId: customerId,
      serviceId: pkg50.id,
      targetLink: '@gmx_buyer',
      quantity: 1,
      cost: pkg50.price,
      providerName: GRAMIX_PROVIDER_NAME,
    })!;
    const out2 = await telegramBot.dispatchStarsOrderFulfillment(order2);
    assert.equal(out2.status, 'processing');
    assert.equal(
      db.getActiveProcessingSmmOrders(100).some((o) => o.id === order2.id),
      false,
      'Gramix Stars orders must not be picked up by the SMM poller'
    );

    // Admin presses check button -> marks order completed
    await telegramBot.handleUpdate({
      update_id: 9001,
      callback_query: {
        id: 'cq_gmx_check',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: `adm_gramix_check_${order2.id}`,
        message: { message_id: 50, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getOrderById(order2.id)?.status, 'completed');

    // 3. Failure alerts admin with retry button & keeps order processing
    gramixClient.setFetchTransport(async () => ({
      ok: false,
      status: 402,
      text: async () => JSON.stringify({ message: 'Insufficient USDT balance' }),
    }));
    const order3 = db.createOrder({
      userId: customerId,
      serviceId: pkg50.id,
      targetLink: '@gmx_buyer',
      quantity: 1,
      cost: pkg50.price,
      providerName: GRAMIX_PROVIDER_NAME,
    })!;
    const out3 = await telegramBot.dispatchStarsOrderFulfillment(order3);
    assert.equal(out3.status, 'failed');
    assert.equal(db.getOrderById(order3.id)?.status, 'processing');
    const failAlert = tgCalls.find(
      (c) =>
        c.method === 'sendMessage' &&
        c.payload.chat_id === ADMIN_ID &&
        extractInlineCallbacks(c.payload).includes(`adm_gramix_retry_${order3.id}`)
    );
    assert.ok(failAlert, 'Admin must receive retry button on Gramix failure');

    // Non-admin cannot trigger retry
    await telegramBot.handleUpdate({
      update_id: 9002,
      callback_query: {
        id: 'cq_stranger_retry',
        from: { id: 1234567, first_name: 'متطفل' },
        data: `adm_gramix_retry_${order3.id}`,
        message: { message_id: 51, chat: { id: 1234567 } },
      },
    });
    assert.equal(db.getOrderById(order3.id)?.status, 'processing');
  } finally {
    gramixClient.setFetchTransport(null);
    telegramBot.setApiTransport(null);
    db.setSetting(GRAMIX_AUTO_FULFILL_SETTING_KEY, prevAuto);
    const curBal = db.getUser(customerId)?.balance ?? 0;
    if (curBal !== prevBal) {
      db.updateBalance(customerId, Number((prevBal - curBal).toFixed(4)), 'test_cleanup');
    }
    if (prevKey === undefined) delete process.env.GRAMIX_API_KEY;
    else process.env.GRAMIX_API_KEY = prevKey;
  }
});
