import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  BotMenuButtonRecord,
  CategoryRecord,
  ProviderDirectoryItem,
  ServiceRecord,
} from '../types';
import {
  composeStructuredServiceCode,
  generateTelegramReplyMarkupConfig,
  getUtf8ByteLength,
  parseServiceCodeAndCountry,
  planButtonsFromCatalog,
  renderClientServiceReply,
  simulateTelegramBotStep,
  validateBotButtonStructure,
} from './botStructureStudio';

const sampleCategories: CategoryRecord[] = [
  { id: 1, name: 'الأرقام الافتراضية', icon: '📱', description: 'أرقام فورية', is_active: true },
  { id: 2, name: 'خدمات مخفية', icon: '🔒', description: 'قسم مخفي', is_active: false },
];

const sampleServices: ServiceRecord[] = [
  {
    id: 10,
    category_id: 1,
    category_name: 'الأرقام الافتراضية',
    category_icon: '📱',
    name: 'واتساب السعودية (GrizzlySMS)',
    description: 'تفعيل واتساب فوري',
    price: 1.5,
    min_amount: 1,
    max_amount: 1,
    api_type: 'sms',
    api_service_id: 'wa:53',
    provider_name: 'GrizzlySMS',
    is_active: true,
  },
  {
    id: 11,
    category_id: 1,
    category_name: 'الأرقام الافتراضية',
    category_icon: '📱',
    name: 'تيليجرام أمريكا',
    description: 'رقم تيليجرام أمريكي',
    price: 1.2,
    min_amount: 1,
    max_amount: 1,
    api_type: 'sms',
    api_service_id: 'tg:187',
    provider_name: 'SMSPool',
    is_active: false,
  },
];

const sampleProviders: ProviderDirectoryItem[] = [
  {
    id: 'grizzlysms',
    name: 'GrizzlySMS',
    category: 'sms',
    protocol: 'sms-activate-compat',
    protocolLabel: 'SMS-Activate API',
    endpointHost: 'api.grizzlysms.com',
    website: 'https://grizzlysms.com',
    envVar: 'GRIZZLYSMS_API_KEY',
    supportsCatalogSwitch: true,
    summary: '',
    bestFor: '',
    highlights: [],
    configured: true,
    enabled: true,
    isPrimary: true,
  },
  {
    id: 'smmkings',
    name: 'SMMKings',
    category: 'smm',
    protocol: 'smm-v2',
    protocolLabel: 'SMM v2',
    endpointHost: 'smmkings.com',
    website: 'https://smmkings.com',
    envVar: 'SMMKINGS_API_KEY',
    supportsCatalogSwitch: true,
    summary: '',
    bestFor: '',
    highlights: [],
    configured: false,
    enabled: true,
    isPrimary: false,
  },
];

const sampleButtons: BotMenuButtonRecord[] = [
  {
    id: 1,
    label: '🛍️ الأقسام والخدمات',
    target_type: 'builtin',
    target_value: 'categories_menu',
    row_width: 'full',
    sort_order: 1,
    is_active: true,
    is_system: true,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 2,
    label: '🇸🇦 واتساب السعودية',
    target_type: 'service',
    target_value: '10',
    row_width: 'half',
    sort_order: 2,
    is_active: true,
    is_system: false,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 3,
    label: '🐻 GrizzlySMS',
    target_type: 'provider',
    target_value: 'grizzlysms',
    row_width: 'half',
    sort_order: 3,
    is_active: true,
    is_system: false,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 4,
    label: '🔗 قناة البوت',
    target_type: 'url',
    target_value: 'https://t.me/numberservicbot',
    row_width: 'full',
    sort_order: 4,
    is_active: true,
    is_system: false,
    created_at: '2026-01-01T00:00:00Z',
  },
];

test('parseServiceCodeAndCountry & composeStructuredServiceCode round-trip cleanly', () => {
  assert.deepEqual(parseServiceCodeAndCountry('wa:53'), { appCode: 'wa', countryCode: '53' });
  assert.deepEqual(parseServiceCodeAndCountry('7677'), { appCode: '7677', countryCode: '' });
  assert.deepEqual(parseServiceCodeAndCountry(null), { appCode: '', countryCode: '' });

  assert.equal(composeStructuredServiceCode('wa', '53'), 'wa:53');
  assert.equal(composeStructuredServiceCode(' 7677 ', ''), '7677');
  assert.equal(composeStructuredServiceCode('', '53'), '');
});

test('generateTelegramReplyMarkupConfig packs full/half rows and maps services/countries', () => {
  const cfg = generateTelegramReplyMarkupConfig({
    buttons: sampleButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
    includeAdminButton: true,
    botUsername: 'numberservicbot',
  });

  // Row 0: full builtin; Row 1: 2 half buttons; Row 2: full url; Row 3: admin button
  assert.equal(cfg.reply_markup.inline_keyboard.length, 4);
  assert.equal(cfg.reply_markup.inline_keyboard[0].length, 1);
  assert.equal(cfg.reply_markup.inline_keyboard[0][0].callback_data, 'categories_menu');
  assert.equal(cfg.reply_markup.inline_keyboard[1].length, 2);
  assert.equal(cfg.reply_markup.inline_keyboard[1][0].callback_data, 'svc_10');
  assert.equal(cfg.reply_markup.inline_keyboard[1][1].callback_data, 'mp_sms_grizzlysms_p_0');
  assert.equal(cfg.reply_markup.inline_keyboard[2][0].url, 'https://t.me/numberservicbot');
  assert.equal(cfg.reply_markup.inline_keyboard[3][0].callback_data, 'admin_panel');

  const userOnlyCfg = generateTelegramReplyMarkupConfig({
    buttons: sampleButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
    includeAdminButton: false,
    asAdmin: false,
    botUsername: 'numberservicbot',
  });
  assert.equal(
    userOnlyCfg.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'categories_menu'),
    false
  );

  assert.equal(cfg.catalog_summary.countries_count, 2);
  assert.equal(cfg.services_matrix[0].app_code, 'wa');
  assert.equal(cfg.services_matrix[0].country_code, '53');
  assert.ok(cfg.services_matrix[0].country_name.includes('السعودية'));
  assert.equal(cfg.metrics.urlButtonsCount, 1);
  assert.ok(cfg.metrics.maxCallbackBytes <= 64);
});

test('validateBotButtonStructure detects healthy standalone services, admin-only category warnings, missing targets, invalid URLs, and 64-byte overflow', () => {
  const standaloneServices: ServiceRecord[] = [
    ...sampleServices,
    {
      id: 12,
      category_id: 0,
      category_name: 'بدون قسم (مربوطة مباشرة بالبوت)',
      category_icon: '🏷️',
      name: 'خدمة مستقلة بدون قسم',
      description: 'مربوطة مباشرة بالزر',
      price: 2.0,
      min_amount: 1,
      max_amount: 1,
      api_type: 'sms',
      api_service_id: 'wa:53',
      provider_name: 'GrizzlySMS',
      is_active: true,
    },
  ];

  const standaloneOnlyButtons = sampleButtons.slice(1);
  const cleanHealthy = validateBotButtonStructure({
    buttons: standaloneOnlyButtons,
    services: standaloneServices,
    categories: sampleCategories,
    providers: sampleProviders,
  });
  assert.equal(cleanHealthy.status, 'healthy');
  assert.equal(cleanHealthy.errorCount, 0);
  assert.equal(cleanHealthy.passedCount, 3);

  const withAdminCatMenu = validateBotButtonStructure({
    buttons: sampleButtons,
    services: standaloneServices,
    categories: sampleCategories,
    providers: sampleProviders,
  });
  assert.equal(withAdminCatMenu.status, 'warnings');
  assert.ok(
    withAdminCatMenu.checks
      .find((c) => c.buttonId === 1)
      ?.issues.some((i) => i.code === 'ADMIN_ONLY_CATEGORY_BUTTON')
  );

  const brokenButtons: BotMenuButtonRecord[] = [
    ...sampleButtons,
    {
      id: 99,
      label: 'خدمة محذوفة',
      target_type: 'service',
      target_value: '9999',
      row_width: 'full',
      sort_order: 5,
      is_active: true,
      is_system: false,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 100,
      label: 'رابط غير آمن',
      target_type: 'url',
      target_value: 'javascript:alert(1)',
      row_width: 'full',
      sort_order: 6,
      is_active: true,
      is_system: false,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 101,
      label: 'أمر طويل جداً',
      target_type: 'builtin',
      target_value: 'x'.repeat(70),
      row_width: 'full',
      sort_order: 7,
      is_active: true,
      is_system: false,
      created_at: '2026-01-01T00:00:00Z',
    },
  ];

  const report = validateBotButtonStructure({
    buttons: brokenButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
  });

  assert.equal(report.status, 'errors');
  assert.equal(report.errorCount, 3);
  assert.ok(
    report.checks.find((c) => c.buttonId === 99)?.issues.some((i) => i.code === 'MISSING_SERVICE')
  );
  assert.ok(
    report.checks.find((c) => c.buttonId === 100)?.issues.some((i) => i.code === 'INVALID_URL')
  );
  assert.ok(
    report.checks.find((c) => c.buttonId === 101)?.issues.some((i) => i.code === 'CALLBACK_TOO_LONG')
  );
});

test('planButtonsFromCatalog marks already-existing buttons and formats prices', () => {
  const drafts = planButtonsFromCatalog({
    source: 'services',
    selectedIds: [10, 11],
    services: sampleServices,
    categories: sampleCategories,
    existingButtons: sampleButtons,
    rowWidth: 'half',
    includePriceInLabel: true,
  });

  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].alreadyExists, true);
  assert.ok(drafts[0].label.includes('$1.50'));
  assert.equal(drafts[1].alreadyExists, false);
  assert.equal(drafts[1].row_width, 'half');
});

test('simulateTelegramBotStep navigates main menu -> categories -> category -> service -> order preview', () => {
  const state = {
    buttons: sampleButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
    asAdmin: true,
  };

  const main = simulateTelegramBotStep('main_menu', state);
  assert.equal(main.routeType, 'menu');
  assert.equal(main.keyboard.length, 4);

  const cats = simulateTelegramBotStep('categories_menu', state);
  assert.equal(cats.routeType, 'category');
  assert.equal(cats.keyboard[0][0].callback_data, 'cat_1');

  const cat1 = simulateTelegramBotStep('cat_1', state);
  assert.equal(cat1.routeType, 'category');
  assert.equal(cat1.keyboard[0][0].callback_data, 'svc_10');

  const svc10 = simulateTelegramBotStep('svc_10', state);
  assert.equal(svc10.routeType, 'service');
  assert.ok(svc10.messageLines.some((l) => l.includes('wa')));
  assert.ok(svc10.messageLines.some((l) => l.includes('53')));
  assert.equal(
    svc10.keyboard.flat().some((b) => b.callback_data?.startsWith('cat_')),
    false,
    'Simulated service view must not expose category back buttons'
  );

  const blockedUserCats = simulateTelegramBotStep('categories_menu', {
    ...state,
    asAdmin: false,
  });
  assert.equal(blockedUserCats.routeType, 'error');

  const orderPreview = simulateTelegramBotStep('order_sim_10', state);
  assert.equal(orderPreview.routeType, 'order_preview');
  assert.equal(getUtf8ByteLength(orderPreview.callbackData), 12);

  const adminDash = simulateTelegramBotStep('admin_dashboard', state);
  assert.equal(adminDash.routeType, 'builtin');
  assert.ok(adminDash.title.includes('لوحة تحكم الإدارة'));
});

test('simulateTelegramBotStep renders custom service/button reply_message templates with variable interpolation', () => {
  const customButtons: BotMenuButtonRecord[] = [
    ...sampleButtons.slice(0, 1),
    {
      ...sampleButtons[1],
      reply_message: '🎉 أهلاً {user_name}! {service_name} متوفرة بسعر ${price} عبر {provider}',
    },
  ];
  const screen = simulateTelegramBotStep('svc_10', {
    buttons: customButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
  });
  assert.equal(screen.routeType, 'service');
  assert.ok(
    screen.messageLines.some((line) =>
      line.includes('🎉 أهلاً أحمد! واتساب السعودية (GrizzlySMS) متوفرة بسعر $1.50 عبر GrizzlySMS')
    )
  );
  assert.equal(
    renderClientServiceReply('{service_name} - ${price}', {
      serviceName: 'تست',
      price: 3.5,
    }),
    'تست - $3.50'
  );
});

test('simulateTelegramBotStep and packButtonPreviewRows isolate root vs nested submenu levels cleanly', () => {
  const nestedButtons: BotMenuButtonRecord[] = [
    {
      id: 50,
      label: 'بدء طلبية رشق جديدة',
      target_type: 'submenu',
      target_value: 'إختر مايناسبك من الأسفل',
      reply_message: 'إختر مايناسبك من الأسفل',
      parent_button_id: null,
      row_width: 'full',
      sort_order: 1,
      is_active: true,
      is_system: false,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 51,
      label: '📸 إنستقرام Instagram',
      target_type: 'submenu',
      target_value: 'اختر باقة إنستقرام:',
      reply_message: 'اختر باقة إنستقرام:',
      parent_button_id: 50,
      row_width: 'full',
      sort_order: 2,
      is_active: true,
      is_system: false,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 52,
      label: '👤 متابعين إنستقرام',
      target_type: 'service',
      target_value: '10',
      parent_button_id: 51,
      row_width: 'full',
      sort_order: 3,
      is_active: true,
      is_system: false,
      created_at: '2026-01-01T00:00:00Z',
    },
  ];

  const mainScreen = simulateTelegramBotStep('main_menu', {
    buttons: nestedButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
  });
  assert.equal(mainScreen.keyboard.length, 1);
  assert.equal(mainScreen.keyboard[0][0].callback_data, 'submenu_btn_50');

  const sub1 = simulateTelegramBotStep('submenu_btn_50', {
    buttons: nestedButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
  });
  assert.equal(sub1.routeType, 'submenu');
  assert.equal(sub1.keyboard.flat()[0].callback_data, 'submenu_btn_51');
  assert.equal(sub1.keyboard.flat().some((b) => b.callback_data === 'main_menu'), true);

  const sub2 = simulateTelegramBotStep('submenu_btn_51', {
    buttons: nestedButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
  });
  assert.equal(sub2.routeType, 'submenu');
  assert.equal(sub2.keyboard.flat()[0].callback_data, 'svc_10');
  const backToParentBtn = sub2.keyboard.flat().find((b) => b.callback_data === 'submenu_btn_50');
  assert.ok(backToParentBtn);
  assert.ok(backToParentBtn.text.includes('رجوع إلى بدء طلبية رشق جديدة'));

  const nestedTextButtons: BotMenuButtonRecord[] = [
    ...nestedButtons,
    {
      id: 53,
      label: '📄 شروط الباقة',
      target_type: 'text',
      target_value: 'أهلاً {user_name} ({account_id}) رصيدك {balance} {currency}',
      parent_button_id: 51,
      row_width: 'full',
      sort_order: 4,
      is_active: true,
      is_system: false,
      created_at: '2026-01-01T00:00:00Z',
    },
  ];
  const customChildScreen = simulateTelegramBotStep('custom_btn_53', {
    buttons: nestedTextButtons,
    services: sampleServices,
    categories: sampleCategories,
    providers: sampleProviders,
  });
  assert.equal(customChildScreen.routeType, 'custom_text');
  assert.ok(customChildScreen.messageLines[0].includes('أهلاً أحمد (1001) رصيدك 25.00 $'));
  assert.ok(
    customChildScreen.keyboard
      .flat()
      .some((b) => b.callback_data === 'submenu_btn_51' && b.text.includes('رجوع إلى 📸 إنستقرام'))
  );
});



