import {
  normalizeBotButtonStyle,
  type BotButtonStyle,
  type TelegramButtonStyle,
} from './botMenuBuilder.ts';

export type SmsOrderDefaultButtonKey =
  | 'check_code'
  | 'swap_number'
  | 'cancel_order'
  | 'copy_number'
  | 'back_home';

export type NavDefaultButtonKey = 'back_main' | 'back_categories' | 'admin_panel';

export interface DefaultSystemButtonItem<K extends string = string> {
  key: K;
  label: string;
  defaultLabel: string;
  description: string;
  is_active: boolean;
  button_style?: BotButtonStyle;
}

export interface DefaultSystemButtonsConfig {
  smsOrderButtons: DefaultSystemButtonItem<SmsOrderDefaultButtonKey>[];
  navButtons: DefaultSystemButtonItem<NavDefaultButtonKey>[];
}

export const DEFAULT_SMS_ORDER_BUTTONS: ReadonlyArray<
  DefaultSystemButtonItem<SmsOrderDefaultButtonKey>
> = [
  {
    key: 'check_code',
    label: '📩 استلام الكود',
    defaultLabel: '📩 استلام الكود',
    description: 'فحص وصول كود التفعيل (OTP) للرقم المشتَرى',
    is_active: true,
    button_style: 'success',
  },
  {
    key: 'swap_number',
    label: '🔄 تغيير الرقم',
    defaultLabel: '🔄 تغيير الرقم',
    description: 'استبدال الرقم يدوياً برقم جديد نظيف مجاناً',
    is_active: true,
    button_style: 'primary',
  },
  {
    key: 'cancel_order',
    label: '❌ الغاء شراء الرقم',
    defaultLabel: '❌ الغاء شراء الرقم',
    description: 'إلغاء الطلب فوراً واسترداد 100% من الرصيد للمحفظة',
    is_active: true,
    button_style: 'danger',
  },
  {
    key: 'copy_number',
    label: '📋 نسخ الرقم',
    defaultLabel: '📋 نسخ الرقم',
    description: 'عرض ونسخ رقم الهاتف سريعاً داخل المحادثة',
    is_active: true,
    button_style: 'success',
  },
  {
    key: 'back_home',
    label: '🔙 رجوع',
    defaultLabel: '🔙 رجوع',
    description: 'العودة إلى القائمة الرئيسية للبوت',
    is_active: true,
    button_style: 'danger',
  },
];

export const DEFAULT_NAV_BUTTONS: ReadonlyArray<DefaultSystemButtonItem<NavDefaultButtonKey>> = [
  {
    key: 'back_main',
    label: '🔙 العودة للقائمة الرئيسية',
    defaultLabel: '🔙 العودة للقائمة الرئيسية',
    description: 'زر الرجوع الافتراضي في جميع القوائم الفرعية',
    is_active: true,
    button_style: 'danger',
  },
  {
    key: 'back_categories',
    label: '🔙 العودة للأقسام',
    defaultLabel: '🔙 العودة للأقسام',
    description: 'زر الرجوع من داخل الخدمات إلى قائمة الأقسام',
    is_active: true,
    button_style: 'danger',
  },
  {
    key: 'admin_panel',
    label: '⚙️ لوحة تحكم الإدارة (Admin)',
    defaultLabel: '⚙️ لوحة تحكم الإدارة (Admin)',
    description: 'زر دخول الأدمن الظاهر أسفل القائمة الرئيسية للمشرف',
    is_active: true,
    button_style: 'primary',
  },
];

export function createDefaultSystemButtonsConfig(): DefaultSystemButtonsConfig {
  return {
    smsOrderButtons: DEFAULT_SMS_ORDER_BUTTONS.map((item) => ({ ...item })),
    navButtons: DEFAULT_NAV_BUTTONS.map((item) => ({ ...item })),
  };
}

export function normalizeDefaultSystemButtonsConfig(raw: unknown): DefaultSystemButtonsConfig {
  const base = createDefaultSystemButtonsConfig();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  const sanitizeList = <K extends string>(
    defaults: DefaultSystemButtonItem<K>[],
    incoming: unknown
  ): DefaultSystemButtonItem<K>[] => {
    if (!Array.isArray(incoming)) return defaults;
    const byKey = new Map<string, Record<string, unknown>>();
    for (const item of incoming) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).key === 'string') {
        byKey.set(String((item as Record<string, unknown>).key), item as Record<string, unknown>);
      }
    }
    return defaults.map((defItem) => {
      const override = byKey.get(defItem.key);
      if (!override) return defItem;
      const cleanLabel =
        typeof override.label === 'string' && override.label.trim()
          ? override.label.trim().slice(0, 64)
          : defItem.label;
      const cleanStyle = normalizeBotButtonStyle(override.button_style) ?? defItem.button_style;
      return {
        ...defItem,
        label: cleanLabel,
        is_active: override.is_active !== undefined ? Boolean(override.is_active) : defItem.is_active,
        ...(cleanStyle ? { button_style: cleanStyle } : {}),
      };
    });
  };

  return {
    smsOrderButtons: sanitizeList(base.smsOrderButtons, obj.smsOrderButtons),
    navButtons: sanitizeList(base.navButtons, obj.navButtons),
  };
}

export function validateDefaultSystemButtonPatch(input: {
  label?: unknown;
  is_active?: unknown;
  button_style?: unknown;
}): {
  ok: boolean;
  label?: string;
  is_active?: boolean;
  button_style?: BotButtonStyle;
  error?: string;
} {
  let cleanLabel: string | undefined;
  if (input.label !== undefined) {
    cleanLabel = String(input.label ?? '').trim();
    if (!cleanLabel || cleanLabel.length > 64) {
      return {
        ok: false,
        error: 'اسم الزر الافتراضي يجب أن يكون بين 1 و 64 حرفاً.',
      };
    }
  }

  let cleanActive: boolean | undefined;
  if (input.is_active !== undefined) {
    cleanActive = Boolean(input.is_active);
  }

  const cleanStyle = normalizeBotButtonStyle(input.button_style);

  if (cleanLabel === undefined && cleanActive === undefined && cleanStyle === undefined) {
    return { ok: false, error: 'لم يتم إرسال أي تعديلات لتحديث الزر.' };
  }

  return {
    ok: true,
    label: cleanLabel,
    is_active: cleanActive,
    ...(cleanStyle ? { button_style: cleanStyle } : {}),
  };
}

export function buildSmsOrderActionRows(
  orderId: number,
  items?: ReadonlyArray<DefaultSystemButtonItem<SmsOrderDefaultButtonKey>>
): Array<Array<{ text: string; callback_data: string; style?: TelegramButtonStyle }>> {
  const source = items && items.length > 0 ? items : DEFAULT_SMS_ORDER_BUTTONS;
  const callbackMap: Record<SmsOrderDefaultButtonKey, string> = {
    check_code: `chk_sms_${orderId}`,
    swap_number: `swap_sms_${orderId}`,
    cancel_order: `cncl_sms_${orderId}`,
    copy_number: `copy_sms_${orderId}`,
    back_home: 'main_menu',
  };
  const fallbackStyleMap: Record<SmsOrderDefaultButtonKey, TelegramButtonStyle> = {
    check_code: 'success',
    copy_number: 'success',
    swap_number: 'primary',
    cancel_order: 'danger',
    back_home: 'danger',
  };

  return source
    .filter((btn) => btn.is_active)
    .map((btn) => {
      const style: TelegramButtonStyle | undefined =
        btn.button_style === 'default'
          ? undefined
          : btn.button_style ?? fallbackStyleMap[btn.key];
      return [
        {
          text: btn.label.trim() || btn.defaultLabel,
          callback_data: callbackMap[btn.key],
          ...(style ? { style } : {}),
        },
      ];
    });
}
