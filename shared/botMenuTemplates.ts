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
  herosms_apps_p_0: 'جميع برمجيات Hero-SMS',
  jap_cats_p_0: 'جميع خدمات JAP',
  mp_sms_grizzlysms_p_0: 'جميع برمجيات Grizzly SMS',
  mp_sms_smspool_p_0: 'جميع برمجيات SMSPool',
  mp_smm_smmkings_cats_p_0: 'جميع خدمات SMMKings',
  all_api_providers: 'جميع المواقع المرتبطة (API)',
  deposit_menu: 'شحن الرصيد',
  my_profile: 'حسابي ومحفظتي',
  my_orders: 'طلباتي الأخيرة',
  my_referral: 'رابط الإحالة والأرباح',
  contact_support: 'الدعم الفني والاستفسارات',
};

export const REPLY_TEMPLATE_VARIABLES: ReadonlyArray<{ token: string; label: string }> = [
  { token: '{service_name}', label: 'اسم الخدمة' },
  { token: '{price}', label: 'السعر ($)' },
  { token: '{category_name}', label: 'اسم القسم' },
  { token: '{provider}', label: 'المزود' },
  { token: '{description}', label: 'الوصف' },
  { token: '{min}', label: 'الحد الأدنى' },
  { token: '{max}', label: 'الحد الأقصى' },
  { token: '{balance}', label: 'رصيد العميل' },
  { token: '{user_name}', label: 'اسم العميل' },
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
}

export function renderReplyTemplate(
  template: string | null | undefined,
  vars: ReplyTemplateVariables,
  defaultBalance = 0
): string | null {
  const clean = String(template ?? '').trim();
  if (!clean) return null;

  return clean
    .replaceAll('{service_name}', vars.serviceName)
    .replaceAll('{category_name}', vars.categoryName || 'عام')
    .replaceAll('{provider}', vars.providerName || 'تنفيذ مباشر')
    .replaceAll('{description}', vars.description || 'تنفيذ تلقائي وسريع')
    .replaceAll('{price}', vars.price.toFixed(2))
    .replaceAll('{min}', String(vars.minAmount ?? 1))
    .replaceAll('{max}', String(vars.maxAmount ?? 1))
    .replaceAll('{balance}', (vars.balance ?? defaultBalance).toFixed(2))
    .replaceAll('{user_name}', vars.userName || 'العميل');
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
