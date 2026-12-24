import {
  DEFAULT_SUBMENU_PROMPT,
  renderReplyTemplate,
} from '../../shared/botMenuTemplates.ts';
import type { CurrencyConfig } from '../../shared/currencies.ts';

export type BotButtonTargetType =
  | 'submenu'
  | 'builtin'
  | 'service'
  | 'category'
  | 'provider'
  | 'url'
  | 'text';

export type BotButtonRowWidth = 'full' | 'half';
export type TelegramButtonStyle = 'success' | 'primary' | 'danger';
export type BotButtonStyle = 'default' | TelegramButtonStyle;

export interface BotMenuButtonRecord {
  id: number;
  label: string;
  target_type: BotButtonTargetType;
  target_value: string;
  reply_message?: string | null;
  parent_button_id?: number | null;
  row_width: BotButtonRowWidth;
  button_style?: BotButtonStyle;
  sort_order: number;
  is_active: boolean;
  is_system: boolean;
  created_at: string;
}

export interface TelegramInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
  style?: TelegramButtonStyle;
}

export interface BotButtonPreviewRow {
  buttons: BotMenuButtonRecord[];
}

export const BUILTIN_BUTTON_ACTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: 'categories_menu', label: 'تصفح الأقسام والخدمات' },
  { value: 'herosms_apps_p_0', label: 'جميع برمجيات الأرقام الفورية' },
  { value: 'jap_cats_p_0', label: 'جميع خدمات السوشيال ميديا' },
  { value: 'mp_sms_grizzlysms_p_0', label: 'برمجيات الأرقام الفورية (باقة 2)' },
  { value: 'mp_sms_smspool_p_0', label: 'برمجيات الأرقام الفورية (باقة 3)' },
  { value: 'mp_smm_smmkings_cats_p_0', label: 'خدمات السوشيال ميديا (باقة 2)' },
  { value: 'all_api_providers', label: 'جميع الأقسام والخدمات المباشرة' },
  { value: 'deposit_menu', label: 'شحن الرصيد' },
  { value: 'my_profile', label: 'حسابي ومحفظتي' },
  { value: 'my_orders', label: 'طلباتي الأخيرة' },
  { value: 'my_referral', label: 'رابط الإحالة والأرباح' },
  { value: 'currency_menu', label: 'تغيير العملة' },
  { value: 'stars_menu', label: '⭐ نجوم تيليجرام (Telegram Stars)' },
  { value: 'contact_support', label: 'الدعم الفني والاستفسارات' },
];

export const DEFAULT_BOT_MENU_BUTTONS: ReadonlyArray<
  Omit<BotMenuButtonRecord, 'id' | 'created_at'>
> = [
  {
    label: '🛍️ تصفح الأقسام والخدمات',
    target_type: 'builtin',
    target_value: 'categories_menu',
    parent_button_id: null,
    row_width: 'full',
    button_style: 'success',
    sort_order: 10,
    is_active: false,
    is_system: true,
  },
  {
    label: '📱 جميع برمجيات الأرقام الفورية',
    target_type: 'builtin',
    target_value: 'herosms_apps_p_0',
    parent_button_id: null,
    row_width: 'half',
    button_style: 'success',
    sort_order: 20,
    is_active: true,
    is_system: true,
  },
  {
    label: '🚀 جميع خدمات السوشيال ميديا',
    target_type: 'builtin',
    target_value: 'jap_cats_p_0',
    parent_button_id: null,
    row_width: 'half',
    button_style: 'success',
    sort_order: 30,
    is_active: true,
    is_system: true,
  },
  {
    label: '📲 برمجيات الأرقام (باقة 2)',
    target_type: 'builtin',
    target_value: 'mp_sms_grizzlysms_p_0',
    parent_button_id: null,
    row_width: 'half',
    button_style: 'success',
    sort_order: 32,
    is_active: true,
    is_system: true,
  },
  {
    label: '🛡️ برمجيات الأرقام (باقة 3)',
    target_type: 'builtin',
    target_value: 'mp_sms_smspool_p_0',
    parent_button_id: null,
    row_width: 'half',
    button_style: 'success',
    sort_order: 34,
    is_active: true,
    is_system: true,
  },
  {
    label: '👑 خدمات السوشيال (باقة 2)',
    target_type: 'builtin',
    target_value: 'mp_smm_smmkings_cats_p_0',
    parent_button_id: null,
    row_width: 'full',
    button_style: 'success',
    sort_order: 36,
    is_active: true,
    is_system: true,
  },
  {
    label: '🌐 جميع الأقسام والخدمات المباشرة',
    target_type: 'builtin',
    target_value: 'all_api_providers',
    parent_button_id: null,
    row_width: 'full',
    button_style: 'primary',
    sort_order: 40,
    is_active: true,
    is_system: true,
  },
  {
    label: '⭐ نجوم تيليجرام',
    target_type: 'builtin',
    target_value: 'stars_menu',
    parent_button_id: null,
    row_width: 'full',
    button_style: 'primary',
    sort_order: 45,
    is_active: true,
    is_system: true,
  },
  {
    label: '💳 شحن الرصيد',
    target_type: 'builtin',
    target_value: 'deposit_menu',
    parent_button_id: null,
    row_width: 'half',
    button_style: 'success',
    sort_order: 50,
    is_active: true,
    is_system: true,
  },
  {
    label: '👤 حسابي ومحفظتي',
    target_type: 'builtin',
    target_value: 'my_profile',
    parent_button_id: null,
    row_width: 'half',
    button_style: 'success',
    sort_order: 60,
    is_active: true,
    is_system: true,
  },
  {
    label: '📦 طلباتي',
    target_type: 'builtin',
    target_value: 'my_orders',
    parent_button_id: null,
    row_width: 'half',
    button_style: 'success',
    sort_order: 70,
    is_active: true,
    is_system: true,
  },
  {
    label: '👥 رابط الإحالة والأرباح',
    target_type: 'builtin',
    target_value: 'my_referral',
    parent_button_id: null,
    row_width: 'half',
    button_style: 'success',
    sort_order: 80,
    is_active: true,
    is_system: true,
  },
  {
    label: '💬 الاستفسارات والدعم الفني',
    target_type: 'builtin',
    target_value: 'contact_support',
    parent_button_id: null,
    row_width: 'full',
    button_style: 'primary',
    sort_order: 90,
    is_active: true,
    is_system: true,
  },
];

const VALID_TARGET_TYPES = new Set<BotButtonTargetType>([
  'submenu',
  'builtin',
  'service',
  'category',
  'provider',
  'url',
  'text',
]);

const VALID_BUILTIN_VALUES = new Set(BUILTIN_BUTTON_ACTIONS.map((a) => a.value));

export { DEFAULT_SUBMENU_PROMPT };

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

const VALID_BUTTON_STYLES = new Set<BotButtonStyle>([
  'default',
  'success',
  'primary',
  'danger',
]);

export function normalizeBotButtonStyle(raw: unknown): BotButtonStyle | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().toLowerCase() as BotButtonStyle;
  return VALID_BUTTON_STYLES.has(clean) ? clean : undefined;
}

export function inferDefaultButtonStyle(
  btn: Pick<BotMenuButtonRecord, 'target_type' | 'target_value' | 'label' | 'button_style'>
): TelegramButtonStyle | undefined {
  if (btn.button_style === 'default') return undefined;
  if (
    btn.button_style === 'success' ||
    btn.button_style === 'primary' ||
    btn.button_style === 'danger'
  ) {
    return btn.button_style;
  }
  const label = (btn.label || '').trim();
  if (
    btn.target_type === 'builtin' &&
    (btn.target_value === 'contact_support' ||
      btn.target_value === 'all_api_providers' ||
      btn.target_value === 'admin_panel')
  ) {
    return 'primary';
  }
  if (
    label.includes('المزيد') ||
    label.includes('الاعدادات') ||
    label.includes('الإعدادات') ||
    label.includes('الدعم')
  ) {
    return 'primary';
  }
  if (
    label.includes('إلغاء') ||
    label.includes('الغاء') ||
    label.includes('رجوع') ||
    label.includes('العودة') ||
    label.includes('حذف')
  ) {
    return 'danger';
  }
  return 'success';
}

export interface ValidateBotButtonResult {
  ok: boolean;
  error?: string;
  normalized?: {
    label: string;
    target_type: BotButtonTargetType;
    target_value: string;
    reply_message: string | null;
    parent_button_id: number | null;
    row_width: BotButtonRowWidth;
    button_style?: BotButtonStyle;
    is_active: boolean;
  };
}

export function validateBotButtonInput(input: {
  label?: unknown;
  target_type?: unknown;
  target_value?: unknown;
  reply_message?: unknown;
  parent_button_id?: unknown;
  row_width?: unknown;
  button_style?: unknown;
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

  let parentButtonId: number | null = null;
  if (
    input.parent_button_id !== undefined &&
    input.parent_button_id !== null &&
    String(input.parent_button_id).trim() !== ''
  ) {
    const parsedParent = Number(input.parent_button_id);
    if (!Number.isInteger(parsedParent) || parsedParent <= 0) {
      return {
        ok: false,
        error: 'معرّف الزر الأب غير صالح.',
      };
    }
    parentButtonId = parsedParent;
  }

  let targetValue = String(input.target_value ?? '').trim();
  if (rawType === 'submenu') {
    if (!targetValue) {
      const replyFallback =
        input.reply_message !== null && input.reply_message !== undefined
          ? String(input.reply_message).trim()
          : '';
      targetValue = replyFallback || DEFAULT_SUBMENU_PROMPT;
    }
    if (targetValue.length > 1500) {
      return {
        ok: false,
        error: 'نص رسالة القائمة الفرعية طويل جداً (الحد الأقصى 1500 حرف).',
      };
    }
  } else if (!targetValue) {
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
  const explicitStyle = normalizeBotButtonStyle(input.button_style);

  return {
    ok: true,
    normalized: {
      label,
      target_type: rawType,
      target_value:
        rawType === 'service' || rawType === 'category'
          ? String(Number.parseInt(targetValue, 10))
          : targetValue,
      reply_message: rawReply || (rawType === 'submenu' ? targetValue : null),
      parent_button_id: parentButtonId,
      row_width: rowWidth,
      ...(explicitStyle ? { button_style: explicitStyle } : {}),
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
  accountId?: number | string;
  telegramId?: number | string;
  adminId?: number | string;
  currency?: CurrencyConfig;
}

/**
 * Renders a custom service/button reply message template with safe variable interpolation.
 */
export function renderServiceReplyMessage(
  template: string | null | undefined,
  vars: ServiceReplyTemplateVars
): string | null {
  return renderReplyTemplate(template, vars, 0);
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
  const validButtonIds = new Set(ordered.map((b) => b.id));
  const seenTargets = new Set<string>();
  const duplicateIds: number[] = [];
  const orphanIds: number[] = [];
  const keptButtons: BotMenuButtonRecord[] = [];

  for (const btn of ordered) {
    if (
      btn.parent_button_id != null &&
      (!validButtonIds.has(btn.parent_button_id) || btn.parent_button_id === btn.id)
    ) {
      orphanIds.push(btn.id);
      continue;
    }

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

    const parentScope = btn.parent_button_id ?? 0;
    const key =
      btn.target_type === 'submenu'
        ? `parent:${parentScope}:submenu:${btn.label.trim().toLowerCase()}`
        : btn.target_type === 'text'
          ? `parent:${parentScope}:text:${btn.label.trim().toLowerCase()}:${btn.target_value.trim().toLowerCase()}`
          : `parent:${parentScope}:${btn.target_type}:${btn.target_value.trim().toLowerCase()}`;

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
  const style = inferDefaultButtonStyle(btn);
  const withStyle = (payload: TelegramInlineButton): TelegramInlineButton =>
    style ? { ...payload, style } : payload;

  if (btn.target_type === 'submenu') {
    return withStyle({ text, callback_data: `submenu_btn_${btn.id}` });
  }
  if (btn.target_type === 'url') {
    if (!isValidExternalButtonUrl(btn.target_value)) return null;
    return withStyle({ text, url: btn.target_value });
  }
  if (btn.target_type === 'service') {
    return withStyle({ text, callback_data: `svc_${btn.target_value}` });
  }
  if (btn.target_type === 'category') {
    return withStyle({ text, callback_data: `cat_${btn.target_value}` });
  }
  if (btn.target_type === 'provider') {
    if (btn.target_value === 'herosms') {
      return withStyle({ text, callback_data: 'herosms_apps_p_0' });
    }
    if (btn.target_value === 'jap') {
      return withStyle({ text, callback_data: 'jap_cats_p_0' });
    }
    if (
      btn.target_value === 'grizzlysms' ||
      btn.target_value === 'smspool' ||
      btn.target_value === 'fivesim' ||
      btn.target_value === 'vaksms'
    ) {
      return withStyle({ text, callback_data: `mp_sms_${btn.target_value}_p_0` });
    }
    if (
      btn.target_value === 'smmkings' ||
      btn.target_value === 'bulkfollows' ||
      btn.target_value === 'peakerr'
    ) {
      return withStyle({ text, callback_data: `mp_smm_${btn.target_value}_cats_p_0` });
    }
    return withStyle({ text, callback_data: `prov_open_${btn.target_value}` });
  }
  if (btn.target_type === 'text') {
    return withStyle({ text, callback_data: `custom_btn_${btn.id}` });
  }
  return withStyle({ text, callback_data: btn.target_value });
}

/**
 * Packs active buttons into Telegram keyboard rows respecting sort_order, parent_button_id scope, and full/half width.
 */
export function packBotButtonRows(
  buttons: BotMenuButtonRecord[],
  opts?: { showHero?: boolean; showJap?: boolean; parentButtonId?: number | null; isAdmin?: boolean }
): BotMenuButtonRecord[][] {
  const showHero = opts?.showHero ?? true;
  const showJap = opts?.showJap ?? true;
  const targetParent = opts?.parentButtonId ?? null;
  const isAdmin = opts?.isAdmin ?? false;

  const visible = [...buttons]
    .filter((b) => {
      if (!b.is_active) return false;
      if ((b.parent_button_id ?? null) !== targetParent) return false;
      // Hide categories and category-menu buttons from non-admin Telegram users
      if (!isAdmin) {
        if (b.target_type === 'category') return false;
        if (b.target_type === 'builtin' && b.target_value.trim() === 'categories_menu') {
          return false;
        }
      }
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
 * Builds the final Telegram inline_keyboard array for /start and main_menu (top-level buttons only).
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
    adminStyle?: BotButtonStyle;
    showAdminButton?: boolean;
  }
): TelegramInlineButton[][] {
  const packed = packBotButtonRows(buttons, {
    showHero: opts.showHero,
    showJap: opts.showJap,
    parentButtonId: null,
    isAdmin: opts.isAdmin,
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
    const resolvedAdminStyle: TelegramButtonStyle | undefined =
      opts.adminStyle === 'default'
        ? undefined
        : opts.adminStyle ?? 'primary';
    kb.push([
      {
        text: opts.adminLabel?.trim() || '⚙️ لوحة تحكم الإدارة (Admin)',
        callback_data: 'admin_dashboard',
        ...(resolvedAdminStyle ? { style: resolvedAdminStyle } : {}),
      },
    ]);
  }

  return kb;
}

/**
 * Builds the Telegram inline_keyboard array for any nested submenu button screen.
 */
export function buildTelegramSubmenuKeyboard(
  buttons: BotMenuButtonRecord[],
  parentButton: Pick<BotMenuButtonRecord, 'id' | 'parent_button_id'>,
  opts?: {
    isAdmin?: boolean;
    showHero?: boolean;
    showJap?: boolean;
    heroLabel?: string;
    japLabel?: string;
    backLabel?: string;
    parentParentLabel?: string;
    mainMenuLabel?: string;
    backStyle?: BotButtonStyle;
  }
): TelegramInlineButton[][] {
  const packed = packBotButtonRows(buttons, {
    isAdmin: opts?.isAdmin ?? false,
    showHero: opts?.showHero,
    showJap: opts?.showJap,
    parentButtonId: parentButton.id,
  });

  const kb: TelegramInlineButton[][] = [];
  for (const row of packed) {
    const resolvedRow = row
      .map((btn) =>
        resolveTelegramInlineButton(btn, {
          heroLabel: opts?.heroLabel,
          japLabel: opts?.japLabel,
        })
      )
      .filter((b): b is TelegramInlineButton => b !== null);
    if (resolvedRow.length > 0) {
      kb.push(resolvedRow);
    }
  }

  const resolvedBackStyle: TelegramButtonStyle | undefined =
    opts?.backStyle === 'default' ? undefined : opts?.backStyle ?? 'danger';
  const backStyleObj = resolvedBackStyle ? { style: resolvedBackStyle } : {};

  if (parentButton.parent_button_id != null) {
    const contextualLabel = opts?.parentParentLabel?.trim()
      ? `⬅️ رجوع إلى ${opts.parentParentLabel.trim().slice(0, 24)}`
      : opts?.backLabel?.trim() || '⬅️ رجوع';
    kb.push([
      {
        text: contextualLabel,
        callback_data: `submenu_btn_${parentButton.parent_button_id}`,
        ...backStyleObj,
      },
      {
        text: opts?.mainMenuLabel?.trim() || '🏠 القائمة الرئيسية',
        callback_data: 'main_menu',
        ...backStyleObj,
      },
    ]);
  } else {
    kb.push([
      {
        text: opts?.backLabel?.trim() || '⬅️ رجوع',
        callback_data: 'main_menu',
        ...backStyleObj,
      },
    ]);
  }

  return kb;
}

