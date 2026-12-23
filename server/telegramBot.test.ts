import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_ID, isPlaceholderValue, normalizeChannelId } from './config';
import { db } from './db';
import { smsClient } from './services/smsService';
import { smmClient } from './services/smmService';
import { telegramBot, type TelegramApiResponse } from './telegramBot';
import { checkSmsActivationCodeUnified } from './routes/sharedHelpers';
import { runAutoReplaceWatchdogSweep } from './services/smsOrderActions';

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
  assert.equal(user.is_human_verified, false, 'New user starts unverified');
  assert.equal(
    db.getUser(ADMIN_ID)!.balance,
    adminBalBefore,
    'Referrer must not receive reward until referred user passes human verification'
  );

  const challengeSent = calls.find(
    (c) => c.method === 'sendMessage' && c.payload.chat_id === newTgId
  );
  assert.ok(challengeSent, 'Human verification challenge should be sent first');
  const mathMatch = String(challengeSent.payload.text).match(/(\d+)\s*\+\s*(\d+)\s*=\s*؟/);
  assert.ok(mathMatch, 'Challenge should include math arithmetic prompt');
  const expectedAnswer = Number(mathMatch[1]) + Number(mathMatch[2]);
  const challengeKb = (
    challengeSent.payload.reply_markup as {
      inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
    }
  ).inline_keyboard.flat();
  const rightBtn = challengeKb.find((b) => b.callback_data?.endsWith(`_${expectedAnswer}`));
  assert.ok(rightBtn?.callback_data, 'Challenge keyboard should include correct answer callback');

  // Solving the challenge marks user verified, rewards referrer, and opens main menu
  await telegramBot.handleUpdate({
    update_id: 1000,
    callback_query: {
      id: 'cq_verify_ref_user',
      from: { id: newTgId, first_name: 'طارق', username: 'tariq_test' },
      data: rightBtn.callback_data,
      message: { message_id: 10, chat: { id: newTgId } },
    },
  });

  assert.equal(db.getUser(newTgId)?.is_human_verified, true);
  assert.ok(
    db.getUser(ADMIN_ID)!.balance > adminBalBefore,
    'Referrer should receive reward once human verification succeeds'
  );

  const initialMenuMsg = [...calls]
    .reverse()
    .find((c) => (c.method === 'editMessageText' || c.method === 'sendMessage') && c.payload.chat_id === newTgId);
  assert.ok(initialMenuMsg, 'Welcome message should appear after passing verification');
  const initialKb = (
    initialMenuMsg.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> } | undefined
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
  assert.match(msgText, /النوع:/);
  assert.match(msgText, /سعر الطلب: \$1\.60/);
  assert.match(msgText, /العدد المطلوب: 200/);
  assert.match(msgText, /رقم الطلب:/);
  assert.match(msgText, /حالة الطلب:.*قيد التنفيذ/);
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

test('Telegram bot clears stale conversation state on navigation callbacks and recovers gracefully from stale non-admin buttons', async () => {
  const calls = setupMockTransport();
  const userId = 99881100;
  db.getOrCreateUser(userId, 'nav_escape_user', 'خالد');
  db.setUserHumanVerified(userId, true);
  db.resetDefaultBotButtons();
  db.resetDefaultSystemButtonsConfig();

  try {
    // 1. Trigger a text prompt (herosms_search_apps)
    await telegramBot.handleUpdate({
      update_id: 9201,
      callback_query: {
        id: 'cq_start_search',
        from: { id: userId, first_name: 'خالد' },
        data: 'herosms_search_apps',
        message: { message_id: 501, chat: { id: userId } },
      },
    });

    // 2. User taps main_menu instead of replying with text — must clear active conversation state
    await telegramBot.handleUpdate({
      update_id: 9202,
      callback_query: {
        id: 'cq_escape_home',
        from: { id: userId, first_name: 'خالد' },
        data: 'main_menu',
        message: { message_id: 501, chat: { id: userId } },
      },
    });

    const callCountBeforeText = calls.length;
    // 3. User now sends text 'طلباتي' — must open orders screen, NOT get hijacked as a search query
    await telegramBot.handleUpdate({
      update_id: 9203,
      message: {
        message_id: 502,
        from: { id: userId, first_name: 'خالد' },
        chat: { id: userId },
        text: 'طلباتي',
      },
    });

    const afterTextMsgs = calls.slice(callCountBeforeText).filter((c) => c.method === 'sendMessage');
    assert.ok(
      afterTextMsgs.some((c) => String(c.payload.text ?? '').includes('ليس لديك أي طلبات سابقة')),
      'Stale search prompt should have been cleared upon clicking main_menu'
    );

    // 4. Stale/unknown non-admin callback recovers gracefully to main_menu without admin-denied error
    const countBeforeStale = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9204,
      callback_query: {
        id: 'cq_stale_cb',
        from: { id: userId, first_name: 'خالد' },
        data: 'legacy_expired_button_xyz',
        message: { message_id: 503, chat: { id: userId } },
      },
    });
    const staleAnswer = calls
      .slice(countBeforeStale)
      .find((c) => c.method === 'answerCallbackQuery');
    assert.ok(staleAnswer);
    assert.doesNotMatch(String(staleAnswer.payload.text ?? ''), /للإدارة/);
    const recoveredMenu = calls
      .slice(countBeforeStale)
      .find((c) => c.method === 'editMessageText' || c.method === 'sendMessage');
    assert.ok(recoveredMenu, 'Stale non-admin callback should render recovered main menu');
  } finally {
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Deep SMS & SMM navigation preserves paginated Back targets alongside Home button and handles empty searches', async () => {
  const calls = setupMockTransport();
  const userId = 99882200;
  db.getOrCreateUser(userId, 'deep_nav_user', 'سعيد');
  db.setUserHumanVerified(userId, true);

  const origGetServicesList = smsClient.getServicesList.bind(smsClient);
  const origGetCountries = smsClient.getCountriesForService.bind(smsClient);
  const origGetSmmServices = smmClient.getServices.bind(smmClient);
  const origGetSmmById = smmClient.getServiceById.bind(smmClient);

  const fakeApps = Array.from({ length: 20 }, (_, i) => ({
    code: i === 18 ? 'wa' : `app${i}`,
    englishName: i === 18 ? 'WhatsApp' : `App ${i}`,
    arabicName: i === 18 ? 'واتساب' : `تطبيق ${i}`,
  }));
  const fakeSmmCategories = Array.from({ length: 12 }, (_, i) => `قسم رقم ${i}`);
  const fakeSmmServices = [
    ...fakeSmmCategories.slice(0, 11).map((cat, idx) => ({
      service: String(100 + idx),
      name: `خدمة ${idx}`,
      type: 'Default',
      category: cat,
      rate: 1.0,
      sellRate: 1.2,
      min: 10,
      max: 1000,
      refill: true,
      cancel: false,
    })),
    ...Array.from({ length: 10 }, (_, j) => ({
      service: String(500 + j),
      name: `متابعين مميز ${j}`,
      type: 'Default',
      category: fakeSmmCategories[11],
      rate: 1.5,
      sellRate: 1.8,
      min: 10,
      max: 5000,
      refill: true,
      cancel: true,
    })),
  ];

  smsClient.getServicesList = async () => ({
    ok: true,
    apps: fakeApps.map((a) => ({
      code: a.code,
      name: a.englishName,
      englishName: a.englishName,
      arabicName: a.arabicName,
    })),
  });
  smsClient.getCountriesForService = async () => ({
    ok: true,
    countries: [
      {
        countryId: '0',
        countryName: 'Russia',
        arabicCountryName: 'روسيا',
        englishCountryName: 'Russia',
        cost: 0.2,
        sellPrice: 0.3,
        count: 50,
      },
    ],
  });
  smmClient.getServices = async () => ({
    ok: true,
    services: fakeSmmServices,
    categories: fakeSmmCategories,
  });
  smmClient.getServiceById = async (id: string) =>
    fakeSmmServices.find((s) => s.service === id) ?? null;

  try {
    // 1. SMS: Browse apps page 1 -> open 'wa' countries -> Back must point to herosms_apps_p_1 + main_menu
    await telegramBot.handleUpdate({
      update_id: 9301,
      callback_query: {
        id: 'cq_sms_p1',
        from: { id: userId, first_name: 'سعيد' },
        data: 'herosms_apps_p_1',
        message: { message_id: 601, chat: { id: userId } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 9302,
      callback_query: {
        id: 'cq_sms_wa',
        from: { id: userId, first_name: 'سعيد' },
        data: 'herosms_app_wa_p_0',
        message: { message_id: 601, chat: { id: userId } },
      },
    });
    const smsCountriesCall = [...calls]
      .reverse()
      .find((c) => c.method === 'editMessageText' || c.method === 'sendMessage');
    assert.ok(smsCountriesCall);
    const smsBtns = (
      smsCountriesCall.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(
      smsBtns.some((b) => b.callback_data === 'herosms_apps_p_1'),
      'Countries screen Back button should return to paginated page 1 (herosms_apps_p_1)'
    );
    assert.ok(
      smsBtns.some((b) => b.callback_data === 'main_menu'),
      'Countries screen should include main_menu home button'
    );

    // 2. Empty SMS search includes reset button to show all apps
    await telegramBot.handleUpdate({
      update_id: 9303,
      callback_query: {
        id: 'cq_sms_search_empty',
        from: { id: userId, first_name: 'سعيد' },
        data: 'herosms_search_apps',
        message: { message_id: 602, chat: { id: userId } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 9304,
      message: {
        message_id: 603,
        from: { id: userId, first_name: 'سعيد' },
        chat: { id: userId },
        text: 'NONEXISTENT_APP_XYZ',
      },
    });
    const emptySearchCall = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(emptySearchCall);
    const emptyBtns = (
      emptySearchCall.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(emptyBtns.some((b) => b.callback_data === 'herosms_apps_p_0'));

    // 3. SMM: jap_cats_p_1 -> jap_cat_11_p_1 -> jap_svc_508
    await telegramBot.handleUpdate({
      update_id: 9305,
      callback_query: {
        id: 'cq_smm_cats_p1',
        from: { id: userId, first_name: 'سعيد' },
        data: 'jap_cats_p_1',
        message: { message_id: 604, chat: { id: userId } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 9306,
      callback_query: {
        id: 'cq_smm_cat11_p1',
        from: { id: userId, first_name: 'سعيد' },
        data: 'jap_cat_11_p_1',
        message: { message_id: 604, chat: { id: userId } },
      },
    });
    const catServicesCall = [...calls]
      .reverse()
      .find((c) => c.method === 'editMessageText' || c.method === 'sendMessage');
    const catServicesBtns = (
      catServicesCall!.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(
      catServicesBtns.some((b) => b.callback_data === 'jap_cats_p_1'),
      'Category services page Back button should preserve jap_cats_p_1'
    );

    await telegramBot.handleUpdate({
      update_id: 9307,
      callback_query: {
        id: 'cq_smm_svc_508',
        from: { id: userId, first_name: 'سعيد' },
        data: 'jap_svc_508',
        message: { message_id: 604, chat: { id: userId } },
      },
    });
    const svcDetailsCall = [...calls]
      .reverse()
      .find((c) => c.method === 'editMessageText' || c.method === 'sendMessage');
    const svcDetailsBtns = (
      svcDetailsCall!.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(
      svcDetailsBtns.some((b) => b.callback_data === 'jap_cat_11_p_1'),
      'SMM service details Back button should return to exact category page jap_cat_11_p_1'
    );
    assert.ok(
      svcDetailsBtns.some((b) => b.callback_data === 'main_menu'),
      'SMM service details should include main_menu home button'
    );
  } finally {
    smsClient.getServicesList = origGetServicesList;
    smsClient.getCountriesForService = origGetCountries;
    smmClient.getServices = origGetSmmServices;
    smmClient.getServiceById = origGetSmmById;
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('my_orders supports smooth pagination across pages and refresh action', async () => {
  const calls = setupMockTransport();
  const userId = 99883300;
  const user = db.getOrCreateUser(userId, 'orders_pager_user', 'رامي');
  db.setUserHumanVerified(userId, true);
  if (user.balance < 50) {
    db.updateBalance(userId, 50 - user.balance);
  }
  const catId = db.addCategory('قسم اختبار الطلبات', '📦');
  const svcId = db.addService(catId, 'خدمة اختبار التصفح', 'وصف', 1);

  try {
    for (let i = 0; i < 7; i += 1) {
      db.createOrder({
        userId,
        serviceId: svcId,
        targetLink: `https://example.com/${i}`,
        quantity: 1,
        cost: 1,
      });
    }

    // Page 0
    await telegramBot.handleUpdate({
      update_id: 9401,
      callback_query: {
        id: 'cq_orders_p0',
        from: { id: userId, first_name: 'رامي' },
        data: 'my_orders',
        message: { message_id: 701, chat: { id: userId } },
      },
    });
    const page0Call = [...calls]
      .reverse()
      .find((c) => c.method === 'editMessageText' || c.method === 'sendMessage');
    assert.ok(page0Call);
    assert.match(String(page0Call.payload.text), /صفحة 1 من 2/);
    const page0Btns = (
      page0Call.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(page0Btns.some((b) => b.callback_data === 'my_orders_p_1'));

    // Page 1
    await telegramBot.handleUpdate({
      update_id: 9402,
      callback_query: {
        id: 'cq_orders_p1',
        from: { id: userId, first_name: 'رامي' },
        data: 'my_orders_p_1',
        message: { message_id: 701, chat: { id: userId } },
      },
    });
    const page1Call = [...calls]
      .reverse()
      .find((c) => c.method === 'editMessageText' || c.method === 'sendMessage');
    assert.ok(page1Call);
    assert.match(String(page1Call.payload.text), /صفحة 2 من 2/);
    const page1Btns = (
      page1Call.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(page1Btns.some((b) => b.callback_data === 'my_orders_p_0'));
  } finally {
    db.deleteService(svcId);
    db.deleteCategory(catId);
    telegramBot.clearConversations();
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
  const serviceStep = report.steps.find((s) => s.screenText.includes('واتساب السعودية النظيف'));
  assert.ok(serviceStep);
  assert.doesNotMatch(
    serviceStep.screenText,
    /Hero-SMS|GrizzlySMS|Grizzly SMS|5sim|SMSPool|Vak-SMS|JustAnotherPanel|\bJAP\b|Peakerr|SMMKings|BulkFollows|المزود/i
  );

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
  db.setUserHumanVerified(testTgId, true);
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

test('SMM order confirmation attaches tracking button and my_orders button, and check_smm callback returns live status', async () => {
  const prevJapKey = process.env.JAP_API_KEY;
  process.env.JAP_API_KEY = 'test-jap-key';
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.setApiTransport(async (method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    if (method === 'getChatMember') {
      return { ok: true, result: { status: 'member' } };
    }
    if (method === 'sendMessage' || method === 'editMessageText') {
      return { ok: true, result: { message_id: 9988, chat: { id: payload.chat_id } } };
    }
    if (method === 'answerCallbackQuery') {
      return { ok: true, result: true };
    }
    return { ok: true, result: {} };
  });

  try {
    const testUser = db.getOrCreateUser(77889911, 'smm_tester', 'طارق');
    db.setUserHumanVerified(testUser.telegram_id, true);
    db.updateBalance(testUser.telegram_id, 50.0);

    // Create an SMM service
    const smmSvcId = db.addService(
      1,
      'متابعين تيك توك حقيقيين',
      'متابعين متفاعلين',
      1.5,
      100,
      10000,
      'smm',
      '777',
      'JustAnotherPanel'
    );
    const smmSvc = db.getServiceById(smmSvcId)!;

    // Mock JAP fetch responses & getOrderStatus
    const origFetch = globalThis.fetch;
    const origStatusSmm = smmClient.getOrderStatus;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          order: 88112233,
          status: 'In progress',
          start_count: '1500',
          remains: '400',
          charge: '1.5',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;
    smmClient.getOrderStatus = async () => ({
      ok: true,
      status: 'In progress',
      startCount: '1500',
      remains: '400',
      charge: '1.5',
    });

    try {
      // Simulate ordering via bot conversation
      await telegramBot.handleUpdate({
        update_id: 101,
        callback_query: {
          id: 'cq_order_start',
          from: { id: testUser.telegram_id, first_name: 'طارق' },
          message: { message_id: 401, chat: { id: testUser.telegram_id } },
          data: `order_start_${smmSvc.id}`,
        },
      });

      // User sends target link
      await telegramBot.handleUpdate({
        update_id: 102,
        message: {
          message_id: 402,
          from: { id: testUser.telegram_id, first_name: 'طارق' },
          chat: { id: testUser.telegram_id },
          text: 'https://tiktok.com/@testuser',
        },
      });

      // User sends quantity 1000
      await telegramBot.handleUpdate({
        update_id: 103,
        message: {
          message_id: 403,
          from: { id: testUser.telegram_id, first_name: 'طارق' },
          chat: { id: testUser.telegram_id },
          text: '1000',
        },
      });

      // Check that order confirmation message was sent with inline tracking button
      const confirmCall = calls.find(
        (c) =>
          c.method === 'sendMessage' &&
          c.payload.chat_id === testUser.telegram_id &&
          String(c.payload.text).includes('تم تسجيل وتأكيد طلبك بنجاح')
      );
      assert.ok(confirmCall, 'Order confirmation message should be sent');
      const kb = (
        confirmCall.payload.reply_markup as {
          inline_keyboard: Array<Array<{ text: string; callback_data?: string; style?: string }>>;
        }
      )?.inline_keyboard;
      assert.ok(kb && kb.length >= 2, 'Should include tracking and navigation inline buttons');
      assert.match(kb[0][0].text, /متابعة/);
      assert.match(String(kb[0][0].callback_data), /^check_smm_\d+/);
      assert.equal(kb[1][0].text, '📦 طلباتي');
      assert.equal(kb[1][0].callback_data, 'my_orders');

      // Simulate clicking the tracking button
      const checkCallbackData = kb[0][0].callback_data!;
      await telegramBot.handleUpdate({
        update_id: 104,
        callback_query: {
          id: 'cq_track_check',
          from: { id: testUser.telegram_id, first_name: 'طارق' },
          message: { message_id: 404, chat: { id: testUser.telegram_id } },
          data: checkCallbackData,
        },
      });

      const statusMsg = [...calls]
        .reverse()
        .find(
          (c) =>
            (c.method === 'sendMessage' || c.method === 'editMessageText') &&
            c.payload.chat_id === testUser.telegram_id &&
            String(c.payload.text).includes('تحديث حالة طلب')
        );
      assert.ok(statusMsg, 'Status update message should be sent');
      assert.match(String(statusMsg.payload.text), /In progress/);
      assert.match(String(statusMsg.payload.text), /كمية الوصول/);
      assert.match(String(statusMsg.payload.text), /600/);
      assert.match(String(statusMsg.payload.text), /60%/);
      assert.match(String(statusMsg.payload.text), /الكمية المتبقية/);
      assert.match(String(statusMsg.payload.text), /400/);
      assert.match(String(statusMsg.payload.text), /1500/);
      assert.match(String(statusMsg.payload.text), /2,100/);

      const checkedOrderId = Number.parseInt(checkCallbackData.replace('check_smm_', ''), 10);
      const persistedOrder = db.getOrderById(checkedOrderId);
      assert.ok(persistedOrder, 'Checked SMM order should exist in DB');
      assert.equal(persistedOrder.smm_delivered, 600);
      assert.equal(persistedOrder.smm_remains, '400');
      assert.equal(persistedOrder.smm_progress_pct, 60);
      assert.equal(persistedOrder.smm_start_count, '1500');

      // Simulate sending text "طلباتي"
      await telegramBot.handleUpdate({
        update_id: 105,
        message: {
          message_id: 405,
          from: { id: testUser.telegram_id, first_name: 'طارق' },
          chat: { id: testUser.telegram_id },
          text: 'طلباتي',
        },
      });

      const ordersMsg = [...calls]
        .reverse()
        .find(
          (c) =>
            c.method === 'sendMessage' &&
            c.payload.chat_id === testUser.telegram_id &&
            String(c.payload.text).includes('آخر طلباتك المسجلة')
        );
      assert.ok(ordersMsg, 'Orders screen should open when user texts "طلباتي"');
      assert.match(String(ordersMsg.payload.text), /كمية الوصول/);
      assert.match(String(ordersMsg.payload.text), /600/);
      assert.match(String(ordersMsg.payload.text), /المتبقية/);
      assert.match(String(ordersMsg.payload.text), /400/);
    } finally {
      globalThis.fetch = origFetch;
      smmClient.getOrderStatus = origStatusSmm;
    }
  } finally {
    if (prevJapKey === undefined) {
      delete process.env.JAP_API_KEY;
    } else {
      process.env.JAP_API_KEY = prevJapKey;
    }
    telegramBot.setApiTransport(null);
  }
});

test('Telegram /start and dialog screens apply green/blue/red styles and morph smoothly in place on order cancel', async () => {
  const calls = setupMockTransport();
  const userId = 66554433;
  const userObj = db.getOrCreateUser(userId, 'style_tester', 'سالم');
  db.setUserHumanVerified(userId, true);
  if (userObj.balance < 20) {
    db.updateBalance(userId, 20 - userObj.balance);
  }
  db.resetDefaultBotButtons();
  db.resetDefaultSystemButtonsConfig();

  const smmSvcId = db.addService(
    1,
    'مشاهدات تيك توك فورية',
    'مشاهدات سريعة',
    0.5,
    100,
    50000,
    'smm',
    '501',
    'JustAnotherPanel'
  );

  try {
    // 1. Admin /start includes green service/wallet buttons and blue settings/support/admin buttons
    await telegramBot.handleUpdate({
      update_id: 2001,
      message: {
        message_id: 2001,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        text: '/start',
      },
    });
    const startCall = [...calls].reverse().find((c) => c.method === 'sendMessage');
    assert.ok(startCall);
    const startButtons = (
      startCall.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string; style?: string }>>;
      }
    ).inline_keyboard.flat();

    const heroBtn = startButtons.find((b) => b.callback_data === 'herosms_apps_p_0');
    const supportBtn = startButtons.find((b) => b.callback_data === 'contact_support');
    const providersBtn = startButtons.find((b) => b.callback_data === 'all_api_providers');
    const adminBtn = startButtons.find((b) => b.callback_data === 'admin_dashboard');
    assert.equal(heroBtn?.style, 'success');
    assert.equal(supportBtn?.style, 'primary');
    assert.equal(providersBtn?.style, 'primary');
    assert.equal(adminBtn?.style, 'primary');

    // 2. Opening svc_ renders green order button + red back_main button
    await telegramBot.handleUpdate({
      update_id: 2002,
      callback_query: {
        id: 'cq_svc_style',
        from: { id: userId, first_name: 'سالم' },
        message: { message_id: 2002, chat: { id: userId } },
        data: `svc_${smmSvcId}`,
      },
    });
    const svcEdit = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(svcEdit);
    const svcButtons = (
      svcEdit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string; style?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.equal(
      svcButtons.find((b) => b.callback_data === `order_start_${smmSvcId}`)?.style,
      'success'
    );
    assert.equal(svcButtons.find((b) => b.callback_data === 'main_menu')?.style, 'danger');

    // 3. Clicking order_start_ morphs the SAME message via editMessageText and shows red cancel_conv_svc_ button
    calls.length = 0;
    await telegramBot.handleUpdate({
      update_id: 2003,
      callback_query: {
        id: 'cq_order_morph',
        from: { id: userId, first_name: 'سالم' },
        message: { message_id: 2002, chat: { id: userId } },
        data: `order_start_${smmSvcId}`,
      },
    });
    const promptEdit = calls.find((c) => c.method === 'editMessageText' && c.payload.message_id === 2002);
    assert.ok(promptEdit, 'order_start_ should morph existing bubble smoothly via editMessageText');
    const promptBtns = (
      promptEdit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string; style?: string }>>;
      }
    ).inline_keyboard.flat();
    const cancelBtn = promptBtns.find((b) => b.callback_data === `cancel_conv_svc_${smmSvcId}`);
    assert.ok(cancelBtn, 'order prompt should include inline cancel_conv_svc_ button');
    assert.equal(cancelBtn.style, 'danger');

    // 4. Clicking cancel_conv_svc_ morphs back smoothly to service view via editMessageText
    calls.length = 0;
    await telegramBot.handleUpdate({
      update_id: 2004,
      callback_query: {
        id: 'cq_cancel_morph',
        from: { id: userId, first_name: 'سالم' },
        message: { message_id: 2002, chat: { id: userId } },
        data: `cancel_conv_svc_${smmSvcId}`,
      },
    });
    const backToSvcEdit = calls.find((c) => c.method === 'editMessageText' && c.payload.message_id === 2002);
    assert.ok(backToSvcEdit, 'cancel_conv_svc_ should morph back to service detail screen');
    const restoredBtns = (
      backToSvcEdit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(restoredBtns.some((b) => b.callback_data === `order_start_${smmSvcId}`));
  } finally {
    db.deleteService(smmSvcId);
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Telegram bot automatically strips button styles and retries if upstream API rejects style field', async () => {
  const attempts: Array<{ method: string; hasStyle: boolean }> = [];
  telegramBot.clearConversations();
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    const markup = payload.reply_markup as
      | { inline_keyboard?: Array<Array<{ style?: string }>> }
      | undefined;
    const hasStyle = Boolean(
      markup?.inline_keyboard?.some((row) => row.some((btn) => Boolean(btn.style)))
    );
    attempts.push({ method, hasStyle });

    if (method === 'getChatMember') return { ok: true, result: { status: 'member' } };
    if ((method === 'sendMessage' || method === 'editMessageText') && hasStyle) {
      return { ok: false, error_code: 400, description: 'Bad Request: unknown field style' };
    }
    return { ok: true, result: { message_id: attempts.length } };
  });

  try {
    await telegramBot.handleUpdate({
      update_id: 2010,
      message: {
        message_id: 2010,
        chat: { id: 44556677 },
        from: { id: 44556677, first_name: 'فهد' },
        text: '/start',
      },
    });
    const sendAttempts = attempts.filter((a) => a.method === 'sendMessage');
    assert.equal(sendAttempts.length, 2);
    assert.equal(sendAttempts[0].hasStyle, true);
    assert.equal(sendAttempts[1].hasStyle, false);
  } finally {
    telegramBot.setApiTransport(null);
  }
});

test('New user passes "I am not a robot" challenge before forced channel subscription and bot services, while admins can toggle protection', async () => {
  const calls: RecordedCall[] = [];
  telegramBot.clearConversations();
  let isChannelMember = false;
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    if (method === 'getChatMember') {
      return {
        ok: true,
        result: { status: isChannelMember ? 'member' : 'left' },
      };
    }
    return { ok: true, result: { message_id: calls.length } };
  });

  db.resetDefaultBotButtons();
  const chanId = db.addRequiredChannel(
    '-1009988776655',
    'قناة المتجر الرسمية',
    'https://t.me/testofficial'
  );
  const newUserId = 91929394;

  const extractChallenge = (msgCall: RecordedCall) => {
    const m = String(msgCall.payload.text).match(/(\d+)\s*\+\s*(\d+)\s*=\s*؟/);
    assert.ok(m, `Expected math question in: ${String(msgCall.payload.text)}`);
    const ans = Number(m[1]) + Number(m[2]);
    const btns = (
      msgCall.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string; style?: string }>>;
      }
    ).inline_keyboard.flat();
    const right = btns.find((b) => b.callback_data?.endsWith(`_${ans}`));
    const wrong = btns.find(
      (b) => b.callback_data?.startsWith('vh_') && b.callback_data !== 'vh_refresh' && b !== right
    );
    return { ans, right, wrong, btns };
  };

  try {
    // 1. New user sends /start -> gets human verification challenge (not channel sub or services yet)
    await telegramBot.handleUpdate({
      update_id: 3001,
      message: {
        message_id: 3001,
        chat: { id: newUserId },
        from: { id: newUserId, first_name: 'خالد', username: 'khaled_new' },
        text: '/start',
      },
    });
    assert.equal(db.getUser(newUserId)?.is_human_verified, false);
    const firstMsg = [...calls]
      .reverse()
      .find((c) => c.method === 'sendMessage' && c.payload.chat_id === newUserId)!;
    assert.ok(String(firstMsg.payload.text).includes('أثبت أنك لست روبوت'));
    const c1 = extractChallenge(firstMsg);
    assert.ok(c1.right && c1.wrong);

    // 2. Unverified user tries to bypass via "طلباتي", check_subscription, and svc_1 -> all blocked by challenge
    calls.length = 0;
    await telegramBot.handleUpdate({
      update_id: 3002,
      message: {
        message_id: 3002,
        chat: { id: newUserId },
        from: { id: newUserId, first_name: 'خالد' },
        text: 'طلباتي',
      },
    });
    const bypassTextMsg = [...calls].reverse().find((c) => c.method === 'sendMessage')!;
    assert.ok(String(bypassTextMsg.payload.text).includes('أثبت أنك لست روبوت'));

    await telegramBot.handleUpdate({
      update_id: 3003,
      callback_query: {
        id: 'cq_bypass_sub',
        from: { id: newUserId, first_name: 'خالد' },
        data: 'check_subscription',
        message: { message_id: 3002, chat: { id: newUserId } },
      },
    });
    const bypassCbEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    assert.ok(String(bypassCbEdit.payload.text).includes('أثبت أنك لست روبوت'));

    // 3. Wrong answer triggers alert and refreshes challenge
    const c2 = extractChallenge(bypassCbEdit);
    await telegramBot.handleUpdate({
      update_id: 3004,
      callback_query: {
        id: 'cq_wrong_ans',
        from: { id: newUserId, first_name: 'خالد' },
        data: c2.wrong!.callback_data!,
        message: { message_id: 3002, chat: { id: newUserId } },
      },
    });
    const wrongAlert = [...calls].reverse().find((c) => c.method === 'answerCallbackQuery');
    assert.ok(String(wrongAlert?.payload.text).includes('إجابة خاطئة'));
    assert.equal(db.getUser(newUserId)?.is_human_verified, false);

    // 4. Refresh button rotates question, then solving right answer transitions smoothly to forced channel subscription
    const afterWrongEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    await telegramBot.handleUpdate({
      update_id: 3005,
      callback_query: {
        id: 'cq_refresh',
        from: { id: newUserId, first_name: 'خالد' },
        data: 'vh_refresh',
        message: { message_id: 3002, chat: { id: newUserId } },
      },
    });
    const refreshedEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    assert.notEqual(refreshedEdit, afterWrongEdit);
    const c3 = extractChallenge(refreshedEdit);

    calls.length = 0;
    await telegramBot.handleUpdate({
      update_id: 3006,
      callback_query: {
        id: 'cq_right_ans',
        from: { id: newUserId, first_name: 'خالد' },
        data: c3.right!.callback_data!,
        message: { message_id: 3002, chat: { id: newUserId } },
      },
    });
    assert.equal(db.getUser(newUserId)?.is_human_verified, true);
    const channelGateEdit = calls.find(
      (c) => c.method === 'editMessageText' && c.payload.message_id === 3002
    );
    assert.ok(channelGateEdit, 'Solved verification must morph in place into forced channel gate');
    const channelBtns = (
      channelGateEdit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; url?: string; callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(channelBtns.some((b) => b.url === 'https://t.me/testofficial'));
    assert.ok(channelBtns.some((b) => b.callback_data === 'check_subscription'));

    // 5. User subscribes to required channel and presses check_subscription -> services & main menu appear
    isChannelMember = true;
    calls.length = 0;
    await telegramBot.handleUpdate({
      update_id: 3007,
      callback_query: {
        id: 'cq_joined_sub',
        from: { id: newUserId, first_name: 'خالد' },
        data: 'check_subscription',
        message: { message_id: 3002, chat: { id: newUserId } },
      },
    });
    const menuEdit = calls.find(
      (c) => c.method === 'editMessageText' && c.payload.message_id === 3002
    );
    assert.ok(menuEdit, 'Verified + subscribed user should see main menu in place');
    const menuCallbacks = (
      menuEdit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard
      .flat()
      .map((b) => b.callback_data);
    assert.ok(menuCallbacks.includes('herosms_apps_p_0'));
    assert.ok(menuCallbacks.includes('my_orders'));

    // 6. Returning verified user skips verification on subsequent /start
    calls.length = 0;
    await telegramBot.handleUpdate({
      update_id: 3008,
      message: {
        message_id: 3008,
        chat: { id: newUserId },
        from: { id: newUserId, first_name: 'خالد' },
        text: '/start',
      },
    });
    const returningMsg = [...calls].reverse().find((c) => c.method === 'sendMessage')!;
    assert.equal(String(returningMsg.payload.text).includes('أثبت أنك لست روبوت'), false);

    // 7. Deep-link /start svc_1 on unverified user -> CAPTCHA -> channel subscription -> directly opens svc_1
    isChannelMember = false;
    const deepUserId = 95969798;
    calls.length = 0;
    await telegramBot.handleUpdate({
      update_id: 3009,
      message: {
        message_id: 3009,
        chat: { id: deepUserId },
        from: { id: deepUserId, first_name: 'ماجد' },
        text: '/start svc_1',
      },
    });
    const deepChallengeMsg = [...calls].reverse().find((c) => c.method === 'sendMessage')!;
    const cDeep = extractChallenge(deepChallengeMsg);
    await telegramBot.handleUpdate({
      update_id: 3010,
      callback_query: {
        id: 'cq_deep_verify',
        from: { id: deepUserId, first_name: 'ماجد' },
        data: cDeep.right!.callback_data!,
        message: { message_id: 3009, chat: { id: deepUserId } },
      },
    });
    const deepSubEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    assert.ok(String(deepSubEdit.payload.text).includes('تم التحقق'));

    isChannelMember = true;
    await telegramBot.handleUpdate({
      update_id: 3011,
      callback_query: {
        id: 'cq_deep_sub',
        from: { id: deepUserId, first_name: 'ماجد' },
        data: 'check_subscription',
        message: { message_id: 3009, chat: { id: deepUserId } },
      },
    });
    const deepSvcEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    const deepSvcBtns = (
      deepSvcEdit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ callback_data?: string }>>;
      }
    ).inline_keyboard
      .flat()
      .map((b) => b.callback_data);
    assert.ok(
      deepSvcBtns.includes('order_start_1') || deepSvcBtns.includes('deposit_menu'),
      'After CAPTCHA and forced channel join, deep-link /start svc_1 should open service 1'
    );

    // 8. Admin can toggle human verification off & back on from /admin -> adm_manage_channels
    await telegramBot.handleUpdate({
      update_id: 3012,
      callback_query: {
        id: 'cq_adm_hv_off',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'adm_toggle_human_verify',
        message: { message_id: 3012, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getSetting('human_verification_enabled', '1'), '0');

    calls.length = 0;
    const bypassUserWhenOff = 98979695;
    await telegramBot.handleUpdate({
      update_id: 3013,
      message: {
        message_id: 3013,
        chat: { id: bypassUserWhenOff },
        from: { id: bypassUserWhenOff, first_name: 'ياسر' },
        text: '/start',
      },
    });
    const offStartMsg = [...calls].reverse().find((c) => c.method === 'sendMessage')!;
    assert.equal(String(offStartMsg.payload.text).includes('أثبت أنك لست روبوت'), false);

    // Re-enable human verification
    await telegramBot.handleUpdate({
      update_id: 3014,
      callback_query: {
        id: 'cq_adm_hv_on',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: 'adm_toggle_human_verify',
        message: { message_id: 3012, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getSetting('human_verification_enabled', '1'), '1');
  } finally {
    db.deleteRequiredChannel(chanId.id);
    db.setSetting('human_verification_enabled', '1');
    db.clearAllBotButtons();
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Telegram bot renders dynamic placeholders and contextual back buttons across nested flows', async () => {
  const calls = setupMockTransport();
  const origWelcome = db.getSetting('welcome_text', '');
  const origDeposit = db.getSetting('deposit_text', '');
  const origSupport = db.getSetting('support_text', '');
  const origHumanVerify = db.getSetting('human_verification_enabled', '1');
  const testUserId = 87654321;

  try {
    db.setSetting('human_verification_enabled', '0');
    db.clearAllBotButtons();

    const user = db.getOrCreateUser(testUserId, 'sara_user', 'سارة');
    db.setUserHumanVerified(testUserId, true);

    db.setSetting(
      'welcome_text',
      'أهلاً {user_name}! رقم حسابك {account_id} ورصيدك {balance} ({currency})'
    );
    db.setSetting('deposit_text', 'مرحباً {user_name} ({account_id})، رصيدك الآن {balance}');
    db.setSetting('support_text', 'تواصل {user_name} ({account_id}) مع المشرف {admin_id}');

    // 1. /start renders all dynamic placeholders in welcome_text
    await telegramBot.handleUpdate({
      update_id: 4001,
      message: {
        message_id: 4001,
        chat: { id: testUserId },
        from: { id: testUserId, first_name: 'سارة', username: 'sara_user' },
        text: '/start',
      },
    });
    const welcomeMsg = [...calls].reverse().find((c) => c.method === 'sendMessage')!;
    const welcomeText = String(welcomeMsg.payload.text);
    assert.ok(welcomeText.includes('أهلاً سارة!'));
    assert.ok(welcomeText.includes(String(user.account_id)));
    assert.ok(welcomeText.includes('($)'));

    // 2. Profile -> Currency Menu -> Change currency -> contextual Back points to my_profile
    calls.length = 0;
    await telegramBot.handleUpdate({
      update_id: 4002,
      callback_query: {
        id: 'cq_ctx_prof',
        from: { id: testUserId, first_name: 'سارة' },
        data: 'my_profile',
        message: { message_id: 4001, chat: { id: testUserId } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 4003,
      callback_query: {
        id: 'cq_ctx_curr',
        from: { id: testUserId, first_name: 'سارة' },
        data: 'currency_menu',
        message: { message_id: 4001, chat: { id: testUserId } },
      },
    });
    const currEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    const currBtns = (
      currEdit.payload.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data?: string }>> }
    ).inline_keyboard.flat();
    assert.ok(
      currBtns.some((b) => b.callback_data === 'my_profile' && b.text.includes('رجوع إلى حسابي ومحفظتي'))
    );
    assert.ok(currBtns.some((b) => b.callback_data === 'main_menu'));

    // Return to my_profile -> back button resets cleanly to main_menu
    await telegramBot.handleUpdate({
      update_id: 4004,
      callback_query: {
        id: 'cq_ctx_prof_back',
        from: { id: testUserId, first_name: 'سارة' },
        data: 'my_profile',
        message: { message_id: 4001, chat: { id: testUserId } },
      },
    });
    const profBackEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    const profBackBtns = (
      profBackEdit.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }
    ).inline_keyboard.flat();
    assert.equal(
      profBackBtns.some((b) => b.callback_data === 'my_profile'),
      false,
      'Returning to profile must not link back to itself'
    );

    // 3. Deposit & Support screens apply dynamic placeholders + contextual back
    await telegramBot.handleUpdate({
      update_id: 4005,
      callback_query: {
        id: 'cq_ctx_dep',
        from: { id: testUserId, first_name: 'سارة' },
        data: 'deposit_menu',
        message: { message_id: 4001, chat: { id: testUserId } },
      },
    });
    const depEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    assert.ok(String(depEdit.payload.text).includes(`مرحباً سارة (${user.account_id})`));
    const depBtns = (
      depEdit.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }
    ).inline_keyboard.flat();
    assert.ok(depBtns.some((b) => b.callback_data === 'my_profile'));

    await telegramBot.handleUpdate({
      update_id: 4006,
      callback_query: {
        id: 'cq_ctx_sup',
        from: { id: testUserId, first_name: 'سارة' },
        data: 'contact_support',
        message: { message_id: 4001, chat: { id: testUserId } },
      },
    });
    const supEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    assert.ok(String(supEdit.payload.text).includes(`تواصل سارة (${user.account_id})`));
    assert.ok(String(supEdit.payload.text).includes(String(ADMIN_ID)));

    // 4. Nested Submenu + child custom text button + child service contextual back
    const rootSub = db.addBotButton({
      label: '🚀 قسم الرشق',
      target_type: 'submenu',
      target_value: 'أهلاً {user_name} في قسم الرشق!',
      reply_message: 'أهلاً {user_name} في قسم الرشق!',
      parent_button_id: null,
      row_width: 'full',
      is_active: true,
    });
    const childSub = db.addBotButton({
      label: '📸 إنستقرام',
      target_type: 'submenu',
      target_value: 'رصيدك {balance} ({account_id})',
      reply_message: 'رصيدك {balance} ({account_id})',
      parent_button_id: rootSub.id,
      row_width: 'full',
      is_active: true,
    });
    const childTextBtn = db.addBotButton({
      label: '📢 تعليمات الطلب',
      target_type: 'text',
      target_value: 'مرحباً {user_name} حسابك {account_id}',
      parent_button_id: childSub.id,
      row_width: 'full',
      is_active: true,
    });

    await telegramBot.handleUpdate({
      update_id: 4007,
      callback_query: {
        id: 'cq_sub_2',
        from: { id: testUserId, first_name: 'سارة' },
        data: `submenu_btn_${childSub.id}`,
        message: { message_id: 4001, chat: { id: testUserId } },
      },
    });
    const sub2Edit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    assert.ok(String(sub2Edit.payload.text).includes(String(user.account_id)));
    const sub2Btns = (
      sub2Edit.payload.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data?: string }>> }
    ).inline_keyboard.flat();
    assert.ok(
      sub2Btns.some(
        (b) => b.callback_data === `submenu_btn_${rootSub.id}` && b.text.includes('رجوع إلى 🚀 قسم الرشق')
      )
    );

    await telegramBot.handleUpdate({
      update_id: 4008,
      callback_query: {
        id: 'cq_custom_nested',
        from: { id: testUserId, first_name: 'سارة' },
        data: `custom_btn_${childTextBtn.id}`,
        message: { message_id: 4001, chat: { id: testUserId } },
      },
    });
    const customNestedEdit = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    assert.ok(String(customNestedEdit.payload.text).includes(`مرحباً سارة حسابك ${user.account_id}`));
    const customNestedBtns = (
      customNestedEdit.payload.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data?: string }>> }
    ).inline_keyboard.flat();
    assert.ok(
      customNestedBtns.some(
        (b) => b.callback_data === `submenu_btn_${childSub.id}` && b.text.includes('رجوع إلى 📸 إنستقرام')
      )
    );
    assert.ok(customNestedBtns.some((b) => b.callback_data === 'main_menu'));

    // 5. Insufficient balance on order_start_ renders contextual svc_ + deposit_menu buttons
    const activeSvc = db.getActiveServices()[0];
    if (activeSvc) {
      await telegramBot.handleUpdate({
        update_id: 4009,
        callback_query: {
          id: 'cq_low_bal_order',
          from: { id: testUserId, first_name: 'سارة' },
          data: `order_start_${activeSvc.id}`,
          message: { message_id: 4001, chat: { id: testUserId } },
        },
      });
      const lowBalMsg = [...calls].reverse().find((c) => c.method === 'sendMessage')!;
      const lowBalBtns = (
        lowBalMsg.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }
      ).inline_keyboard.flat();
      assert.ok(lowBalBtns.some((b) => b.callback_data === 'deposit_menu'));
      assert.ok(lowBalBtns.some((b) => b.callback_data === `svc_${activeSvc.id}`));
      assert.ok(lowBalBtns.some((b) => b.callback_data === 'main_menu'));
    }
  } finally {
    db.setSetting('welcome_text', origWelcome);
    db.setSetting('deposit_text', origDeposit);
    db.setSetting('support_text', origSupport);
    db.setSetting('human_verification_enabled', origHumanVerify);
    db.resetDefaultBotButtons();
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('5-decimal pricing (0.00111) deducts exact amount and Telegram deposit lets customers pick transfer currency', async () => {
  const calls = setupMockTransport();
  const origHumanVerify = db.getSetting('human_verification_enabled', '1');
  db.setSetting('human_verification_enabled', '0');

  try {
    // 1. Create a 5-decimal priced service (0.00111) and verify exact balance deduction
    const buyerId = 8800112233;
    db.getOrCreateUser(buyerId, 'buyer5', 'مشتري الدقة');
    db.updateBalance(buyerId, 1.0);

    const cat = db.getCategories()[0];
    assert.ok(cat);
    const svcId = db.addService(cat.id, 'خدمة دقيقة 5 كسور', 'وصف', 0.00111, 1, 1000, 'manual', 'تنفيذ مباشر');
    const createdSvc = db.getServiceById(svcId)!;
    assert.equal(createdSvc.price, 0.00111);

    const order = db.createOrder({
      userId: buyerId,
      serviceId: svcId,
      targetLink: 'https://example.com',
      quantity: 1,
      cost: createdSvc.price,
    })!;
    assert.equal(order.cost, 0.00111);
    assert.equal(db.getUser(buyerId)!.balance, 0.99889);

    // Cancel & refund should restore exact 1.00000
    const cancelled = db.cancelAndRefundOrder(order.id);
    assert.ok(cancelled);
    assert.equal(db.getUser(buyerId)!.balance, 1.0);

    // 2. Customer deposit currency selection flow via Telegram Bot:
    // Step 1: deposit_menu -> shows currency buttons (dep_curr_YER_N, dep_curr_USD, etc.)
    const depUserId = 8800112244;
    db.getOrCreateUser(depUserId, 'dep_user', 'طارق');
    const beforeBal = db.getUser(depUserId)!.balance;

    await telegramBot.handleUpdate({
      update_id: 5101,
      callback_query: {
        id: 'cq_dep_menu',
        from: { id: depUserId, first_name: 'طارق' },
        data: 'deposit_menu',
        message: { message_id: 5101, chat: { id: depUserId } },
      },
    });
    const currMenuCall = [...calls].reverse().find((c) => c.method === 'editMessageText' || c.method === 'sendMessage')!;
    const currBtns = (
      currMenuCall.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }
    ).inline_keyboard.flat();
    assert.ok(currBtns.some((b) => b.callback_data === 'dep_curr_YER_N'));
    assert.ok(currBtns.some((b) => b.callback_data === 'dep_curr_USD'));

    // Step 2: pick YER_N -> shows payment methods with dep_m_YER_N__<key>
    await telegramBot.handleUpdate({
      update_id: 5102,
      callback_query: {
        id: 'cq_dep_curr_yern',
        from: { id: depUserId, first_name: 'طارق' },
        data: 'dep_curr_YER_N',
        message: { message_id: 5101, chat: { id: depUserId } },
      },
    });
    const methodsCall = [...calls].reverse().find((c) => c.method === 'editMessageText')!;
    const methodBtns = (
      methodsCall.payload.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }
    ).inline_keyboard.flat();
    const firstMethodBtn = methodBtns.find((b) => b.callback_data?.startsWith('dep_m_YER_N__'));
    assert.ok(firstMethodBtn?.callback_data);
    const methodKey = firstMethodBtn.callback_data.replace('dep_m_YER_N__', '');

    // Step 3: pick payment method -> start_submit_receipt_YER_N__<key>
    await telegramBot.handleUpdate({
      update_id: 5103,
      callback_query: {
        id: 'cq_dep_m',
        from: { id: depUserId, first_name: 'طارق' },
        data: firstMethodBtn.callback_data,
        message: { message_id: 5101, chat: { id: depUserId } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 5104,
      callback_query: {
        id: 'cq_dep_rcpt',
        from: { id: depUserId, first_name: 'طارق' },
        data: `start_submit_receipt_YER_N__${methodKey}`,
        message: { message_id: 5101, chat: { id: depUserId } },
      },
    });

    // Step 4: Send receipt photo without amount -> bot asks for transferred amount in YER_N
    await telegramBot.handleUpdate({
      update_id: 5105,
      message: {
        message_id: 5105,
        chat: { id: depUserId },
        from: { id: depUserId, first_name: 'طارق' },
        photo: [{ file_id: 'receipt_file_id_1' }],
      },
    });
    const askAmtMsg = [...calls].reverse().find((c) => c.method === 'sendMessage')!;
    assert.ok(String(askAmtMsg.payload.text).includes('تحديد مبلغ التحويل'));

    // Step 5: Send localized Arabic-Indic amount '٥٣٥٠' (5350 YER_N at 535/$1 => $10.00 USD)
    await telegramBot.handleUpdate({
      update_id: 5106,
      message: {
        message_id: 5106,
        chat: { id: depUserId },
        from: { id: depUserId, first_name: 'طارق' },
        text: '٥٣٥٠',
      },
    });

    const userDeposits = db.getDeposits(depUserId);
    assert.equal(userDeposits.length, 1);
    const createdDep = userDeposits[0];
    assert.equal(createdDep.currency_code, 'YER_N');
    assert.equal(createdDep.original_amount, 5350);
    assert.equal(createdDep.exchange_rate, 535);
    assert.equal(createdDep.amount, 10);

    // Step 6: Admin approves deposit -> credits exact $10.00 USD
    await telegramBot.handleUpdate({
      update_id: 5107,
      callback_query: {
        id: 'cq_adm_appr',
        from: { id: ADMIN_ID, first_name: 'المشرف العام' },
        data: `adm_appr_dep_${createdDep.id}`,
        message: { message_id: 5199, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getUser(depUserId)!.balance, Number((beforeBal + 10).toFixed(5)));
  } finally {
    db.setSetting('human_verification_enabled', origHumanVerify);
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Telegram dialogs, buttons, orders, swap/cancel, and watchdog alerts omit provider names while DB preserves provider tracking', async () => {
  const calls = setupMockTransport();
  const providerRegex =
    /Hero-SMS|GrizzlySMS|Grizzly SMS|5sim|SMSPool|Vak-SMS|JustAnotherPanel|\bJAP\b|Peakerr|SMMKings|BulkFollows|hero-sms\.com|justanotherpanel\.com|المزود/i;

  const origHumanVerify = db.getSetting('human_verification_enabled', '1');
  const origIsConfigured = smsClient.isConfigured.bind(smsClient);
  const origGetNumberCleanDetailed = smsClient.getNumberCleanDetailed.bind(smsClient);
  const origGetStatusAndCode = smsClient.getStatusAndCode.bind(smsClient);
  const origSetStatusDetailed = smsClient.setStatusDetailed.bind(smsClient);
  const origGetNumberDetailed = smsClient.getNumberDetailed.bind(smsClient);

  db.setSetting('human_verification_enabled', '0');
  db.resetDefaultBotButtons();
  db.resetDefaultSystemButtonsConfig();

  smsClient.isConfigured = () => true;
  smsClient.getNumberCleanDetailed = async () => ({
    ok: true,
    data: { id: 'ACT_NOPROV_1', phone: '966501112233' },
  });
  smsClient.getStatusAndCode = async () => ({ status: 'waiting', message: 'waiting' });
  smsClient.setStatusDetailed = async () => ({ ok: true, raw: 'ACCESS_CANCEL' });
  smsClient.getNumberDetailed = async () => ({
    ok: true,
    data: { id: 'ACT_NOPROV_2', phone: '966504445566' },
  });

  const customerId = 9911223344;
  const user = db.getOrCreateUser(customerId, 'no_prov_user', 'نايف');
  db.setUserHumanVerified(customerId, true);
  db.updateBalance(customerId, 20 - user.balance);

  const catId = db.addCategory('قسم اختبار إخفاء المزود', '📱', 'وصف القسم');
  const smsSvcId = db.addService(
    catId,
    'رقم واتساب سعودي',
    'تفعيل فوري',
    1.5,
    1,
    1,
    'sms',
    'wa:53',
    'Hero-SMS'
  );

  try {
    // 1. /start and categories_menu button labels & texts
    await telegramBot.handleUpdate({
      update_id: 9101,
      message: {
        message_id: 9101,
        chat: { id: customerId },
        from: { id: customerId, first_name: 'نايف' },
        text: '/start',
      },
    });
    await telegramBot.handleUpdate({
      update_id: 9102,
      callback_query: {
        id: 'cq_np_cats',
        from: { id: customerId, first_name: 'نايف' },
        data: 'categories_menu',
        message: { message_id: 9101, chat: { id: customerId } },
      },
    });

    // 2. Service details view & SMS purchase
    await telegramBot.handleUpdate({
      update_id: 9103,
      callback_query: {
        id: 'cq_np_svc',
        from: { id: customerId, first_name: 'نايف' },
        data: `svc_${smsSvcId}`,
        message: { message_id: 9101, chat: { id: customerId } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 9104,
      callback_query: {
        id: 'cq_np_buy',
        from: { id: customerId, first_name: 'نايف' },
        data: `order_start_${smsSvcId}`,
        message: { message_id: 9101, chat: { id: customerId } },
      },
    });

    const createdOrder = db.getUserOrders(customerId, 5)[0];
    assert.ok(createdOrder);
    assert.equal(createdOrder.provider_id, 'herosms');
    assert.equal(createdOrder.provider_name, 'Hero-SMS');

    // 3. Swap, watchdog notification, and cancel
    await telegramBot.handleUpdate({
      update_id: 9105,
      callback_query: {
        id: 'cq_np_swap',
        from: { id: customerId, first_name: 'نايف' },
        data: `swap_sms_${createdOrder.id}`,
        message: { message_id: 9102, chat: { id: customerId } },
      },
    });
    await telegramBot.notifyWatchdogOrderEvent({
      type: 'auto_replaced',
      order: createdOrder,
      providerName: 'Hero-SMS',
      reason: 'banned',
      oldPhone: '+966501112233',
      newPhone: '+966504445566',
    });
    await telegramBot.handleUpdate({
      update_id: 9106,
      callback_query: {
        id: 'cq_np_cancel',
        from: { id: customerId, first_name: 'نايف' },
        data: `cncl_sms_${createdOrder.id}`,
        message: { message_id: 9102, chat: { id: customerId } },
      },
    });

    // 4. Verify zero provider mentions across all outgoing Telegram texts & inline button labels
    for (const call of calls) {
      const text = String(call.payload.text ?? call.payload.caption ?? '');
      assert.doesNotMatch(
        text,
        providerRegex,
        `Telegram ${call.method} text must not mention provider names: ${text}`
      );
      const markup = call.payload.reply_markup as
        | { inline_keyboard?: Array<Array<{ text?: string }>> }
        | undefined;
      for (const btn of markup?.inline_keyboard?.flat() ?? []) {
        assert.doesNotMatch(
          String(btn.text ?? ''),
          providerRegex,
          `Telegram button label must not mention provider names: ${btn.text}`
        );
      }
    }
  } finally {
    db.deleteService(smsSvcId);
    db.deleteCategory(catId);
    db.resetDefaultBotButtons();
    db.resetDefaultSystemButtonsConfig();
    db.setSetting('human_verification_enabled', origHumanVerify);
    smsClient.isConfigured = origIsConfigured;
    smsClient.getNumberCleanDetailed = origGetNumberCleanDetailed;
    smsClient.getStatusAndCode = origGetStatusAndCode;
    smsClient.setStatusDetailed = origSetStatusDetailed;
    smsClient.getNumberDetailed = origGetNumberDetailed;
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Telegram bot throttles repeated callback spam with persisted cooldown alert while keeping ADMIN_ID exempt', async () => {
  const calls = setupMockTransport();
  const userId = 99887766;
  db.getOrCreateUser(userId, 'spam_guard_user', 'سالم');
  db.setUserHumanVerified(userId, true);
  db.resetDefaultBotButtons();

  try {
    // 8 rapid repeated taps on the exact same callback succeed
    for (let i = 0; i < 8; i++) {
      await telegramBot.handleUpdate({
        update_id: 9500 + i,
        callback_query: {
          id: `cq_spam_ok_${i}`,
          from: { id: userId, first_name: 'سالم' },
          data: 'my_profile',
          message: { message_id: 700, chat: { id: userId } },
        },
      });
    }

    const beforeBlockCount = calls.length;
    // 9th tap triggers repeat_spam rate limit and shows Arabic cooldown alert
    await telegramBot.handleUpdate({
      update_id: 9510,
      callback_query: {
        id: 'cq_spam_blocked',
        from: { id: userId, first_name: 'سالم' },
        data: 'my_profile',
        message: { message_id: 700, chat: { id: userId } },
      },
    });

    const blockCalls = calls.slice(beforeBlockCount);
    const alertAnswer = blockCalls.find((c) => c.method === 'answerCallbackQuery');
    assert.ok(alertAnswer, 'Throttled callback must reply via answerCallbackQuery');
    assert.equal(alertAnswer.payload.show_alert, true);
    assert.match(String(alertAnswer.payload.text ?? ''), /تم تقييد الضغط المتكرر مؤقتاً/);
    assert.equal(
      blockCalls.some((c) => c.method === 'sendMessage' || c.method === 'editMessageText'),
      false,
      'Throttled callback must not render screen again'
    );

    // ADMIN_ID remains exempt even under high callback frequency
    for (let j = 0; j < 12; j++) {
      await telegramBot.handleUpdate({
        update_id: 9600 + j,
        callback_query: {
          id: `cq_admin_${j}`,
          from: { id: ADMIN_ID, first_name: 'المدير' },
          data: 'main_menu',
          message: { message_id: 701, chat: { id: ADMIN_ID } },
        },
      });
    }
    const adminThrottleAlerts = calls.filter(
      (c) =>
        c.method === 'answerCallbackQuery' &&
        String(c.payload.callback_query_id ?? '').startsWith('cq_admin_') &&
        /تم تقييد الضغط المتكرر/.test(String(c.payload.text ?? ''))
    );
    assert.equal(adminThrottleAlerts.length, 0);
  } finally {
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Instant Telegram customer status notifications alert deposits, OTP arrival, SMM completion, and cancellations once without mentioning providers', async () => {
  const calls = setupMockTransport();
  const providerRegex =
    /Hero-SMS|GrizzlySMS|Grizzly SMS|5sim|SMSPool|Vak-SMS|JustAnotherPanel|\bJAP\b|Peakerr|SMMKings|BulkFollows|hero-sms\.com|justanotherpanel\.com|المزود/i;

  const customerId = 99885544;
  const user = db.getOrCreateUser(customerId, 'notify_cust', 'طارق');
  db.updateBalance(customerId, 30 - user.balance);

  try {
    // 1. Deposit approval & rejection alerts
    const depApproved = db.createDeposit(customerId, 'بنك الكريمي', 15, 'إيصال #9001');
    db.approveDeposit(depApproved.id);
    const depRejected = db.createDeposit(customerId, 'USDT', 5, 'إيصال #9002');
    db.rejectDeposit(depRejected.id);

    const apprOk = await telegramBot.notifyCustomerDepositDecision(depApproved, true);
    const rejcOk = await telegramBot.notifyCustomerDepositDecision(depRejected, false);
    assert.equal(apprOk, true);
    assert.equal(rejcOk, true);

    // 2. Order completion & deduplication
    const smmOrder = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: '[Peakerr #77] متابعين انستقرام ثابت',
      apiTypeOverride: 'smm',
      targetLink: 'https://instagram.com/tariq_test',
      quantity: 500,
      cost: 2.5,
      externalOrderId: 'PK77',
      providerId: 'peakerr',
      providerName: 'Peakerr',
    });
    assert.ok(smmOrder);
    const completedSmm = db.updateOrderSmmTracking(smmOrder.id, {
      delivered: 500,
      progressPct: 100,
      mappedStatus: 'completed',
    })!;

    const firstNotify = await telegramBot.notifyCustomerOrderStatusUpdate(completedSmm, {
      delivered: 500,
      progressPct: 100,
      deduplicateKey: 'completed',
    });
    const duplicateNotify = await telegramBot.notifyCustomerOrderStatusUpdate(completedSmm, {
      delivered: 500,
      progressPct: 100,
      deduplicateKey: 'completed',
    });
    assert.equal(firstNotify, true);
    assert.equal(duplicateNotify, false, 'Repeated completion status must be deduplicated');

    // 3. Cancellation / refund alert & deduplication
    const smsOrder = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: '[Hero-SMS] رقم واتساب أمريكا',
      apiTypeOverride: 'sms',
      targetLink: '+12025550199',
      quantity: 1,
      cost: 1.25,
      activationId: 'ACT_NOTIFY_1',
      phoneNumber: '+12025550199',
      providerId: 'herosms',
      providerName: 'Hero-SMS',
    });
    assert.ok(smsOrder);
    const cancelledOrder = db.cancelAndRefundOrder(smsOrder.id)!;
    const cancelFirst = await telegramBot.notifyCustomerOrderStatusUpdate(cancelledOrder, {
      refundedAmount: 1.25,
      newBalance: db.getUser(customerId)!.balance,
      deduplicateKey: 'cancelled',
    });
    const cancelDup = await telegramBot.notifyCustomerOrderStatusUpdate(cancelledOrder, {
      refundedAmount: 1.25,
      newBalance: db.getUser(customerId)!.balance,
      deduplicateKey: 'cancelled',
    });
    assert.equal(cancelFirst, true);
    assert.equal(cancelDup, false);

    // 4. Verify all pushed notifications omit provider names
    const sentMessages = calls.filter((c) => c.method === 'sendMessage');
    assert.equal(sentMessages.length, 4);
    for (const msg of sentMessages) {
      const text = String(msg.payload.text ?? '');
      assert.doesNotMatch(text, providerRegex, `Customer Telegram alert must omit provider names: ${text}`);
    }
    assert.match(String(sentMessages[0].payload.text), /تم تأكيد إيداع رصيدك/);
    assert.match(String(sentMessages[1].payload.text), /تم رفض طلب شحن الرصيد/);
    assert.match(String(sentMessages[2].payload.text), /تم اكتمال طلبك بنجاح/);
    assert.match(String(sentMessages[3].payload.text), /تم إلغاء الطلب واسترداد الرصيد/);
  } finally {
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Maintenance Mode: admin toggles adm_toggle_maintenance cleanly, customers see maintenance notice, and admin retains full access', async () => {
  const calls = setupMockTransport();
  const customerId = 889900112;
  const prevMaintMode = db.getSetting('maintenance_mode', '0');
  const prevMaintText = db.getSetting('maintenance_text', '');

  try {
    db.getOrCreateUser(customerId, 'maint_cust', 'عميل الصيانة', null);
    db.setUserHumanVerified(customerId, true);
    db.setSetting('maintenance_mode', '0');
    db.setSetting('maintenance_text', '🛠️ جاري تحديث البوت الآن وسوف ترجع الخدمة بأقرب وقت ممكن.');

    // 1. Admin toggles maintenance ON via admin dashboard callback
    await telegramBot.handleUpdate({
      update_id: 9101,
      callback_query: {
        id: 'cq_adm_maint_on',
        from: { id: ADMIN_ID, first_name: 'Admin', username: 'admin' },
        data: 'adm_toggle_maintenance',
        message: { message_id: 500, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.isMaintenanceModeEnabled(), true);

    const adminEdited = calls.filter(
      (c) => c.method === 'editMessageText' && c.payload.chat_id === ADMIN_ID
    );
    assert.ok(adminEdited.length >= 1, 'Admin dashboard should refresh after toggling maintenance');
    const latestAdminText = String(adminEdited[adminEdited.length - 1].payload.text ?? '');
    assert.match(latestAdminText, /حالة الصيانة.*مفعّل/);

    // 2. Customer sending /start receives the maintenance notice instead of main menu
    const beforeCustStart = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9102,
      message: {
        message_id: 501,
        chat: { id: customerId },
        from: { id: customerId, first_name: 'عميل الصيانة', username: 'maint_cust' },
        text: '/start',
      },
    });
    const custMsgs = calls
      .slice(beforeCustStart)
      .filter((c) => c.method === 'sendMessage' && c.payload.chat_id === customerId);
    assert.equal(custMsgs.length, 1);
    assert.match(String(custMsgs[0].payload.text), /البوت في حالة صيانة حالياً/);
    assert.match(String(custMsgs[0].payload.text), /سوف ترجع الخدمة بأقرب وقت ممكن/);
    assert.equal(custMsgs[0].payload.reply_markup, undefined, 'Main menu keyboard must not be shown during maintenance');

    // 3. Customer clicking any callback also receives maintenance alert + notice
    const beforeCustCb = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9103,
      callback_query: {
        id: 'cq_cust_during_maint',
        from: { id: customerId, first_name: 'عميل الصيانة', username: 'maint_cust' },
        data: 'main_menu',
        message: { message_id: 502, chat: { id: customerId } },
      },
    });
    const custCbAnswers = calls
      .slice(beforeCustCb)
      .filter((c) => c.method === 'answerCallbackQuery');
    const custCbMsgs = calls
      .slice(beforeCustCb)
      .filter((c) => c.method === 'sendMessage' && c.payload.chat_id === customerId);
    assert.ok(custCbAnswers.some((c) => String(c.payload.text).includes('صيانة')));
    assert.equal(custCbMsgs.length, 1);
    assert.match(String(custCbMsgs[0].payload.text), /البوت في حالة صيانة حالياً/);

    // 4. Admin can toggle maintenance back OFF
    await telegramBot.handleUpdate({
      update_id: 9104,
      callback_query: {
        id: 'cq_adm_maint_off',
        from: { id: ADMIN_ID, first_name: 'Admin', username: 'admin' },
        data: 'adm_toggle_maintenance',
        message: { message_id: 500, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.isMaintenanceModeEnabled(), false);

    // 5. Customer /start works normally again after maintenance ends
    const beforeCustRestored = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9105,
      message: {
        message_id: 503,
        chat: { id: customerId },
        from: { id: customerId, first_name: 'عميل الصيانة', username: 'maint_cust' },
        text: '/start',
      },
    });
    const restoredMsgs = calls
      .slice(beforeCustRestored)
      .filter((c) => c.method === 'sendMessage' && c.payload.chat_id === customerId);
    assert.equal(restoredMsgs.length, 1);
    assert.doesNotMatch(String(restoredMsgs[0].payload.text), /البوت في حالة صيانة حالياً/);
  } finally {
    db.setSetting('maintenance_mode', prevMaintMode);
    if (prevMaintText) db.setSetting('maintenance_text', prevMaintText);
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Step 1 OTP Enhancements: live unconfigured orders never return fake OTP, chk_sms_ cleans card buttons, and background watchdog auto-delivers OTP without duplicates', async () => {
  const calls = setupMockTransport();
  const prevHeroKey = process.env.HERO_SMS_API_KEY;
  const prevGrizzlyKey = process.env.GRIZZLY_SMS_API_KEY;
  const origFetch = globalThis.fetch;

  try {
    const customerId = 900777888;
    const customer = db.getOrCreateUser(customerId, 'otp_enh_user', 'عميل التحقق');
    db.setUserHumanVerified(customer.telegram_id, true);
    db.updateBalance(customer.telegram_id, 50);

    // 1. Live non-SIM order when provider key is missing -> MUST return error and NEVER generate fake simulated OTP
    delete process.env.GRIZZLY_SMS_API_KEY;
    const liveUnconfiguredOrder = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp USA',
      apiTypeOverride: 'sms',
      targetLink: '+13055550199',
      quantity: 1,
      cost: 2.0,
      activationId: 'GRZ_LIVE_NO_KEY_1',
      phoneNumber: '+13055550199',
      smsServiceCode: 'wa',
      smsCountryId: '187',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(liveUnconfiguredOrder);

    const noKeyRes = await checkSmsActivationCodeUnified(liveUnconfiguredOrder, {
      skipTelegramNotify: true,
    });
    assert.equal(noKeyRes.status, 'error');
    assert.equal(db.getOrderById(liveUnconfiguredOrder.id)?.status, 'processing');
    assert.equal(db.getOrderById(liveUnconfiguredOrder.id)?.sms_code, null);

    // Also test chk_sms_ via Telegram when provider is unconfigured -> alert error, order stays processing
    const beforeUnconfClick = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9201,
      callback_query: {
        id: 'cq_chk_unconf',
        from: { id: customerId, first_name: 'عميل التحقق', username: 'otp_enh_user' },
        data: `chk_sms_${liveUnconfiguredOrder.id}`,
        message: { message_id: 7001, chat: { id: customerId } },
      },
    });
    const unconfAns = calls
      .slice(beforeUnconfClick)
      .find((c) => c.method === 'answerCallbackQuery');
    assert.ok(unconfAns);
    assert.match(String(unconfAns.payload.text), /غير مفعّل|تعذر/);
    assert.equal(db.getOrderById(liveUnconfiguredOrder.id)?.sms_code, null);

    // 2. Simulated SIM* order via chk_sms_ -> returns simulated OTP, edits original card to remove Swap/Cancel buttons, and avoids duplicate push
    const simOrder = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: 'Telegram UK',
      apiTypeOverride: 'sms',
      targetLink: '+447700900888',
      quantity: 1,
      cost: 1.5,
      activationId: 'SIM_CHK_101',
      phoneNumber: '+447700900888',
      smsServiceCode: 'tg',
      smsCountryId: '16',
      providerId: 'herosms',
      providerName: 'Hero-SMS',
    });
    assert.ok(simOrder);

    const beforeSimClick = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9202,
      callback_query: {
        id: 'cq_chk_sim_1',
        from: { id: customerId, first_name: 'عميل التحقق', username: 'otp_enh_user' },
        data: `chk_sms_${simOrder.id}`,
        message: { message_id: 7002, chat: { id: customerId } },
      },
    });
    const simCompleted = db.getOrderById(simOrder.id)!;
    assert.equal(simCompleted.status, 'completed');
    assert.ok(simCompleted.sms_code);

    const simSlice = calls.slice(beforeSimClick);
    const editedCard = simSlice.find(
      (c) => c.method === 'editMessageText' && c.payload.message_id === 7002
    );
    assert.ok(editedCard, 'Original Telegram card must be edited when OTP arrives');
    assert.match(String(editedCard.payload.text), new RegExp(simCompleted.sms_code!));
    const editedButtons = (
      (editedCard.payload.reply_markup as { inline_keyboard?: Array<Array<{ callback_data?: string }>> })
        ?.inline_keyboard ?? []
    ).flat();
    assert.equal(
      editedButtons.some((b) => String(b.callback_data || '').startsWith('swap_sms_')),
      false,
      'Stale swap button must be removed once OTP arrives'
    );
    assert.equal(
      editedButtons.some((b) => String(b.callback_data || '').startsWith('cncl_sms_')),
      false,
      'Stale cancel button must be removed once OTP arrives'
    );

    // 3. Background watchdog automatically delivers live OTP even when autoReplaceEnabled is false (default) & deduplicates notifications
    process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-live-otp';
    const liveWatchdogOrder = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp GrizzlySMS',
      apiTypeOverride: 'sms',
      targetLink: '+966501119999',
      quantity: 1,
      cost: 2.5,
      activationId: 'GRZ_AUTO_OTP_777',
      phoneNumber: '+966501119999',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(liveWatchdogOrder);

    const beforeAutoSweep = calls.length;
    const events = await runAutoReplaceWatchdogSweep(
      (ev) => telegramBot.notifyWatchdogOrderEvent(ev),
      {
        nowMs: Date.parse(liveWatchdogOrder.created_at) + 15_000,
        checkLiveOtpNow: true,
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          const action = url.searchParams.get('action') ?? '';
          const id = url.searchParams.get('id') ?? '';
          if (action === 'getStatus' && id === 'GRZ_AUTO_OTP_777') {
            return new Response('STATUS_OK:741852', { status: 200 });
          }
          if (action === 'setStatus' && url.searchParams.get('status') === '6') {
            return new Response('ACCESS_ACTIVATION', { status: 200 });
          }
          return new Response('STATUS_WAIT_CODE', { status: 200 });
        },
      }
    );

    const otpEvent = events.find(
      (e) => e.order.id === liveWatchdogOrder.id && e.type === 'code_received'
    );
    assert.ok(otpEvent, 'Watchdog must automatically detect and emit arrived OTP');
    assert.equal(otpEvent.code, '741852');
    assert.equal(db.getOrderById(liveWatchdogOrder.id)?.status, 'completed');
    assert.equal(db.getOrderById(liveWatchdogOrder.id)?.sms_code, '741852');

    const autoMsgs = calls
      .slice(beforeAutoSweep)
      .filter((c) => c.method === 'sendMessage' && c.payload.chat_id === customerId);
    assert.equal(autoMsgs.length, 1);
    assert.match(String(autoMsgs[0].payload.text), /741852/);
    assert.doesNotMatch(String(autoMsgs[0].payload.text), /GrizzlySMS/i);

    // Clicking chk_sms_ afterwards must NOT send a second duplicate OTP message
    const beforeReClick = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9203,
      callback_query: {
        id: 'cq_chk_after_auto',
        from: { id: customerId, first_name: 'عميل التحقق', username: 'otp_enh_user' },
        data: `chk_sms_${liveWatchdogOrder.id}`,
        message: { message_id: 7003, chat: { id: customerId } },
      },
    });
    const reClickSendMsgs = calls
      .slice(beforeReClick)
      .filter((c) => c.method === 'sendMessage' && c.payload.chat_id === customerId);
    assert.equal(reClickSendMsgs.length, 0, 'Duplicate OTP sendMessage must not occur');
  } finally {
    globalThis.fetch = origFetch;
    if (prevHeroKey === undefined) delete process.env.HERO_SMS_API_KEY;
    else process.env.HERO_SMS_API_KEY = prevHeroKey;
    if (prevGrizzlyKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevGrizzlyKey;
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Step 2 Swap Enhancements: swap_sms_ shows 2-minute wait card at 5 stacked numbers & notifyAdminDeferredCancelAlert messages admin', async () => {
  const prevHeroKey = process.env.HERO_SMS_API_KEY;
  process.env.HERO_SMS_API_KEY = 'test-hero-swap-cap';

  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.setApiTransport(async (method, payload) => {
    calls.push({ method, payload });
    return { ok: true, result: { message_id: 9100 + calls.length } };
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const action = url.searchParams.get('action') ?? '';
    if (action === 'getStatus') return new Response('STATUS_WAIT_CODE', { status: 200 });
    if (action === 'setStatus') return new Response('EARLY_CANCEL_DENIED', { status: 200 });
    return new Response('ERR', { status: 400 });
  }) as typeof fetch;

  try {
    const customerId = 995501122;
    db.getOrCreateUser(customerId, 'swap_cap_user', 'عميل الاستبدال');
    db.setUserHumanVerified(customerId, true);
    db.updateBalance(customerId, 50);

    const order = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp USA (Hero-SMS)',
      apiTypeOverride: 'sms',
      targetLink: '+12025550900',
      quantity: 1,
      cost: 2.0,
      activationId: 'HERO_CAP_5',
      phoneNumber: '+12025550900',
      smsServiceCode: 'wa',
      smsCountryId: '187',
      providerId: 'herosms',
      providerName: 'Hero-SMS',
    });
    assert.ok(order);

    // Pre-stack 5 pending deferred cancellations for this order
    for (let i = 1; i <= 5; i++) {
      db.enqueueDeferredCancel({
        orderId: order.id,
        userId: customerId,
        providerId: 'herosms',
        providerName: 'Hero-SMS',
        activationId: `HERO_OLD_${i}`,
        phoneNumber: `+1202555000${i}`,
        reason: 'banned',
        unlockAfterSec: 120,
      });
    }

    const beforeClick = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9501,
      callback_query: {
        id: 'cq_swap_cap_5',
        from: { id: customerId, first_name: 'عميل الاستبدال', username: 'swap_cap_user' },
        data: `swap_sms_${order.id}_banned`,
        message: { message_id: 8801, chat: { id: customerId } },
      },
    });

    const swapSlice = calls.slice(beforeClick);
    const answerCall = swapSlice.find((c) => c.method === 'answerCallbackQuery');
    assert.ok(answerCall);
    assert.match(String(answerCall.payload.text), /دقيقتين/);

    const editedCard = swapSlice.find(
      (c) => c.method === 'editMessageText' && c.payload.message_id === 8801
    );
    assert.ok(editedCard, 'Telegram card must be updated with 2-minute wait notice');
    assert.match(String(editedCard.payload.text), /دقيقتين/);
    assert.match(String(editedCard.payload.text), /5\/5/);
    assert.doesNotMatch(String(editedCard.payload.text), /Hero-SMS|GrizzlySMS/i);

    // Clean up stacked jobs so later tests stay tidy
    for (const j of db.getPendingDeferredCancels()) {
      if (j.order_id === order.id) {
        db.updateDeferredCancel(j.id, { status: 'cancelled' });
      }
    }

    // Verify admin Telegram alert when a background job permanently fails
    const beforeAdminAlert = calls.length;
    const sampleJob = db.listDeferredCancels(5)[0];
    await telegramBot.notifyAdminDeferredCancelAlert(sampleJob, 'failed');
    const adminMsg = calls.slice(beforeAdminAlert).find((c) => c.method === 'sendMessage');
    assert.ok(adminMsg, 'Admin must receive Telegram alert for failed background cancel');
    assert.match(String(adminMsg.payload.text), /تنبيه إداري/);
  } finally {
    globalThis.fetch = origFetch;
    if (prevHeroKey === undefined) delete process.env.HERO_SMS_API_KEY;
    else process.env.HERO_SMS_API_KEY = prevHeroKey;
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});

test('Step 3 Cancel Enhancements: cncl_sms_ deduplicates cancel alerts, cleans card buttons on late OTP, and storefront cancel updates Telegram card', async () => {
  const prevGrizzlyKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-step3-tg';

  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.setApiTransport(async (method, payload) => {
    calls.push({ method, payload });
    return { ok: true, result: { message_id: 9400 + calls.length } };
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const id = url.searchParams.get('id') ?? '';
    const action = url.searchParams.get('action') ?? '';
    if (action === 'getStatus' && id === 'GRZ_LATE_OTP_1') {
      return new Response('STATUS_OK:654321', { status: 200 });
    }
    if (action === 'getStatus') {
      return new Response('STATUS_WAIT_CODE', { status: 200 });
    }
    if (action === 'setStatus' && url.searchParams.get('status') === '8') {
      return new Response('ACCESS_CANCEL', { status: 200 });
    }
    return new Response('OK', { status: 200 });
  }) as typeof fetch;

  try {
    const customerId = 995502233;
    db.getOrCreateUser(customerId, 'cancel_step3_user', 'عميل الإلغاء');
    db.setUserHumanVerified(customerId, true);
    db.updateBalance(customerId, 40);

    // 1. Cancelling via cncl_sms_ marks 'cancelled' notified so duplicate push alert is skipped
    const order1 = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp GrizzlySMS',
      apiTypeOverride: 'sms',
      targetLink: '+966501112200',
      quantity: 1,
      cost: 2.0,
      activationId: 'GRZ_CNCL_TG_1',
      phoneNumber: '+966501112200',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order1);

    await telegramBot.handleUpdate({
      update_id: 9601,
      callback_query: {
        id: 'cq_cncl_dedup_1',
        from: { id: customerId, first_name: 'عميل الإلغاء', username: 'cancel_step3_user' },
        data: `cncl_sms_${order1.id}`,
        message: { message_id: 9601, chat: { id: customerId } },
      },
    });
    assert.equal(db.getOrderById(order1.id)?.status, 'cancelled');

    const dupNotifSent = await telegramBot.notifyCustomerOrderStatusUpdate(
      db.getOrderById(order1.id)!,
      { refundedAmount: 2.0, deduplicateKey: 'cancelled' }
    );
    assert.equal(dupNotifSent, false, 'Duplicate cancellation notification must be suppressed');

    // 2. Late OTP arriving right when user clicks cncl_sms_ edits original card & removes swap/cancel buttons
    const order2 = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp GrizzlySMS',
      apiTypeOverride: 'sms',
      targetLink: '+966501112211',
      quantity: 1,
      cost: 2.0,
      activationId: 'GRZ_LATE_OTP_1',
      phoneNumber: '+966501112211',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order2);

    const beforeLateOtpClick = calls.length;
    await telegramBot.handleUpdate({
      update_id: 9602,
      callback_query: {
        id: 'cq_cncl_late_otp',
        from: { id: customerId, first_name: 'عميل الإلغاء', username: 'cancel_step3_user' },
        data: `cncl_sms_${order2.id}`,
        message: { message_id: 9602, chat: { id: customerId } },
      },
    });
    assert.equal(db.getOrderById(order2.id)?.status, 'completed');
    assert.equal(db.getOrderById(order2.id)?.sms_code, '654321');
    const lateSlice = calls.slice(beforeLateOtpClick);
    const editedLateCard = lateSlice.find(
      (c) => c.method === 'editMessageText' && c.payload.message_id === 9602
    );
    assert.ok(editedLateCard, 'Original Telegram card must be edited when late OTP stops cancel');
    assert.match(String(editedLateCard.payload.text), /654321/);
    const lateButtons = (
      (editedLateCard.payload.reply_markup as { inline_keyboard?: Array<Array<{ callback_data?: string }>> })
        ?.inline_keyboard ?? []
    ).flat();
    assert.equal(
      lateButtons.some((b) => String(b.callback_data || '').startsWith('cncl_sms_')),
      false,
      'Cancel button must be removed once late OTP completes the order'
    );

    // 3. Storefront cancellation notifies Telegram and edits the original tracked card without leaking provider names
    const order3 = db.createOrder({
      userId: customerId,
      serviceId: 0,
      serviceNameOverride: 'WhatsApp GrizzlySMS',
      apiTypeOverride: 'sms',
      targetLink: '+966501112222',
      quantity: 1,
      cost: 3.0,
      activationId: 'GRZ_WEB_CNCL_3',
      phoneNumber: '+966501112222',
      smsServiceCode: 'wa',
      smsCountryId: '53',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
    });
    assert.ok(order3);

    // Track card message ID via internal sendSmsOrderCard helper
    await (
      telegramBot as unknown as {
        sendSmsOrderCard: (chatId: number, text: string, orderId: number) => Promise<unknown>;
      }
    ).sendSmsOrderCard(customerId, 'بطاقة اختبار الإلغاء من المتجر', order3.id);

    const cancelled3 = db.cancelAndRefundOrder(order3.id)!;
    const beforeWebCancelNotify = calls.length;
    const sent = await telegramBot.notifyCustomerOrderStatusUpdate(cancelled3, {
      refundedAmount: 3.0,
      newBalance: db.getUser(customerId)!.balance,
      deduplicateKey: 'cancelled',
    });
    assert.equal(sent, true);

    const webCancelSlice = calls.slice(beforeWebCancelNotify);
    const editedWebCard = webCancelSlice.find((c) => c.method === 'editMessageText');
    assert.ok(editedWebCard, 'Tracked Telegram card must be updated when cancelled from storefront');
    assert.match(String(editedWebCard.payload.text), /تم إلغاء شراء الرقم/);
    assert.doesNotMatch(String(editedWebCard.payload.text), /GrizzlySMS|Hero-SMS/i);
  } finally {
    globalThis.fetch = origFetch;
    if (prevGrizzlyKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevGrizzlyKey;
    telegramBot.clearConversations();
    telegramBot.setApiTransport(null);
  }
});





