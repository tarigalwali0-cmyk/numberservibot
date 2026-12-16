import { formatUsdPrice } from './currencies.ts';

export type ChannelOrderStatus = 'pending' | 'processing' | 'completed' | 'cancelled';
export type ChannelServiceApiType = 'sms' | 'smm' | 'manual';
export type ChannelButtonLayout = 'row' | 'stacked';

export const CHANNEL_TEMPLATE_SETTING_KEYS = {
  channelId: 'public_channel_id',
  enabled: 'channel_broadcast_enabled',
  template: 'channel_broadcast_template',
  orderButtonEnabled: 'channel_order_button_enabled',
  orderButtonLabel: 'channel_order_button_label',
  botButtonEnabled: 'channel_bot_button_enabled',
  botButtonLabel: 'channel_bot_button_label',
  buttonLayout: 'channel_button_layout',
} as const;

export const DEFAULT_CHANNEL_ORDER_BUTTON_LABEL = '☑️ : طلب الخدمة.';
export const DEFAULT_CHANNEL_BOT_BUTTON_LABEL = '🤖 : بوت الخدمات - 🤖';

export const DEFAULT_CHANNEL_BROADCAST_TEMPLATE = [
  '🆕 - عملية رشق جديدة 🔥.',
  '--------------------------------------------------',
  '💠 - القسم: {{service_type}}',
  '✅ - النوع: {{service_name}}',
  '👑 - الخدمة: {{service_name}}',
  'abc - رقم الطلب: {{order_id}}',
  '➕ - العدد المطلوب: {{quantity}}',
  '💵 - سعر الطلب: {{price}}',
  '📌 حالة الطلب: {{status}}',
  '--------------------------------------------------',
  '👤 - العميل: {{customer_name}}',
  '🔗 - الرابط: {{button_link}}',
].join('\n');

export interface ChannelBroadcastConfig {
  publicChannelId: string;
  enabled: boolean;
  template: string;
  orderButtonEnabled: boolean;
  orderButtonLabel: string;
  botButtonEnabled: boolean;
  botButtonLabel: string;
  buttonLayout: ChannelButtonLayout;
}

export interface ChannelBroadcastVariableDef {
  key: string;
  token: string;
  label: string;
  description: string;
  sampleValue: string;
}

export const CHANNEL_BROADCAST_VARIABLES: ReadonlyArray<ChannelBroadcastVariableDef> = [
  {
    key: 'service_name',
    token: '{{service_name}}',
    label: 'اسم الخدمة',
    description: 'اسم الخدمة أو المنتج الذي تم شراؤه',
    sampleValue: 'رقم واتساب أمريكي (+1) مع كود تفعيل فوري',
  },
  {
    key: 'price',
    token: '{{price}}',
    label: 'السعر',
    description: 'سعر الطلب منسقاً بالدولار مثل $1.50',
    sampleValue: '$0.50',
  },
  {
    key: 'button_link',
    token: '{{button_link}}',
    label: 'رابط الخدمة المباشر',
    description: 'رابط عميق يفتح الخدمة مباشرة داخل البوت',
    sampleValue: 'https://t.me/numberservicbot?start=svc_1',
  },
  {
    key: 'bot_link',
    token: '{{bot_link}}',
    label: 'رابط البوت',
    description: 'الرابط الرئيسي لبوت تيليجرام',
    sampleValue: 'https://t.me/numberservicbot',
  },
  {
    key: 'service_type',
    token: '{{service_type}}',
    label: 'نوع الخدمة',
    description: 'تصنيف الخدمة (SMS / SMM / تنفيذ مباشر)',
    sampleValue: 'أرقام افتراضية (SMS)',
  },
  {
    key: 'quantity',
    token: '{{quantity}}',
    label: 'الكمية',
    description: 'الكمية المطلوبة في الطلب',
    sampleValue: '1',
  },
  {
    key: 'order_id',
    token: '{{order_id}}',
    label: 'رقم الطلب',
    description: 'المعرّف التسلسلي للطلب',
    sampleValue: '42',
  },
  {
    key: 'status',
    token: '{{status}}',
    label: 'حالة الطلب',
    description: 'الحالة الحالية للطلب بالعربية',
    sampleValue: '✅ مكتمل',
  },
  {
    key: 'provider',
    token: '{{provider}}',
    label: 'المزود',
    description: 'اسم المزود أو المنصة المنفذة',
    sampleValue: 'Hero-SMS',
  },
  {
    key: 'customer_name',
    token: '{{customer_name}}',
    label: 'اسم العميل',
    description: 'الاسم الأول للمشتري (اختياري للخصوصية)',
    sampleValue: 'أحمد محمد',
  },
  {
    key: 'date',
    token: '{{date}}',
    label: 'التاريخ والوقت',
    description: 'تاريخ وتوقيت تنفيذ العملية',
    sampleValue: '2026-12-13 15:30',
  },
];

export interface ChannelBroadcastPreset {
  id: string;
  title: string;
  subtitle: string;
  template: string;
  orderButtonLabel: string;
  botButtonLabel: string;
  buttonLayout: ChannelButtonLayout;
}

export const CHANNEL_BROADCAST_PRESETS: ReadonlyArray<ChannelBroadcastPreset> = [
  {
    id: 'official',
    title: 'الإشعار الرسمي المفصل',
    subtitle: 'يعرض رقم الطلب، نوع الخدمة، السعر، الكمية، والحالة بوضوح.',
    template: DEFAULT_CHANNEL_BROADCAST_TEMPLATE,
    orderButtonLabel: DEFAULT_CHANNEL_ORDER_BUTTON_LABEL,
    botButtonLabel: DEFAULT_CHANNEL_BOT_BUTTON_LABEL,
    buttonLayout: 'row',
  },
  {
    id: 'promo_direct',
    title: 'قالب تسويقي مع رابط مباشر',
    subtitle: 'رسالة جذابة تتضمن رابط الطلب الفوري {{button_link}} داخل النص.',
    template: [
      '🔥 *تم تنفيذ طلب جديد بنجاح!*',
      '',
      '📦 الخدمة: *{{service_name}}*',
      '💵 التكلفة: `{{price}}` • الكمية: `{{quantity}}`',
      '⚡ المزود: {{provider}} • الحالة: {{status}}',
      '',
      '👇 اطلب نفس الخدمة الآن بضغطة واحدة:',
      '{{button_link}}',
    ].join('\n'),
    orderButtonLabel: '⚡ اطلب نفس الخدمة',
    botButtonLabel: '📱 فتح البوت',
    buttonLayout: 'row',
  },
  {
    id: 'compact',
    title: 'إشعار مختصر وأنيق',
    subtitle: 'ملخص سريع من 4 أسطر مناسب للقنوات ذات النشاط العالي.',
    template: [
      '✅ عملية شراء جديدة (#{{order_id}})',
      '🏷️ {{service_name}}',
      '💰 {{price}} · الكمية: {{quantity}} · {{status}}',
      '🔗 {{button_link}}',
    ].join('\n'),
    orderButtonLabel: '🛒 اطلب الآن',
    botButtonLabel: '🤖 دخول البوت',
    buttonLayout: 'stacked',
  },
];

export function getOrderStatusLabel(status: ChannelOrderStatus): string {
  switch (status) {
    case 'pending':
      return '⏳ قيد الانتظار';
    case 'processing':
      return '⚙️ قيد التنفيذ';
    case 'completed':
      return '✅ مكتملة';
    case 'cancelled':
      return '❌ ملغي ومسترد';
    default:
      return status;
  }
}

export function getServiceTypeLabel(apiType?: ChannelServiceApiType): string {
  switch (apiType) {
    case 'sms':
      return 'أرقام افتراضية (SMS)';
    case 'smm':
      return 'خدمات سوشيال ميديا (SMM)';
    case 'manual':
    default:
      return 'تنفيذ مباشر';
  }
}

export function buildChannelBotLink(botUsername?: string | null): string {
  const clean = String(botUsername ?? 'numberservicbot')
    .trim()
    .replace(/^@+/, '');
  return `https://t.me/${clean || 'numberservicbot'}`;
}

export function buildChannelServiceLink(
  botUsername: string | null | undefined,
  serviceId: number | string | null | undefined
): string {
  const base = buildChannelBotLink(botUsername);
  const parsed = Number(serviceId);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return base;
  }
  return `${base}?start=svc_${Math.trunc(parsed)}`;
}

export function resolveChannelBroadcastConfig(
  settings: Record<string, string | undefined>
): ChannelBroadcastConfig {
  const rawTemplate = settings[CHANNEL_TEMPLATE_SETTING_KEYS.template];
  const template =
    typeof rawTemplate === 'string' && rawTemplate.trim().length > 0
      ? rawTemplate
      : DEFAULT_CHANNEL_BROADCAST_TEMPLATE;

  const orderLabelRaw = settings[CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonLabel];
  const botLabelRaw = settings[CHANNEL_TEMPLATE_SETTING_KEYS.botButtonLabel];

  return {
    publicChannelId: String(settings[CHANNEL_TEMPLATE_SETTING_KEYS.channelId] ?? '').trim(),
    enabled: settings[CHANNEL_TEMPLATE_SETTING_KEYS.enabled] !== '0',
    template,
    orderButtonEnabled: settings[CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonEnabled] !== '0',
    orderButtonLabel:
      typeof orderLabelRaw === 'string' && orderLabelRaw.trim().length > 0
        ? orderLabelRaw.trim().slice(0, 64)
        : DEFAULT_CHANNEL_ORDER_BUTTON_LABEL,
    botButtonEnabled: settings[CHANNEL_TEMPLATE_SETTING_KEYS.botButtonEnabled] !== '0',
    botButtonLabel:
      typeof botLabelRaw === 'string' && botLabelRaw.trim().length > 0
        ? botLabelRaw.trim().slice(0, 64)
        : DEFAULT_CHANNEL_BOT_BUTTON_LABEL,
    buttonLayout:
      settings[CHANNEL_TEMPLATE_SETTING_KEYS.buttonLayout] === 'stacked' ? 'stacked' : 'row',
  };
}

export interface ChannelBroadcastRenderPayload {
  orderId: number;
  serviceId?: number;
  serviceName: string;
  apiType?: ChannelServiceApiType;
  providerName?: string | null;
  cost: number;
  quantity: number;
  status: ChannelOrderStatus;
  customerName?: string | null;
  botUsername?: string | null;
  createdAt?: string;
}

function formatDateLabel(rawDate?: string): string {
  const date = rawDate ? new Date(rawDate) : new Date();
  if (Number.isNaN(date.getTime())) {
    return '2026-12-13 15:30';
  }
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function renderChannelBroadcastMessage(
  template: string | null | undefined,
  payload: ChannelBroadcastRenderPayload
): string {
  const rawTemplate =
    typeof template === 'string' && template.trim().length > 0
      ? template
      : DEFAULT_CHANNEL_BROADCAST_TEMPLATE;

  const typeLabel = getServiceTypeLabel(payload.apiType);
  const statusLabel = getOrderStatusLabel(payload.status);
  const priceStr = `$${formatUsdPrice(Number(payload.cost || 0))}`;
  const serviceLink = buildChannelServiceLink(payload.botUsername, payload.serviceId);
  const botLink = buildChannelBotLink(payload.botUsername);
  const provider =
    payload.providerName?.trim() ||
    (payload.apiType === 'sms'
      ? 'Hero-SMS'
      : payload.apiType === 'smm'
        ? 'JustAnotherPanel'
        : 'تنفيذ مباشر');
  const customerName = payload.customerName?.trim() || 'عميل البوت';
  const dateStr = formatDateLabel(payload.createdAt);

  const replacements: Record<string, string> = {
    order_id: String(payload.orderId),
    service_id: String(payload.serviceId ?? 0),
    service_name: payload.serviceName,
    service_type: typeLabel,
    price: priceStr,
    quantity: String(payload.quantity),
    status: statusLabel,
    provider,
    customer_name: customerName,
    button_link: serviceLink,
    bot_link: botLink,
    date: dateStr,
  };

  let rendered = rawTemplate;
  for (const [key, value] of Object.entries(replacements)) {
    rendered = rendered.replaceAll(`{{${key}}}`, value);
  }
  for (const [key, value] of Object.entries(replacements)) {
    rendered = rendered.replaceAll(`{${key}}`, value);
  }
  return rendered.trim();
}

export interface ChannelPreviewInlineButton {
  text: string;
  url: string;
  kind: 'order' | 'bot';
}

export function buildChannelBroadcastKeyboard(
  config: Pick<
    ChannelBroadcastConfig,
    | 'orderButtonEnabled'
    | 'orderButtonLabel'
    | 'botButtonEnabled'
    | 'botButtonLabel'
    | 'buttonLayout'
  >,
  ctx: {
    botUsername?: string | null;
    serviceId?: number | null;
    serviceName?: string;
    priceUsd?: number;
  }
): ChannelPreviewInlineButton[][] {
  const buttons: ChannelPreviewInlineButton[] = [];
  const priceText = ctx.priceUsd !== undefined ? `$${formatUsdPrice(Number(ctx.priceUsd))}` : '$0.00';

  const interpolateLabel = (raw: string) =>
    raw
      .replaceAll('{{service_name}}', ctx.serviceName || 'الخدمة')
      .replaceAll('{{price}}', priceText)
      .slice(0, 64);

  if (config.orderButtonEnabled && config.orderButtonLabel.trim()) {
    buttons.push({
      text: interpolateLabel(config.orderButtonLabel.trim()),
      url: buildChannelServiceLink(ctx.botUsername, ctx.serviceId),
      kind: 'order',
    });
  }

  if (config.botButtonEnabled && config.botButtonLabel.trim()) {
    buttons.push({
      text: interpolateLabel(config.botButtonLabel.trim()),
      url: buildChannelBotLink(ctx.botUsername),
      kind: 'bot',
    });
  }

  if (buttons.length === 0) return [];
  if (config.buttonLayout === 'stacked' || buttons.length === 1) {
    return buttons.map((btn) => [btn]);
  }
  return [buttons];
}

export type TelegramPreviewToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; url: string };

const PREVIEW_TOKEN_RE = /(https?:\/\/[^\s]+)|(\*[^*\n]+\*)|(`[^`\n]+`)/g;

export function parseTelegramPreviewLine(line: string): TelegramPreviewToken[] {
  if (!line) return [];
  const tokens: TelegramPreviewToken[] = [];
  let cursor = 0;
  PREVIEW_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = PREVIEW_TOKEN_RE.exec(line)) !== null) {
    if (match.index > cursor) {
      tokens.push({ type: 'text', text: line.slice(cursor, match.index) });
    }
    const raw = match[0];
    if (match[1]) {
      tokens.push({ type: 'link', text: raw, url: raw });
    } else if (match[2]) {
      tokens.push({ type: 'bold', text: raw.slice(1, -1) });
    } else if (match[3]) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) });
    }
    cursor = match.index + raw.length;
  }

  if (cursor < line.length) {
    tokens.push({ type: 'text', text: line.slice(cursor) });
  }
  return tokens;
}
