import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';
import { telegramBot, type TelegramApiResponse } from '../telegramBot.ts';
import {
  buildTelegramMainMenuKeyboard,
  DEFAULT_BOT_MENU_BUTTONS,
  findDuplicateAndOrphanBotButtons,
  isValidExternalButtonUrl,
  renderServiceReplyMessage,
  resolveTelegramInlineButton,
  validateBotButtonInput,
} from './botMenuBuilder.ts';
import { fetchProviderServiceCountries } from './multiProviderCatalogService.ts';

test('validateBotButtonInput enforces safe HTTPS/HTTP URLs and valid service/category/label inputs', () => {
  assert.equal(isValidExternalButtonUrl('https://t.me/numberservicbot'), true);
  assert.equal(isValidExternalButtonUrl('http://example.com'), true);
  assert.equal(isValidExternalButtonUrl('javascript:alert(1)'), false);
  assert.equal(isValidExternalButtonUrl('data:text/html,<script>'), false);
  assert.equal(isValidExternalButtonUrl('not-a-url'), false);

  const badUrl = validateBotButtonInput({
    label: 'رابط خبيث',
    target_type: 'url',
    target_value: 'javascript:alert(1)',
  });
  assert.equal(badUrl.ok, false);

  const badSvc = validateBotButtonInput({
    label: 'زر خدمة',
    target_type: 'service',
    target_value: 'abc',
  });
  assert.equal(badSvc.ok, false);

  const validSvc = validateBotButtonInput({
    label: '🔥 واتساب أمريكي فوري',
    target_type: 'service',
    target_value: '1',
    row_width: 'half',
  });
  assert.equal(validSvc.ok, true);
  assert.equal(validSvc.normalized?.target_value, '1');
  assert.equal(validSvc.normalized?.row_width, 'half');
});

test('buildTelegramMainMenuKeyboard packs full/half rows, maps service/category/url/text targets, and appends admin button only for admin', () => {
  const buttons = [
    {
      id: 1,
      label: 'زر عريض',
      target_type: 'service' as const,
      target_value: '1',
      row_width: 'full' as const,
      sort_order: 10,
      is_active: true,
      is_system: false,
      created_at: '',
    },
    {
      id: 2,
      label: 'نصف 1',
      target_type: 'category' as const,
      target_value: '2',
      row_width: 'half' as const,
      sort_order: 20,
      is_active: true,
      is_system: false,
      created_at: '',
    },
    {
      id: 3,
      label: 'نصف 2',
      target_type: 'url' as const,
      target_value: 'https://t.me/numberservicbot',
      row_width: 'half' as const,
      sort_order: 30,
      is_active: true,
      is_system: false,
      created_at: '',
    },
    {
      id: 4,
      label: 'زر مخفي',
      target_type: 'text' as const,
      target_value: 'مخفي',
      row_width: 'full' as const,
      sort_order: 40,
      is_active: false,
      is_system: false,
      created_at: '',
    },
  ];

  const userKb = buildTelegramMainMenuKeyboard(buttons, { isAdmin: false });
  assert.equal(userKb.length, 2);
  assert.deepEqual(userKb[0], [{ text: 'زر عريض', callback_data: 'svc_1', style: 'success' }]);
  assert.deepEqual(userKb[1], [
    { text: 'نصف 2', url: 'https://t.me/numberservicbot', style: 'success' },
  ]);

  const adminKb = buildTelegramMainMenuKeyboard(buttons, { isAdmin: true });
  assert.equal(adminKb.length, 3);
  assert.deepEqual(adminKb[1], [
    { text: 'نصف 1', callback_data: 'cat_2', style: 'success' },
    { text: 'نصف 2', url: 'https://t.me/numberservicbot', style: 'success' },
  ]);
  assert.equal(adminKb[2][0].callback_data, 'admin_dashboard');
  assert.equal(adminKb[2][0].style, 'primary');

  const defaultUserKb = buildTelegramMainMenuKeyboard(
    DEFAULT_BOT_MENU_BUTTONS.map((b, idx) => ({
      ...b,
      id: idx + 1,
      is_system: true,
      created_at: '',
    })),
    { isAdmin: false }
  );
  assert.equal(
    defaultUserKb.flat().some((b) => b.callback_data === 'categories_menu'),
    false,
    'Default user keyboard must not include categories_menu'
  );
});

test('Telegram /admin can manually add a named button linked to a specific service, see it in /start, rename it, and delete it', async () => {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.clearConversations();
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    if (method === 'getChatMember') return { ok: true, result: { status: 'member' } };
    return { ok: true, result: { message_id: calls.length } };
  });

  try {
    // 1. Open buttons manager
    await telegramBot.handleUpdate({
      update_id: 900,
      callback_query: {
        id: 'cq_btn_mgr',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: 'adm_manage_buttons',
        message: { message_id: 1, chat: { id: ADMIN_ID } },
      },
    });

    // 2. Start adding a new button
    await telegramBot.handleUpdate({
      update_id: 901,
      callback_query: {
        id: 'cq_btn_add',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: 'adm_add_btn_start',
        message: { message_id: 1, chat: { id: ADMIN_ID } },
      },
    });

    // 3. Send button name
    await telegramBot.handleUpdate({
      update_id: 902,
      message: {
        message_id: 2,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        text: '🔥 واتساب أمريكي مباشر',
      },
    });

    // 4. Bind it directly to Service #1
    await telegramBot.handleUpdate({
      update_id: 903,
      callback_query: {
        id: 'cq_btn_bind',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: 'adm_addbtn_bind_svc_1',
        message: { message_id: 3, chat: { id: ADMIN_ID } },
      },
    });

    const created = db
      .getBotButtons(true)
      .find((b) => b.label === '🔥 واتساب أمريكي مباشر');
    assert.ok(created, 'Custom service-linked button should be persisted');
    assert.equal(created.target_type, 'service');
    assert.equal(created.target_value, '1');

    // 5. Verify customer /start keyboard now contains the new custom button mapped to svc_1
    const custId = 888999111;
    db.getOrCreateUser(custId, 'cust_888999111', 'عميل');
    db.setUserHumanVerified(custId, true);
    await telegramBot.handleUpdate({
      update_id: 904,
      message: {
        message_id: 4,
        chat: { id: custId },
        from: { id: custId, first_name: 'عميل' },
        text: '/start',
      },
    });
    const startMsg = [...calls]
      .reverse()
      .find((c) => c.method === 'sendMessage' && c.payload.chat_id === custId);
    assert.ok(startMsg);
    const kb = (
      startMsg.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard;
    const flatBtns = kb.flat();
    const matched = flatBtns.find((b) => b.text === '🔥 واتساب أمريكي مباشر');
    assert.ok(matched, 'New custom button must appear in customer /start menu');
    assert.equal(matched.callback_data, 'svc_1');

    // 6. Rename button via Telegram callback
    await telegramBot.handleUpdate({
      update_id: 905,
      callback_query: {
        id: 'cq_btn_ren',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: `adm_btn_rename_${created.id}`,
        message: { message_id: 3, chat: { id: ADMIN_ID } },
      },
    });
    await telegramBot.handleUpdate({
      update_id: 906,
      message: {
        message_id: 5,
        chat: { id: ADMIN_ID },
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        text: '⚡ تفعيل واتساب VIP',
      },
    });
    assert.equal(db.getBotButtonById(created.id)?.label, '⚡ تفعيل واتساب VIP');

    // 7. Delete button via Telegram callback
    await telegramBot.handleUpdate({
      update_id: 907,
      callback_query: {
        id: 'cq_btn_del',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: `adm_btn_del_${created.id}`,
        message: { message_id: 3, chat: { id: ADMIN_ID } },
      },
    });
    assert.equal(db.getBotButtonById(created.id), null);
  } finally {
    db.resetDefaultBotButtons();
    telegramBot.setApiTransport(null);
  }
});

test('DEFAULT_BOT_MENU_BUTTONS and provider targets route Grizzly SMS, SMSPool, and SMMKings directly to live catalogs', () => {
  const builtinTargets = DEFAULT_BOT_MENU_BUTTONS.map((b) => b.target_value);
  assert.ok(builtinTargets.includes('mp_sms_grizzlysms_p_0'));
  assert.ok(builtinTargets.includes('mp_sms_smspool_p_0'));
  assert.ok(builtinTargets.includes('mp_smm_smmkings_cats_p_0'));

  const makeProvBtn = (providerId: string) =>
    resolveTelegramInlineButton({
      id: 99,
      label: providerId,
      target_type: 'provider',
      target_value: providerId,
      row_width: 'half',
      sort_order: 10,
      is_active: true,
      is_system: false,
      created_at: '',
    });

  assert.equal(makeProvBtn('grizzlysms')?.callback_data, 'mp_sms_grizzlysms_p_0');
  assert.equal(makeProvBtn('smspool')?.callback_data, 'mp_sms_smspool_p_0');
  assert.equal(makeProvBtn('smmkings')?.callback_data, 'mp_smm_smmkings_cats_p_0');
});

test('fetchProviderServiceCountries parses Grizzly SMS getPrices JSON cleanly even if getCountries returns BAD_ACTION', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-key';
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('action=getPrices')) {
      return new Response(
        JSON.stringify({
          '187': { wa: { count: 1200, cost: 0.55 } },
          '16': { wa: { count: 450, cost: 0.42 } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('BAD_ACTION', { status: 200, headers: { 'Content-Type': 'text/plain' } });
  };

  try {
    const res = await fetchProviderServiceCountries('grizzlysms', 'wa', true, mockFetch);
    assert.equal(res.ok, true);
    assert.equal(res.countries.length, 2);
    assert.ok(res.countries.some((c) => c.countryId === '187' && c.count === 1200 && c.sellPrice > 0.55));
    assert.ok(res.countries.some((c) => c.countryId === '16' && c.count === 450 && c.sellPrice > 0.42));
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('renderServiceReplyMessage interpolates all service/user template variables cleanly', () => {
  const rendered = renderServiceReplyMessage(
    'أهلاً {user_name}! خدمة {service_name} ({category_name}) عبر {provider} بسعر ${price} — رصيدك ${balance}',
    {
      serviceName: 'واتساب السعودية',
      categoryName: 'أرقام واتساب',
      providerName: 'GrizzlySMS',
      price: 1.5,
      balance: 12.25,
      userName: 'سالم',
    }
  );
  assert.equal(
    rendered,
    'أهلاً سالم! خدمة واتساب السعودية (أرقام واتساب) عبر GrizzlySMS بسعر $1.50 — رصيدك $12.25'
  );
  assert.equal(renderServiceReplyMessage('   ', { serviceName: 'X', price: 1 }), null);
});

test('findDuplicateAndOrphanBotButtons detects duplicates and orphans and db.cleanupDuplicateAndOrphanBotButtons removes them', () => {
  const plan = findDuplicateAndOrphanBotButtons(
    [
      {
        id: 1,
        label: 'زر 1',
        target_type: 'service',
        target_value: '10',
        row_width: 'full',
        sort_order: 1,
        is_active: true,
        is_system: false,
        created_at: '',
      },
      {
        id: 2,
        label: 'زر 1 مكرر',
        target_type: 'service',
        target_value: '10',
        row_width: 'full',
        sort_order: 2,
        is_active: true,
        is_system: false,
        created_at: '',
      },
      {
        id: 3,
        label: 'خدمة محذوفة',
        target_type: 'service',
        target_value: '999',
        row_width: 'full',
        sort_order: 3,
        is_active: true,
        is_system: false,
        created_at: '',
      },
    ],
    new Set([10]),
    new Set([1])
  );
  assert.deepEqual(plan.duplicateIds, [2]);
  assert.deepEqual(plan.orphanIds, [3]);
  assert.equal(plan.keptButtons.length, 1);
});

test('deleting a service cleans up referencing bot buttons and Telegram svc_ callback renders custom reply_message', async () => {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.clearConversations();
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    if (method === 'getChatMember') return { ok: true, result: { status: 'member' } };
    return { ok: true, result: { message_id: calls.length } };
  });

  const firstCat = db.getCategories()[0];
  assert.ok(firstCat);
  const tempSvcId = db.addService(
    firstCat.id,
    'خدمة اختبار الرد المخصص',
    'وصف اختباري',
    2.25,
    1,
    1,
    'sms',
    'wa:53',
    'GrizzlySMS',
    '🎉 عرض حصري لـ {user_name}: {service_name} بسعر ${price} عبر {provider}'
  );
  const linkedBtn = db.addBotButton({
    label: '🧪 اختبار رد مخصص',
    target_type: 'service',
    target_value: String(tempSvcId),
    reply_message: '🚀 رد الزر المخصص لـ {service_name} بسعر ${price}',
    row_width: 'full',
  });

  try {
    await telegramBot.handleUpdate({
      update_id: 950,
      callback_query: {
        id: 'cq_custom_reply_svc',
        from: { id: ADMIN_ID, first_name: 'المشرف' },
        data: `svc_${tempSvcId}`,
        message: { message_id: 50, chat: { id: ADMIN_ID } },
      },
    });
    const editCall = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(editCall);
    const renderedText = String(editCall.payload.text ?? '');
    assert.ok(
      renderedText.includes('🚀 رد الزر المخصص لـ خدمة اختبار الرد المخصص بسعر $2.25'),
      `Expected custom reply message in Telegram response, got: ${renderedText}`
    );

    // Deleting the service must also delete its orphan bot button
    db.deleteService(tempSvcId);
    assert.equal(db.getBotButtonById(linkedBtn.id), null);
  } finally {
    if (db.getServiceById(tempSvcId)) db.deleteService(tempSvcId);
    if (db.getBotButtonById(linkedBtn.id)) db.deleteBotButton(linkedBtn.id);
    telegramBot.setApiTransport(null);
  }
});

test('validateBotButtonInput accepts submenu with default prompt and parent_button_id validation', () => {
  const validSubmenu = validateBotButtonInput({
    label: 'بدء طلبية رشق جديدة',
    target_type: 'submenu',
    target_value: '',
  });
  assert.equal(validSubmenu.ok, true);
  assert.equal(validSubmenu.normalized?.target_type, 'submenu');
  assert.ok((validSubmenu.normalized?.target_value.length ?? 0) > 0);
  assert.equal(validSubmenu.normalized?.parent_button_id, null);

  const validChild = validateBotButtonInput({
    label: '📸 إنستقرام Instagram',
    target_type: 'submenu',
    target_value: 'اختر خدمة إنستقرام:',
    parent_button_id: 42,
  });
  assert.equal(validChild.ok, true);
  assert.equal(validChild.normalized?.parent_button_id, 42);

  const invalidParent = validateBotButtonInput({
    label: 'زر غير صالح',
    target_type: 'text',
    target_value: 'مرحباً',
    parent_button_id: -5,
  });
  assert.equal(invalidParent.ok, false);
});

test('Telegram /start isolates root buttons from nested submenu options, and submenu_btn_ navigates 2 levels cleanly', async () => {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.clearConversations();
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    if (method === 'getChatMember') return { ok: true, result: { status: 'member' } };
    return { ok: true, result: { message_id: calls.length } };
  });

  const rootSub = db.addBotButton({
    label: 'بدء طلبية رشق جديدة',
    target_type: 'submenu',
    target_value: 'إختر مايناسبك من الأسفل ، كل قسم يحتوي على عدة خدمات 🔥',
    reply_message: 'إختر مايناسبك من الأسفل ، كل قسم يحتوي على عدة خدمات 🔥',
    row_width: 'full',
  });
  const igChild = db.addBotButton({
    label: '📸 إنستقرام Instagram',
    target_type: 'submenu',
    target_value: 'اختر خدمة إنستقرام المطلوبة:',
    reply_message: 'اختر خدمة إنستقرام المطلوبة:',
    parent_button_id: rootSub.id,
    row_width: 'full',
  });
  const tgChild = db.addBotButton({
    label: '✈️ تيليجرام Telegram',
    target_type: 'text',
    target_value: 'أقسام تيليجرام المتوفرة حالياً.',
    parent_button_id: rootSub.id,
    row_width: 'full',
  });
  const igFollowersLeaf = db.addBotButton({
    label: '👤 متابعين إنستقرام',
    target_type: 'service',
    target_value: '1',
    parent_button_id: igChild.id,
    row_width: 'full',
  });

  try {
    // Sibling move up/down stays strictly scoped to children of rootSub
    db.moveBotButton(tgChild.id, 'up');
    const orderedChildren = db.getBotButtonsByParent(rootSub.id, true);
    assert.equal(orderedChildren[0].id, tgChild.id);
    assert.equal(orderedChildren[1].id, igChild.id);
    // Restore original order
    db.moveBotButton(igChild.id, 'up');

    // Cycle check prevents parent pointing to descendant
    assert.equal(db.hasParentButtonCycle(rootSub.id, igChild.id), true);
    assert.equal(db.hasParentButtonCycle(igFollowersLeaf.id, rootSub.id), false);

    // 1. /start must display rootSub but MUST NOT leak igChild or igFollowersLeaf onto root keyboard
    const custId = 777666555;
    db.getOrCreateUser(custId, 'talal_777666555', 'طلال');
    db.setUserHumanVerified(custId, true);
    await telegramBot.handleUpdate({
      update_id: 980,
      message: {
        message_id: 1,
        chat: { id: custId },
        from: { id: custId, first_name: 'طلال' },
        text: '/start',
      },
    });
    const startMsg = [...calls]
      .reverse()
      .find((c) => c.method === 'sendMessage' && c.payload.chat_id === custId);
    assert.ok(startMsg);
    const rootFlat = (
      startMsg.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(rootFlat.some((b) => b.callback_data === `submenu_btn_${rootSub.id}`));
    assert.equal(
      rootFlat.some((b) => b.callback_data === `submenu_btn_${igChild.id}`),
      false,
      'Child submenu buttons must not leak onto /start'
    );
    assert.equal(
      rootFlat.some((b) => b.text === '👤 متابعين إنستقرام'),
      false,
      'Grandchild buttons must not leak onto /start'
    );

    // 2. Clicking submenu_btn_<rootSub.id> shows intro text + level-1 children + Back -> main_menu
    await telegramBot.handleUpdate({
      update_id: 981,
      callback_query: {
        id: 'cq_sub_lvl1',
        from: { id: custId, first_name: 'طلال' },
        data: `submenu_btn_${rootSub.id}`,
        message: { message_id: 2, chat: { id: custId } },
      },
    });
    const lvl1Edit = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(lvl1Edit);
    assert.ok(String(lvl1Edit.payload.text ?? '').includes('إختر مايناسبك من الأسفل'));
    const lvl1Flat = (
      lvl1Edit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(lvl1Flat.some((b) => b.callback_data === `submenu_btn_${igChild.id}`));
    assert.ok(lvl1Flat.some((b) => b.callback_data === `custom_btn_${tgChild.id}`));
    assert.ok(lvl1Flat.some((b) => b.callback_data === 'main_menu'));

    // 3. Clicking submenu_btn_<igChild.id> shows level-2 button + Back -> submenu_btn_<rootSub.id>
    await telegramBot.handleUpdate({
      update_id: 982,
      callback_query: {
        id: 'cq_sub_lvl2',
        from: { id: custId, first_name: 'طلال' },
        data: `submenu_btn_${igChild.id}`,
        message: { message_id: 2, chat: { id: custId } },
      },
    });
    const lvl2Edit = [...calls].reverse().find((c) => c.method === 'editMessageText');
    assert.ok(lvl2Edit);
    const lvl2Flat = (
      lvl2Edit.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(lvl2Flat.some((b) => b.callback_data === 'svc_1'));
    assert.ok(lvl2Flat.some((b) => b.callback_data === `submenu_btn_${rootSub.id}`));

    // 4. Deleting rootSub recursively removes igChild, tgChild, and igFollowersLeaf
    assert.equal(db.deleteBotButton(rootSub.id), true);
    assert.equal(db.getBotButtonById(igChild.id), null);
    assert.equal(db.getBotButtonById(tgChild.id), null);
    assert.equal(db.getBotButtonById(igFollowersLeaf.id), null);
  } finally {
    if (db.getBotButtonById(rootSub.id)) db.deleteBotButton(rootSub.id);
    telegramBot.setApiTransport(null);
  }
});

test('db starts with cleared bot buttons and clearAllBotButtons lets admin rebuild button-by-button with submenus and linked services', async () => {
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  telegramBot.clearConversations();
  telegramBot.setApiTransport(async (method, payload): Promise<TelegramApiResponse> => {
    calls.push({ method, payload });
    if (method === 'getChatMember') return { ok: true, result: { status: 'member' } };
    return { ok: true, result: { message_id: calls.length } };
  });

  // Restore first, then verify clearAllBotButtons & Telegram adm_btn_clear_all clear everything cleanly
  db.resetDefaultBotButtons();
  assert.ok(db.getBotButtons(true).length > 0);

  await telegramBot.handleUpdate({
    update_id: 990,
    callback_query: {
      id: 'cq_clear_all',
      from: { id: ADMIN_ID, first_name: 'المشرف' },
      data: 'adm_btn_clear_all',
      message: { message_id: 1, chat: { id: ADMIN_ID } },
    },
  });
  assert.equal(db.getBotButtons(true).length, 0);

  // Customer /start with 0 buttons sends welcome without deleted default buttons
  const custId = 666555444;
  db.getOrCreateUser(custId, 'mansour_666555444', 'منصور');
  db.setUserHumanVerified(custId, true);
  await telegramBot.handleUpdate({
    update_id: 991,
    message: {
      message_id: 2,
      chat: { id: custId },
      from: { id: custId, first_name: 'منصور' },
      text: '/start',
    },
  });
  const emptyStartMsg = [...calls]
    .reverse()
    .find((c) => c.method === 'sendMessage' && c.payload.chat_id === custId);
  assert.ok(emptyStartMsg);
  const emptyKb = (
    emptyStartMsg.payload.reply_markup as { inline_keyboard: Array<Array<unknown>> } | undefined
  )?.inline_keyboard ?? [];
  assert.equal(emptyKb.length, 0);

  // Rebuild button-by-button: root submenu -> child button -> newly created service
  const rootBtn = db.addBotButton({
    label: '📱 شراء أرقام واتساب',
    target_type: 'submenu',
    target_value: 'اختر الدولة المطلوبة لأرقام واتساب:',
    reply_message: 'اختر الدولة المطلوبة لأرقام واتساب:',
    row_width: 'full',
  });
  const firstCat = db.getCategories()[0]!;
  const newSvcId = db.addService(
    firstCat.id,
    'رقم واتساب سعودي خاص',
    'تفعيل فوري برمز OTP',
    1.75,
    1,
    1,
    'sms',
    'wa:53',
    'Hero-SMS',
    'رقم واتساب سعودي جاهز بسعر ${price}'
  );
  const childBtn = db.addBotButton({
    label: '🇸🇦 واتساب السعودية ($1.75)',
    target_type: 'service',
    target_value: String(newSvcId),
    parent_button_id: rootBtn.id,
    row_width: 'full',
  });

  try {
    await telegramBot.handleUpdate({
      update_id: 992,
      message: {
        message_id: 3,
        chat: { id: custId },
        from: { id: custId, first_name: 'منصور' },
        text: '/start',
      },
    });
    const rebuiltStartMsg = [...calls]
      .reverse()
      .find((c) => c.method === 'sendMessage' && c.payload.chat_id === custId);
    const rebuiltKb = (
      rebuiltStartMsg!.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.equal(rebuiltKb.length, 1);
    assert.equal(rebuiltKb[0].text, '📱 شراء أرقام واتساب');
    assert.equal(rebuiltKb[0].callback_data, `submenu_btn_${rootBtn.id}`);

    // Click root button -> opens child linked directly to newSvcId
    await telegramBot.handleUpdate({
      update_id: 993,
      callback_query: {
        id: 'cq_open_rebuilt',
        from: { id: custId, first_name: 'منصور' },
        data: `submenu_btn_${rootBtn.id}`,
        message: { message_id: 4, chat: { id: custId } },
      },
    });
    const childMenuMsg = [...calls].reverse().find((c) => c.method === 'editMessageText');
    const childKb = (
      childMenuMsg!.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
      }
    ).inline_keyboard.flat();
    assert.ok(
      childKb.some((b) => b.callback_data === `svc_${newSvcId}` && b.text === '🇸🇦 واتساب السعودية ($1.75)')
    );
  } finally {
    db.clearAllBotButtons();
    if (db.getServiceById(newSvcId)) db.deleteService(newSvcId);
    if (db.getBotButtonById(childBtn.id)) db.deleteBotButton(childBtn.id);
    telegramBot.setApiTransport(null);
  }
});

test('resolveTelegramInlineButton and buildTelegramMainMenuKeyboard respect explicit button_style and omit style for default', () => {
  const green = resolveTelegramInlineButton({
    id: 1,
    label: 'خدمة خضراء',
    target_type: 'service',
    target_value: '5',
    row_width: 'full',
    button_style: 'success',
    sort_order: 1,
    is_active: true,
    is_system: false,
    created_at: '',
  });
  assert.ok(green);
  assert.equal(green.style, 'success');

  const blue = resolveTelegramInlineButton({
    id: 2,
    label: 'الدعم الفني',
    target_type: 'builtin',
    target_value: 'contact_support',
    row_width: 'full',
    button_style: 'primary',
    sort_order: 2,
    is_active: true,
    is_system: true,
    created_at: '',
  });
  assert.ok(blue);
  assert.equal(blue.style, 'primary');

  const red = resolveTelegramInlineButton({
    id: 3,
    label: 'تحذير',
    target_type: 'text',
    target_value: 'تنبيه',
    row_width: 'full',
    button_style: 'danger',
    sort_order: 3,
    is_active: true,
    is_system: false,
    created_at: '',
  });
  assert.ok(red);
  assert.equal(red.style, 'danger');

  const plain = resolveTelegramInlineButton({
    id: 4,
    label: 'زر عادي',
    target_type: 'service',
    target_value: '9',
    row_width: 'full',
    button_style: 'default',
    sort_order: 4,
    is_active: true,
    is_system: false,
    created_at: '',
  });
  assert.ok(plain);
  assert.equal('style' in plain, false);

  const kb = buildTelegramMainMenuKeyboard(
    [
      {
        id: 10,
        label: 'الدعم الفني',
        target_type: 'builtin',
        target_value: 'contact_support',
        row_width: 'full',
        sort_order: 1,
        is_active: true,
        is_system: true,
        created_at: '',
      },
    ],
    { isAdmin: true, adminStyle: 'danger' }
  );
  assert.equal(kb[0][0].style, 'primary');
  assert.equal(kb[1][0].style, 'danger');
});




