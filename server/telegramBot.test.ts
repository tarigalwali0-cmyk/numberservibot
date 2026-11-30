import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_ID, isPlaceholderValue, normalizeChannelId } from './config';
import { db } from './db';
import { telegramBot, type TelegramApiResponse } from './telegramBot';

interface RecordedCall {
  method: string;
  payload: Record<string, unknown>;
}

function setupMockTransport() {
  const calls: RecordedCall[] = [];
  telegramBot.clearConversations();
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    if (method === 'getChatMember') {
      return { ok: true, result: { status: 'member' } };
    }
    return { ok: true, result: { message_id: calls.length } };
  });
  return calls;
}

test('Telegram /start registers referred user and sends full main menu', async () => {
  const calls = setupMockTransport();
  const newTgId = 777111222;
  const adminBalBefore = db.getUser(ADMIN_ID)!.balance;

  await telegramBot.handleUpdate({
    update_id: 1,
    message: {
      message_id: 10,
      chat: { id: newTgId },
      from: { id: newTgId, first_name: 'طارق', username: 'tariq_test' },
      text: `/start ref_${ADMIN_ID}`,
    },
  });

  const user = db.getUser(newTgId);
  assert.ok(user, 'New user should be created');
  assert.equal(user.first_name, 'طارق');
  assert.ok(db.getUser(ADMIN_ID)!.balance > adminBalBefore, 'Referrer should receive reward');

  const sent = calls.find((c) => c.method === 'sendMessage' && c.payload.chat_id === newTgId);
  assert.ok(sent, 'Welcome message should be sent');
  const kb = (sent.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> })
    .inline_keyboard;
  const callbacks = kb.flat().map((b) => b.callback_data);
  assert.ok(callbacks.includes('categories_menu'));
  assert.ok(callbacks.includes('deposit_menu'));
  assert.ok(callbacks.includes('my_profile'));
  assert.ok(callbacks.includes('my_orders'));
  assert.ok(callbacks.includes('my_referral'));
  assert.ok(callbacks.includes('contact_support'));
});

test('Telegram deposit receipt photo notifies admin and approval credits balance', async () => {
  const calls = setupMockTransport();
  const userId = 500100200;
  const beforeBal = db.getUser(userId)!.balance;

  await telegramBot.handleUpdate({
    update_id: 2,
    callback_query: {
      id: 'cq_dep',
      from: { id: userId, first_name: 'أحمد' },
      data: 'start_submit_receipt_kuraimi',
      message: { message_id: 20, chat: { id: userId } },
    },
  });

  await telegramBot.handleUpdate({
    update_id: 3,
    message: {
      message_id: 21,
      chat: { id: userId },
      from: { id: userId, first_name: 'أحمد', username: 'ahmed_user' },
      caption: '12.50',
      photo: [{ file_id: 'photo_file_123' }],
    },
  });

  const adminPhoto = calls.find((c) => c.method === 'sendPhoto' && c.payload.chat_id === ADMIN_ID);
  assert.ok(adminPhoto, 'Admin should receive deposit photo with approve/reject buttons');

  const latestDeposit = db.getDeposits(userId)[0];
  assert.equal(latestDeposit.amount, 12.5);
  assert.equal(latestDeposit.status, 'pending');

  // Admin approves deposit
  await telegramBot.handleUpdate({
    update_id: 4,
    callback_query: {
      id: 'cq_appr',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: `adm_appr_dep_${latestDeposit.id}`,
      message: { message_id: 22, chat: { id: ADMIN_ID }, caption: 'طلب شحن' },
    },
  });

  assert.equal(db.getDeposit(latestDeposit.id)?.status, 'approved');
  assert.equal(db.getUser(userId)!.balance, Number((beforeBal + 12.5).toFixed(2)));
});

test('Telegram SMM purchase deducts balance, creates order, and forwards notification to public channel', async () => {
  const calls = setupMockTransport();
  db.setSetting('public_channel_id', '-1006030566028');
  const beforeBal = db.getUser(ADMIN_ID)!.balance;

  await telegramBot.handleUpdate({
    update_id: 5,
    callback_query: {
      id: 'cq_order',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'order_start_5',
      message: { message_id: 30, chat: { id: ADMIN_ID } },
    },
  });

  await telegramBot.handleUpdate({
    update_id: 6,
    message: {
      message_id: 31,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: 'https://instagram.com/numberservi_official',
    },
  });

  await telegramBot.handleUpdate({
    update_id: 7,
    message: {
      message_id: 32,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: '200',
    },
  });

  assert.equal(db.getUser(ADMIN_ID)!.balance, Number((beforeBal - 1.6).toFixed(2)));
  const channelPost = calls.find(
    (c) => c.method === 'sendMessage' && c.payload.chat_id === -1006030566028
  );
  assert.ok(channelPost, 'Public channel should receive purchase notification');
  const msgText = String(channelPost.payload.text);
  assert.match(msgText, /نوع الخدمة:/);
  assert.match(msgText, /السعر: \$1\.60/);
  assert.match(msgText, /الكمية: 200/);
  assert.match(msgText, /الحالة:/);
});

test('Telegram /admin dashboard opens with full controls and /cancel exits conversations', async () => {
  const calls = setupMockTransport();

  await telegramBot.handleUpdate({
    update_id: 8,
    message: {
      message_id: 40,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: '/admin',
    },
  });

  const adminMsg = calls.find((c) => c.method === 'sendMessage' && c.payload.chat_id === ADMIN_ID);
  assert.ok(adminMsg);
  const kb = (adminMsg.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> })
    .inline_keyboard;
  const callbacks = kb.flat().map((b) => b.callback_data);
  assert.ok(callbacks.includes('adm_manage_cats'));
  assert.ok(callbacks.includes('adm_manage_services'));
  assert.ok(callbacks.includes('adm_manage_payments'));
  assert.ok(callbacks.includes('adm_manage_texts'));
  assert.ok(callbacks.includes('adm_herosms_menu'));
  assert.ok(callbacks.includes('adm_jap_menu'));
  assert.ok(callbacks.includes('adm_start_broadcast'));
  assert.ok(callbacks.includes('adm_manage_channels'));

  // Enter conversation then /cancel
  await telegramBot.handleUpdate({
    update_id: 9,
    callback_query: {
      id: 'cq_bal',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_start_edit_bal',
      message: { message_id: 41, chat: { id: ADMIN_ID } },
    },
  });
  await telegramBot.handleUpdate({
    update_id: 10,
    message: {
      message_id: 42,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: '/cancel',
    },
  });
  const cancelReply = calls[calls.length - 1];
  assert.match(String(cancelReply.payload.text), /تم إلغاء العملية/);

  telegramBot.setApiTransport(null);
});

test('config normalizes 100... Telegram channel IDs and detects placeholder URLs', () => {
  assert.equal(normalizeChannelId('1006030566028'), '-1006030566028');
  assert.equal(normalizeChannelId('-1006030566028'), '-1006030566028');
  assert.equal(isPlaceholderValue('https://t.me/your_channel_invite_link'), true);
  assert.equal(isPlaceholderValue('-100xxxxxxxxxx'), true);
  assert.equal(isPlaceholderValue('https://t.me/numberservicbot'), false);
});
