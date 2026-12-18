import {
  DEFAULT_CURRENCIES,
  formatCurrencyAmount,
  formatCurrencyNumericValue,
  type CurrencyConfig,
} from './currencies.ts';

export const DEFAULT_SUBMENU_PROMPT =
  'إختر مايناسبك من الأسفل ، كل قسم يحتوي على عدة خدمات ( متابعين 👤 - مشاهدات 👁️ - لايكات 👍 ) وخدمات أخرى 🔥.';

export const SMM_SOCIAL_SUBMENU_PRESETS: ReadonlyArray<{ label: string; prompt: string }> = [
  { label: 'الخدمات الأكثر طلباً 🔥', prompt: 'اختر الخدمة الأكثر طلباً من الأسفل:' },
  {
    label: '✈️ تيليجرام Telegram',
    prompt: 'اختر خدمة تيليجرام المطلوبة (متابعين - مشاهدات - تفاعلات):',
  },
  { label: '💬 واتس أب Whatsapp', prompt: 'اختر خدمة واتساب المطلوبة من الأسفل:' },
  {
    label: '📸 إنستقرام Instagram',
    prompt: 'اختر خدمة إنستقرام المطلوبة (متابعين - لايكات - مشاهدات):',
  },
  { label: '📘 فيسبوك Facebook', prompt: 'اختر خدمة فيسبوك المطلوبة من الأسفل:' },
  {
    label: '▶️ يوتيوب YouTube',
    prompt: 'اختر خدمة يوتيوب المطلوبة (مشتركين - مشاهدات - لايكات):',
  },
  {
    label: '🎵 تيك توك TikTok',
    prompt: 'اختر خدمة تيك توك المطلوبة (متابعين - مشاهدات - لايكات):',
  },
  { label: '🧵 ثريدز Threads', prompt: 'اختر خدمة ثريدز المطلوبة من الأسفل:' },
  { label: '👻 سناب شات Snapchat', prompt: 'اختر خدمة سناب شات المطلوبة من الأسفل:' },
  { label: '🐦 تويتر Twitter (اكس X)', prompt: 'اختر خدمة تويتر / إكس المطلوبة من الأسفل:' },
  { label: '🟩 كيك Kick', prompt: 'اختر خدمة منصة كيك المطلوبة من الأسفل:' },
];

export const BUILTIN_BUTTON_LABELS: Record<string, string> = {
  categories_menu: 'تصفح الأقسام والخدمات',
  herosms_apps_p_0: 'جميع برمجيات الأرقام الفورية',
  jap_cats_p_0: 'جميع خدمات السوشيال ميديا',
  mp_sms_grizzlysms_p_0: 'برمجيات الأرقام الفورية (باقة 2)',
  mp_sms_smspool_p_0: 'برمجيات الأرقام الفورية (باقة 3)',
  mp_smm_smmkings_cats_p_0: 'خدمات السوشيال ميديا (باقة 2)',
  all_api_providers: 'جميع الأقسام والخدمات المباشرة',
  deposit_menu: 'شحن الرصيد',
  my_profile: 'حسابي ومحفظتي',
  my_orders: 'طلباتي الأخيرة',
  my_referral: 'رابط الإحالة والأرباح',
  currency_menu: 'تغيير العملة',
  contact_support: 'الدعم الفني والاستفسارات',
};

export const REPLY_TEMPLATE_VARIABLES: ReadonlyArray<{ token: string; label: string }> = [
  { token: '{user_name}', label: 'اسم العميل' },
  { token: '{account_id}', label: 'معرف الحساب' },
  { token: '{balance}', label: 'رصيد العميل' },
  { token: '{currency}', label: 'العملة' },
  { token: '{service_name}', label: 'اسم الخدمة' },
  { token: '{price}', label: 'السعر' },
  { token: '{category_name}', label: 'اسم القسم' },
  { token: '{provider}', label: 'المزود' },
  { token: '{description}', label: 'الوصف' },
  { token: '{min}', label: 'الحد الأدنى' },
  { token: '{max}', label: 'الحد الأقصى' },
];

export interface ReplyTemplateVariables {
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

export function renderReplyTemplate(
  template: string | null | undefined,
  vars: ReplyTemplateVariables,
  defaultBalance = 0
): string | null {
  const clean = String(template ?? '').trim();
  if (!clean) return null;

  const activeCurrency = vars.currency ?? DEFAULT_CURRENCIES[0];
  const balUsd = vars.balance ?? defaultBalance;
  const priceNumeric = formatCurrencyNumericValue(vars.price, activeCurrency);
  const balNumeric = formatCurrencyNumericValue(balUsd, activeCurrency);
  const priceFormatted = formatCurrencyAmount(vars.price, activeCurrency);
  const balFormatted = formatCurrencyAmount(balUsd, activeCurrency);
  const resolvedUserName = vars.userName || 'العميل';
  const resolvedAccountId = vars.accountId !== undefined && vars.accountId !== null ? String(vars.accountId) : '1001';
  const resolvedTgId = vars.telegramId !== undefined && vars.telegramId !== null ? String(vars.telegramId) : resolvedAccountId;
  const resolvedAdminId = vars.adminId !== undefined && vars.adminId !== null ? String(vars.adminId) : '';

  let rendered = clean
    .replaceAll('{service_name}', vars.serviceName)
    .replaceAll('{category_name}', vars.categoryName || 'عام')
    .replaceAll('{provider}', vars.providerName || 'تنفيذ مباشر')
    .replaceAll('{description}', vars.description || 'تنفيذ تلقائي وسريع')
    .replaceAll('{price_formatted}', priceFormatted)
    .replaceAll('{balance_formatted}', balFormatted)
    .replaceAll('{currency}', activeCurrency.symbol)
    .replaceAll('{currency_name}', activeCurrency.name)
    .replaceAll('{min}', String(vars.minAmount ?? 1))
    .replaceAll('{max}', String(vars.maxAmount ?? 1))
    .replaceAll('{user_name}', resolvedUserName)
    .replaceAll('{name}', resolvedUserName)
    .replaceAll('{account_id}', resolvedAccountId)
    .replaceAll('{id}', resolvedAccountId)
    .replaceAll('{telegram_id}', resolvedTgId)
    .replaceAll('{tg_id}', resolvedTgId);

  if (resolvedAdminId) {
    rendered = rendered.replaceAll('{admin_id}', resolvedAdminId);
  }

  if (activeCurrency.code !== 'USD') {
    // Convert legacy `${price}` / `${balance}` placeholders gracefully when another currency is active
    rendered = rendered
      .replaceAll('${price}', priceFormatted)
      .replaceAll('${balance}', balFormatted)
      .replaceAll('{price}', priceFormatted)
      .replaceAll('{balance}', balFormatted);
  } else {
    rendered = rendered
      .replaceAll('{price}', priceNumeric)
      .replaceAll('{balance}', balNumeric);
  }

  return rendered;
}

export function packRowsByWidth<T>(
  items: ReadonlyArray<T>,
  getWidth: (item: T) => 'full' | 'half'
): T[][] {
  const rows: T[][] = [];
  let pendingHalf: T | null = null;
  for (const item of items) {
    if (getWidth(item) === 'full') {
      if (pendingHalf !== null) {
        rows.push([pendingHalf]);
        pendingHalf = null;
      }
      rows.push([item]);
    } else if (pendingHalf !== null) {
      rows.push([pendingHalf, item]);
      pendingHalf = null;
    } else {
      pendingHalf = item;
    }
  }
  if (pendingHalf !== null) rows.push([pendingHalf]);
  return rows;
}
