import {
  packRowsByWidth,
  renderReplyTemplate,
  REPLY_TEMPLATE_VARIABLES,
} from '../../shared/botMenuTemplates';
import { formatUsdPrice, type CurrencyConfig } from '../../shared/currencies';
import type {
  BotButtonRowWidth,
  BotButtonStyle,
  BotButtonTargetType,
  BotMenuButtonRecord,
  CategoryRecord,
  ProviderDirectoryItem,
  ServiceRecord,
  TelegramButtonStyle,
} from '../types';

export interface CountryCatalogEntry {
  code: string;
  name: string;
  englishName: string;
  dialCode: string;
  flag: string;
}

export interface TelegramInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
  style?: TelegramButtonStyle;
}

export interface GeneratedTelegramConfig {
  schema_version: '1.0';
  bot_username: string;
  generated_at: string;
  reply_markup: {
    inline_keyboard: TelegramInlineButton[][];
  };
  catalog_summary: {
    categories_count: number;
    services_count: number;
    countries_count: number;
  };
  services_matrix: Array<{
    id: number;
    name: string;
    category_id: number;
    category_name: string;
    api_type: string;
    provider_name: string;
    app_code: string;
    country_code: string;
    country_name: string;
    raw_api_service_id: string | null;
    price: number;
    is_active: boolean;
  }>;
  metrics: {
    totalButtons: number;
    activeButtons: number;
    rowCount: number;
    maxCallbackBytes: number;
    urlButtonsCount: number;
  };
}

export interface ButtonValidationIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
}

export interface ButtonValidationCheck {
  buttonId: number;
  label: string;
  targetType: BotButtonTargetType;
  targetValue: string;
  isActive: boolean;
  resolvedPayload: string;
  callbackBytes: number;
  status: 'pass' | 'warning' | 'error';
  issues: ButtonValidationIssue[];
}

export interface BotStructureValidationReport {
  status: 'healthy' | 'warnings' | 'errors';
  totalButtons: number;
  totalActive: number;
  passedCount: number;
  warningCount: number;
  errorCount: number;
  globalIssues: ButtonValidationIssue[];
  checks: ButtonValidationCheck[];
}

export interface GeneratedButtonDraft {
  key: string;
  label: string;
  target_type: BotButtonTargetType;
  target_value: string;
  row_width: BotButtonRowWidth;
  alreadyExists: boolean;
  subtitle: string;
}

export interface SimulatedTelegramScreen {
  screenId: string;
  callbackData: string;
  callbackBytes: number;
  title: string;
  messageLines: string[];
  keyboard: TelegramInlineButton[][];
  routeType:
    | 'menu'
    | 'submenu'
    | 'category'
    | 'service'
    | 'provider'
    | 'custom_text'
    | 'builtin'
    | 'order_preview'
    | 'error';
  warnings: string[];
}

export const DEFAULT_COUNTRIES_CATALOG: CountryCatalogEntry[] = [
  { code: '53', name: 'السعودية', englishName: 'Saudi Arabia', dialCode: '+966', flag: '🇸🇦' },
  { code: '95', name: 'الإمارات', englishName: 'United Arab Emirates', dialCode: '+971', flag: '🇦🇪' },
  { code: '21', name: 'مصر', englishName: 'Egypt', dialCode: '+20', flag: '🇪🇬' },
  { code: '30', name: 'اليمن', englishName: 'Yemen', dialCode: '+967', flag: '🇾🇪' },
  { code: '100', name: 'الكويت', englishName: 'Kuwait', dialCode: '+965', flag: '🇰🇼' },
  { code: '111', name: 'قطر', englishName: 'Qatar', dialCode: '+974', flag: '🇶🇦' },
  { code: '107', name: 'عُمان', englishName: 'Oman', dialCode: '+968', flag: '🇴🇲' },
  { code: '145', name: 'البحرين', englishName: 'Bahrain', dialCode: '+973', flag: '🇧🇭' },
  { code: '116', name: 'الأردن', englishName: 'Jordan', dialCode: '+962', flag: '🇯🇴' },
  { code: '98', name: 'العراق', englishName: 'Iraq', dialCode: '+964', flag: '🇮🇶' },
  { code: '37', name: 'المغرب', englishName: 'Morocco', dialCode: '+212', flag: '🇲🇦' },
  { code: '58', name: 'الجزائر', englishName: 'Algeria', dialCode: '+213', flag: '🇩🇿' },
  { code: '153', name: 'لبنان', englishName: 'Lebanon', dialCode: '+961', flag: '🇱🇧' },
  { code: '62', name: 'تركيا', englishName: 'Turkey', dialCode: '+90', flag: '🇹🇷' },
  { code: '187', name: 'الولايات المتحدة', englishName: 'USA', dialCode: '+1', flag: '🇺🇸' },
  { code: '16', name: 'المملكة المتحدة', englishName: 'United Kingdom', dialCode: '+44', flag: '🇬🇧' },
  { code: '43', name: 'ألمانيا', englishName: 'Germany', dialCode: '+49', flag: '🇩🇪' },
  { code: '78', name: 'فرنسا', englishName: 'France', dialCode: '+33', flag: '🇫🇷' },
  { code: '48', name: 'هولندا', englishName: 'Netherlands', dialCode: '+31', flag: '🇳🇱' },
  { code: '36', name: 'كندا', englishName: 'Canada', dialCode: '+1', flag: '🇨🇦' },
  { code: '6', name: 'إندونيسيا', englishName: 'Indonesia', dialCode: '+62', flag: '🇮🇩' },
  { code: '4', name: 'الفلبين', englishName: 'Philippines', dialCode: '+63', flag: '🇵🇭' },
  { code: '0', name: 'روسيا', englishName: 'Russia', dialCode: '+7', flag: '🇷🇺' },
];

export const COMMON_APP_CODE_PRESETS: Array<{ code: string; name: string; icon: string }> = [
  { code: 'wa', name: 'واتساب (WhatsApp)', icon: '💬' },
  { code: 'tg', name: 'تيليجرام (Telegram)', icon: '✈️' },
  { code: 'go', name: 'جوجل / جيميل (Google)', icon: '🔍' },
  { code: 'ig', name: 'إنستغرام (Instagram)', icon: '📸' },
  { code: 'lf', name: 'تيك توك (TikTok)', icon: '🎵' },
  { code: 'fb', name: 'فيسبوك (Facebook)', icon: '📘' },
  { code: 'tw', name: 'إكس / تويتر (X)', icon: '🐦' },
  { code: 'dr', name: 'شات جي بي تي (OpenAI)', icon: '🤖' },
  { code: 'fu', name: 'سناب شات (Snapchat)', icon: '👻' },
  { code: 'ds', name: 'ديسكورد (Discord)', icon: '🎮' },
  { code: 'ts', name: 'باي بال (PayPal)', icon: '💳' },
  { code: 'am', name: 'أمازون (Amazon)', icon: '📦' },
];

const BUILTIN_CALLBACKS = new Set([
  'categories_menu',
  'herosms_apps_p_0',
  'jap_cats_p_0',
  'mp_sms_grizzlysms_p_0',
  'mp_sms_smspool_p_0',
  'mp_smm_smmkings_cats_p_0',
  'all_api_providers',
  'deposit_menu',
  'my_profile',
  'my_orders',
  'my_referral',
  'currency_menu',
  'stars_menu',
  'contact_support',
]);

const textEncoder = new TextEncoder();

export function getUtf8ByteLength(value: string): number {
  return textEncoder.encode(value).length;
}

export function parseServiceCodeAndCountry(
  apiServiceId: string | null | undefined
): { appCode: string; countryCode: string } {
  const clean = String(apiServiceId ?? '').trim();
  if (!clean) return { appCode: '', countryCode: '' };
  const sepIdx = clean.indexOf(':');
  if (sepIdx === -1) {
    return { appCode: clean, countryCode: '' };
  }
  return {
    appCode: clean.slice(0, sepIdx).trim(),
    countryCode: clean.slice(sepIdx + 1).trim(),
  };
}

export function composeStructuredServiceCode(appCode: string, countryCode?: string): string {
  const cleanApp = appCode.trim();
  const cleanCountry = (countryCode ?? '').trim();
  if (!cleanApp) return '';
  if (!cleanCountry) return cleanApp;
  return `${cleanApp}:${cleanCountry}`;
}

export function resolveCountryNameByCode(
  countryCode: string,
  customCountries: ReadonlyArray<CountryCatalogEntry> = DEFAULT_COUNTRIES_CATALOG
): string {
  const clean = countryCode.trim();
  if (!clean) return '';
  const match =
    customCountries.find((c) => c.code.toLowerCase() === clean.toLowerCase()) ||
    DEFAULT_COUNTRIES_CATALOG.find((c) => c.code.toLowerCase() === clean.toLowerCase());
  return match ? `${match.flag} ${match.name}` : `دولة #${clean}`;
}

export function inferPreviewButtonStyle(
  button: Pick<BotMenuButtonRecord, 'target_type' | 'target_value' | 'button_style'>
): TelegramButtonStyle | undefined {
  if (button.button_style === 'default') return undefined;
  if (
    button.button_style === 'success' ||
    button.button_style === 'primary' ||
    button.button_style === 'danger'
  ) {
    return button.button_style;
  }
  const val = button.target_value.trim();
  if (button.target_type === 'builtin') {
    if (
      val === 'contact_support' ||
      val === 'all_api_providers' ||
      val === 'more_settings' ||
      val === 'admin_panel' ||
      val === 'admin_dashboard'
    ) {
      return 'primary';
    }
    return 'success';
  }
  return 'success';
}

export function getTelegramButtonColorClasses(
  style?: TelegramButtonStyle | BotButtonStyle | null
): string {
  switch (style) {
    case 'success':
      return 'telegram-inline-btn border-[#61c662]/60 bg-[#48a84b] text-white hover:bg-[#52b855] shadow-sm';
    case 'primary':
      return 'telegram-inline-btn border-[#5aaaf6]/60 bg-[#3390ec] text-white hover:bg-[#3f9af5] shadow-sm';
    case 'danger':
      return 'telegram-inline-btn border-[#e67870]/60 bg-[#d1584f] text-white hover:bg-[#dc645b] shadow-sm';
    default:
      return 'telegram-inline-btn border-slate-700/80 bg-slate-800/85 text-slate-100 hover:border-sky-500/50 hover:bg-slate-700/80';
  }
}

export function resolveButtonToTelegramInline(
  button: Pick<BotMenuButtonRecord, 'id' | 'label' | 'target_type' | 'target_value' | 'button_style'>,
  providers: ReadonlyArray<ProviderDirectoryItem> = []
): TelegramInlineButton {
  const label = button.label.trim();
  const val = button.target_value.trim();
  const style = inferPreviewButtonStyle(button);
  const attachStyle = (btn: TelegramInlineButton): TelegramInlineButton =>
    style ? { ...btn, style } : btn;

  switch (button.target_type) {
    case 'submenu':
      return attachStyle({ text: label, callback_data: `submenu_btn_${button.id}` });
    case 'url':
      return attachStyle({ text: label, url: val });
    case 'service':
      return attachStyle({ text: label, callback_data: `svc_${val}` });
    case 'category':
      return attachStyle({ text: label, callback_data: `cat_${val}` });
    case 'provider': {
      if (val === 'herosms') return attachStyle({ text: label, callback_data: 'herosms_apps_p_0' });
      if (val === 'jap') return attachStyle({ text: label, callback_data: 'jap_cats_p_0' });
      const prov = providers.find((p) => p.id === val);
      const isSmm = prov ? prov.category === 'smm' : val === 'smmkings' || val === 'bulkfollows' || val === 'peakerr';
      return attachStyle({
        text: label,
        callback_data: isSmm ? `mp_smm_${val}_cats_p_0` : `mp_sms_${val}_p_0`,
      });
    }
    case 'text':
      return attachStyle({ text: label, callback_data: `custom_btn_${button.id}` });
    case 'builtin':
    default:
      return attachStyle({ text: label, callback_data: val || 'main_menu' });
  }
}

export interface ClientReplyTemplateVars {
  serviceName: string;
  categoryName?: string;
  providerName?: string;
  description?: string;
  price: number;
  minAmount?: number;
  maxAmount?: number;
  balance?: number;
  userName?: string;
  accountId?: number | string;
  telegramId?: number | string;
  adminId?: number | string;
  currency?: CurrencyConfig;
}

export { REPLY_TEMPLATE_VARIABLES };

export function renderClientServiceReply(
  template: string | null | undefined,
  vars: ClientReplyTemplateVars
): string | null {
  return renderReplyTemplate(
    template,
    {
      ...vars,
      accountId: vars.accountId ?? 1001,
      telegramId: vars.telegramId ?? 1001,
      adminId: vars.adminId ?? 700000001,
    },
    25
  );
}

export function packButtonPreviewRows(
  buttons: ReadonlyArray<BotMenuButtonRecord>,
  parentButtonId: number | null = null
): BotMenuButtonRecord[][] {
  const active = [...buttons]
    .filter((b) => b.is_active && (b.parent_button_id ?? null) === parentButtonId)
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  return packRowsByWidth(active, (b) => b.row_width);
}

export function packInlineKeyboardRows(
  buttons: ReadonlyArray<BotMenuButtonRecord>,
  providers: ReadonlyArray<ProviderDirectoryItem> = [],
  includeHidden = false,
  parentButtonId: number | null = null,
  asAdmin = false
): TelegramInlineButton[][] {
  const filtered = [...buttons]
    .filter((b) => {
      if (!includeHidden && !b.is_active) return false;
      if ((b.parent_button_id ?? null) !== parentButtonId) return false;
      if (!includeHidden && !asAdmin) {
        if (b.target_type === 'category') return false;
        if (b.target_type === 'builtin' && b.target_value.trim() === 'categories_menu') return false;
      }
      return true;
    })
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);

  const rows: TelegramInlineButton[][] = [];
  let pendingHalf: TelegramInlineButton | null = null;

  for (const btn of filtered) {
    const inlineBtn = resolveButtonToTelegramInline(btn, providers);
    if (btn.row_width === 'full') {
      if (pendingHalf) {
        rows.push([pendingHalf]);
        pendingHalf = null;
      }
      rows.push([inlineBtn]);
    } else {
      if (pendingHalf) {
        rows.push([pendingHalf, inlineBtn]);
        pendingHalf = null;
      } else {
        pendingHalf = inlineBtn;
      }
    }
  }

  if (pendingHalf) {
    rows.push([pendingHalf]);
  }
  return rows;
}

export function generateTelegramReplyMarkupConfig(params: {
  buttons: ReadonlyArray<BotMenuButtonRecord>;
  services: ReadonlyArray<ServiceRecord>;
  categories: ReadonlyArray<CategoryRecord>;
  providers: ReadonlyArray<ProviderDirectoryItem>;
  countries?: ReadonlyArray<CountryCatalogEntry>;
  includeAdminButton?: boolean;
  includeHidden?: boolean;
  asAdmin?: boolean;
  botUsername?: string;
}): GeneratedTelegramConfig {
  const rows = packInlineKeyboardRows(
    params.buttons,
    params.providers,
    Boolean(params.includeHidden),
    null,
    Boolean(params.asAdmin ?? params.includeAdminButton)
  );
  if (params.includeAdminButton) {
    rows.push([{ text: '⚙️ لوحة تحكم الإدارة', callback_data: 'admin_panel', style: 'primary' }]);
  }

  let maxCallbackBytes = 0;
  let urlButtonsCount = 0;
  for (const row of rows) {
    for (const btn of row) {
      if (btn.url) urlButtonsCount += 1;
      if (btn.callback_data) {
        maxCallbackBytes = Math.max(maxCallbackBytes, getUtf8ByteLength(btn.callback_data));
      }
    }
  }

  const catMap = new Map(params.categories.map((c) => [c.id, c]));
  const countriesList = params.countries ?? DEFAULT_COUNTRIES_CATALOG;
  const usedCountries = new Set<string>();

  const servicesMatrix = params.services.map((s) => {
    const { appCode, countryCode } = parseServiceCodeAndCountry(s.api_service_id);
    if (countryCode) usedCountries.add(countryCode);
    const cat = catMap.get(s.category_id);
    return {
      id: s.id,
      name: s.name,
      category_id: s.category_id,
      category_name: s.category_id > 0 ? cat?.name || s.category_name || `قسم #${s.category_id}` : 'بدون قسم (مباشر)',
      api_type: s.api_type,
      provider_name: s.provider_name || 'تنفيذ مباشر',
      app_code: appCode,
      country_code: countryCode,
      country_name: countryCode ? resolveCountryNameByCode(countryCode, countriesList) : '',
      raw_api_service_id: s.api_service_id,
      price: s.price,
      is_active: s.is_active,
    };
  });

  const activeButtons = params.buttons.filter((b) => b.is_active).length;

  return {
    schema_version: '1.0',
    bot_username: params.botUsername || 'numberservicbot',
    generated_at: new Date().toISOString(),
    reply_markup: {
      inline_keyboard: rows,
    },
    catalog_summary: {
      categories_count: params.categories.length,
      services_count: params.services.length,
      countries_count: usedCountries.size,
    },
    services_matrix: servicesMatrix,
    metrics: {
      totalButtons: params.buttons.length,
      activeButtons,
      rowCount: rows.length,
      maxCallbackBytes,
      urlButtonsCount,
    },
  };
}

export function validateBotButtonStructure(params: {
  buttons: ReadonlyArray<BotMenuButtonRecord>;
  services: ReadonlyArray<ServiceRecord>;
  categories: ReadonlyArray<CategoryRecord>;
  providers: ReadonlyArray<ProviderDirectoryItem>;
}): BotStructureValidationReport {
  const serviceMap = new Map(params.services.map((s) => [String(s.id), s]));
  const categoryMap = new Map(params.categories.map((c) => [String(c.id), c]));
  const providerMap = new Map(params.providers.map((p) => [p.id, p]));

  const buttonMap = new Map(params.buttons.map((b) => [b.id, b]));
  const globalIssues: ButtonValidationIssue[] = [];
  const activeButtons = params.buttons.filter((b) => b.is_active);
  const activeRootButtons = activeButtons.filter((b) => (b.parent_button_id ?? null) === null);
  if (activeRootButtons.length === 0) {
    globalIssues.push({
      level: 'error',
      code: 'NO_ACTIVE_BUTTONS',
      message: 'لا يوجد أي زر نشط حالياً في القائمة الرئيسية للبوت.',
    });
  }

  const seenCallbacks = new Map<string, number[]>();
  const checks: ButtonValidationCheck[] = [];

  for (const btn of params.buttons) {
    const issues: ButtonValidationIssue[] = [];
    const inline = resolveButtonToTelegramInline(btn, params.providers);
    const payload = inline.url ? inline.url : inline.callback_data || '';
    const callbackBytes = inline.callback_data ? getUtf8ByteLength(inline.callback_data) : 0;

    if (
      btn.parent_button_id != null &&
      (btn.parent_button_id === btn.id || !buttonMap.has(btn.parent_button_id))
    ) {
      issues.push({
        level: 'error',
        code: 'MISSING_PARENT',
        message: `الزر الأب المرتبط (#${btn.parent_button_id}) غير موجود أو غير صالح.`,
      });
    }

    if (!btn.label.trim()) {
      issues.push({
        level: 'error',
        code: 'EMPTY_LABEL',
        message: 'اسم الزر فارغ.',
      });
    } else if (btn.label.trim().length > 64) {
      issues.push({
        level: 'warning',
        code: 'LONG_LABEL',
        message: `نص الزر طويل (${btn.label.trim().length} حرفاً) وقد يتم اقتطاعه في شاشات الهاتف.`,
      });
    }

    if (inline.callback_data) {
      if (callbackBytes > 64) {
        issues.push({
          level: 'error',
          code: 'CALLBACK_TOO_LONG',
          message: `يتجاوز حد تيليجرام الأقصى (64 بايت): ${callbackBytes} بايت.`,
        });
      } else if (callbackBytes > 54) {
        issues.push({
          level: 'warning',
          code: 'CALLBACK_NEAR_LIMIT',
          message: `بيانات الاستدعاء قريبة من الحد الأقصى (${callbackBytes}/64 بايت).`,
        });
      }

      if (btn.is_active) {
        const scopeKey = `${btn.parent_button_id ?? 0}::${inline.callback_data}`;
        const list = seenCallbacks.get(scopeKey) ?? [];
        list.push(btn.id);
        seenCallbacks.set(scopeKey, list);
      }
    }

    if (btn.target_type === 'submenu') {
      const activeChildren = params.buttons.filter(
        (child) => child.is_active && (child.parent_button_id ?? null) === btn.id
      ).length;
      if (activeChildren === 0) {
        issues.push({
          level: 'warning',
          code: 'EMPTY_SUBMENU',
          message: `القائمة الفرعية "${btn.label}" لا تحتوي على أزرار نشطة بالداخل بعد.`,
        });
      }
    } else if (btn.target_type === 'url') {
      if (!/^https?:\/\/\S+$/i.test(btn.target_value.trim())) {
        issues.push({
          level: 'error',
          code: 'INVALID_URL',
          message: 'الرابط الخارجي يجب أن يبدأ بـ https:// أو http:// دون مسافات.',
        });
      }
    } else if (btn.target_type === 'service') {
      const svc = serviceMap.get(btn.target_value.trim());
      if (!svc) {
        issues.push({
          level: 'error',
          code: 'MISSING_SERVICE',
          message: `الخدمة المرتبطة (#${btn.target_value}) غير موجودة أو تم حذفها.`,
        });
      } else if (!svc.is_active) {
        issues.push({
          level: 'warning',
          code: 'INACTIVE_SERVICE',
          message: `الخدمة المرتبطة "${svc.name}" مخفية حالياً عن المستخدمين.`,
        });
      }
    } else if (btn.target_type === 'category') {
      issues.push({
        level: 'warning',
        code: 'ADMIN_ONLY_CATEGORY_BUTTON',
        message: 'الأقسام مخفية عن مستخدمي تليجرام وتظهر في لوحة الإدارة فقط للاختبار والتجربة.',
      });
      const cat = categoryMap.get(btn.target_value.trim());
      if (!cat) {
        issues.push({
          level: 'error',
          code: 'MISSING_CATEGORY',
          message: `القسم المرتبط (#${btn.target_value}) غير موجود أو تم حذفه.`,
        });
      } else {
        const activeInCat = params.services.filter(
          (s) => s.category_id === cat.id && s.is_active
        ).length;
        if (activeInCat === 0) {
          issues.push({
            level: 'warning',
            code: 'EMPTY_CATEGORY',
            message: `القسم "${cat.name}" لا يحتوي حالياً على خدمات نشطة.`,
          });
        }
      }
    } else if (btn.target_type === 'provider') {
      const prov = providerMap.get(btn.target_value.trim());
      if (!prov) {
        issues.push({
          level: 'error',
          code: 'MISSING_PROVIDER',
          message: `المزود "${btn.target_value}" غير معرف في دليل المزودين.`,
        });
      } else if (!prov.enabled) {
        issues.push({
          level: 'warning',
          code: 'DISABLED_PROVIDER',
          message: `المزود "${prov.name}" معطّل حالياً.`,
        });
      }
    } else if (btn.target_type === 'builtin') {
      if (!BUILTIN_CALLBACKS.has(btn.target_value.trim())) {
        issues.push({
          level: 'error',
          code: 'UNKNOWN_BUILTIN',
          message: `الإجراء الافتراضي "${btn.target_value}" غير معروف.`,
        });
      } else if (btn.target_value.trim() === 'categories_menu') {
        issues.push({
          level: 'warning',
          code: 'ADMIN_ONLY_CATEGORY_BUTTON',
          message: 'قائمة الأقسام مخفية عن مستخدمي تليجرام وتظهر للمشرف فقط للاختبار.',
        });
      }
    } else if (btn.target_type === 'text' && !btn.target_value.trim()) {
      issues.push({
        level: 'error',
        code: 'EMPTY_TEXT',
        message: 'الرسالة المخصصة المرتبطة بالزر فارغة.',
      });
    }

    checks.push({
      buttonId: btn.id,
      label: btn.label,
      targetType: btn.target_type,
      targetValue: btn.target_value,
      isActive: btn.is_active,
      resolvedPayload: payload,
      callbackBytes,
      status: issues.some((i) => i.level === 'error')
        ? 'error'
        : issues.some((i) => i.level === 'warning')
        ? 'warning'
        : 'pass',
      issues,
    });
  }

  // Flag duplicate active callbacks within the same menu level as warnings
  for (const [scopeKey, ids] of seenCallbacks.entries()) {
    if (ids.length > 1) {
      const cb = scopeKey.split('::').slice(1).join('::');
      for (const check of checks) {
        if (ids.includes(check.buttonId)) {
          check.issues.push({
            level: 'warning',
            code: 'DUPLICATE_CALLBACK',
            message: `يوجد أكثر من زر نشط في نفس القائمة يرسل نفس الأمر (${cb}).`,
          });
          if (check.status === 'pass') check.status = 'warning';
        }
      }
    }
  }

  let passedCount = 0;
  let warningCount = 0;
  let errorCount = globalIssues.filter((i) => i.level === 'error').length;

  for (const check of checks) {
    if (!check.isActive) continue;
    if (check.status === 'error') errorCount += 1;
    else if (check.status === 'warning') warningCount += 1;
    else passedCount += 1;
  }

  const status = errorCount > 0 ? 'errors' : warningCount > 0 ? 'warnings' : 'healthy';

  return {
    status,
    totalButtons: params.buttons.length,
    totalActive: activeButtons.length,
    passedCount,
    warningCount,
    errorCount,
    globalIssues,
    checks,
  };
}

export function planButtonsFromCatalog(params: {
  source: 'services' | 'categories';
  selectedIds: ReadonlyArray<number>;
  services: ReadonlyArray<ServiceRecord>;
  categories: ReadonlyArray<CategoryRecord>;
  existingButtons: ReadonlyArray<BotMenuButtonRecord>;
  rowWidth: BotButtonRowWidth;
  includePriceInLabel?: boolean;
}): GeneratedButtonDraft[] {
  const existingKeys = new Set(
    params.existingButtons.map((b) => `${b.target_type}:${b.target_value.trim()}`)
  );
  const drafts: GeneratedButtonDraft[] = [];

  if (params.source === 'services') {
    const idSet = new Set(params.selectedIds);
    for (const svc of params.services) {
      if (!idSet.has(svc.id)) continue;
      const priceSuffix = params.includePriceInLabel ? ` ($${formatUsdPrice(svc.price)})` : '';
      const rawLabel = `🏷️ ${svc.name}${priceSuffix}`;
      const label = rawLabel.length > 64 ? `${rawLabel.slice(0, 61)}...` : rawLabel;
      const targetValue = String(svc.id);
      const key = `service:${targetValue}`;
      drafts.push({
        key,
        label,
        target_type: 'service',
        target_value: targetValue,
        row_width: params.rowWidth,
        alreadyExists: existingKeys.has(key),
        subtitle: `${svc.provider_name || 'تنفيذ مباشر'}${svc.api_service_id ? ` • ${svc.api_service_id}` : ''}`,
      });
    }
  } else {
    const idSet = new Set(params.selectedIds);
    for (const cat of params.categories) {
      if (!idSet.has(cat.id)) continue;
      const rawLabel = `${cat.icon || '📂'} ${cat.name}`;
      const label = rawLabel.length > 64 ? `${rawLabel.slice(0, 61)}...` : rawLabel;
      const targetValue = String(cat.id);
      const key = `category:${targetValue}`;
      const count = params.services.filter((s) => s.category_id === cat.id && s.is_active).length;
      drafts.push({
        key,
        label,
        target_type: 'category',
        target_value: targetValue,
        row_width: params.rowWidth,
        alreadyExists: existingKeys.has(key),
        subtitle: `${count} خدمة نشطة داخل القسم`,
      });
    }
  }

  return drafts;
}

export function simulateTelegramBotStep(
  callbackData: string,
  state: {
    buttons: ReadonlyArray<BotMenuButtonRecord>;
    services: ReadonlyArray<ServiceRecord>;
    categories: ReadonlyArray<CategoryRecord>;
    providers: ReadonlyArray<ProviderDirectoryItem>;
    countries?: ReadonlyArray<CountryCatalogEntry>;
    asAdmin?: boolean;
    botUsername?: string;
  }
): SimulatedTelegramScreen {
  const cb = callbackData.trim() || 'main_menu';
  const callbackBytes = getUtf8ByteLength(cb);
  const countriesList = state.countries ?? DEFAULT_COUNTRIES_CATALOG;
  const backRow: TelegramInlineButton[] = [
    { text: '🏠 العودة للقائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
  ];

  if (cb === 'main_menu' || cb === '/start') {
    const keyboard = packInlineKeyboardRows(
      state.buttons,
      state.providers,
      false,
      null,
      Boolean(state.asAdmin)
    );
    if (state.asAdmin) {
      keyboard.push([{ text: '⚙️ لوحة تحكم الإدارة', callback_data: 'admin_panel', style: 'primary' }]);
    }
    const isBlankSlate = state.buttons.length === 0;
    return {
      screenId: 'main_menu',
      callbackData: cb,
      callbackBytes,
      title: 'القائمة الرئيسية للبوت (/start)',
      messageLines: [
        `👋 أهلاً بك في بوت @${state.botUsername || 'numberservicbot'}!`,
        isBlankSlate
          ? 'القائمة الرئيسية فارغة حالياً — ابدأ بإضافة الزر الأول من النموذج لبناء البوت خطوة بخطوة.'
          : 'اختر الخدمة أو الخيار المطلوب من الأزرار التفاعلية أدناه:',
      ],
      keyboard,
      routeType: 'menu',
      warnings:
        !isBlankSlate && keyboard.length === 0
          ? ['جميع الأزرار الحالية مخفية عن العملاء!']
          : [],
    };
  }

  if (cb === 'categories_menu') {
    if (!state.asAdmin) {
      return {
        screenId: 'categories_menu',
        callbackData: cb,
        callbackBytes,
        title: 'الأقسام مخفية عن المستخدمين',
        messageLines: [
          '🔒 الأقسام متاحة في لوحة الإدارة فقط للاختبار وتجربة الخدمات قبل إضافتها للبوت.',
          'يرجى اختيار الخدمة المطلوبة مباشرة من أزرار القائمة الرئيسية.',
        ],
        keyboard: [backRow],
        routeType: 'error',
        warnings: ['الأقسام مخفية عن مستخدمي تليجرام وتظهر للمشرف فقط للتجربة.'],
      };
    }
    const activeCats = state.categories.filter((c) => c.is_active);
    const keyboard: TelegramInlineButton[][] = activeCats.map((c) => {
      const count = state.services.filter((s) => s.category_id === c.id && s.is_active).length;
      return [{ text: `${c.icon} ${c.name} (${count})`, callback_data: `cat_${c.id}`, style: 'success' }];
    });
    keyboard.push(backRow);
    return {
      screenId: 'categories_menu',
      callbackData: cb,
      callbackBytes,
      title: 'قائمة الأقسام (للاختبار - وضع المشرف)',
      messageLines: [
        '🧪 هذه القائمة تظهر للإدارة فقط لاختبار الخدمات قبل ربطها بأزرار البوت:',
        `إجمالي الأقسام: ${activeCats.length}`,
      ],
      keyboard,
      routeType: 'category',
      warnings: activeCats.length === 0 ? ['لا توجد أقسام نشطة حالياً.'] : [],
    };
  }

  if (cb.startsWith('cat_')) {
    if (!state.asAdmin) {
      return {
        screenId: cb,
        callbackData: cb,
        callbackBytes,
        title: 'الأقسام مخفية عن المستخدمين',
        messageLines: [
          '🔒 الأقسام مخفية عن مستخدمي تليجرام — يرجى الاختيار من أزرار القائمة الرئيسية.',
        ],
        keyboard: [backRow],
        routeType: 'error',
        warnings: ['مسار القسم مخصص لاختبار المشرف فقط ولا يظهر للمستخدمين.'],
      };
    }
    const catId = Number.parseInt(cb.slice(4), 10);
    const cat = state.categories.find((c) => c.id === catId);
    if (!cat) {
      return {
        screenId: cb,
        callbackData: cb,
        callbackBytes,
        title: 'قسم غير موجود',
        messageLines: [`⚠️ تعذر العثور على القسم رقم #${catId}. قد يكون تم حذفه.`],
        keyboard: [backRow],
        routeType: 'error',
        warnings: [`القسم #${catId} غير موجود في قاعدة البيانات.`],
      };
    }
    const catServices = state.services.filter((s) => s.category_id === cat.id && s.is_active);
    const keyboard: TelegramInlineButton[][] = catServices.map((s) => [
      {
        text: `${s.name} — $${formatUsdPrice(s.price)}`,
        callback_data: `svc_${s.id}`,
        style: 'success',
      },
    ]);
    keyboard.push([{ text: '🔙 جميع الأقسام', callback_data: 'categories_menu', style: 'danger' }, ...backRow]);

    const warnings: string[] = [];
    if (!cat.is_active) warnings.push('هذا القسم مخفي حالياً.');
    if (catServices.length === 0) warnings.push('لا توجد خدمات نشطة داخل هذا القسم.');

    const matchedCatBtn = state.buttons.find(
      (b) =>
        b.is_active &&
        b.target_type === 'category' &&
        b.target_value.trim() === String(cat.id) &&
        Boolean(b.reply_message?.trim())
    );
    const customCatText = matchedCatBtn?.reply_message
      ? renderClientServiceReply(matchedCatBtn.reply_message, {
          serviceName: cat.name,
          categoryName: cat.name,
          description: cat.description,
          price: 0,
          balance: 25,
          userName: 'أحمد',
        })
      : null;

    return {
      screenId: cb,
      callbackData: cb,
      callbackBytes,
      title: `${cat.icon} ${cat.name}`,
      messageLines: [
        ...(customCatText
          ? customCatText.split('\n')
          : [cat.description || `خدمات قسم ${cat.name}:`]),
        `عدد الخدمات المتوفرة: ${catServices.length}`,
      ],
      keyboard,
      routeType: 'category',
      warnings,
    };
  }

  if (cb.startsWith('svc_')) {
    const svcId = Number.parseInt(cb.slice(4), 10);
    const svc = state.services.find((s) => s.id === svcId);
    if (!svc) {
      return {
        screenId: cb,
        callbackData: cb,
        callbackBytes,
        title: 'خدمة غير موجودة',
        messageLines: [`⚠️ الخدمة #${svcId} غير موجودة أو تم حذفها.`],
        keyboard: [backRow],
        routeType: 'error',
        warnings: [`الزر يشير إلى خدمة محذوفة (#${svcId}).`],
      };
    }
    const parentCat =
      svc.category_id > 0 ? state.categories.find((c) => c.id === svc.category_id) : undefined;
    const { appCode, countryCode } = parseServiceCodeAndCountry(svc.api_service_id);
    const countryLabel = countryCode
      ? `${resolveCountryNameByCode(countryCode, countriesList)} (${countryCode})`
      : 'غير محدد';
    const warnings: string[] = [];
    if (!svc.is_active) warnings.push('هذه الخدمة مخفية حالياً عن العملاء.');

    const activeSvcButtons = state.buttons.filter(
      (b) => b.is_active && b.target_type === 'service' && b.target_value.trim() === String(svc.id)
    );
    const matchedReplyBtn = activeSvcButtons.find((b) => Boolean(b.reply_message?.trim()));
    const matchedSubmenuChildBtn = activeSvcButtons.find((b) => b.parent_button_id != null);
    const parentSubmenuBtn =
      matchedSubmenuChildBtn?.parent_button_id != null
        ? state.buttons.find((b) => b.id === matchedSubmenuChildBtn.parent_button_id && b.is_active)
        : undefined;
    const customTemplate = matchedReplyBtn?.reply_message?.trim() || svc.reply_message?.trim() || null;
    const customRendered = customTemplate
      ? renderClientServiceReply(customTemplate, {
          serviceName: svc.name,
          categoryName: parentCat?.name || (svc.category_id > 0 ? svc.category_name : '') || 'خدمة مباشرة',
          providerName: svc.provider_name || 'تنفيذ مباشر',
          description: svc.description,
          price: svc.price,
          minAmount: svc.min_amount,
          maxAmount: svc.max_amount,
          balance: 25,
          userName: 'أحمد',
        })
      : null;

    return {
      screenId: cb,
      callbackData: cb,
      callbackBytes,
      title: svc.name,
      messageLines: customRendered
        ? [
            ...customRendered.split('\n'),
            '━━━━━━━━━━━━━━━━━━',
            `💰 السعر: $${formatUsdPrice(svc.price)} | 💵 رصيد تجريبي: $25.00`,
          ]
        : [
            `🏷️ الخدمة: ${svc.name}`,
            `💵 السعر: $${formatUsdPrice(svc.price)}`,
            `🔌 المزود: ${svc.provider_name || 'تنفيذ مباشر'} (${svc.api_type.toUpperCase()})`,
            ...(appCode ? [`🔑 كود الخدمة (API): ${appCode}`] : []),
            ...(countryCode ? [`🌍 الدولة المرتبطة: ${countryLabel}`] : []),
            `📝 الوصف: ${svc.description || 'تنفيذ فوري وتلقائي'}`,
          ],
      keyboard: [
        [{ text: `✅ تجربة طلب الخدمة ($${formatUsdPrice(svc.price)})`, callback_data: `order_sim_${svc.id}`, style: 'success' }],
        ...(parentSubmenuBtn
          ? [
              [
                {
                  text: `⬅️ رجوع إلى ${parentSubmenuBtn.label.slice(0, 28)}`,
                  callback_data: `submenu_btn_${parentSubmenuBtn.id}`,
                  style: 'danger' as const,
                },
              ],
            ]
          : []),
        [{ text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
      ],
      routeType: 'service',
      warnings,
    };
  }

  if (cb.startsWith('order_sim_')) {
    const svcId = Number.parseInt(cb.slice('order_sim_'.length), 10);
    const svc = state.services.find((s) => s.id === svcId);
    return {
      screenId: cb,
      callbackData: cb,
      callbackBytes,
      title: 'معاينة تنفيذ الطلب (محاكاة)',
      messageLines: svc
        ? [
            `✅ تم التحقق من جاهزية مسار الطلب للخدمة: ${svc.name}`,
            `السعر الذي سيُخصم: $${formatUsdPrice(svc.price)}`,
            `مسار التنفيذ: ${svc.provider_name || 'تنفيذ مباشر'} ${svc.api_service_id ? `(${svc.api_service_id})` : ''}`,
            'ℹ️ هذه محاكاة لاختبار الهيكلة فقط ولم يتم خصم أي رصيد فعلي.',
          ]
        : ['⚠️ الخدمة غير موجودة.'],
      keyboard: [
        ...(svc ? [[{ text: '🔙 العودة لتفاصيل الخدمة', callback_data: `svc_${svc.id}`, style: 'danger' as const }]] : []),
        backRow,
      ],
      routeType: 'order_preview',
      warnings: [],
    };
  }

  if (cb.startsWith('submenu_btn_')) {
    const btnId = Number.parseInt(cb.slice('submenu_btn_'.length), 10);
    const btn = state.buttons.find((b) => b.id === btnId);
    if (!btn) {
      return {
        screenId: cb,
        callbackData: cb,
        callbackBytes,
        title: 'قائمة فرعية غير موجودة',
        messageLines: [`⚠️ تعذر العثور على القائمة الفرعية #${btnId}.`],
        keyboard: [backRow],
        routeType: 'error',
        warnings: [`القائمة الفرعية #${btnId} غير موجودة.`],
      };
    }
    const childRows = packInlineKeyboardRows(
      state.buttons,
      state.providers,
      false,
      btn.id,
      Boolean(state.asAdmin)
    );
    const promptTemplate =
      btn.reply_message?.trim() ||
      btn.target_value?.trim() ||
      'إختر مايناسبك من الأسفل:';
    const renderedPrompt =
      renderClientServiceReply(promptTemplate, {
        serviceName: btn.label,
        price: 0,
        balance: 25,
        userName: 'أحمد',
      }) || promptTemplate;

    const parentBtn =
      btn.parent_button_id != null
        ? state.buttons.find((b) => b.id === btn.parent_button_id)
        : undefined;
    const keyboard = [...childRows];
    if (btn.parent_button_id != null) {
      keyboard.push([
        {
          text: parentBtn ? `⬅️ رجوع إلى ${parentBtn.label.slice(0, 24)}` : '⬅️ رجوع',
          callback_data: `submenu_btn_${btn.parent_button_id}`,
          style: 'danger',
        },
        { text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
      ]);
    } else {
      keyboard.push([{ text: '⬅️ رجوع', callback_data: 'main_menu', style: 'danger' }]);
    }

    return {
      screenId: cb,
      callbackData: cb,
      callbackBytes,
      title: btn.label,
      messageLines: renderedPrompt.split('\n'),
      keyboard,
      routeType: 'submenu',
      warnings:
        childRows.length === 0
          ? ['لا توجد أزرار فرعية داخل هذه القائمة بعد — أضف خيارات بالداخل لتظهر للعملاء.']
          : [],
    };
  }

  if (cb.startsWith('custom_btn_')) {
    const btnId = Number.parseInt(cb.slice('custom_btn_'.length), 10);
    const btn = state.buttons.find((b) => b.id === btnId);
    if (!btn) {
      return {
        screenId: cb,
        callbackData: cb,
        callbackBytes,
        title: 'زر مخصص غير موجود',
        messageLines: [`⚠️ تعذر العثور على الزر المخصص #${btnId}.`],
        keyboard: [backRow],
        routeType: 'error',
        warnings: [`الزر المخصص #${btnId} غير موجود.`],
      };
    }
    const renderedText =
      renderClientServiceReply(btn.reply_message || btn.target_value, {
        serviceName: btn.label,
        price: 0,
        balance: 25,
        userName: 'أحمد',
      }) ||
      btn.target_value ||
      'رسالة مخصصة';
    const childRows = packInlineKeyboardRows(
      state.buttons,
      state.providers,
      false,
      btn.id,
      Boolean(state.asAdmin)
    );
    const parentBtn =
      btn.parent_button_id != null
        ? state.buttons.find((b) => b.id === btn.parent_button_id)
        : undefined;
    const nestedBackRow: TelegramInlineButton[] =
      btn.parent_button_id != null
        ? [
            {
              text: parentBtn ? `⬅️ رجوع إلى ${parentBtn.label.slice(0, 24)}` : '⬅️ رجوع',
              callback_data: `submenu_btn_${btn.parent_button_id}`,
              style: 'danger',
            },
            { text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
          ]
        : backRow;
    const keyboard =
      childRows.length > 0
        ? [
            ...childRows,
            btn.parent_button_id != null
              ? nestedBackRow
              : [{ text: '⬅️ رجوع', callback_data: 'main_menu', style: 'danger' as const }],
          ]
        : [nestedBackRow];
    return {
      screenId: cb,
      callbackData: cb,
      callbackBytes,
      title: btn.label,
      messageLines: renderedText.split('\n'),
      keyboard,
      routeType: childRows.length > 0 ? 'submenu' : 'custom_text',
      warnings: [],
    };
  }

  if (cb === 'all_api_providers') {
    const enabledProvs = state.providers.filter((p) => p.enabled);
    const keyboard: TelegramInlineButton[][] = enabledProvs.map((p) => [
      resolveButtonToTelegramInline(
        {
          id: 0,
          label: `${p.category === 'sms' ? '📱' : '🚀'} ${p.name}`,
          target_type: 'provider',
          target_value: p.id,
        },
        state.providers
      ),
    ]);
    keyboard.push(backRow);
    return {
      screenId: cb,
      callbackData: cb,
      callbackBytes,
      title: 'جميع مزودي الـ API المرتبطين',
      messageLines: [
        '🌐 اختر مزود الخدمة لتصفح خدماته ودوله مباشرة:',
        `عدد المزودين المفعّلين: ${enabledProvs.length}`,
      ],
      keyboard,
      routeType: 'provider',
      warnings: [],
    };
  }

  if (
    cb === 'herosms_apps_p_0' ||
    cb === 'jap_cats_p_0' ||
    cb.startsWith('mp_sms_') ||
    cb.startsWith('mp_smm_')
  ) {
    let providerId = 'herosms';
    if (cb === 'jap_cats_p_0') providerId = 'jap';
    else if (cb.startsWith('mp_sms_')) providerId = cb.replace('mp_sms_', '').replace('_p_0', '');
    else if (cb.startsWith('mp_smm_')) providerId = cb.replace('mp_smm_', '').replace('_cats_p_0', '');

    const prov = state.providers.find((p) => p.id === providerId);
    const linkedServices = state.services.filter(
      (s) =>
        s.is_active &&
        ((s.provider_name || '').toLowerCase().includes(providerId.toLowerCase()) ||
          (prov && (s.provider_name || '').toLowerCase() === prov.name.toLowerCase()))
    );
    const keyboard: TelegramInlineButton[][] = linkedServices.slice(0, 6).map((s) => [
      { text: `${s.name} — $${formatUsdPrice(s.price)}`, callback_data: `svc_${s.id}`, style: 'success' },
    ]);
    keyboard.push([{ text: '🌐 كل المزودين', callback_data: 'all_api_providers', style: 'primary' }, ...backRow]);

    return {
      screenId: cb,
      callbackData: cb,
      callbackBytes,
      title: prov ? `بوابة مزود ${prov.name}` : `بوابة مزود ${providerId}`,
      messageLines: [
        `🔌 المزود: ${prov?.name || providerId} (${prov?.category.toUpperCase() || 'API'})`,
        `الحالة: ${prov?.configured ? '✅ متصل بـ API مباشر' : '⚠️ بانتظار مفتاح API في البيئة'}`,
        `عدد الخدمات المضافة للبوت من هذا المزود: ${linkedServices.length}`,
      ],
      keyboard,
      routeType: 'provider',
      warnings: prov && !prov.enabled ? [`المزود ${prov.name} معطّل حالياً.`] : [],
    };
  }

  // Standard built-in screens
  const builtinScreens: Record<string, { title: string; lines: string[] }> = {
    deposit_menu: {
      title: '💳 شحن الرصيد',
      lines: [
        'اختر وسيلة الدفع المناسبة لشحن رصيدك في البوت:',
        '• Binance Pay / USDT TRC20 / الكريمي / النجم',
      ],
    },
    my_profile: {
      title: '👤 حسابي ومحفظتي',
      lines: ['معرّف الحساب: #1001', 'الرصيد المتاح: $25.00', 'الحالة: نشط ✅'],
    },
    my_orders: {
      title: '📦 طلباتي الأخيرة',
      lines: ['عرض أحدث طلبات الأرقام الافتراضية وخدمات السوشيال ميديا مع أكواد التفعيل.'],
    },
    my_referral: {
      title: '🎁 رابط الإحالة والأرباح',
      lines: [
        `رابط الدعوة الخاص بك: https://t.me/${state.botUsername || 'numberservicbot'}?start=ref_1001`,
        'احصل على مكافأة فورية لكل مستخدم جديد ينضم عبر رابطك.',
      ],
    },
    contact_support: {
      title: '💬 الدعم الفني والاستفسارات',
      lines: ['تواصل مع فريق الدعم الفني المباشر لحل أي استفسار أو طلب شحن.'],
    },
    currency_menu: {
      title: '💲 اختر عملتك',
      lines: ['دولار أمريكي ($)', 'ريال سعودي 🇸🇦 (ريال 🇸🇦)', 'ريال يمني شمال 🇾🇪 (ريال 🇾🇪)', 'ريال يمني جنوب 🇾🇪 (ريال.ج)'],
    },
    admin_panel: {
      title: '⚙️ لوحة تحكم الإدارة (داخل تيليجرام)',
      lines: [
        'صلاحية المشرف مفعّلة ✅',
        'يمكنك إدارة الإيداعات، الأقسام، الخدمات، والأزرار من هنا أو من لوحة الويب.',
      ],
    },
    admin_dashboard: {
      title: '⚙️ لوحة تحكم الإدارة (داخل تيليجرام)',
      lines: [
        'صلاحية المشرف مفعّلة ✅',
        'يمكنك إدارة الإيداعات، الأقسام، الخدمات، والأزرار من هنا أو من لوحة الويب.',
      ],
    },
  };

  const matchedBuiltin = builtinScreens[cb];
  if (matchedBuiltin) {
    return {
      screenId: cb,
      callbackData: cb,
      callbackBytes,
      title: matchedBuiltin.title,
      messageLines: matchedBuiltin.lines,
      keyboard: [backRow],
      routeType: 'builtin',
      warnings: [],
    };
  }

  return {
    screenId: cb,
    callbackData: cb,
    callbackBytes,
    title: 'مسار غير معروف',
    messageLines: [`⚠️ الأمر (${cb}) غير مرتبط بشاشة معروفة في البوت.`],
    keyboard: [backRow],
    routeType: 'error',
    warnings: [`الأمر ${cb} غير معرّف في موجه البوت.`],
  };
}
