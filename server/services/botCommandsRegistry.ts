export type BotCommandActionType = 'builtin' | 'category' | 'service' | 'provider' | 'text';
export type BotCommandScope = 'public' | 'admin';

export interface BotCommandRecord {
  id: number;
  command: string; // normalized without leading slash, e.g. 'start'
  description: string; // Telegram Menu description
  action_type: BotCommandActionType;
  action_value: string;
  reply_message?: string | null;
  scope: BotCommandScope;
  sort_order: number;
  is_active: boolean;
  is_system: boolean;
  created_at: string;
}

export interface DefaultBotCommandSeed {
  command: string;
  description: string;
  action_type: BotCommandActionType;
  action_value: string;
  reply_message: string | null;
  scope: BotCommandScope;
  sort_order: number;
  is_active: boolean;
  is_system: boolean;
}

export const DEFAULT_BOT_COMMANDS: DefaultBotCommandSeed[] = [
  {
    command: 'start',
    description: 'تشغيل البوت وعرض القائمة الرئيسية',
    action_type: 'builtin',
    action_value: 'main_menu',
    reply_message: null,
    scope: 'public',
    sort_order: 10,
    is_active: true,
    is_system: true,
  },
  {
    command: 'services',
    description: 'تصفح جميع الأقسام وخدمات الأرقام والسوشيال',
    action_type: 'builtin',
    action_value: 'categories_menu',
    reply_message: null,
    scope: 'public',
    sort_order: 20,
    is_active: true,
    is_system: true,
  },
  {
    command: 'buy',
    description: 'شراء رقم سريع عبر الأمر (/buy service_id country_id)',
    action_type: 'builtin',
    action_value: 'quick_buy',
    reply_message: null,
    scope: 'public',
    sort_order: 30,
    is_active: true,
    is_system: true,
  },
  {
    command: 'orders',
    description: 'عرض سجل طلباتك وحالة الأرقام والأكواد',
    action_type: 'builtin',
    action_value: 'my_orders',
    reply_message: null,
    scope: 'public',
    sort_order: 40,
    is_active: true,
    is_system: true,
  },
  {
    command: 'wallet',
    description: 'ملف الحساب ورصيد المحفظة المتوفر',
    action_type: 'builtin',
    action_value: 'my_profile',
    reply_message: null,
    scope: 'public',
    sort_order: 50,
    is_active: true,
    is_system: true,
  },
  {
    command: 'deposit',
    description: 'شحن رصيد المحفظة وطرق التحويل',
    action_type: 'builtin',
    action_value: 'deposit_menu',
    reply_message: null,
    scope: 'public',
    sort_order: 60,
    is_active: true,
    is_system: true,
  },
  {
    command: 'providers',
    description: 'استعراض المواقع والمزودين المرتبطين عبر API',
    action_type: 'builtin',
    action_value: 'all_api_providers',
    reply_message: null,
    scope: 'public',
    sort_order: 70,
    is_active: true,
    is_system: true,
  },
  {
    command: 'referral',
    description: 'رابط الدعوة ومكافآت الأصدقاء',
    action_type: 'builtin',
    action_value: 'my_referral',
    reply_message: null,
    scope: 'public',
    sort_order: 80,
    is_active: true,
    is_system: true,
  },
  {
    command: 'support',
    description: 'التواصل مع الدعم الفني وخدمة العملاء',
    action_type: 'builtin',
    action_value: 'contact_support',
    reply_message: null,
    scope: 'public',
    sort_order: 90,
    is_active: true,
    is_system: true,
  },
  {
    command: 'help',
    description: 'دليل استخدام البوت وجميع الأوامر المتاحة',
    action_type: 'builtin',
    action_value: 'help_menu',
    reply_message: null,
    scope: 'public',
    sort_order: 100,
    is_active: true,
    is_system: true,
  },
  {
    command: 'cancel',
    description: 'إلغاء العملية الجارية والعودة للبداية',
    action_type: 'builtin',
    action_value: 'cancel_action',
    reply_message: null,
    scope: 'public',
    sort_order: 110,
    is_active: true,
    is_system: true,
  },
  {
    command: 'currency',
    description: 'اختيار عملة العرض في البوت (دولار / ريال / عملات أخرى)',
    action_type: 'builtin',
    action_value: 'currency_menu',
    reply_message: null,
    scope: 'public',
    sort_order: 115,
    is_active: true,
    is_system: true,
  },
  {
    command: 'admin',
    description: 'لوحة تحكم الإدارة داخل البوت (للمشرف فقط)',
    action_type: 'builtin',
    action_value: 'admin_panel',
    reply_message: null,
    scope: 'admin',
    sort_order: 120,
    is_active: true,
    is_system: true,
  },
];

export const BUILTIN_COMMAND_ACTIONS: Array<{ value: string; label: string }> = [
  { value: 'main_menu', label: 'القائمة الرئيسية (/start)' },
  { value: 'categories_menu', label: 'قائمة الأقسام والخدمات (/services)' },
  { value: 'quick_buy', label: 'شراء رقم سريع (/buy service country)' },
  { value: 'my_orders', label: 'سجل طلباتي (/orders)' },
  { value: 'my_profile', label: 'ملف الحساب والمحفظة (/wallet)' },
  { value: 'deposit_menu', label: 'بوابة شحن الرصيد (/deposit)' },
  { value: 'all_api_providers', label: 'جميع مزودي الـ API (/providers)' },
  { value: 'my_referral', label: 'رابط الإحالة والمكافآت (/referral)' },
  { value: 'currency_menu', label: 'تغيير العملة (/currency)' },
  { value: 'contact_support', label: 'الدعم الفني (/support)' },
  { value: 'help_menu', label: 'دليل الأوامر والمساعدة (/help)' },
  { value: 'cancel_action', label: 'إلغاء العملية الجارية (/cancel)' },
  { value: 'admin_panel', label: 'لوحة تحكم الأدمن (/admin)' },
];

export function normalizeCommandName(raw: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^\/+/, '')
    .split(/\s+/)[0]
    .split('@')[0]
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');
  return cleaned.slice(0, 32);
}

export interface NormalizedBotCommandInput {
  command: string;
  description: string;
  action_type: BotCommandActionType;
  action_value: string;
  reply_message: string | null;
  scope: BotCommandScope;
  is_active: boolean;
}

export function validateBotCommandInput(input: {
  command?: unknown;
  description?: unknown;
  action_type?: unknown;
  action_value?: unknown;
  reply_message?: unknown;
  scope?: unknown;
  is_active?: unknown;
}): { ok: boolean; normalized?: NormalizedBotCommandInput; error?: string } {
  const command = normalizeCommandName(String(input.command ?? ''));
  if (!command || !/^[a-z][a-z0-9_]{0,31}$/.test(command)) {
    return {
      ok: false,
      error: 'اسم الأمر غير صالح. يجب أن يبدأ بحرف إنجليزي ويحتوي على أحرف إنجليزية صغيرة أو أرقام أو _ (مثال: whatsapp).',
    };
  }

  const description = String(input.description ?? '').trim();
  if (description.length < 3 || description.length > 256) {
    return {
      ok: false,
      error: 'وصف الأمر يجب أن يكون بين 3 و 256 حرفاً (يظهر في قائمة أوامر تليجرام).',
    };
  }

  const allowedTypes: BotCommandActionType[] = [
    'builtin',
    'category',
    'service',
    'provider',
    'text',
  ];
  const rawType = String(input.action_type ?? 'text') as BotCommandActionType;
  const action_type: BotCommandActionType = allowedTypes.includes(rawType) ? rawType : 'text';

  let action_value = String(input.action_value ?? '').trim();
  const replyRaw =
    typeof input.reply_message === 'string' ? input.reply_message.trim() : '';

  if (action_type === 'text') {
    if (!replyRaw) {
      return { ok: false, error: 'يرجى كتابة نص الرد الذي سيرسله البوت عند تنفيذ هذا الأمر.' };
    }
    action_value = action_value || `cmd_${command}`;
  } else if (!action_value) {
    return { ok: false, error: 'يرجى تحديد الوجهة المرتبطة بهذا الأمر.' };
  }

  if (replyRaw.length > 2000) {
    return { ok: false, error: 'رسالة الرد المخصصة طويلة جداً (الحد الأقصى 2000 حرف).' };
  }

  const scope: BotCommandScope = input.scope === 'admin' ? 'admin' : 'public';
  const is_active = input.is_active === undefined ? true : Boolean(input.is_active);

  return {
    ok: true,
    normalized: {
      command,
      description,
      action_type,
      action_value,
      reply_message: replyRaw || null,
      scope,
      is_active,
    },
  };
}

export function buildTelegramSetMyCommandsPayload(commands: BotCommandRecord[]): {
  commands: Array<{ command: string; description: string }>;
} {
  const activePublic = commands
    .filter((c) => c.is_active && c.scope === 'public')
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id)
    .slice(0, 100);

  return {
    commands: activePublic.map((c) => ({
      command: normalizeCommandName(c.command),
      description: c.description.trim().slice(0, 256),
    })),
  };
}

export function resolveIncomingBotCommand(
  rawText: string,
  commands: BotCommandRecord[]
): {
  isSlashCommand: boolean;
  commandName: string;
  argsText: string;
  matched?: BotCommandRecord;
  isDisabled?: boolean;
} {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed.startsWith('/')) {
    return { isSlashCommand: false, commandName: '', argsText: '' };
  }

  const firstSpaceIdx = trimmed.search(/\s/);
  const head = firstSpaceIdx === -1 ? trimmed : trimmed.slice(0, firstSpaceIdx);
  const argsText = firstSpaceIdx === -1 ? '' : trimmed.slice(firstSpaceIdx + 1).trim();
  const commandName = normalizeCommandName(head);

  if (!commandName) {
    return { isSlashCommand: false, commandName: '', argsText: '' };
  }

  const found = commands.find((c) => normalizeCommandName(c.command) === commandName);
  if (!found) {
    return { isSlashCommand: true, commandName, argsText };
  }
  if (!found.is_active) {
    return { isSlashCommand: true, commandName, argsText, matched: found, isDisabled: true };
  }
  return { isSlashCommand: true, commandName, argsText, matched: found, isDisabled: false };
}
