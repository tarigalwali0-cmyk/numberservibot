export type BotButtonTargetType =
  | 'builtin'
  | 'service'
  | 'category'
  | 'provider'
  | 'url'
  | 'text';

export type BotButtonRowWidth = 'full' | 'half';

export interface BotMenuButtonRecord {
  id: number;
  label: string;
  target_type: BotButtonTargetType;
  target_value: string;
  reply_message?: string | null;
  row_width: BotButtonRowWidth;
  sort_order: number;
  is_active: boolean;
  is_system: boolean;
  created_at: string;
}

export interface TelegramInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface BotButtonPreviewRow {
  buttons: BotMenuButtonRecord[];
}

export const BUILTIN_BUTTON_ACTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: 'categories_menu', label: 'تصفح الأقسام والخدمات' },
  { value: 'herosms_apps_p_0', label: 'جميع برمجيات Hero-SMS' },
  { value: 'jap_cats_p_0', label: 'جميع خدمات JustAnotherPanel (JAP)' },
  { value: 'mp_sms_grizzlysms_p_0', label: 'جميع برمجيات Grizzly SMS' },
  { value: 'mp_sms_smspool_p_0', label: 'جميع برمجيات SMSPool' },
  { value: 'mp_smm_smmkings_cats_p_0', label: 'جميع خدمات SMMKings' },
  { value: 'all_api_providers', label: 'جميع المواقع المرتبطة (API)' },
  { value: 'deposit_menu', label: 'شحن الرصيد' },
  { value: 'my_profile', label: 'حسابي ومحفظتي' },
  { value: 'my_orders', label: 'طلباتي الأخيرة' },
  { value: 'my_referral', label: 'رابط الإحالة والأرباح' },
  { value: 'contact_support', label: 'الدعم الفني والاستفسارات' },
];

export const DEFAULT_BOT_MENU_BUTTONS: ReadonlyArray<
  Omit<BotMenuButtonRecord, 'id' | 'created_at'>
> = [
  {
    label: '🛍️ تصفح الأقسام والخدمات',
    target_type: 'builtin',
    target_value: 'categories_menu',
    row_width: 'full',
    sort_order: 10,
    is_active: true,
    is_system: true,
  },
  {
    label: '📱 جميع برمجيات Hero-SMS',
    target_type: 'builtin',
    target_value: 'herosms_apps_p_0',
    row_width: 'half',
    sort_order: 20,
    is_active: true,
    is_system: true,
  },
  {
    label: '🚀 جميع خدمات JAP',
    target_type: 'builtin',
    target_value: 'jap_cats_p_0',
    row_width: 'half',
    sort_order: 30,
    is_active: true,
    is_system: true,
  },
  {
    label: '🐻 جميع برمجيات Grizzly SMS',
    target_type: 'builtin',
    target_value: 'mp_sms_grizzlysms_p_0',
    row_width: 'half',
    sort_order: 32,
    is_active: true,
    is_system: true,
  },
  {
    label: '🛡️ جميع برمجيات SMSPool',
    target_type: 'builtin',
    target_value: 'mp_sms_smspool_p_0',
    row_width: 'half',
    sort_order: 34,
    is_active: true,
    is_system: true,
  },
  {
    label: '👑 جميع خدمات SMMKings',
    target_type: 'builtin',
    target_value: 'mp_smm_smmkings_cats_p_0',
    row_width: 'full',
    sort_order: 36,
    is_active: true,
    is_system: true,
  },
  {
    label: '🌐 جميع المواقع المرتبطة (API)',
    target_type: 'builtin',
    target_value: 'all_api_providers',
    row_width: 'full',
    sort_order: 40,
    is_active: true,
    is_system: true,
  },
  {
    label: '💳 شحن الرصيد',
    target_type: 'builtin',
    target_value: 'deposit_menu',
    row_width: 'half',
    sort_order: 50,
    is_active: true,
    is_system: true,
  },
  {
    label: '👤 حسابي ومحفظتي',
    target_type: 'builtin',
    target_value: 'my_profile',
    row_width: 'half',
    sort_order: 60,
    is_active: true,
    is_system: true,
  },
  {
    label: '📦 طلباتي الأخيرة',
    target_type: 'builtin',
    target_value: 'my_orders',
    row_width: 'half',
    sort_order: 70,
    is_active: true,
    is_system: true,
  },
  {
    label: '👥 رابط الإحالة والأرباح',
    target_type: 'builtin',
    target_value: 'my_referral',
    row_width: 'half',
    sort_order: 80,
    is_active: true,
    is_system: true,
  },
  {
    label: '💬 الدعم الفني والاستفسارات',
    target_type: 'builtin',
    target_value: 'contact_support',
    row_width: 'full',
    sort_order: 90,
    is_active: true,
    is_system: true,
  },
];

const VALID_TARGET_TYPES = new Set<BotButtonTargetType>([
  'builtin',
  'service',
  'category',
  'provider',
  'url',
  'text',
]);

const VALID_BUILTIN_VALUES = new Set(BUILTIN_BUTTON_ACTIONS.map((a) => a.value));

/**
 * Strictly validates that an external button URL uses http:// or https:// only.
 */
export function isValidExternalButtonUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export interface ValidateBotButtonResult {
  ok: boolean;
  error?: string;
  normalized?: {
    label: string;
    target_type: BotButtonTargetType;
    target_value: string;
    reply_message: string | null;
    row_width: BotButtonRowWidth;
    is_active: boolean;
  };
}

export function validateBotButtonInput(input: {
  label?: unknown;
  target_type?: unknown;
  target_value?: unknown;
  reply_message?: unknown;
  row_width?: unknown;
  is_active?: unknown;
}): ValidateBotButtonResult {
  const label = String(input.label ?? '').trim();
  if (!label || label.length > 64) {
    return {
      ok: false,
      error: 'يرجى إدخال اسم الزر (من 1 إلى 64 حرفاً).',
    };
  }

  const rawType = String(input.target_type ?? '').trim() as BotButtonTargetType;
  if (!VALID_TARGET_TYPES.has(rawType)) {
    return {
      ok: false,
      error: 'نوع ربط الزر غير صالح.',
    };
  }

  const targetValue = String(input.target_value ?? '').trim();
  if (!targetValue) {
    return {
      ok: false,
      error: 'يرجى تحديد الخدمة أو الوجهة المرتبطة بالزر.',
    };
  }

  if (rawType === 'builtin' && !VALID_BUILTIN_VALUES.has(targetValue)) {
    return {
      ok: false,
      error: 'الإجراء الافتراضي المحدد غير مدعوم.',
    };
  }

  if (rawType === 'service' || rawType === 'category') {
    const numId = Number.parseInt(targetValue, 10);
    if (!Number.isFinite(numId) || numId <= 0) {
      return {
        ok: false,
        error: rawType === 'service' ? 'معرّف الخدمة المرتبطة غير صالح.' : 'معرّف القسم المرتبط غير صالح.',
      };
    }
  }

  if (rawType === 'url' && !isValidExternalButtonUrl(targetValue)) {
    return {
      ok: false,
      error: 'الرابط الخارجي يجب أن يبدأ بـ https:// أو http:// بشكل صحيح.',
    };
  }

  if (rawType === 'text' && targetValue.length > 1500) {
    return {
      ok: false,
      error: 'النص المخصص للزر طويل جداً (الحد الأقصى 1500 حرف).',
    };
  }

  const rawReply =
    input.reply_message === null || input.reply_message === undefined
      ? ''
      : String(input.reply_message).trim();
  if (rawReply.length > 1500) {
    return {
      ok: false,
      error: 'رسالة الرد المخصصة للزر طويلة جداً (الحد الأقصى 1500 حرف).',
    };
  }

  const rowWidth: BotButtonRowWidth = input.row_width === 'half' ? 'half' : 'full';
  const isActive = input.is_active === undefined ? true : Boolean(input.is_active);

  return {
    ok: true,
    normalized: {
      label,
      target_type: rawType,
      target_value:
        rawType === 'service' || rawType === 'category'
          ? String(Number.parseInt(targetValue, 10))
          : targetValue,
      reply_message: rawReply || null,
      row_width: rowWidth,
      is_active: isActive,
    },
  };
}

export interface ServiceReplyTemplateVars {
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

/**
 * Renders a custom service/button reply message template with safe variable interpolation.
 */
export function renderServiceReplyMessage(
  template: string | null | undefined,
  vars: ServiceReplyTemplateVars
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
    .replaceAll('{balance}', (vars.balance ?? 0).toFixed(2))
    .replaceAll('{user_name}', vars.userName || 'العميل');
}

export interface BotButtonCleanupPlan {
  duplicateIds: number[];
  orphanIds: number[];
  keptButtons: BotMenuButtonRecord[];
}

/**
 * Identifies duplicate buttons pointing to the same target and orphaned buttons referencing
 * deleted services or categories so the admin can clean up the bot menu accurately.
 */
export function findDuplicateAndOrphanBotButtons(
  buttons: ReadonlyArray<BotMenuButtonRecord>,
  validServiceIds: ReadonlySet<number>,
  validCategoryIds: ReadonlySet<number>
): BotButtonCleanupPlan {
  const ordered = [...buttons].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const seenTargets = new Set<string>();
  const duplicateIds: number[] = [];
  const orphanIds: number[] = [];
  const keptButtons: BotMenuButtonRecord[] = [];

  for (const btn of ordered) {
    if (btn.target_type === 'service') {
      const sid = Number.parseInt(btn.target_value, 10);
      if (!Number.isFinite(sid) || !validServiceIds.has(sid)) {
        orphanIds.push(btn.id);
        continue;
      }
    }
    if (btn.target_type === 'category') {
      const cid = Number.parseInt(btn.target_value, 10);
      if (!Number.isFinite(cid) || !validCategoryIds.has(cid)) {
        orphanIds.push(btn.id);
        continue;
      }
    }

    const key =
      btn.target_type === 'text'
        ? `text:${btn.label.trim().toLowerCase()}:${btn.target_value.trim().toLowerCase()}`
        : `${btn.target_type}:${btn.target_value.trim().toLowerCase()}`;

    if (seenTargets.has(key)) {
      duplicateIds.push(btn.id);
      continue;
    }
    seenTargets.add(key);
    keptButtons.push(btn);
  }

  return { duplicateIds, orphanIds, keptButtons };
}

/**
 * Resolves a BotMenuButtonRecord into a Telegram inline keyboard button payload.
 */
export function resolveTelegramInlineButton(
  btn: BotMenuButtonRecord,
  overrides?: { heroLabel?: string; japLabel?: string }
): TelegramInlineButton | null {
  let text = btn.label.trim();
  if (btn.is_system && btn.target_type === 'builtin') {
    if (btn.target_value === 'herosms_apps_p_0' && overrides?.heroLabel?.trim()) {
      text = overrides.heroLabel.trim();
    } else if (btn.target_value === 'jap_cats_p_0' && overrides?.japLabel?.trim()) {
      text = overrides.japLabel.trim();
    }
  }

  if (btn.target_type === 'url') {
    if (!isValidExternalButtonUrl(btn.target_value)) return null;
    return { text, url: btn.target_value };
  }
  if (btn.target_type === 'service') {
    return { text, callback_data: `svc_${btn.target_value}` };
  }
  if (btn.target_type === 'category') {
    return { text, callback_data: `cat_${btn.target_value}` };
  }
  if (btn.target_type === 'provider') {
    if (btn.target_value === 'herosms') {
      return { text, callback_data: 'herosms_apps_p_0' };
    }
    if (btn.target_value === 'jap') {
      return { text, callback_data: 'jap_cats_p_0' };
    }
    if (
      btn.target_value === 'grizzlysms' ||
      btn.target_value === 'smspool' ||
      btn.target_value === 'fivesim' ||
      btn.target_value === 'vaksms'
    ) {
      return { text, callback_data: `mp_sms_${btn.target_value}_p_0` };
    }
    if (
      btn.target_value === 'smmkings' ||
      btn.target_value === 'bulkfollows' ||
      btn.target_value === 'peakerr'
    ) {
      return { text, callback_data: `mp_smm_${btn.target_value}_cats_p_0` };
    }
    return { text, callback_data: `prov_open_${btn.target_value}` };
  }
  if (btn.target_type === 'text') {
    return { text, callback_data: `custom_btn_${btn.id}` };
  }
  return { text, callback_data: btn.target_value };
}

/**
 * Packs active buttons into Telegram keyboard rows respecting sort_order and full/half width.
 */
export function packBotButtonRows(
  buttons: BotMenuButtonRecord[],
  opts?: { showHero?: boolean; showJap?: boolean }
): BotMenuButtonRecord[][] {
  const showHero = opts?.showHero ?? true;
  const showJap = opts?.showJap ?? true;

  const visible = [...buttons]
    .filter((b) => {
      if (!b.is_active) return false;
      if (b.is_system && b.target_type === 'builtin') {
        if (b.target_value === 'herosms_apps_p_0' && !showHero) return false;
        if (b.target_value === 'jap_cats_p_0' && !showJap) return false;
      }
      return true;
    })
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);

  const rows: BotMenuButtonRecord[][] = [];
  let pendingHalf: BotMenuButtonRecord | null = null;

  for (const btn of visible) {
    if (btn.row_width === 'full') {
      if (pendingHalf) {
        rows.push([pendingHalf]);
        pendingHalf = null;
      }
      rows.push([btn]);
    } else {
      if (pendingHalf) {
        rows.push([pendingHalf, btn]);
        pendingHalf = null;
      } else {
        pendingHalf = btn;
      }
    }
  }
  if (pendingHalf) {
    rows.push([pendingHalf]);
  }
  return rows;
}

/**
 * Builds the final Telegram inline_keyboard array for /start and main_menu.
 */
export function buildTelegramMainMenuKeyboard(
  buttons: BotMenuButtonRecord[],
  opts: {
    isAdmin: boolean;
    showHero?: boolean;
    showJap?: boolean;
    heroLabel?: string;
    japLabel?: string;
    adminLabel?: string;
    showAdminButton?: boolean;
  }
): TelegramInlineButton[][] {
  const packed = packBotButtonRows(buttons, {
    showHero: opts.showHero,
    showJap: opts.showJap,
  });

  const kb: TelegramInlineButton[][] = [];
  for (const row of packed) {
    const resolvedRow = row
      .map((btn) =>
        resolveTelegramInlineButton(btn, {
          heroLabel: opts.heroLabel,
          japLabel: opts.japLabel,
        })
      )
      .filter((b): b is TelegramInlineButton => b !== null);
    if (resolvedRow.length > 0) {
      kb.push(resolvedRow);
    }
  }

  if (opts.isAdmin && opts.showAdminButton !== false) {
    kb.push([
      {
        text: opts.adminLabel?.trim() || '⚙️ لوحة تحكم الإدارة (Admin)',
        callback_data: 'admin_dashboard',
      },
    ]);
  }

  return kb;
}
