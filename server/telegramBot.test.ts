import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_ID, isPlaceholderValue, normalizeChannelId } from './config';
import { db } from './db';
import { smsClient } from './services/smsService';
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

test('Telegram /start registers referred user cleanly with cleared menu and renders full menu after restoring defaults', async () => {
  const calls = setupMockTransport();
  const newTgId = 777111222;
  const adminBalBefore = db.getUser(ADMIN_ID)!.balance;

  // Startup defaults have all Telegram main-menu buttons cleared for step-by-step building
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

  const initialSent = calls.find((c) => c.method === 'sendMessage' && c.payload.chat_id === newTgId);
  assert.ok(initialSent, 'Welcome message should be sent even when menu is cleared');
  const initialKb = (
    initialSent.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> } | undefined
  )?.inline_keyboard ?? [];
  assert.equal(initialKb.flat().length, 0, 'Startup main menu starts cleared with zero buttons');

  // Restoring defaults populates the full default main menu
  db.resetDefaultBotButtons();
  try {
    await telegramBot.handleUpdate({
      update_id: 1001,
      message: {
        message_id: 11,
        chat: { id: newTgId },
        from: { id: newTgId, first_name: 'طارق', username: 'tariq_test' },
        text: '/start',
      },
    });
    const sent = [...calls]
      .reverse()
      .find((c) => c.method === 'sendMessage' && c.payload.chat_id === newTgId);
    assert.ok(sent, 'Welcome message should be sent');
    const kb = (sent.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> })
      .inline_keyboard;
    const callbacks = kb.flat().map((b) => b.callback_data);
    assert.equal(
      callbacks.includes('categories_menu'),
      false,
      'Regular Telegram users must not see categories_menu'
    );
    assert.ok(callbacks.includes('deposit_menu'));
    assert.ok(callbacks.includes('my_profile'));
    assert.ok(callbacks.includes('my_orders'));
    assert.ok(callbacks.includes('my_referral'));
    assert.ok(callbacks.includes('contact_support'));
  } finally {
    db.clearAllBotButtons();
  }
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

test('Telegram /admin can hide/show categories and edit category custom text manually', async () => {
  const calls = setupMockTransport();
  const originalCat = db.getCategoryById(1)!;
  const originalActive = originalCat.is_active;
  const originalDesc = originalCat.description;

  try {
    // 1. Open manage categories
    await telegramBot.handleUpdate({
      update_id: 100,
      callback_query: {
        id: 'cq_m_cats',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'adm_manage_cats',
        message: { message_id: 50, chat: { id: ADMIN_ID } },
      },
    });
    const manageEdit = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(manageEdit);
    const manageCallbacks = (
      manageEdit.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }
    ).inline_keyboard
      .flat()
      .map((b) => b.callback_data);
    assert.ok(manageCallbacks.includes('adm_cat_opts_1'));
    assert.ok(manageCallbacks.includes('adm_psec_herosms'));
    assert.ok(manageCallbacks.includes('adm_psec_jap'));

    // 2. Toggle hide category #1
    await telegramBot.handleUpdate({
      update_id: 101,
      callback_query: {
        id: 'cq_hide_cat',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'adm_toggle_cat_1',
        message: { message_id: 50, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getCategoryById(1)!.is_active, false);

    // Admin testing categories_menu should NOT see hidden cat_1, and regular customer is blocked from categories
    await telegramBot.handleUpdate({
      update_id: 102,
      callback_query: {
        id: 'cq_adm_cats',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'categories_menu',
        message: { message_id: 51, chat: { id: ADMIN_ID } },
      },
    });
    const admCatsEdit = [...calls].reverse().find((c) => c.method === 'editMessageText');
    const admCallbacks = (
      admCatsEdit!.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }
    ).inline_keyboard
      .flat()
      .map((b) => b.callback_data);
    assert.equal(admCallbacks.includes('cat_1'), false);

    await telegramBot.handleUpdate({
      update_id: 1021,
      callback_query: {
        id: 'cq_cust_cats_blocked',
        from: { id: 500100200, first_name: 'أحمد' },
        data: 'categories_menu',
        message: { message_id: 51, chat: { id: 500100200 } },
      },
    });
    const custBlockedEdit = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(String(custBlockedEdit?.payload.text ?? '').includes('الأقسام مخفية عن المستخدمين'));

    // 3. Re-show category #1
    await telegramBot.handleUpdate({
      update_id: 103,
      callback_query: {
        id: 'cq_show_cat',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'adm_toggle_cat_1',
        message: { message_id: 50, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getCategoryById(1)!.is_active, true);

    // 4. Edit custom text inside category #1
    await telegramBot.handleUpdate({
      update_id: 104,
      callback_query: {
        id: 'cq_edit_desc',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'adm_edit_cat_desc_1',
        message: { message_id: 50, chat: { id: ADMIN_ID } },
      },
    });
    const customCategoryText = 'عروض حصرية لأرقام واتساب بضمان وصول الكود خلال ثوانٍ!';
    await telegramBot.handleUpdate({
      update_id: 105,
      message: {
        message_id: 52,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        text: customCategoryText,
      },
    });
    assert.equal(db.getCategoryById(1)!.description, customCategoryText);

    // Admin opening cat_1 for testing sees custom text; regular customer opening cat_1 is blocked
    await telegramBot.handleUpdate({
      update_id: 106,
      callback_query: {
        id: 'cq_adm_open_cat_1',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'cat_1',
        message: { message_id: 53, chat: { id: ADMIN_ID } },
      },
    });
    const admCatView = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(String(admCatView!.payload.text).includes(customCategoryText));

    await telegramBot.handleUpdate({
      update_id: 1061,
      callback_query: {
        id: 'cq_cust_open_cat_1',
        from: { id: 500100200, first_name: 'أحمد' },
        data: 'cat_1',
        message: { message_id: 54, chat: { id: 500100200 } },
      },
    });
    const custCatBlocked = [...calls].reverse().find((c) => c.method === 'answerCallbackQuery');
    assert.ok(String(custCatBlocked?.payload.text ?? '').includes('مخفية'));
  } finally {
    db.updateCategory(1, { is_active: originalActive, description: originalDesc });
    telegramBot.setApiTransport(null);
  }
});

test('Telegram /admin can hide/show individual services and live Hero-SMS/JAP sections and edit their texts', async () => {
  const calls = setupMockTransport();
  const origSvcDesc = db.getServiceById(1)!.description;
  const origHeroText = db.getSetting('herosms_section_text', '');

  // Hide service #1
  await telegramBot.handleUpdate({
    update_id: 110,
    callback_query: {
      id: 'cq_hide_svc',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_toggle_svc_1',
      message: { message_id: 60, chat: { id: ADMIN_ID } },
    },
  });
  assert.equal(db.getServiceById(1)!.is_active, false);
  assert.equal(
    db.getServicesByCategory(1).some((s) => s.id === 1),
    false
  );

  // Re-show service #1 and edit its description
  await telegramBot.handleUpdate({
    update_id: 111,
    callback_query: {
      id: 'cq_show_svc',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_toggle_svc_1',
      message: { message_id: 60, chat: { id: ADMIN_ID } },
    },
  });
  assert.equal(db.getServiceById(1)!.is_active, true);

  await telegramBot.handleUpdate({
    update_id: 112,
    callback_query: {
      id: 'cq_edit_sdesc',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_edit_svc_desc_1',
      message: { message_id: 60, chat: { id: ADMIN_ID } },
    },
  });
  await telegramBot.handleUpdate({
    update_id: 113,
    message: {
      message_id: 61,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: 'وصف مخصص جديد لخدمة الرقم الأمريكي',
    },
  });
  assert.equal(db.getServiceById(1)!.description, 'وصف مخصص جديد لخدمة الرقم الأمريكي');

  // Hide Hero-SMS live section & verify hidden from categories_menu
  await telegramBot.handleUpdate({
    update_id: 114,
    callback_query: {
      id: 'cq_hide_hero',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_toggle_psec_herosms',
      message: { message_id: 62, chat: { id: ADMIN_ID } },
    },
  });
  assert.equal(db.getSetting('show_herosms_section', '1'), '0');

  await telegramBot.handleUpdate({
    update_id: 115,
    callback_query: {
      id: 'cq_cats_check',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'categories_menu',
      message: { message_id: 63, chat: { id: ADMIN_ID } },
    },
  });
  const menuCall = [...calls].reverse().find((c) => c.method === 'editMessageText');
  const menuCallbacks = (
    menuCall!.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }
  ).inline_keyboard
    .flat()
    .map((b) => b.callback_data);
  assert.equal(menuCallbacks.includes('herosms_apps_p_0'), false);

  // Re-show Hero-SMS and update its text
  await telegramBot.handleUpdate({
    update_id: 116,
    callback_query: {
      id: 'cq_show_hero',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_toggle_psec_herosms',
      message: { message_id: 62, chat: { id: ADMIN_ID } },
    },
  });
  assert.equal(db.getSetting('show_herosms_section', '1'), '1');

  await telegramBot.handleUpdate({
    update_id: 117,
    callback_query: {
      id: 'cq_edit_hero_txt',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_edit_psec_text_herosms',
      message: { message_id: 62, chat: { id: ADMIN_ID } },
    },
  });
  await telegramBot.handleUpdate({
    update_id: 118,
    message: {
      message_id: 64,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: 'نص ترحيبي مخصص لقسم Hero-SMS المباشر',
    },
  });
  assert.equal(db.getSetting('herosms_section_text', ''), 'نص ترحيبي مخصص لقسم Hero-SMS المباشر');

  // Restore defaults
  db.updateService(1, { description: origSvcDesc });
  db.setSetting('herosms_section_text', origHeroText);
  telegramBot.setApiTransport(null);
});

test('Telegram /admin guided 4-step add service flow creates, renames, reprices, and deletes service', async () => {
  const calls = setupMockTransport();
  const initialCount = db.getActiveServices().length;

  // Step 0: Start guided add service
  await telegramBot.handleUpdate({
    update_id: 200,
    callback_query: {
      id: 'cq_add_svc',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_start_add_svc',
      message: { message_id: 70, chat: { id: ADMIN_ID } },
    },
  });

  // Step 1: Pick category #1 via inline button
  await telegramBot.handleUpdate({
    update_id: 201,
    callback_query: {
      id: 'cq_add_cat',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_addsvc_cat_1',
      message: { message_id: 70, chat: { id: ADMIN_ID } },
    },
  });

  // Step 2: Send service name
  await telegramBot.handleUpdate({
    update_id: 202,
    message: {
      message_id: 71,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: 'رقم تليجرام كندي مميز',
    },
  });

  // Step 3: Send price
  await telegramBot.handleUpdate({
    update_id: 203,
    message: {
      message_id: 72,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: '3.25',
    },
  });

  // Step 4: Send description
  await telegramBot.handleUpdate({
    update_id: 204,
    message: {
      message_id: 73,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: 'تسليم فوري مع ضمان الكود',
    },
  });

  // Step 5: Pick service type button (sms)
  await telegramBot.handleUpdate({
    update_id: 205,
    callback_query: {
      id: 'cq_add_type',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_addsvc_type_sms',
      message: { message_id: 74, chat: { id: ADMIN_ID } },
    },
  });

  const allServices = db.getActiveServices();
  assert.equal(allServices.length, initialCount + 1);
  const created = allServices.find((s) => s.name === 'رقم تليجرام كندي مميز');
  assert.ok(created, 'Guided service should be created');
  assert.equal(created.price, 3.25);
  assert.equal(created.api_type, 'sms');

  // Edit its name via bot callback
  await telegramBot.handleUpdate({
    update_id: 206,
    callback_query: {
      id: 'cq_ren_svc',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: `adm_edit_svc_name_${created.id}`,
      message: { message_id: 75, chat: { id: ADMIN_ID } },
    },
  });
  await telegramBot.handleUpdate({
    update_id: 207,
    message: {
      message_id: 76,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: 'رقم تليجرام كندي VIP',
    },
  });
  assert.equal(db.getServiceById(created.id)?.name, 'رقم تليجرام كندي VIP');

  // Delete the test service via bot callback
  await telegramBot.handleUpdate({
    update_id: 208,
    callback_query: {
      id: 'cq_del_svc',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: `adm_del_svc_${created.id}`,
      message: { message_id: 75, chat: { id: ADMIN_ID } },
    },
  });
  assert.equal(db.getServiceById(created.id), null);
  assert.ok(calls.length > 0);
  telegramBot.setApiTransport(null);
});

test('Telegram /admin can rename, set fixed price, reset price, and disable individual Hero-SMS & JAP services', async () => {
  setupMockTransport();

  // Hero-SMS: rename 'wa'
  await telegramBot.handleUpdate({
    update_id: 220,
    callback_query: {
      id: 'cq_h_ren',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_hero_rename_wa',
      message: { message_id: 80, chat: { id: ADMIN_ID } },
    },
  });
  await telegramBot.handleUpdate({
    update_id: 221,
    message: {
      message_id: 81,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: 'واتساب الذهبي السريع',
    },
  });
  assert.equal(db.getProviderOverride('herosms', 'wa')?.customName, 'واتساب الذهبي السريع');

  // Hero-SMS: set fixed price on 'wa'
  await telegramBot.handleUpdate({
    update_id: 222,
    callback_query: {
      id: 'cq_h_prc',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_hero_price_wa',
      message: { message_id: 80, chat: { id: ADMIN_ID } },
    },
  });
  await telegramBot.handleUpdate({
    update_id: 223,
    message: {
      message_id: 82,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: '2.75',
    },
  });
  assert.equal(db.getProviderOverride('herosms', 'wa')?.customPrice, 2.75);

  // Hero-SMS: disable 'wa'
  await telegramBot.handleUpdate({
    update_id: 224,
    callback_query: {
      id: 'cq_h_tog',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_hero_toggle_wa',
      message: { message_id: 80, chat: { id: ADMIN_ID } },
    },
  });
  assert.equal(db.getProviderOverride('herosms', 'wa')?.isDisabled, true);

  // JAP: rename & price & disable service #100
  await telegramBot.handleUpdate({
    update_id: 225,
    callback_query: {
      id: 'cq_j_ren',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_jap_rename_100',
      message: { message_id: 83, chat: { id: ADMIN_ID } },
    },
  });
  await telegramBot.handleUpdate({
    update_id: 226,
    message: {
      message_id: 84,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: 'متابعين انستجرام مضمون',
    },
  });
  await telegramBot.handleUpdate({
    update_id: 227,
    callback_query: {
      id: 'cq_j_prc',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_jap_price_100',
      message: { message_id: 83, chat: { id: ADMIN_ID } },
    },
  });
  await telegramBot.handleUpdate({
    update_id: 228,
    message: {
      message_id: 85,
      chat: { id: ADMIN_ID },
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      text: '4.50',
    },
  });
  await telegramBot.handleUpdate({
    update_id: 229,
    callback_query: {
      id: 'cq_j_tog',
      from: { id: ADMIN_ID, first_name: 'المشرف العام' },
      data: 'adm_jap_toggle_100',
      message: { message_id: 83, chat: { id: ADMIN_ID } },
    },
  });

  const japOv = db.getProviderOverride('jap', '100');
  assert.equal(japOv?.customName, 'متابعين انستجرام مضمون');
  assert.equal(japOv?.customPrice, 4.5);
  assert.equal(japOv?.isDisabled, true);

  // Clean up test overrides
  db.setProviderOverride('herosms', 'wa', { customName: null, customPrice: null, isDisabled: false });
  db.setProviderOverride('jap', '100', { customName: null, customPrice: null, isDisabled: false });
  telegramBot.setApiTransport(null);
});

test('Hero-SMS 1-tap swap cancels old reservation, books fresh number at $0 extra charge, and refunds if out of stock', async () => {
  const calls = setupMockTransport();

  const origIsConfigured = smsClient.isConfigured.bind(smsClient);
  const origGetStatus = smsClient.getStatusAndCode.bind(smsClient);
  const origSetStatusDetailed = smsClient.setStatusDetailed.bind(smsClient);
  const origSetStatus = smsClient.setStatus.bind(smsClient);
  const origGetNumberDetailed = smsClient.getNumberDetailed.bind(smsClient);

  const cancelledIds: string[] = [];
  let nextMode: 'replace_ok' | 'no_numbers' | 'code_arrived' | 'early_cancel' = 'replace_ok';

  smsClient.isConfigured = () => true;
  smsClient.getStatusAndCode = async () => {
    if (nextMode === 'code_arrived') {
      return { status: 'ok', code: '948271', message: 'arrived' };
    }
    return { status: 'waiting', message: 'waiting' };
  };
  smsClient.setStatus = async () => true;
  smsClient.setStatusDetailed = async (activationId, statusCode) => {
    if (nextMode === 'early_cancel') {
      return {
        ok: false,
        raw: 'EARLY_CANCEL_DENIED',
        earlyCancel: true,
        error: 'Hero-SMS يطلب الانتظار دقيقتين قبل إلغاء الرقم.',
      };
    }
    if (statusCode === 8) cancelledIds.push(activationId);
    return { ok: true, raw: 'ACCESS_CANCEL' };
  };
  smsClient.getNumberDetailed = async (code, country) => {
    if (nextMode === 'no_numbers') {
      return { ok: false, error: 'NO_NUMBERS' };
    }
    return {
      ok: true,
      data: {
        id: `LIVE_NEW_${code}_${country}`,
        phone: '447911223344',
      },
    };
  };

  try {
    // Ensure admin has balance and create a live SMS order
    const order = db.createOrder({
      userId: ADMIN_ID,
      serviceId: 0,
      serviceNameOverride: 'رقم واتساب — بريطانيا',
      apiTypeOverride: 'sms',
      targetLink: '+447900111222 (Act: LIVE_OLD_1)',
      quantity: 1,
      cost: 1.5,
      activationId: 'LIVE_OLD_1',
      phoneNumber: '+447900111222',
      smsServiceCode: 'wa',
      smsCountryId: '16',
    })!;
    const balAfterPurchase = db.getUser(ADMIN_ID)!.balance;

    // 1. Successful 1-tap swap
    nextMode = 'replace_ok';
    await telegramBot.handleUpdate({
      update_id: 240,
      callback_query: {
        id: 'cq_swap_1',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: `swap_sms_${order.id}`,
        message: { message_id: 90, chat: { id: ADMIN_ID } },
      },
    });
    assert.deepEqual(cancelledIds, ['LIVE_OLD_1']);
    const swappedOrder = db.getOrderById(order.id)!;
    assert.equal(swappedOrder.activation_id, 'LIVE_NEW_wa_16');
    assert.equal(swappedOrder.phone_number, '+447911223344');
    assert.equal(db.getUser(ADMIN_ID)!.balance, balAfterPurchase, 'Swap must cost $0 extra');
    const swapMsg = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(String(swapMsg?.payload.text).includes('+447911223344'));

    // 2. EARLY_CANCEL_DENIED keeps order intact and alerts user
    nextMode = 'early_cancel';
    await telegramBot.handleUpdate({
      update_id: 241,
      callback_query: {
        id: 'cq_swap_early',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: `swap_sms_${order.id}`,
        message: { message_id: 90, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getOrderById(order.id)!.status, 'processing');

    // 3. NO_NUMBERS during swap cancels old number and auto-refunds balance
    nextMode = 'no_numbers';
    await telegramBot.handleUpdate({
      update_id: 242,
      callback_query: {
        id: 'cq_swap_oos',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: `swap_sms_${order.id}`,
        message: { message_id: 90, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getOrderById(order.id)!.status, 'cancelled');
    assert.equal(db.getUser(ADMIN_ID)!.balance, Number((balAfterPurchase + 1.5).toFixed(2)));

    // 4. If OTP arrived right as swap is clicked, delivers OTP instead of cancelling
    const order2 = db.createOrder({
      userId: ADMIN_ID,
      serviceId: 0,
      serviceNameOverride: 'رقم تليجرام — أمريكا',
      apiTypeOverride: 'sms',
      targetLink: '+12025550199 (Act: LIVE_OLD_2)',
      quantity: 1,
      cost: 1.2,
      activationId: 'LIVE_OLD_2',
      phoneNumber: '+12025550199',
      smsServiceCode: 'tg',
      smsCountryId: '187',
    })!;
    nextMode = 'code_arrived';
    await telegramBot.handleUpdate({
      update_id: 243,
      callback_query: {
        id: 'cq_swap_arrived',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: `swap_sms_${order2.id}`,
        message: { message_id: 91, chat: { id: ADMIN_ID } },
      },
    });
    const order2Updated = db.getOrderById(order2.id)!;
    assert.equal(order2Updated.status, 'completed');
    assert.equal(order2Updated.sms_code, '948271');
  } finally {
    smsClient.isConfigured = origIsConfigured;
    smsClient.getStatusAndCode = origGetStatus;
    smsClient.setStatusDetailed = origSetStatusDetailed;
    smsClient.setStatus = origSetStatus;
    smsClient.getNumberDetailed = origGetNumberDetailed;
    telegramBot.setApiTransport(null);
  }
});

test('Telegram SMS order actions render only the exact 5 customer buttons and support copying the number', async () => {
  const calls = setupMockTransport();
  const origIsConfigured = smsClient.isConfigured.bind(smsClient);
  const origGetStatus = smsClient.getStatusAndCode.bind(smsClient);
  const origSetStatusDetailed = smsClient.setStatusDetailed.bind(smsClient);
  const origGetNumberDetailed = smsClient.getNumberDetailed.bind(smsClient);

  smsClient.isConfigured = () => true;
  smsClient.getStatusAndCode = async () => ({ status: 'waiting', message: 'waiting' });
  smsClient.setStatusDetailed = async () => ({ ok: true, raw: 'ACCESS_CANCEL' });
  smsClient.getNumberDetailed = async () => ({
    ok: true,
    data: { id: 'LIVE_5BTN_NEW', phone: '966551122334' },
  });

  try {
    const order = db.createOrder({
      userId: ADMIN_ID,
      serviceId: 0,
      serviceNameOverride: 'واتساب السعودية (GrizzlySMS)',
      apiTypeOverride: 'sms',
      targetLink: '+966500112233',
      quantity: 1,
      cost: 1.5,
      activationId: 'LIVE_5BTN_OLD',
      phoneNumber: '+966500112233',
      smsServiceCode: 'wa',
      smsCountryId: '53',
    })!;

    // Trigger manual swap -> response must use the exact 5 buttons
    await telegramBot.handleUpdate({
      update_id: 260,
      callback_query: {
        id: 'cq_5btn_swap',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: `swap_sms_${order.id}`,
        message: { message_id: 195, chat: { id: ADMIN_ID } },
      },
    });

    const editCall = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(editCall);
    const kb = (
      editCall.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard;
    const flatButtons = kb.flat();
    assert.equal(flatButtons.length, 5);
    assert.deepEqual(
      flatButtons.map((b) => b.callback_data),
      [
        `chk_sms_${order.id}`,
        `swap_sms_${order.id}`,
        `cncl_sms_${order.id}`,
        `copy_sms_${order.id}`,
        'main_menu',
      ]
    );
    assert.ok(flatButtons[0].text.includes('استلام الكود'));
    assert.ok(flatButtons[1].text.includes('تغيير الرقم'));
    assert.ok(flatButtons[2].text.includes('الغاء شراء الرقم'));
    assert.ok(flatButtons[3].text.includes('نسخ الرقم'));
    assert.ok(flatButtons[4].text.includes('رجوع'));

    // Ensure removed legacy button labels do not exist
    const allTexts = flatButtons.map((b) => b.text).join(' ');
    assert.equal(allTexts.includes('الرقم محظور'), false);
    assert.equal(allTexts.includes('لم يصل الكود'), false);

    // Click copy button -> sends phone number in answerCallbackQuery and copyable message
    await telegramBot.handleUpdate({
      update_id: 261,
      callback_query: {
        id: 'cq_5btn_copy',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: `copy_sms_${order.id}`,
        message: { message_id: 195, chat: { id: ADMIN_ID } },
      },
    });
    const cbAnswer = [...calls].reverse().find((c) => c.method === 'answerCallbackQuery');
    assert.ok(String(cbAnswer?.payload.text).includes('+966551122334'));
    const copyMsg = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(String(copyMsg?.payload.text).includes('+966551122334'));
  } finally {
    smsClient.isConfigured = origIsConfigured;
    smsClient.getStatusAndCode = origGetStatus;
    smsClient.setStatusDetailed = origSetStatusDetailed;
    smsClient.getNumberDetailed = origGetNumberDetailed;
    telegramBot.setApiTransport(null);
  }
});

test('Telegram bot executes saved core commands, custom category commands, and rejects disabled commands', async () => {
  const calls = setupMockTransport();
  db.resetDefaultBotCommands();

  try {
    // 1. Core /services command opens categories menu
    await telegramBot.handleUpdate({
      update_id: 301,
      message: {
        message_id: 301,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        text: '/services',
      },
    });
    const servicesMsg = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(servicesMsg);
    const svcCallbacks = (
      servicesMsg.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard
      .flat()
      .map((b) => b.callback_data);
    assert.ok(svcCallbacks.includes('herosms_apps_p_0'));

    // 2. Core /help command lists active commands
    await telegramBot.handleUpdate({
      update_id: 302,
      message: {
        message_id: 302,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        text: '/help',
      },
    });
    const helpMsg = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(String(helpMsg?.payload.text).includes('/services'));

    // 3. Custom slash command pointing to a custom category
    const cats = db.getCategories();
    const targetCat = cats[0]!;
    const customCmd = db.addBotCommand({
      command: 'my_custom_cat',
      description: 'فتح قسم مخصص',
      action_type: 'category',
      action_value: String(targetCat.id),
      scope: 'public',
      is_active: true,
    });

    await telegramBot.handleUpdate({
      update_id: 303,
      message: {
        message_id: 303,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        text: '/my_custom_cat',
      },
    });
    const catMsg = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(String(catMsg?.payload.text).includes(targetCat.name));

    // 4. Disabling the command blocks execution with friendly warning
    db.toggleBotCommandActive(customCmd.id);
    await telegramBot.handleUpdate({
      update_id: 304,
      message: {
        message_id: 304,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        text: '/my_custom_cat',
      },
    });
    const disabledMsg = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(String(disabledMsg?.payload.text).includes('معطّل'));

    db.deleteBotCommand(customCmd.id);
  } finally {
    db.resetDefaultBotCommands();
    telegramBot.setApiTransport(null);
  }
});

test('Step-by-step WhatsApp button setup imports provider services and passes live bot flow verifier', async () => {
  const { importProviderServicesToBot } = await import('./services/multiProviderCatalogService');

  // Step A: Create WhatsApp main section + active main-menu button
  const catId = db.addCategory('شراء أرقام واتساب (اختبار)', '📱', 'أرقام واتساب نظيفة ومضمونة');
  const btn = db.addBotButton({
    label: '📱 شراء أرقام واتساب (اختبار)',
    target_type: 'category',
    target_value: String(catId),
    row_width: 'full',
    is_active: true,
  });

  // Step B: Import a service from GrizzlySMS directly into this category/button
  const imported = importProviderServicesToBot(
    'grizzlysms',
    [{ id: 'wa:53', name: 'واتساب السعودية النظيف', price: 1.85 }],
    { categoryId: catId }
  );
  assert.equal(imported.ok, true);
  assert.equal(imported.addedCount, 1);
  assert.equal(imported.categoryId, catId);
  const createdSvcId = imported.addedServiceIds?.[0];
  assert.ok(createdSvcId);

  // Step C: Execute live end-to-end bot verifier (simulates /start -> button click -> service click -> command)
  const report = await telegramBot.testBotButtonAndServicesFlow({
    categoryId: catId,
    serviceId: createdSvcId,
    commandText: '/services',
  });

  assert.equal(report.ok, true);
  assert.equal(report.checks.startMenuHasButton, true);
  assert.equal(report.checks.buttonOpensCategory, true);
  assert.equal(report.checks.servicesFoundInButton, 1);
  assert.equal(report.checks.serviceOpensWithProvider, true);
  assert.equal(report.checks.commandExecuted, true);
  assert.ok(report.steps.some((s) => s.screenText.includes('Grizzly')));

  // Cleanup test fixtures so default dashboard data stays clean
  db.deleteService(createdSvcId);
  db.deleteBotButton(btn.id);
  db.deleteCategory(catId);
});

test('Standalone service linked to a bot button requires no category and omits cat_ back buttons for Telegram users', async () => {
  const calls = setupMockTransport();
  const standaloneSvcId = db.addService(
    0,
    'رقم واتساب مستقل بدون قسم',
    'خدمة مستقلة مباشرة من الزر',
    1.95,
    1,
    1,
    'sms',
    'wa:53',
    'GrizzlySMS'
  );
  const directBtn = db.addBotButton({
    label: '📲 واتساب مباشر مستقل',
    target_type: 'service',
    target_value: String(standaloneSvcId),
    row_width: 'full',
    is_active: true,
  });

  try {
    const report = await telegramBot.testBotButtonAndServicesFlow({
      serviceId: standaloneSvcId,
    });
    assert.equal(report.ok, true);
    assert.equal(report.checks.startMenuHasButton, true);
    assert.equal(report.checks.serviceOpensWithProvider, true);

    await telegramBot.handleUpdate({
      update_id: 1099,
      callback_query: {
        id: 'cq_standalone_svc',
        from: { id: 500100200, first_name: 'أحمد' },
        data: `svc_${standaloneSvcId}`,
        message: { message_id: 77, chat: { id: 500100200 } },
      },
    });
    const svcMsg = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(svcMsg);
    const kbFlat = (
      svcMsg.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(kbFlat.some((b) => b.callback_data === `order_start_${standaloneSvcId}`));
    assert.equal(
      kbFlat.some((b) => b.callback_data?.startsWith('cat_')),
      false,
      'Customer service view must never show a category back button'
    );
  } finally {
    db.deleteBotButton(directBtn.id);
    db.deleteService(standaloneSvcId);
    telegramBot.setApiTransport(null);
  }
});

test('Dashboard controls default bot main menu, SMS order, navigation, and admin buttons in real-time', async () => {
  const calls = setupMockTransport();
  const origIsConfigured = smsClient.isConfigured.bind(smsClient);
  const origGetStatus = smsClient.getStatusAndCode.bind(smsClient);
  const origSetStatusDetailed = smsClient.setStatusDetailed.bind(smsClient);
  const origGetNumberDetailed = smsClient.getNumberDetailed.bind(smsClient);

  smsClient.isConfigured = () => true;
  smsClient.getStatusAndCode = async () => ({ status: 'waiting', message: 'waiting' });
  smsClient.setStatusDetailed = async () => ({ ok: true, raw: 'ACCESS_CANCEL' });
  smsClient.getNumberDetailed = async () => ({
    ok: true,
    data: { id: 'LIVE_DEF_BTN_NEW', phone: '966559988776' },
  });

  try {
    db.resetDefaultBotButtons();
    db.resetDefaultSystemButtonsConfig();

    const heroBtn = db
      .getBotButtons(true)
      .find((b) => b.target_type === 'builtin' && b.target_value === 'herosms_apps_p_0')!;
    const profileBtn = db
      .getBotButtons(true)
      .find((b) => b.target_type === 'builtin' && b.target_value === 'my_profile')!;

    // Rename Hero-SMS button, set custom reply on my_profile, rename admin_panel & back_main
    db.updateBotButton(heroBtn.id, { label: '📱 أرقام هيرو المميزة' });
    db.updateBotButton(profileBtn.id, {
      label: '💳 محفظتي الخاصة',
      reply_message: 'رصيد محفظتك المخصص هو {balance}',
    });
    db.updateDefaultSystemButton('nav', 'admin_panel', { label: '🛠 إدارة المشرف المخصصة' });
    db.updateDefaultSystemButton('nav', 'back_main', { label: '🏠 الرئيسية السريعة' });

    // /start reflects renamed default buttons and admin panel label
    await telegramBot.handleUpdate({
      update_id: 401,
      message: {
        message_id: 401,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        text: '/start',
      },
    });
    const startMsg = [...calls].reverse().find((c) => c.method === 'sendMessage')!;
    const startTexts = (
      startMsg.payload.reply_markup as { inline_keyboard: Array<Array<{ text: string }>> }
    ).inline_keyboard
      .flat()
      .map((b) => b.text);
    assert.ok(startTexts.includes('📱 أرقام هيرو المميزة'));
    assert.ok(startTexts.includes('💳 محفظتي الخاصة'));
    assert.ok(startTexts.includes('🛠 إدارة المشرف المخصصة'));

    // Clicking my_profile includes custom builtin reply_message + custom back_main button
    await telegramBot.handleUpdate({
      update_id: 402,
      callback_query: {
        id: 'cq_def_profile',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'my_profile',
        message: { message_id: 402, chat: { id: ADMIN_ID } },
      },
    });
    const profileEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    assert.ok(String(profileEdit.payload.text).includes('رصيد محفظتك المخصص هو'));
    const profileButtons = (
      profileEdit.payload.reply_markup as { inline_keyboard: Array<Array<{ text: string }>> }
    ).inline_keyboard
      .flat()
      .map((b) => b.text);
    assert.ok(profileButtons.includes('🏠 الرئيسية السريعة'));

    // Hide grizzlysms button -> /services should omit mp_sms_grizzlysms_p_0
    const grizzlyBtn = db
      .getBotButtons(true)
      .find((b) => b.target_type === 'builtin' && b.target_value === 'mp_sms_grizzlysms_p_0')!;
    db.updateBotButton(grizzlyBtn.id, { is_active: false });
    await telegramBot.handleUpdate({
      update_id: 403,
      callback_query: {
        id: 'cq_def_cats',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'categories_menu',
        message: { message_id: 403, chat: { id: ADMIN_ID } },
      },
    });
    const catsEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    const catsCallbacks = (
      catsEdit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard
      .flat()
      .map((b) => b.callback_data);
    assert.equal(catsCallbacks.includes('mp_sms_grizzlysms_p_0'), false);

    // Customize SMS order action buttons (rename check_code & hide copy_number)
    db.updateDefaultSystemButton('sms_order', 'check_code', { label: '✅ فحص الكود الآن' });
    db.updateDefaultSystemButton('sms_order', 'copy_number', { is_active: false });

    const order = db.createOrder({
      userId: ADMIN_ID,
      serviceId: 0,
      serviceNameOverride: 'واتساب المخصص',
      apiTypeOverride: 'sms',
      targetLink: '+966500998877',
      quantity: 1,
      cost: 1.5,
      activationId: 'LIVE_DEF_BTN_OLD',
      phoneNumber: '+966500998877',
      smsServiceCode: 'wa',
      smsCountryId: '53',
    })!;

    await telegramBot.handleUpdate({
      update_id: 404,
      callback_query: {
        id: 'cq_def_swap',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: `swap_sms_${order.id}`,
        message: { message_id: 404, chat: { id: ADMIN_ID } },
      },
    });
    const smsEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    const smsButtons = (
      smsEdit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.equal(smsButtons.length, 4);
    assert.equal(smsButtons[0].text, '✅ فحص الكود الآن');
    assert.equal(
      smsButtons.some((b) => b.callback_data === `copy_sms_${order.id}`),
      false
    );
  } finally {
    db.resetDefaultBotButtons();
    db.resetDefaultSystemButtonsConfig();
    smsClient.isConfigured = origIsConfigured;
    smsClient.getStatusAndCode = origGetStatus;
    smsClient.setStatusDetailed = origSetStatusDetailed;
    smsClient.getNumberDetailed = origGetNumberDetailed;
    telegramBot.setApiTransport(null);
  }
});

test('Telegram /currency switches customer currency and formats service confirmation and /start balance', async () => {
  const calls = setupMockTransport();
  const testTgId = 888444333;
  const user = db.getOrCreateUser(testTgId, 'curr_tester', 'عميل العملة');
  const prevCurrency = user.preferred_currency ?? null;
  const prevBalance = user.balance;
  db.updateBalance(testTgId, 1.5 - prevBalance);

  const createdSvcId = db.addService(
    0,
    'واتساب اختبار العملة',
    'خدمة اختبار تحويل العملة',
    0.7,
    1,
    1,
    'manual',
    null,
    'تنفيذ مباشر',
    '💲 السعر: ${price}\n💳 رصيدك: ${balance}\nالعملة: {currency}'
  );

  try {
    // 1. /currency displays selector matching the stacked Telegram currency menu
    await telegramBot.handleUpdate({
      update_id: 9501,
      message: {
        message_id: 9501,
        chat: { id: testTgId },
        from: { id: testTgId, first_name: 'عميل العملة', username: 'curr_tester' },
        text: '/currency',
      },
    });
    const currMsg = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(currMsg);
    assert.ok(String(currMsg.payload.text).includes('اختر عملتك'));
    const currCallbacks = (
      currMsg.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard
      .flat()
      .map((b) => b.callback_data);
    assert.ok(currCallbacks.includes('set_currency_USD'));
    assert.ok(currCallbacks.includes('set_currency_SAR'));
    assert.ok(currCallbacks.includes('set_currency_YER_N'));
    assert.ok(currCallbacks.includes('set_currency_YER_S'));

    // 2. Selecting YER_N updates user preference and confirms
    await telegramBot.handleUpdate({
      update_id: 9502,
      callback_query: {
        id: 'cq_set_yer_n',
        from: { id: testTgId, first_name: 'عميل العملة', username: 'curr_tester' },
        data: 'set_currency_YER_N',
        message: { message_id: 9501, chat: { id: testTgId } },
      },
    });
    assert.equal(db.getUser(testTgId)?.preferred_currency, 'YER_N');
    const selectEdit = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(selectEdit);
    assert.ok(String(selectEdit.payload.text).includes('ريال يمني شمال'));
    assert.ok(String(selectEdit.payload.text).includes('802.50 ريال 🇾🇪'));

    // 3. Opening service confirmation converts price ($0.70 -> 374.50) and balance ($1.50 -> 802.50)
    await telegramBot.handleUpdate({
      update_id: 9503,
      callback_query: {
        id: 'cq_svc_yer_n',
        from: { id: testTgId, first_name: 'عميل العملة', username: 'curr_tester' },
        data: `svc_${createdSvcId}`,
        message: { message_id: 9501, chat: { id: testTgId } },
      },
    });
    const svcEdit = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(svcEdit);
    const svcText = String(svcEdit.payload.text);
    assert.ok(svcText.includes('374.50 ريال 🇾🇪'), `Expected converted price in: ${svcText}`);
    assert.ok(svcText.includes('802.50 ريال 🇾🇪'), `Expected converted balance in: ${svcText}`);

    // 4. /start formats {balance} in the customer's chosen currency
    await telegramBot.handleUpdate({
      update_id: 9504,
      message: {
        message_id: 9504,
        chat: { id: testTgId },
        from: { id: testTgId, first_name: 'عميل العملة', username: 'curr_tester' },
        text: '/start',
      },
    });
    const startAfter = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(startAfter);
    assert.ok(String(startAfter.payload.text).includes('802.50 ريال 🇾🇪'));
  } finally {
    db.deleteService(createdSvcId);
    if (prevCurrency) {
      db.setUserPreferredCurrency(testTgId, prevCurrency);
    } else {
      db.setUserPreferredCurrency(testTgId, 'USD');
    }
    const currBal = db.getUser(testTgId)?.balance ?? 0;
    if (currBal !== prevBalance) {
      db.updateBalance(testTgId, prevBalance - currBal);
    }
    telegramBot.setApiTransport(null);
  }
});

test('Telegram channel broadcast uses custom template variables and inline button settings', async () => {
  const calls = setupMockTransport();
  const prevSettings = db.getAllSettings();
  try {
    db.setSetting('public_channel_id', '-1006030566028');
    db.setSetting('channel_broadcast_enabled', '1');
    db.setSetting(
      'channel_broadcast_template',
      '⚡ *{{service_name}}*\n💵 السعر: {{price}}\n🔗 {{button_link}}'
    );
    db.setSetting('channel_order_button_enabled', '1');
    db.setSetting('channel_order_button_label', '🛒 اطلب {{service_name}}');
    db.setSetting('channel_bot_button_enabled', '1');
    db.setSetting('channel_bot_button_label', '🤖 فتح البوت');
    db.setSetting('channel_button_layout', 'stacked');

    const testRes = await telegramBot.sendTestChannelTemplateMessage({
      serviceId: 1,
      serviceName: 'واتساب الذهبي',
      priceUsd: 2.25,
      quantity: 1,
      status: 'completed',
    });

    assert.equal(testRes.sent, true);
    const channelPost = [...calls]
      .reverse()
      .find((c) => c.method === 'sendMessage' && c.payload.chat_id === -1006030566028);
    assert.ok(channelPost);
    const text = String(channelPost.payload.text);
    assert.match(text, /⚡ \*واتساب الذهبي\*/);
    assert.match(text, /💵 السعر: \$2\.25/);
    assert.match(text, /https:\/\/t\.me\/.+\?start=svc_1/);

    const kb = (
      channelPost.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; url?: string }>>;
      }
    ).inline_keyboard;
    assert.equal(kb.length, 2);
    assert.equal(kb[0][0].text, '🛒 اطلب واتساب الذهبي');
    assert.match(String(kb[0][0].url), /\?start=svc_1$/);
    assert.equal(kb[1][0].text, '🤖 فتح البوت');
  } finally {
    for (const key of [
      'public_channel_id',
      'channel_broadcast_enabled',
      'channel_broadcast_template',
      'channel_order_button_enabled',
      'channel_order_button_label',
      'channel_bot_button_enabled',
      'channel_bot_button_label',
      'channel_button_layout',
    ]) {
      if (prevSettings[key] !== undefined) {
        db.setSetting(key, prevSettings[key]);
      }
    }
    telegramBot.setApiTransport(null);
  }
});
