import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TELEGRAM_STARS_PACKAGES,
  TELEGRAM_STARS_BUILTIN_ACTION,
  TELEGRAM_STARS_CATEGORY_NAME,
  TELEGRAM_STARS_PAY_CURRENCY,
  TELEGRAM_STARS_TOPUP_ENABLED_KEY,
  TELEGRAM_STARS_TOPUP_RATE_KEY,
  buildStarsTopupPayload,
  computeUsdForStars,
  isTelegramStarsService,
  normalizeTelegramStarsUsername,
  parseStarsCountFromApiServiceId,
  parseStarsTopupPayload,
  resolveStarsTopupUsdPerStar,
} from '../../shared/telegramStars.ts';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';
import { telegramBot, type TelegramApiResponse } from '../telegramBot.ts';

type RecordedCall = { method: string; payload: Record<string, unknown> };

function findLastCall(
  calls: RecordedCall[],
  predicate: (call: RecordedCall) => boolean
): RecordedCall | undefined {
  for (let i = calls.length - 1; i >= 0; i--) {
    if (predicate(calls[i])) return calls[i];
  }
  return undefined;
}

function setExactUserBalance(userId: number, target: number): void {
  const current = db.getUser(userId)?.balance ?? 0;
  const delta = Number((target - current).toFixed(4));
  if (delta !== 0) {
    db.updateBalance(userId, delta, 'test_setup');
  }
}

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

test('normalizeTelegramStarsUsername validates valid formats and rejects unsafe or invalid inputs', () => {
  assert.deepEqual(normalizeTelegramStarsUsername('@ahmed_store'), {
    ok: true,
    username: 'ahmed_store',
    display: '@ahmed_store',
  });
  assert.deepEqual(normalizeTelegramStarsUsername('Ahmed123'), {
    ok: true,
    username: 'Ahmed123',
    display: '@Ahmed123',
  });
  assert.deepEqual(normalizeTelegramStarsUsername('https://t.me/stars_buyer'), {
    ok: true,
    username: 'stars_buyer',
    display: '@stars_buyer',
  });
  assert.deepEqual(normalizeTelegramStarsUsername('t.me/stars_buyer/123'), {
    ok: true,
    username: 'stars_buyer',
    display: '@stars_buyer',
  });

  // Invalid inputs
  assert.equal(normalizeTelegramStarsUsername('').ok, false);
  assert.equal(normalizeTelegramStarsUsername('@abc').ok, false); // too short (<5)
  assert.equal(normalizeTelegramStarsUsername('@1invalid').ok, false); // starts with digit
  assert.equal(normalizeTelegramStarsUsername('@bad-user').ok, false); // hyphen forbidden
  assert.equal(normalizeTelegramStarsUsername('javascript:alert(1)').ok, false);
  assert.equal(normalizeTelegramStarsUsername('data:text/html,hi').ok, false);
  assert.equal(normalizeTelegramStarsUsername('https://evil.example/ahmed_store').ok, false);
});

test('Telegram Stars catalog helper functions identify stars services accurately', () => {
  assert.equal(parseStarsCountFromApiServiceId('stars:500'), 500);
  assert.equal(parseStarsCountFromApiServiceId('STARS:1000'), 1000);
  assert.equal(parseStarsCountFromApiServiceId('stars:0'), null);
  assert.equal(parseStarsCountFromApiServiceId('wa'), null);
  assert.equal(isTelegramStarsService({ api_service_id: 'stars:50' }), true);
  assert.equal(isTelegramStarsService({ provider_name: 'Telegram Stars' }), true);
  assert.equal(isTelegramStarsService({ api_service_id: 'wa', provider_name: 'GrizzlySMS' }), false);
});

test('db.ensureTelegramStarsCatalog is idempotent and preserves admin price edits', () => {
  db.ensureTelegramStarsCatalog();

  const starsCat = db.getCategories().find((c) => c.name === TELEGRAM_STARS_CATEGORY_NAME);
  assert.ok(starsCat, 'Telegram Stars category should exist');

  const starsServices = db
    .getAllServicesAdmin(true)
    .filter((s) => isTelegramStarsService(s) && parseStarsCountFromApiServiceId(s.api_service_id) !== null);
  assert.equal(
    starsServices.length,
    DEFAULT_TELEGRAM_STARS_PACKAGES.length,
    'Should seed all default Telegram Stars packages without duplication'
  );

  // Default bot menu template must include the stars_menu button
  db.resetDefaultBotButtons();
  const starsBtn = db
    .getBotButtons(true)
    .find((b) => b.target_type === 'builtin' && b.target_value === TELEGRAM_STARS_BUILTIN_ACTION);
  assert.ok(starsBtn, 'Default main menu should include a button targeting stars_menu');

  // Customize a price and re-run ensureTelegramStarsCatalog
  const pkg100 = starsServices.find((s) => s.api_service_id === 'stars:100');
  assert.ok(pkg100);
  const originalPrice = pkg100.price;
  db.updateService(pkg100.id, { price: 2.35 });

  try {
    const changed = db.ensureTelegramStarsCatalog();
    assert.equal(changed, false, 'Re-running ensureTelegramStarsCatalog must be a no-op');
    const after = db.getServiceById(pkg100.id);
    assert.equal(after?.price, 2.35, 'Admin-edited price must not be overwritten');
    const afterCount = db
      .getAllServicesAdmin(true)
      .filter((s) => isTelegramStarsService(s) && parseStarsCountFromApiServiceId(s.api_service_id) !== null).length;
    assert.equal(afterCount, DEFAULT_TELEGRAM_STARS_PACKAGES.length);
  } finally {
    db.updateService(pkg100.id, { price: originalPrice });
  }
});

test('Telegram Stars bot flow supports validation, purchase, admin RBAC, completion, and refund', async () => {
  const calls: RecordedCall[] = [];
  const customerId = 99445566;
  const customerUsername = 'stars_customer';
  const strangerId = 88776655;

  const pkg50 = db.getAllServicesAdmin(true).find((s) => s.api_service_id === 'stars:50');
  assert.ok(pkg50, '50 stars package must exist');

  const user = db.getOrCreateUser(customerId, customerUsername, 'عميل النجوم');
  const prevBalance = user.balance;
  const prevMaintenance = db.getSetting('maintenance_mode', '0');
  const prevHumanVerify = db.getSetting('human_verification_enabled', '0');
  db.setSetting('maintenance_mode', '0');
  db.setSetting('human_verification_enabled', '0');
  setExactUserBalance(customerId, 10);

  telegramBot.clearConversations();
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    if (method === 'getChatMember') return { ok: true, result: { status: 'member' } };
    return { ok: true, result: { message_id: calls.length } };
  });

  try {
    // 1. Open stars_menu
    await telegramBot.handleUpdate({
      update_id: 7001,
      callback_query: {
        id: 'cq_stars_menu',
        from: { id: customerId, username: customerUsername, first_name: 'عميل النجوم' },
        data: 'stars_menu',
        message: { message_id: 10, chat: { id: customerId } },
      },
    });
    const menuEdit = findLastCall(
      calls,
      (c) => c.method === 'editMessageText' || c.method === 'sendMessage'
    );
    assert.ok(menuEdit);
    const menuCbs = extractInlineCallbacks(menuEdit.payload);
    assert.ok(menuCbs.includes(`stars_pkg_${pkg50.id}`), 'Menu must expose stars_pkg button');

    // 2. Select 50 stars package -> prompts for username + offers stars_self_
    await telegramBot.handleUpdate({
      update_id: 7002,
      callback_query: {
        id: 'cq_stars_pkg',
        from: { id: customerId, username: customerUsername, first_name: 'عميل النجوم' },
        data: `stars_pkg_${pkg50.id}`,
        message: { message_id: 10, chat: { id: customerId } },
      },
    });
    const promptMsg = findLastCall(
      calls,
      (c) => c.method === 'editMessageText' || c.method === 'sendMessage'
    );
    assert.ok(promptMsg);
    assert.ok(
      extractInlineCallbacks(promptMsg.payload).includes(`stars_self_${pkg50.id}`),
      'Should offer one-tap self delivery button when user has a valid @username'
    );

    // 3. Invalid username keeps conversation open with warning
    await telegramBot.handleUpdate({
      update_id: 7003,
      message: {
        message_id: 11,
        chat: { id: customerId },
        from: { id: customerId, username: customerUsername, first_name: 'عميل النجوم' },
        text: 'bad!',
      },
    });
    const errMsg = findLastCall(calls, (c) => c.method === 'sendMessage');
    assert.ok(String(errMsg?.payload.text || '').includes('غير صالح'));

    // 4. Valid username renders confirmation screen with authoritative server price
    await telegramBot.handleUpdate({
      update_id: 7004,
      message: {
        message_id: 12,
        chat: { id: customerId },
        from: { id: customerId, username: customerUsername, first_name: 'عميل النجوم' },
        text: 'https://t.me/recipient_vip',
      },
    });
    const confirmScreen = findLastCall(
      calls,
      (c) => c.method === 'sendMessage' || c.method === 'editMessageText'
    );
    assert.ok(confirmScreen);
    assert.ok(String(confirmScreen.payload.text || '').includes('@recipient_vip'));
    assert.ok(extractInlineCallbacks(confirmScreen.payload).includes(`stars_confirm_${pkg50.id}`));

    // 5. Confirm purchase -> deducts exact server price & notifies admin
    const beforeOrders = new Set(db.getUserOrders(customerId, 50).map((o) => o.id));
    await telegramBot.handleUpdate({
      update_id: 7005,
      callback_query: {
        id: 'cq_stars_confirm_1',
        from: { id: customerId, username: customerUsername, first_name: 'عميل النجوم' },
        data: `stars_confirm_${pkg50.id}`,
        message: { message_id: 13, chat: { id: customerId } },
      },
    });
    const order1 = db.getUserOrders(customerId, 50).find((o) => !beforeOrders.has(o.id));
    assert.ok(order1, 'Order 1 must be created');
    assert.equal(order1.status, 'processing');
    assert.equal(order1.cost, pkg50.price);
    assert.equal(order1.target_link, '@recipient_vip');
    assert.equal(db.getUser(customerId)?.balance, Number((10 - pkg50.price).toFixed(4)));

    const adminAlert1 = calls.find(
      (c) =>
        c.method === 'sendMessage' &&
        c.payload.chat_id === ADMIN_ID &&
        extractInlineCallbacks(c.payload).includes(`adm_ord_done_${order1.id}`)
    );
    assert.ok(adminAlert1, 'Admin must receive notification with adm_ord_done_ and adm_ord_ref_ buttons');
    assert.ok(extractInlineCallbacks(adminAlert1.payload).includes(`adm_ord_ref_${order1.id}`));

    // 6. Non-admin pressing adm_ord_done_ must be denied
    await telegramBot.handleUpdate({
      update_id: 7006,
      callback_query: {
        id: 'cq_stranger_done',
        from: { id: strangerId, first_name: 'متطفل' },
        data: `adm_ord_done_${order1.id}`,
        message: { message_id: 99, chat: { id: strangerId } },
      },
    });
    assert.equal(db.getOrderById(order1.id)?.status, 'processing', 'Non-admin cannot complete order');

    // 7. Admin completes order 1
    await telegramBot.handleUpdate({
      update_id: 7007,
      callback_query: {
        id: 'cq_admin_done_1',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: `adm_ord_done_${order1.id}`,
        message: { message_id: 20, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getOrderById(order1.id)?.status, 'completed');
    const customerCompletedMsg = findLastCall(
      calls,
      (c) => c.method === 'sendMessage' && c.payload.chat_id === customerId
    );
    assert.ok(String(customerCompletedMsg?.payload.text || '').includes(`#${order1.id}`));

    // 8. Second order via stars_self_ -> admin refunds 100%
    const balBefore2 = db.getUser(customerId)?.balance ?? 0;
    await telegramBot.handleUpdate({
      update_id: 7008,
      callback_query: {
        id: 'cq_stars_self_2',
        from: { id: customerId, username: customerUsername, first_name: 'عميل النجوم' },
        data: `stars_self_${pkg50.id}`,
        message: { message_id: 14, chat: { id: customerId } },
      },
    });
    const beforeOrders2 = new Set(db.getUserOrders(customerId, 50).map((o) => o.id));
    await telegramBot.handleUpdate({
      update_id: 7009,
      callback_query: {
        id: 'cq_stars_confirm_2',
        from: { id: customerId, username: customerUsername, first_name: 'عميل النجوم' },
        data: `stars_confirm_${pkg50.id}`,
        message: { message_id: 14, chat: { id: customerId } },
      },
    });
    const order2 = db.getUserOrders(customerId, 50).find((o) => !beforeOrders2.has(o.id));
    assert.ok(order2);
    assert.equal(order2.target_link, `@${customerUsername}`);

    await telegramBot.handleUpdate({
      update_id: 7010,
      callback_query: {
        id: 'cq_admin_ref_2',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: `adm_ord_ref_${order2.id}`,
        message: { message_id: 21, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getOrderById(order2.id)?.status, 'cancelled');
    assert.equal(
      Number((db.getUser(customerId)?.balance ?? 0).toFixed(4)),
      Number(balBefore2.toFixed(4)),
      'Admin refund must restore 100% of deducted amount'
    );
  } finally {
    telegramBot.setApiTransport(null);
    telegramBot.clearConversations();
    setExactUserBalance(customerId, prevBalance);
    db.setSetting('maintenance_mode', prevMaintenance);
    db.setSetting('human_verification_enabled', prevHumanVerify);
  }
});

test('Telegram Stars XTR payload and conversion rate helpers clamp safely', () => {
  assert.equal(resolveStarsTopupUsdPerStar('invalid'), 0.013);
  assert.equal(resolveStarsTopupUsdPerStar('0'), 0.013);
  assert.equal(resolveStarsTopupUsdPerStar('99'), 0.5);
  assert.equal(resolveStarsTopupUsdPerStar('0.0001'), 0.001);
  assert.equal(computeUsdForStars(100, 0.013), 1.3);
  assert.equal(computeUsdForStars(1000, 0.015), 15);

  const payload = buildStarsTopupPayload(123456, 250, 'abc_99');
  assert.deepEqual(parseStarsTopupPayload(payload), {
    userId: 123456,
    stars: 250,
    nonce: 'abc_99',
  });
  assert.equal(parseStarsTopupPayload('stars_topup:123:0:abc'), null);
  assert.equal(parseStarsTopupPayload('stars_topup:123:999999:abc'), null);
  assert.equal(parseStarsTopupPayload('bad_payload'), null);
});

test('Official Telegram Stars (XTR) wallet top-up handles sendInvoice, pre_checkout_query, successful_payment, and replay protection', async () => {
  const calls: RecordedCall[] = [];
  const payerId = 77665544;
  const user = db.getOrCreateUser(payerId, 'xtr_payer', 'دافع النجوم');
  const prevBalance = user.balance;
  const prevMaintenance = db.getSetting('maintenance_mode', '0');
  const prevHumanVerify = db.getSetting('human_verification_enabled', '0');
  const prevEnabled = db.getSetting(TELEGRAM_STARS_TOPUP_ENABLED_KEY, '1');
  const prevRate = db.getSetting(TELEGRAM_STARS_TOPUP_RATE_KEY, '0.013');

  db.setSetting('maintenance_mode', '0');
  db.setSetting('human_verification_enabled', '0');
  db.setSetting(TELEGRAM_STARS_TOPUP_ENABLED_KEY, '1');
  db.setSetting(TELEGRAM_STARS_TOPUP_RATE_KEY, '0.02');
  setExactUserBalance(payerId, 5);

  telegramBot.clearConversations();
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    if (method === 'getChatMember') return { ok: true, result: { status: 'member' } };
    return { ok: true, result: { message_id: calls.length } };
  });

  try {
    // 1. Deposit menu includes stars_pay_menu button
    await telegramBot.handleUpdate({
      update_id: 8001,
      callback_query: {
        id: 'cq_dep',
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        data: 'deposit_menu',
        message: { message_id: 1, chat: { id: payerId } },
      },
    });
    const depMenu = findLastCall(
      calls,
      (c) => c.method === 'editMessageText' || c.method === 'sendMessage'
    );
    assert.ok(depMenu);
    assert.ok(extractInlineCallbacks(depMenu.payload).includes('stars_pay_menu'));

    // 2. Open stars_pay_menu and choose 100 stars -> sends official XTR invoice
    await telegramBot.handleUpdate({
      update_id: 8002,
      callback_query: {
        id: 'cq_xtr_menu',
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        data: 'stars_pay_menu',
        message: { message_id: 1, chat: { id: payerId } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 8003,
      callback_query: {
        id: 'cq_xtr_100',
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        data: 'stars_pay_amt_100',
        message: { message_id: 1, chat: { id: payerId } },
      },
    });

    const invoiceCall = findLastCall(calls, (c) => c.method === 'sendInvoice');
    assert.ok(invoiceCall, 'Must invoke official sendInvoice API');
    assert.equal(invoiceCall.payload.currency, TELEGRAM_STARS_PAY_CURRENCY);
    assert.equal(invoiceCall.payload.provider_token, '');
    const invoicePayload = String(invoiceCall.payload.payload);
    const prices = invoiceCall.payload.prices as Array<{ amount: number }>;
    assert.equal(prices[0]?.amount, 100);

    // 3. Reject tampered pre_checkout_query (wrong total_amount)
    await telegramBot.handleUpdate({
      update_id: 8004,
      pre_checkout_query: {
        id: 'pcq_bad',
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        currency: 'XTR',
        total_amount: 50,
        invoice_payload: invoicePayload,
      },
    });
    const badAnswer = findLastCall(calls, (c) => c.method === 'answerPreCheckoutQuery');
    assert.equal(badAnswer?.payload.ok, false);

    // 4. Approve valid pre_checkout_query
    await telegramBot.handleUpdate({
      update_id: 8005,
      pre_checkout_query: {
        id: 'pcq_ok',
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        currency: 'XTR',
        total_amount: 100,
        invoice_payload: invoicePayload,
      },
    });
    const okAnswer = findLastCall(calls, (c) => c.method === 'answerPreCheckoutQuery');
    assert.equal(okAnswer?.payload.ok, true);

    // 5. successful_payment credits exact $2.00 (100 * 0.02) and notifies customer + admin
    const chargeId = `xtr_charge_test_${Date.now()}`;
    await telegramBot.handleUpdate({
      update_id: 8006,
      message: {
        message_id: 20,
        chat: { id: payerId },
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        successful_payment: {
          currency: 'XTR',
          total_amount: 100,
          invoice_payload: invoicePayload,
          telegram_payment_charge_id: chargeId,
        },
      },
    });
    assert.equal(db.getUser(payerId)?.balance, 7);
    const adminNotif = calls.find(
      (c) =>
        c.method === 'sendMessage' &&
        c.payload.chat_id === ADMIN_ID &&
        String(c.payload.text || '').includes(chargeId)
    );
    assert.ok(adminNotif, 'Admin must be notified of XTR deposit');

    // 6. Replay of the exact same chargeId must NOT double-credit
    await telegramBot.handleUpdate({
      update_id: 8007,
      message: {
        message_id: 21,
        chat: { id: payerId },
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        successful_payment: {
          currency: 'XTR',
          total_amount: 100,
          invoice_payload: invoicePayload,
          telegram_payment_charge_id: chargeId,
        },
      },
    });
    assert.equal(db.getUser(payerId)?.balance, 7, 'Duplicate chargeId must not double-credit');

    // 7. Custom star amount flow validates and calls sendInvoice
    await telegramBot.handleUpdate({
      update_id: 8008,
      callback_query: {
        id: 'cq_xtr_custom',
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        data: 'stars_pay_custom',
        message: { message_id: 1, chat: { id: payerId } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 8009,
      message: {
        message_id: 22,
        chat: { id: payerId },
        from: { id: payerId, username: 'xtr_payer', first_name: 'دافع النجوم' },
        text: '250',
      },
    });
    const customInvoice = findLastCall(calls, (c) => c.method === 'sendInvoice');
    assert.equal((customInvoice?.payload.prices as Array<{ amount: number }>)[0]?.amount, 250);
  } finally {
    telegramBot.setApiTransport(null);
    telegramBot.clearConversations();
    setExactUserBalance(payerId, prevBalance);
    db.setSetting('maintenance_mode', prevMaintenance);
    db.setSetting('human_verification_enabled', prevHumanVerify);
    db.setSetting(TELEGRAM_STARS_TOPUP_ENABLED_KEY, prevEnabled);
    db.setSetting(TELEGRAM_STARS_TOPUP_RATE_KEY, prevRate);
  }
});

test('telegramBot.sendAdminPreviewCard sends formatted preview strictly to ADMIN_ID with styled buttons', async () => {
  const calls: RecordedCall[] = [];
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    return { ok: true, result: { message_id: calls.length } };
  });

  try {
    const res = await telegramBot.sendAdminPreviewCard('معاينة تجريبية لرسالة النجوم', [
      [{ text: '✅ تأكيد', style: 'success' }, { text: '❌ إلغاء', style: 'danger' }],
    ]);
    assert.equal(res.ok, true);
    const sendCall = findLastCall(calls, (c) => c.method === 'sendMessage');
    assert.ok(sendCall, 'Must call sendMessage');
    assert.equal(sendCall.payload.chat_id, ADMIN_ID);
    assert.equal(sendCall.payload.text, 'معاينة تجريبية لرسالة النجوم');
    const cbs = extractInlineCallbacks(sendCall.payload);
    assert.equal(cbs.length, 2);
  } finally {
    telegramBot.setApiTransport(null);
  }
});

