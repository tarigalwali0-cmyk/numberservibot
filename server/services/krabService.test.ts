import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';
import { telegramBot, type TelegramApiResponse } from '../telegramBot.ts';
import {
  KRAB_AUTO_FULFILL_SETTING_KEY,
  KRAB_BASE_URL,
  KRAB_PROVIDER_ID,
  KRAB_PROVIDER_NAME,
  STARS_SUPPLIER_SETTING_KEY,
  krabClient,
  normalizeKrabStatus,
} from './krabService.ts';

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

test('normalizeKrabStatus maps KRAB.GG order statuses reliably', () => {
  assert.equal(normalizeKrabStatus('completed'), 'completed');
  assert.equal(normalizeKrabStatus('SUCCESS'), 'completed');
  assert.equal(normalizeKrabStatus('failed'), 'failed');
  assert.equal(normalizeKrabStatus('refunded'), 'failed');
  assert.equal(normalizeKrabStatus('processing'), 'processing');
  assert.equal(normalizeKrabStatus('pending'), 'processing');
});

test('KrabClient supports Bearer auth, test mode detection, balance, quote, check, orders, and secret redaction', async () => {
  const prevKey = process.env.KRAB_API_KEY;
  const prevGramixKey = process.env.GRAMIX_API_KEY;
  const fakeKey = 'sk_test_krab_supersecret_4321';
  process.env.KRAB_API_KEY = fakeKey;
  delete process.env.GRAMIX_API_KEY;

  const seen: Array<{ url: string; init: RequestInit }> = [];
  krabClient.setFetchTransport(async (url, init) => {
    seen.push({ url, init });
    if (url.endsWith('/balance')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, balance: 25.5, currency: 'USDT' }),
      };
    }
    if (url.includes('/price?')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, price: 1.515, currency: 'USDT' }),
      };
    }
    if (url.includes('/check?')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, valid: true, name: 'John Smith' }),
      };
    }
    if (url.endsWith('/orders')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ok: true,
            orderId: 'order-123',
            status: 'completed',
            type: 'stars',
            qty: 100,
            username: '@johnsmith',
            price: 1.515,
            settlement: 'charged',
          }),
      };
    }
    return {
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ ok: false, error: `Bad bearer ${fakeKey}` }),
    };
  });

  try {
    assert.equal(krabClient.isConfigured(), true);
    assert.equal(krabClient.isTestMode(), true);

    const bal = await krabClient.getBalance();
    assert.equal(bal.ok, true);
    if (bal.ok) {
      assert.equal(bal.balance, 25.5);
      assert.equal(bal.currency, 'USDT');
    }
    assert.equal(
      (seen[0]?.init.headers as Record<string, string>).Authorization,
      `Bearer ${fakeKey}`
    );

    const quote = await krabClient.quoteStarsPrice(100);
    assert.deepEqual(quote, { ok: true, price: 1.515, currency: 'USDT' });

    const check = await krabClient.checkRecipient('johnsmith');
    assert.equal(check.ok, true);
    if (check.ok) {
      assert.equal(check.valid, true);
      assert.equal(check.name, 'John Smith');
    }

    const order = await krabClient.purchaseStars({
      username: 'johnsmith',
      stars: 100,
      orderId: 'order-123',
    });
    assert.equal(order.ok, true);
    if (order.ok) {
      assert.equal(order.orderId, 'order-123');
      assert.equal(order.status, 'completed');
      assert.equal(order.price, 1.515);
    }
    const orderReq = seen.find((s) => s.url === `${KRAB_BASE_URL}/orders`)!;
    const body = JSON.parse(String(orderReq.init.body)) as Record<string, unknown>;
    assert.deepEqual(body, {
      type: 'stars',
      qty: 100,
      username: '@johnsmith',
      orderId: 'order-123',
    });

    // Redaction check
    const errRes = await krabClient.getOrder('not_found');
    assert.equal(errRes.ok, false);
    if (!errRes.ok) {
      assert.equal(errRes.error.includes(fakeKey), false, 'KRAB_API_KEY must be redacted');
      assert.equal(errRes.error.includes('[REDACTED]'), true);
    }
  } finally {
    krabClient.setFetchTransport(null);
    if (prevKey === undefined) delete process.env.KRAB_API_KEY;
    else process.env.KRAB_API_KEY = prevKey;
    if (prevGramixKey === undefined) delete process.env.GRAMIX_API_KEY;
    else process.env.GRAMIX_API_KEY = prevGramixKey;
  }
});

test('Telegram Stars auto-fulfillment routes to KRAB.GG, hides provider name from customer, and enforces admin RBAC', async () => {
  const prevKey = process.env.KRAB_API_KEY;
  const prevGramixKey = process.env.GRAMIX_API_KEY;
  const prevAuto = db.getSetting(KRAB_AUTO_FULFILL_SETTING_KEY, '1');
  const prevSupplier = db.getSetting(STARS_SUPPLIER_SETTING_KEY, '');
  process.env.KRAB_API_KEY = 'sk_test_krab_flow_99999';
  delete process.env.GRAMIX_API_KEY;
  db.setSetting(KRAB_AUTO_FULFILL_SETTING_KEY, '1');
  db.setSetting(STARS_SUPPLIER_SETTING_KEY, 'krab');

  const pkg50 = db.getAllServicesAdmin(true).find((s) => s.api_service_id === 'stars:50');
  assert.ok(pkg50);
  const customerId = 55443322;
  const user = db.getOrCreateUser(customerId, 'stars_buyer_test', 'مشتري كراب');
  const prevBal = user.balance;
  db.updateBalance(customerId, Number((20 - prevBal).toFixed(4)), 'test_setup');

  const tgCalls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    tgCalls.push({ method, payload });
    return { ok: true, result: { message_id: tgCalls.length } };
  });

  try {
    assert.equal(telegramBot.resolveActiveStarsSupplier(), 'krab');

    // 1. Instant completion via KRAB.GG
    krabClient.setFetchTransport(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({ ok: true, orderId: 'krab_done_1', status: 'completed', price: 0.75 }),
    }));
    const order1 = db.createOrder({
      userId: customerId,
      serviceId: pkg50.id,
      targetLink: '@stars_buyer_test',
      quantity: 1,
      cost: pkg50.price,
      providerName: KRAB_PROVIDER_NAME,
    })!;
    const out1 = await telegramBot.dispatchStarsOrderFulfillment(order1);
    assert.equal(out1.attempted, true);
    assert.equal(out1.supplier, 'krab');
    assert.equal(out1.status, 'completed');
    assert.equal(db.getOrderById(order1.id)?.status, 'completed');
    assert.equal(db.getOrderById(order1.id)?.provider_id, KRAB_PROVIDER_ID);

    const custMsg1 = tgCalls.find(
      (c) => c.method === 'sendMessage' && c.payload.chat_id === customerId
    );
    assert.ok(custMsg1);
    assert.equal(String(custMsg1.payload.text || '').toLowerCase().includes('krab'), false);

    // 2. Async processing -> excluded from SMM poll index, admin checks -> completes
    krabClient.setFetchTransport(async (url) => {
      if (url.endsWith('/orders')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, orderId: 'krab_proc_2', status: 'processing' }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, orderId: 'krab_proc_2', status: 'completed' }),
      };
    });
    const order2 = db.createOrder({
      userId: customerId,
      serviceId: pkg50.id,
      targetLink: '@stars_buyer_test',
      quantity: 1,
      cost: pkg50.price,
      providerName: KRAB_PROVIDER_NAME,
    })!;
    const out2 = await telegramBot.dispatchStarsOrderFulfillment(order2);
    assert.equal(out2.status, 'processing');
    assert.equal(
      db.getActiveProcessingSmmOrders(100).some((o) => o.id === order2.id),
      false,
      'KRAB.GG Stars orders must not be picked up by the SMM poller'
    );

    await telegramBot.handleUpdate({
      update_id: 9501,
      callback_query: {
        id: 'cq_krab_check',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: `adm_krab_check_${order2.id}`,
        message: { message_id: 60, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getOrderById(order2.id)?.status, 'completed');

    // 3. Failure alerts admin with retry button; stranger cannot retry
    krabClient.setFetchTransport(async () => ({
      ok: false,
      status: 402,
      text: async () => JSON.stringify({ ok: false, error: 'Insufficient balance' }),
    }));
    const order3 = db.createOrder({
      userId: customerId,
      serviceId: pkg50.id,
      targetLink: '@stars_buyer_test',
      quantity: 1,
      cost: pkg50.price,
      providerName: KRAB_PROVIDER_NAME,
    })!;
    const out3 = await telegramBot.dispatchStarsOrderFulfillment(order3);
    assert.equal(out3.status, 'failed');
    const failAlert = tgCalls.find(
      (c) =>
        c.method === 'sendMessage' &&
        c.payload.chat_id === ADMIN_ID &&
        extractInlineCallbacks(c.payload).includes(`adm_krab_retry_${order3.id}`)
    );
    assert.ok(failAlert);

    await telegramBot.handleUpdate({
      update_id: 9502,
      callback_query: {
        id: 'cq_stranger_krab_retry',
        from: { id: 9876543, first_name: 'متطفل' },
        data: `adm_krab_retry_${order3.id}`,
        message: { message_id: 61, chat: { id: 9876543 } },
      },
    });
    assert.equal(db.getOrderById(order3.id)?.status, 'processing');
  } finally {
    krabClient.setFetchTransport(null);
    telegramBot.setApiTransport(null);
    db.setSetting(KRAB_AUTO_FULFILL_SETTING_KEY, prevAuto);
    db.setSetting(STARS_SUPPLIER_SETTING_KEY, prevSupplier);
    const curBal = db.getUser(customerId)?.balance ?? 0;
    if (curBal !== prevBal) {
      db.updateBalance(customerId, Number((prevBal - curBal).toFixed(4)), 'test_cleanup');
    }
    if (prevKey === undefined) delete process.env.KRAB_API_KEY;
    else process.env.KRAB_API_KEY = prevKey;
    if (prevGramixKey === undefined) delete process.env.GRAMIX_API_KEY;
    else process.env.GRAMIX_API_KEY = prevGramixKey;
  }
});

test('KrabClient prefers sk_live_ key placed in secondary secret over old sk_test_ without leaking into Gramix', async () => {
  const { gramixClient } = await import('./gramixService.ts');
  const prevKrab = process.env.KRAB_API_KEY;
  const prevGramix = process.env.GRAMIX_API_KEY;
  try {
    process.env.KRAB_API_KEY = 'sk_test_old_revoked_12345';
    process.env.GRAMIX_API_KEY = 'sk_live_new_production_67890';
    assert.equal(krabClient.getApiKey(), 'sk_live_new_production_67890');
    assert.equal(krabClient.isTestMode(), false);
    assert.equal(gramixClient.isConfigured(), false);
  } finally {
    if (prevKrab === undefined) delete process.env.KRAB_API_KEY;
    else process.env.KRAB_API_KEY = prevKrab;
    if (prevGramix === undefined) delete process.env.GRAMIX_API_KEY;
    else process.env.GRAMIX_API_KEY = prevGramix;
  }
});

