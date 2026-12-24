import crypto from 'node:crypto';
import { ADMIN_ID, BOT_TOKEN, CHANNEL_ID, isPlaceholderValue } from './config.ts';
import {
  db,
  type DeferredCancelRecord,
  type DepositRecord,
  type OrderRecord,
  type RequiredChannelRecord,
  type ServiceApiType,
  type UserRecord,
} from './db.ts';
import { formatPublicChannelPurchaseMessage } from './purchaseNotification.ts';
import {
  buildChannelBroadcastKeyboard,
  resolveChannelBroadcastConfig,
} from '../shared/channelBroadcastTemplate.ts';
import {
  DEFAULT_TELEGRAM_STARS_TOPUP_AMOUNTS,
  MAX_STARS_TOPUP_AMOUNT,
  MIN_STARS_TOPUP_AMOUNT,
  TELEGRAM_STARS_PAY_CURRENCY,
  TELEGRAM_STARS_PROVIDER_NAME,
  TELEGRAM_STARS_TOPUP_ENABLED_KEY,
  TELEGRAM_STARS_TOPUP_RATE_KEY,
  buildStarsTopupPayload,
  computeUsdForStars,
  isTelegramStarsService,
  normalizeTelegramStarsUsername,
  parseStarsCountFromApiServiceId,
  parseStarsTopupPayload,
  resolveStarsTopupUsdPerStar,
} from '../shared/telegramStars.ts';
import { smsClient } from './services/smsService.ts';
import { smmClient } from './services/smmService.ts';
import {
  GRAMIX_PROVIDER_ID,
  GRAMIX_PROVIDER_NAME,
  gramixClient,
} from './services/gramixService.ts';
import {
  KRAB_PROVIDER_ID,
  KRAB_PROVIDER_NAME,
  STARS_SUPPLIER_SETTING_KEY,
  krabClient,
} from './services/krabService.ts';
import {
  cancelHeroSmsOrder,
  inferSmsCoordsFromName,
  replaceHeroSmsOrderNumber,
  type WatchdogOrderEvent,
} from './services/smsOrderActions.ts';
import {
  parseSmsCallbackOrderId,
  type SmsReplaceReason,
} from './services/grizzlyAutoReplace.ts';
import {
  checkProviderSmmOrderStatus,
  checkProviderSmsCode,
  executeProviderSmmOrder,
  executeProviderSmsOrder,
  parseSmsApiServiceId,
  resolveProviderForOrder,
  resolveProviderForService,
} from './services/providerOrderRouter.ts';
import {
  getProviderDefinition,
  isProviderConfigured,
  PROVIDER_REGISTRY,
} from './services/providerRegistry.ts';
import {
  fetchAllProvidersCatalogSummary,
  fetchProviderFullCatalog,
  fetchProviderServiceCountries,
} from './services/multiProviderCatalogService.ts';
import {
  getSmsCountryRule,
  isCountryVisibleToCustomers,
} from './services/smsCountryRules.ts';
import {
  buildTelegramMainMenuKeyboard,
  buildTelegramSubmenuKeyboard,
  isValidExternalButtonUrl,
  renderServiceReplyMessage,
  type BotMenuButtonRecord,
  type ServiceReplyTemplateVars,
} from './services/botMenuBuilder.ts';
import { buildSmsOrderActionRows } from './services/defaultBotButtonsConfig.ts';
import {
  buildTelegramSetMyCommandsPayload,
  resolveIncomingBotCommand,
  type BotCommandRecord,
} from './services/botCommandsRegistry.ts';
import {
  calculateSmmTotalCost,
  filterHeroApps,
  filterJapServices,
} from '../src/utils/providerCatalog.ts';
import {
  formatCurrencyAmount,
  formatCurrencyAmountNumeric,
  formatCurrencyNumericValue,
  formatUsdPrice,
  parseLocalizedNumber,
  roundUsdPrecision,
  type CurrencyConfig,
} from '../shared/currencies.ts';
import {
  buildTelegramProgressBar,
  computeSmmTrackingSummary,
} from '../shared/smmTracking.ts';

export interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
}

export interface TelegramSuccessfulPayment {
  currency: string;
  total_amount: number;
  invoice_payload: string;
  telegram_payment_charge_id: string;
  provider_payment_charge_id?: string;
}

export interface TelegramPreCheckoutQuery {
  id: string;
  from: TelegramUser;
  currency: string;
  total_amount: number;
  invoice_payload: string;
}

export interface TelegramMessage {
  message_id: number;
  chat: { id: number };
  from?: TelegramUser;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: { file_id: string; file_name?: string };
  successful_payment?: TelegramSuccessfulPayment;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: TelegramMessage;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  pre_checkout_query?: TelegramPreCheckoutQuery;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
  style?: 'success' | 'primary' | 'danger';
}

export type InlineKeyboard = InlineKeyboardButton[][];

export interface TelegramApiResponse {
  ok: boolean;
  result?: unknown;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

export type TelegramTransport = (
  method: string,
  payload: Record<string, unknown>,
  timeoutMs: number
) => Promise<TelegramApiResponse | null>;

type ConversationState =
  | { type: 'deposit_receipt'; methodKey: string; currencyCode: string }
  | {
      type: 'deposit_amount';
      methodKey: string;
      currencyCode: string;
      photoId: string;
      caption: string;
      isPhoto: boolean;
    }
  | { type: 'order_link'; serviceId: number }
  | { type: 'order_qty'; serviceId: number; targetLink: string }
  | { type: 'stars_username'; serviceId: number }
  | { type: 'stars_pay_custom' }
  | { type: 'adm_broadcast' }
  | { type: 'adm_balance_edit' }
  | { type: 'adm_add_cat' }
  | { type: 'adm_edit_cat_name'; catId: number }
  | { type: 'adm_edit_cat_desc'; catId: number }
  | { type: 'adm_add_svc' }
  | { type: 'adm_add_svc_name'; catId: number }
  | { type: 'adm_add_svc_price'; catId: number; name: string }
  | { type: 'adm_add_svc_desc'; catId: number; name: string; price: number }
  | { type: 'adm_edit_price'; serviceId: number }
  | { type: 'adm_edit_svc_name'; serviceId: number }
  | { type: 'adm_edit_svc_desc'; serviceId: number }
  | { type: 'adm_hero_search_ctrl' }
  | { type: 'adm_hero_rename'; code: string }
  | { type: 'adm_hero_price'; code: string }
  | { type: 'adm_jap_search_ctrl' }
  | { type: 'adm_jap_rename'; serviceId: string }
  | { type: 'adm_jap_price'; serviceId: string }
  | { type: 'adm_edit_psec_label'; section: 'herosms' | 'jap' }
  | { type: 'adm_edit_psec_text'; section: 'herosms' | 'jap' }
  | { type: 'adm_cats_menu_text' }
  | { type: 'adm_edit_pm'; pmKey: string }
  | { type: 'adm_lookup_user' }
  | { type: 'adm_herosms_key' }
  | { type: 'adm_jap_key' }
  | { type: 'adm_welcome_text' }
  | { type: 'adm_sub_text' }
  | { type: 'adm_dep_text' }
  | { type: 'adm_sup_text' }
  | { type: 'adm_ref_text' }
  | { type: 'adm_maintenance_text' }
  | { type: 'adm_reward_val' }
  | { type: 'adm_add_channel' }
  | { type: 'herosms_search' }
  | { type: 'jap_search' }
  | { type: 'jap_order_link'; japServiceId: string }
  | { type: 'jap_order_qty'; japServiceId: string; targetLink: string }
  | { type: 'mp_sms_search'; providerId: string }
  | { type: 'mp_smm_search'; providerId: string }
  | { type: 'mp_smm_link'; providerId: string; serviceId: string }
  | { type: 'mp_smm_qty'; providerId: string; serviceId: string; targetLink: string }
  | { type: 'adm_add_btn_label' }
  | { type: 'adm_add_btn_text'; label: string }
  | { type: 'adm_add_btn_url'; label: string }
  | { type: 'adm_btn_rename'; btnId: number }
  | { type: 'adm_btn_edit_text'; btnId: number }
  | { type: 'adm_btn_edit_url'; btnId: number };

const CACHE_TTL_MS = 10 * 60 * 1000;

export function buildSmsOrderActionKeyboard(orderId: number): InlineKeyboard {
  return buildSmsOrderActionRows(orderId, db.getDefaultSystemButtonsConfig().smsOrderButtons);
}

function stripInlineKeyboardStyles(keyboard: InlineKeyboard): InlineKeyboard {
  return keyboard.map((row) =>
    row.map((btn) => {
      const { style: _ignored, ...rest } = btn;
      return rest;
    })
  );
}

class TelegramBotBridge {
  private running = false;
  private connected = false;
  private lastError: string | null = null;
  private offset = 0;
  private botUsername = 'numberservicbot';
  private conversations = new Map<number, ConversationState>();
  private pendingNewServices = new Map<
    number,
    { catId: number; name: string; price: number; description: string }
  >();
  private pendingNewButtonLabel = new Map<number, string>();
  private channelCache = new Map<number, Map<string, number>>();
  private pendingHumanChallenges = new Map<
    number,
    { token: string; answer: number; a: number; b: number; pendingSvcId?: number }
  >();
  private pendingServiceRedirects = new Map<number, number>();
  private pendingStarsOrders = new Map<
    number,
    { serviceId: number; username: string; display: string }
  >();
  private pendingStarsInvoices = new Map<
    string,
    { userId: number; stars: number; creditUsd: number; rate: number }
  >();
  private userNavStack = new Map<number, Array<{ callbackData: string; label: string }>>();
  private userBrowseContext = new Map<
    number,
    {
      heroAppsCb?: string;
      heroSearchQuery?: string;
      japCatsCb?: string;
      japServicesCb?: string;
      japSearchQuery?: string;
      mpSmsAppsCb?: Record<string, string>;
      mpSmsSearchQuery?: Record<string, string>;
      mpSmmCatsCb?: Record<string, string>;
      mpSmmServicesCb?: Record<string, string>;
    }
  >();
  private customTransport: TelegramTransport | null = null;
  private inflightCallbacks = new Set<string>();
  private smsOrderCardMessages = new Map<number, { chatId: number; messageId: number }>();

  setApiTransport(transport: TelegramTransport | null): void {
    this.customTransport = transport;
  }

  private rememberSmsOrderCard(orderId: number, chatId: number, res: TelegramApiResponse | null): void {
    const msgId = (res?.result as { message_id?: unknown } | undefined)?.message_id;
    if (!res?.ok || typeof msgId !== 'number') return;
    this.smsOrderCardMessages.set(orderId, { chatId, messageId: msgId });
    if (this.smsOrderCardMessages.size > 500) {
      const oldestKey = this.smsOrderCardMessages.keys().next().value;
      if (oldestKey !== undefined) this.smsOrderCardMessages.delete(oldestKey);
    }
  }

  private async sendSmsOrderCard(
    chatId: number,
    text: string,
    orderId: number,
    extraRows: InlineKeyboard = []
  ): Promise<TelegramApiResponse | null> {
    const kb: InlineKeyboard = [...buildSmsOrderActionKeyboard(orderId), ...extraRows];
    const res = await this.sendMessage(chatId, text, kb, 'Markdown');
    this.rememberSmsOrderCard(orderId, chatId, res);
    return res;
  }

  private async markSmsOrderCardCompleted(
    order: OrderRecord,
    code: string,
    overrideTarget?: { chatId: number; messageId: number }
  ): Promise<void> {
    const tracked = this.smsOrderCardMessages.get(order.id);
    const targets: Array<{ chatId: number; messageId: number }> = [];
    if (overrideTarget?.messageId) {
      targets.push(overrideTarget);
    }
    if (
      tracked &&
      (!overrideTarget || tracked.chatId !== overrideTarget.chatId || tracked.messageId !== overrideTarget.messageId)
    ) {
      targets.push(tracked);
    }
    this.smsOrderCardMessages.delete(order.id);
    if (targets.length === 0) return;

    const safeService =
      this.stripProviderMentionsForTelegram(order.service_name || '') || `طلب #${order.id}`;
    const doneText =
      '✅ *تم استلام كود التفعيل بنجاح!*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
      `🏷️ *الخدمة:* ${safeService}\n` +
      `📞 *الرقم:* \`${order.phone_number || '-'}\`\n` +
      `🔑 *الكود (OTP):* \`${code}\``;
    const doneKb: InlineKeyboard = [
      [
        { text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' },
        { text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'primary' },
      ],
    ];

    for (const target of targets) {
      const payload: Record<string, unknown> = {
        chat_id: target.chatId,
        message_id: target.messageId,
        text: doneText,
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: doneKb },
      };
      let res = await this.apiCall('editMessageText', payload);
      if (res && !res.ok && /style|button|reply_markup/i.test(res.description || '')) {
        payload.reply_markup = { inline_keyboard: stripInlineKeyboardStyles(doneKb) };
        res = await this.apiCall('editMessageText', payload);
      }
      if (res && !res.ok && /can't parse entities/i.test(res.description || '')) {
        delete payload.parse_mode;
        await this.apiCall('editMessageText', payload);
      }
    }
  }

  private async markSmsOrderCardCancelled(
    order: OrderRecord,
    opts?: {
      chatId?: number;
      messageId?: number;
      refundedAmount?: number;
      newBalance?: number;
      providerCancelQueued?: boolean;
    }
  ): Promise<void> {
    const tracked =
      this.smsOrderCardMessages.get(order.id) ??
      (opts?.chatId && opts?.messageId
        ? { chatId: opts.chatId, messageId: opts.messageId }
        : undefined);
    this.smsOrderCardMessages.delete(order.id);
    if (!tracked) return;

    const refund = opts?.refundedAmount ?? order.cost;
    const bal = opts?.newBalance ?? db.getUser(order.user_id)?.balance ?? 0;
    const bgNote = opts?.providerCancelQueued
      ? '\n⏳ *حالة الطلب:* جاري إلغاء الحجز تلقائياً وسريعاً في الخلفية.'
      : '';
    const cancelText =
      `❌ *تم إلغاء شراء الرقم #${order.id} فوراً واسترداد رصيدك بالكامل!*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `💰 *المبلغ المسترد للمحفظة:* \`+${this.fmtMoney(refund, order.user_id)}\`\n` +
      `💵 *رصيد محفظتك الحالي:* \`${this.fmtMoney(bal, order.user_id)}\`\n` +
      `🏦 *رسوم الإلغاء:* \`${this.fmtMoney(0, order.user_id)}\`` +
      bgNote;
    const cancelKb: InlineKeyboard = [
      [{ text: '📱 شراء رقم جديد', callback_data: 'all_api_providers', style: 'success' }],
      ...this.getBackMainButtonRow(),
    ];

    const payload: Record<string, unknown> = {
      chat_id: tracked.chatId,
      message_id: tracked.messageId,
      text: cancelText,
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: cancelKb },
    };
    let res = await this.apiCall('editMessageText', payload);
    if (res && !res.ok && /style|button|reply_markup/i.test(res.description || '')) {
      payload.reply_markup = { inline_keyboard: stripInlineKeyboardStyles(cancelKb) };
      res = await this.apiCall('editMessageText', payload);
    }
    if (res && !res.ok && /can't parse entities/i.test(res.description || '')) {
      delete payload.parse_mode;
      await this.apiCall('editMessageText', payload);
    }
  }

  clearConversations(): void {
    this.conversations.clear();
    this.pendingNewServices.clear();
    this.pendingNewButtonLabel.clear();
    this.channelCache.clear();
    this.pendingHumanChallenges.clear();
    this.pendingServiceRedirects.clear();
    this.userNavStack.clear();
    this.userBrowseContext.clear();
    this.inflightCallbacks.clear();
    db.clearTelegramCallbackRateLimits();
  }

  isTokenConfigured(): boolean {
    return Boolean(BOT_TOKEN) && !isPlaceholderValue(BOT_TOKEN);
  }

  getStatus() {
    return {
      configured: this.isTokenConfigured(),
      connected: this.connected,
      running: this.running,
      username: this.botUsername,
      lastError: this.lastError,
    };
  }

  private async apiCall(
    method: string,
    payload: Record<string, unknown>,
    timeoutMs = 10000
  ): Promise<TelegramApiResponse | null> {
    if (this.customTransport) {
      return this.customTransport(method, payload, timeoutMs);
    }
    if (!this.isTokenConfigured()) return null;
    try {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const rawText = await res.text();
      if (!rawText) {
        return {
          ok: false,
          error_code: res.status,
          description: `Empty Telegram response (HTTP ${res.status})`,
        };
      }
      try {
        return JSON.parse(rawText) as TelegramApiResponse;
      } catch {
        return {
          ok: false,
          error_code: res.status,
          description: `Invalid Telegram JSON response (HTTP ${res.status})`,
        };
      }
    } catch (err) {
      return {
        ok: false,
        description: err instanceof Error ? err.message : 'Telegram request failed',
      };
    }
  }

  private async sendMessage(
    chatId: number | string,
    text: string,
    keyboard?: InlineKeyboard,
    parseMode?: 'Markdown' | 'HTML'
  ): Promise<TelegramApiResponse | null> {
    const payload: Record<string, unknown> = { chat_id: chatId, text };
    if (keyboard) payload.reply_markup = { inline_keyboard: keyboard };
    if (parseMode) payload.parse_mode = parseMode;

    let res = await this.apiCall('sendMessage', payload);
    if (res && !res.ok && keyboard && /style|button|reply_markup/i.test(res.description || '')) {
      payload.reply_markup = { inline_keyboard: stripInlineKeyboardStyles(keyboard) };
      res = await this.apiCall('sendMessage', payload);
    }
    // Graceful fallback if Markdown syntax in custom admin text fails to parse
    if (res && !res.ok && parseMode && /can't parse entities/i.test(res.description || '')) {
      delete payload.parse_mode;
      res = await this.apiCall('sendMessage', payload);
    }
    return res;
  }

  private async editMessage(
    chatId: number,
    messageId: number,
    text: string,
    keyboard?: InlineKeyboard,
    parseMode?: 'Markdown' | 'HTML'
  ): Promise<TelegramApiResponse | null> {
    const payload: Record<string, unknown> = {
      chat_id: chatId,
      message_id: messageId,
      text,
    };
    if (keyboard) payload.reply_markup = { inline_keyboard: keyboard };
    if (parseMode) payload.parse_mode = parseMode;

    let res = await this.apiCall('editMessageText', payload);
    if (res && !res.ok) {
      const desc = res.description || '';
      if (/message is not modified/i.test(desc)) return res;
      if (keyboard && /style|button|reply_markup/i.test(desc)) {
        payload.reply_markup = { inline_keyboard: stripInlineKeyboardStyles(keyboard) };
        res = await this.apiCall('editMessageText', payload);
        if (res?.ok || /message is not modified/i.test(res?.description || '')) return res;
      }
      if (parseMode && /can't parse entities/i.test(res?.description || desc)) {
        delete payload.parse_mode;
        res = await this.apiCall('editMessageText', payload);
        if (res?.ok || /message is not modified/i.test(res?.description || '')) return res;
      }
      // Fallback to sending a fresh message only when the original message truly cannot be edited
      const finalDesc = res?.description || desc;
      if (
        /message to edit not found|message can't be edited|there is no text in the message|chat not found/i.test(
          finalDesc
        )
      ) {
        return this.sendMessage(chatId, text, keyboard, parseMode);
      }
      return res;
    }
    return res;
  }

  private async answerCallback(
    callbackQueryId: string,
    text?: string,
    showAlert = false
  ): Promise<void> {
    const payload: Record<string, unknown> = { callback_query_id: callbackQueryId };
    if (text) {
      const clean = text.trim();
      payload.text = clean.length > 200 ? `${clean.slice(0, 197)}...` : clean;
    }
    if (showAlert) payload.show_alert = true;
    await this.apiCall('answerCallbackQuery', payload);
  }

  private async sendOrEdit(
    chatId: number,
    msgId: number | undefined,
    text: string,
    keyboard?: InlineKeyboard,
    parseMode?: 'Markdown' | 'HTML'
  ): Promise<TelegramApiResponse | null> {
    if (msgId) {
      return this.editMessage(chatId, msgId, text, keyboard, parseMode);
    }
    return this.sendMessage(chatId, text, keyboard, parseMode);
  }

  async syncCommandsWithTelegram(): Promise<{
    ok: boolean;
    syncedToTelegram: boolean;
    payload: { commands: Array<{ command: string; description: string }> };
    error?: string;
  }> {
    const payload = buildTelegramSetMyCommandsPayload(db.getBotCommands(false));
    if (!this.isTokenConfigured() && !this.customTransport) {
      return {
        ok: true,
        syncedToTelegram: false,
        payload,
        error: 'تم تجهيز قائمة الأوامر وحفظها (BOT_TOKEN غير مضاف على السيرفر، ستتزامن تلقائياً فور ربط التوكن).',
      };
    }
    const res = await this.apiCall('setMyCommands', payload as unknown as Record<string, unknown>);
    if (res?.ok) {
      return { ok: true, syncedToTelegram: true, payload };
    }
    return {
      ok: false,
      syncedToTelegram: false,
      payload,
      error: res?.description || 'تعذر مزامنة الأوامر مع خوادم تيليجرام.',
    };
  }

  private testFlowQueue: Promise<unknown> = Promise.resolve();

  async testBotButtonAndServicesFlow(opts: {
    userId?: number;
    categoryId?: number;
    serviceId?: number;
    commandText?: string;
  }): Promise<{
    ok: boolean;
    summary: string;
    checks: {
      startMenuHasButton: boolean;
      buttonOpensCategory: boolean;
      servicesFoundInButton: number;
      serviceOpensWithProvider: boolean;
      commandExecuted: boolean;
    };
    steps: Array<{
      stepName: string;
      ok: boolean;
      screenText: string;
      buttons: InlineKeyboard;
    }>;
  }> {
    const runTask = async () => {
      const uid = opts.userId ?? ADMIN_ID;
      const testUser = db.getUser(uid) ?? db.getOrCreateUser(uid, 'tester', 'مدير الاختبار');
      const prevTransport = this.customTransport;
      const captured: Array<{
        method: string;
        text: string;
        keyboard: InlineKeyboard;
      }> = [];

      const captureTransport: TelegramTransport = async (method, payload) => {
        if (method === 'sendMessage' || method === 'editMessageText') {
          const markup = payload.reply_markup as
            | { inline_keyboard?: InlineKeyboard }
            | undefined;
          captured.push({
            method,
            text: String(payload.text ?? ''),
            keyboard: markup?.inline_keyboard ?? [],
          });
        }
        return { ok: true, result: { message_id: 9001 } };
      };

      const steps: Array<{
        stepName: string;
        ok: boolean;
        screenText: string;
        buttons: InlineKeyboard;
      }> = [];

      let startMenuHasButton = false;
      let buttonOpensCategory = false;
      let servicesFoundInButton = 0;
      let serviceOpensWithProvider = false;
      let commandExecuted = false;

      try {
        this.setApiTransport(captureTransport);
        this.conversations.delete(testUser.telegram_id);

        // Step 1: Simulate /start
        captured.length = 0;
        await this.handleUpdate({
          update_id: Date.now(),
          message: {
            message_id: 1,
            chat: { id: testUser.telegram_id },
            from: {
              id: testUser.telegram_id,
              username: testUser.username,
              first_name: testUser.first_name,
            },
            text: '/start',
          },
        });
        const startFrame = captured[captured.length - 1];
        const targetCallback = opts.categoryId
          ? `cat_${opts.categoryId}`
          : opts.serviceId
            ? `svc_${opts.serviceId}`
            : undefined;
        startMenuHasButton = Boolean(
          startFrame &&
            (!targetCallback ||
              startFrame.keyboard.some((row) =>
                row.some((b) => b.callback_data === targetCallback)
              ))
        );
        steps.push({
          stepName: '1. تشغيل البوت (/start)',
          ok: Boolean(startFrame),
          screenText: startFrame?.text ?? '',
          buttons: startFrame?.keyboard ?? [],
        });

        let discoveredSvcId: number | undefined = opts.serviceId;

        // Step 2: Simulate pressing category button if supplied (admin testing)
        if (opts.categoryId) {
          captured.length = 0;
          await this.handleUpdate({
            update_id: Date.now() + 1,
            callback_query: {
              id: 'test_cq_cat',
              from: {
                id: testUser.telegram_id,
                username: testUser.username,
                first_name: testUser.first_name,
              },
              data: `cat_${opts.categoryId}`,
              message: {
                message_id: 9001,
                chat: { id: testUser.telegram_id },
              },
            },
          });
          const catFrame = captured[captured.length - 1];
          const svcButtons = (catFrame?.keyboard ?? [])
            .flat()
            .filter((b) => b.callback_data?.startsWith('svc_'));
          servicesFoundInButton = svcButtons.length;
          buttonOpensCategory = Boolean(catFrame && catFrame.text.trim().length > 0);
          steps.push({
            stepName: '2. فتح الزر وعرض خدماته داخل البوت',
            ok: buttonOpensCategory,
            screenText: catFrame?.text ?? '',
            buttons: catFrame?.keyboard ?? [],
          });

          if (!discoveredSvcId && svcButtons[0]?.callback_data) {
            discoveredSvcId = Number.parseInt(svcButtons[0].callback_data.replace('svc_', ''), 10);
          }
        }

        // Step 3: Simulate selecting a service (inside category or standalone)
        if (discoveredSvcId && Number.isFinite(discoveredSvcId)) {
          if (!opts.categoryId) {
            servicesFoundInButton = 1;
          }
          captured.length = 0;
          await this.handleUpdate({
            update_id: Date.now() + 2,
            callback_query: {
              id: 'test_cq_svc',
              from: {
                id: testUser.telegram_id,
                username: testUser.username,
                first_name: testUser.first_name,
              },
              data: `svc_${discoveredSvcId}`,
              message: {
                message_id: 9001,
                chat: { id: testUser.telegram_id },
              },
            },
          });
          const svcFrame = captured[captured.length - 1];
          const hasOrderOrDepositBtn = Boolean(
            svcFrame?.keyboard
              .flat()
              .some(
                (b) =>
                  b.callback_data === `order_start_${discoveredSvcId}` ||
                  b.callback_data === 'deposit_menu'
              )
          );
          serviceOpensWithProvider = Boolean(svcFrame && hasOrderOrDepositBtn);
          steps.push({
            stepName: '3. فتح تفاصيل الخدمة وتأكيد جاهزيتها',
            ok: serviceOpensWithProvider,
            screenText: svcFrame?.text ?? '',
            buttons: svcFrame?.keyboard ?? [],
          });
        }

        // Step 4: Simulate slash command execution if requested
        if (opts.commandText?.trim()) {
          captured.length = 0;
          await this.handleUpdate({
            update_id: Date.now() + 3,
            message: {
              message_id: 2,
              chat: { id: testUser.telegram_id },
              from: {
                id: testUser.telegram_id,
                username: testUser.username,
                first_name: testUser.first_name,
              },
              text: opts.commandText.trim(),
            },
          });
          const cmdFrame = captured[captured.length - 1];
          commandExecuted = Boolean(cmdFrame && cmdFrame.text.trim().length > 0);
          steps.push({
            stepName: `تنفيذ الأمر ${opts.commandText.trim()}`,
            ok: commandExecuted,
            screenText: cmdFrame?.text ?? '',
            buttons: cmdFrame?.keyboard ?? [],
          });
        }

        const allOk = opts.commandText
          ? commandExecuted &&
            (!opts.categoryId || (startMenuHasButton && buttonOpensCategory)) &&
            (!opts.serviceId || serviceOpensWithProvider)
          : Boolean(
              startMenuHasButton &&
                (!opts.categoryId || (buttonOpensCategory && (servicesFoundInButton === 0 || serviceOpensWithProvider))) &&
                (!opts.serviceId || serviceOpensWithProvider)
            );

        const summary = opts.categoryId
          ? allOk
            ? `تم التحقق بنجاح: الزر ظاهر في /start ويعرض ${servicesFoundInButton} خدمة مرتبطة وجاهزة للطلب.`
            : 'تم تشغيل الاختبار — تحقق من ربط الزر أو إضافة خدمات مفعلة داخله.'
          : opts.serviceId
            ? serviceOpensWithProvider
              ? 'تم التحقق بنجاح: الخدمة المباشرة جاهزة وتعمل بشكل تلقائي بدون ربطها بأي قسم.'
              : 'تعذر التحقق من فتح الخدمة داخل البوت.'
            : commandExecuted
              ? `تم تنفيذ الأمر ${opts.commandText} داخل البوت بنجاح.`
              : 'تعذر تنفيذ الأمر داخل البوت.';

        return {
          ok: allOk,
          summary,
          checks: {
            startMenuHasButton,
            buttonOpensCategory,
            servicesFoundInButton,
            serviceOpensWithProvider,
            commandExecuted,
          },
          steps,
        };
      } finally {
        this.setApiTransport(prevTransport);
      }
    };

    const next = this.testFlowQueue.then(runTask, runTask);
    this.testFlowQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async sendBroadcast(text: string): Promise<{ sent: number; failed: number }> {
    const users = db.getAllUsers().filter((u) => !u.is_banned);
    if (!this.isTokenConfigured() && !this.customTransport) {
      return { sent: users.length, failed: 0 };
    }
    let sent = 0;
    let failed = 0;
    for (const user of users) {
      const res = await this.sendMessage(user.telegram_id, text);
      if (res?.ok) sent += 1;
      else failed += 1;
    }
    return { sent, failed };
  }

  getPublicChannelId(): string {
    const custom = db.getSetting('public_channel_id', '').trim();
    if (custom && !isPlaceholderValue(custom)) return custom;
    if (CHANNEL_ID && !isPlaceholderValue(CHANNEL_ID)) return CHANNEL_ID;
    const firstRequired = db
      .getRequiredChannels()
      .find((c) => !isPlaceholderValue(c.channel_id));
    if (firstRequired) return firstRequired.channel_id;
    return custom || CHANNEL_ID || '';
  }

  async notifyPublicChannelOfPurchase(order: OrderRecord): Promise<{
    sent: boolean;
    channelId: string;
    message: string;
    error?: string;
  }> {
    const channelId = this.getPublicChannelId();
    const config = resolveChannelBroadcastConfig(db.getAllSettings());
    const serviceName = order.service_name || `خدمة #${order.service_id}`;
    const message = formatPublicChannelPurchaseMessage(
      {
        orderId: order.id,
        serviceId: order.service_id,
        serviceName,
        apiType: order.api_type,
        providerName: 'تنفيذ مباشر',
        cost: order.cost,
        quantity: order.quantity,
        status: order.status,
        customerName: order.user_name,
        botUsername: this.botUsername,
        createdAt: order.created_at,
      },
      config.template
    );

    if (!config.enabled) {
      const error = 'تم إيقاف النشر التلقائي للقناة العامة من إعدادات القالب.';
      db.setOrderChannelNotification(order.id, false, message, error);
      return { sent: false, channelId, message, error };
    }

    if (!channelId || isPlaceholderValue(channelId)) {
      const error = 'لم يتم تحديد معرف القناة العامة (CHANNEL_ID) بعد.';
      db.setOrderChannelNotification(order.id, false, message, error);
      return { sent: false, channelId, message, error };
    }

    if (!this.isTokenConfigured() && !this.customTransport) {
      const error = 'BOT_TOKEN غير مضبوط (تم تسجيل رسالة القناة للمعاينة).';
      db.setOrderChannelNotification(order.id, false, message, error);
      return { sent: false, channelId, message, error };
    }

    try {
      const chatId = /^-?\d+$/.test(channelId) ? Number.parseInt(channelId, 10) : channelId;
      const previewRows = buildChannelBroadcastKeyboard(config, {
        botUsername: this.botUsername,
        serviceId: order.service_id,
        serviceName,
        priceUsd: order.cost,
      });
      const kb: InlineKeyboard = previewRows.map((row) =>
        row.map((btn) => ({ text: btn.text, url: btn.url }))
      );
      const res = await this.sendMessage(
        chatId,
        message,
        kb.length > 0 ? kb : undefined,
        'Markdown'
      );
      if (res?.ok) {
        db.setOrderChannelNotification(order.id, true, message, null);
        return { sent: true, channelId, message };
      }
      const errMsg = res?.description || 'تعذر إرسال الرسالة للقناة العامة.';
      db.setOrderChannelNotification(order.id, false, message, errMsg);
      return { sent: false, channelId, message, error: errMsg };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'خطأ في الاتصال بتيليجرام.';
      db.setOrderChannelNotification(order.id, false, message, errMsg);
      return { sent: false, channelId, message, error: errMsg };
    }
  }

  async sendTestChannelTemplateMessage(params: {
    channelId?: string;
    template?: string;
    orderButtonEnabled?: boolean;
    orderButtonLabel?: string;
    botButtonEnabled?: boolean;
    botButtonLabel?: string;
    buttonLayout?: 'row' | 'stacked';
    serviceId?: number;
    serviceName?: string;
    priceUsd?: number;
    quantity?: number;
    status?: OrderRecord['status'];
  }): Promise<{
    sent: boolean;
    channelId: string;
    message: string;
    keyboard: InlineKeyboard;
    error?: string;
  }> {
    const storedConfig = resolveChannelBroadcastConfig(db.getAllSettings());
    const effectiveConfig = {
      ...storedConfig,
      template: params.template ?? storedConfig.template,
      orderButtonEnabled: params.orderButtonEnabled ?? storedConfig.orderButtonEnabled,
      orderButtonLabel: params.orderButtonLabel?.trim() || storedConfig.orderButtonLabel,
      botButtonEnabled: params.botButtonEnabled ?? storedConfig.botButtonEnabled,
      botButtonLabel: params.botButtonLabel?.trim() || storedConfig.botButtonLabel,
      buttonLayout: params.buttonLayout ?? storedConfig.buttonLayout,
    };

    const targetChannel = (params.channelId ?? '').trim() || this.getPublicChannelId();
    const svc = params.serviceId ? db.getServiceById(params.serviceId) : db.getAllServicesAdmin(false)[0];
    const resolvedServiceId = svc?.id ?? params.serviceId ?? 1;
    const resolvedServiceName = params.serviceName?.trim() || svc?.name || 'رقم واتساب أمريكي (+1)';
    const resolvedCost = params.priceUsd ?? svc?.price ?? 0.5;

    const message = formatPublicChannelPurchaseMessage(
      {
        orderId: 999,
        serviceId: resolvedServiceId,
        serviceName: resolvedServiceName,
        apiType: svc?.api_type ?? 'sms',
        providerName: svc?.provider_name ?? 'تنفيذ مباشر',
        cost: resolvedCost,
        quantity: params.quantity ?? 1,
        status: params.status ?? 'completed',
        customerName: 'عميل تجريبي',
        botUsername: this.botUsername,
      },
      effectiveConfig.template
    );

    const keyboard: InlineKeyboard = buildChannelBroadcastKeyboard(effectiveConfig, {
      botUsername: this.botUsername,
      serviceId: resolvedServiceId,
      serviceName: resolvedServiceName,
      priceUsd: resolvedCost,
    }).map((row) => row.map((b) => ({ text: b.text, url: b.url })));

    if (!targetChannel || isPlaceholderValue(targetChannel)) {
      return {
        sent: false,
        channelId: targetChannel,
        message,
        keyboard,
        error: 'يرجى تحديد معرّف القناة العامة أولاً (مثل @channel أو -100...).',
      };
    }

    if (!this.isTokenConfigured() && !this.customTransport) {
      return {
        sent: false,
        channelId: targetChannel,
        message,
        keyboard,
        error: 'BOT_TOKEN غير مضبوط في البيئة الحالية — تم التحقق من القالب ومعاينته محلياً بنجاح.',
      };
    }

    try {
      const chatId = /^-?\d+$/.test(targetChannel)
        ? Number.parseInt(targetChannel, 10)
        : targetChannel;
      const res = await this.sendMessage(
        chatId,
        message,
        keyboard.length > 0 ? keyboard : undefined,
        'Markdown'
      );
      if (res?.ok) {
        return { sent: true, channelId: targetChannel, message, keyboard };
      }
      return {
        sent: false,
        channelId: targetChannel,
        message,
        keyboard,
        error: res?.description || 'تعذر الإرسال إلى القناة المحددة.',
      };
    } catch (err) {
      return {
        sent: false,
        channelId: targetChannel,
        message,
        keyboard,
        error:
          db.redactProviderSensitiveText(
            err instanceof Error ? err.message : 'تعذر الاتصال بتيليجرام.'
          ) ?? 'تعذر الاتصال بتيليجرام.',
      };
    }
  }

  async startIfConfigured(): Promise<void> {
    if (!this.isTokenConfigured()) {
      this.lastError = 'BOT_TOKEN غير مضبوط في متغيرات البيئة.';
      console.warn('[TelegramBot] BOT_TOKEN is missing or placeholder; running in web-only mode.');
      return;
    }
    if (this.running) return;

    try {
      const me = await this.apiCall('getMe', {});
      if (!me?.ok || !me.result || typeof me.result !== 'object') {
        this.connected = false;
        this.running = false;
        this.lastError =
          db.redactProviderSensitiveText(me?.description || 'فشل التحقق من توكن البوت (getMe).') ??
          'فشل التحقق من توكن البوت (getMe).';
        console.error(`[TelegramBot] getMe failed: ${this.lastError}`);
        return;
      }

      this.botUsername = String((me.result as { username?: string }).username || this.botUsername);
      this.connected = true;
      this.lastError = null;

      // Clear any previous webhook so long polling (getUpdates) never fails with 409 Conflict
      await this.apiCall('deleteWebhook', { drop_pending_updates: true });

      this.running = true;
      void this.pollLoop();
      console.log(`[TelegramBot] Long polling started cleanly as @${this.botUsername}`);
    } catch (err) {
      this.connected = false;
      this.running = false;
      this.lastError =
        db.redactProviderSensitiveText(
          err instanceof Error ? err.message : 'تعذر الاتصال بخوادم تيليجرام.'
        ) ?? 'تعذر الاتصال بخوادم تيليجرام.';
      console.warn('[TelegramBot] Startup failed; continuing in web mode:', this.lastError);
    }
  }

  stop(): void {
    this.running = false;
  }

  private async pollLoop() {
    let errorStreak = 0;
    while (this.running) {
      try {
        const data = await this.apiCall(
          'getUpdates',
          {
            offset: this.offset,
            timeout: 25,
            allowed_updates: ['message', 'callback_query', 'pre_checkout_query'],
          },
          35000
        );
        if (data?.ok && Array.isArray(data.result)) {
          this.lastError = null;
          errorStreak = 0;
          for (const upd of data.result as TelegramUpdate[]) {
            this.offset = upd.update_id + 1;
            try {
              await this.handleUpdate(upd);
            } catch (err) {
              console.error('[TelegramBot] Error handling update:', err);
            }
          }
        } else if (data && !data.ok) {
          errorStreak = Math.min(errorStreak + 1, 6);
          this.lastError = data.description || 'getUpdates error';
          if (data.error_code === 409) {
            await this.apiCall('deleteWebhook', { drop_pending_updates: false });
          }
          const retryAfterSec = data.parameters?.retry_after;
          const waitMs =
            data.error_code === 429 && Number.isFinite(retryAfterSec)
              ? Math.min(30000, Math.max(1000, Number(retryAfterSec) * 1000))
              : Math.min(20000, 1500 * Math.pow(1.6, errorStreak - 1));
          await new Promise((r) => setTimeout(r, Math.round(waitMs)));
        }
      } catch (err) {
        errorStreak = Math.min(errorStreak + 1, 6);
        this.lastError = err instanceof Error ? err.message : 'Polling network error';
        const waitMs = Math.min(20000, 2000 * Math.pow(1.6, errorStreak - 1));
        await new Promise((r) => setTimeout(r, Math.round(waitMs)));
      }
    }
  }

  // ==================== Mandatory Channel Subscription ====================
  private async checkUserSubscriptions(
    userId: number,
    forceCheck = false
  ): Promise<{ subscribed: boolean; missing: RequiredChannelRecord[] }> {
    if (userId === ADMIN_ID) return { subscribed: true, missing: [] };

    const channels = db
      .getRequiredChannels()
      .filter((c) => !isPlaceholderValue(c.channel_id) && !isPlaceholderValue(c.invite_link));
    if (channels.length === 0) return { subscribed: true, missing: [] };

    const now = Date.now();
    let userCache = this.channelCache.get(userId);
    if (!userCache) {
      userCache = new Map<string, number>();
      this.channelCache.set(userId, userCache);
    }

    const missing: RequiredChannelRecord[] = [];
    for (const chan of channels) {
      const rawCid = chan.channel_id.trim();
      const cachedAt = userCache.get(rawCid);
      if (!forceCheck && cachedAt && now - cachedAt < CACHE_TTL_MS) {
        continue;
      }

      const cid = /^-?\d+$/.test(rawCid) ? Number.parseInt(rawCid, 10) : rawCid;
      const res = await this.apiCall('getChatMember', { chat_id: cid, user_id: userId });
      if (res?.ok && res.result && typeof res.result === 'object') {
        const status = String((res.result as { status?: string }).status || '');
        if (['creator', 'administrator', 'member', 'restricted'].includes(status)) {
          userCache.set(rawCid, now);
        } else {
          missing.push(chan);
        }
      } else {
        // Non-blocking fallback when bot is not admin in channel (matches original middleware)
        userCache.set(rawCid, now);
      }
    }

    return { subscribed: missing.length === 0, missing };
  }

  private getJoinChannelKeyboard(missing: RequiredChannelRecord[]): InlineKeyboard {
    const kb: InlineKeyboard = missing.map((c) => [
      {
        text: `📢 ${c.title || 'القناة الرسمية'}`,
        url: c.invite_link || 'https://t.me',
        style: 'primary',
      },
    ]);
    kb.push([
      {
        text: '✅ تحقق من الاشتراك الآن',
        callback_data: 'check_subscription',
        style: 'success',
      },
    ]);
    return kb;
  }

  private getSubscriptionText(): string {
    const custom = db.getSetting('channel_sub_text', '').trim();
    if (custom) return custom;
    return (
      '⚠️ *عذراً، يجب عليك الانضمام إلى القنوات والمجموعات التالية أولاً لاستخدام البوت!*\n\n' +
      '👇 يرجى الانضمام إلى الروابط أدناه ثم الضغط على زر «تحقق من الاشتراك»:'
    );
  }

  // ==================== Anti-Bot Human Verification ====================
  private needsHumanVerification(user: UserRecord): boolean {
    if (user.telegram_id === ADMIN_ID) return false;
    if (db.getSetting('human_verification_enabled', '1') !== '1') return false;
    return user.is_human_verified === false;
  }

  private generateHumanChallenge(userId: number, pendingSvcId?: number) {
    const a = crypto.randomInt(2, 10);
    const b = crypto.randomInt(1, 10);
    const answer = a + b;
    const wrongSet = new Set<number>();
    while (wrongSet.size < 3) {
      const candidate = Math.max(1, answer + crypto.randomInt(-5, 6));
      if (candidate !== answer) wrongSet.add(candidate);
    }
    const options = [answer, ...Array.from(wrongSet)];
    for (let i = options.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(0, i + 1);
      [options[i], options[j]] = [options[j], options[i]];
    }
    const token = crypto.randomBytes(4).toString('hex');
    const existing = this.pendingHumanChallenges.get(userId);
    const resolvedPendingSvcId = pendingSvcId ?? existing?.pendingSvcId;
    const challenge = { token, answer, a, b, pendingSvcId: resolvedPendingSvcId };
    this.pendingHumanChallenges.set(userId, challenge);
    return { ...challenge, options };
  }

  private async sendHumanVerificationChallenge(
    from: TelegramUser,
    chatId: number,
    editMessageId?: number,
    pendingSvcId?: number
  ): Promise<void> {
    const challenge = this.generateHumanChallenge(from.id, pendingSvcId);
    const firstName = (from.first_name || 'عزيزي المستخدم').replace(/[*_`[\]()]/g, '');
    const text =
      '🛡️ *التحقق الأمني — أثبت أنك لست روبوت*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `أهلاً بك يا *${firstName}*! 👋\n` +
      'كإجراء أمان لحماية البوت للمستخدمين الجدد، يرجى حل المسألة البسيطة التالية:\n\n' +
      `🔢 *كم ناتج:*  \`${challenge.a} + ${challenge.b} = ؟\`\n\n` +
      '👇 اضغط على الإجابة الصحيحة أدناه للمتابعة إلى الاشتراك الإجباري وخدمات البوت:';

    const kb: InlineKeyboard = [
      [
        {
          text: `✅ ${challenge.options[0]}`,
          callback_data: `vh_${challenge.token}_${challenge.options[0]}`,
          style: 'primary',
        },
        {
          text: `✅ ${challenge.options[1]}`,
          callback_data: `vh_${challenge.token}_${challenge.options[1]}`,
          style: 'primary',
        },
      ],
      [
        {
          text: `✅ ${challenge.options[2]}`,
          callback_data: `vh_${challenge.token}_${challenge.options[2]}`,
          style: 'primary',
        },
        {
          text: `✅ ${challenge.options[3]}`,
          callback_data: `vh_${challenge.token}_${challenge.options[3]}`,
          style: 'primary',
        },
      ],
      [{ text: '🔄 تحديث السؤال', callback_data: 'vh_refresh', style: 'success' }],
    ];

    await this.sendOrEdit(chatId, editMessageId, text, kb, 'Markdown');
  }

  // ==================== Keyboards ====================
  private getMainMenuKeyboard(userId: number): InlineKeyboard {
    const showHero = db.getSetting('show_herosms_section', '1') === '1';
    const showJap = db.getSetting('show_jap_section', '1') === '1';
    const heroLabel = db.getSetting('herosms_section_label', '📱 جميع برمجيات الأرقام الفورية');
    const japLabel = db.getSetting('jap_section_label', '🚀 جميع خدمات السوشيال ميديا');
    const navAdmin = db.getDefaultNavButton('admin_panel');

    return buildTelegramMainMenuKeyboard(db.getBotButtons(false), {
      isAdmin: userId === ADMIN_ID,
      showHero,
      showJap,
      heroLabel,
      japLabel,
      adminLabel: navAdmin.label,
      adminStyle: navAdmin.style,
      showAdminButton: navAdmin.is_active,
    });
  }

  private getBackMainButtonRow(): InlineKeyboard {
    const nav = db.getDefaultNavButton('back_main');
    if (!nav.is_active) return [];
    const btn: InlineKeyboardButton = { text: nav.label, callback_data: 'main_menu' };
    if (nav.style) btn.style = nav.style;
    return [[btn]];
  }

  private getBackCategoriesButtonRow(): InlineKeyboard {
    const nav = db.getDefaultNavButton('back_categories');
    if (!nav.is_active) return [];
    const btn: InlineKeyboardButton = { text: nav.label, callback_data: 'categories_menu' };
    if (nav.style) btn.style = nav.style;
    return [[btn]];
  }

  private getUserCurrency(userOrId?: number | UserRecord | null): CurrencyConfig {
    if (userOrId && typeof userOrId === 'object') {
      return db.getUserCurrency(userOrId.telegram_id);
    }
    if (typeof userOrId === 'number' && Number.isFinite(userOrId)) {
      return db.getUserCurrency(userOrId);
    }
    return db.getDefaultCurrency();
  }

  private fmtMoney(amountUsd: number, userOrId?: number | UserRecord | null): string {
    return formatCurrencyAmount(amountUsd, this.getUserCurrency(userOrId));
  }

  private buildTemplateVars(
    user?: UserRecord | null,
    extra?: Partial<ServiceReplyTemplateVars>
  ): ServiceReplyTemplateVars {
    return {
      serviceName: extra?.serviceName ?? '',
      categoryName: extra?.categoryName,
      providerName: extra?.providerName,
      description: extra?.description,
      price: extra?.price ?? 0,
      minAmount: extra?.minAmount,
      maxAmount: extra?.maxAmount,
      balance: user?.balance ?? 0,
      userName: user?.first_name || user?.username || 'العميل',
      accountId: user?.account_id,
      telegramId: user?.telegram_id,
      adminId: ADMIN_ID,
      currency: this.getUserCurrency(user),
    };
  }

  private getNeutralPackageLabel(providerId: string, category?: 'sms' | 'smm'): string {
    switch (providerId) {
      case 'herosms':
        return 'برمجيات الأرقام الفورية';
      case 'grizzlysms':
        return 'برمجيات الأرقام (باقة 2)';
      case 'smspool':
        return 'برمجيات الأرقام (باقة 3)';
      case 'fivesim':
        return 'برمجيات الأرقام (باقة 4)';
      case 'vaksms':
        return 'برمجيات الأرقام (باقة 5)';
      case 'jap':
        return 'خدمات السوشيال ميديا';
      case 'smmkings':
        return 'خدمات السوشيال (باقة 2)';
      case 'peakerr':
        return 'خدمات السوشيال (باقة 3)';
      case 'bulkfollows':
        return 'خدمات السوشيال (باقة 4)';
      default:
        return category === 'sms' ? 'برمجيات الأرقام الفورية' : 'خدمات السوشيال ميديا';
    }
  }

  private getUserBrowseContext(userId: number) {
    let ctx = this.userBrowseContext.get(userId);
    if (!ctx) {
      ctx = {};
      this.userBrowseContext.set(userId, ctx);
    }
    return ctx;
  }

  private buildFooterNavRows(
    backBtn?: { text: string; callback_data: string } | null
  ): InlineKeyboard {
    const navMain = db.getDefaultNavButton('back_main');
    const style = navMain.style ?? 'danger';
    if (!backBtn || !backBtn.callback_data || backBtn.callback_data === 'main_menu') {
      return this.getBackMainButtonRow();
    }
    const row: InlineKeyboardButton[] = [
      { text: backBtn.text, callback_data: backBtn.callback_data, style },
    ];
    if (navMain.is_active) {
      row.push({ text: navMain.label, callback_data: 'main_menu', style });
    }
    return [row];
  }

  private recordNavHub(
    userId: number,
    callbackData: string,
    label: string
  ): { callbackData: string; label: string } | null {
    const existing = this.userNavStack.get(userId) ?? [];
    const existingIdx = existing.findIndex((item) => item.callbackData === callbackData);
    if (existingIdx >= 0) {
      const next = existing.slice(0, existingIdx + 1);
      this.userNavStack.set(userId, next);
      return existingIdx > 0 ? next[existingIdx - 1] : null;
    }
    const next = [...existing, { callbackData, label }].slice(-8);
    this.userNavStack.set(userId, next);
    return next.length >= 2 ? next[next.length - 2] : null;
  }

  private formatContextualBackLabel(rawLabel: string): string {
    const clean = rawLabel.trim();
    if (clean.startsWith('⬅️') || clean.startsWith('🔙')) {
      return clean;
    }
    return `⬅️ رجوع إلى ${clean.slice(0, 24)}`;
  }

  private getContextualBackRows(
    userId: number,
    fallbackParent?: { callbackData: string; label: string } | null
  ): InlineKeyboard {
    const stack = this.userNavStack.get(userId) ?? [];
    const origin =
      fallbackParent !== undefined
        ? fallbackParent
        : stack.length > 0
          ? stack[stack.length - 1]
          : null;

    if (!origin || !origin.callbackData || origin.callbackData === 'main_menu') {
      return this.getBackMainButtonRow();
    }

    const navMain = db.getDefaultNavButton('back_main');
    const style = navMain.style ?? 'danger';
    const row: InlineKeyboardButton[] = [
      {
        text: this.formatContextualBackLabel(origin.label),
        callback_data: origin.callbackData,
        style,
      },
    ];
    if (navMain.is_active) {
      row.push({ text: navMain.label, callback_data: 'main_menu', style });
    }
    return [row];
  }

  private getBuiltinButtonCustomReply(targetValue: string, user?: UserRecord): string | null {
    const btn = db
      .getBotButtons(true)
      .find(
        (b) =>
          b.target_type === 'builtin' &&
          b.target_value === targetValue &&
          Boolean(b.reply_message?.trim())
      );
    if (!btn?.reply_message) return null;
    return renderServiceReplyMessage(
      btn.reply_message,
      this.buildTemplateVars(user, {
        serviceName: btn.label,
        categoryName: btn.label,
        price: 0,
      })
    );
  }

  private isMaintenanceActiveForUser(userId: number): boolean {
    return userId !== ADMIN_ID && db.isMaintenanceModeEnabled();
  }

  private async sendMaintenanceNotice(chatId: number, callbackId?: string): Promise<void> {
    const body = db.getMaintenanceMessage();
    if (callbackId) {
      await this.answerCallback(
        callbackId,
        '🛠️ البوت في حالة صيانة حالياً وستعود الخدمة بأقرب وقت.',
        true
      );
    }
    await this.sendMessage(
      chatId,
      `🛠️ البوت في حالة صيانة حالياً\n━━━━━━━━━━━━━━━━━━\n${body}`
    );
  }

  private getAdminDashboardKeyboard(): InlineKeyboard {
    const maintOn = db.isMaintenanceModeEnabled();
    return [
      [
        {
          text: maintOn ? '🟢 إيقاف الصيانة (تشغيل البوت)' : '🛠️ تفعيل وضع الصيانة',
          callback_data: 'adm_toggle_maintenance',
          style: maintOn ? 'success' : 'danger',
        },
      ],
      [
        {
          text: '🎛️ إدارة أزرار البوت (إضافة / حذف / ربط خدمة)',
          callback_data: 'adm_manage_buttons',
          style: 'primary',
        },
      ],
      [
        { text: '📁 إدارة الأقسام', callback_data: 'adm_manage_cats', style: 'primary' },
        { text: '🏷️ إدارة الخدمات والأسعار', callback_data: 'adm_manage_services', style: 'primary' },
      ],
      [
        { text: '💳 بيانات طرق الدفع', callback_data: 'adm_manage_payments', style: 'primary' },
        { text: '📝 نصوص ورسائل البوت', callback_data: 'adm_manage_texts', style: 'primary' },
      ],
      [
        { text: '🔍 استعلام وإدارة مستخدم', callback_data: 'adm_start_lookup_user', style: 'primary' },
        { text: '💰 تعديل رصيد مستخدم', callback_data: 'adm_start_edit_bal', style: 'primary' },
      ],
      [
        { text: '🔌 إعدادات بوابة الأرقام', callback_data: 'adm_herosms_menu', style: 'primary' },
        { text: '🚀 إعدادات بوابة السوشيال', callback_data: 'adm_jap_menu', style: 'primary' },
      ],
      [
        { text: '📢 إذاعة عامة (Broadcast)', callback_data: 'adm_start_broadcast', style: 'success' },
        { text: '🔗 قنوات الاشتراك الإجباري', callback_data: 'adm_manage_channels', style: 'primary' },
      ],
      [{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
    ];
  }

  // ==================== Main Update Dispatcher ====================
  async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.pre_checkout_query) {
      await this.handlePreCheckoutQuery(update.pre_checkout_query);
      return;
    }
    if (update.message) {
      await this.handleMessage(update.message);
      return;
    }
    if (update.callback_query) {
      const cq = update.callback_query;
      const rateCheck = db.checkAndRecordTelegramCallbackRateLimit(cq.from.id, cq.data ?? '');
      if (!rateCheck.allowed) {
        await this.answerCallback(
          cq.id,
          `⏳ تم تقييد الضغط المتكرر مؤقتاً لحماية البوت. يرجى الانتظار ${rateCheck.retryAfterSec} ثانية.`,
          true
        );
        return;
      }
      const lockKey = `${cq.from.id}:${cq.message?.message_id ?? 0}:${cq.data ?? ''}`;
      if (cq.data && this.inflightCallbacks.has(lockKey)) {
        await this.answerCallback(cq.id, '⏳ جاري تنفيذ طلبك بالفعل، يرجى الانتظار لحظة...');
        return;
      }
      if (cq.data) this.inflightCallbacks.add(lockKey);
      try {
        await this.handleCallbackQuery(cq);
      } catch (err) {
        console.error('[TelegramBot] Callback error:', err);
        await this.answerCallback(
          cq.id,
          '⚠️ حدث خطأ مؤقت أثناء معالجة الطلب. حاول مرة أخرى.',
          true
        );
      } finally {
        if (cq.data) this.inflightCallbacks.delete(lockKey);
      }
    }
  }

  // ==================== Message Handler ====================
  private async handleMessage(msg: TelegramMessage): Promise<void> {
    const from = msg.from;
    if (!from) return;
    const chatId = msg.chat.id;
    const text = (msg.text || '').trim();

    if (msg.successful_payment) {
      await this.handleSuccessfulStarsPayment(msg, msg.successful_payment);
      return;
    }

    if (this.isMaintenanceActiveForUser(from.id)) {
      this.conversations.delete(from.id);
      await this.sendMaintenanceNotice(chatId);
      return;
    }

    if (text.startsWith('/')) {
      const resolved = resolveIncomingBotCommand(text, db.getBotCommands(true));
      if (resolved.isSlashCommand) {
        if (resolved.isDisabled) {
          await this.sendMessage(
            chatId,
            `⚠️ الأمر /${resolved.commandName} معطّل حالياً من قبل الإدارة.`
          );
          return;
        }

        if (resolved.matched) {
          await this.executeSavedBotCommand(resolved.matched, from, chatId, resolved.argsText);
          return;
        }

        // Fallback safety for /start or /cancel even if removed from DB
        if (resolved.commandName === 'cancel') {
          const hadConv = this.conversations.delete(from.id);
          this.pendingNewButtonLabel.delete(from.id);
          this.pendingNewServices.delete(from.id);
          const backRow = this.getBackMainButtonRow();
          await this.sendMessage(
            chatId,
            hadConv
              ? 'تم إلغاء العملية بنجاح. يمكنك العودة للقائمة الرئيسية أدناه أو عبر /start'
              : 'لا توجد عملية نشطة حالياً. أرسل /start للقائمة الرئيسية.',
            backRow.length > 0
              ? backRow
              : [[{ text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'primary' }]]
          );
          return;
        }
        if (resolved.commandName === 'orders' || resolved.commandName === 'myorders') {
          this.conversations.delete(from.id);
          this.userNavStack.delete(from.id);
          this.userBrowseContext.delete(from.id);
          const user = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');
          if (user.is_banned && from.id !== ADMIN_ID) {
            await this.sendMessage(chatId, '⛔ عذراً، حسابك محظور من استخدام البوت. يرجى التواصل مع الإدارة.');
            return;
          }
          if (this.needsHumanVerification(user)) {
            await this.sendHumanVerificationChallenge(from, chatId);
            return;
          }
          const { subscribed, missing } = await this.checkUserSubscriptions(from.id);
          if (!subscribed) {
            await this.sendMessage(
              chatId,
              this.getSubscriptionText(),
              this.getJoinChannelKeyboard(missing),
              'Markdown'
            );
            return;
          }
          await this.renderOrdersScreen(chatId, undefined, user, 0);
          return;
        }
        if (resolved.commandName === 'start') {
          this.conversations.delete(from.id);
          this.pendingNewButtonLabel.delete(from.id);
          this.pendingNewServices.delete(from.id);
          this.userNavStack.delete(from.id);
          this.userBrowseContext.delete(from.id);
          const args = resolved.argsText.trim();
          if (args.startsWith('svc_')) {
            const svcId = Number.parseInt(args.replace('svc_', ''), 10);
            if (Number.isFinite(svcId) && svcId > 0) {
              const user = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');
              if (user.is_banned && from.id !== ADMIN_ID) {
                await this.sendMessage(chatId, '⛔ عذراً، حسابك محظور من استخدام البوت. يرجى التواصل مع الإدارة.');
                return;
              }
              if (this.needsHumanVerification(user)) {
                await this.sendHumanVerificationChallenge(from, chatId, undefined, svcId);
                return;
              }
              const { subscribed, missing } = await this.checkUserSubscriptions(from.id);
              if (!subscribed) {
                this.pendingServiceRedirects.set(from.id, svcId);
                await this.sendMessage(
                  chatId,
                  this.getSubscriptionText(),
                  this.getJoinChannelKeyboard(missing),
                  'Markdown'
                );
                return;
              }
              await this.renderServiceView(chatId, undefined, user, svcId);
              return;
            }
          }
          let refId: number | null = null;
          if (args) {
            const clean = args.split(/\s+/)[0].replace(/^ref_/, '').replace(/^PLUS-/, '');
            if (/^\d+$/.test(clean)) refId = Number.parseInt(clean, 10);
          }
          await this.showMainMenu(from, chatId, undefined, refId);
          return;
        }

        const fallbackUser = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');
        if (this.needsHumanVerification(fallbackUser)) {
          await this.sendHumanVerificationChallenge(from, chatId);
          return;
        }
        await this.sendMessage(
          chatId,
          `⚠️ الأمر \`/${resolved.commandName}\` غير مسجل.\nأرسل /help لعرض الأوامر المتاحة أو اضغط للعودة للقائمة الرئيسية.`,
          this.getBackMainButtonRow(),
          'Markdown'
        );
        return;
      }
    }

    // Active multi-step conversation handling
    const state = this.conversations.get(from.id);
    if (state) {
      const convUser = db.getUser(from.id);
      if (convUser && this.needsHumanVerification(convUser)) {
        this.conversations.delete(from.id);
        await this.sendHumanVerificationChallenge(from, chatId);
        return;
      }
      await this.handleConversationStep(msg, from, state);
      return;
    }

    // Direct text triggers for quick order tracking
    const cleanMsg = text.trim();
    const cleanLower = cleanMsg.toLowerCase();
    if (
      cleanMsg === 'طلباتي' ||
      cleanMsg === '📦 طلباتي' ||
      cleanMsg === 'الطلبات' ||
      cleanMsg === 'سجل طلباتي' ||
      cleanMsg === 'سجل الطلبات' ||
      cleanLower === 'my orders' ||
      cleanLower === 'orders'
    ) {
      this.conversations.delete(from.id);
      this.userNavStack.delete(from.id);
      this.userBrowseContext.delete(from.id);
      const user = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');
      if (user.is_banned && from.id !== ADMIN_ID) {
        await this.sendMessage(chatId, '⛔ عذراً، حسابك محظور من استخدام البوت. يرجى التواصل مع الإدارة.');
        return;
      }
      if (this.needsHumanVerification(user)) {
        await this.sendHumanVerificationChallenge(from, chatId);
        return;
      }
      const { subscribed, missing } = await this.checkUserSubscriptions(from.id);
      if (!subscribed) {
        await this.sendMessage(
          chatId,
          this.getSubscriptionText(),
          this.getJoinChannelKeyboard(missing),
          'Markdown'
        );
        return;
      }
      await this.renderOrdersScreen(chatId, undefined, user, 0);
      return;
    }
  }

  private async executeSavedBotCommand(
    cmd: BotCommandRecord,
    from: TelegramUser,
    chatId: number,
    argsText: string
  ): Promise<void> {
    const commandName = cmd.command.toLowerCase();

    if (cmd.action_type === 'builtin' && cmd.action_value === 'cancel_action') {
      const hadConv = this.conversations.delete(from.id);
      this.pendingNewButtonLabel.delete(from.id);
      this.pendingNewServices.delete(from.id);
      const backRow = this.getBackMainButtonRow();
      await this.sendMessage(
        chatId,
        cmd.reply_message?.trim() ||
          (hadConv
            ? 'تم إلغاء العملية بنجاح. يمكنك العودة للقائمة الرئيسية أدناه أو عبر /start'
            : 'لا توجد عملية نشطة حالياً. أرسل /start للقائمة الرئيسية.'),
        backRow.length > 0
          ? backRow
          : [[{ text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'primary' }]]
      );
      return;
    }

    if (cmd.action_type === 'builtin' && cmd.action_value === 'main_menu') {
      this.conversations.delete(from.id);
      this.pendingNewButtonLabel.delete(from.id);
      this.pendingNewServices.delete(from.id);
      this.userNavStack.delete(from.id);
      this.userBrowseContext.delete(from.id);
      let refId: number | null = null;
      if (argsText) {
        const clean = argsText.split(/\s+/)[0].replace(/^ref_/, '').replace(/^PLUS-/, '');
        if (/^\d+$/.test(clean)) refId = Number.parseInt(clean, 10);
      }
      await this.showMainMenu(from, chatId, undefined, refId);
      return;
    }

    if (
      cmd.scope === 'admin' ||
      (cmd.action_type === 'builtin' && cmd.action_value === 'admin_panel') ||
      commandName === 'admin'
    ) {
      this.conversations.delete(from.id);
      this.pendingNewButtonLabel.delete(from.id);
      this.pendingNewServices.delete(from.id);
      this.userNavStack.delete(from.id);
      this.userBrowseContext.delete(from.id);
      if (from.id !== ADMIN_ID) {
        await this.sendMessage(chatId, '⛔ ليس لديك صلاحية الوصول لهذه اللوحة.');
        return;
      }
      await this.showAdminDashboard(chatId);
      return;
    }

    const user = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');
    if (user.is_banned && from.id !== ADMIN_ID) {
      await this.sendMessage(chatId, '⛔ عذراً، حسابك محظور من استخدام البوت. يرجى التواصل مع الإدارة.');
      return;
    }

    if (this.needsHumanVerification(user)) {
      await this.sendHumanVerificationChallenge(from, chatId);
      return;
    }

    const { subscribed, missing } = await this.checkUserSubscriptions(from.id);
    if (!subscribed) {
      await this.sendMessage(
        chatId,
        this.getSubscriptionText(),
        this.getJoinChannelKeyboard(missing),
        'Markdown'
      );
      return;
    }

    this.conversations.delete(from.id);
    this.pendingNewButtonLabel.delete(from.id);
    this.pendingNewServices.delete(from.id);
    this.userNavStack.delete(from.id);
    this.userBrowseContext.delete(from.id);

    if (cmd.action_type === 'text') {
      const rendered =
        renderServiceReplyMessage(
          cmd.reply_message || cmd.description,
          this.buildTemplateVars(user, { serviceName: `/${cmd.command}`, price: 0 })
        ) || cmd.description;
      await this.sendMessage(chatId, rendered, this.getBackMainButtonRow());
      return;
    }

    if (cmd.action_type === 'category') {
      const catId = Number.parseInt(cmd.action_value, 10);
      await this.renderCategoryView(chatId, undefined, user, catId, undefined, from.id === ADMIN_ID);
      return;
    }

    if (cmd.action_type === 'service') {
      const svcId = Number.parseInt(cmd.action_value, 10);
      await this.renderServiceView(chatId, undefined, user, svcId);
      return;
    }

    if (cmd.action_type === 'provider') {
      const provDef = getProviderDefinition(cmd.action_value.trim().toLowerCase());
      if (!provDef) {
        await this.sendMessage(chatId, '⚠️ القسم المربوط بهذا الأمر غير متاح حالياً.');
        return;
      }
      if (provDef.id === 'herosms') {
        await this.showHeroSmsAppsPage(chatId, undefined, 0, '');
      } else if (provDef.id === 'jap') {
        await this.showJapCategoriesPage(chatId, undefined, 0);
      } else if (provDef.category === 'sms') {
        await this.showMultiProviderSmsAppsPage(chatId, undefined, provDef.id, 0, '');
      } else {
        await this.showMultiProviderSmmCategoriesPage(chatId, undefined, provDef.id, 0);
      }
      return;
    }

    // Builtin routes
    switch (cmd.action_value) {
      case 'categories_menu':
        await this.renderCategoriesMenuScreen(chatId, undefined, from.id === ADMIN_ID);
        return;
      case 'my_orders':
        await this.renderOrdersScreen(chatId, undefined, user);
        return;
      case 'my_profile':
        await this.renderProfileScreen(chatId, undefined, user);
        return;
      case 'deposit_menu':
        await this.renderDepositMenuScreen(chatId, undefined, user);
        return;
      case 'all_api_providers':
        await this.renderAllProvidersScreen(chatId, undefined);
        return;
      case 'stars_menu':
        await this.renderTelegramStarsMenu(chatId, undefined, user);
        return;
      case 'my_referral':
        await this.renderReferralScreen(chatId, undefined, user);
        return;
      case 'currency_menu':
        await this.renderCurrencySelectorScreen(chatId, undefined, user);
        return;
      case 'contact_support':
        await this.renderSupportScreen(chatId, undefined, user);
        return;
      case 'help_menu':
        await this.renderHelpScreen(chatId, undefined);
        return;
      case 'quick_buy':
        await this.executeQuickBuyCommand(from, chatId, user, argsText);
        return;
      default:
        await this.showMainMenu(from, chatId, undefined, null);
    }
  }

  private async executeQuickBuyCommand(
    _from: TelegramUser,
    chatId: number,
    user: UserRecord,
    argsText: string
  ): Promise<void> {
    const parts = argsText.split(/\s+/).filter(Boolean);
    if (parts.length < 2) {
      await this.sendMessage(
        chatId,
        '⚡ *الشراء السريع بالأوامر (/buy):*\n' +
          '━━━━━━━━━━━━━━━━━━\n' +
          'الصيغة: `/buy <كود الخدمة> <كود الدولة>`\n\n' +
          '📌 *أمثلة جاهزة:*\n' +
          '• `/buy wa 53` (واتساب السعودية)\n' +
          '• `/buy wa 187` (واتساب أمريكا)\n' +
          '• `/buy tg 16` (تليجرام بريطانيا)\n\n' +
          'أو اختر من أزرار القائمة الرئيسية أدناه:',
        (() => {
          const back = this.getBackMainButtonRow();
          return back.length > 0 ? back : [[{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }]];
        })(),
        'Markdown'
      );
      return;
    }

    const serviceCode = parts[0].toLowerCase();
    const countryId = parts[1];
    const requestedProvider = (parts[2] || 'herosms').toLowerCase();
    const provDef = getProviderDefinition(requestedProvider);
    if (!provDef || provDef.category !== 'sms') {
      await this.sendMessage(
        chatId,
        '⚠️ الخدمة المحددة غير معروفة. يرجى التأكد من الرمز والمحاولة مرة أخرى.',
        undefined,
        'Markdown'
      );
      return;
    }

    const unitPrice = 0.75;
    if (user.balance < unitPrice) {
      await this.sendMessage(
        chatId,
        `⚠️ رصيدك الحالي (${this.fmtMoney(user.balance, user)}) أقل من الحد الأدنى المطلوب للشراء (${this.fmtMoney(unitPrice, user)}).`,
        [[{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }]]
      );
      return;
    }

    const execRes = await executeProviderSmsOrder(provDef.id, {
      serviceCode,
      countryId,
      allowSimulationWhenUnconfigured: false,
      avoidPhones: db.getAllAvoidPhones(),
      maxDuplicateRetries: 5,
    });

    if (!execRes.ok || !execRes.activationId || !execRes.phoneNumber) {
      await this.sendMessage(
        chatId,
        `⚠️ ${execRes.error || 'تعذر استخراج الرقم المطلوب حالياً.'}\nلم يتم خصم أي رصيد.`
      );
      return;
    }

    const order = db.createOrder({
      userId: user.telegram_id,
      serviceId: 0,
      serviceNameOverride: `${serviceCode.toUpperCase()} (${countryId})`,
      apiTypeOverride: 'sms',
      targetLink: `+${execRes.phoneNumber} (Act: ${execRes.activationId})`,
      quantity: 1,
      cost: unitPrice,
      activationId: execRes.activationId,
      phoneNumber: `+${execRes.phoneNumber}`,
      smsServiceCode: serviceCode,
      smsCountryId: countryId,
      providerId: provDef.id,
      providerName: provDef.name,
      providerCost: execRes.providerCost ?? null,
      activationExpiresAt: execRes.activationExpiresAt ?? null,
      canGetAnotherSms: execRes.canGetAnotherSms ?? null,
    });
    if (!order) {
      await this.sendMessage(chatId, '⚠️ فشل إنشاء الطلب بسبب عدم كفاية الرصيد.');
      return;
    }
    const remBal = db.getUser(user.telegram_id)?.balance ?? 0;
    await this.sendSmsOrderCard(
      chatId,
      '📱 *تم حجز الرقم عبر الأمر السريع بنجاح!*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
        `📞 *الرقم:* \`+${execRes.phoneNumber}\`\n` +
        `💰 *المخصوم:* \`${this.fmtMoney(unitPrice, user)}\` (المتبقي: \`${this.fmtMoney(remBal, user)}\`)`,
      order.id
    );
  }

  private async renderCurrencySelectorScreen(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord
  ): Promise<void> {
    const activeCurrencies = db.getCurrencies(false);
    const current = this.getUserCurrency(user);

    const kb: InlineKeyboard = activeCurrencies.map((c) => [
      {
        text: c.code === current.code ? `✅ ${c.buttonLabel}` : c.buttonLabel,
        callback_data: `set_currency_${c.code}`,
        style: 'success',
      },
    ]);
    kb.push(...this.getContextualBackRows(user.telegram_id));

    const text =
      '💲 *اختر عملتك:*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `💳 *العملة الحالية:* ${current.name}\n` +
      `💵 *رصيدك الحالي:* \`${formatCurrencyAmount(user.balance, current)}\``;

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async renderHelpScreen(chatId: number, msgId: number | undefined): Promise<void> {
    const activePublic = db
      .getBotCommands(false)
      .filter((c) => c.scope === 'public');
    let text = '📖 *دليل أوامر البوت السريعة:*\n━━━━━━━━━━━━━━━━━━\n';
    for (const c of activePublic) {
      text += `• \`/${c.command}\` — ${c.description}\n`;
    }
    text += '\n💡 يمكنك أيضاً استخدام الأزرار التفاعلية في القائمة الرئيسية.';
    await this.sendOrEdit(
      chatId,
      msgId,
      text,
      this.getBackMainButtonRow(),
      'Markdown'
    );
  }

  private async renderProfileScreen(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord
  ): Promise<void> {
    const parentOrigin = this.recordNavHub(user.telegram_id, 'my_profile', 'حسابي ومحفظتي');
    const refStats = db.getReferralStats(user.telegram_id);
    const activeCurrency = this.getUserCurrency(user);
    const customIntro = this.getBuiltinButtonCustomReply('my_profile', user);
    const text =
      (customIntro ? `${customIntro}\n━━━━━━━━━━━━━━━━━━\n` : '') +
      '👤 *ملف الحساب والمحفظة:*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🆔 *معرّف حسابك في البوت (ID):* \`${user.account_id}\`\n` +
      `🆔 *معرّف تيليجرام:* \`${user.telegram_id}\`\n` +
      `👤 *الاسم:* ${user.first_name}\n` +
      `💵 *الرصيد المتاح:* \`${this.fmtMoney(user.balance, user)}\`\n` +
      `💲 *العملة المختارة:* ${activeCurrency.name}\n` +
      `👥 *عدد الإحالات الناجحة:* \`${refStats.count}\` مستخدم\n` +
      `🎁 *أرباح الإحالات:* \`${this.fmtMoney(refStats.earnings, user)}\`\n` +
      `📅 *تاريخ الانضمام:* \`${user.created_at.slice(0, 10)}\`\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `💡 يمكنك مشاركة معرف حسابك \`${user.account_id}\` مع الإدارة عند شحن الرصيد يدوياً.`;

    await this.sendOrEdit(
      chatId,
      msgId,
      text,
      [
        [
          { text: '💳 شحن رصيد الآن', callback_data: 'deposit_menu', style: 'success' },
          { text: '💲 تغيير العملة', callback_data: 'currency_menu', style: 'primary' },
        ],
        [{ text: '📦 سجل طلباتي', callback_data: 'my_orders', style: 'success' }],
        ...this.getContextualBackRows(user.telegram_id, parentOrigin),
      ],
      'Markdown'
    );
  }

  private async renderReferralScreen(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord
  ): Promise<void> {
    const refLink = `https://t.me/${this.botUsername}?start=ref_${user.telegram_id}`;
    const refStats = db.getReferralStats(user.telegram_id);
    const rewardVal = db.getReferralReward();
    const cur = this.getUserCurrency(user);
    const rewardFmt = formatCurrencyAmount(rewardVal, cur);
    const earningsFmt = formatCurrencyAmount(refStats.earnings, cur);
    const rewardNum = formatCurrencyNumericValue(rewardVal, cur);
    const earningsNum = formatCurrencyNumericValue(refStats.earnings, cur);
    const customRef =
      this.getBuiltinButtonCustomReply('my_referral', user) ||
      db.getSetting('referral_text', '').trim();
    const text = customRef
      ? renderServiceReplyMessage(
          (cur.code !== 'USD'
            ? customRef
                .replaceAll('${reward}', rewardFmt)
                .replaceAll('${earnings}', earningsFmt)
                .replaceAll('{reward}', rewardFmt)
                .replaceAll('{earnings}', earningsFmt)
            : customRef
                .replaceAll('{reward}', rewardNum)
                .replaceAll('{earnings}', earningsNum)
          )
            .replaceAll('{link}', refLink)
            .replaceAll('{count}', String(refStats.count)),
          this.buildTemplateVars(user, { serviceName: 'نظام الإحالة', price: rewardVal })
        ) || customRef
      : `👥 *نظام الإحالة ومكافآت الأصدقاء:*\n━━━━━━━━━━━━━━━━━━\nاحصل على *${rewardFmt}* رصيد مجاني عن كل صديق ينضم عبر رابطك!\n\n🔗 *رابط الدعوة:*\n\`${refLink}\`\n\n📊 المدعوون: \`${refStats.count}\` | الأرباح: \`${earningsFmt}\``;

    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${encodeURIComponent('افضل بوت لشحن الالعاب والارقام الوهمية والسوشيال ميديا 🎁')}`;
    await this.sendOrEdit(
      chatId,
      msgId,
      text,
      [
        [{ text: '📲 مشاركة الرابط مع الأصدقاء', url: shareUrl, style: 'success' }],
        ...this.getContextualBackRows(user.telegram_id),
      ],
      'Markdown'
    );
  }

  private async renderOrdersScreen(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord,
    page = 0
  ): Promise<void> {
    const allOrders = db.getUserOrders(user.telegram_id, 50);
    const customIntro = this.getBuiltinButtonCustomReply('my_orders', user);
    let text: string = customIntro ? `${customIntro}\n━━━━━━━━━━━━━━━━━━\n` : '';
    const kb: InlineKeyboard = [];
    if (allOrders.length === 0) {
      text +=
        '📦 *سجل طلباتك:*\n\nليس لديك أي طلبات سابقة حتى الآن. يمكنك تصفح الخدمات والطلب فوراً!';
      kb.push([
        { text: '🌐 تصفح الخدمات المباشرة', callback_data: 'all_api_providers', style: 'success' },
        { text: '💳 شحن الرصيد', callback_data: 'deposit_menu', style: 'primary' },
      ]);
    } else {
      const perPage = 5;
      const totalPages = Math.max(1, Math.ceil(allOrders.length / perPage));
      const safePage = Math.min(Math.max(0, page), totalPages - 1);
      const orders = allOrders.slice(safePage * perPage, (safePage + 1) * perPage);
      const statusMap: Record<string, string> = {
        pending: '⏳ قيد الانتظار',
        processing: '⚙️ قيد التنفيذ',
        completed: '✅ مكتمل',
        cancelled: '❌ ملغي ومسترد',
      };
      text +=
        totalPages > 1
          ? `📦 *سجل طلباتك* (صفحة ${safePage + 1} من ${totalPages} — الإجمالي: ${allOrders.length}):\n━━━━━━━━━━━━━━━━━━\n`
          : '📦 *آخر طلباتك المسجلة:*\n━━━━━━━━━━━━━━━━━━\n';
      for (const o of orders) {
        text +=
          `🔹 *طلب #${o.id}* | ${o.service_name}\n` +
          `• الكمية: \`${o.quantity}\` | التكلفة: \`${this.fmtMoney(o.cost, user)}\`\n` +
          `• الحالة: ${statusMap[o.status] || o.status}\n`;

        if ((o.api_type === 'smm' || o.external_order_id) && o.status !== 'cancelled') {
          const tracking = computeSmmTrackingSummary({
            quantity: o.quantity,
            startCount: o.smm_start_count,
            remains: o.smm_remains,
            providerStatus: o.smm_provider_status,
            fallbackOrderStatus: o.status,
          });
          if (tracking.deliveredCount !== null) {
            text +=
              `• كمية الوصول: \`${tracking.deliveredCount.toLocaleString('en-US')}\` / \`${o.quantity.toLocaleString('en-US')}\` (${tracking.progressPct}%) | المتبقية: \`${tracking.remainsText}\`\n`;
          }
          kb.push([
            {
              text: `🔍 متابعة الوصول والمتبقي #${o.id}`,
              callback_data: `check_smm_${o.id}`,
              style: 'primary',
            },
          ]);
        }

        text += `• الرابط/الهدف: \`${o.target_link}\`\n\n`;
      }
      if (totalPages > 1) {
        const navRow: InlineKeyboardButton[] = [];
        if (safePage > 0) {
          navRow.push({ text: '➡️ السابق', callback_data: `my_orders_p_${safePage - 1}`, style: 'primary' });
        }
        navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `my_orders_p_${safePage}`, style: 'primary' });
        if (safePage < totalPages - 1) {
          navRow.push({ text: 'التالي ⬅️', callback_data: `my_orders_p_${safePage + 1}`, style: 'primary' });
        }
        kb.push(navRow);
      }
      kb.push([
        { text: '🔄 تحديث حالة الطلبات', callback_data: `my_orders_p_${safePage}`, style: 'primary' },
      ]);
    }
    kb.push(...this.getContextualBackRows(user.telegram_id));
    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async renderSupportScreen(
    chatId: number,
    msgId: number | undefined,
    user?: UserRecord
  ): Promise<void> {
    const customSupport =
      this.getBuiltinButtonCustomReply('contact_support', user) ||
      db.getSetting('support_text', '').trim();
    const text = customSupport
      ? renderServiceReplyMessage(
          customSupport,
          this.buildTemplateVars(user, { serviceName: 'الدعم الفني', price: 0 })
        ) || customSupport
      : `💬 *الدعم الفني وخدمة العملاء:*\n━━━━━━━━━━━━━━━━━━\nفريق الدعم متواجد لخدمتك على مدار الساعة.\n🆔 معرف الأدمن: \`${ADMIN_ID}\``;

    await this.sendOrEdit(
      chatId,
      msgId,
      text,
      [
        [{ text: '💬 مراسلة المشرف الآن', url: `tg://user?id=${ADMIN_ID}`, style: 'primary' }],
        ...this.getContextualBackRows(user?.telegram_id ?? chatId),
      ],
      'Markdown'
    );
  }

  private async renderDepositMenuScreen(
    chatId: number,
    msgId: number | undefined,
    user?: UserRecord
  ): Promise<void> {
    const currencies = db.getCurrencies(false);
    const userPrefCode = this.getUserCurrency(user).code;
    const rawDepositText =
      this.getBuiltinButtonCustomReply('deposit_menu', user) ||
      db.getSetting(
        'deposit_text',
        '💳 *بوابة شحن الرصيد:*\nاختر أولاً *نوع العملة* التي ستقوم بالتحويل بها لإظهار طرق الدفع المتاحة:'
      );
    const baseText =
      renderServiceReplyMessage(
        rawDepositText,
        this.buildTemplateVars(user, { serviceName: 'شحن الرصيد', price: 0 })
      ) || rawDepositText;

    const ratesSummary = currencies
      .map((c) => `• *${c.name}*: \`$1 = ${c.ratePerUsd} ${c.symbol}\``)
      .join('\n');

    const text =
      `${baseText}\n━━━━━━━━━━━━━━━━━━\n` +
      '💱 *خطوة 1 من 2 — حدد نوع العملة التي ستحول بها:*\n' +
      `${ratesSummary}`;

    const kb: InlineKeyboard = [];
    if (this.isStarsTopupEnabled()) {
      kb.push([
        {
          text: '⭐ شحن فوري عبر نجوم تيليجرام (XTR)',
          callback_data: 'stars_pay_menu',
          style: 'primary',
        },
      ]);
    }
    for (const c of currencies) {
      kb.push([
        {
          text: `${c.code === userPrefCode ? '✅' : '💱'} ${c.buttonLabel}`,
          callback_data: `dep_curr_${c.code}`,
          style: 'success' as const,
        },
      ]);
    }
    kb.push(...this.getContextualBackRows(user?.telegram_id ?? chatId));
    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private resolveDepositCurrency(currencyCode: string | undefined, user?: UserRecord): CurrencyConfig {
    const active = db.getCurrencies(false);
    const code = (currencyCode || '').trim().toUpperCase();
    return (
      active.find((c) => c.code === code) ??
      active.find((c) => c.code === this.getUserCurrency(user).code) ??
      active[0] ??
      db.getDefaultCurrency()
    );
  }

  private async renderDepositMethodsForCurrency(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord | undefined,
    currencyCode: string
  ): Promise<void> {
    const currency = this.resolveDepositCurrency(currencyCode, user);
    const methods = db.getPaymentMethods();
    const text =
      '💳 *بوابة شحن الرصيد — خطوة 2 من 2:*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `💱 *العملة المختارة للشحن:* ${currency.name}\n` +
      `📊 *سعر الصرف المعتمد:* \`$1 = ${currency.ratePerUsd} ${currency.symbol}\`\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      'اختر الآن طريقة الدفع المناسبة لك لإظهار بيانات التحويل:';

    const kb: InlineKeyboard = [];
    if (this.isStarsTopupEnabled()) {
      kb.push([
        {
          text: '⭐ شحن فوري عبر نجوم تيليجرام (XTR)',
          callback_data: 'stars_pay_menu',
          style: 'primary',
        },
      ]);
    }
    for (const [k, v] of Object.entries(methods)) {
      kb.push([
        { text: `💵 ${v.title}`, callback_data: `dep_m_${currency.code}__${k}`, style: 'success' },
      ]);
    }
    kb.push([{ text: '🔄 تغيير نوع العملة', callback_data: 'deposit_menu', style: 'primary' }]);
    kb.push(...this.getContextualBackRows(user?.telegram_id ?? chatId));
    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async completeTelegramDepositSubmission(params: {
    chatId: number;
    from: TelegramUser;
    methodKey: string;
    currencyCode: string;
    originalAmount: number;
    photoId: string;
    caption: string;
    isPhoto: boolean;
  }): Promise<void> {
    const user = db.getUser(params.from.id) ?? undefined;
    const currency = this.resolveDepositCurrency(params.currencyCode, user);
    const amountUsd =
      currency.code === 'USD'
        ? roundUsdPrecision(params.originalAmount)
        : roundUsdPrecision(params.originalAmount / currency.ratePerUsd);

    if (!Number.isFinite(amountUsd) || amountUsd < 0.00001) {
      await this.sendMessage(
        params.chatId,
        '⚠️ المبلغ المحول يعادل أقل من الحد الأدنى المسموح ($0.00001). يرجى إدخال مبلغ صحيح.'
      );
      return;
    }

    const methodTitle = db.getPaymentMethods()[params.methodKey]?.title || params.methodKey;
    const dep = db.createDeposit(
      params.from.id,
      methodTitle,
      amountUsd,
      params.caption || 'إيصال مرفق عبر تيليجرام',
      params.photoId,
      {
        currencyCode: currency.code,
        currencyName: currency.name,
        currencySymbol: currency.symbol,
        originalAmount: roundUsdPrecision(params.originalAmount),
        exchangeRate: currency.ratePerUsd,
      }
    );
    this.conversations.delete(params.from.id);

    const origFmt = formatCurrencyAmountNumeric(params.originalAmount, currency.decimals);
    const usdFmt = formatUsdPrice(amountUsd);
    const currencyDetailsLine =
      currency.code === 'USD'
        ? `💰 *المبلغ المحول:* \`$${usdFmt}\``
        : `💱 *عملة التحويل:* ${currency.name} (\`$1 = ${currency.ratePerUsd} ${currency.symbol}\`)\n` +
          `💵 *المبلغ المحول:* \`${origFmt} ${currency.symbol}\`\n` +
          `💰 *المعادل المضاف بالدولار:* \`$${usdFmt}\``;

    await this.sendMessage(
      params.chatId,
      `✅ *تم استلام طلب شحن الرصيد بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم الطلب:* \`#${dep.id}\`\n💳 *الطريقة:* ${methodTitle}\n${currencyDetailsLine}\n⏳ طلبك قيد المراجعة لدى الإدارة.`,
      [
        [
          { text: '👤 حسابي ومحفظتي', callback_data: 'my_profile', style: 'primary' },
          { text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
        ],
      ],
      'Markdown'
    );

    const adminCurrencyLine =
      currency.code === 'USD'
        ? `💰 المبلغ: $${usdFmt}`
        : `💱 العملة: ${currency.name} ($1 = ${currency.ratePerUsd} ${currency.symbol})\n` +
          `💵 المبلغ المحول: ${origFmt} ${currency.symbol}\n` +
          `💰 المعادل بالدولار: $${usdFmt}`;

    const adminCaption =
      `🔔 طلب شحن رصيد جديد!\n🔢 رقم الطلب: #${dep.id}\n👤 المستخدم: ${params.from.first_name || 'مستخدم'} (@${params.from.username || 'بدون معرف'})\n🆔 معرّف تيليجرام: ${params.from.id}\n💳 الطريقة: ${methodTitle}\n${adminCurrencyLine}\n📝 ملاحظات: ${params.caption || 'لا يوجد'}`;

    const adminKb: InlineKeyboard = [
      [
        { text: '✅ موافقة وإيداع الرصيد', callback_data: `adm_appr_dep_${dep.id}`, style: 'success' },
        { text: '❌ رفض الطلب', callback_data: `adm_rejc_dep_${dep.id}`, style: 'danger' },
      ],
    ];

    if (params.isPhoto) {
      await this.apiCall('sendPhoto', {
        chat_id: ADMIN_ID,
        photo: params.photoId,
        caption: adminCaption,
        reply_markup: { inline_keyboard: adminKb },
      });
    } else {
      await this.sendMessage(ADMIN_ID, adminCaption, adminKb);
    }
  }

  private async renderCategoriesMenuScreen(
    chatId: number,
    msgId: number | undefined,
    isAdmin = false
  ): Promise<void> {
    if (!isAdmin) {
      await this.sendOrEdit(
        chatId,
        msgId,
        'ℹ️ *الأقسام مخفية عن المستخدمين*\n━━━━━━━━━━━━━━━━━━\nتظهر الأقسام في لوحة الإدارة للاختبار والتجربة فقط.\nيمكنك الطلب مباشرة عبر أزرار الخدمات في القائمة الرئيسية للبوت.',
        this.getBackMainButtonRow(),
        'Markdown'
      );
      return;
    }

    const categories = db.getCategories();
    const allButtons = db.getBotButtons(true);
    const findSystemBtn = (targetVal: string) =>
      allButtons.find((b) => b.target_type === 'builtin' && b.target_value === targetVal);

    const heroBtn = findSystemBtn('herosms_apps_p_0');
    const japBtn = findSystemBtn('jap_cats_p_0');
    const grizzlyBtn = findSystemBtn('mp_sms_grizzlysms_p_0');
    const poolBtn = findSystemBtn('mp_sms_smspool_p_0');
    const kingsBtn = findSystemBtn('mp_smm_smmkings_cats_p_0');

    const showHero =
      db.getSetting('show_herosms_section', '1') === '1' && (heroBtn ? heroBtn.is_active : true);
    const showJap =
      db.getSetting('show_jap_section', '1') === '1' && (japBtn ? japBtn.is_active : true);
    const heroLabel =
      heroBtn?.label?.trim() || db.getSetting('herosms_section_label', '📱 جميع برمجيات الأرقام الفورية');
    const japLabel =
      japBtn?.label?.trim() || db.getSetting('jap_section_label', '🚀 جميع خدمات السوشيال ميديا');

    const parentOrigin = this.recordNavHub(
      chatId,
      'categories_menu',
      'الأقسام والخدمات'
    );
    const menuHeaderRaw =
      this.getBuiltinButtonCustomReply('categories_menu') ||
      db.getSetting(
        'categories_menu_text',
        '🧪 *أقسام الاختبار والتجربة (وضع المشرف فقط):*\n━━━━━━━━━━━━━━━━━━\nاختر القسم لاختبار خدماته قبل إضافتها لأزرار البوت:'
      );
    const menuHeader =
      renderServiceReplyMessage(
        menuHeaderRaw,
        this.buildTemplateVars(db.getUser(chatId), { serviceName: 'الأقسام والخدمات', price: 0 })
      ) || menuHeaderRaw;

    const kb: InlineKeyboard = [];
    const providerRow: InlineKeyboardButton[] = [];
    if (showHero) providerRow.push({ text: heroLabel, callback_data: 'herosms_apps_p_0', style: 'success' });
    if (showJap) providerRow.push({ text: japLabel, callback_data: 'jap_cats_p_0', style: 'success' });
    if (providerRow.length > 0) kb.push(providerRow);

    const extraSmsRow: InlineKeyboardButton[] = [];
    if (!grizzlyBtn || grizzlyBtn.is_active) {
      extraSmsRow.push({
        text: grizzlyBtn?.label?.trim() || '📲 برمجيات الأرقام (باقة 2)',
        callback_data: 'mp_sms_grizzlysms_p_0',
        style: 'success',
      });
    }
    if (!poolBtn || poolBtn.is_active) {
      extraSmsRow.push({
        text: poolBtn?.label?.trim() || '🛡️ برمجيات الأرقام (باقة 3)',
        callback_data: 'mp_sms_smspool_p_0',
        style: 'success',
      });
    }
    if (extraSmsRow.length > 0) kb.push(extraSmsRow);

    if (!kingsBtn || kingsBtn.is_active) {
      kb.push([
        {
          text: kingsBtn?.label?.trim() || '👑 خدمات السوشيال (باقة 2)',
          callback_data: 'mp_smm_smmkings_cats_p_0',
          style: 'success',
        },
      ]);
    }

    kb.push(
      ...categories.map((c) => [{ text: `${c.icon} ${c.name}`, callback_data: `cat_${c.id}`, style: 'success' as const }]),
      ...this.getContextualBackRows(chatId, parentOrigin)
    );

    const emptyNote =
      categories.length === 0 && !showHero && !showJap
        ? '\n\n⚠️ لا توجد أقسام اختبار نشطة حالياً.'
        : '';
    await this.sendOrEdit(chatId, msgId, `${menuHeader}${emptyNote}`, kb, 'Markdown');
  }

  private async renderAllProvidersScreen(chatId: number, msgId: number | undefined): Promise<void> {
    const parentOrigin = this.recordNavHub(
      chatId,
      'all_api_providers',
      'الأقسام المباشرة'
    );
    const summary = await fetchAllProvidersCatalogSummary(false);
    const total = summary.reduce((acc, s) => acc + s.totalServices, 0);
    const customIntro = this.getBuiltinButtonCustomReply('all_api_providers');
    let text =
      (customIntro ? `${customIntro}\n━━━━━━━━━━━━━━━━━━\n` : '') +
      '🌐 *جميع الأقسام والخدمات المباشرة*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `📊 *إجمالي الخدمات المتوفرة:* \`${total.toLocaleString()}\` خدمة\n\n`;
    for (const p of summary) {
      const icon = p.category === 'sms' ? '📱' : '🚀';
      const status =
        p.configured
          ? `✅ متاح (${p.totalServices.toLocaleString()} خدمة)`
          : p.publicCatalogAvailable
            ? `🌐 متاح (${p.totalServices.toLocaleString()} خدمة)`
            : '⏳ قيد التجهيز';
      const pkgLabel = this.getNeutralPackageLabel(p.providerId, p.category);
      text += `${icon} *${pkgLabel}:* ${status}\n`;
    }
    text += '\n💡 اضغط على أي باقة أدناه لتصفح جميع خدماتها الحية والطلب مباشرة:';
    await this.sendOrEdit(
      chatId,
      msgId,
      text,
      [
        [
          { text: '📲 برمجيات الأرقام (باقة 2)', callback_data: 'mp_sms_grizzlysms_p_0', style: 'success' },
          { text: '🛡️ برمجيات الأرقام (باقة 3)', callback_data: 'mp_sms_smspool_p_0', style: 'success' },
        ],
        [
          { text: '👑 خدمات السوشيال (باقة 2)', callback_data: 'mp_smm_smmkings_cats_p_0', style: 'success' },
          { text: '🌐 برمجيات الأرقام (باقة 4)', callback_data: 'mp_sms_fivesim_p_0', style: 'success' },
        ],
        [
          { text: '📱 برمجيات الأرقام الفورية', callback_data: 'herosms_apps_p_0', style: 'success' },
          { text: '🚀 خدمات السوشيال ميديا', callback_data: 'jap_cats_p_0', style: 'success' },
        ],
        ...this.getContextualBackRows(chatId, parentOrigin),
      ],
      'Markdown'
    );
  }

  private async renderCategoryView(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord,
    catId: number,
    callbackId?: string,
    isAdmin = user.telegram_id === ADMIN_ID
  ): Promise<void> {
    if (!isAdmin) {
      if (callbackId) {
        await this.answerCallback(
          callbackId,
          '⚠️ الأقسام مخفية عن المستخدمين — يرجى الاختيار من أزرار القائمة الرئيسية.',
          true
        );
      } else {
        await this.sendOrEdit(
          chatId,
          msgId,
          '⚠️ الأقسام مخفية عن المستخدمين وتظهر في لوحة الإدارة فقط للاختبار. يرجى الطلب عبر أزرار القائمة الرئيسية.',
          this.getBackMainButtonRow()
        );
      }
      return;
    }

    const cat = db.getCategoryById(catId);
    if (!cat || !cat.is_active) {
      if (callbackId) {
        await this.answerCallback(callbackId, '⚠️ هذا القسم مخفي أو غير متاح حالياً.', true);
      } else {
        await this.sendMessage(chatId, '⚠️ هذا القسم مخفي أو غير متاح حالياً.');
      }
      return;
    }
    if (callbackId) await this.answerCallback(callbackId);
    this.recordNavHub(user.telegram_id, `cat_${catId}`, cat.name);
    const services = db.getServicesByCategory(catId);
    const kb: InlineKeyboard = services.map((s) => [
      {
        text: `${s.name} — ${this.fmtMoney(s.price, user)}`,
        callback_data: `svc_${s.id}`,
        style: 'success',
      },
    ]);
    kb.push(...this.getBackCategoriesButtonRow());
    const matchedCatBtn = db
      .getBotButtons()
      .find(
        (b) =>
          b.is_active &&
          b.target_type === 'category' &&
          b.target_value.trim() === String(catId) &&
          Boolean(b.reply_message?.trim())
      );
    const customCatReply = matchedCatBtn?.reply_message
      ? renderServiceReplyMessage(
          matchedCatBtn.reply_message,
          this.buildTemplateVars(user, {
            serviceName: cat.name,
            categoryName: cat.name,
            description: cat.description,
            price: 0,
          })
        )
      : null;
    const introText =
      customCatReply || cat.description || 'اختر الخدمة المطلوبة لعرض التفاصيل وتأكيد الطلب:';
    const emptyNote =
      services.length === 0 ? '\n\n⚠️ لا توجد خدمات ظاهرة في هذا القسم حالياً.' : '';
    await this.sendOrEdit(
      chatId,
      msgId,
      customCatReply
        ? `📂 قسم: ${cat.icon} ${cat.name}\n━━━━━━━━━━━━━━━━━━\n${introText}${emptyNote}`
        : `📂 *قسم: ${cat.icon} ${cat.name}*\n━━━━━━━━━━━━━━━━━━\n${introText}${emptyNote}`,
      kb,
      customCatReply ? undefined : 'Markdown'
    );
  }

  private async renderServiceView(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord,
    svcId: number,
    callbackId?: string
  ): Promise<void> {
    const svc = db.getServiceById(svcId);
    const parentCat = svc && svc.category_id > 0 ? db.getCategoryById(svc.category_id) : null;
    if (!svc || !svc.is_active) {
      if (callbackId) {
        await this.answerCallback(callbackId, '⚠️ هذه الخدمة مخفية أو غير متوفرة حالياً.', true);
      } else {
        await this.sendMessage(chatId, '⚠️ هذه الخدمة مخفية أو غير متوفرة حالياً.');
      }
      return;
    }
    if (callbackId) await this.answerCallback(callbackId);
    if (isTelegramStarsService(svc)) {
      await this.startTelegramStarsPackageStep(chatId, msgId, user, svc.id);
      return;
    }
    const linkedProvider = resolveProviderForService(svc);
    const activeSvcButtons = db
      .getBotButtons(false)
      .filter((b) => b.target_type === 'service' && b.target_value.trim() === String(svcId));
    const matchedReplyBtn = activeSvcButtons.find((b) => Boolean(b.reply_message?.trim()));
    const matchedSubmenuChildBtn = activeSvcButtons.find((b) => b.parent_button_id != null);
    const structuralParentBtn =
      matchedSubmenuChildBtn?.parent_button_id != null
        ? db.getBotButtonById(matchedSubmenuChildBtn.parent_button_id)
        : null;
    const navStack = this.userNavStack.get(user.telegram_id) ?? [];
    const stackTop = navStack.length > 0 ? navStack[navStack.length - 1] : null;
    const contextualBackParent =
      stackTop &&
      (stackTop.callbackData.startsWith('submenu_btn_') ||
        (user.telegram_id === ADMIN_ID && stackTop.callbackData.startsWith('cat_')))
        ? stackTop
        : structuralParentBtn && structuralParentBtn.is_active
          ? {
              callbackData: `submenu_btn_${structuralParentBtn.id}`,
              label: structuralParentBtn.label,
            }
          : null;

    const activeCurrency = this.getUserCurrency(user);
    const customTemplate = matchedReplyBtn?.reply_message?.trim() || svc.reply_message?.trim() || null;
    const renderedCustomReply = customTemplate
      ? renderServiceReplyMessage(
          customTemplate,
          this.buildTemplateVars(user, {
            serviceName: svc.name,
            categoryName: parentCat?.name || 'خدمة مباشرة',
            providerName: 'تنفيذ مباشر',
            description: svc.description,
            price: svc.price,
            minAmount: svc.min_amount,
            maxAmount: svc.max_amount,
          })
        )
      : null;

    let text: string;
    const kb: InlineKeyboard = [];
    if (renderedCustomReply) {
      text =
        `${renderedCustomReply}\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `💲 السعر: ${formatCurrencyAmount(svc.price, activeCurrency)} | 💳 رصيدك: ${formatCurrencyAmount(user.balance, activeCurrency)}\n\n`;
      if (user.balance < svc.price) {
        text += '⚠️ تنبيه: رصيدك الحالي أقل من سعر هذه الخدمة. يرجى شحن الرصيد أولاً.';
        kb.push([{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }]);
      } else {
        text += 'اضغط على «✅ تأكيد الشراء» للمتابعة.';
        kb.push([{ text: '✅ تأكيد الشراء', callback_data: `order_start_${svc.id}`, style: 'success' }]);
      }
      kb.push(...this.getContextualBackRows(user.telegram_id, contextualBackParent));
      await this.sendOrEdit(chatId, msgId, text, kb);
      return;
    }

    text =
      `🏷️ *الخدمة:* ${svc.name}\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `📝 *الوصف:* ${svc.description || 'تنفيذ تلقائي وسريع'}\n` +
      `💲 *السعر:* \`${formatCurrencyAmount(svc.price, activeCurrency)}\`\n` +
      `📊 *الحد الأدنى / الأقصى:* \`${svc.min_amount}\` — \`${svc.max_amount}\`\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `💳 *رصيدك:* \`${formatCurrencyAmount(user.balance, activeCurrency)}\`\n\n`;

    if (user.balance < svc.price) {
      text += '⚠️ *تنبيه:* رصيدك الحالي أقل من سعر هذه الخدمة. يرجى شحن الرصيد أولاً.';
      kb.push([{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }]);
    } else {
      text += 'اضغط على «تأكيد وطلب الخدمة» للمتابعة.';
      kb.push([{ text: '⚡ تأكيد وطلب الخدمة الآن', callback_data: `order_start_${svc.id}`, style: 'success' }]);
    }
    kb.push(...this.getContextualBackRows(user.telegram_id, contextualBackParent));
    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async showMainMenu(
    from: TelegramUser,
    chatId: number,
    editMessageId?: number,
    referrerId: number | null = null
  ): Promise<void> {
    const dbUser = db.getOrCreateUser(
      from.id,
      from.username || '',
      from.first_name || 'مستخدم',
      referrerId
    );

    if (dbUser.is_banned && from.id !== ADMIN_ID) {
      const bannedText = '⛔ عذراً، حسابك محظور من استخدام البوت. يرجى التواصل مع الإدارة.';
      await this.sendOrEdit(chatId, editMessageId, bannedText);
      return;
    }

    if (this.needsHumanVerification(dbUser)) {
      await this.sendHumanVerificationChallenge(from, chatId, editMessageId);
      return;
    }

    const { subscribed, missing } = await this.checkUserSubscriptions(from.id);
    if (!subscribed) {
      const subText = this.getSubscriptionText();
      const subKb = this.getJoinChannelKeyboard(missing);
      await this.sendOrEdit(chatId, editMessageId, subText, subKb, 'Markdown');
      return;
    }

    const kb = this.getMainMenuKeyboard(from.id);
    const activeCurrency = this.getUserCurrency(dbUser);
    const balFormatted = formatCurrencyAmount(dbUser.balance, activeCurrency);
    const balNumeric = formatCurrencyNumericValue(dbUser.balance, activeCurrency);
    const customWelcome = db.getSetting('welcome_text', '').trim();
    const levelLabel = from.id === ADMIN_ID ? 'المشرف العام 👑' : 'عادي 🔰';
    const defaultWelcome =
      `👋 *أهلاً بك يا ${dbUser.first_name}!* 🌟\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `💰 *الرصيد المتوفر:* \`${balFormatted}\`\n` +
      `🆔 *معرّف الحساب:* \`${dbUser.account_id}\`\n` +
      `🎚️ *المستوى:* ${levelLabel}\n` +
      `💲 *العملة:* ${activeCurrency.name}\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      (kb.length > 0
        ? '👇 يمكنك التحكم بالبوت عبر الأزرار في الأسفل:'
        : '⚙️ جاري إعداد أزرار وخدمات البوت من لوحة التحكم...');

    const welcomeText = customWelcome
      ? renderServiceReplyMessage(
          customWelcome,
          this.buildTemplateVars(dbUser, { serviceName: 'القائمة الرئيسية', price: 0 })
        ) || customWelcome
      : defaultWelcome;

    this.userNavStack.delete(from.id);
    this.userBrowseContext.delete(from.id);
    await this.sendOrEdit(chatId, editMessageId, welcomeText, kb, 'Markdown');
  }

  private async showAdminDashboard(chatId: number, editMessageId?: number): Promise<void> {
    const stats = db.getTotalStats();
    const maintStatus = db.isMaintenanceModeEnabled()
      ? '🔴 مفعّل (البوت في الصيانة للعملاء)'
      : '🟢 متوقف (البوت يعمل بشكل طبيعي)';
    const text =
      '⚙️ *لوحة تحكم الإدارة العليا (Admin Dashboard):*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🛠️ *حالة الصيانة:* ${maintStatus}\n` +
      `👥 *إجمالي المستخدمين:* \`${stats.total_users}\` مستخدم\n` +
      `📦 *إجمالي الطلبات:* \`${stats.total_orders}\` طلب\n` +
      `💵 *حجم مبيعات الخدمات:* \`$${formatUsdPrice(stats.orders_volume)}\`\n` +
      `💳 *طلبات الشحن المقبولة:* \`${stats.approved_deposits}\` طلب\n` +
      `💰 *إجمالي مبالغ الإيداعات:* \`$${formatUsdPrice(stats.deposits_volume)}\`\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      'اختر الإجراء المطلوب تنفيذه:';

    const kb = this.getAdminDashboardKeyboard();
    if (editMessageId) await this.editMessage(chatId, editMessageId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
  }

  // ==================== Callback Query Handler ====================
  private async handleCallbackQuery(cq: TelegramCallbackQuery): Promise<void> {
    const data = cq.data || '';
    const from = cq.from;
    const chatId = cq.message?.chat.id;
    const msgId = cq.message?.message_id;
    if (!chatId || !msgId) {
      await this.answerCallback(cq.id);
      return;
    }

    const user = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');

    if (user.is_banned && from.id !== ADMIN_ID) {
      await this.answerCallback(cq.id, '⛔ حسابك محظور من استخدام البوت.', true);
      return;
    }

    if (this.isMaintenanceActiveForUser(from.id)) {
      this.conversations.delete(from.id);
      await this.sendMaintenanceNotice(chatId, cq.id);
      return;
    }

    // Human verification buttons (must run before verification lock)
    if (data === 'vh_refresh') {
      if (!this.needsHumanVerification(user)) {
        await this.answerCallback(cq.id, '✅ حسابك متحقق منه مسبقاً.');
        await this.showMainMenu(from, chatId, msgId);
        return;
      }
      await this.answerCallback(cq.id, '🔄 تم تحديث سؤال التحقق.');
      await this.sendHumanVerificationChallenge(from, chatId, msgId);
      return;
    }

    if (data.startsWith('vh_')) {
      if (!this.needsHumanVerification(user)) {
        await this.answerCallback(cq.id, '✅ حسابك متحقق منه مسبقاً!');
        await this.showMainMenu(from, chatId, msgId);
        return;
      }
      const parts = data.split('_');
      const token = parts[1];
      const chosen = Number.parseInt(parts[2] ?? '', 10);
      const challenge = this.pendingHumanChallenges.get(from.id);
      if (!challenge || challenge.token !== token || !Number.isFinite(chosen)) {
        await this.answerCallback(cq.id, '⚠️ انتهت صلاحية السؤال، تم إنشاء سؤال جديد.', true);
        await this.sendHumanVerificationChallenge(from, chatId, msgId);
        return;
      }
      if (chosen !== challenge.answer) {
        await this.answerCallback(cq.id, '❌ إجابة خاطئة! حاول مرة أخرى في السؤال الجديد.', true);
        await this.sendHumanVerificationChallenge(from, chatId, msgId, challenge.pendingSvcId);
        return;
      }

      const pendingSvcId = challenge.pendingSvcId;
      this.pendingHumanChallenges.delete(from.id);
      const verifiedUser = db.setUserHumanVerified(from.id, true) ?? user;
      await this.answerCallback(cq.id, '✅ تم التحقق بنجاح! أهلاً بك في البوت.', true);

      const { subscribed, missing } = await this.checkUserSubscriptions(from.id, true);
      if (!subscribed) {
        if (pendingSvcId) {
          this.pendingServiceRedirects.set(from.id, pendingSvcId);
        }
        await this.editMessage(
          chatId,
          msgId,
          '✅ *تم التحقق أنك لست روبوت بنجاح!*\n━━━━━━━━━━━━━━━━━━\n' + this.getSubscriptionText(),
          this.getJoinChannelKeyboard(missing),
          'Markdown'
        );
        return;
      }
      if (pendingSvcId) {
        await this.renderServiceView(chatId, msgId, verifiedUser, pendingSvcId);
        return;
      }
      await this.showMainMenu(from, chatId, msgId);
      return;
    }

    if (this.needsHumanVerification(user)) {
      await this.answerCallback(cq.id, '🛡️ يرجى إكمال التحقق أنك لست روبوت أولاً.', true);
      await this.sendHumanVerificationChallenge(from, chatId, msgId);
      return;
    }

    // Subscription verification button
    if (data === 'check_subscription') {
      const { subscribed, missing } = await this.checkUserSubscriptions(from.id, true);
      if (subscribed) {
        const pendingSvcId = this.pendingServiceRedirects.get(from.id);
        this.pendingServiceRedirects.delete(from.id);
        if (pendingSvcId) {
          await this.answerCallback(cq.id, 'تم التحقق بنجاح! جاري فتح الخدمة...', true);
          await this.renderServiceView(chatId, msgId, user, pendingSvcId);
          return;
        }
        await this.answerCallback(cq.id, 'تم التحقق بنجاح! مرحباً بك.', true);
        await this.showMainMenu(from, chatId, msgId);
      } else {
        await this.answerCallback(
          cq.id,
          '⚠️ لم يتم العثور على اشتراكك في جميع القنوات/المجموعات بعد!',
          true
        );
        await this.editMessage(
          chatId,
          msgId,
          this.getSubscriptionText(),
          this.getJoinChannelKeyboard(missing),
          'Markdown'
        );
      }
      return;
    }

    // Clear lingering text-input states whenever the user clicks a screen navigation / non-passive button
    const passiveCardCallbacks =
      data.startsWith('chk_sms_') ||
      data.startsWith('check_sms_') ||
      data.startsWith('swap_sms_') ||
      data.startsWith('cncl_sms_') ||
      data.startsWith('cancel_sms_') ||
      data.startsWith('copy_sms_') ||
      data.startsWith('adm_appr_dep_') ||
      data.startsWith('adm_rejc_dep_') ||
      data === 'adm_check_herosms_bal' ||
      data === 'adm_check_jap_bal';

    if (!passiveCardCallbacks) {
      this.conversations.delete(from.id);
      if (!data.startsWith('adm_addbtn_')) {
        this.pendingNewButtonLabel.delete(from.id);
      }
      if (!data.startsWith('adm_addsvc_')) {
        this.pendingNewServices.delete(from.id);
      }
    }

    // ---- User Navigation ----
    if (data === 'main_menu' || data === 'nav_main') {
      this.conversations.delete(from.id);
      this.userNavStack.delete(from.id);
      this.userBrowseContext.delete(from.id);
      await this.answerCallback(cq.id);
      await this.showMainMenu(from, chatId, msgId);
      return;
    }

    if (data === 'cancel_conv') {
      this.conversations.delete(from.id);
      this.userNavStack.delete(from.id);
      this.userBrowseContext.delete(from.id);
      await this.answerCallback(cq.id, 'تم إلغاء العملية والعودة للقائمة.');
      await this.showMainMenu(from, chatId, msgId);
      return;
    }

    if (data.startsWith('cancel_conv_svc_')) {
      this.conversations.delete(from.id);
      const svcId = Number.parseInt(data.replace('cancel_conv_svc_', ''), 10);
      await this.answerCallback(cq.id, 'تم إلغاء العملية.');
      if (Number.isFinite(svcId) && svcId > 0) {
        await this.renderServiceView(chatId, msgId, user, svcId);
      } else {
        await this.showMainMenu(from, chatId, msgId);
      }
      return;
    }

    if (data === 'my_profile') {
      await this.answerCallback(cq.id);
      await this.renderProfileScreen(chatId, msgId, user);
      return;
    }

    if (data === 'my_referral') {
      await this.answerCallback(cq.id);
      await this.renderReferralScreen(chatId, msgId, user);
      return;
    }

    if (data === 'my_orders' || data.startsWith('my_orders_p_')) {
      await this.answerCallback(cq.id);
      const page = data.startsWith('my_orders_p_')
        ? Math.max(0, Number.parseInt(data.replace('my_orders_p_', ''), 10) || 0)
        : 0;
      await this.renderOrdersScreen(chatId, msgId, user, page);
      return;
    }

    if (data === 'contact_support') {
      await this.answerCallback(cq.id);
      await this.renderSupportScreen(chatId, msgId, user);
      return;
    }

    if (data === 'currency_menu') {
      await this.answerCallback(cq.id);
      await this.renderCurrencySelectorScreen(chatId, msgId, user);
      return;
    }

    if (data.startsWith('set_currency_')) {
      const code = data.replace('set_currency_', '').trim();
      const updated = db.setUserPreferredCurrency(from.id, code);
      if (!updated) {
        await this.answerCallback(cq.id, '⚠️ هذه العملة غير مفعّلة حالياً.', true);
        return;
      }
      await this.answerCallback(cq.id, `✅ تم تغيير العملة إلى ${updated.currency.name}`);
      await this.renderCurrencySelectorScreen(chatId, msgId, updated.user);
      return;
    }

    // ---- Telegram Stars Flow ----
    if (data === 'stars_menu') {
      await this.answerCallback(cq.id);
      this.conversations.delete(from.id);
      this.pendingStarsOrders.delete(from.id);
      await this.renderTelegramStarsMenu(chatId, msgId, user);
      return;
    }

    if (data.startsWith('stars_pkg_')) {
      const svcId = Number.parseInt(data.replace('stars_pkg_', ''), 10);
      if (!Number.isInteger(svcId) || svcId <= 0) {
        await this.answerCallback(cq.id, '⚠️ باقة غير صالحة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      await this.startTelegramStarsPackageStep(chatId, msgId, user, svcId);
      return;
    }

    if (data.startsWith('stars_self_')) {
      const svcId = Number.parseInt(data.replace('stars_self_', ''), 10);
      const check = normalizeTelegramStarsUsername(from.username || '');
      if (!check.ok) {
        await this.answerCallback(cq.id, '⚠️ حسابك لا يحتوي على معرف @username صالح. أرسله يدوياً.', true);
        return;
      }
      await this.answerCallback(cq.id);
      this.conversations.delete(from.id);
      await this.renderTelegramStarsConfirmScreen(chatId, msgId, user, svcId, check.username, check.display);
      return;
    }

    if (data.startsWith('stars_confirm_')) {
      const svcId = Number.parseInt(data.replace('stars_confirm_', ''), 10);
      await this.executeTelegramStarsOrder(cq.id, chatId, msgId, from, svcId);
      return;
    }

    if (data.startsWith('adm_ord_done_') || data.startsWith('adm_ord_ref_')) {
      if (from.id !== ADMIN_ID) {
        await this.answerCallback(cq.id, '⛔ هذا الإجراء متاح للمشرف العام فقط.', true);
        return;
      }
      const isComplete = data.startsWith('adm_ord_done_');
      const orderId = Number.parseInt(
        data.replace(isComplete ? 'adm_ord_done_' : 'adm_ord_ref_', ''),
        10
      );
      if (!Number.isInteger(orderId) || orderId <= 0) {
        await this.answerCallback(cq.id, '⚠️ رقم طلب غير صالح.', true);
        return;
      }
      if (isComplete) {
        const updated = db.completeManualOrder(orderId);
        if (!updated) {
          await this.answerCallback(cq.id, '⚠️ تم تنفيذ هذا الطلب أو إلغاؤه مسبقاً.', true);
          return;
        }
        await this.answerCallback(cq.id, '✅ تم تأكيد تسليم الطلب وإشعار العميل!');
        await this.editMessage(
          chatId,
          msgId,
          `✅ *تم تسليم الطلب بنجاح (#${updated.id})*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🏷️ *الخدمة:* ${updated.service_name || 'نجوم تيليجرام'}\n` +
            `🎯 *المستلم:* \`${updated.target_link || '-'}\`\n` +
            `💰 *المبلغ:* \`$${updated.cost.toFixed(2)}\``,
          undefined,
          'Markdown'
        );
        await this.sendMessage(
          updated.user_id,
          `🎉 *تم شحن طلبك بنجاح (#${updated.id})!*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `⭐ *الباقة:* ${updated.service_name || 'نجوم تيليجرام'}\n` +
            `🎯 *الحساب المستلم:* \`${updated.target_link || '-'}\`\n` +
            'شكراً لاختيارك متجرنا! 💙',
          [[{ text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' }]],
          'Markdown'
        );
      } else {
        const refunded = db.cancelAndRefundOrder(orderId);
        if (!refunded) {
          await this.answerCallback(cq.id, '⚠️ تم تنفيذ هذا الطلب أو إلغاؤه مسبقاً.', true);
          return;
        }
        const newBal = db.getUser(refunded.user_id)?.balance ?? 0;
        await this.answerCallback(cq.id, '💰 تم إلغاء الطلب واسترداد المبلغ للعميل!');
        await this.editMessage(
          chatId,
          msgId,
          `❌ *تم إلغاء الطلب واسترداد الرصيد (#${refunded.id})*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🏷️ *الخدمة:* ${refunded.service_name || 'نجوم تيليجرام'}\n` +
            `🎯 *المستلم:* \`${refunded.target_link || '-'}\`\n` +
            `💵 *المبلغ المسترد:* \`$${refunded.cost.toFixed(2)}\``,
          undefined,
          'Markdown'
        );
        await this.sendMessage(
          refunded.user_id,
          `💰 *تم إلغاء طلبك واسترداد الرصيد (#${refunded.id})*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `⭐ *الباقة:* ${refunded.service_name || 'نجوم تيليجرام'}\n` +
            `💵 *المبلغ المسترد:* \`${this.fmtMoney(refunded.cost, refunded.user_id)}\`\n` +
            `💳 *رصيدك الحالي:* \`${this.fmtMoney(newBal, refunded.user_id)}\``,
          [[{ text: '⭐ نجوم تيليجرام', callback_data: 'stars_menu', style: 'primary' }]],
          'Markdown'
        );
      }
      return;
    }

    if (data.startsWith('adm_gramix_retry_') || data.startsWith('adm_gramix_check_')) {
      if (from.id !== ADMIN_ID) {
        await this.answerCallback(cq.id, '⛔ هذا الإجراء متاح للمشرف العام فقط.', true);
        return;
      }
      const isRetry = data.startsWith('adm_gramix_retry_');
      const orderId = Number.parseInt(
        data.replace(isRetry ? 'adm_gramix_retry_' : 'adm_gramix_check_', ''),
        10
      );
      if (!Number.isInteger(orderId) || orderId <= 0) {
        await this.answerCallback(cq.id, '⚠️ رقم طلب غير صالح.', true);
        return;
      }
      const order = db.getOrderById(orderId);
      if (!order || order.status === 'cancelled' || order.status === 'completed') {
        await this.answerCallback(cq.id, '⚠️ تم تنفيذ هذا الطلب أو إلغاؤه مسبقاً.', true);
        return;
      }

      if (isRetry) {
        await this.answerCallback(cq.id, '⏳ جاري إعادة إرسال الطلب عبر Gramix...');
        const outcome = await this.dispatchStarsOrderFulfillment(order, {
          notifyAdminOnResult: false,
        });
        if (outcome.status === 'completed') {
          await this.editMessage(
            chatId,
            msgId,
            `✅ *تم تنفيذ الطلب تلقائياً عبر Gramix (#${order.id})*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🆔 *معرف Gramix:* \`${outcome.externalOrderId || '-'}\`\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\``,
            undefined,
            'Markdown'
          );
        } else if (outcome.status === 'processing' && outcome.attempted) {
          await this.editMessage(
            chatId,
            msgId,
            `⏳ *تم إرسال الطلب إلى Gramix وهو قيد التنفيذ (#${order.id})*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🆔 *معرف Gramix:* \`${outcome.externalOrderId || '-'}\`\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\``,
            [
              [
                {
                  text: '🔄 فحص الحالة',
                  callback_data: `adm_gramix_check_${order.id}`,
                  style: 'primary',
                },
              ],
              [
                { text: '✅ تم تسليم النجوم', callback_data: `adm_ord_done_${order.id}`, style: 'success' },
                { text: '❌ إلغاء واسترداد', callback_data: `adm_ord_ref_${order.id}`, style: 'danger' },
              ],
            ],
            'Markdown'
          );
        } else {
          await this.editMessage(
            chatId,
            msgId,
            `⚠️ *تعذر الإرسال عبر Gramix للطلب #${order.id}*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `❗ *السبب:* ${outcome.error || 'خطأ غير محدد'}`,
            [
              [
                {
                  text: '🔁 إعادة المحاولة عبر Gramix',
                  callback_data: `adm_gramix_retry_${order.id}`,
                  style: 'primary',
                },
              ],
              [
                { text: '✅ تم تسليم النجوم', callback_data: `adm_ord_done_${order.id}`, style: 'success' },
                { text: '❌ إلغاء واسترداد', callback_data: `adm_ord_ref_${order.id}`, style: 'danger' },
              ],
            ],
            'Markdown'
          );
        }
      } else {
        if (!order.external_order_id) {
          await this.answerCallback(cq.id, '⚠️ لا يوجد معرف خارجي لهذا الطلب بعد.', true);
          return;
        }
        const statusRes = await gramixClient.getOrder(order.external_order_id);
        if (!statusRes.ok) {
          await this.answerCallback(cq.id, `⚠️ ${statusRes.error.slice(0, 120)}`, true);
          return;
        }
        if (statusRes.status === 'completed') {
          const completed = db.completeManualOrder(order.id);
          await this.answerCallback(cq.id, '✅ تم تأكيد اكتمال الطلب من Gramix!');
          await this.editMessage(
            chatId,
            msgId,
            `✅ *اكتمل تسليم النجوم بنجاح (#${order.id})*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🆔 *معرف Gramix:* \`${statusRes.orderId}\`\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\``,
            undefined,
            'Markdown'
          );
          if (completed) {
            await this.sendMessage(
              completed.user_id,
              `🎉 *تم شحن طلبك بنجاح (#${completed.id})!*\n` +
                '━━━━━━━━━━━━━━━━━━\n' +
                `⭐ *الباقة:* ${completed.service_name || 'نجوم تيليجرام'}\n` +
                `🎯 *الحساب المستلم:* \`${completed.target_link || '-'}\`\n` +
                'شكراً لاختيارك متجرنا! 💙',
              [[{ text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' }]],
              'Markdown'
            );
          }
        } else if (statusRes.status === 'failed') {
          await this.answerCallback(cq.id, `❌ حالة Gramix: ${statusRes.rawStatus}`, true);
        } else {
          await this.answerCallback(cq.id, `⏳ حالة الطلب الآن: ${statusRes.rawStatus}`, true);
        }
      }
      return;
    }

    if (data.startsWith('adm_krab_retry_') || data.startsWith('adm_krab_check_')) {
      if (from.id !== ADMIN_ID) {
        await this.answerCallback(cq.id, '⛔ هذا الإجراء متاح للمشرف العام فقط.', true);
        return;
      }
      const isRetry = data.startsWith('adm_krab_retry_');
      const orderId = Number.parseInt(
        data.replace(isRetry ? 'adm_krab_retry_' : 'adm_krab_check_', ''),
        10
      );
      if (!Number.isInteger(orderId) || orderId <= 0) {
        await this.answerCallback(cq.id, '⚠️ رقم طلب غير صالح.', true);
        return;
      }
      const order = db.getOrderById(orderId);
      if (!order || order.status === 'cancelled' || order.status === 'completed') {
        await this.answerCallback(cq.id, '⚠️ تم تنفيذ هذا الطلب أو إلغاؤه مسبقاً.', true);
        return;
      }

      if (isRetry) {
        await this.answerCallback(cq.id, '⏳ جاري إعادة إرسال الطلب عبر KRAB.GG...');
        const outcome = await this.dispatchStarsOrderFulfillment(order, {
          notifyAdminOnResult: false,
          forceSupplier: 'krab',
        });
        if (outcome.status === 'completed') {
          await this.editMessage(
            chatId,
            msgId,
            `✅ *تم تنفيذ الطلب تلقائياً عبر KRAB.GG (#${order.id})*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🆔 *معرف KRAB.GG:* \`${outcome.externalOrderId || '-'}\`\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\``,
            undefined,
            'Markdown'
          );
        } else if (outcome.status === 'processing' && outcome.attempted) {
          await this.editMessage(
            chatId,
            msgId,
            `⏳ *تم إرسال الطلب إلى KRAB.GG وهو قيد التنفيذ (#${order.id})*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🆔 *معرف KRAB.GG:* \`${outcome.externalOrderId || '-'}\`\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\``,
            [
              [
                {
                  text: '🔄 فحص الحالة',
                  callback_data: `adm_krab_check_${order.id}`,
                  style: 'primary',
                },
              ],
              [
                { text: '✅ تم تسليم النجوم', callback_data: `adm_ord_done_${order.id}`, style: 'success' },
                { text: '❌ إلغاء واسترداد', callback_data: `adm_ord_ref_${order.id}`, style: 'danger' },
              ],
            ],
            'Markdown'
          );
        } else {
          await this.editMessage(
            chatId,
            msgId,
            `⚠️ *تعذر الإرسال عبر KRAB.GG للطلب #${order.id}*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `❗ *السبب:* ${outcome.error || 'خطأ غير محدد'}`,
            [
              [
                {
                  text: '🔁 إعادة المحاولة عبر KRAB.GG',
                  callback_data: `adm_krab_retry_${order.id}`,
                  style: 'primary',
                },
              ],
              [
                { text: '✅ تم تسليم النجوم', callback_data: `adm_ord_done_${order.id}`, style: 'success' },
                { text: '❌ إلغاء واسترداد', callback_data: `adm_ord_ref_${order.id}`, style: 'danger' },
              ],
            ],
            'Markdown'
          );
        }
      } else {
        if (!order.external_order_id) {
          await this.answerCallback(cq.id, '⚠️ لا يوجد معرف خارجي لهذا الطلب بعد.', true);
          return;
        }
        const statusRes = await krabClient.getOrder(order.external_order_id);
        if (!statusRes.ok) {
          await this.answerCallback(cq.id, `⚠️ ${statusRes.error.slice(0, 120)}`, true);
          return;
        }
        if (statusRes.status === 'completed') {
          const completed = db.completeManualOrder(order.id);
          await this.answerCallback(cq.id, '✅ تم تأكيد اكتمال الطلب من KRAB.GG!');
          await this.editMessage(
            chatId,
            msgId,
            `✅ *اكتمل تسليم النجوم بنجاح (#${order.id})*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🆔 *معرف KRAB.GG:* \`${statusRes.orderId}\`\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\``,
            undefined,
            'Markdown'
          );
          if (completed) {
            await this.sendMessage(
              completed.user_id,
              `🎉 *تم شحن طلبك بنجاح (#${completed.id})!*\n` +
                '━━━━━━━━━━━━━━━━━━\n' +
                `⭐ *الباقة:* ${completed.service_name || 'نجوم تيليجرام'}\n` +
                `🎯 *الحساب المستلم:* \`${completed.target_link || '-'}\`\n` +
                'شكراً لاختيارك متجرنا! 💙',
              [[{ text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' }]],
              'Markdown'
            );
          }
        } else if (statusRes.status === 'failed') {
          await this.answerCallback(cq.id, `❌ حالة KRAB.GG: ${statusRes.rawStatus}`, true);
        } else {
          await this.answerCallback(cq.id, `⏳ حالة الطلب الآن: ${statusRes.rawStatus}`, true);
        }
      }
      return;
    }

    // ---- Deposit Menu, Currency & Methods ----
    if (data === 'deposit_menu') {
      await this.answerCallback(cq.id);
      await this.renderDepositMenuScreen(chatId, msgId, user);
      return;
    }

    // ---- Official Telegram Stars (XTR) Wallet Top-Up ----
    if (data === 'stars_pay_menu') {
      await this.answerCallback(cq.id);
      this.conversations.delete(from.id);
      await this.renderStarsTopupMenu(chatId, msgId, user);
      return;
    }

    if (data.startsWith('stars_pay_amt_')) {
      const stars = Number.parseInt(data.replace('stars_pay_amt_', ''), 10);
      if (
        !Number.isInteger(stars) ||
        stars < MIN_STARS_TOPUP_AMOUNT ||
        stars > MAX_STARS_TOPUP_AMOUNT
      ) {
        await this.answerCallback(cq.id, '⚠️ كمية النجوم غير صالحة.', true);
        return;
      }
      await this.answerCallback(cq.id, '⏳ جاري تجهيز فاتورة النجوم الرسمية...');
      await this.sendStarsTopupInvoice(chatId, user, stars);
      return;
    }

    if (data === 'stars_pay_custom') {
      if (!this.isStarsTopupEnabled()) {
        await this.answerCallback(cq.id, '⚠️ الدفع عبر نجوم تيليجرام معطّل حالياً.', true);
        return;
      }
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'stars_pay_custom' });
      const rate = this.getStarsTopupUsdPerStar();
      await this.sendOrEdit(
        chatId,
        msgId,
        '⭐ *شحن مبلغ مخصص عبر نجوم تيليجرام (XTR)*\n' +
          '━━━━━━━━━━━━━━━━━━\n' +
          `💱 *سعر الصرف الحالي:* \`100 ⭐ = $${computeUsdForStars(100, rate).toFixed(2)}\`\n\n` +
          `أرسل الآن عدد النجوم التي تريد الدفع بها (من \`${MIN_STARS_TOPUP_AMOUNT}\` إلى \`${MAX_STARS_TOPUP_AMOUNT.toLocaleString('en-US')}\`):`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'stars_pay_menu', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('dep_curr_')) {
      await this.answerCallback(cq.id);
      const currCode = data.replace('dep_curr_', '').trim();
      await this.renderDepositMethodsForCurrency(chatId, msgId, user, currCode);
      return;
    }

    if (data.startsWith('dep_m_') || data.startsWith('dep_method_')) {
      await this.answerCallback(cq.id);
      let currencyCode = this.getUserCurrency(user).code;
      let key = '';
      if (data.startsWith('dep_m_')) {
        const rawRest = data.slice('dep_m_'.length);
        const sepIdx = rawRest.indexOf('__');
        if (sepIdx !== -1) {
          currencyCode = rawRest.slice(0, sepIdx);
          key = rawRest.slice(sepIdx + 2);
        } else {
          key = rawRest;
        }
      } else {
        key = data.replace('dep_method_', '');
      }
      const currency = this.resolveDepositCurrency(currencyCode, user);
      const method = db.getPaymentMethods()[key];
      if (!method) {
        await this.editMessage(chatId, msgId, 'طريقة دفع غير صالحة.');
        return;
      }
      const text =
        `💳 *بيانات التحويل عبر: ${method.title}*\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `💱 *عملة التحويل المختارة:* ${currency.name}\n` +
        `📊 *سعر الصرف:* \`$1 = ${currency.ratePerUsd} ${currency.symbol}\`\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `${method.details}\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        '📝 *خطوات تأكيد الإيداع:*\n' +
        `1. قم بالتحويل بعملة *${currency.name}* إلى الحساب أعلاه.\n` +
        '2. التقط صورة (Screenshot) لإشعار التحويل.\n' +
        '3. اضغط «إرسال إشعار التحويل» أدناه ثم أرسل الصورة ومعها المبلغ المحول.';

      await this.editMessage(
        chatId,
        msgId,
        text,
        [
          [
            {
              text: '📸 إرسال إشعار التحويل الآن',
              callback_data: `start_submit_receipt_${currency.code}__${key}`,
              style: 'success',
            },
          ],
          [
            {
              text: '🔙 اختيار طريقة دفع أخرى',
              callback_data: `dep_curr_${currency.code}`,
              style: 'primary',
            },
            { text: '🔄 تغيير العملة', callback_data: 'deposit_menu', style: 'danger' },
          ],
          ...this.getBackMainButtonRow(),
        ],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('start_submit_receipt_')) {
      await this.answerCallback(cq.id);
      const rawRest = data.replace('start_submit_receipt_', '');
      const sepIdx = rawRest.indexOf('__');
      const currencyCode = sepIdx !== -1 ? rawRest.slice(0, sepIdx) : this.getUserCurrency(user).code;
      const methodKey = sepIdx !== -1 ? rawRest.slice(sepIdx + 2) : rawRest;
      const currency = this.resolveDepositCurrency(currencyCode, user);
      this.conversations.set(from.id, {
        type: 'deposit_receipt',
        methodKey,
        currencyCode: currency.code,
      });
      await this.sendOrEdit(
        chatId,
        msgId,
        `📸 *يرجى الآن إرسال صورة الإيصال (Screenshot) بعملة (${currency.name}):*\n\n` +
          `يمكنك كتابة المبلغ المحول بعملة *${currency.symbol}* في وصف الصورة (Caption) — أو أرسل الصورة أولاً وسنطلب منك المبلغ في الخطوة التالية.\n\n` +
          `📊 *سعر التحويل:* \`$1 = ${currency.ratePerUsd} ${currency.symbol}\``,
        [[{ text: '❌ إلغاء والرجوع لطرق الدفع', callback_data: `dep_curr_${currency.code}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    // ---- Categories & Services ----
    if (data === 'categories_menu') {
      await this.answerCallback(cq.id);
      await this.renderCategoriesMenuScreen(chatId, msgId, from.id === ADMIN_ID);
      return;
    }

    if (data === 'all_api_providers') {
      await this.answerCallback(cq.id, 'جاري جلب الأقسام المباشرة...');
      await this.renderAllProvidersScreen(chatId, msgId);
      return;
    }

    if (data.startsWith('submenu_btn_')) {
      const btnId = Number.parseInt(data.replace('submenu_btn_', ''), 10);
      const btn = db.getBotButtonById(btnId);
      if (!btn || !btn.is_active) {
        await this.answerCallback(cq.id, '⚠️ هذه القائمة غير متاحة حالياً.', true);
        return;
      }
      await this.answerCallback(cq.id);
      this.recordNavHub(from.id, `submenu_btn_${btn.id}`, btn.label);
      const showHero = db.getSetting('show_herosms_section', '1') === '1';
      const showJap = db.getSetting('show_jap_section', '1') === '1';
      const heroLabel = db.getSetting('herosms_section_label', '📱 جميع برمجيات الأرقام الفورية');
      const japLabel = db.getSetting('jap_section_label', '🚀 جميع خدمات السوشيال ميديا');
      const navBack = db.getDefaultNavButton('back_main');
      const parentBtn =
        btn.parent_button_id != null ? db.getBotButtonById(btn.parent_button_id) : null;

      const promptTemplate =
        btn.reply_message?.trim() ||
        btn.target_value?.trim() ||
        'إختر مايناسبك من الأسفل:';
      const renderedText =
        renderServiceReplyMessage(
          promptTemplate,
          this.buildTemplateVars(user, { serviceName: btn.label, price: 0 })
        ) || promptTemplate;

      const keyboard = buildTelegramSubmenuKeyboard(db.getBotButtons(false), btn, {
        isAdmin: from.id === ADMIN_ID,
        showHero,
        showJap,
        heroLabel,
        japLabel,
        backLabel: '⬅️ رجوع',
        parentParentLabel: parentBtn?.label,
        mainMenuLabel: navBack.label,
        backStyle: navBack.style,
      });

      await this.editMessage(
        chatId,
        msgId,
        `${btn.label}\n━━━━━━━━━━━━━━━━━━\n${renderedText}`,
        keyboard
      );
      return;
    }

    if (data.startsWith('custom_btn_')) {
      const btnId = Number.parseInt(data.replace('custom_btn_', ''), 10);
      const btn = db.getBotButtonById(btnId);
      if (!btn || !btn.is_active) {
        await this.answerCallback(cq.id, '⚠️ هذا الزر غير متاح حالياً.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const renderedText =
        renderServiceReplyMessage(
          btn.reply_message || btn.target_value,
          this.buildTemplateVars(user, { serviceName: btn.label, price: 0 })
        ) || btn.target_value;
      const children = db.getBotButtonsByParent(btn.id, false);
      const navBack = db.getDefaultNavButton('back_main');
      const parentBtn =
        btn.parent_button_id != null ? db.getBotButtonById(btn.parent_button_id) : null;
      if (children.length > 0) {
        this.recordNavHub(from.id, `custom_btn_${btn.id}`, btn.label);
      }
      const keyboard =
        children.length > 0
          ? buildTelegramSubmenuKeyboard(db.getBotButtons(false), btn, {
              isAdmin: from.id === ADMIN_ID,
              showHero: db.getSetting('show_herosms_section', '1') === '1',
              showJap: db.getSetting('show_jap_section', '1') === '1',
              heroLabel: db.getSetting('herosms_section_label', '📱 جميع برمجيات الأرقام الفورية'),
              japLabel: db.getSetting('jap_section_label', '🚀 جميع خدمات السوشيال ميديا'),
              backLabel: '⬅️ رجوع',
              parentParentLabel: parentBtn?.label,
              mainMenuLabel: navBack.label,
              backStyle: navBack.style,
            })
          : parentBtn && parentBtn.is_active
            ? this.getContextualBackRows(from.id, {
                callbackData: `submenu_btn_${parentBtn.id}`,
                label: parentBtn.label,
              })
            : this.getContextualBackRows(from.id);
      await this.editMessage(
        chatId,
        msgId,
        `${btn.label}\n━━━━━━━━━━━━━━━━━━\n${renderedText}`,
        keyboard
      );
      return;
    }

    if (data.startsWith('prov_open_')) {
      const provId = data.replace('prov_open_', '').trim().toLowerCase();
      const provDef = getProviderDefinition(provId);
      if (!provDef) {
        await this.answerCallback(cq.id, '⚠️ هذا القسم غير موجود.', true);
        return;
      }
      await this.answerCallback(cq.id);
      if (provDef.id === 'herosms') {
        await this.showHeroSmsAppsPage(chatId, msgId, 0, '');
        return;
      }
      if (provDef.id === 'jap') {
        await this.showJapCategoriesPage(chatId, msgId, 0);
        return;
      }
      if (provDef.category === 'sms') {
        await this.showMultiProviderSmsAppsPage(chatId, msgId, provDef.id, 0, '');
        return;
      }
      await this.showMultiProviderSmmCategoriesPage(chatId, msgId, provDef.id, 0);
      return;
    }

    // ---- LIVE MULTI-PROVIDER SMS ----
    if (data.startsWith('mp_sms_s_')) {
      const provId = data.replace('mp_sms_s_', '').trim().toLowerCase();
      const provDef = getProviderDefinition(provId);
      if (!provDef || provDef.category !== 'sms') {
        await this.answerCallback(cq.id, '⚠️ قسم الأرقام غير موجود.', true);
        return;
      }
      const pkgLabel = this.getNeutralPackageLabel(provDef.id, 'sms');
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'mp_sms_search', providerId: provDef.id });
      await this.sendOrEdit(
        chatId,
        msgId,
        `🔍 *البحث في ${pkgLabel}:*\nأرسل اسم البرنامج بالعربي أو الإنجليزي (مثلاً: واتساب، تليجرام، Google، OpenAI، Uber، PayPal)`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `mp_sms_${provDef.id}_p_0`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('mp_sms_a_')) {
      const rest = data.replace('mp_sms_a_', '');
      const [provId, appId, pageRaw] = rest.split('|');
      if (!provId || !appId) {
        await this.answerCallback(cq.id, '⚠️ بيانات البرنامج غير مكتملة.', true);
        return;
      }
      await this.answerCallback(cq.id, 'جاري جلب الدول والأسعار الحية...');
      const page = Math.max(0, Number.parseInt(pageRaw || '0', 10) || 0);
      await this.showMultiProviderSmsCountriesPage(chatId, msgId, provId, appId, page);
      return;
    }

    if (data.startsWith('mp_sms_b_')) {
      const rest = data.replace('mp_sms_b_', '');
      const [provId, appId, countryId] = rest.split('|');
      if (!provId || !appId || !countryId) {
        await this.answerCallback(cq.id, '⚠️ بيانات الشراء غير مكتملة.', true);
        return;
      }
      await this.answerCallback(cq.id, 'جاري حجز الرقم الفوري عبر API...');
      await this.buyLiveMultiProviderSmsNumber(chatId, from, provId, appId, countryId);
      return;
    }

    if (data.startsWith('mp_sms_')) {
      const rest = data.replace('mp_sms_', '');
      const [provId, pageRaw] = rest.split('_p_');
      const provDef = getProviderDefinition((provId || '').trim().toLowerCase());
      if (!provDef || provDef.category !== 'sms') {
        await this.answerCallback(cq.id, '⚠️ قسم الأرقام غير مدعوم.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(pageRaw || '0', 10) || 0);
      await this.showMultiProviderSmsAppsPage(chatId, msgId, provDef.id, page, '');
      return;
    }

    // ---- LIVE MULTI-PROVIDER SMM ----
    if (data.startsWith('mp_smm_s_')) {
      const provId = data.replace('mp_smm_s_', '').trim().toLowerCase();
      const provDef = getProviderDefinition(provId);
      if (!provDef || provDef.category !== 'smm') {
        await this.answerCallback(cq.id, '⚠️ قسم السوشيال غير موجود.', true);
        return;
      }
      const pkgLabel = this.getNeutralPackageLabel(provDef.id, 'smm');
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'mp_smm_search', providerId: provDef.id });
      await this.sendOrEdit(
        chatId,
        msgId,
        `🔍 *البحث في ${pkgLabel}:*\nأرسل كلمة البحث أو رقم الخدمة (مثلاً: Instagram Followers أو TikTok Views أو YouTube أو 7677)`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `mp_smm_${provDef.id}_cats_p_0`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('mp_smm_c_')) {
      const rest = data.replace('mp_smm_c_', '');
      const [provId, catIdxRaw, pageRaw] = rest.split('|');
      if (!provId) {
        await this.answerCallback(cq.id, '⚠️ بيانات القسم غير مكتملة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const catIdx = Math.max(0, Number.parseInt(catIdxRaw || '0', 10) || 0);
      const page = Math.max(0, Number.parseInt(pageRaw || '0', 10) || 0);
      await this.showMultiProviderSmmCategoryServicesPage(chatId, msgId, provId, catIdx, page);
      return;
    }

    if (data.startsWith('mp_smm_v_')) {
      const rest = data.replace('mp_smm_v_', '');
      const [provId, svcId] = rest.split('|');
      if (!provId || !svcId) {
        await this.answerCallback(cq.id, '⚠️ بيانات الخدمة غير مكتملة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      await this.showMultiProviderSmmServiceDetails(chatId, msgId, provId, svcId);
      return;
    }

    if (data.startsWith('mp_smm_o_')) {
      const rest = data.replace('mp_smm_o_', '');
      const [provId, svcId] = rest.split('|');
      const provDef = getProviderDefinition((provId || '').trim().toLowerCase());
      if (!provDef || provDef.category !== 'smm' || !svcId) {
        await this.answerCallback(cq.id, '⚠️ بيانات الخدمة غير مكتملة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const catalog = await fetchProviderFullCatalog(provDef.id, false);
      const svc = catalog.items.find((s) => s.id === svcId);
      if (!svc) {
        await this.sendOrEdit(chatId, msgId, '⚠️ تعذر العثور على هذه الخدمة حالياً.', this.getBackMainButtonRow());
        return;
      }
      this.conversations.set(from.id, {
        type: 'mp_smm_link',
        providerId: provDef.id,
        serviceId: svc.id,
      });
      await this.sendOrEdit(
        chatId,
        msgId,
        `👑 *طلب خدمة #${svc.id}*\n` +
          `🏷️ ${svc.name}\n` +
          `💵 السعر لكل 1000: \`${this.fmtMoney(svc.sellPrice, user)}\`\n` +
          `📊 الحد: من \`${svc.min ?? 10}\` إلى \`${svc.max ?? 100000}\`\n\n` +
          '🎯 *أرسل الآن الرابط أو المعرف المستهدف:*',
        [[{ text: '❌ إلغاء والرجوع', callback_data: `mp_smm_v_${provDef.id}|${svc.id}`.slice(0, 64), style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('mp_smm_')) {
      const rest = data.replace('mp_smm_', '');
      const [provId, pageRaw] = rest.split('_cats_p_');
      const provDef = getProviderDefinition((provId || '').trim().toLowerCase());
      if (!provDef || provDef.category !== 'smm') {
        await this.answerCallback(cq.id, '⚠️ قسم السوشيال غير مدعوم.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(pageRaw || '0', 10) || 0);
      await this.showMultiProviderSmmCategoriesPage(chatId, msgId, provDef.id, page);
      return;
    }

    // ---- LIVE SMS ALL APPS & COUNTRIES ----
    if (data.startsWith('herosms_apps_p_')) {
      if (db.getSetting('show_herosms_section', '1') !== '1') {
        await this.answerCallback(cq.id, '⚠️ هذا القسم مخفي حالياً من قبل الإدارة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(data.replace('herosms_apps_p_', ''), 10) || 0);
      await this.showHeroSmsAppsPage(chatId, msgId, page, '');
      return;
    }

    if (data === 'herosms_search_apps') {
      if (db.getSetting('show_herosms_section', '1') !== '1') {
        await this.answerCallback(cq.id, '⚠️ هذا القسم مخفي حالياً من قبل الإدارة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'herosms_search' });
      await this.sendOrEdit(
        chatId,
        msgId,
        '🔍 *البحث في جميع برمجيات الأرقام الفورية:*\nأرسل اسم البرنامج بالعربي أو الإنجليزي (مثلاً: واتساب، تليجرام، OpenAI، Uber، PayPal)',
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'herosms_apps_p_0', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('herosms_app_')) {
      if (db.getSetting('show_herosms_section', '1') !== '1') {
        await this.answerCallback(cq.id, '⚠️ هذا القسم مخفي حالياً من قبل الإدارة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const rawRest = data.replace('herosms_app_', '');
      const [code, pageRaw] = rawRest.split('_p_');
      const page = Math.max(0, Number.parseInt(pageRaw || '0', 10) || 0);
      await this.showHeroSmsCountriesPage(chatId, msgId, code, page);
      return;
    }

    if (data.startsWith('herosms_buy_')) {
      if (db.getSetting('show_herosms_section', '1') !== '1') {
        await this.answerCallback(cq.id, '⚠️ هذا القسم مخفي حالياً من قبل الإدارة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const parts = data.replace('herosms_buy_', '').split('_');
      const code = parts[0] || '';
      const countryId = parts[1] || '';
      await this.buyLiveHeroSmsNumber(chatId, from, code, countryId);
      return;
    }

    // ---- LIVE SMM ALL CATEGORIES & SERVICES ----
    if (data.startsWith('jap_cats_p_')) {
      if (db.getSetting('show_jap_section', '1') !== '1') {
        await this.answerCallback(cq.id, '⚠️ هذا القسم مخفي حالياً من قبل الإدارة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(data.replace('jap_cats_p_', ''), 10) || 0);
      await this.showJapCategoriesPage(chatId, msgId, page);
      return;
    }

    if (data === 'jap_search_services') {
      if (db.getSetting('show_jap_section', '1') !== '1') {
        await this.answerCallback(cq.id, '⚠️ هذا القسم مخفي حالياً من قبل الإدارة.', true);
        return;
      }
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'jap_search' });
      await this.sendOrEdit(
        chatId,
        msgId,
        '🔍 *البحث في جميع خدمات السوشيال ميديا:*\nأرسل كلمة البحث أو رقم الخدمة (مثلاً: Instagram Followers أو TikTok Views أو 1234)',
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'jap_cats_p_0', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('jap_cat_')) {
      await this.answerCallback(cq.id);
      const rest = data.replace('jap_cat_', '');
      const [catIdxRaw, pageRaw] = rest.split('_p_');
      const catIdx = Math.max(0, Number.parseInt(catIdxRaw || '0', 10) || 0);
      const page = Math.max(0, Number.parseInt(pageRaw || '0', 10) || 0);
      await this.showJapCategoryServicesPage(chatId, msgId, catIdx, page);
      return;
    }

    if (data.startsWith('jap_svc_')) {
      await this.answerCallback(cq.id);
      const japServiceId = data.replace('jap_svc_', '').trim();
      await this.showJapServiceDetails(chatId, msgId, japServiceId);
      return;
    }

    if (data.startsWith('jap_order_start_')) {
      await this.answerCallback(cq.id);
      const japServiceId = data.replace('jap_order_start_', '').trim();
      const svc = await smmClient.getServiceById(japServiceId);
      if (!svc) {
        await this.sendOrEdit(chatId, msgId, '⚠️ تعذر العثور على هذه الخدمة حالياً.', this.getBackMainButtonRow());
        return;
      }
      this.conversations.set(from.id, { type: 'jap_order_link', japServiceId: svc.service });
      await this.sendOrEdit(
        chatId,
        msgId,
        `🚀 *طلب خدمة سوشيال #${svc.service}*\n` +
          `🏷️ ${svc.name}\n` +
          `💵 السعر لكل 1000: \`${this.fmtMoney(svc.sellRate, user)}\`\n` +
          `📊 الحد: من \`${svc.min}\` إلى \`${svc.max}\`\n\n` +
          '🎯 *أرسل الآن الرابط أو المعرف المستهدف:*',
        [[{ text: '❌ إلغاء والرجوع', callback_data: `jap_svc_${svc.service}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('check_smm_')) {
      await this.answerCallback(cq.id, '🔄 جاري فحص حالة الطلب...');
      const orderId = Number.parseInt(data.replace('check_smm_', ''), 10);
      const order = db.getOrderById(orderId);
      if (!order || !order.external_order_id) {
        await this.sendMessage(chatId, '⚠️ هذا الطلب غير مرتبط بنظام المتابعة الآلي.');
        return;
      }
      const provider = resolveProviderForOrder(order);
      const providerId = provider?.id ?? 'jap';
      const statusRes =
        providerId === 'jap'
          ? await smmClient.getOrderStatus(order.external_order_id)
          : await checkProviderSmmOrderStatus(providerId, order.external_order_id);
      if (!statusRes.ok) {
        await this.sendMessage(chatId, `⚠️ ${statusRes.error || 'تعذر فحص حالة الطلب.'}`);
        return;
      }
      const summary = computeSmmTrackingSummary({
        quantity: order.quantity,
        startCount: statusRes.startCount,
        remains: statusRes.remains,
        providerStatus: statusRes.status,
        fallbackOrderStatus: order.status,
      });
      db.updateOrderSmmTracking(order.id, {
        startCount:
          statusRes.startCount ??
          (summary.startCountNum !== null ? String(summary.startCountNum) : null),
        remains:
          summary.remainsCount !== null
            ? String(summary.remainsCount)
            : (statusRes.remains ?? null),
        delivered: summary.deliveredCount,
        progressPct: summary.progressPct,
        providerStatus: statusRes.status || summary.statusLabelAr,
        mappedStatus: summary.mappedOrderStatus,
      });
      const deliveredLine =
        summary.deliveredCount !== null
          ? `✅ *كمية الوصول:* \`${summary.deliveredCount.toLocaleString('en-US')}\` / \`${order.quantity.toLocaleString('en-US')}\` (${summary.progressPct}%)\n` +
            `📊 *نسبة التنفيذ:* ${buildTelegramProgressBar(summary.progressPct)}\n`
          : `📊 *الكمية المطلوبة:* \`${order.quantity.toLocaleString('en-US')}\`\n`;
      const currentLine =
        summary.currentCount !== null
          ? `📈 *العدد الحالي المتوقع:* \`${summary.currentCount.toLocaleString('en-US')}\`\n`
          : '';
      await this.sendOrEdit(
        chatId,
        msgId,
        `🔄 *تحديث حالة طلب #${order.external_order_id}:*\n` +
          '━━━━━━━━━━━━━━━━━━\n' +
          `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
          `📌 *الحالة:* ${summary.statusLabelAr} (\`${statusRes.status || 'غير معروفة'}\`)\n` +
          deliveredLine +
          `📉 *الكمية المتبقية:* \`${statusRes.remains ?? summary.remainsText}\`\n` +
          `🎯 *عدد البداية:* \`${statusRes.startCount ?? summary.startCountText}\`\n` +
          currentLine,
        [
          [{ text: '🔄 إعادة فحص الوصول والمتبقي الآن', callback_data: `check_smm_${order.id}`, style: 'primary' }],
          [
            { text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' },
            { text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
          ],
        ],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('cat_')) {
      const catId = Number.parseInt(data.replace('cat_', ''), 10);
      await this.renderCategoryView(chatId, msgId, user, catId, cq.id, from.id === ADMIN_ID);
      return;
    }

    if (data.startsWith('svc_')) {
      const svcId = Number.parseInt(data.replace('svc_', ''), 10);
      await this.renderServiceView(chatId, msgId, user, svcId, cq.id);
      return;
    }

    if (data.startsWith('order_start_')) {
      await this.answerCallback(cq.id);
      const svcId = Number.parseInt(data.replace('order_start_', ''), 10);
      const svc = db.getServiceById(svcId);
      if (!svc || !svc.is_active) {
        await this.sendMessage(
          chatId,
          '⚠️ هذه الخدمة مخفية أو غير موجودة حالياً.',
          this.getContextualBackRows(from.id)
        );
        return;
      }
      if (user.balance < svc.price) {
        await this.sendMessage(
          chatId,
          `⚠️ عذراً، رصيدك غير كافٍ لطلب *${svc.name}*.\nالسعر: \`${this.fmtMoney(svc.price, user)}\` | رصيدك: \`${this.fmtMoney(user.balance, user)}\``,
          [
            [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
            [
              { text: '⬅️ رجوع للخدمة', callback_data: `svc_${svc.id}`, style: 'danger' },
              { text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
            ],
          ],
          'Markdown'
        );
        return;
      }

      if (svc.api_type === 'sms') {
        const provider = resolveProviderForService(svc);
        const providerId = provider?.id ?? 'herosms';
        const providerName = provider?.name ?? svc.provider_name ?? 'Hero-SMS';
        const inferred = inferSmsCoordsFromName(svc.name);
        const { serviceCode: smsCode, countryId: countryCode } = parseSmsApiServiceId(
          svc.api_service_id,
          inferred.smsCode,
          inferred.countryId
        );

        let activationId: string;
        let phoneNumber: string;
        let finalSmsCode = smsCode;
        let finalCountryId = countryCode;
        let providerCost: number | null = null;
        let activationExpiresAt: string | null = null;
        let canGetAnotherSms: boolean | null = null;

        if (providerId === 'herosms') {
          if (!smsClient.isConfigured()) {
            await this.sendMessage(
              chatId,
              '⚠️ بوابة خدمة الأرقام قيد التجهيز من قبل الإدارة حالياً.\nيرجى التواصل مع الدعم الفني أو المحاولة لاحقاً.',
              [
                [
                  { text: '⬅️ رجوع للخدمة', callback_data: `svc_${svc.id}`, style: 'danger' },
                  { text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
                ],
              ]
            );
            return;
          }
          const numberRes = await smsClient.getNumberCleanDetailed(
            smsCode,
            countryCode,
            db.getAllAvoidPhones(),
            6
          );
          if (!numberRes.ok || !numberRes.data) {
            await this.sendMessage(
              chatId,
              `⚠️ ${numberRes.error || 'لا تتوفر أرقام شاغرة لهذه الدولة حالياً.'}\nلم يتم خصم أي رصيد من حسابك.`,
              [
                [
                  { text: '⬅️ رجوع للخدمة', callback_data: `svc_${svc.id}`, style: 'danger' },
                  { text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
                ],
              ]
            );
            return;
          }
          activationId = numberRes.data.id;
          phoneNumber = numberRes.data.phone;
          providerCost = numberRes.data.cost ?? null;
          activationExpiresAt = numberRes.data.expiresAt ?? null;
          canGetAnotherSms = numberRes.data.canGetAnotherSms ?? null;
        } else {
          const execRes = await executeProviderSmsOrder(providerId, {
            serviceCode: smsCode,
            countryId: countryCode,
            allowSimulationWhenUnconfigured: false,
            avoidPhones: db.getAllAvoidPhones(),
            maxDuplicateRetries: 5,
          });
          if (!execRes.ok || !execRes.activationId || !execRes.phoneNumber) {
            await this.sendMessage(
              chatId,
              `⚠️ ${execRes.error || 'لا تتوفر أرقام شاغرة لهذه الدولة حالياً.'}\nلم يتم خصم أي رصيد من حسابك.`,
              [
                [
                  { text: '⬅️ رجوع للخدمة', callback_data: `svc_${svc.id}`, style: 'danger' },
                  { text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
                ],
              ]
            );
            return;
          }
          activationId = execRes.activationId;
          phoneNumber = execRes.phoneNumber;
          finalSmsCode = execRes.smsServiceCode ?? smsCode;
          finalCountryId = execRes.smsCountryId ?? countryCode;
          providerCost = execRes.providerCost ?? null;
          activationExpiresAt = execRes.activationExpiresAt ?? null;
          canGetAnotherSms = execRes.canGetAnotherSms ?? null;
        }

        const order = db.createOrder({
          userId: user.telegram_id,
          serviceId: svc.id,
          targetLink: `+${phoneNumber} (Act: ${activationId})`,
          quantity: 1,
          cost: svc.price,
          activationId,
          phoneNumber: `+${phoneNumber}`,
          smsServiceCode: finalSmsCode,
          smsCountryId: finalCountryId,
          providerId,
          providerName,
          providerCost,
          activationExpiresAt,
          canGetAnotherSms,
        });
        if (!order) {
          await this.sendMessage(chatId, '⚠️ فشل تنفيذ الطلب بسبب عدم كفاية الرصيد.');
          return;
        }

        await this.notifyPublicChannelOfPurchase(order);
        const remBal = db.getUser(user.telegram_id)?.balance ?? 0;

        await this.sendSmsOrderCard(
          chatId,
          '📱 *تم استخراج الرقم بنجاح!*\n' +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
            `📞 *الرقم:* \`+${phoneNumber}\`\n` +
            `🏷️ *الخدمة:* ${svc.name}\n` +
            `💰 *المبلغ المخصوم:* \`${this.fmtMoney(svc.price, user)}\` (المتبقي: \`${this.fmtMoney(remBal, user)}\`)\n` +
            '⏱️ *مهلة الاستلام:* 20 دقيقة\n' +
            '━━━━━━━━━━━━━━━━━━\n' +
            '⏳ *كود التفعيل (SMS):* `بانتظار وصول الكود...`\n' +
            '💡 الاستبدال يتم فقط عند اختيارك عبر الضغط على «تغيير الرقم».',
          order.id
        );
        return;
      }

      this.conversations.set(from.id, { type: 'order_link', serviceId: svc.id });
      await this.sendOrEdit(
        chatId,
        msgId,
        `📝 *إتمام طلب: ${svc.name}*\n━━━━━━━━━━━━━━━━━━\nأرسل الآن *الرابط* أو *المعرف* أو *الـ ID* المستهدف لتنفيذ الخدمة عليه:`,
        [[{ text: '❌ إلغاء والرجوع للخدمة', callback_data: `cancel_conv_svc_${svc.id}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    // ---- SMS OTP Check, Instant Zero-Fee Replace & Cancel (All Providers) ----
    if (data.startsWith('chk_sms_') || data.startsWith('check_sms_')) {
      const raw = data.replace(/^chk_sms_/, '').replace(/^check_sms_/, '');
      const { orderId, activationHint } = parseSmsCallbackOrderId(raw);
      const order = orderId ? db.getOrderById(orderId) : null;

      if (order && order.user_id !== from.id && from.id !== ADMIN_ID) {
        await this.answerCallback(cq.id, '⛔ لا تملك صلاحية فحص هذا الطلب.', true);
        return;
      }

      // Legacy callback button without stored order record (activationHint only)
      if (!order && activationHint) {
        const legacyRes = await smsClient.getStatusAndCode(activationHint);
        if (legacyRes.status === 'ok' && legacyRes.code) {
          await smsClient.setStatus(activationHint, 6).catch(() => {});
          await this.answerCallback(cq.id, '🎉 وصل كود التفعيل!');
          await this.sendMessage(
            chatId,
            `🎉 *وصل كود التفعيل بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *الكود:* \`${legacyRes.code}\``,
            undefined,
            'Markdown'
          );
        } else if (legacyRes.status === 'cancelled') {
          await this.answerCallback(cq.id, '⚠️ تم إلغاء هذا الرقم مسبقاً.', true);
        } else if (legacyRes.status === 'error') {
          await this.answerCallback(
            cq.id,
            `⚠️ ${this.stripProviderMentionsForTelegram(legacyRes.message || '') || 'تعذر التحقق من الكود حالياً.'}`,
            true
          );
        } else {
          await this.answerCallback(
            cq.id,
            '⏳ لم يصل الكود بعد! يمكنك الانتظار قليلاً أو الضغط على «تغيير الرقم».',
            true
          );
        }
        return;
      }

      if (!order || !order.activation_id) {
        await this.answerCallback(cq.id, '⚠️ تعذر تحديد رقم التفعيل لهذا الطلب.', true);
        return;
      }

      if (order.status === 'cancelled') {
        this.smsOrderCardMessages.delete(order.id);
        await this.answerCallback(cq.id, '⚠️ تم إلغاء هذا الطلب مسبقاً.', true);
        return;
      }

      if (order.sms_code || order.status === 'completed') {
        const existingCode = order.sms_code || '-';
        await this.answerCallback(cq.id, `🎉 الكود: ${existingCode}`, true);
        await this.markSmsOrderCardCompleted(order, existingCode, { chatId, messageId: msgId });
        return;
      }

      const { checkSmsActivationCodeUnified } = await import('./routes/sharedHelpers.ts');
      const res = await checkSmsActivationCodeUnified(order, { skipTelegramNotify: true });

      if (res.status === 'ok' && res.code) {
        const shouldSendPush = db.markOrderStatusNotified(order.id, 'completed');
        await this.answerCallback(cq.id, '🎉 وصل كود التفعيل!');
        await this.markSmsOrderCardCompleted(res.order, res.code, { chatId, messageId: msgId });
        if (shouldSendPush) {
          await this.sendMessage(
            chatId,
            `🎉 *وصل كود التفعيل بنجاح!*\n━━━━━━━━━━━━━━━━━━\n📞 *الرقم:* \`${res.order.phone_number || '-'}\`\n🔢 *الكود:* \`${res.code}\`\n🔢 *رقم الطلب:* \`#${res.order.id}\``,
            [[{ text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' }]],
            'Markdown'
          );
        }
      } else if (res.status === 'cancelled') {
        if (res.order.status === 'cancelled') {
          const newBal = db.getUser(res.order.user_id)?.balance ?? 0;
          const shouldSendPush = db.markOrderStatusNotified(res.order.id, 'cancelled');
          await this.answerCallback(cq.id, '💰 تم إلغاء الرقم لدى المزود واسترداد المبلغ لمحفظتك!', true);
          await this.markSmsOrderCardCancelled(res.order, {
            chatId,
            messageId: msgId,
            refundedAmount: res.order.cost,
            newBalance: newBal,
          });
          if (shouldSendPush) {
            await this.sendMessage(
              chatId,
              `💰 *تم إلغاء الرقم واسترداد الرصيد تلقائياً (#${res.order.id})*\n` +
                '━━━━━━━━━━━━━━━━━━\n' +
                `${this.stripProviderMentionsForTelegram(res.message || 'تم إلغاء الرقم أو انتهت صلاحيته.')}\n` +
                `💵 *المبلغ المسترد:* \`${this.fmtMoney(res.order.cost, chatId)}\`\n` +
                `💳 *رصيدك الحالي:* \`${this.fmtMoney(newBal, chatId)}\``,
              [[{ text: '📱 تصفح برمجيات الأرقام', callback_data: 'all_api_providers', style: 'success' }]],
              'Markdown'
            );
          }
        } else {
          await this.answerCallback(cq.id, '⚠️ تم إلغاء هذا الرقم لدى المزود أو انتهت صلاحيته.', true);
        }
      } else if (res.status === 'error') {
        const cleanErr =
          this.stripProviderMentionsForTelegram(res.message || '') ||
          'تعذر التحقق من الكود حالياً، حاول مرة أخرى بعد لحظات.';
        await this.answerCallback(cq.id, `⚠️ ${cleanErr}`, true);
      } else {
        await this.answerCallback(
          cq.id,
          '⏳ لم يصل الكود بعد! انتظر لحظات (سيصلك تلقائياً عند الوصول) أو اضغط على «تغيير الرقم».',
          true
        );
      }
      return;
    }

    if (data.startsWith('swap_sms_')) {
      const rawSwap = data.replace('swap_sms_', '');
      const swapParts = rawSwap.split('_');
      const orderId = Number.parseInt(swapParts[0] || '0', 10);
      const reasonTag = swapParts[1];
      const reason: SmsReplaceReason =
        reasonTag === 'nocode' ? 'no_code' : reasonTag === 'banned' ? 'banned' : 'manual';

      const result = await replaceHeroSmsOrderNumber(orderId, {
        reason,
        queueIfEarlyCancel: false,
        requestingUserId: from.id,
        isAdmin: from.id === ADMIN_ID,
      });

      if (result.status === 'replaced' && result.order && result.newActivationId && result.newPhone) {
        const bgQueued = Boolean(result.backgroundCancelQueued);
        await this.answerCallback(
          cq.id,
          bgQueued
            ? '⚡ تم تغيير الرقم لك فوراً ($0) والقديم يُلغى بالخلفية!'
            : '🔄 تم تغيير الرقم وحجز رقم جديد فوراً!'
        );
        const swapUsed = result.replaceCount ?? result.order.replace_count ?? 1;
        const countLabel =
          result.unlimitedReplacements !== false
            ? `${swapUsed} (غير محدود ∞)`
            : `${swapUsed}/${result.maxFreeReplacements ?? 5}`;
        const oldLine = bgQueued
          ? `🛡️ *الرقم السابق:* ~\`${result.oldPhone || '-'}\`~ (يتم إلغاؤه تلقائياً في الخلفية فور انتهاء المهلة)\n`
          : `🚫 *الرقم السابق (ملغي مجاناً):* ~\`${result.oldPhone || '-'}\`~\n`;
        this.smsOrderCardMessages.set(result.order.id, { chatId, messageId: msgId });
        await this.editMessage(
          chatId,
          msgId,
          `${bgQueued ? '⚡ *تم تغيير الرقم وحجز رقم جديد لك فوراً!*' : '🔄 *تم تغيير الرقم مجاناً بنجاح!*'}\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🔢 *رقم الطلب:* \`#${result.order.id}\`\n` +
            oldLine +
            `📞 *الرقم الجديد:* \`${result.newPhone}\`\n` +
            `🏷️ *الخدمة:* ${result.order.service_name || 'رقم تفعيل'}\n` +
            `💰 *رسوم التبديل:* \`$0.00\` (بدون أي خصم إضافي من رصيدك)\n` +
            `🔁 *عدد التغييرات:* \`${countLabel}\`\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            '⏳ *كود التفعيل (SMS):* `بانتظار وصول الكود للرقم الجديد...`',
          buildSmsOrderActionKeyboard(result.order.id),
          'Markdown'
        );
        return;
      }

      if (result.status === 'queued_for_auto_replace' && result.order) {
        const waitSec = result.retryAfterSeconds ?? 60;
        await this.answerCallback(
          cq.id,
          `⏳ يرجى الانتظار ~${waitSec} ثانية ثم الضغط على «تغيير الرقم» مجدداً.`,
          true
        );
        await this.editMessage(
          chatId,
          msgId,
          `⏳ *انتظار مهلة النظام لتغيير الرقم (#${result.order.id})*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `📞 *الرقم الحالي:* \`${result.order.phone_number || '-'}\`\n` +
            `⏱️ *المتبقي:* ~\`${waitSec} ثانية\`\n` +
            '💡 يمكنك الضغط على «تغيير الرقم» مرة أخرى بعد انتهاء المهلة أو إلغاء الشراء.',
          buildSmsOrderActionKeyboard(result.order.id),
          'Markdown'
        );
        return;
      }

      if (result.status === 'code_already_arrived' && result.code) {
        await this.answerCallback(cq.id, `🎉 وصل الكود للرقم الحالي: ${result.code}`, true);
        await this.sendMessage(
          chatId,
          `🎉 *وصل كود التفعيل للرقم قبل الاستبدال!*\n━━━━━━━━━━━━━━━━━━\n🔢 *الكود:* \`${result.code}\`\n🔢 *رقم الطلب:* \`#${orderId}\``,
          undefined,
          'Markdown'
        );
        return;
      }

      if (result.status === 'cancelled_and_refunded') {
        await this.answerCallback(cq.id, '💰 تم إلغاء الرقم القديم واسترداد 100% من رصيدك!', true);
        await this.editMessage(
          chatId,
          msgId,
          `⚠️ *تم إلغاء الرقم القديم واسترداد كامل الرصيد (#${orderId})*\n━━━━━━━━━━━━━━━━━━\n${result.error || 'لا تتوفر أرقام بديلة حالياً.'}\n\n💰 *المبلغ المسترد:* \`${this.fmtMoney(result.refundedAmount ?? 0, user)}\`\n💵 *رصيدك الحالي:* \`${this.fmtMoney(result.newBalance ?? 0, user)}\``,
          [
            [{ text: '📱 تصفح برمجيات الأرقام', callback_data: 'all_api_providers', style: 'success' }],
            ...this.getBackMainButtonRow(),
          ],
          'Markdown'
        );
        return;
      }

      if (result.status === 'cancel_failed' && result.stackedLimitReached && result.order) {
        const waitSec = result.retryAfterSeconds ?? 120;
        const countInfo = `${result.pendingBackgroundCount ?? 5}/${result.maxStackedSwaps ?? 5}`;
        await this.answerCallback(
          cq.id,
          '⏳ تم الوصول للحد الأقصى (5 أرقام قيد الإلغاء). يرجى الانتظار لمدة دقيقتين ثم المحاولة مرة أخرى.',
          true
        );
        this.smsOrderCardMessages.set(result.order.id, { chatId, messageId: msgId });
        await this.editMessage(
          chatId,
          msgId,
          `⏳ *يرجى الانتظار لمدة دقيقتين ثم المحاولة مرة أخرى (#${result.order.id})*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `📞 *الرقم الحالي:* \`${result.order.phone_number || '-'}\`\n` +
            `🔄 *الأرقام قيد الإلغاء بالخلفية:* \`${countInfo}\`\n` +
            `⏱️ *مدة الانتظار:* \`دقيقتين (${waitSec} ثانية)\`\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            '💡 تم تكديس 5 أرقام قيد الإلغاء التلقائي بالخلفية. انتظر دقيقتين ريثما يكتمل إلغاؤها ثم اضغط على «تغيير الرقم» للمحاولة مرة أخرى.',
          buildSmsOrderActionKeyboard(result.order.id),
          'Markdown'
        );
        return;
      }

      await this.answerCallback(
        cq.id,
        `⚠️ ${result.error || 'تعذر استبدال الرقم حالياً.'}`,
        true
      );
      return;
    }

    if (data.startsWith('cncl_sms_') || data.startsWith('cancel_sms_')) {
      const raw = data.replace(/^cncl_sms_/, '').replace(/^cancel_sms_/, '');
      const { orderId } = parseSmsCallbackOrderId(raw);
      const result = await cancelHeroSmsOrder(orderId, {
        requestingUserId: from.id,
        isAdmin: from.id === ADMIN_ID,
      });

      if (result.status === 'cancelled') {
        this.smsOrderCardMessages.delete(orderId);
        db.markOrderStatusNotified(orderId, 'cancelled');
        const bgNote = result.providerCancelQueued
          ? '\n⏳ *حالة الطلب:* جاري إلغاء الحجز تلقائياً وسريعاً في الخلفية.'
          : '';
        await this.answerCallback(
          cq.id,
          `✅ تم الإلغاء واسترداد ${this.fmtMoney(result.refundedAmount ?? 0, user)} إلى محفظتك فوراً!`,
          true
        );
        await this.editMessage(
          chatId,
          msgId,
          `❌ *تم إلغاء شراء الرقم #${orderId} فوراً واسترداد رصيدك بالكامل!*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `💰 *المبلغ المسترد للمحفظة:* \`+${this.fmtMoney(result.refundedAmount ?? 0, user)}\`\n` +
            `💵 *رصيد محفظتك الحالي:* \`${this.fmtMoney(result.newBalance ?? 0, user)}\`\n` +
            `🏦 *رسوم الإلغاء:* \`${this.fmtMoney(0, user)}\`` +
            bgNote,
          [
            [{ text: '📱 شراء رقم جديد', callback_data: 'all_api_providers', style: 'success' }],
            ...this.getBackMainButtonRow(),
          ],
          'Markdown'
        );
        return;
      }

      if (result.status === 'code_already_arrived' && result.code) {
        await this.answerCallback(cq.id, `🎉 وصل الكود: ${result.code}`, true);
        if (result.order) {
          await this.markSmsOrderCardCompleted(result.order, result.code, { chatId, messageId: msgId });
        }
        if (db.markOrderStatusNotified(orderId, 'completed')) {
          await this.sendMessage(
            chatId,
            `🎉 *وصل كود التفعيل بالفعل!*\n🔢 *الكود:* \`${result.code}\`\n🔢 *رقم الطلب:* \`#${orderId}\``,
            [[{ text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' }]],
            'Markdown'
          );
        }
        return;
      }

      await this.answerCallback(
        cq.id,
        `⚠️ ${result.error || 'تعذر إلغاء الرقم حالياً.'}`,
        true
      );
      return;
    }

    if (data.startsWith('copy_sms_')) {
      const raw = data.replace('copy_sms_', '');
      const { orderId } = parseSmsCallbackOrderId(raw);
      const order = orderId ? db.getOrderById(orderId) : null;
      if (!order) {
        await this.answerCallback(cq.id, '⚠️ الطلب غير موجود.', true);
        return;
      }
      if (order.user_id !== from.id && from.id !== ADMIN_ID) {
        await this.answerCallback(cq.id, '⛔ لا تملك صلاحية الوصول لهذا الرقم.', true);
        return;
      }
      const phone = (order.phone_number || '').trim();
      if (!phone) {
        await this.answerCallback(cq.id, '⚠️ لا يوجد رقم متاح للنسخ.', true);
        return;
      }
      await this.answerCallback(cq.id, `📋 انسخ الرقم: ${phone}`, true);
      await this.sendMessage(
        chatId,
        `📋 *اضغط على الرقم لنسخه:*\n\`${phone}\``,
        undefined,
        'Markdown'
      );
      return;
    }

    // ==================== Admin Callbacks ====================
    const isAdminCallback = data === 'admin_dashboard' || data.startsWith('adm_');
    if (!isAdminCallback) {
      await this.answerCallback(cq.id, '🔄 تم تحديث القائمة الرئيسية.');
      await this.showMainMenu(from, chatId, msgId);
      return;
    }

    if (from.id !== ADMIN_ID) {
      await this.answerCallback(cq.id, '⛔ ليس لديك صلاحية الوصول لهذا الإجراء.', true);
      return;
    }

    if (data === 'admin_dashboard') {
      this.conversations.delete(from.id);
      await this.answerCallback(cq.id);
      await this.showAdminDashboard(chatId, msgId);
      return;
    }

    if (data.startsWith('adm_appr_dep_')) {
      const depId = Number.parseInt(data.replace('adm_appr_dep_', ''), 10);
      const dep = db.approveDeposit(depId);
      if (!dep) {
        await this.answerCallback(cq.id, 'هذا الطلب تمت معالجته مسبقاً أو غير موجود.', true);
        return;
      }
      await this.answerCallback(cq.id, '✅ تم قبول الطلب وإيداع الرصيد بنجاح!', true);
      const newBal = db.getUser(dep.user_id)?.balance ?? 0;
      const origNote =
        dep.original_amount !== undefined && dep.currency_symbol && dep.currency_code !== 'USD'
          ? ` (${dep.original_amount} ${dep.currency_symbol})`
          : '';
      await this.apiCall('editMessageCaption', {
        chat_id: chatId,
        message_id: msgId,
        caption: `${cq.message?.caption || ''}\n\n✅ تمت الموافقة وإيداع $${formatUsdPrice(dep.amount)}${origNote} بنجاح!`,
      });
      await this.sendMessage(
        dep.user_id,
        `🎉 *مبروك! تم تأكيد إيداع رصيدك بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم الطلب:* \`#${depId}\`\n💰 *المبلغ المضاف:* \`${this.fmtMoney(dep.amount, dep.user_id)}\` (\`$${formatUsdPrice(dep.amount)}\`)\n💵 *رصيدك الحالي:* \`${this.fmtMoney(newBal, dep.user_id)}\``,
        undefined,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_rejc_dep_')) {
      const depId = Number.parseInt(data.replace('adm_rejc_dep_', ''), 10);
      const dep = db.rejectDeposit(depId);
      if (!dep) {
        await this.answerCallback(cq.id, 'هذا الطلب تمت معالجته مسبقاً أو غير موجود.', true);
        return;
      }
      await this.answerCallback(cq.id, '❌ تم رفض الطلب.', true);
      await this.apiCall('editMessageCaption', {
        chat_id: chatId,
        message_id: msgId,
        caption: `${cq.message?.caption || ''}\n\n❌ تم رفض هذا الطلب بواسطة المشرف.`,
      });
      await this.sendMessage(
        dep.user_id,
        `⚠️ *نأسف، تم رفض طلب شحن الرصيد رقم \`#${depId}\`.*\nيرجى مراجعة الدعم الفني للاستفسار.`,
        undefined,
        'Markdown'
      );
      return;
    }

    if (data === 'adm_manage_buttons') {
      await this.answerCallback(cq.id);
      await this.showManageBotButtons(chatId, msgId);
      return;
    }

    if (data === 'adm_add_btn_start') {
      await this.answerCallback(cq.id);
      this.pendingNewButtonLabel.delete(from.id);
      this.conversations.set(from.id, { type: 'adm_add_btn_label' });
      await this.sendOrEdit(
        chatId,
        msgId,
        '➕ *إضافة زر جديد للقائمة الرئيسية (خطوة 1 من 2):*\n\n✏️ أرسل الآن *اسم الزر الجديد* كما تريد أن يظهر للمستخدمين (يمكنك إضافة إيموجي، مثال: `🔥 واتساب أمريكي فوري`)',
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'cancel_conv', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_addbtn_pick_svc_p_')) {
      const label = this.pendingNewButtonLabel.get(from.id);
      if (!label) {
        await this.answerCallback(cq.id, '⚠️ انتهت الجلسة، اضغط إضافة زر جديد مرة أخرى.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(data.replace('adm_addbtn_pick_svc_p_', ''), 10) || 0);
      await this.showPickServiceForButton(chatId, msgId, { mode: 'create', label, page });
      return;
    }

    if (data.startsWith('adm_addbtn_bind_svc_')) {
      const label = this.pendingNewButtonLabel.get(from.id);
      const svcId = Number.parseInt(data.replace('adm_addbtn_bind_svc_', ''), 10);
      const svc = db.getServiceById(svcId);
      if (!label || !svc) {
        await this.answerCallback(cq.id, '⚠️ تعذر ربط الخدمة بالزر.', true);
        return;
      }
      const created = db.addBotButton({
        label,
        target_type: 'service',
        target_value: String(svc.id),
        row_width: 'full',
      });
      this.pendingNewButtonLabel.delete(from.id);
      await this.answerCallback(cq.id, '✅ تمت إضافة الزر وربطه بالخدمة!', true);
      await this.showManageBotButtonDetail(chatId, msgId, created.id);
      return;
    }

    if (data === 'adm_addbtn_pick_cat') {
      const label = this.pendingNewButtonLabel.get(from.id);
      if (!label) {
        await this.answerCallback(cq.id, '⚠️ انتهت الجلسة، ابدأ من جديد.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const cats = db.getAllCategoriesAdmin();
      const kb: InlineKeyboard = cats.map((c) => [
        { text: `${c.icon} ${c.name}`, callback_data: `adm_addbtn_bind_cat_${c.id}`, style: 'success' as const },
      ]);
      kb.push([{ text: '🔙 إلغاء والعودة لإدارة الأزرار', callback_data: 'adm_manage_buttons', style: 'danger' }]);
      await this.editMessage(
        chatId,
        msgId,
        `📂 *اختر القسم الذي تريد ربطه بالزر (${label}):*`,
        kb,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_addbtn_bind_cat_')) {
      const label = this.pendingNewButtonLabel.get(from.id);
      const catId = Number.parseInt(data.replace('adm_addbtn_bind_cat_', ''), 10);
      const cat = db.getCategoryById(catId);
      if (!label || !cat) {
        await this.answerCallback(cq.id, '⚠️ تعذر ربط القسم بالزر.', true);
        return;
      }
      const created = db.addBotButton({
        label,
        target_type: 'category',
        target_value: String(cat.id),
        row_width: 'full',
      });
      this.pendingNewButtonLabel.delete(from.id);
      await this.answerCallback(cq.id, '✅ تمت إضافة الزر وربطه بالقسم!', true);
      await this.showManageBotButtonDetail(chatId, msgId, created.id);
      return;
    }

    if (data === 'adm_addbtn_pick_prov') {
      const label = this.pendingNewButtonLabel.get(from.id);
      if (!label) {
        await this.answerCallback(cq.id, '⚠️ انتهت الجلسة، ابدأ من جديد.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const kb: InlineKeyboard = PROVIDER_REGISTRY.map((p) => [
        {
          text: `${p.category === 'sms' ? '📱' : '🚀'} ${this.getNeutralPackageLabel(p.id, p.category)}`,
          callback_data: `adm_addbtn_bind_prov_${p.id}`,
          style: 'success' as const,
        },
      ]);
      kb.push([{ text: '🔙 إلغاء والعودة لإدارة الأزرار', callback_data: 'adm_manage_buttons', style: 'danger' }]);
      await this.editMessage(
        chatId,
        msgId,
        `🌐 *اختر القسم المباشر الذي تريد ربطه بالزر (${label}):*`,
        kb,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_addbtn_bind_prov_')) {
      const label = this.pendingNewButtonLabel.get(from.id);
      const provId = data.replace('adm_addbtn_bind_prov_', '').trim();
      const prov = PROVIDER_REGISTRY.find((p) => p.id === provId);
      if (!label || !prov) {
        await this.answerCallback(cq.id, '⚠️ القسم غير معروف.', true);
        return;
      }
      const created = db.addBotButton({
        label,
        target_type: 'provider',
        target_value: prov.id,
        row_width: 'full',
      });
      this.pendingNewButtonLabel.delete(from.id);
      await this.answerCallback(cq.id, '✅ تمت إضافة الزر وربطه بالقسم بنجاح!', true);
      await this.showManageBotButtonDetail(chatId, msgId, created.id);
      return;
    }

    if (data === 'adm_addbtn_type_text') {
      const label = this.pendingNewButtonLabel.get(from.id);
      if (!label) {
        await this.answerCallback(cq.id, '⚠️ انتهت الجلسة، ابدأ من جديد.', true);
        return;
      }
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_add_btn_text', label });
      await this.sendOrEdit(
        chatId,
        msgId,
        `📝 *أرسل النص الذي سيظهر للمستخدم عند الضغط على الزر (${label}):*`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'cancel_conv', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data === 'adm_addbtn_type_url') {
      const label = this.pendingNewButtonLabel.get(from.id);
      if (!label) {
        await this.answerCallback(cq.id, '⚠️ انتهت الجلسة، ابدأ من جديد.', true);
        return;
      }
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_add_btn_url', label });
      await this.sendOrEdit(
        chatId,
        msgId,
        `🔗 *أرسل الرابط الخارجي للزر (${label}):*\nيجب أن يبدأ بـ \`https://\` (مثال: \`https://t.me/numberservicbot\`)`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'cancel_conv', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_btn_opts_')) {
      await this.answerCallback(cq.id);
      const btnId = Number.parseInt(data.replace('adm_btn_opts_', ''), 10);
      await this.showManageBotButtonDetail(chatId, msgId, btnId);
      return;
    }

    if (data.startsWith('adm_btn_toggle_')) {
      const btnId = Number.parseInt(data.replace('adm_btn_toggle_', ''), 10);
      const updated = db.toggleBotButtonVisibility(btnId);
      await this.answerCallback(
        cq.id,
        updated?.is_active ? '👁️ تم إظهار الزر في القائمة الرئيسية!' : '🙈 تم إخفاء الزر!',
        true
      );
      await this.showManageBotButtonDetail(chatId, msgId, btnId);
      return;
    }

    if (data.startsWith('adm_btn_width_')) {
      const btnId = Number.parseInt(data.replace('adm_btn_width_', ''), 10);
      const existing = db.getBotButtonById(btnId);
      if (existing) {
        const nextWidth = existing.row_width === 'full' ? 'half' : 'full';
        db.updateBotButton(btnId, { row_width: nextWidth });
        await this.answerCallback(
          cq.id,
          nextWidth === 'full' ? '↔️ عرض الزر: كامل الصف' : '↔️ عرض الزر: نصف صف (زرّان)',
          true
        );
      }
      await this.showManageBotButtonDetail(chatId, msgId, btnId);
      return;
    }

    if (data.startsWith('adm_btn_up_') || data.startsWith('adm_btn_down_')) {
      const isUp = data.startsWith('adm_btn_up_');
      const btnId = Number.parseInt(data.replace(isUp ? 'adm_btn_up_' : 'adm_btn_down_', ''), 10);
      db.moveBotButton(btnId, isUp ? 'up' : 'down');
      await this.answerCallback(cq.id, isUp ? '⬆️ تم تحريك الزر لأعلى' : '⬇️ تم تحريك الزر لأسفل');
      await this.showManageBotButtonDetail(chatId, msgId, btnId);
      return;
    }

    if (data.startsWith('adm_btn_rename_')) {
      await this.answerCallback(cq.id);
      const btnId = Number.parseInt(data.replace('adm_btn_rename_', ''), 10);
      const btn = db.getBotButtonById(btnId);
      if (!btn) return;
      this.conversations.set(from.id, { type: 'adm_btn_rename', btnId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `✏️ *تغيير اسم الزر:*\nالاسم الحالي: ${btn.label}\n\nأرسل الاسم الجديد الآن:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_btn_opts_${btnId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_btn_relink_svc_')) {
      await this.answerCallback(cq.id);
      const rest = data.replace('adm_btn_relink_svc_', '');
      const [btnIdRaw, pageRaw] = rest.split('_p_');
      const btnId = Number.parseInt(btnIdRaw, 10);
      const page = Math.max(0, Number.parseInt(pageRaw || '0', 10) || 0);
      const btn = db.getBotButtonById(btnId);
      if (!btn) return;
      await this.showPickServiceForButton(chatId, msgId, {
        mode: 'relink',
        btnId,
        label: btn.label,
        page,
      });
      return;
    }

    if (data.startsWith('adm_relink_bind_svc_')) {
      const rest = data.replace('adm_relink_bind_svc_', '');
      const [btnIdRaw, svcIdRaw] = rest.split('_');
      const btnId = Number.parseInt(btnIdRaw, 10);
      const svcId = Number.parseInt(svcIdRaw, 10);
      const svc = db.getServiceById(svcId);
      if (!svc) {
        await this.answerCallback(cq.id, '⚠️ الخدمة غير موجودة.', true);
        return;
      }
      db.updateBotButton(btnId, { target_type: 'service', target_value: String(svc.id) });
      await this.answerCallback(cq.id, '✅ تم ربط الزر بالخدمة الجديدة بنجاح!', true);
      await this.showManageBotButtonDetail(chatId, msgId, btnId);
      return;
    }

    if (data.startsWith('adm_btn_del_')) {
      const btnId = Number.parseInt(data.replace('adm_btn_del_', ''), 10);
      const ok = db.deleteBotButton(btnId);
      await this.answerCallback(cq.id, ok ? '🗑️ تم حذف الزر من البوت نهائياً.' : '⚠️ الزر غير موجود.', true);
      await this.showManageBotButtons(chatId, msgId);
      return;
    }

    if (data === 'adm_btn_reset_defaults') {
      db.resetDefaultBotButtons();
      await this.answerCallback(cq.id, '🔄 تم استعادة الأزرار الافتراضية بنجاح!', true);
      await this.showManageBotButtons(chatId, msgId);
      return;
    }

    if (data === 'adm_btn_clear_all') {
      const cleared = db.clearAllBotButtons();
      await this.answerCallback(
        cq.id,
        `🗑️ تم إلغاء جميع الأزرار (${cleared.deletedCount}) للبدء من الصفر!`,
        true
      );
      await this.showManageBotButtons(chatId, msgId);
      return;
    }

    if (data === 'adm_manage_cats') {
      await this.answerCallback(cq.id);
      await this.showManageCategories(chatId, msgId);
      return;
    }

    if (data === 'adm_edit_cats_menu_text') {
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_cats_menu_text' });
      const current = db.getSetting('categories_menu_text', '');
      await this.sendOrEdit(
        chatId,
        msgId,
        `📝 *تعديل نص قائمة الأقسام الرئيسية:*\n\nالنص الحالي:\n${current}\n\nأرسل النص الجديد الآن:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'adm_manage_cats', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data === 'adm_psec_herosms' || data === 'adm_psec_jap') {
      await this.answerCallback(cq.id);
      const sec = data === 'adm_psec_herosms' ? 'herosms' : 'jap';
      await this.showAdminProviderSectionDetail(chatId, msgId, sec);
      return;
    }

    if (data === 'adm_toggle_psec_herosms' || data === 'adm_toggle_psec_jap') {
      const sec = data === 'adm_toggle_psec_herosms' ? 'herosms' : 'jap';
      const settingKey = sec === 'herosms' ? 'show_herosms_section' : 'show_jap_section';
      const nextVal = db.getSetting(settingKey, '1') === '1' ? '0' : '1';
      db.setSetting(settingKey, nextVal);
      await this.answerCallback(
        cq.id,
        nextVal === '1' ? '👁️ تم إظهار القسم للمستخدمين!' : '🙈 تم إخفاء القسم عن المستخدمين!',
        true
      );
      await this.showAdminProviderSectionDetail(chatId, msgId, sec);
      return;
    }

    if (data === 'adm_edit_psec_label_herosms' || data === 'adm_edit_psec_label_jap') {
      await this.answerCallback(cq.id);
      const sec = data === 'adm_edit_psec_label_herosms' ? 'herosms' : 'jap';
      const key = sec === 'herosms' ? 'herosms_section_label' : 'jap_section_label';
      this.conversations.set(from.id, { type: 'adm_edit_psec_label', section: sec });
      await this.sendOrEdit(
        chatId,
        msgId,
        `✏️ *تعديل اسم زر القسم:*\nالاسم الحالي: ${db.getSetting(key, '')}\n\nأرسل الاسم الجديد للزر الآن:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_psec_${sec}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data === 'adm_edit_psec_text_herosms' || data === 'adm_edit_psec_text_jap') {
      await this.answerCallback(cq.id);
      const sec = data === 'adm_edit_psec_text_herosms' ? 'herosms' : 'jap';
      const key = sec === 'herosms' ? 'herosms_section_text' : 'jap_section_text';
      this.conversations.set(from.id, { type: 'adm_edit_psec_text', section: sec });
      await this.sendOrEdit(
        chatId,
        msgId,
        `📝 *تعديل النص المكتوب داخل القسم:*\n\nالنص الحالي:\n${db.getSetting(key, '')}\n\nأرسل النص الجديد الآن:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_psec_${sec}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_cat_opts_')) {
      await this.answerCallback(cq.id);
      const catId = Number.parseInt(data.replace('adm_cat_opts_', ''), 10);
      await this.showAdminCategoryDetail(chatId, msgId, catId);
      return;
    }

    if (data.startsWith('adm_toggle_cat_')) {
      const catId = Number.parseInt(data.replace('adm_toggle_cat_', ''), 10);
      const updated = db.toggleCategoryVisibility(catId);
      if (!updated) {
        await this.answerCallback(cq.id, 'القسم غير موجود.', true);
        return;
      }
      await this.answerCallback(
        cq.id,
        updated.is_active ? '👁️ تم إظهار القسم للمستخدمين!' : '🙈 تم إخفاء القسم عن المستخدمين!',
        true
      );
      await this.showAdminCategoryDetail(chatId, msgId, catId);
      return;
    }

    if (data.startsWith('adm_edit_cat_name_')) {
      await this.answerCallback(cq.id);
      const catId = Number.parseInt(data.replace('adm_edit_cat_name_', ''), 10);
      const cat = db.getCategoryById(catId);
      if (!cat) return;
      this.conversations.set(from.id, { type: 'adm_edit_cat_name', catId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `✏️ *تعديل اسم وأيقونة القسم:*\nالاسم الحالي: ${cat.icon} ${cat.name}\n\nأرسل الاسم الجديد مع الأيقونة (مثال: \`💎 اشتراكات VIP\`):`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_cat_opts_${catId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_edit_cat_desc_')) {
      await this.answerCallback(cq.id);
      const catId = Number.parseInt(data.replace('adm_edit_cat_desc_', ''), 10);
      const cat = db.getCategoryById(catId);
      if (!cat) return;
      this.conversations.set(from.id, { type: 'adm_edit_cat_desc', catId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `📝 *تعديل النص المكتوب داخل قسم (${cat.icon} ${cat.name}):*\n\nالنص الحالي:\n${cat.description}\n\nأرسل النص الجديد الآن:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_cat_opts_${catId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_cat_svcs_')) {
      await this.answerCallback(cq.id);
      const catId = Number.parseInt(data.replace('adm_cat_svcs_', ''), 10);
      await this.showManageServicesByCategory(chatId, msgId, catId);
      return;
    }

    if (data.startsWith('adm_del_cat_')) {
      const catId = Number.parseInt(data.replace('adm_del_cat_', ''), 10);
      const ok = db.deleteCategory(catId);
      await this.answerCallback(cq.id, ok ? '🗑️ تم حذف القسم نهائياً!' : 'فشل حذف القسم.', true);
      await this.showManageCategories(chatId, msgId);
      return;
    }

    if (data === 'adm_start_add_cat') {
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_add_cat' });
      await this.sendOrEdit(
        chatId,
        msgId,
        '➕ أرسل اسم القسم الجديد مع الأيقونة (مثال: `💎 اشتراكات بريميوم`)',
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'adm_manage_cats', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data === 'adm_manage_services') {
      await this.answerCallback(cq.id);
      await this.showManageServices(chatId, msgId, 0);
      return;
    }

    if (data.startsWith('adm_manage_services_p_')) {
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(data.replace('adm_manage_services_p_', ''), 10) || 0);
      await this.showManageServices(chatId, msgId, page);
      return;
    }

    if (data.startsWith('adm_svc_opts_')) {
      await this.answerCallback(cq.id);
      const svcId = Number.parseInt(data.replace('adm_svc_opts_', ''), 10);
      await this.showAdminServiceDetail(chatId, msgId, svcId);
      return;
    }

    if (data.startsWith('adm_toggle_svc_')) {
      const svcId = Number.parseInt(data.replace('adm_toggle_svc_', ''), 10);
      const updated = db.toggleServiceVisibility(svcId);
      if (!updated) {
        await this.answerCallback(cq.id, 'الخدمة غير موجودة.', true);
        return;
      }
      await this.answerCallback(
        cq.id,
        updated.is_active ? '👁️ تم إظهار الخدمة للمستخدمين!' : '🙈 تم إخفاء الخدمة عن المستخدمين!',
        true
      );
      await this.showAdminServiceDetail(chatId, msgId, svcId);
      return;
    }

    if (data.startsWith('adm_edit_svc_name_')) {
      await this.answerCallback(cq.id);
      const svcId = Number.parseInt(data.replace('adm_edit_svc_name_', ''), 10);
      const svc = db.getServiceById(svcId);
      if (!svc) return;
      this.conversations.set(from.id, { type: 'adm_edit_svc_name', serviceId: svcId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `✏️ *تعديل اسم الخدمة:*\nالاسم الحالي: ${svc.name}\n\nأرسل الاسم الجديد للخدمة:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_svc_opts_${svcId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_edit_svc_desc_')) {
      await this.answerCallback(cq.id);
      const svcId = Number.parseInt(data.replace('adm_edit_svc_desc_', ''), 10);
      const svc = db.getServiceById(svcId);
      if (!svc) return;
      this.conversations.set(from.id, { type: 'adm_edit_svc_desc', serviceId: svcId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `📝 *تعديل النص/الوصف المكتوب للخدمة:*\n${svc.name}\n\nالنص الحالي:\n${svc.description}\n\nأرسل النص الجديد الآن:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_svc_opts_${svcId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_del_svc_')) {
      const svcId = Number.parseInt(data.replace('adm_del_svc_', ''), 10);
      db.deleteService(svcId);
      await this.answerCallback(cq.id, '🗑️ تم حذف الخدمة نهائياً!', true);
      await this.showManageServices(chatId, msgId, 0);
      return;
    }

    if (data.startsWith('adm_start_edit_price_')) {
      await this.answerCallback(cq.id);
      const svcId = Number.parseInt(data.replace('adm_start_edit_price_', ''), 10);
      const svc = db.getServiceById(svcId);
      if (!svc) return;
      this.conversations.set(from.id, { type: 'adm_edit_price', serviceId: svcId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `💵 *تعديل سعر:* ${svc.name}\nالسعر الحالي: \`$${formatUsdPrice(svc.price)}\`\n\nأرسل السعر الجديد بالدولار (يدعم حتى 5 خانات عشرية مثل \`0.00111\`):`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_svc_opts_${svcId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data === 'adm_start_add_svc') {
      await this.answerCallback(cq.id);
      const cats = db.getAllCategoriesAdmin();
      if (cats.length === 0) {
        await this.sendOrEdit(
          chatId,
          msgId,
          '⚠️ لا توجد أقسام حالياً. أضف قسماً أولاً.',
          [[{ text: '🔙 العودة لإدارة الخدمات', callback_data: 'adm_manage_services', style: 'danger' }]]
        );
        return;
      }
      const kb: InlineKeyboard = [
        ...cats.map((c) => [
          {
            text: `${c.is_active ? '🟢' : '🔴'} ${c.icon} ${c.name}`,
            callback_data: `adm_addsvc_cat_${c.id}`,
            style: 'success' as const,
          },
        ]),
        [{ text: '🔙 العودة لإدارة الخدمات', callback_data: 'adm_manage_services', style: 'danger' }],
      ];
      await this.editMessage(
        chatId,
        msgId,
        '➕ *إضافة خدمة جديدة (خطوة 1 من 4):*\n━━━━━━━━━━━━━━━━━━\nاختر القسم الذي تريد إضافة الخدمة بداخله:',
        kb,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_addsvc_cat_')) {
      await this.answerCallback(cq.id);
      const catId = Number.parseInt(data.replace('adm_addsvc_cat_', ''), 10);
      const cat = db.getCategoryById(catId);
      if (!cat) return;
      this.conversations.set(from.id, { type: 'adm_add_svc_name', catId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `➕ *إضافة خدمة في قسم (${cat.icon} ${cat.name}) — خطوة 2 من 4:*\n\n✏️ أرسل الآن *اسم الخدمة* الجديدة:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'adm_manage_services', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_addsvc_type_')) {
      await this.answerCallback(cq.id);
      const apiTypeRaw = data.replace('adm_addsvc_type_', '');
      const draft = this.pendingNewServices.get(from.id);
      if (!draft) {
        await this.sendOrEdit(
          chatId,
          msgId,
          '⚠️ انتهت جلسة إضافة الخدمة. اضغط إضافة خدمة جديدة للبدء مجدداً.',
          [[{ text: '🔙 العودة لإدارة الخدمات', callback_data: 'adm_manage_services', style: 'danger' }]]
        );
        return;
      }
      const apiType: ServiceApiType =
        apiTypeRaw === 'sms' || apiTypeRaw === 'smm' ? apiTypeRaw : 'manual';
      const minAmt = apiType === 'smm' ? 100 : 1;
      const maxAmt = apiType === 'smm' ? 50000 : apiType === 'sms' ? 1 : 100;
      const id = db.addService(
        draft.catId,
        draft.name,
        draft.description,
        draft.price,
        minAmt,
        maxAmt,
        apiType
      );
      this.pendingNewServices.delete(from.id);
      await this.editMessage(
        chatId,
        msgId,
        `✅ *تمت إضافة الخدمة الجديدة بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 رقم الخدمة: \`#${id}\`\n🏷️ الاسم: *${draft.name}*\n💰 السعر: \`$${formatUsdPrice(draft.price)}\`\n⚙️ النوع: \`${apiType}\``,
        [
          [{ text: '⚙️ فتح إعدادات الخدمة', callback_data: `adm_svc_opts_${id}`, style: 'primary' }],
          [{ text: '🏷️ العودة لكل الخدمات', callback_data: 'adm_manage_services', style: 'danger' }],
        ],
        'Markdown'
      );
      return;
    }

    // ---- Admin Control Over ALL SMS Services (Rename / Custom Price / Cancel-Disable) ----
    if (data.startsWith('adm_ctrl_herosms_p_')) {
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(data.replace('adm_ctrl_herosms_p_', ''), 10) || 0);
      await this.showAdminHeroSmsControlPage(chatId, msgId, page, '');
      return;
    }

    if (data === 'adm_search_herosms_ctrl') {
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_hero_search_ctrl' });
      await this.sendOrEdit(
        chatId,
        msgId,
        '🔍 *البحث في برمجيات الأرقام للتحكم بها:*\nأرسل اسم البرنامج أو رمزه (مثلاً: واتساب أو wa أو تليجرام أو tg أو openai)',
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'adm_ctrl_herosms_p_0', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_hero_item_')) {
      await this.answerCallback(cq.id);
      const code = data.replace('adm_hero_item_', '').trim();
      await this.showAdminHeroSmsItemDetail(chatId, msgId, code);
      return;
    }

    if (data.startsWith('adm_hero_toggle_')) {
      const code = data.replace('adm_hero_toggle_', '').trim();
      const cur = db.getProviderOverride('herosms', code);
      const nextDisabled = !cur?.isDisabled;
      db.setProviderOverride('herosms', code, { isDisabled: nextDisabled });
      await this.answerCallback(
        cq.id,
        nextDisabled ? '🚫 تم إلغاء/إخفاء هذا البرنامج عن المستخدمين!' : '✅ تم تفعيل وإظهار هذا البرنامج!',
        true
      );
      await this.showAdminHeroSmsItemDetail(chatId, msgId, code);
      return;
    }

    if (data.startsWith('adm_hero_rename_')) {
      await this.answerCallback(cq.id);
      const code = data.replace('adm_hero_rename_', '').trim();
      this.conversations.set(from.id, { type: 'adm_hero_rename', code });
      await this.sendOrEdit(
        chatId,
        msgId,
        `✏️ *تعديل اسم برنامج الأرقام (\`${code}\`):*\nأرسل الاسم الجديد الذي سيظهر للمستخدمين:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_hero_item_${code}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_hero_price_')) {
      await this.answerCallback(cq.id);
      const code = data.replace('adm_hero_price_', '').trim();
      this.conversations.set(from.id, { type: 'adm_hero_price', code });
      await this.sendOrEdit(
        chatId,
        msgId,
        `💵 *تحديد سعر مخصص لبرنامج الأرقام (\`${code}\`):*\nأرسل السعر الثابت بالدولار (مثلاً: \`0.85\`):`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_hero_item_${code}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_hero_resetprice_')) {
      const code = data.replace('adm_hero_resetprice_', '').trim();
      db.setProviderOverride('herosms', code, { customPrice: null });
      await this.answerCallback(cq.id, '♻️ تم إرجاع السعر للتسعير التلقائي حسب هامش الربح!', true);
      await this.showAdminHeroSmsItemDetail(chatId, msgId, code);
      return;
    }

    // ---- Admin Control Over ALL SMM Services (Rename / Custom Price / Cancel-Disable) ----
    if (data.startsWith('adm_ctrl_jap_p_')) {
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(data.replace('adm_ctrl_jap_p_', ''), 10) || 0);
      await this.showAdminJapControlPage(chatId, msgId, page, '');
      return;
    }

    if (data === 'adm_search_jap_ctrl') {
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_jap_search_ctrl' });
      await this.sendOrEdit(
        chatId,
        msgId,
        '🔍 *البحث في خدمات السوشيال للتحكم بها:*\nأرسل رقم الخدمة أو اسمها (مثلاً: Instagram أو TikTok أو 1234)',
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'adm_ctrl_jap_p_0', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_jap_item_')) {
      await this.answerCallback(cq.id);
      const serviceId = data.replace('adm_jap_item_', '').trim();
      await this.showAdminJapItemDetail(chatId, msgId, serviceId);
      return;
    }

    if (data.startsWith('adm_jap_toggle_')) {
      const serviceId = data.replace('adm_jap_toggle_', '').trim();
      const cur = db.getProviderOverride('jap', serviceId);
      const nextDisabled = !cur?.isDisabled;
      db.setProviderOverride('jap', serviceId, { isDisabled: nextDisabled });
      await this.answerCallback(
        cq.id,
        nextDisabled ? '🚫 تم إلغاء/إخفاء هذه الخدمة عن المستخدمين!' : '✅ تم تفعيل وإظهار هذه الخدمة!',
        true
      );
      await this.showAdminJapItemDetail(chatId, msgId, serviceId);
      return;
    }

    if (data.startsWith('adm_jap_rename_')) {
      await this.answerCallback(cq.id);
      const serviceId = data.replace('adm_jap_rename_', '').trim();
      this.conversations.set(from.id, { type: 'adm_jap_rename', serviceId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `✏️ *تعديل اسم خدمة السوشيال (#${serviceId}):*\nأرسل الاسم الجديد الذي سيظهر للمستخدمين:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_jap_item_${serviceId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_jap_price_')) {
      await this.answerCallback(cq.id);
      const serviceId = data.replace('adm_jap_price_', '').trim();
      this.conversations.set(from.id, { type: 'adm_jap_price', serviceId });
      await this.sendOrEdit(
        chatId,
        msgId,
        `💵 *تعديل سعر خدمة السوشيال (#${serviceId}) لكل 1000:*\nأرسل السعر الجديد بالدولار (مثلاً: \`1.50\`):`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: `adm_jap_item_${serviceId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_jap_resetprice_')) {
      const serviceId = data.replace('adm_jap_resetprice_', '').trim();
      db.setProviderOverride('jap', serviceId, { customPrice: null });
      await this.answerCallback(cq.id, '♻️ تم إرجاع السعر للتسعير التلقائي حسب هامش الربح!', true);
      await this.showAdminJapItemDetail(chatId, msgId, serviceId);
      return;
    }

    if (data === 'adm_manage_payments') {
      await this.answerCallback(cq.id);
      const methods = db.getPaymentMethods();
      const kb: InlineKeyboard = Object.entries(methods).map(([k, v]) => [
        { text: `✏️ تعديل: ${v.title}`, callback_data: `adm_edit_pm_${k}`, style: 'primary' as const },
      ]);
      kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }]);
      await this.editMessage(
        chatId,
        msgId,
        '💳 *إدارة بيانات وحسابات طرق الدفع:*\nاختر طريقة الدفع لتعديل تفاصيلها:',
        kb,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_edit_pm_')) {
      await this.answerCallback(cq.id);
      const pmKey = data.replace('adm_edit_pm_', '');
      const pm = db.getPaymentMethods()[pmKey];
      if (!pm) return;
      this.conversations.set(from.id, { type: 'adm_edit_pm', pmKey });
      await this.sendOrEdit(
        chatId,
        msgId,
        `✏️ *تعديل بيانات:* ${pm.title}\nالبيانات الحالية:\n${pm.details}\n\nأرسل البيانات الجديدة بالكامل:`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'adm_manage_payments', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (data === 'adm_manage_texts') {
      await this.answerCallback(cq.id);
      await this.editMessage(
        chatId,
        msgId,
        '📝 *لوحة إدارة وتخصيص نصوص ورسائل البوت:*',
        [
          [{ text: '👋 الرسالة الترحيبية (/start)', callback_data: 'adm_start_edit_welcome', style: 'primary' }],
          [{ text: '📢 رسالة الاشتراك الإجباري', callback_data: 'adm_start_edit_sub_text', style: 'primary' }],
          [{ text: '🔗 إدارة قنوات ومجموعات الاشتراك', callback_data: 'adm_manage_channels', style: 'success' }],
          [{ text: '💳 رسالة شحن الرصيد', callback_data: 'adm_start_edit_dep_text', style: 'primary' }],
          [{ text: '💬 رسالة الدعم الفني', callback_data: 'adm_start_edit_sup_text', style: 'primary' }],
          [{ text: '👥 رسالة الإحالة', callback_data: 'adm_start_edit_ref_text', style: 'primary' }],
          [{ text: '🛠️ رسالة وضع الصيانة', callback_data: 'adm_start_edit_maintenance_text', style: 'primary' }],
          [{ text: '🎁 تعديل قيمة مكافأة الإحالة ($)', callback_data: 'adm_start_edit_reward', style: 'primary' }],
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
        ],
        'Markdown'
      );
      return;
    }

    const textPromptMap: Record<string, { state: ConversationState; prompt: string; cancelCb?: string }> = {
      adm_start_edit_welcome: {
        state: { type: 'adm_welcome_text' },
        prompt: 'أرسل نص الرسالة الترحيبية الجديدة (المتغيرات: {name}, {id}, {balance}, {tg_id}):',
        cancelCb: 'adm_manage_texts',
      },
      adm_start_edit_sub_text: {
        state: { type: 'adm_sub_text' },
        prompt: 'أرسل نص رسالة الاشتراك الإجباري الجديد:',
        cancelCb: 'adm_manage_texts',
      },
      adm_start_edit_dep_text: {
        state: { type: 'adm_dep_text' },
        prompt: 'أرسل نص تعليمات شحن الرصيد الجديد:',
        cancelCb: 'adm_manage_texts',
      },
      adm_start_edit_sup_text: {
        state: { type: 'adm_sup_text' },
        prompt: 'أرسل نص الدعم الفني الجديد (يمكن استخدام {admin_id}):',
        cancelCb: 'adm_manage_texts',
      },
      adm_start_edit_ref_text: {
        state: { type: 'adm_ref_text' },
        prompt: 'أرسل نص الإحالة الجديد (المتغيرات: {link}, {reward}, {count}, {earnings}):',
        cancelCb: 'adm_manage_texts',
      },
      adm_start_edit_maintenance_text: {
        state: { type: 'adm_maintenance_text' },
        prompt: 'أرسل نص رسالة الصيانة الذي سيظهر للعملاء عند تفعيل وضع الصيانة:',
        cancelCb: 'adm_manage_texts',
      },
      adm_start_edit_reward: {
        state: { type: 'adm_reward_val' },
        prompt: `القيمة الحالية لمكافأة الإحالة: $${formatUsdPrice(db.getReferralReward())}\nأرسل القيمة الجديدة بالدولار:`,
        cancelCb: 'adm_manage_texts',
      },
      adm_start_lookup_user: {
        state: { type: 'adm_lookup_user' },
        prompt: '🔍 أرسل آيدي البوت (Account ID مثل 1001) أو آيدي تيليجرام للاستعلام:',
        cancelCb: 'admin_dashboard',
      },
      adm_start_edit_bal: {
        state: { type: 'adm_balance_edit' },
        prompt: '💰 أرسل المعطيات بالصيغة: <ID> <المبلغ> (مثال: 1001 5 أو 1001 -2):',
        cancelCb: 'admin_dashboard',
      },
      adm_start_broadcast: {
        state: { type: 'adm_broadcast' },
        prompt: '📢 أرسل رسالة الإذاعة العامة المراد إرسالها لجميع المستخدمين:',
        cancelCb: 'admin_dashboard',
      },
      adm_start_set_herosms_key: {
        state: { type: 'adm_herosms_key' },
        prompt: '🔑 أرسل مفتاح API Key الخاص ببوابة الأرقام الفورية:',
        cancelCb: 'adm_herosms_menu',
      },
      adm_start_set_jap_key: {
        state: { type: 'adm_jap_key' },
        prompt: '🔑 أرسل مفتاح API Key الخاص ببوابة خدمات السوشيال ميديا:',
        cancelCb: 'adm_jap_menu',
      },
      adm_start_add_chan: {
        state: { type: 'adm_add_channel' },
        prompt: '➕ أرسل بيانات القناة مفصولة بـ |:\nايدي_القناة | اسم_القناة | رابط_الدعوة',
        cancelCb: 'adm_manage_channels',
      },
    };

    if (data in textPromptMap) {
      await this.answerCallback(cq.id);
      const cfg = textPromptMap[data];
      this.conversations.set(from.id, cfg.state);
      await this.sendOrEdit(
        chatId,
        msgId,
        cfg.prompt,
        [[{ text: '❌ إلغاء والرجوع', callback_data: cfg.cancelCb || 'cancel_conv', style: 'danger' }]]
      );
      return;
    }

    if (data.startsWith('adm_toggle_ban_')) {
      const targetId = Number.parseInt(data.replace('adm_toggle_ban_', ''), 10);
      const updated = db.toggleUserBan(targetId);
      await this.answerCallback(
        cq.id,
        updated?.is_banned ? '⛔ تم حظر المستخدم بنجاح!' : '✅ تم إلغاء حظر المستخدم!',
        true
      );
      await this.showAdminDashboard(chatId, msgId);
      return;
    }

    if (data === 'adm_herosms_menu') {
      await this.answerCallback(cq.id);
      const key = smsClient.getApiKey();
      const preview = key.length > 10 ? `${key.slice(0, 6)}...${key.slice(-4)}` : 'غير مدخل بعد';
      await this.editMessage(
        chatId,
        msgId,
        `🔌 *إعدادات بوابة الأرقام الفورية:*\n🔑 المفتاح الحالي: \`${preview}\``,
        [
          [{ text: '🔑 إدخال / تحديث API Key', callback_data: 'adm_start_set_herosms_key', style: 'primary' }],
          [{ text: '💰 فحص رصيد بوابة الأرقام', callback_data: 'adm_check_herosms_bal', style: 'success' }],
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
        ],
        'Markdown'
      );
      return;
    }

    if (data === 'adm_check_herosms_bal') {
      const res = await smsClient.getBalance();
      await this.answerCallback(
        cq.id,
        res.ok
          ? `✅ الرصيد المتاح في بوابة الأرقام هو: $${formatUsdPrice(res.balance ?? 0)}`
          : `⚠️ ${res.error || 'تعذر التحقق من الرصيد.'}`,
        true
      );
      return;
    }

    if (data === 'adm_jap_menu') {
      await this.answerCallback(cq.id);
      const key = smmClient.getApiKey();
      const preview = key.length > 10 ? `${key.slice(0, 6)}...${key.slice(-4)}` : 'غير مدخل بعد';
      await this.editMessage(
        chatId,
        msgId,
        `🚀 *إعدادات بوابة السوشيال ميديا:*\n🔑 المفتاح الحالي: \`${preview}\``,
        [
          [{ text: '🔑 إدخال / تحديث API Key', callback_data: 'adm_start_set_jap_key', style: 'primary' }],
          [{ text: '💰 فحص رصيد بوابة السوشيال', callback_data: 'adm_check_jap_bal', style: 'success' }],
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
        ],
        'Markdown'
      );
      return;
    }

    if (data === 'adm_check_jap_bal') {
      const res = await smmClient.getBalance();
      await this.answerCallback(
        cq.id,
        res.ok
          ? `✅ الرصيد المتاح في بوابة السوشيال هو: $${formatUsdPrice(res.balance ?? 0)}`
          : `⚠️ ${res.error || 'تعذر التحقق من الرصيد.'}`,
        true
      );
      return;
    }

    if (data === 'adm_manage_channels') {
      await this.answerCallback(cq.id);
      await this.showManageChannels(chatId, msgId);
      return;
    }

    if (data === 'adm_toggle_maintenance') {
      const current = db.isMaintenanceModeEnabled();
      const nextVal = current ? '0' : '1';
      db.setSetting('maintenance_mode', nextVal);
      await this.answerCallback(
        cq.id,
        nextVal === '1'
          ? '🛠️ تم تفعيل وضع الصيانة! سيظهر للعملاء إشعار الصيانة.'
          : '🟢 تم إيقاف وضع الصيانة وعاد البوت للعمل بشكل طبيعي.',
        true
      );
      await this.showAdminDashboard(chatId, msgId);
      return;
    }

    if (data === 'adm_toggle_human_verify') {
      const current = db.getSetting('human_verification_enabled', '1') === '1';
      const nextVal = current ? '0' : '1';
      db.setSetting('human_verification_enabled', nextVal);
      await this.answerCallback(
        cq.id,
        nextVal === '1'
          ? '✅ تم تفعيل التحقق أنك لست روبوت للمستخدمين الجدد.'
          : '⚠️ تم إيقاف التحقق أنك لست روبوت مؤقتاً.',
        true
      );
      await this.showManageChannels(chatId, msgId);
      return;
    }

    if (data.startsWith('adm_del_chan_')) {
      const id = Number.parseInt(data.replace('adm_del_chan_', ''), 10);
      const ok = db.deleteRequiredChannel(id);
      await this.answerCallback(
        cq.id,
        ok ? '✅ تم حذف القناة من قائمة الاشتراك الإجباري.' : '⚠️ تعذر حذف القناة.',
        true
      );
      await this.showManageChannels(chatId, msgId);
      return;
    }

    await this.answerCallback(cq.id);
  }

  private async showManageCategories(chatId: number, msgId: number): Promise<void> {
    const categories = db.getAllCategoriesAdmin();
    const heroOn = db.getSetting('show_herosms_section', '1') === '1';
    const japOn = db.getSetting('show_jap_section', '1') === '1';
    const heroLabel = db.getSetting('herosms_section_label', '📱 جميع برمجيات الأرقام الفورية');
    const japLabel = db.getSetting('jap_section_label', '🚀 جميع خدمات السوشيال ميديا');

    const visibleCount = categories.filter((c) => c.is_active).length;
    const hiddenCount = categories.length - visibleCount;

    let text =
      '📁 *لوحة التحكم بجميع الأقسام (إظهار / إخفاء / تعديل النصوص):*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🟢 أقسام ظاهرة: \`${visibleCount}\` | 🔴 أقسام مخفية: \`${hiddenCount}\`\n` +
      'اضغط على أي قسم أدناه للتحكم بإظهاره أو إخفائه وتعديل النص المكتوب فيه وخدماته:\n\n';

    categories.forEach((c, idx) => {
      const status = c.is_active ? '🟢 ظاهر' : '🔴 مخفي';
      text += `${idx + 1}. ${c.icon} *${c.name}* (${status})\n`;
    });

    const kb: InlineKeyboard = [
      [
        {
          text: `${heroOn ? '🟢' : '🔴'} ${heroLabel}`,
          callback_data: 'adm_psec_herosms',
          style: heroOn ? 'success' : 'primary',
        },
      ],
      [
        {
          text: `${japOn ? '🟢' : '🔴'} ${japLabel}`,
          callback_data: 'adm_psec_jap',
          style: japOn ? 'success' : 'primary',
        },
      ],
      ...categories.map((c) => [
        {
          text: `${c.is_active ? '🟢' : '🔴'} ${c.icon} ${c.name}`,
          callback_data: `adm_cat_opts_${c.id}`,
          style: (c.is_active ? 'success' : 'primary') as 'success' | 'primary',
        },
      ]),
      [{ text: '📝 تعديل نص قائمة الأقسام الرئيسية', callback_data: 'adm_edit_cats_menu_text', style: 'primary' }],
      [{ text: '➕ إضافة قسم جديد', callback_data: 'adm_start_add_cat', style: 'success' }],
      [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
    ];
    await this.editMessage(chatId, msgId, text, kb, 'Markdown');
  }

  private async showAdminCategoryDetail(
    chatId: number,
    msgId: number | undefined,
    catId: number
  ): Promise<void> {
    const cat = db.getCategoryById(catId);
    if (!cat) {
      if (msgId) await this.showManageCategories(chatId, msgId);
      return;
    }
    const allSvcs = db.getAllServicesByCategoryAdmin(catId);
    const activeSvcs = allSvcs.filter((s) => s.is_active).length;
    const hiddenSvcs = allSvcs.length - activeSvcs;

    const text =
      `📂 *التحكم بالقسم:* ${cat.icon} *${cat.name}* (ID: \`${cat.id}\`)\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `📌 *الحالة:* ${cat.is_active ? '🟢 ظاهر للمستخدمين' : '🔴 مخفي عن المستخدمين'}\n` +
      `🏷️ *الخدمات:* \`${activeSvcs}\` ظاهرة | \`${hiddenSvcs}\` مخفية\n\n` +
      `📝 *النص المكتوب داخل القسم:*\n${cat.description || '—'}`;

    const kb: InlineKeyboard = [
      [
        {
          text: cat.is_active ? '🙈 إخفاء القسم عن المستخدمين' : '👁️ إظهار القسم للمستخدمين',
          callback_data: `adm_toggle_cat_${cat.id}`,
          style: 'primary',
        },
      ],
      [
        { text: '📝 تعديل النص المكتوب في القسم', callback_data: `adm_edit_cat_desc_${cat.id}`, style: 'primary' },
        { text: '✏️ تعديل الاسم والأيقونة', callback_data: `adm_edit_cat_name_${cat.id}`, style: 'primary' },
      ],
      [
        {
          text: `🏷️ إظهار/إخفاء وتعديل خدمات القسم (${allSvcs.length})`,
          callback_data: `adm_cat_svcs_${cat.id}`,
          style: 'success',
        },
      ],
      [{ text: '🗑️ حذف القسم نهائياً', callback_data: `adm_del_cat_${cat.id}`, style: 'danger' }],
      [{ text: '🔙 العودة لإدارة الأقسام', callback_data: 'adm_manage_cats', style: 'danger' }],
    ];

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
  }

  private async showAdminProviderSectionDetail(
    chatId: number,
    msgId: number | undefined,
    section: 'herosms' | 'jap'
  ): Promise<void> {
    const isHero = section === 'herosms';
    const isVisible =
      db.getSetting(isHero ? 'show_herosms_section' : 'show_jap_section', '1') === '1';
    const label = db.getSetting(
      isHero ? 'herosms_section_label' : 'jap_section_label',
      isHero ? '📱 جميع برمجيات الأرقام الفورية' : '🚀 جميع خدمات السوشيال ميديا'
    );
    const sectionText = db.getSetting(
      isHero ? 'herosms_section_text' : 'jap_section_text',
      ''
    );

    const text =
      `⚙️ *التحكم بالقسم المباشر (${isHero ? 'برمجيات الأرقام الفورية' : 'خدمات السوشيال ميديا'}):*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `📌 *الحالة:* ${isVisible ? '🟢 ظاهر في القائمة والأقسام' : '🔴 مخفي عن المستخدمين'}\n` +
      `🏷️ *اسم الزر:* ${label}\n\n` +
      `📝 *النص المكتوب في القسم:*\n${sectionText}`;

    const kb: InlineKeyboard = [
      [
        {
          text: isVisible ? '🙈 إخفاء القسم عن المستخدمين' : '👁️ إظهار القسم للمستخدمين',
          callback_data: `adm_toggle_psec_${section}`,
          style: 'primary',
        },
      ],
      [
        { text: '📝 تعديل النص المكتوب في القسم', callback_data: `adm_edit_psec_text_${section}`, style: 'primary' },
        { text: '✏️ تعديل اسم الزر', callback_data: `adm_edit_psec_label_${section}`, style: 'primary' },
      ],
      [{ text: '🔙 العودة لإدارة الأقسام', callback_data: 'adm_manage_cats', style: 'danger' }],
    ];

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
  }

  private async showManageServicesByCategory(
    chatId: number,
    msgId: number,
    catId: number
  ): Promise<void> {
    const cat = db.getCategoryById(catId);
    if (!cat) {
      await this.showManageCategories(chatId, msgId);
      return;
    }
    const svcs = db.getAllServicesByCategoryAdmin(catId);
    const activeCount = svcs.filter((s) => s.is_active).length;

    const kb: InlineKeyboard = svcs.map((s) => [
      {
        text: `${s.is_active ? '🟢' : '🔴'} ${s.name} ($${formatUsdPrice(s.price)})`,
        callback_data: `adm_svc_opts_${s.id}`,
        style: (s.is_active ? 'success' : 'primary') as 'success' | 'primary',
      },
    ]);
    kb.push([{ text: '➕ إضافة خدمة جديدة', callback_data: 'adm_start_add_svc', style: 'success' }]);
    kb.push([{ text: `🔙 العودة لإعدادات قسم ${cat.name}`, callback_data: `adm_cat_opts_${catId}`, style: 'danger' }]);

    const text =
      `🏷️ *خدمات قسم: ${cat.icon} ${cat.name}*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🟢 ظاهرة: \`${activeCount}\` | 🔴 مخفية: \`${svcs.length - activeCount}\`\n` +
      'اضغط على أي خدمة لإظهارها أو إخفائها أو تعديل اسمها ونصها وسعرها:';

    await this.editMessage(chatId, msgId, text, kb, 'Markdown');
  }

  private async showAdminServiceDetail(
    chatId: number,
    msgId: number | undefined,
    svcId: number
  ): Promise<void> {
    const svc = db.getServiceById(svcId);
    if (!svc) return;
    const cat = db.getCategoryById(svc.category_id);

    const text =
      `🏷️ *التحكم بالخدمة (ID: \`${svc.id}\`):*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `📂 *القسم:* ${cat ? `${cat.icon} ${cat.name} (${cat.is_active ? '🟢 ظاهر' : '🔴 مخفي'})` : '—'}\n` +
      `📌 *حالة الخدمة:* ${svc.is_active ? '🟢 ظاهرة للمستخدمين' : '🔴 مخفية عن المستخدمين'}\n` +
      `🏷️ *الاسم:* ${svc.name}\n` +
      `💰 *السعر:* \`$${formatUsdPrice(svc.price)}\` | ⚙️ *النوع:* \`${svc.api_type}\`\n\n` +
      `📝 *النص/الوصف المكتوب للخدمة:*\n${svc.description || '—'}`;

    const kb: InlineKeyboard = [
      [
        {
          text: svc.is_active ? '🙈 إخفاء الخدمة عن المستخدمين' : '👁️ إظهار الخدمة للمستخدمين',
          callback_data: `adm_toggle_svc_${svc.id}`,
          style: 'primary',
        },
      ],
      [
        { text: '📝 تعديل نص/وصف الخدمة', callback_data: `adm_edit_svc_desc_${svc.id}`, style: 'primary' },
        { text: '✏️ تعديل اسم الخدمة', callback_data: `adm_edit_svc_name_${svc.id}`, style: 'primary' },
      ],
      [
        { text: '💵 تعديل السعر', callback_data: `adm_start_edit_price_${svc.id}`, style: 'primary' },
        { text: '🗑️ حذف نهائي', callback_data: `adm_del_svc_${svc.id}`, style: 'danger' },
      ],
      [
        { text: '📂 العودة لخدمات القسم', callback_data: `adm_cat_svcs_${svc.category_id}`, style: 'danger' },
        { text: '🏷️ كل الخدمات', callback_data: 'adm_manage_services', style: 'danger' },
      ],
    ];

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
  }

  private async showManageServices(chatId: number, msgId: number, page = 0): Promise<void> {
    const services = db.getAllServicesAdmin(true);
    const activeCount = services.filter((s) => s.is_active && s.category_is_active).length;
    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(services.length / perPage));
    const safePage = Math.min(page, totalPages - 1);
    const slice = services.slice(safePage * perPage, (safePage + 1) * perPage);

    const kb: InlineKeyboard = [
      [{ text: '➕ إضافة خدمة جديدة (خطوة بخطوة)', callback_data: 'adm_start_add_svc', style: 'success' }],
      [
        { text: '📱 خدمات الأرقام (اسم/سعر/إلغاء)', callback_data: 'adm_ctrl_herosms_p_0', style: 'primary' },
        { text: '🚀 خدمات السوشيال (اسم/سعر/إلغاء)', callback_data: 'adm_ctrl_jap_p_0', style: 'primary' },
      ],
      ...slice.map((s) => [
        {
          text: `${s.is_active ? '🟢' : '🔴'} ${s.category_icon} ${s.name} ($${formatUsdPrice(s.price)})`,
          callback_data: `adm_svc_opts_${s.id}`,
          style: (s.is_active ? 'success' : 'primary') as 'success' | 'primary',
        },
      ]),
    ];
    if (totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) {
        navRow.push({ text: '➡️ السابق', callback_data: `adm_manage_services_p_${safePage - 1}`, style: 'primary' });
      }
      navRow.push({
        text: `${safePage + 1}/${totalPages}`,
        callback_data: `adm_manage_services_p_${safePage}`,
        style: 'primary',
      });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `adm_manage_services_p_${safePage + 1}`, style: 'primary' });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }]);
    await this.editMessage(
      chatId,
      msgId,
      `🏷️ *مركز التحكم بجميع الخدمات (إضافة / إلغاء / تعديل الاسم والسعر):*\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🟢 خدمات البوت الظاهرة: \`${activeCount}\` من \`${services.length}\`\n` +
        'اختر خدمة أدناه أو تحكم بخدمات الأرقام الفورية والسوشيال ميديا المباشرة:',
      kb,
      'Markdown'
    );
  }

  private async showAdminHeroSmsControlPage(
    chatId: number,
    msgId: number | undefined,
    page: number,
    query: string
  ): Promise<void> {
    const res = await smsClient.getServicesList(false, true);
    if (!res.ok || res.apps.length === 0) {
      const err = `⚠️ ${res.error || 'تعذر جلب برمجيات الأرقام حالياً.'}`;
      if (msgId) await this.editMessage(chatId, msgId, err);
      else await this.sendMessage(chatId, err);
      return;
    }

    const filtered = filterHeroApps(res.apps, query);
    const perPage = 12;
    const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    const safePage = Math.min(page, totalPages - 1);
    const slice = filtered.slice(safePage * perPage, (safePage + 1) * perPage);

    const kb: InlineKeyboard = [
      [{ text: '🔍 بحث عن برنامج أرقام', callback_data: 'adm_search_herosms_ctrl', style: 'primary' }],
    ];
    for (let i = 0; i < slice.length; i += 2) {
      const a1 = slice[i];
      const ov1 = db.getProviderOverride('herosms', a1.code);
      const row: InlineKeyboardButton[] = [
        {
          text: `${ov1?.isDisabled ? '🔴' : '🟢'} ${a1.arabicName.slice(0, 22)}${ov1?.customPrice !== undefined ? ` ($${formatUsdPrice(ov1.customPrice)})` : ''}`,
          callback_data: `adm_hero_item_${a1.code}`,
          style: ov1?.isDisabled ? 'primary' : 'success',
        },
      ];
      if (slice[i + 1]) {
        const a2 = slice[i + 1];
        const ov2 = db.getProviderOverride('herosms', a2.code);
        row.push({
          text: `${ov2?.isDisabled ? '🔴' : '🟢'} ${a2.arabicName.slice(0, 22)}${ov2?.customPrice !== undefined ? ` ($${formatUsdPrice(ov2.customPrice)})` : ''}`,
          callback_data: `adm_hero_item_${a2.code}`,
          style: ov2?.isDisabled ? 'primary' : 'success',
        });
      }
      kb.push(row);
    }

    if (!query && totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `adm_ctrl_herosms_p_${safePage - 1}`, style: 'primary' });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `adm_ctrl_herosms_p_${safePage}`, style: 'primary' });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `adm_ctrl_herosms_p_${safePage + 1}`, style: 'primary' });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة لإدارة الخدمات', callback_data: 'adm_manage_services', style: 'danger' }]);

    const header = query
      ? `🔍 *نتائج البحث الإداري عن "${query}" (${filtered.length}):*`
      : `📱 *التحكم بجميع برمجيات الأرقام الفورية (${res.apps.length} برنامج):*\nاضغط على أي برنامج لتعديل اسمه أو سعره أو إلغائه/إخفائه:`;

    if (msgId) await this.editMessage(chatId, msgId, header, kb, 'Markdown');
    else await this.sendMessage(chatId, header, kb, 'Markdown');
  }

  private async showAdminHeroSmsItemDetail(
    chatId: number,
    msgId: number | undefined,
    code: string
  ): Promise<void> {
    const res = await smsClient.getServicesList(false, true);
    const app = res.apps.find((a) => a.code === code);
    const ov = db.getProviderOverride('herosms', code);
    const displayName = ov?.customName || app?.arabicName || code.toUpperCase();
    const statusText = ov?.isDisabled ? '🔴 ملغاة/مخفية عن المستخدمين' : '🟢 مفعّلة وظاهرة';
    const priceText =
      ov?.customPrice !== undefined
        ? `$${formatUsdPrice(ov.customPrice)} (سعر مخصص)`
        : `تلقائي (التكلفة + ${smsClient.getProfitMargin()}%)`;

    const text =
      '📱 *التحكم بخدمة الأرقام الفورية:*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🆔 *الرمز:* \`${code}\`\n` +
      `🏷️ *الاسم الحالي:* ${displayName}\n` +
      `📌 *الحالة:* ${statusText}\n` +
      `💰 *التسعير:* ${priceText}`;

    const kb: InlineKeyboard = [
      [
        {
          text: ov?.isDisabled ? '✅ تفعيل وإظهار الخدمة' : '🚫 إلغاء/إخفاء الخدمة',
          callback_data: `adm_hero_toggle_${code}`,
          style: ov?.isDisabled ? 'success' : 'danger',
        },
      ],
      [
        { text: '✏️ تعديل اسم الخدمة', callback_data: `adm_hero_rename_${code}`, style: 'primary' },
        { text: '💵 تحديد سعر مخصص', callback_data: `adm_hero_price_${code}`, style: 'primary' },
      ],
      ...(ov?.customPrice !== undefined
        ? [[{ text: '♻️ إرجاع السعر التلقائي', callback_data: `adm_hero_resetprice_${code}`, style: 'primary' as const }]]
        : []),
      [{ text: '🔙 العودة لبرمجيات الأرقام', callback_data: 'adm_ctrl_herosms_p_0', style: 'danger' }],
    ];

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
  }

  private async showAdminJapControlPage(
    chatId: number,
    msgId: number | undefined,
    page: number,
    query: string
  ): Promise<void> {
    const res = await smmClient.getServices(false, true);
    if (!res.ok || res.services.length === 0) {
      const err = `⚠️ ${res.error || 'تعذر جلب خدمات السوشيال ميديا حالياً.'}`;
      if (msgId) await this.editMessage(chatId, msgId, err);
      else await this.sendMessage(chatId, err);
      return;
    }

    const filtered = filterJapServices(res.services, 'all', query);
    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    const safePage = Math.min(page, totalPages - 1);
    const slice = filtered.slice(safePage * perPage, (safePage + 1) * perPage);

    const kb: InlineKeyboard = [
      [{ text: '🔍 بحث برقم أو اسم خدمة السوشيال', callback_data: 'adm_search_jap_ctrl', style: 'primary' }],
      ...slice.map((s) => {
        const ov = db.getProviderOverride('jap', s.service);
        return [
          {
            text: `${ov?.isDisabled ? '🔴' : '🟢'} #${s.service} ${s.name.slice(0, 28)} ($${formatUsdPrice(s.sellRate)})`,
            callback_data: `adm_jap_item_${s.service}`,
            style: (ov?.isDisabled ? 'primary' : 'success') as 'success' | 'primary',
          },
        ];
      }),
    ];

    if (!query && totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `adm_ctrl_jap_p_${safePage - 1}`, style: 'primary' });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `adm_ctrl_jap_p_${safePage}`, style: 'primary' });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `adm_ctrl_jap_p_${safePage + 1}`, style: 'primary' });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة لإدارة الخدمات', callback_data: 'adm_manage_services', style: 'danger' }]);

    const header = query
      ? `🔍 *نتائج البحث الإداري في خدمات السوشيال عن "${query}" (${filtered.length}):*`
      : `🚀 *التحكم بجميع خدمات السوشيال ميديا (${res.services.length} خدمة):*\nاضغط على أي خدمة لتعديل اسمها أو سعرها أو إلغائها/إخفائها:`;

    if (msgId) await this.editMessage(chatId, msgId, header, kb, 'Markdown');
    else await this.sendMessage(chatId, header, kb, 'Markdown');
  }

  private async showAdminJapItemDetail(
    chatId: number,
    msgId: number | undefined,
    serviceId: string
  ): Promise<void> {
    const svc = await smmClient.getServiceById(serviceId, true);
    const ov = db.getProviderOverride('jap', serviceId);
    const displayName = ov?.customName || svc?.name || `خدمة #${serviceId}`;
    const statusText = ov?.isDisabled ? '🔴 ملغاة/مخفية عن المستخدمين' : '🟢 مفعّلة وظاهرة';
    const priceText =
      ov?.customPrice !== undefined
        ? `$${formatUsdPrice(ov.customPrice)} لكل 1000 (سعر مخصص)`
        : svc
          ? `$${formatUsdPrice(svc.sellRate)} لكل 1000 (تلقائي)`
          : 'تلقائي';

    const text =
      `🚀 *التحكم بخدمة السوشيال ميديا (#${serviceId}):*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🏷️ *الاسم الحالي:* ${displayName}\n` +
      `📂 *القسم:* ${svc?.category || '—'}\n` +
      `📌 *الحالة:* ${statusText}\n` +
      `💰 *السعر:* ${priceText}`;

    const kb: InlineKeyboard = [
      [
        {
          text: ov?.isDisabled ? '✅ تفعيل وإظهار الخدمة' : '🚫 إلغاء/إخفاء الخدمة',
          callback_data: `adm_jap_toggle_${serviceId}`,
          style: ov?.isDisabled ? 'success' : 'danger',
        },
      ],
      [
        { text: '✏️ تعديل اسم الخدمة', callback_data: `adm_jap_rename_${serviceId}`, style: 'primary' },
        { text: '💵 تعديل السعر لكل 1000', callback_data: `adm_jap_price_${serviceId}`, style: 'primary' },
      ],
      ...(ov?.customPrice !== undefined
        ? [[{ text: '♻️ إرجاع السعر التلقائي', callback_data: `adm_jap_resetprice_${serviceId}`, style: 'primary' as const }]]
        : []),
      [{ text: '🔙 العودة لخدمات السوشيال', callback_data: 'adm_ctrl_jap_p_0', style: 'danger' }],
    ];

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
  }

  private async showManageChannels(chatId: number, msgId: number): Promise<void> {
    const channels = db.getRequiredChannels();
    const hvEnabled = db.getSetting('human_verification_enabled', '1') === '1';
    let text = '📢 *إدارة قنوات الاشتراك الإجباري والحماية من الروبوتات:*\n━━━━━━━━━━━━━━━━━━\n';
    text += `🛡️ *التحقق أنك لست روبوت (للمستخدمين الجدد):* ${hvEnabled ? '🟢 مفعّل' : '🔴 معطّل'}\n\n`;
    if (channels.length === 0) {
      text += '⚠️ لا توجد قنوات اشتراك إجباري حالياً.\n';
    } else {
      channels.forEach((ch, idx) => {
        text += `${idx + 1}. *${ch.title}*\n   🆔 المعرّف: \`${ch.channel_id}\`\n   🔗 ${ch.invite_link}\n\n`;
      });
    }
    const kb: InlineKeyboard = [
      [
        {
          text: hvEnabled ? '🛡️ إيقاف التحقق أنك لست روبوت' : '🛡️ تفعيل التحقق أنك لست روبوت',
          callback_data: 'adm_toggle_human_verify',
          style: hvEnabled ? 'danger' : 'success',
        },
      ],
      ...channels.map((ch) => [
        { text: `❌ حذف: ${ch.title.slice(0, 25)}`, callback_data: `adm_del_chan_${ch.id}`, style: 'danger' as const },
      ]),
    ];
    kb.push([{ text: '➕ إضافة قناة أو مجموعة جديدة', callback_data: 'adm_start_add_chan', style: 'success' }]);
    kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }]);
    await this.editMessage(chatId, msgId, text, kb, 'Markdown');
  }

  // ==================== Multi-Step Conversations ====================
  private async handleConversationStep(
    msg: TelegramMessage,
    from: TelegramUser,
    state: ConversationState
  ): Promise<void> {
    const chatId = msg.chat.id;
    const text = (msg.text || '').trim();

    if (state.type === 'deposit_receipt') {
      const photoId = msg.photo?.[msg.photo.length - 1]?.file_id || msg.document?.file_id;
      if (!photoId) {
        await this.sendMessage(
          chatId,
          '⚠️ يرجى إرسال صورة إشعار التحويل بشكل صحيح (أو اضغط إلغاء للرجوع).',
          [[{ text: '❌ إلغاء والرجوع', callback_data: `dep_curr_${state.currencyCode}`, style: 'danger' }]]
        );
        return;
      }

      const caption = (msg.caption || '').trim();
      let parsedAmount: number | null = null;
      for (const word of caption.split(/\s+/)) {
        const cleaned = word.replace(/[$]|USD/gi, '').trim();
        const val = parseLocalizedNumber(cleaned);
        if (val !== null && Number.isFinite(val) && val > 0) {
          parsedAmount = val;
          break;
        }
      }

      const isPhoto = Boolean(msg.photo?.length);
      if (parsedAmount !== null) {
        await this.completeTelegramDepositSubmission({
          chatId,
          from,
          methodKey: state.methodKey,
          currencyCode: state.currencyCode,
          originalAmount: parsedAmount,
          photoId,
          caption,
          isPhoto,
        });
        return;
      }

      const user = db.getUser(from.id) ?? undefined;
      const currency = this.resolveDepositCurrency(state.currencyCode, user);
      this.conversations.set(from.id, {
        type: 'deposit_amount',
        methodKey: state.methodKey,
        currencyCode: currency.code,
        photoId,
        caption,
        isPhoto,
      });

      await this.sendMessage(
        chatId,
        `💵 *تحديد مبلغ التحويل (${currency.name}):*\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `تم استلام صورة الإيصال بنجاح ✅\n` +
          `أرسل الآن *المبلغ الذي قمت بتحويله* بعملة *${currency.name}* (${currency.symbol}):\n` +
          (currency.code === 'USD'
            ? '_مثال: 10 أو 25.5_'
            : `_سعر التحويل: $1 = ${currency.ratePerUsd} ${currency.symbol} — مثال: ${currency.ratePerUsd * 10}_`),
        [[{ text: '❌ إلغاء', callback_data: 'deposit_menu', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (state.type === 'deposit_amount') {
      const cleaned = text.replace(/[$]|USD/gi, '').trim();
      const parsedAmount = parseLocalizedNumber(cleaned);
      if (parsedAmount === null || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        const user = db.getUser(from.id) ?? undefined;
        const currency = this.resolveDepositCurrency(state.currencyCode, user);
        await this.sendMessage(
          chatId,
          `⚠️ يرجى إدخال مبلغ رقمي صحيح أكبر من الصفر بعملة *${currency.name}* (${currency.symbol}).`,
          [[{ text: '❌ إلغاء', callback_data: 'deposit_menu', style: 'danger' }]],
          'Markdown'
        );
        return;
      }

      await this.completeTelegramDepositSubmission({
        chatId,
        from,
        methodKey: state.methodKey,
        currencyCode: state.currencyCode,
        originalAmount: parsedAmount,
        photoId: state.photoId,
        caption: state.caption,
        isPhoto: state.isPhoto,
      });
      return;
    }

    if (state.type === 'stars_username') {
      const check = normalizeTelegramStarsUsername(text);
      if (!check.ok) {
        await this.sendMessage(
          chatId,
          `⚠️ ${check.error}`,
          [[{ text: '❌ إلغاء والرجوع لباقات النجوم', callback_data: 'stars_menu', style: 'danger' }]]
        );
        return;
      }
      const user = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');
      this.conversations.delete(from.id);
      await this.renderTelegramStarsConfirmScreen(
        chatId,
        undefined,
        user,
        state.serviceId,
        check.username,
        check.display
      );
      return;
    }

    if (state.type === 'stars_pay_custom') {
      if (!this.isStarsTopupEnabled()) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, '⚠️ الدفع عبر نجوم تيليجرام معطّل حالياً.');
        return;
      }
      const cleaned = text.replace(/[,،\s]/g, '');
      const stars = /^\d+$/.test(cleaned) ? Number.parseInt(cleaned, 10) : NaN;
      if (
        !Number.isInteger(stars) ||
        stars < MIN_STARS_TOPUP_AMOUNT ||
        stars > MAX_STARS_TOPUP_AMOUNT
      ) {
        await this.sendMessage(
          chatId,
          `⚠️ يرجى إدخال رقم صحيح بين ${MIN_STARS_TOPUP_AMOUNT} و ${MAX_STARS_TOPUP_AMOUNT.toLocaleString('en-US')} نجمة فقط.`,
          [[{ text: '❌ إلغاء والرجوع', callback_data: 'stars_pay_menu', style: 'danger' }]]
        );
        return;
      }
      const user = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');
      this.conversations.delete(from.id);
      await this.sendStarsTopupInvoice(chatId, user, stars);
      return;
    }

    if (state.type === 'order_link') {
      if (!text) {
        await this.sendMessage(chatId, 'يرجى إرسال الرابط أو المعرف المطلوب.', [
          [{ text: '❌ إلغاء والرجوع', callback_data: `cancel_conv_svc_${state.serviceId}`, style: 'danger' }],
        ]);
        return;
      }
      const svc = db.getServiceById(state.serviceId);
      if (!svc) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, 'حدث خطأ في الطلب.', [
          [{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
        ]);
        return;
      }

      if (svc.max_amount > svc.min_amount) {
        this.conversations.set(from.id, { type: 'order_qty', serviceId: svc.id, targetLink: text });
        await this.sendMessage(
          chatId,
          `🔢 *تحديد كمية الطلبية:*\n🏷️ *الخدمة:* ${svc.name}\n🎯 *الرابط:* \`${text}\`\n📊 *الحد:* \`${svc.min_amount}\` — \`${svc.max_amount}\`\n💰 *سعر كل ${svc.min_amount}:* \`${this.fmtMoney(svc.price, from.id)}\`\n\nأرسل الآن الكمية المطلوبة:`,
          [[{ text: '❌ إلغاء والرجوع للخدمة', callback_data: `cancel_conv_svc_${svc.id}`, style: 'danger' }]],
          'Markdown'
        );
        return;
      }

      this.conversations.delete(from.id);
      await this.executeTelegramOrder(chatId, from, svc.id, text, svc.min_amount, svc.price);
      return;
    }

    if (state.type === 'order_qty') {
      if (!/^\d+$/.test(text)) {
        await this.sendMessage(chatId, '⚠️ يرجى إدخال رقم صحيح للكمية.', [
          [{ text: '❌ إلغاء والرجوع للخدمة', callback_data: `cancel_conv_svc_${state.serviceId}`, style: 'danger' }],
        ]);
        return;
      }
      const qty = Number.parseInt(text, 10);
      const svc = db.getServiceById(state.serviceId);
      if (!svc) {
        this.conversations.delete(from.id);
        return;
      }
      if (qty < svc.min_amount || qty > svc.max_amount) {
        await this.sendMessage(
          chatId,
          `⚠️ الكمية خارج الحدود المسموحة (${svc.min_amount} — ${svc.max_amount}). أرسل كمية صالحة:`,
          [[{ text: '❌ إلغاء والرجوع للخدمة', callback_data: `cancel_conv_svc_${svc.id}`, style: 'danger' }]]
        );
        return;
      }
      const totalCost = Math.max(0.00001, roundUsdPrecision((svc.price / svc.min_amount) * qty));
      const user = db.getUser(from.id);
      if (!user || user.balance < totalCost) {
        this.conversations.delete(from.id);
        await this.sendMessage(
          chatId,
          `⚠️ رصيدك غير كافٍ! التكلفة المطلوبة ${this.fmtMoney(totalCost, from.id)} ورصيدك ${this.fmtMoney(user?.balance ?? 0, from.id)}.`,
          [
            [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
            [{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
          ]
        );
        return;
      }
      this.conversations.delete(from.id);
      await this.executeTelegramOrder(chatId, from, svc.id, state.targetLink, qty, totalCost);
      return;
    }

    // ---- Admin-Only Conversations (must not block customer live search/order flows below) ----
    if (state.type.startsWith('adm_') && from.id !== ADMIN_ID) {
      this.conversations.delete(from.id);
      return;
    }

    if (state.type === 'adm_broadcast') {
      this.conversations.delete(from.id);
      const content = text || msg.caption || '';
      if (!content) {
        await this.sendMessage(chatId, '⚠️ يرجى إرسال نص صالح للإذاعة.', [
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
        ]);
        return;
      }
      const delivery = await this.sendBroadcast(content);
      db.addBroadcastLog(content);
      await this.sendMessage(
        chatId,
        `✅ *اكتملت الإذاعة بنجاح!*\n• تم الإرسال إلى: \`${delivery.sent}\`\n• تعذر الإرسال إلى: \`${delivery.failed}\``,
        [[{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_balance_edit') {
      const parts = text.split(/\s+/);
      if (parts.length !== 2) {
        await this.sendMessage(chatId, 'صيغة غير صحيحة. يرجى إرسال: <ID> <المبلغ>', [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'admin_dashboard', style: 'danger' }],
        ]);
        return;
      }
      const targetId = Number.parseInt(parts[0], 10);
      const amountRaw = parseLocalizedNumber(parts[1]);
      if (!Number.isFinite(targetId) || amountRaw === null || !Number.isFinite(amountRaw)) {
        await this.sendMessage(chatId, 'يرجى كتابة أرقام صحيحة.', [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'admin_dashboard', style: 'danger' }],
        ]);
        return;
      }
      const amount = roundUsdPrecision(amountRaw);
      this.conversations.delete(from.id);
      const updated = db.updateBalance(targetId, amount);
      if (!updated) {
        await this.sendMessage(chatId, '❌ تعذر التعديل: المستخدم غير موجود أو الرصيد سيصبح سالباً.', [
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
        ]);
        return;
      }
      const signedDelta = `${amount >= 0 ? '+' : '-'}$${formatUsdPrice(Math.abs(amount))}`;
      await this.sendMessage(
        chatId,
        `✅ *تم تحديث الرصيد بنجاح!*\n👤 ${updated.first_name} (#${updated.account_id})\n💰 المعدل: \`${signedDelta}\`\n💵 الرصيد الجديد: \`$${formatUsdPrice(updated.balance)}\``,
        [[{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }]],
        'Markdown'
      );
      await this.sendMessage(
        updated.telegram_id,
        `🔔 قام المشرف بتعديل رصيدك بمقدار ${amount >= 0 ? '+' : ''}${this.fmtMoney(amount, updated)}.\n💵 رصيدك الحالي: ${this.fmtMoney(updated.balance, updated)}`
      );
      return;
    }

    if (state.type === 'adm_add_cat') {
      if (!text) return;
      const parts = text.split(/\s+/);
      let icon = '📁';
      let name = text;
      if (parts.length > 1) {
        if (parts[0].length <= 2) {
          icon = parts[0];
          name = parts.slice(1).join(' ');
        } else if (parts[parts.length - 1].length <= 2) {
          icon = parts[parts.length - 1];
          name = parts.slice(0, -1).join(' ');
        }
      }
      const id = db.addCategory(name, icon);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تمت إضافة القسم #${id}: ${icon} ${name}`,
        [
          [{ text: '⚙️ فتح إعدادات القسم', callback_data: `adm_cat_opts_${id}`, style: 'primary' }],
          [{ text: '📁 إدارة الأقسام', callback_data: 'adm_manage_cats', style: 'danger' }],
        ]
      );
      return;
    }

    if (state.type === 'adm_edit_cat_name') {
      if (!text) return;
      const current = db.getCategoryById(state.catId);
      if (!current) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, '⚠️ القسم غير موجود.');
        return;
      }
      const parts = text.split(/\s+/);
      let icon = current.icon;
      let name = text;
      if (parts.length > 1) {
        if (parts[0].length <= 2) {
          icon = parts[0];
          name = parts.slice(1).join(' ');
        } else if (parts[parts.length - 1].length <= 2) {
          icon = parts[parts.length - 1];
          name = parts.slice(0, -1).join(' ');
        }
      }
      db.updateCategory(state.catId, { name, icon });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم تحديث اسم القسم بنجاح إلى: ${icon} ${name}`,
        [[{ text: '📂 العودة لإعدادات القسم', callback_data: `adm_cat_opts_${state.catId}`, style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_edit_cat_desc') {
      if (!text) return;
      const updated = db.updateCategory(state.catId, { description: text });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        updated
          ? `✅ تم تحديث النص المكتوب داخل قسم (${updated.icon} ${updated.name}) بنجاح!`
          : '⚠️ القسم غير موجود.',
        [[{ text: '📂 العودة لإعدادات القسم', callback_data: `adm_cat_opts_${state.catId}`, style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_add_btn_label') {
      if (!text) return;
      if (text.length > 64) {
        await this.sendMessage(chatId, '⚠️ اسم الزر طويل جداً (الحد الأقصى 64 حرفاً). أرسل اسماً أقصر:');
        return;
      }
      this.conversations.delete(from.id);
      this.pendingNewButtonLabel.set(from.id, text);
      await this.sendMessage(
        chatId,
        `✅ *تم حفظ اسم الزر:* ${text}\n\n🔗 *خطوة 2 من 2:* اختر الخدمة أو الوجهة التي تريد ربط هذا الزر بها:`,
        [
          [{ text: '🏷️ ربط بخدمة محددة من البوت', callback_data: 'adm_addbtn_pick_svc_p_0', style: 'success' }],
          [{ text: '📂 ربط بقسم خدمات كامل', callback_data: 'adm_addbtn_pick_cat', style: 'success' }],
          [{ text: '🌐 ربط بقسم خدمات مباشر', callback_data: 'adm_addbtn_pick_prov', style: 'success' }],
          [
            { text: '📝 رسالة نصية مخصصة', callback_data: 'adm_addbtn_type_text', style: 'primary' },
            { text: '🔗 رابط خارجي (URL)', callback_data: 'adm_addbtn_type_url', style: 'primary' },
          ],
          [{ text: '🔙 إلغاء والعودة لإدارة الأزرار', callback_data: 'adm_manage_buttons', style: 'danger' }],
        ],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_add_btn_text') {
      if (!text) return;
      const created = db.addBotButton({
        label: state.label,
        target_type: 'text',
        target_value: text,
        row_width: 'full',
      });
      this.conversations.delete(from.id);
      this.pendingNewButtonLabel.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم إنشاء الزر (${created.label}) وربطه بالرسالة النصية بنجاح!`,
        [[{ text: '🎛️ العودة لإدارة أزرار البوت', callback_data: 'adm_manage_buttons', style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_add_btn_url') {
      if (!isValidExternalButtonUrl(text)) {
        await this.sendMessage(chatId, '⚠️ يرجى إرسال رابط صحيح يبدأ بـ https:// أو http://.');
        return;
      }
      const created = db.addBotButton({
        label: state.label,
        target_type: 'url',
        target_value: text.trim(),
        row_width: 'full',
      });
      this.conversations.delete(from.id);
      this.pendingNewButtonLabel.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم إنشاء زر الرابط (${created.label}) وإضافته للقائمة الرئيسية بنجاح!`,
        [[{ text: '🎛️ العودة لإدارة أزرار البوت', callback_data: 'adm_manage_buttons', style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_btn_rename') {
      if (!text || text.length > 64) {
        await this.sendMessage(chatId, '⚠️ يرجى إرسال اسم صالح (من 1 إلى 64 حرفاً).');
        return;
      }
      const updated = db.updateBotButton(state.btnId, { label: text });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        updated
          ? `✅ تم تغيير اسم الزر بنجاح إلى: ${updated.label}`
          : '⚠️ الزر غير موجود.',
        [[{ text: '🎛️ العودة لإعدادات الزر', callback_data: `adm_btn_opts_${state.btnId}`, style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_cats_menu_text') {
      if (!text) return;
      db.setSetting('categories_menu_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        '✅ تم تحديث نص قائمة الأقسام الرئيسية بنجاح!',
        [[{ text: '📁 العودة لإدارة الأقسام', callback_data: 'adm_manage_cats', style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_edit_psec_label') {
      if (!text) return;
      const key = state.section === 'herosms' ? 'herosms_section_label' : 'jap_section_label';
      db.setSetting(key, text);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم تحديث اسم الزر بنجاح إلى: ${text}`,
        [[{ text: '⚙️ العودة لإعدادات القسم', callback_data: `adm_psec_${state.section}`, style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_edit_psec_text') {
      if (!text) return;
      const key = state.section === 'herosms' ? 'herosms_section_text' : 'jap_section_text';
      db.setSetting(key, text);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        '✅ تم تحديث النص المكتوب في القسم بنجاح!',
        [[{ text: '⚙️ العودة لإعدادات القسم', callback_data: `adm_psec_${state.section}`, style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_add_svc_name') {
      if (!text) return;
      this.conversations.set(from.id, {
        type: 'adm_add_svc_price',
        catId: state.catId,
        name: text,
      });
      await this.sendMessage(
        chatId,
        `➕ *إضافة خدمة (${text}) — خطوة 3 من 4:*\n\n💵 أرسل الآن *سعر الخدمة* بالدولار (مثلاً: \`1.50\`):`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'adm_manage_services', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_add_svc_price') {
      const price = Number.parseFloat(text.replace('$', ''));
      if (!Number.isFinite(price) || price < 0) {
        await this.sendMessage(chatId, '⚠️ يرجى إرسال رقم سعر صالح (مثلاً: 1.50).', [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'adm_manage_services', style: 'danger' }],
        ]);
        return;
      }
      this.conversations.set(from.id, {
        type: 'adm_add_svc_desc',
        catId: state.catId,
        name: state.name,
        price,
      });
      await this.sendMessage(
        chatId,
        `➕ *إضافة خدمة (${state.name} — $${formatUsdPrice(price)}) — خطوة 4 من 4:*\n\n📝 أرسل *وصف الخدمة* (أو أرسل \`-\` لاستخدام وصف افتراضي):`,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'adm_manage_services', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_add_svc_desc') {
      const description = !text || text === '-' ? 'تنفيذ تلقائي وسريع' : text;
      this.conversations.delete(from.id);
      this.pendingNewServices.set(from.id, {
        catId: state.catId,
        name: state.name,
        price: state.price,
        description,
      });
      await this.sendMessage(
        chatId,
        `⚙️ *اختر نوع التنفيذ لخدمة (${state.name}):*`,
        [
          [{ text: '⚡ تنفيذ مباشر / يدوي (Manual)', callback_data: 'adm_addsvc_type_manual', style: 'success' }],
          [{ text: '📱 رقم افتراضي فوري (SMS)', callback_data: 'adm_addsvc_type_sms', style: 'success' }],
          [{ text: '🚀 خدمات سوشيال ميديا (SMM)', callback_data: 'adm_addsvc_type_smm', style: 'success' }],
          [{ text: '❌ إلغاء والرجوع', callback_data: 'adm_manage_services', style: 'danger' }],
        ],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_hero_search_ctrl') {
      this.conversations.delete(from.id);
      await this.showAdminHeroSmsControlPage(chatId, undefined, 0, text);
      return;
    }

    if (state.type === 'adm_hero_rename') {
      if (!text) return;
      db.setProviderOverride('herosms', state.code, { customName: text });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم تعديل اسم برنامج الأرقام (\`${state.code}\`) إلى: *${text}*`,
        [[{ text: '⚙️ العودة لإعدادات البرنامج', callback_data: `adm_hero_item_${state.code}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_hero_price') {
      const price = Number.parseFloat(text.replace('$', ''));
      if (!Number.isFinite(price) || price < 0) {
        await this.sendMessage(chatId, '⚠️ يرجى إرسال رقم سعر صالح بالدولار.');
        return;
      }
      db.setProviderOverride('herosms', state.code, { customPrice: price });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم تحديد سعر برنامج الأرقام (\`${state.code}\`) إلى \`$${formatUsdPrice(price)}\` بنجاح!`,
        [[{ text: '⚙️ العودة لإعدادات البرنامج', callback_data: `adm_hero_item_${state.code}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_jap_search_ctrl') {
      this.conversations.delete(from.id);
      await this.showAdminJapControlPage(chatId, undefined, 0, text);
      return;
    }

    if (state.type === 'adm_jap_rename') {
      if (!text) return;
      db.setProviderOverride('jap', state.serviceId, { customName: text });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم تعديل اسم خدمة السوشيال (#${state.serviceId}) إلى: *${text}*`,
        [[{ text: '⚙️ العودة لإعدادات الخدمة', callback_data: `adm_jap_item_${state.serviceId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_jap_price') {
      const price = Number.parseFloat(text.replace('$', ''));
      if (!Number.isFinite(price) || price < 0) {
        await this.sendMessage(chatId, '⚠️ يرجى إرسال رقم سعر صالح بالدولار.');
        return;
      }
      db.setProviderOverride('jap', state.serviceId, { customPrice: price });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم تعديل سعر خدمة السوشيال (#${state.serviceId}) إلى \`$${formatUsdPrice(price)}\` لكل 1000!`,
        [[{ text: '⚙️ العودة لإعدادات الخدمة', callback_data: `adm_jap_item_${state.serviceId}`, style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_add_svc') {
      const parts = text.split('|').map((p) => p.trim());
      if (parts.length < 3) {
        await this.sendMessage(chatId, 'صيغة غير صحيحة: <معرف القسم> | <اسم الخدمة> | <السعر> | <الوصف>');
        return;
      }
      const catId = Number.parseInt(parts[0], 10);
      const name = parts[1];
      const price = Number.parseFloat(parts[2].replace('$', ''));
      const desc = parts[3] || 'تنفيذ فوري';
      if (!db.getCategoryById(catId) || !name || !Number.isFinite(price) || price < 0) {
        await this.sendMessage(chatId, 'يرجى التأكد من معرف القسم والسعر.');
        return;
      }
      const id = db.addService(catId, name, desc, price);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تمت إضافة الخدمة #${id}: ${name} ($${formatUsdPrice(price)})`,
        [[{ text: '🏷️ فتح إعدادات الخدمة', callback_data: `adm_svc_opts_${id}`, style: 'primary' }]]
      );
      return;
    }

    if (state.type === 'adm_edit_price') {
      const price = Number.parseFloat(text.replace('$', ''));
      if (!Number.isFinite(price) || price < 0) {
        await this.sendMessage(chatId, 'يرجى إرسال رقم سعر صالح.');
        return;
      }
      db.updateServicePrice(state.serviceId, price);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تم تحديث سعر الخدمة إلى $${formatUsdPrice(price)} بنجاح!`,
        [[{ text: '🏷️ العودة لإعدادات الخدمة', callback_data: `adm_svc_opts_${state.serviceId}`, style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_edit_svc_name') {
      if (!text) return;
      const updated = db.updateService(state.serviceId, { name: text });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        updated ? `✅ تم تحديث اسم الخدمة بنجاح إلى: ${updated.name}` : '⚠️ الخدمة غير موجودة.',
        [[{ text: '🏷️ العودة لإعدادات الخدمة', callback_data: `adm_svc_opts_${state.serviceId}`, style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_edit_svc_desc') {
      if (!text) return;
      const updated = db.updateService(state.serviceId, { description: text });
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        updated ? `✅ تم تحديث نص/وصف الخدمة (${updated.name}) بنجاح!` : '⚠️ الخدمة غير موجودة.',
        [[{ text: '🏷️ العودة لإعدادات الخدمة', callback_data: `adm_svc_opts_${state.serviceId}`, style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_edit_pm') {
      if (!text) return;
      const updated = db.updatePaymentMethod(state.pmKey, text);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        updated ? `✅ تم تحديث بيانات التحويل لـ (${updated.title}) بنجاح!` : '⚠️ طريقة الدفع غير موجودة.',
        [[{ text: '🔙 العودة لطرق الدفع', callback_data: 'adm_manage_payments', style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_lookup_user') {
      if (!/^\d+$/.test(text)) {
        await this.sendMessage(chatId, 'يرجى إرسال رقم آيدي صالح.', [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'admin_dashboard', style: 'danger' }],
        ]);
        return;
      }
      this.conversations.delete(from.id);
      const target = db.findUserByIdOrAccount(Number.parseInt(text, 10));
      if (!target) {
        await this.sendMessage(chatId, '❌ لم يتم العثور على أي مستخدم بهذا المعرف.', [
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
        ]);
        return;
      }
      const refStats = db.getReferralStats(target.telegram_id);
      const orders = db.getUserOrders(target.telegram_id, 5);
      await this.sendMessage(
        chatId,
        `👤 *بيانات المستخدم:*\n🆔 Account ID: \`${target.account_id}\`\n🆔 TG ID: \`${target.telegram_id}\`\n👤 الاسم: ${target.first_name}\n💵 الرصيد: \`$${formatUsdPrice(target.balance)}\`\n👥 الإحالات: \`${refStats.count}\` | 📦 الطلبات: \`${orders.length}\`\n🛡️ الحالة: ${target.is_banned ? '⛔ محظور' : '✅ نشط'}`,
        [
          [{ text: target.is_banned ? '🟢 إلغاء الحظر' : '🔴 حظر المستخدم', callback_data: `adm_toggle_ban_${target.telegram_id}`, style: target.is_banned ? 'success' : 'danger' }],
          [{ text: '💰 تعديل رصيده', callback_data: 'adm_start_edit_bal', style: 'primary' }],
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
        ],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_herosms_key') {
      if (text.length < 8) {
        await this.sendMessage(chatId, 'يرجى إرسال مفتاح API صالح.', [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'adm_herosms_menu', style: 'danger' }],
        ]);
        return;
      }
      smsClient.setApiKey(text);
      this.conversations.delete(from.id);
      const res = await smsClient.getBalance();
      await this.sendMessage(
        chatId,
        res.ok
          ? `✅ تم ربط بوابة الأرقام الفورية بنجاح! الرصيد: $${formatUsdPrice(res.balance ?? 0)}`
          : '⚠️ تم حفظ المفتاح، لكن تعذر جلب الرصيد حالياً.',
        [[{ text: '⚙️ إدارة بوابة الأرقام', callback_data: 'adm_herosms_menu', style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_jap_key') {
      if (text.length < 8) {
        await this.sendMessage(chatId, 'يرجى إرسال مفتاح API صالح.', [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'adm_jap_menu', style: 'danger' }],
        ]);
        return;
      }
      smmClient.setApiKey(text);
      this.conversations.delete(from.id);
      const res = await smmClient.getBalance();
      await this.sendMessage(
        chatId,
        res.ok
          ? `✅ تم ربط بوابة السوشيال ميديا بنجاح! الرصيد: $${formatUsdPrice(res.balance ?? 0)}`
          : '⚠️ تم حفظ المفتاح، لكن تعذر جلب الرصيد حالياً.',
        [[{ text: '⚙️ إدارة بوابة السوشيال', callback_data: 'adm_jap_menu', style: 'danger' }]]
      );
      return;
    }

    if (state.type === 'adm_welcome_text') {
      db.setSetting('welcome_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ الرسالة الترحيبية بنجاح!', [
        [{ text: '🔙 العودة لإدارة النصوص', callback_data: 'adm_manage_texts', style: 'danger' }],
      ]);
      return;
    }
    if (state.type === 'adm_sub_text') {
      db.setSetting('channel_sub_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة الاشتراك الإجباري بنجاح!', [
        [{ text: '🔙 العودة لإدارة النصوص', callback_data: 'adm_manage_texts', style: 'danger' }],
      ]);
      return;
    }
    if (state.type === 'adm_dep_text') {
      db.setSetting('deposit_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة شحن الرصيد بنجاح!', [
        [{ text: '🔙 العودة لإدارة النصوص', callback_data: 'adm_manage_texts', style: 'danger' }],
      ]);
      return;
    }
    if (state.type === 'adm_sup_text') {
      db.setSetting('support_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة الدعم الفني بنجاح!', [
        [{ text: '🔙 العودة لإدارة النصوص', callback_data: 'adm_manage_texts', style: 'danger' }],
      ]);
      return;
    }
    if (state.type === 'adm_ref_text') {
      db.setSetting('referral_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة الإحالة بنجاح!', [
        [{ text: '🔙 العودة لإدارة النصوص', callback_data: 'adm_manage_texts', style: 'danger' }],
      ]);
      return;
    }
    if (state.type === 'adm_maintenance_text') {
      db.setSetting('maintenance_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة وضع الصيانة بنجاح!', [
        [{ text: '🔙 العودة لإدارة النصوص', callback_data: 'adm_manage_texts', style: 'danger' }],
      ]);
      return;
    }
    if (state.type === 'adm_reward_val') {
      const val = Number.parseFloat(text.replace('$', ''));
      if (!Number.isFinite(val) || val < 0) {
        await this.sendMessage(chatId, 'يرجى إرسال رقم صالح للمكافأة.', [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'admin_dashboard', style: 'danger' }],
        ]);
        return;
      }
      db.setSetting('referral_reward', String(roundUsdPrecision(val)));
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, `✅ تم تحديث قيمة مكافأة الإحالة إلى $${formatUsdPrice(val)} بنجاح!`, [
        [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }],
      ]);
      return;
    }
    if (state.type === 'adm_add_channel') {
      const parts = text.split('|').map((p) => p.trim());
      if (parts.length < 3 || !parts[2].startsWith('http')) {
        await this.sendMessage(
          chatId,
          '⚠️ صيغة غير صحيحة. أرسل: ايدي_القناة | اسم_القناة | رابط_الدعوة (يبدأ بـ https://)'
        );
        return;
      }
      db.addRequiredChannel(parts[0], parts[1], parts[2]);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        `✅ تمت إضافة القناة بنجاح: ${parts[1]} (${parts[0]})`,
        [[{ text: '📢 عرض قنوات الاشتراك الإجباري', callback_data: 'adm_manage_channels', style: 'primary' }]]
      );
      return;
    }

    // ---- Live SMS Search ----
    if (state.type === 'herosms_search') {
      this.conversations.delete(from.id);
      await this.showHeroSmsAppsPage(chatId, undefined, 0, text);
      return;
    }

    // ---- Live SMM Search ----
    if (state.type === 'jap_search') {
      this.conversations.delete(from.id);
      const ctx = this.getUserBrowseContext(from.id);
      ctx.japSearchQuery = text;
      ctx.japServicesCb = undefined;
      const res = await smmClient.getServices();
      if (!res.ok) {
        await this.sendMessage(chatId, `⚠️ ${res.error || 'تعذر جلب خدمات السوشيال ميديا حالياً.'}`, [
          [{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
        ]);
        return;
      }
      const matches = filterJapServices(res.services, 'all', text).slice(0, 12);
      if (matches.length === 0) {
        await this.sendMessage(
          chatId,
          `لم يتم العثور على خدمات مطابقة لـ "${text}".`,
          [
            [{ text: '🔍 بحث جديد', callback_data: 'jap_search_services', style: 'primary' }],
            [{ text: '🚀 تصفح جميع أقسام السوشيال', callback_data: 'jap_cats_p_0', style: 'success' }],
            ...this.getBackMainButtonRow(),
          ]
        );
        return;
      }
      const kb: InlineKeyboard = matches.map((s) => [
        {
          text: `#${s.service} | ${s.name.slice(0, 34)} — ${this.fmtMoney(s.sellRate, from.id)}/1K`,
          callback_data: `jap_svc_${s.service}`,
          style: 'success' as const,
        },
      ]);
      kb.push([
        { text: '🔍 بحث جديد', callback_data: 'jap_search_services', style: 'primary' },
      ]);
      kb.push(...this.buildFooterNavRows({ text: '⬅️ أقسام السوشيال', callback_data: ctx.japCatsCb || 'jap_cats_p_0' }));
      await this.sendMessage(
        chatId,
        `🔎 *نتائج البحث عن "${text}"* (أول ${matches.length} نتيجة):`,
        kb,
        'Markdown'
      );
      return;
    }

    // ---- Live SMM Order: Step 1 Link ----
    if (state.type === 'jap_order_link') {
      const svc = await smmClient.getServiceById(state.japServiceId);
      if (!svc) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, '⚠️ الخدمة غير متوفرة حالياً.');
        return;
      }
      this.conversations.set(from.id, {
        type: 'jap_order_qty',
        japServiceId: svc.service,
        targetLink: text,
      });
      await this.sendMessage(
        chatId,
        `📊 *أرسل الآن الكمية المطلوبة:*\n` +
          `الحد الأدنى: \`${svc.min}\` | الحد الأقصى: \`${svc.max}\`\n` +
          `السعر لكل 1000: \`${this.fmtMoney(svc.sellRate, from.id)}\``,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'cancel_conv', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    // ---- Live SMM Order: Step 2 Quantity & Execution ----
    if (state.type === 'jap_order_qty') {
      const qty = Number.parseInt(text, 10);
      const svc = await smmClient.getServiceById(state.japServiceId);
      if (!svc) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, '⚠️ الخدمة غير متوفرة حالياً.');
        return;
      }
      if (!Number.isFinite(qty) || qty < svc.min || qty > svc.max) {
        await this.sendMessage(chatId, `⚠️ الكمية يجب أن تكون بين ${svc.min} و ${svc.max}.`, [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'cancel_conv', style: 'danger' }],
        ]);
        return;
      }
      const totalCost = calculateSmmTotalCost(svc.rate, qty, smmClient.getProfitMargin());
      const user = db.getUser(from.id);
      if (!user || user.balance < totalCost) {
        this.conversations.delete(from.id);
        await this.sendMessage(
          chatId,
          `⚠️ رصيدك غير كافٍ! التكلفة المطلوبة \`${this.fmtMoney(totalCost, from.id)}\` ورصيدك \`${this.fmtMoney(user?.balance ?? 0, from.id)}\`.`,
          [
            [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
            [{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
          ],
          'Markdown'
        );
        return;
      }

      const japRes = await smmClient.addOrderDetailed(svc.service, state.targetLink, qty);
      this.conversations.delete(from.id);
      if (!japRes.ok || !japRes.orderId) {
        await this.sendMessage(
          chatId,
          `⚠️ ${japRes.error || 'تعذر تنفيذ الطلب حالياً.'}\nلم يتم خصم أي رصيد من حسابك.`,
          [[{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }]]
        );
        return;
      }

      const order = db.createOrder({
        userId: from.id,
        serviceId: 0,
        serviceNameOverride: `#${svc.service} | ${svc.name}`,
        apiTypeOverride: 'smm',
        targetLink: state.targetLink,
        quantity: qty,
        cost: totalCost,
        externalOrderId: japRes.orderId,
        providerId: 'jap',
        providerName: smmClient.getActiveProviderName(),
      });

      if (!order) {
        await this.sendMessage(chatId, '⚠️ فشل تسجيل الطلب بسبب عدم كفاية الرصيد.');
        return;
      }

      await this.notifyPublicChannelOfPurchase(order);
      const remaining = db.getUser(from.id)?.balance ?? 0;
      await this.sendMessage(
        chatId,
        '✅ *تم تنفيذ طلبك الفوري بنجاح!*\n' +
          '━━━━━━━━━━━━━━━━━━\n' +
          `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
          `🌐 *رقم التنفيذ:* \`#${japRes.orderId}\`\n` +
          `🏷️ *الخدمة:* ${svc.name}\n` +
          `🎯 *الرابط:* \`${state.targetLink}\`\n` +
          `📊 *الكمية:* \`${qty}\`\n` +
          `💰 *المبلغ المخصوم:* \`${this.fmtMoney(totalCost, from.id)}\`\n` +
          `💵 *الرصيد المتبقي:* \`${this.fmtMoney(remaining, from.id)}\``,
        [
          [{ text: '🔍 متابعة كمية الوصول والمتبقي', callback_data: `check_smm_${order.id}`, style: 'primary' }],
          [
            { text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' },
            { text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
          ],
        ],
        'Markdown'
      );
      return;
    }

    // ---- Live Multi-Provider SMS Search ----
    if (state.type === 'mp_sms_search') {
      this.conversations.delete(from.id);
      await this.showMultiProviderSmsAppsPage(chatId, undefined, state.providerId, 0, text);
      return;
    }

    // ---- Live Multi-Provider SMM Search ----
    if (state.type === 'mp_smm_search') {
      this.conversations.delete(from.id);
      const ctx = this.getUserBrowseContext(from.id);
      ctx.mpSmmServicesCb = { ...(ctx.mpSmmServicesCb ?? {}), [state.providerId]: '' };
      const pkgLabel = this.getNeutralPackageLabel(state.providerId, 'smm');
      const catalog = await fetchProviderFullCatalog(state.providerId, false);
      if (!catalog.ok) {
        await this.sendMessage(chatId, `⚠️ ${catalog.error || `تعذر جلب ${pkgLabel}.`}`, [
          [{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
        ]);
        return;
      }
      const q = text.trim().toLowerCase();
      const matches = catalog.items
        .filter(
          (s) =>
            s.id.toLowerCase().includes(q) ||
            s.name.toLowerCase().includes(q) ||
            s.category.toLowerCase().includes(q)
        )
        .slice(0, 12);
      if (matches.length === 0) {
        await this.sendMessage(
          chatId,
          `لم يتم العثور على خدمات مطابقة لـ "${text}" في ${pkgLabel}.`,
          [
            [{ text: `🔍 بحث جديد في ${pkgLabel}`, callback_data: `mp_smm_s_${state.providerId}`, style: 'primary' }],
            [
              {
                text: `👑 تصفح جميع أقسام ${pkgLabel}`,
                callback_data: `mp_smm_${state.providerId}_cats_p_0`,
                style: 'success',
              },
            ],
            ...this.getBackMainButtonRow(),
          ]
        );
        return;
      }
      const kb: InlineKeyboard = matches.map((s) => [
        {
          text: `#${s.id} | ${s.name.slice(0, 34)} — ${this.fmtMoney(s.sellPrice, from.id)}/1K`,
          callback_data: `mp_smm_v_${state.providerId}|${s.id}`.slice(0, 64),
          style: 'success' as const,
        },
      ]);
      kb.push([
        { text: '🔍 بحث جديد', callback_data: `mp_smm_s_${state.providerId}`, style: 'primary' },
      ]);
      kb.push(
        ...this.buildFooterNavRows({
          text: '⬅️ أقسام السوشيال',
          callback_data: ctx.mpSmmCatsCb?.[state.providerId] || `mp_smm_${state.providerId}_cats_p_0`,
        })
      );
      await this.sendMessage(
        chatId,
        `🔎 *نتائج البحث في ${pkgLabel} عن "${text}"* (أول ${matches.length} نتيجة):`,
        kb,
        'Markdown'
      );
      return;
    }

    // ---- Live Multi-Provider SMM Order: Step 1 Link ----
    if (state.type === 'mp_smm_link') {
      const catalog = await fetchProviderFullCatalog(state.providerId, false);
      const svc = catalog.items.find((s) => s.id === state.serviceId);
      if (!svc) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, '⚠️ الخدمة غير متوفرة حالياً.');
        return;
      }
      this.conversations.set(from.id, {
        type: 'mp_smm_qty',
        providerId: state.providerId,
        serviceId: svc.id,
        targetLink: text,
      });
      await this.sendMessage(
        chatId,
        '📊 *أرسل الآن الكمية المطلوبة:*\n' +
          `الحد الأدنى: \`${svc.min ?? 10}\` | الحد الأقصى: \`${svc.max ?? 100000}\`\n` +
          `السعر لكل 1000: \`${this.fmtMoney(svc.sellPrice, from.id)}\``,
        [[{ text: '❌ إلغاء والرجوع', callback_data: 'cancel_conv', style: 'danger' }]],
        'Markdown'
      );
      return;
    }

    // ---- Live Multi-Provider SMM Order: Step 2 Quantity & Live API Execution ----
    if (state.type === 'mp_smm_qty') {
      const qty = Number.parseInt(text, 10);
      const provDef = getProviderDefinition(state.providerId);
      const provName = provDef?.name ?? state.providerId;
      const catalog = await fetchProviderFullCatalog(state.providerId, false);
      const svc = catalog.items.find((s) => s.id === state.serviceId);
      if (!svc) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, '⚠️ الخدمة غير متوفرة حالياً.');
        return;
      }
      const minQty = svc.min ?? 10;
      const maxQty = svc.max ?? 100000;
      if (!Number.isFinite(qty) || qty < minQty || qty > maxQty) {
        await this.sendMessage(chatId, `⚠️ الكمية يجب أن تكون بين ${minQty} و ${maxQty}.`, [
          [{ text: '❌ إلغاء والرجوع', callback_data: 'cancel_conv', style: 'danger' }],
        ]);
        return;
      }
      const marginRaw = Number.parseFloat(db.getSetting('provider_profit_margin', '20'));
      const margin = Number.isFinite(marginRaw) && marginRaw >= 0 ? marginRaw : 20;
      const totalCost = calculateSmmTotalCost(svc.basePrice, qty, margin);
      const user = db.getUser(from.id);
      if (!user || user.balance < totalCost) {
        this.conversations.delete(from.id);
        await this.sendMessage(
          chatId,
          `⚠️ رصيدك غير كافٍ! التكلفة المطلوبة \`${this.fmtMoney(totalCost, from.id)}\` ورصيدك \`${this.fmtMoney(user?.balance ?? 0, from.id)}\`.`,
          [
            [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
            [{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
          ],
          'Markdown'
        );
        return;
      }

      const apiRes = await executeProviderSmmOrder(state.providerId, {
        apiServiceId: svc.id,
        serviceName: svc.name,
        targetLink: state.targetLink,
        quantity: qty,
        allowSimulationWhenUnconfigured: false,
      });
      this.conversations.delete(from.id);
      if (!apiRes.ok || !apiRes.externalOrderId) {
        await this.sendMessage(
          chatId,
          `⚠️ ${apiRes.error || 'تعذر تنفيذ الطلب حالياً.'}\nلم يتم خصم أي رصيد من حسابك.`,
          [[{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }]]
        );
        return;
      }

      const order = db.createOrder({
        userId: from.id,
        serviceId: 0,
        serviceNameOverride: `#${svc.id} | ${svc.name}`,
        apiTypeOverride: 'smm',
        targetLink: state.targetLink,
        quantity: qty,
        cost: totalCost,
        externalOrderId: apiRes.externalOrderId,
        providerId: state.providerId,
        providerName: provName,
      });

      if (!order) {
        await this.sendMessage(chatId, '⚠️ فشل تسجيل الطلب بسبب عدم كفاية الرصيد.');
        return;
      }

      await this.notifyPublicChannelOfPurchase(order);
      const remaining = db.getUser(from.id)?.balance ?? 0;
      await this.sendMessage(
        chatId,
        '✅ *تم تنفيذ طلبك الفوري بنجاح!*\n' +
          '━━━━━━━━━━━━━━━━━━\n' +
          `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
          `🌐 *رقم التنفيذ:* \`#${apiRes.externalOrderId}\`\n` +
          `🏷️ *الخدمة:* ${svc.name}\n` +
          `🎯 *الرابط:* \`${state.targetLink}\`\n` +
          `📊 *الكمية:* \`${qty}\`\n` +
          `💰 *المبلغ المخصوم:* \`${this.fmtMoney(totalCost, from.id)}\`\n` +
          `💵 *الرصيد المتبقي:* \`${this.fmtMoney(remaining, from.id)}\``,
        [
          [{ text: '🔍 متابعة كمية الوصول والمتبقي', callback_data: `check_smm_${order.id}`, style: 'primary' }],
          [
            { text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' },
            { text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
          ],
        ],
        'Markdown'
      );
      await this.sendMessage(
        ADMIN_ID,
        `👑 *طلب سوشيال مباشر جديد!*\n🔢 طلب \`#${order.id}\` | تنفيذ: \`#${apiRes.externalOrderId}\`\n👤 ${from.first_name || 'مستخدم'} (\`${from.id}\`)\n🏷️ ${svc.name}\n🎯 \`${state.targetLink}\`\n📊 الكمية: \`${qty}\` | 💰 \`$${formatUsdPrice(totalCost)}\``,
        undefined,
        'Markdown'
      );
      return;
    }
  }

  // ==================== Live SMS & SMM Telegram Helpers ====================

  private async showHeroSmsAppsPage(
    chatId: number,
    msgId: number | undefined,
    page: number,
    searchQuery: string
  ): Promise<void> {
    const res = await smsClient.getServicesList();
    if (!res.ok || res.apps.length === 0) {
      const errText = `⚠️ ${res.error || 'تعذر جلب برمجيات الأرقام حالياً.'}`;
      await this.sendOrEdit(chatId, msgId, errText, this.getContextualBackRows(chatId));
      return;
    }

    const list = filterHeroApps(res.apps, searchQuery);
    const perPage = 16;
    const totalPages = Math.max(1, Math.ceil(list.length / perPage));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = list.slice(safePage * perPage, (safePage + 1) * perPage);

    const ctx = this.getUserBrowseContext(chatId);
    ctx.heroAppsCb = searchQuery ? 'herosms_apps_p_0' : `herosms_apps_p_${safePage}`;
    ctx.heroSearchQuery = searchQuery || undefined;

    if (searchQuery && list.length === 0) {
      const emptyKb: InlineKeyboard = [
        [{ text: '🔍 بحث آخر', callback_data: 'herosms_search_apps', style: 'primary' }],
        [{ text: '📋 عرض جميع البرمجيات', callback_data: 'herosms_apps_p_0', style: 'success' }],
        ...this.getContextualBackRows(chatId),
      ];
      await this.sendOrEdit(
        chatId,
        msgId,
        `🔍 لم يتم العثور على برمجيات مطابقة لـ *"${searchQuery}"*.`,
        emptyKb,
        'Markdown'
      );
      return;
    }

    const kb: InlineKeyboard = [
      [{ text: '🔍 بحث عن برنامج أرقام', callback_data: 'herosms_search_apps', style: 'primary' }],
    ];
    if (searchQuery) {
      kb.push([{ text: '📋 عرض جميع البرمجيات', callback_data: 'herosms_apps_p_0', style: 'primary' }]);
    }
    for (let i = 0; i < slice.length; i += 2) {
      const row: InlineKeyboardButton[] = [
        { text: slice[i].arabicName.slice(0, 26), callback_data: `herosms_app_${slice[i].code}_p_0`, style: 'success' },
      ];
      if (slice[i + 1]) {
        row.push({
          text: slice[i + 1].arabicName.slice(0, 26),
          callback_data: `herosms_app_${slice[i + 1].code}_p_0`,
          style: 'success',
        });
      }
      kb.push(row);
    }

    if (!searchQuery && totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `herosms_apps_p_${safePage - 1}`, style: 'primary' });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `herosms_apps_p_${safePage}`, style: 'primary' });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `herosms_apps_p_${safePage + 1}`, style: 'primary' });
      }
      kb.push(navRow);
    }
    kb.push(...this.getContextualBackRows(chatId));

    const customHeroHeader = db.getSetting(
      'herosms_section_text',
      '📱 *جميع برمجيات الأرقام الفورية المتوفرة*\nاختر البرنامج لعرض الدول والأسعار الفورية:'
    );
    const header = searchQuery
      ? `🔍 *نتائج البحث عن "${searchQuery}"* (${list.length} برنامج):`
      : `${customHeroHeader}\n━━━━━━━━━━━━━━━━━━\n📊 الإجمالي: \`${res.apps.length}\` برنامج | صفحة ${safePage + 1} من ${totalPages}`;

    await this.sendOrEdit(chatId, msgId, header, kb, 'Markdown');
  }

  private async showHeroSmsCountriesPage(
    chatId: number,
    msgId: number | undefined,
    code: string,
    page: number
  ): Promise<void> {
    const [appsRes, countriesRes] = await Promise.all([
      smsClient.getServicesList(),
      smsClient.getCountriesForService(code),
    ]);
    const app = appsRes.apps.find((a) => a.code === code);
    const appLabel = app?.arabicName || code.toUpperCase();
    const backAppsCb = this.getUserBrowseContext(chatId).heroAppsCb || 'herosms_apps_p_0';

    const rule = getSmsCountryRule('herosms', code);
    const visibleCountries = countriesRes.countries.filter((c) =>
      isCountryVisibleToCustomers(c.countryId, rule)
    );

    if (!countriesRes.ok || visibleCountries.length === 0) {
      const errText = `⚠️ ${countriesRes.error || 'لا تتوفر دول مفعّلة حالياً لهذا البرنامج.'}`;
      const kb: InlineKeyboard = this.buildFooterNavRows({
        text: '⬅️ رجوع للبرمجيات',
        callback_data: backAppsCb,
      });
      await this.sendOrEdit(chatId, msgId, errText, kb);
      return;
    }

    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(visibleCountries.length / perPage));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = visibleCountries.slice(safePage * perPage, (safePage + 1) * perPage);

    const kb: InlineKeyboard = slice.map((c) => [
      {
        text: `${c.arabicCountryName} — ${this.fmtMoney(c.sellPrice, chatId)} (متاح: ${c.count})`,
        callback_data: `herosms_buy_${code}_${c.countryId}`,
        style: 'success' as const,
      },
    ]);

    if (totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `herosms_app_${code}_p_${safePage - 1}`, style: 'primary' });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `herosms_app_${code}_p_${safePage}`, style: 'primary' });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `herosms_app_${code}_p_${safePage + 1}`, style: 'primary' });
      }
      kb.push(navRow);
    }
    kb.push(
      ...this.buildFooterNavRows({
        text: '⬅️ رجوع للبرمجيات',
        callback_data: backAppsCb,
      })
    );

    const text =
      `📱 *البرنامج:* ${appLabel} (\`${code}\`)\n` +
      `🌍 *الدول المتوفرة:* ${visibleCountries.length} دولة (صفحة ${safePage + 1}/${totalPages})\n` +
      'اختر الدولة لشراء الرقم الفوري الآن:';

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async buyLiveHeroSmsNumber(
    chatId: number,
    from: TelegramUser,
    code: string,
    countryId: string
  ): Promise<void> {
    const user = db.getUser(from.id);
    if (!user) {
      await this.sendMessage(chatId, 'يرجى إرسال /start أولاً.');
      return;
    }
    if (from.id !== ADMIN_ID && !isCountryVisibleToCustomers(countryId, getSmsCountryRule('herosms', code))) {
      await this.sendMessage(
        chatId,
        '⚠️ هذه الدولة غير مفعّلة حالياً من قبل الإدارة لهذا التطبيق.',
        this.buildFooterNavRows({ text: '⬅️ رجوع للدول', callback_data: `herosms_app_${code}_p_0` })
      );
      return;
    }
    const [appsRes, countriesRes] = await Promise.all([
      smsClient.getServicesList(),
      smsClient.getCountriesForService(code),
    ]);
    const app = appsRes.apps.find((a) => a.code === code);
    const country = countriesRes.countries.find((c) => c.countryId === countryId);
    const sellPrice = country?.sellPrice ?? 0.5;

    if (user.balance < sellPrice) {
      await this.sendMessage(
        chatId,
        `⚠️ رصيدك غير كافٍ! سعر الرقم \`${this.fmtMoney(sellPrice, user)}\` ورصيدك \`${this.fmtMoney(user.balance, user)}\`.`,
        [
          [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
          ...this.buildFooterNavRows({ text: '⬅️ رجوع للدول', callback_data: `herosms_app_${code}_p_0` }),
        ],
        'Markdown'
      );
      return;
    }

    const liveRes = await smsClient.getNumberCleanDetailed(
      code,
      countryId,
      db.getAllAvoidPhones(),
      6
    );
    if (!liveRes.ok || !liveRes.data) {
      await this.sendMessage(
        chatId,
        `⚠️ ${liveRes.error || 'تعذر حجز الرقم حالياً.'}\nلم يتم خصم أي رصيد من حسابك.`,
        this.buildFooterNavRows({ text: '⬅️ رجوع للدول', callback_data: `herosms_app_${code}_p_0` })
      );
      return;
    }

    const appLabel = app?.arabicName || code.toUpperCase();
    const countryLabel = country?.arabicCountryName || `دولة #${countryId}`;
    const order = db.createOrder({
      userId: user.telegram_id,
      serviceId: 0,
      serviceNameOverride: `رقم ${appLabel} — ${countryLabel}`,
      apiTypeOverride: 'sms',
      targetLink: `+${liveRes.data.phone} (Act: ${liveRes.data.id})`,
      quantity: 1,
      cost: sellPrice,
      activationId: liveRes.data.id,
      phoneNumber: `+${liveRes.data.phone}`,
      smsServiceCode: code,
      smsCountryId: countryId,
      providerId: 'herosms',
      providerName: smsClient.getActiveProviderName(),
    });

    if (!order) {
      await this.sendMessage(chatId, '⚠️ فشل تسجيل الطلب بسبب عدم كفاية الرصيد.');
      return;
    }

    await this.notifyPublicChannelOfPurchase(order);
    const remBal = db.getUser(user.telegram_id)?.balance ?? 0;

    await this.sendSmsOrderCard(
      chatId,
      '📱 *تم استخراج الرقم بنجاح!*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
        `📞 *الرقم:* \`+${liveRes.data.phone}\`\n` +
        `🏷️ *البرنامج:* ${appLabel}\n` +
        `🌍 *الدولة:* ${countryLabel}\n` +
        `💰 *المبلغ المخصوم:* \`${this.fmtMoney(sellPrice, user)}\` (المتبقي: \`${this.fmtMoney(remBal, user)}\`)\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        '⏳ *كود التفعيل (SMS):* `بانتظار وصول الكود...`\n' +
        '💡 الاستبدال يتم فقط عند اختيارك عبر الضغط على «تغيير الرقم».',
      order.id
    );
  }

  private async showJapCategoriesPage(
    chatId: number,
    msgId: number | undefined,
    page: number
  ): Promise<void> {
    const res = await smmClient.getServices();
    if (!res.ok || res.categories.length === 0) {
      const errText = `⚠️ ${res.error || 'تعذر جلب أقسام السوشيال ميديا حالياً.'}`;
      await this.sendOrEdit(chatId, msgId, errText, this.getContextualBackRows(chatId));
      return;
    }

    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(res.categories.length / perPage));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const startIdx = safePage * perPage;
    const slice = res.categories.slice(startIdx, startIdx + perPage);

    const ctx = this.getUserBrowseContext(chatId);
    ctx.japCatsCb = `jap_cats_p_${safePage}`;
    ctx.japServicesCb = undefined;

    const kb: InlineKeyboard = [
      [{ text: '🔍 بحث مباشر في جميع خدمات السوشيال', callback_data: 'jap_search_services', style: 'primary' }],
      ...slice.map((cat, idx) => [
        { text: `📂 ${cat.slice(0, 48)}`, callback_data: `jap_cat_${startIdx + idx}_p_0`, style: 'success' as const },
      ]),
    ];

    if (totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `jap_cats_p_${safePage - 1}`, style: 'primary' });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `jap_cats_p_${safePage}`, style: 'primary' });
      if (safePage < totalPages - 1) navRow.push({ text: 'التالي ⬅️', callback_data: `jap_cats_p_${safePage + 1}`, style: 'primary' });
      kb.push(navRow);
    }
    kb.push(...this.getContextualBackRows(chatId));

    const customJapHeader = db.getSetting(
      'jap_section_text',
      '🚀 *جميع خدمات السوشيال ميديا المباشرة*\nاختر القسم لعرض الخدمات المتاحة:'
    );
    const text =
      `${customJapHeader}\n━━━━━━━━━━━━━━━━━━\n` +
      `📊 إجمالي الخدمات: \`${res.services.length}\` | إجمالي الأقسام: \`${res.categories.length}\`\n` +
      `صفحة ${safePage + 1} من ${totalPages}`;

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async showJapCategoryServicesPage(
    chatId: number,
    msgId: number | undefined,
    catIdx: number,
    page: number
  ): Promise<void> {
    const res = await smmClient.getServices();
    const catName = res.categories[catIdx];
    if (!res.ok || !catName) {
      await this.showJapCategoriesPage(chatId, msgId, 0);
      return;
    }

    const services = res.services.filter((s) => s.category === catName);
    const perPage = 8;
    const totalPages = Math.max(1, Math.ceil(services.length / perPage));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = services.slice(safePage * perPage, (safePage + 1) * perPage);

    const ctx = this.getUserBrowseContext(chatId);
    ctx.japServicesCb = `jap_cat_${catIdx}_p_${safePage}`;

    const kb: InlineKeyboard = slice.map((s) => [
      {
        text: `#${s.service} | ${s.name.slice(0, 32)} — ${this.fmtMoney(s.sellRate, chatId)}/1K`,
        callback_data: `jap_svc_${s.service}`,
        style: 'success' as const,
      },
    ]);

    if (totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `jap_cat_${catIdx}_p_${safePage - 1}`, style: 'primary' });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `jap_cat_${catIdx}_p_${safePage}`, style: 'primary' });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `jap_cat_${catIdx}_p_${safePage + 1}`, style: 'primary' });
      }
      kb.push(navRow);
    }
    kb.push(
      ...this.buildFooterNavRows({
        text: '⬅️ رجوع لأقسام السوشيال',
        callback_data: ctx.japCatsCb || 'jap_cats_p_0',
      })
    );

    const text =
      `📂 *قسم:* ${catName}\n` +
      `عدد الخدمات: \`${services.length}\` (صفحة ${safePage + 1}/${totalPages})\n` +
      'اختر الخدمة لعرض التفاصيل وتنفيذ الطلب:';

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async showJapServiceDetails(
    chatId: number,
    msgId: number | undefined,
    japServiceId: string
  ): Promise<void> {
    const ctx = this.getUserBrowseContext(chatId);
    const backCb = ctx.japServicesCb || ctx.japCatsCb || 'jap_cats_p_0';
    const backLabel = ctx.japServicesCb ? '⬅️ رجوع لخدمات القسم' : '⬅️ رجوع لأقسام السوشيال';

    const svc = await smmClient.getServiceById(japServiceId);
    if (!svc) {
      const msg = '⚠️ الخدمة غير متوفرة حالياً.';
      await this.sendOrEdit(
        chatId,
        msgId,
        msg,
        this.buildFooterNavRows({ text: backLabel, callback_data: backCb })
      );
      return;
    }

    const text =
      '🚀 *تفاصيل الخدمة*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🆔 *رقم الخدمة (ID):* \`#${svc.service}\`\n` +
      `🏷️ *الاسم:* ${svc.name}\n` +
      `📂 *القسم:* ${svc.category}\n` +
      `💰 *السعر لكل 1000:* \`${this.fmtMoney(svc.sellRate, chatId)}\`\n` +
      `📊 *الحد الأدنى / الأقصى:* \`${svc.min}\` — \`${svc.max}\`\n` +
      `🛡️ *الضمان (Refill):* ${svc.refill ? 'نعم' : 'لا'} | *الإلغاء:* ${svc.cancel ? 'متاح' : 'غير متاح'}`;

    const kb: InlineKeyboard = [
      [{ text: '✅ طلب هذه الخدمة الآن', callback_data: `jap_order_start_${svc.service}`, style: 'success' }],
      ...this.buildFooterNavRows({ text: backLabel, callback_data: backCb }),
    ];

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async executeTelegramOrder(
    chatId: number,
    from: TelegramUser,
    serviceId: number,
    targetLink: string,
    quantity: number,
    cost: number
  ): Promise<void> {
    const svc = db.getServiceById(serviceId);
    if (!svc) return;

    let externalOrderId: string | null = null;
    let providerId: string | null = null;
    let providerName: string | null = svc.provider_name ?? null;

    if (svc.api_type === 'smm') {
      const provider = resolveProviderForService(svc);
      providerId = provider?.id ?? 'jap';
      providerName = provider?.name ?? svc.provider_name ?? 'JustAnotherPanel';

      if (provider && isProviderConfigured(provider)) {
        const smmRes = await executeProviderSmmOrder(provider.id, {
          apiServiceId: svc.api_service_id,
          serviceName: svc.name,
          targetLink,
          quantity,
          allowSimulationWhenUnconfigured: false,
        });
        if (!smmRes.ok) {
          await this.sendMessage(
            chatId,
            `⚠️ ${smmRes.error || 'تعذر تنفيذ الطلب حالياً.'}\nلم يتم خصم أي رصيد من حسابك.`,
            [[{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }]]
          );
          return;
        }
        externalOrderId = smmRes.externalOrderId ?? null;
      }
    }

    const order = db.createOrder({
      userId: from.id,
      serviceId: svc.id,
      targetLink,
      quantity,
      cost,
      externalOrderId,
      providerId,
      providerName,
    });

    if (!order) {
      await this.sendMessage(chatId, '⚠️ فشل تنفيذ الطلب: رصيدك غير كافٍ أو حدث خطأ.', [
        [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
        [{ text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' }],
      ]);
      return;
    }

    // Forward purchase message to the bot's public channel
    await this.notifyPublicChannelOfPurchase(order);

    const remaining = db.getUser(from.id)?.balance ?? 0;
    let successText =
      '✅ *تم تسجيل وتأكيد طلبك بنجاح!*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
      `🏷️ *الخدمة:* ${svc.name}\n` +
      `🎯 *الرابط / المعرف:* \`${targetLink}\`\n` +
      `📊 *الكمية:* \`${quantity}\`\n` +
      `💰 *المبلغ المخصوم:* \`${this.fmtMoney(cost, from.id)}\`\n` +
      `💵 *الرصيد المتبقي:* \`${this.fmtMoney(remaining, from.id)}\`\n`;
    if (externalOrderId) {
      successText += `🌐 *رقم التنفيذ:* \`#${externalOrderId}\`\n`;
    }
    const orderKb: InlineKeyboard = [];
    if (order.api_type === 'smm' || order.external_order_id) {
      orderKb.push([
        { text: '🔍 متابعة كمية الوصول والمتبقي', callback_data: `check_smm_${order.id}`, style: 'primary' },
      ]);
      orderKb.push([
        { text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' },
        { text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
      ]);
      await this.sendMessage(chatId, successText, orderKb, 'Markdown');
    } else if (order.api_type === 'sms' && order.status === 'processing') {
      await this.sendSmsOrderCard(chatId, successText, order.id, [
        [{ text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' }],
      ]);
    } else {
      orderKb.push([
        { text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' },
        { text: '🔙 القائمة الرئيسية', callback_data: 'main_menu', style: 'danger' },
      ]);
      await this.sendMessage(chatId, successText, orderKb, 'Markdown');
    }

    // Notify Admin
    await this.sendMessage(
      ADMIN_ID,
      `📦 *طلب خدمة جديد!*\n🔢 طلب \`#${order.id}\`\n👤 ${from.first_name || 'مستخدم'} (\`${from.id}\`)\n🏷️ ${svc.name}\n🎯 \`${targetLink}\`\n📊 الكمية: \`${quantity}\` | 💰 \`$${formatUsdPrice(cost)}\``,
      undefined,
      'Markdown'
    );
  }

  // ==================== Admin Bot Buttons Management Views ====================
  private describeBotButtonTarget(btn: BotMenuButtonRecord): string {
    if (btn.target_type === 'service') {
      const svc = db.getServiceById(Number(btn.target_value));
      return svc ? `خدمة: ${svc.name} ($${formatUsdPrice(svc.price)})` : `خدمة #${btn.target_value}`;
    }
    if (btn.target_type === 'category') {
      const cat = db.getCategoryById(Number(btn.target_value));
      return cat ? `قسم: ${cat.name}` : `قسم #${btn.target_value}`;
    }
    if (btn.target_type === 'provider') {
      const prov = PROVIDER_REGISTRY.find((p) => p.id === btn.target_value);
      return prov ? `قسم مباشر: ${this.getNeutralPackageLabel(prov.id, prov.category)}` : `قسم مباشر`;
    }
    if (btn.target_type === 'url') {
      return `رابط: ${btn.target_value}`;
    }
    if (btn.target_type === 'text') {
      return 'رسالة نصية مخصصة';
    }
    return `إجراء افتراضي (${btn.target_value})`;
  }

  private async showManageBotButtons(chatId: number, editMessageId?: number): Promise<void> {
    const buttons = db.getBotButtons(true);
    const kb: InlineKeyboard = [
      [{ text: '➕ إضافة زر جديد وربطه بخدمة', callback_data: 'adm_add_btn_start', style: 'success' }],
    ];

    for (const btn of buttons) {
      const badge = btn.is_active ? '🟢' : '🔴';
      const widthIcon = btn.row_width === 'full' ? '▬' : '▪▪';
      kb.push([
        {
          text: `${badge} ${widthIcon} ${btn.label}`,
          callback_data: `adm_btn_opts_${btn.id}`,
          style: btn.is_active ? 'success' : 'primary',
        },
      ]);
    }

    if (buttons.length > 0) {
      kb.push([
        { text: '🗑️ إلغاء وحذف جميع الأزرار (البدء من الصفر)', callback_data: 'adm_btn_clear_all', style: 'danger' },
      ]);
    }
    kb.push([
      { text: '🔄 استعادة الأزرار الافتراضية', callback_data: 'adm_btn_reset_defaults', style: 'primary' },
    ]);
    kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard', style: 'danger' }]);

    const text =
      '🎛️ *إدارة أزرار القائمة الرئيسية للبوت*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `📊 إجمالي الأزرار: \`${buttons.length}\` (ظاهرة: \`${buttons.filter((b) => b.is_active).length}\`)\n\n` +
      '• اضغط على *➕ إضافة زر جديد وربطه بخدمة* لإنشاء زر مخصص وتسميته وربطه بأي خدمة.\n' +
      '• اضغط على أي زر بالأسفل لتغيير اسمه، أو تبديل الخدمة المرتبطة به، أو ترتيبه، أو إخفائه/حذفه:';

    if (editMessageId) {
      await this.editMessage(chatId, editMessageId, text, kb, 'Markdown');
    } else {
      await this.sendMessage(chatId, text, kb, 'Markdown');
    }
  }

  private async showManageBotButtonDetail(
    chatId: number,
    editMessageId: number,
    btnId: number
  ): Promise<void> {
    const btn = db.getBotButtonById(btnId);
    if (!btn) {
      await this.showManageBotButtons(chatId, editMessageId);
      return;
    }
    const targetDesc = this.describeBotButtonTarget(btn);
    const text =
      `🎛️ *إعدادات الزر:* ${btn.label}\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🔗 *الوجهة المرتبطة:* ${targetDesc}\n` +
      `👁️ *الحالة:* ${btn.is_active ? '🟢 ظاهر في القائمة الرئيسية' : '🔴 مخفي'}\n` +
      `↔️ *العرض:* ${btn.row_width === 'full' ? 'عرض كامل (زر واحد بالصف)' : 'نصف صف (زرّان متجاوران)'}\n`;

    const kb: InlineKeyboard = [
      [
        { text: '✏️ تغيير اسم الزر', callback_data: `adm_btn_rename_${btn.id}`, style: 'primary' },
        { text: '🔗 ربط بخدمة أخرى', callback_data: `adm_btn_relink_svc_${btn.id}_p_0`, style: 'success' },
      ],
      [
        {
          text: btn.is_active ? '🙈 إخفاء الزر' : '👁️ إظهار الزر',
          callback_data: `adm_btn_toggle_${btn.id}`,
          style: 'primary',
        },
        {
          text: btn.row_width === 'full' ? '↔️ جعله نصف صف' : '↔️ جعله عرض كامل',
          callback_data: `adm_btn_width_${btn.id}`,
          style: 'primary',
        },
      ],
      [
        { text: '⬆️ تحريك لأعلى', callback_data: `adm_btn_up_${btn.id}`, style: 'primary' },
        { text: '⬇️ تحريك لأسفل', callback_data: `adm_btn_down_${btn.id}`, style: 'primary' },
      ],
      [{ text: '🗑️ حذف الزر نهائياً', callback_data: `adm_btn_del_${btn.id}`, style: 'danger' }],
      [{ text: '🔙 العودة لإدارة الأزرار', callback_data: 'adm_manage_buttons', style: 'danger' }],
    ];

    await this.editMessage(chatId, editMessageId, text, kb, 'Markdown');
  }

  private async showPickServiceForButton(
    chatId: number,
    editMessageId: number,
    opts: { mode: 'create' | 'relink'; btnId?: number; label: string; page: number }
  ): Promise<void> {
    const allServices = db.getAllServicesAdmin(true);
    const pageSize = 8;
    const totalPages = Math.max(1, Math.ceil(allServices.length / pageSize));
    const safePage = Math.min(Math.max(0, opts.page), totalPages - 1);
    const slice = allServices.slice(safePage * pageSize, (safePage + 1) * pageSize);

    const kb: InlineKeyboard = slice.map((s) => [
      {
        text: `${s.name} — $${formatUsdPrice(s.price)}`,
        callback_data:
          opts.mode === 'create'
            ? `adm_addbtn_bind_svc_${s.id}`
            : `adm_relink_bind_svc_${opts.btnId}_${s.id}`,
        style: 'success' as const,
      },
    ]);

    const navRow: InlineKeyboardButton[] = [];
    if (safePage > 0) {
      navRow.push({
        text: '◀️ السابق',
        callback_data:
          opts.mode === 'create'
            ? `adm_addbtn_pick_svc_p_${safePage - 1}`
            : `adm_btn_relink_svc_${opts.btnId}_p_${safePage - 1}`,
        style: 'primary',
      });
    }
    if (safePage < totalPages - 1) {
      navRow.push({
        text: 'التالي ▶️',
        callback_data:
          opts.mode === 'create'
            ? `adm_addbtn_pick_svc_p_${safePage + 1}`
            : `adm_btn_relink_svc_${opts.btnId}_p_${safePage + 1}`,
        style: 'primary',
      });
    }
    if (navRow.length > 0) kb.push(navRow);

    kb.push([
      {
        text: '🔙 رجوع',
        callback_data: opts.mode === 'create' ? 'adm_manage_buttons' : `adm_btn_opts_${opts.btnId}`,
        style: 'danger',
      },
    ]);

    await this.editMessage(
      chatId,
      editMessageId,
      `🏷️ *اختر الخدمة التي تريد ربطها بالزر (${opts.label}):*\nصفحة ${safePage + 1} من ${totalPages}`,
      kb,
      'Markdown'
    );
  }

  // ==================== Live Multi-Provider Telegram Helpers ====================

  private async showMultiProviderSmsAppsPage(
    chatId: number,
    msgId: number | undefined,
    providerId: string,
    page: number,
    searchQuery: string
  ): Promise<void> {
    const pkgLabel = this.getNeutralPackageLabel(providerId, 'sms');
    const icon = '📱';

    const catalog = await fetchProviderFullCatalog(providerId, false);
    if (!catalog.ok || catalog.items.length === 0) {
      const errText =
        `⚠️ *${pkgLabel}*\n` +
        `${catalog.error || 'تعذر جلب قائمة البرمجيات حالياً.'}`;
      await this.sendOrEdit(chatId, msgId, errText, this.getContextualBackRows(chatId), 'Markdown');
      return;
    }

    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? catalog.items.filter(
          (item) =>
            item.name.toLowerCase().includes(q) ||
            (item.englishName || '').toLowerCase().includes(q) ||
            item.id.toLowerCase().includes(q)
        )
      : catalog.items;

    const perPage = 16;
    const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = filtered.slice(safePage * perPage, (safePage + 1) * perPage);

    const ctx = this.getUserBrowseContext(chatId);
    ctx.mpSmsAppsCb = {
      ...(ctx.mpSmsAppsCb ?? {}),
      [providerId]: searchQuery ? `mp_sms_${providerId}_p_0` : `mp_sms_${providerId}_p_${safePage}`,
    };
    ctx.mpSmsSearchQuery = { ...(ctx.mpSmsSearchQuery ?? {}), [providerId]: searchQuery || '' };

    if (searchQuery && filtered.length === 0) {
      const emptyKb: InlineKeyboard = [
        [{ text: `🔍 بحث جديد في ${pkgLabel}`, callback_data: `mp_sms_s_${providerId}`, style: 'primary' }],
        [{ text: '📋 عرض جميع البرمجيات', callback_data: `mp_sms_${providerId}_p_0`, style: 'success' }],
        ...this.getContextualBackRows(chatId),
      ];
      await this.sendOrEdit(
        chatId,
        msgId,
        `🔎 لم يتم العثور على برمجيات مطابقة لـ *"${searchQuery}"* في ${pkgLabel}.`,
        emptyKb,
        'Markdown'
      );
      return;
    }

    const kb: InlineKeyboard = [
      [{ text: `🔍 بحث سريع في ${pkgLabel}`, callback_data: `mp_sms_s_${providerId}`, style: 'primary' }],
    ];
    if (searchQuery) {
      kb.push([{ text: '📋 عرض جميع البرمجيات', callback_data: `mp_sms_${providerId}_p_0`, style: 'primary' }]);
    }

    for (let i = 0; i < slice.length; i += 2) {
      const row: InlineKeyboardButton[] = [];
      const first = slice[i];
      const cb1 = `mp_sms_a_${providerId}|${first.id}|0`;
      if (Buffer.byteLength(cb1, 'utf8') <= 64) {
        row.push({ text: first.name.slice(0, 26), callback_data: cb1, style: 'success' });
      }
      const second = slice[i + 1];
      if (second) {
        const cb2 = `mp_sms_a_${providerId}|${second.id}|0`;
        if (Buffer.byteLength(cb2, 'utf8') <= 64) {
          row.push({ text: second.name.slice(0, 26), callback_data: cb2, style: 'success' });
        }
      }
      if (row.length > 0) kb.push(row);
    }

    if (!searchQuery && totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) {
        navRow.push({ text: '➡️ السابق', callback_data: `mp_sms_${providerId}_p_${safePage - 1}`, style: 'primary' });
      }
      navRow.push({
        text: `${safePage + 1}/${totalPages}`,
        callback_data: `mp_sms_${providerId}_p_${safePage}`,
        style: 'primary',
      });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `mp_sms_${providerId}_p_${safePage + 1}`, style: 'primary' });
      }
      kb.push(navRow);
    }

    kb.push(...this.getContextualBackRows(chatId));

    const header = searchQuery
      ? `🔎 *نتائج البحث في ${pkgLabel} عن "${searchQuery}":* (${filtered.length} برنامج)`
      : `${icon} *${pkgLabel}*\n` +
        `━━━━━━━━━━━━━━━━━━\n` +
        `📊 *إجمالي البرمجيات الحية:* \`${catalog.items.length.toLocaleString()}\` تطبيق\n` +
        `📄 *الصفحة:* \`${safePage + 1} / ${totalPages}\`\n\n` +
        'اختر التطبيق المطلوب لعرض الدول المتوفرة والأسعار الحية والشراء الفوري:';

    await this.sendOrEdit(chatId, msgId, header, kb, 'Markdown');
  }

  private async showMultiProviderSmsCountriesPage(
    chatId: number,
    msgId: number | undefined,
    providerId: string,
    appId: string,
    page: number
  ): Promise<void> {
    const pkgLabel = this.getNeutralPackageLabel(providerId, 'sms');
    const backAppsCb = this.getUserBrowseContext(chatId).mpSmsAppsCb?.[providerId] || `mp_sms_${providerId}_p_0`;
    const catalog = await fetchProviderFullCatalog(providerId, false);
    const app = catalog.items.find((i) => i.id.toLowerCase() === appId.toLowerCase());
    const appLabel = app ? app.name : appId.toUpperCase();

    const res = await fetchProviderServiceCountries(providerId, appId, false);
    if (!res.ok || res.countries.length === 0) {
      const kb: InlineKeyboard = this.buildFooterNavRows({
        text: '⬅️ رجوع للبرمجيات',
        callback_data: backAppsCb,
      });
      const msg =
        `⚠️ *${appLabel}* (${pkgLabel})\n` +
        `${res.error || 'لا توجد دول متوفرة حالياً لهذا التطبيق. جرّب تطبيقاً آخر أو باقة أخرى.'}`;
      await this.sendOrEdit(chatId, msgId, msg, kb, 'Markdown');
      return;
    }

    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(res.countries.length / perPage));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = res.countries.slice(safePage * perPage, (safePage + 1) * perPage);

    const kb: InlineKeyboard = [];
    for (const c of slice) {
      const cb = `mp_sms_b_${providerId}|${appId}|${c.countryId}`;
      if (Buffer.byteLength(cb, 'utf8') > 64) continue;
      const stockTxt = c.count > 0 ? ` (${c.count.toLocaleString()})` : '';
      kb.push([
        {
          text: `${c.countryName.slice(0, 26)}${stockTxt} — ${this.fmtMoney(c.sellPrice, chatId)}`,
          callback_data: cb,
          style: 'success',
        },
      ]);
    }

    if (totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      const prevCb = `mp_sms_a_${providerId}|${appId}|${safePage - 1}`;
      const currCb = `mp_sms_a_${providerId}|${appId}|${safePage}`;
      const nextCb = `mp_sms_a_${providerId}|${appId}|${safePage + 1}`;
      if (safePage > 0 && Buffer.byteLength(prevCb, 'utf8') <= 64) {
        navRow.push({ text: '➡️ السابق', callback_data: prevCb, style: 'primary' });
      }
      if (Buffer.byteLength(currCb, 'utf8') <= 64) {
        navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: currCb, style: 'primary' });
      }
      if (safePage < totalPages - 1 && Buffer.byteLength(nextCb, 'utf8') <= 64) {
        navRow.push({ text: 'التالي ⬅️', callback_data: nextCb, style: 'primary' });
      }
      if (navRow.length > 0) kb.push(navRow);
    }

    kb.push(...this.buildFooterNavRows({ text: '⬅️ رجوع للبرمجيات', callback_data: backAppsCb }));

    const text =
      `📱 *تطبيق:* ${appLabel}\n` +
      `🌍 *الدول المتوفرة:* \`${res.countries.length}\` دولة (صفحة ${safePage + 1}/${totalPages})\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      'اضغط على الدولة المطلوبة لحجز رقم افتراضي فوري:';

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async buyLiveMultiProviderSmsNumber(
    chatId: number,
    from: TelegramUser,
    providerId: string,
    appId: string,
    countryId: string
  ): Promise<void> {
    const provDef = getProviderDefinition(providerId);
    const provName = provDef?.name ?? providerId;
    const countriesBackCb = `mp_sms_a_${providerId}|${appId}|0`;
    const user = db.getUser(from.id);
    if (!user || user.is_banned) {
      await this.sendMessage(chatId, '⚠️ حسابك غير مفعل أو محظور.');
      return;
    }

    if (from.id !== ADMIN_ID && !isCountryVisibleToCustomers(countryId, getSmsCountryRule(providerId, appId))) {
      await this.sendMessage(
        chatId,
        '⚠️ هذه الدولة غير مفعّلة حالياً من قبل الإدارة لهذا التطبيق.',
        this.buildFooterNavRows({ text: '⬅️ رجوع للدول', callback_data: countriesBackCb })
      );
      return;
    }

    const catalog = await fetchProviderFullCatalog(providerId, false);
    const app = catalog.items.find((i) => i.id.toLowerCase() === appId.toLowerCase());
    const appLabel = app ? app.name : appId.toUpperCase();

    const countriesRes = await fetchProviderServiceCountries(providerId, appId, false);
    const country = countriesRes.countries.find(
      (c) => c.countryId.toLowerCase() === countryId.toLowerCase()
    );
    const sellPrice = country ? country.sellPrice : Math.max(0.25, app?.sellPrice ?? 1.0);
    const countryLabel = country ? country.countryName : countryId;

    if (user.balance < sellPrice) {
      await this.sendMessage(
        chatId,
        `⚠️ *رصيدك غير كافٍ!*\nالسعر المطلوب: \`${this.fmtMoney(sellPrice, user)}\`\nرصيدك الحالي: \`${this.fmtMoney(user.balance, user)}\``,
        [
          [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
          ...this.buildFooterNavRows({ text: '⬅️ رجوع للدول', callback_data: countriesBackCb }),
        ],
        'Markdown'
      );
      return;
    }

    const buyRes = await executeProviderSmsOrder(providerId, {
      serviceCode: appId,
      countryId,
      allowSimulationWhenUnconfigured: false,
      avoidPhones: db.getAllAvoidPhones(),
      maxDuplicateRetries: 5,
    });

    if (!buyRes.ok || !buyRes.activationId || !buyRes.phoneNumber) {
      await this.sendMessage(
        chatId,
        `⚠️ ${buyRes.error || 'تعذر حجز الرقم حالياً.'}\nلم يتم خصم أي رصيد من حسابك.`,
        this.buildFooterNavRows({ text: '⬅️ رجوع للدول', callback_data: countriesBackCb })
      );
      return;
    }

    const order = db.createOrder({
      userId: from.id,
      serviceId: 0,
      serviceNameOverride: `${appLabel} (${countryLabel})`,
      apiTypeOverride: 'sms',
      targetLink: buyRes.phoneNumber,
      quantity: 1,
      cost: sellPrice,
      activationId: buyRes.activationId,
      phoneNumber: buyRes.phoneNumber,
      smsServiceCode: buyRes.smsServiceCode ?? appId,
      smsCountryId: buyRes.smsCountryId ?? countryId,
      providerId,
      providerName: provName,
      providerCost: buyRes.providerCost ?? null,
      activationExpiresAt: buyRes.activationExpiresAt ?? null,
      canGetAnotherSms: buyRes.canGetAnotherSms ?? null,
    });

    if (!order) {
      await this.sendMessage(chatId, '⚠️ فشل تسجيل الطلب بسبب عدم كفاية الرصيد.');
      return;
    }

    await this.notifyPublicChannelOfPurchase(order);
    const remaining = db.getUser(from.id)?.balance ?? 0;

    await this.sendSmsOrderCard(
      chatId,
      '✅ *تم حجز الرقم الفوري بنجاح!*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
        `📱 *التطبيق:* ${appLabel}\n` +
        `🌍 *الدولة:* ${countryLabel}\n` +
        `📞 *الرقم:* \`+${buyRes.phoneNumber.replace(/^\+/, '')}\`\n` +
        `💰 *المبلغ المخصوم:* \`${this.fmtMoney(sellPrice, user)}\`\n` +
        `💵 *الرصيد المتبقي:* \`${this.fmtMoney(remaining, user)}\`\n\n` +
        '💡 الاستبدال يتم فقط عند اختيارك عبر زر «تغيير الرقم». تحكم بالرقم من الأزرار أدناه:',
      order.id
    );

    await this.sendMessage(
      ADMIN_ID,
      `📱 *طلب رقم جديد!*\n🔢 طلب \`#${order.id}\`\n👤 ${from.first_name || 'مستخدم'} (\`${from.id}\`)\n🏷️ ${appLabel} (${countryLabel})\n📞 \`+${buyRes.phoneNumber.replace(/^\+/, '')}\` | 💰 \`$${formatUsdPrice(sellPrice)}\``,
      undefined,
      'Markdown'
    );
  }

  private async showMultiProviderSmmCategoriesPage(
    chatId: number,
    msgId: number | undefined,
    providerId: string,
    page: number
  ): Promise<void> {
    const pkgLabel = this.getNeutralPackageLabel(providerId, 'smm');
    const catalog = await fetchProviderFullCatalog(providerId, false);
    if (!catalog.ok || catalog.items.length === 0) {
      const msg =
        `⚠️ *${pkgLabel}*\n` +
        `${catalog.error || 'تعذر جلب الخدمات حالياً.'}`;
      await this.sendOrEdit(chatId, msgId, msg, this.getContextualBackRows(chatId), 'Markdown');
      return;
    }

    const categories = Array.from(new Set(catalog.items.map((s) => s.category)));
    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(categories.length / perPage));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = categories.slice(safePage * perPage, (safePage + 1) * perPage);

    const ctx = this.getUserBrowseContext(chatId);
    ctx.mpSmmCatsCb = { ...(ctx.mpSmmCatsCb ?? {}), [providerId]: `mp_smm_${providerId}_cats_p_${safePage}` };
    ctx.mpSmmServicesCb = { ...(ctx.mpSmmServicesCb ?? {}), [providerId]: '' };

    const kb: InlineKeyboard = [
      [{ text: `🔍 بحث في ${pkgLabel}`, callback_data: `mp_smm_s_${providerId}`, style: 'primary' }],
    ];

    slice.forEach((cat, idx) => {
      const globalIdx = safePage * perPage + idx;
      kb.push([
        {
          text: `📂 ${cat.slice(0, 44)}`,
          callback_data: `mp_smm_c_${providerId}|${globalIdx}|0`,
          style: 'success',
        },
      ]);
    });

    if (totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) {
        navRow.push({
          text: '➡️ السابق',
          callback_data: `mp_smm_${providerId}_cats_p_${safePage - 1}`,
          style: 'primary',
        });
      }
      navRow.push({
        text: `${safePage + 1}/${totalPages}`,
        callback_data: `mp_smm_${providerId}_cats_p_${safePage}`,
        style: 'primary',
      });
      if (safePage < totalPages - 1) {
        navRow.push({
          text: 'التالي ⬅️',
          callback_data: `mp_smm_${providerId}_cats_p_${safePage + 1}`,
          style: 'primary',
        });
      }
      kb.push(navRow);
    }

    kb.push(...this.getContextualBackRows(chatId));

    const text =
      `👑 *${pkgLabel}*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `📊 *إجمالي الخدمات الحية:* \`${catalog.items.length.toLocaleString()}\` خدمة\n` +
      `📂 *عدد الأقسام:* \`${categories.length}\` قسم (صفحة ${safePage + 1}/${totalPages})\n\n` +
      'اختر القسم المطلوب أو استخدم البحث السريع:';

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async showMultiProviderSmmCategoryServicesPage(
    chatId: number,
    msgId: number | undefined,
    providerId: string,
    catIdx: number,
    page: number
  ): Promise<void> {
    const catalog = await fetchProviderFullCatalog(providerId, false);
    if (!catalog.ok) {
      await this.showMultiProviderSmmCategoriesPage(chatId, msgId, providerId, 0);
      return;
    }

    const categories = Array.from(new Set(catalog.items.map((s) => s.category)));
    const catName = categories[catIdx];
    if (!catName) {
      await this.showMultiProviderSmmCategoriesPage(chatId, msgId, providerId, 0);
      return;
    }

    const services = catalog.items.filter((s) => s.category === catName);
    const perPage = 8;
    const totalPages = Math.max(1, Math.ceil(services.length / perPage));
    const safePage = Math.min(Math.max(0, page), totalPages - 1);
    const slice = services.slice(safePage * perPage, (safePage + 1) * perPage);

    const ctx = this.getUserBrowseContext(chatId);
    ctx.mpSmmServicesCb = { ...(ctx.mpSmmServicesCb ?? {}), [providerId]: `mp_smm_c_${providerId}|${catIdx}|${safePage}` };

    const kb: InlineKeyboard = slice.map((s) => [
      {
        text: `#${s.id} | ${s.name.slice(0, 32)} — ${this.fmtMoney(s.sellPrice, chatId)}/1K`,
        callback_data: `mp_smm_v_${providerId}|${s.id}`.slice(0, 64),
        style: 'success' as const,
      },
    ]);

    if (totalPages > 1) {
      const navRow: InlineKeyboardButton[] = [];
      if (safePage > 0) {
        navRow.push({
          text: '➡️ السابق',
          callback_data: `mp_smm_c_${providerId}|${catIdx}|${safePage - 1}`,
          style: 'primary',
        });
      }
      navRow.push({
        text: `${safePage + 1}/${totalPages}`,
        callback_data: `mp_smm_c_${providerId}|${catIdx}|${safePage}`,
        style: 'primary',
      });
      if (safePage < totalPages - 1) {
        navRow.push({
          text: 'التالي ⬅️',
          callback_data: `mp_smm_c_${providerId}|${catIdx}|${safePage + 1}`,
          style: 'primary',
        });
      }
      kb.push(navRow);
    }

    kb.push(
      ...this.buildFooterNavRows({
        text: '⬅️ رجوع للأقسام',
        callback_data: ctx.mpSmmCatsCb?.[providerId] || `mp_smm_${providerId}_cats_p_0`,
      })
    );

    const text =
      `📂 *قسم:* ${catName}\n` +
      `عدد الخدمات: \`${services.length}\` (صفحة ${safePage + 1}/${totalPages})\n` +
      'اختر الخدمة لعرض التفاصيل وتنفيذ الطلب الفوري:';

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async showMultiProviderSmmServiceDetails(
    chatId: number,
    msgId: number | undefined,
    providerId: string,
    serviceId: string
  ): Promise<void> {
    const pkgLabel = this.getNeutralPackageLabel(providerId, 'smm');
    const ctx = this.getUserBrowseContext(chatId);
    const savedServicesCb = ctx.mpSmmServicesCb?.[providerId];
    const backCb =
      (savedServicesCb ? savedServicesCb : undefined) ||
      ctx.mpSmmCatsCb?.[providerId] ||
      `mp_smm_${providerId}_cats_p_0`;
    const backLabel = savedServicesCb ? '⬅️ رجوع لخدمات القسم' : '⬅️ رجوع للأقسام';

    const catalog = await fetchProviderFullCatalog(providerId, false);
    const svc = catalog.items.find((s) => s.id === serviceId);
    if (!svc) {
      await this.sendOrEdit(
        chatId,
        msgId,
        '⚠️ الخدمة غير متوفرة حالياً.',
        this.buildFooterNavRows({ text: backLabel, callback_data: backCb })
      );
      return;
    }

    const text =
      `👑 *تفاصيل الخدمة (${pkgLabel})*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🆔 *رقم الخدمة (ID):* \`#${svc.id}\`\n` +
      `🏷️ *الاسم:* ${svc.name}\n` +
      `📂 *القسم:* ${svc.category}\n` +
      `💰 *السعر لكل 1000:* \`${this.fmtMoney(svc.sellPrice, chatId)}\`\n` +
      `📊 *الحد الأدنى / الأقصى:* \`${svc.min ?? 10}\` — \`${svc.max ?? 100000}\`\n` +
      `🛡️ *الضمان (Refill):* ${svc.refill ? 'نعم' : 'لا'} | *الإلغاء:* ${svc.cancel ? 'متاح' : 'غير متاح'}`;

    const kb: InlineKeyboard = [
      [{ text: '✅ طلب هذه الخدمة الآن', callback_data: `mp_smm_o_${providerId}|${svc.id}`, style: 'success' }],
      ...this.buildFooterNavRows({ text: backLabel, callback_data: backCb }),
    ];

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private stripProviderMentionsForTelegram(raw: string): string {
    return raw
      .replace(/\[(?:Hero-SMS|GrizzlySMS|Grizzly SMS|5sim|SMSPool|Vak-SMS|JustAnotherPanel|JAP|Peakerr|SMMKings|BulkFollows)[^\]]*\]\s*/gi, '')
      .replace(/\b(?:Hero-SMS|GrizzlySMS|Grizzly SMS|5sim|SMSPool|Vak-SMS|JustAnotherPanel|JAP|Peakerr|SMMKings|BulkFollows)\b/gi, '')
      .replace(/hero-sms\.com|justanotherpanel\.com/gi, '')
      .replace(/المزود/gi, 'الخدمة')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  /**
   * Pushes real-time Telegram notifications to the buyer when the zero-fee auto-replace
   * watchdog swaps a banned/timed-out number, delivers an OTP, or refunds stock-out.
   */
  public async notifyWatchdogOrderEvent(event: WatchdogOrderEvent): Promise<void> {
    if (!this.isTokenConfigured() && !this.customTransport) return;
    const chatId = event.order.user_id;
    if (!chatId) return;

    try {
      if (event.type === 'code_received' && event.code) {
        await this.markSmsOrderCardCompleted(event.order, event.code);
        if (!db.markOrderStatusNotified(event.order.id, 'completed')) {
          return;
        }
        await this.sendMessage(
          chatId,
          `🎉 *وصل كود التفعيل تلقائياً!*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🔢 *رقم الطلب:* \`#${event.order.id}\`\n` +
            `📞 *الرقم:* \`${event.order.phone_number || '-'}\`\n` +
            `🔑 *الكود (OTP):* \`${event.code}\``,
          [[{ text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' }]],
          'Markdown'
        );
        return;
      }

      if (event.type === 'auto_replaced' && event.newPhone) {
        const reasonText =
          event.reason === 'banned'
            ? 'استبدال تلقائي للرقم المحظور'
            : 'لم يصل الكود ضمن المهلة — تم الاستبدال تلقائياً';
        await this.sendMessage(
          chatId,
          `🔄 *${reasonText}*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🔢 *رقم الطلب:* \`#${event.order.id}\`\n` +
            `🚫 *الرقم السابق (ملغي مجاناً):* ~\`${event.oldPhone || '-'}\`~\n` +
            `📞 *الرقم الجديد:* \`${event.newPhone}\`\n` +
            `💰 *رسوم الاستبدال:* \`$0.00\` (بدون أي خصم إضافي)\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            '⏳ تحكم بالرقم الجديد من الأزرار أدناه:',
          buildSmsOrderActionKeyboard(event.order.id),
          'Markdown'
        );
        return;
      }

      if (event.type === 'cancelled_and_refunded') {
        await this.markSmsOrderCardCancelled(event.order, {
          refundedAmount: event.refundedAmount,
          newBalance: event.newBalance,
        });
        db.markOrderStatusNotified(event.order.id, 'cancelled');
        await this.sendMessage(
          chatId,
          `💰 *تم إلغاء الرقم واسترداد 100% من الرصيد (#${event.order.id})*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `${this.stripProviderMentionsForTelegram(event.error || 'لا تتوفر أرقام بديلة حالياً.')}\n` +
            `💵 *المبلغ المسترد:* \`${this.fmtMoney(event.refundedAmount ?? 0, chatId)}\`\n` +
            `💳 *رصيدك الحالي:* \`${this.fmtMoney(event.newBalance ?? 0, chatId)}\``,
          [[{ text: '📱 تصفح برمجيات الأرقام', callback_data: 'all_api_providers', style: 'success' }]],
          'Markdown'
        );
        return;
      }
    } catch {
      // Never crash watchdog if Telegram delivery fails for a simulated test user ID
    }
  }

  /**
   * Sends an instant Telegram notification to the customer when an admin approves or rejects
   * a wallet deposit from the web Admin Dashboard.
   */
  public async notifyCustomerDepositDecision(
    dep: DepositRecord,
    approved: boolean,
    rejectionReason?: string | null
  ): Promise<boolean> {
    if (!this.isTokenConfigured() && !this.customTransport) return false;
    if (!dep.user_id) return false;

    try {
      const newBal = db.getUser(dep.user_id)?.balance ?? 0;
      const rawReason = String(rejectionReason ?? dep.rejection_reason ?? '').trim();
      const safeReason = rawReason.replace(/[*_`[\]]/g, '').slice(0, 280);
      const reasonLine = safeReason ? `\n📝 *السبب:* ${safeReason}` : '';
      const msg = approved
        ? `🎉 *تم تأكيد إيداع رصيدك بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم طلب الشحن:* \`#${dep.id}\`\n💰 *المبلغ المضاف:* \`${this.fmtMoney(dep.amount, dep.user_id)}\`\n💵 *رصيدك الحالي:* \`${this.fmtMoney(newBal, dep.user_id)}\``
        : `⚠️ *نأسف، تم رفض طلب شحن الرصيد رقم \`#${dep.id}\`.*${reasonLine}\nيرجى مراجعة الدعم الفني للاستفسار أو إرسال إيصال واضح.`;

      const res = await this.sendMessage(
        dep.user_id,
        msg,
        [[{ text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'primary' }]],
        'Markdown'
      );
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  /**
   * Pushes a deduplicated Telegram notification to the customer whenever an order transitions
   * to a new milestone (OTP arrived, order completed, or order cancelled & refunded).
   * Never mentions external provider names.
   */
  public async notifyCustomerOrderStatusUpdate(
    order: OrderRecord,
    opts?: {
      code?: string;
      refundedAmount?: number;
      newBalance?: number;
      delivered?: number | null;
      remainsCount?: number | null;
      progressPct?: number | null;
      statusLabelAr?: string;
      deduplicateKey?: string;
    }
  ): Promise<boolean> {
    if (!this.isTokenConfigured() && !this.customTransport) return false;
    if (!order.user_id) return false;

    const statusKey = opts?.deduplicateKey || order.status;
    if (!db.markOrderStatusNotified(order.id, statusKey)) {
      return false;
    }

    try {
      const safeServiceName =
        this.stripProviderMentionsForTelegram(order.service_name || '') || `طلب #${order.id}`;

      if (order.status === 'completed' && (opts?.code || order.sms_code)) {
        const otp = String(opts?.code || order.sms_code);
        await this.markSmsOrderCardCompleted(order, otp);
        const res = await this.sendMessage(
          order.user_id,
          `🎉 *وصل كود التفعيل بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم الطلب:* \`#${order.id}\`\n🛍️ *الخدمة:* ${safeServiceName}\n📞 *الرقم:* \`${order.phone_number || '-'}\`\n🔑 *الكود (OTP):* \`${otp}\``,
          [[{ text: '📋 طلباتي', callback_data: 'my_orders', style: 'primary' }]],
          'Markdown'
        );
        return Boolean(res?.ok);
      }

      if (order.status === 'completed') {
        const deliveredVal = opts?.delivered ?? order.smm_delivered;
        const progressVal = opts?.progressPct ?? order.smm_progress_pct;
        const progressLine =
          deliveredVal !== null && deliveredVal !== undefined
            ? `\n✅ *كمية الوصول:* \`${deliveredVal.toLocaleString('en-US')}\` / \`${order.quantity.toLocaleString('en-US')}\` (${progressVal ?? 100}%)`
            : `\n📦 *الكمية:* \`${order.quantity.toLocaleString('en-US')}\``;

        const res = await this.sendMessage(
          order.user_id,
          `✅ *تم اكتمال طلبك بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم الطلب:* \`#${order.id}\`\n🛍️ *الخدمة:* ${safeServiceName}${progressLine}\n💰 *التكلفة:* \`${this.fmtMoney(order.cost, order.user_id)}\``,
          [[{ text: '📋 عرض سجل طلباتي', callback_data: 'my_orders', style: 'success' }]],
          'Markdown'
        );
        return Boolean(res?.ok);
      }

      if (order.status === 'cancelled') {
        const refund = opts?.refundedAmount ?? order.cost;
        const bal = opts?.newBalance ?? db.getUser(order.user_id)?.balance ?? 0;
        await this.markSmsOrderCardCancelled(order, {
          refundedAmount: refund,
          newBalance: bal,
        });
        const res = await this.sendMessage(
          order.user_id,
          `🔄 *تم إلغاء الطلب واسترداد الرصيد*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم الطلب:* \`#${order.id}\`\n🛍️ *الخدمة:* ${safeServiceName}\n💵 *المبلغ المسترد:* \`${this.fmtMoney(refund, order.user_id)}\`\n💳 *رصيدك الحالي:* \`${this.fmtMoney(bal, order.user_id)}\``,
          [[{ text: '📋 عرض سجل طلباتي', callback_data: 'my_orders', style: 'primary' }]],
          'Markdown'
        );
        return Boolean(res?.ok);
      }

      const statusText = this.stripProviderMentionsForTelegram(opts?.statusLabelAr || order.status);
      const res = await this.sendMessage(
        order.user_id,
        `🔔 *تحديث جديد على طلبك*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم الطلب:* \`#${order.id}\`\n🛍️ *الخدمة:* ${safeServiceName}\n📌 *الحالة الحالية:* ${statusText}`,
        [[{ text: '📋 عرض سجل طلباتي', callback_data: 'my_orders', style: 'primary' }]],
        'Markdown'
      );
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  /**
   * Notifies the store administrator via Telegram whenever a background deferred cancellation
   * fails after max attempts or expires before provider unlock completes.
   */
  public async notifyAdminDeferredCancelAlert(
    job: DeferredCancelRecord,
    kind: 'failed' | 'expired'
  ): Promise<void> {
    if (!ADMIN_ID) return;
    if (!this.isTokenConfigured() && !this.customTransport) return;

    try {
      const title =
        kind === 'failed'
          ? '⚠️ *تنبيه إداري: فشل إلغاء رقم بالخلفية بعد استنفاد المحاولات*'
          : '⏰ *تنبيه إداري: انتهت مهلة الإلغاء الخلفي لرقم*';
      const msg =
        `${title}\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🔢 *رقم الطلب:* \`#${job.order_id}\`\n` +
        `👤 *معرف العميل:* \`${job.user_id}\`\n` +
        `🌐 *المزود:* \`${job.provider_name}\`\n` +
        `🆔 *رقم التفعيل:* \`${job.activation_id}\`\n` +
        `📞 *الرقم:* \`${job.phone_number}\`\n` +
        `🔁 *المحاولات:* \`${job.attempts}/${job.max_attempts}\`\n` +
        `📌 *السبب:* \`${job.reason}\`\n` +
        `❗ *آخر خطأ:* ${job.last_error || 'غير محدد'}`;
      await this.sendMessage(ADMIN_ID, msg, undefined, 'Markdown');
    } catch {
      // Never throw from background admin alert
    }
  }

  // ==================== Telegram Stars Storefront & Admin Actions ====================
  private getActiveTelegramStarsServices() {
    return db
      .getAllServicesAdmin(true)
      .filter((s) => s.is_active && isTelegramStarsService(s))
      .sort((a, b) => {
        const ca = parseStarsCountFromApiServiceId(a.api_service_id) ?? Number.MAX_SAFE_INTEGER;
        const cb = parseStarsCountFromApiServiceId(b.api_service_id) ?? Number.MAX_SAFE_INTEGER;
        return ca - cb || a.price - b.price || a.id - b.id;
      });
  }

  private async renderTelegramStarsMenu(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord
  ): Promise<void> {
    const packages = this.getActiveTelegramStarsServices();
    const bal = this.fmtMoney(user.balance, user);
    const parentOrigin = this.recordNavHub(chatId, 'stars_menu', '⭐ نجوم تيليجرام');

    if (packages.length === 0) {
      await this.sendOrEdit(
        chatId,
        msgId,
        '⭐ *نجوم تيليجرام (Telegram Stars)*\n' +
          '━━━━━━━━━━━━━━━━━━\n' +
          '⚠️ لا توجد باقات نجوم مفعّلة حالياً. يرجى المحاولة لاحقاً.',
        this.getContextualBackRows(chatId, parentOrigin),
        'Markdown'
      );
      return;
    }

    const kb: InlineKeyboard = [];
    for (let i = 0; i < packages.length; i += 2) {
      const row: InlineKeyboardButton[] = [];
      for (const svc of packages.slice(i, i + 2)) {
        const stars = parseStarsCountFromApiServiceId(svc.api_service_id);
        const label = stars
          ? `⭐ ${stars.toLocaleString('en-US')} — ${this.fmtMoney(svc.price, user)}`
          : `⭐ ${svc.name} — ${this.fmtMoney(svc.price, user)}`;
        row.push({
          text: label,
          callback_data: `stars_pkg_${svc.id}`,
          style: 'primary',
        });
      }
      kb.push(row);
    }

    kb.push([{ text: '💳 شحن الرصيد', callback_data: 'deposit_menu', style: 'success' }]);
    kb.push(...this.getContextualBackRows(chatId, parentOrigin));

    const text =
      '⭐ *نجوم تيليجرام (Telegram Stars)*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `💳 *رصيدك الحالي:* \`${bal}\`\n` +
      '⚡ شحن رسمي وآمن مباشرة إلى معرف الحساب (`@username`)\n' +
      '🔒 لا نطلب كلمة المرور أو أي صلاحيات دخول\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      '👇 اختر باقة النجوم المطلوبة:';

    await this.sendOrEdit(chatId, msgId, text, kb, 'Markdown');
  }

  private async startTelegramStarsPackageStep(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord,
    serviceId: number
  ): Promise<void> {
    const svc = db.getServiceById(serviceId);
    if (!svc || !svc.is_active || !isTelegramStarsService(svc)) {
      await this.sendOrEdit(
        chatId,
        msgId,
        '⚠️ باقة النجوم غير متوفرة حالياً.',
        [[{ text: '⭐ العودة لباقات النجوم', callback_data: 'stars_menu', style: 'primary' }]]
      );
      return;
    }

    if (user.balance < svc.price) {
      await this.sendOrEdit(
        chatId,
        msgId,
        `⭐ *${svc.name}*\n` +
          '━━━━━━━━━━━━━━━━━━\n' +
          `💰 *السعر:* \`${this.fmtMoney(svc.price, user)}\`\n` +
          `💳 *رصيدك الحالي:* \`${this.fmtMoney(user.balance, user)}\`\n\n` +
          '⚠️ رصيدك غير كافٍ لشراء هذه الباقة. يرجى شحن محفظتك أولاً.',
        [
          [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
          [{ text: '🔙 العودة لباقات النجوم', callback_data: 'stars_menu', style: 'danger' }],
        ],
        'Markdown'
      );
      return;
    }

    this.conversations.set(user.telegram_id, { type: 'stars_username', serviceId: svc.id });
    const kb: InlineKeyboard = [];
    const selfCheck = normalizeTelegramStarsUsername(user.username || '');
    if (selfCheck.ok) {
      kb.push([
        {
          text: `👤 إرسال إلى حسابي (${selfCheck.display})`,
          callback_data: `stars_self_${svc.id}`,
          style: 'success',
        },
      ]);
    }
    kb.push([{ text: '❌ إلغاء والرجوع للباقات', callback_data: 'stars_menu', style: 'danger' }]);

    await this.sendOrEdit(
      chatId,
      msgId,
      `⭐ *طلب باقة: ${svc.name}*\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `💰 *السعر:* \`${this.fmtMoney(svc.price, user)}\`\n` +
        `💳 *رصيدك:* \`${this.fmtMoney(user.balance, user)}\`\n\n` +
        '👤 *أرسل الآن معرف تيليجرام المستلم (Username):*\n' +
        'مثال: `@ahmed_store` أو رابط `https://t.me/ahmed_store`',
      kb,
      'Markdown'
    );
  }

  private async renderTelegramStarsConfirmScreen(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord,
    serviceId: number,
    username: string,
    display: string
  ): Promise<void> {
    const svc = db.getServiceById(serviceId);
    if (!svc || !svc.is_active || !isTelegramStarsService(svc)) {
      this.pendingStarsOrders.delete(user.telegram_id);
      await this.sendOrEdit(
        chatId,
        msgId,
        '⚠️ باقة النجوم غير متوفرة حالياً.',
        [[{ text: '⭐ العودة لباقات النجوم', callback_data: 'stars_menu', style: 'primary' }]]
      );
      return;
    }

    const stars = parseStarsCountFromApiServiceId(svc.api_service_id);
    const hasBalance = user.balance >= svc.price;
    const remaining = Math.max(0, user.balance - svc.price);
    this.pendingStarsOrders.set(user.telegram_id, { serviceId: svc.id, username, display });

    const kb: InlineKeyboard = hasBalance
      ? [
          [{ text: '✅ تأكيد وشراء النجوم الآن', callback_data: `stars_confirm_${svc.id}`, style: 'success' }],
          [
            { text: '✏️ تغيير المعرف', callback_data: `stars_pkg_${svc.id}`, style: 'primary' },
            { text: '❌ إلغاء', callback_data: 'stars_menu', style: 'danger' },
          ],
        ]
      : [
          [{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu', style: 'success' }],
          [{ text: '🔙 العودة لباقات النجوم', callback_data: 'stars_menu', style: 'danger' }],
        ];

    await this.sendOrEdit(
      chatId,
      msgId,
      '🧾 *تأكيد طلب نجوم تيليجرام*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `⭐ *الباقة:* ${svc.name}${stars ? ` (\`${stars.toLocaleString('en-US')}\` نجمة)` : ''}\n` +
        `🎯 *المستلم:* \`${display}\`\n` +
        `💰 *السعر:* \`${this.fmtMoney(svc.price, user)}\`\n` +
        `💳 *رصيدك الحالي:* \`${this.fmtMoney(user.balance, user)}\`\n` +
        (hasBalance
          ? `💵 *الرصيد بعد الشراء:* \`${this.fmtMoney(remaining, user)}\`\n\nتحقق من المعرف بدقة قبل التأكيد.`
          : '\n⚠️ رصيدك غير كافٍ لإتمام هذا الطلب.'),
      kb,
      'Markdown'
    );
  }

  private async executeTelegramStarsOrder(
    callbackId: string,
    chatId: number,
    msgId: number | undefined,
    from: TelegramUser,
    serviceId: number
  ): Promise<void> {
    const draft = this.pendingStarsOrders.get(from.id);
    if (!draft || draft.serviceId !== serviceId) {
      await this.answerCallback(callbackId, '⚠️ انتهت جلسة التأكيد. يرجى اختيار الباقة مجدداً.', true);
      return;
    }
    const svc = db.getServiceById(serviceId);
    if (!svc || !svc.is_active || !isTelegramStarsService(svc)) {
      this.pendingStarsOrders.delete(from.id);
      await this.answerCallback(callbackId, '⚠️ هذه الباقة غير متاحة حالياً.', true);
      return;
    }
    const user = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم');
    if (user.balance < svc.price) {
      await this.answerCallback(callbackId, '⚠️ رصيدك غير كافٍ لشراء هذه الباقة.', true);
      return;
    }

    const order = db.createOrder({
      userId: user.telegram_id,
      serviceId: svc.id,
      targetLink: draft.display,
      quantity: 1,
      cost: svc.price,
      providerName: TELEGRAM_STARS_PROVIDER_NAME,
    });
    if (!order) {
      await this.answerCallback(callbackId, '⚠️ تعذر تنفيذ الطلب بسبب عدم كفاية الرصيد.', true);
      return;
    }
    this.pendingStarsOrders.delete(from.id);
    await this.answerCallback(callbackId, '✅ تم تسجيل طلب النجوم بنجاح!');
    const remBal = db.getUser(user.telegram_id)?.balance ?? 0;

    await this.sendOrEdit(
      chatId,
      msgId,
      '✅ *تم استلام طلب نجوم تيليجرام بنجاح!*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
        `⭐ *الباقة:* ${svc.name}\n` +
        `🎯 *الحساب المستلم:* \`${draft.display}\`\n` +
        `💰 *المخصوم:* \`${this.fmtMoney(svc.price, user)}\`\n` +
        `💵 *الرصيد المتبقي:* \`${this.fmtMoney(remBal, user)}\`\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        '⏳ جاري تنفيذ وشحن النجوم لحسابك — سيصلك إشعار فوري فور التسليم.',
      [
        [{ text: '📦 متابعة طلباتي', callback_data: 'my_orders', style: 'success' }],
        [{ text: '🏠 القائمة الرئيسية', callback_data: 'main_menu', style: 'primary' }],
      ],
      'Markdown'
    );

    await this.dispatchStarsOrderFulfillment(order, {
      notifyAdminOnResult: true,
      skipCustomerCompletedMessage: false,
    });
    await this.notifyPublicChannelOfPurchase(order);
  }

  public resolveActiveStarsSupplier(): 'krab' | 'gramix' | 'manual' {
    const pref = (
      db.getSetting(STARS_SUPPLIER_SETTING_KEY, '') ||
      process.env.STARS_FULFILLMENT_PROVIDER ||
      ''
    )
      .trim()
      .toLowerCase();
    if (pref === 'manual') return 'manual';
    if (pref === 'krab') return krabClient.isAutoFulfillEnabled() ? 'krab' : 'manual';
    if (pref === 'gramix') return gramixClient.isAutoFulfillEnabled() ? 'gramix' : 'manual';
    if (krabClient.isAutoFulfillEnabled()) return 'krab';
    if (gramixClient.isAutoFulfillEnabled()) return 'gramix';
    return 'manual';
  }

  /**
   * Attempts automated fulfillment via the active Telegram Stars supplier API
   * (`KRAB.GG` or `Gramix.io`). Falls back cleanly to manual admin Telegram alert otherwise.
   */
  public async dispatchStarsOrderFulfillment(
    order: OrderRecord,
    opts?: {
      notifyAdminOnResult?: boolean;
      skipCustomerCompletedMessage?: boolean;
      forceSupplier?: 'krab' | 'gramix';
    }
  ): Promise<{
    attempted: boolean;
    status: 'completed' | 'processing' | 'failed';
    externalOrderId?: string;
    error?: string;
    supplier?: 'krab' | 'gramix' | 'manual';
  }> {
    const svc = db.getServiceById(order.service_id);
    const stars = parseStarsCountFromApiServiceId(svc?.api_service_id);
    const shouldNotify = opts?.notifyAdminOnResult !== false;
    const supplier = opts?.forceSupplier ?? this.resolveActiveStarsSupplier();

    if (supplier === 'manual' || !stars || stars < 50) {
      if (shouldNotify) {
        await this.notifyAdminNewStarsOrder(order);
      }
      return { attempted: false, status: 'processing', supplier: 'manual' };
    }

    const isKrab = supplier === 'krab';
    const providerId = isKrab ? KRAB_PROVIDER_ID : GRAMIX_PROVIDER_ID;
    const providerLabel = isKrab ? KRAB_PROVIDER_NAME : GRAMIX_PROVIDER_NAME;
    const retryCb = isKrab ? `adm_krab_retry_${order.id}` : `adm_gramix_retry_${order.id}`;
    const checkCb = isKrab ? `adm_krab_check_${order.id}` : `adm_gramix_check_${order.id}`;

    const res = isKrab
      ? await krabClient.purchaseStars({
          username: order.target_link || '',
          stars,
          orderId: `order-${order.id}-stars-${stars}`,
        })
      : await gramixClient.purchaseStars({
          recipientUsername: order.target_link || '',
          stars,
          idempotencyKey: `order-${order.id}-stars-${stars}`,
        });

    if (!res.ok) {
      if (shouldNotify && ADMIN_ID && (this.isTokenConfigured() || this.customTransport)) {
        try {
          const safeName = (order.user_name || `مستخدم #${order.user_id}`).replace(
            /[`*_[\]()]/g,
            ''
          );
          await this.sendMessage(
            ADMIN_ID,
            `⚠️ *فشل التسليم التلقائي لنجوم تيليجرام عبر ${providerLabel}*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
              `👤 *العميل:* ${safeName} (\`${order.user_id}\`)\n` +
              `⭐ *الباقة:* ${order.service_name || `${stars} نجمة`}\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\`\n` +
              `💰 *المدفوع:* \`$${order.cost.toFixed(2)}\`\n` +
              `❗ *سبب الفشل:* ${res.error}\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              'تم إبقاء الطلب قيد المعالجة دون خسارة رصيد العميل:',
            [
              [{ text: `🔁 إعادة المحاولة عبر ${providerLabel}`, callback_data: retryCb, style: 'primary' }],
              [
                { text: '✅ تم تسليم النجوم', callback_data: `adm_ord_done_${order.id}`, style: 'success' },
                { text: '❌ إلغاء واسترداد', callback_data: `adm_ord_ref_${order.id}`, style: 'danger' },
              ],
            ],
            'Markdown'
          );
        } catch {
          // Never throw from admin alert
        }
      }
      return { attempted: true, status: 'failed', error: res.error, supplier };
    }

    db.setOrderExternalRef(order.id, {
      externalOrderId: res.orderId,
      providerId,
      providerName: providerLabel,
    });

    if (res.status === 'completed') {
      db.completeManualOrder(order.id);
      if (!opts?.skipCustomerCompletedMessage) {
        await this.sendMessage(
          order.user_id,
          `🎉 *تم شحن طلبك بنجاح (#${order.id})!*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `⭐ *الباقة:* ${order.service_name || 'نجوم تيليجرام'}\n` +
            `🎯 *الحساب المستلم:* \`${order.target_link || '-'}\`\n` +
            'شكراً لاختيارك متجرنا! 💙',
          [[{ text: '📦 طلباتي', callback_data: 'my_orders', style: 'success' }]],
          'Markdown'
        );
      }
      if (shouldNotify && ADMIN_ID && (this.isTokenConfigured() || this.customTransport)) {
        try {
          await this.sendMessage(
            ADMIN_ID,
            `✅ *تم تسليم نجوم تيليجرام تلقائياً عبر ${providerLabel}*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
              `🆔 *معرف ${providerLabel}:* \`${res.orderId}\`\n` +
              `⭐ *الكمية:* \`${stars.toLocaleString('en-US')} ⭐\`\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\`\n` +
              `💰 *المبلغ:* \`$${order.cost.toFixed(2)}\``,
            undefined,
            'Markdown'
          );
        } catch {
          // Never throw from admin alert
        }
      }
      return { attempted: true, status: 'completed', externalOrderId: res.orderId, supplier };
    }

    if (res.status === 'failed') {
      if (shouldNotify && ADMIN_ID && (this.isTokenConfigured() || this.customTransport)) {
        try {
          await this.sendMessage(
            ADMIN_ID,
            `⚠️ *طلب نجوم تيليجرام مرفوض من ${providerLabel}*\n` +
              '━━━━━━━━━━━━━━━━━━\n' +
              `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
              `🆔 *معرف ${providerLabel}:* \`${res.orderId}\`\n` +
              `🎯 *المستلم:* \`${order.target_link || '-'}\`\n` +
              `📌 *الحالة:* \`${res.rawStatus}\``,
            [
              [{ text: `🔁 إعادة المحاولة عبر ${providerLabel}`, callback_data: retryCb, style: 'primary' }],
              [
                { text: '✅ تم تسليم النجوم', callback_data: `adm_ord_done_${order.id}`, style: 'success' },
                { text: '❌ إلغاء واسترداد', callback_data: `adm_ord_ref_${order.id}`, style: 'danger' },
              ],
            ],
            'Markdown'
          );
        } catch {
          // Never throw from admin alert
        }
      }
      return {
        attempted: true,
        status: 'failed',
        externalOrderId: res.orderId,
        error: res.rawStatus,
        supplier,
      };
    }

    if (shouldNotify && ADMIN_ID && (this.isTokenConfigured() || this.customTransport)) {
      try {
        await this.sendMessage(
          ADMIN_ID,
          `⏳ *تم إرسال طلب النجوم إلى ${providerLabel} (قيد التنفيذ)*\n` +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
            `🆔 *معرف ${providerLabel}:* \`${res.orderId}\`\n` +
            `⭐ *الكمية:* \`${stars.toLocaleString('en-US')} ⭐\`\n` +
            `🎯 *المستلم:* \`${order.target_link || '-'}\`\n` +
            `💰 *المبلغ:* \`$${order.cost.toFixed(2)}\``,
          [
            [{ text: '🔄 فحص الحالة الآن', callback_data: checkCb, style: 'primary' }],
            [
              { text: '✅ تم تسليم النجوم', callback_data: `adm_ord_done_${order.id}`, style: 'success' },
              { text: '❌ إلغاء واسترداد', callback_data: `adm_ord_ref_${order.id}`, style: 'danger' },
            ],
          ],
          'Markdown'
        );
      } catch {
        // Never throw from admin alert
      }
    }
    return { attempted: true, status: 'processing', externalOrderId: res.orderId, supplier };
  }

  public async sendAdminPreviewCard(
    text: string,
    buttons: Array<Array<{ text: string; style?: 'primary' | 'success' | 'danger' }>>
  ): Promise<{ ok: boolean; error?: string }> {
    if (!ADMIN_ID) {
      return { ok: false, error: 'معرف المشرف ADMIN_ID غير مضبوط.' };
    }
    if (!this.isTokenConfigured() && !this.customTransport) {
      return { ok: false, error: 'BOT_TOKEN غير مضبوط في متغيرات البيئة.' };
    }
    try {
      const kb: InlineKeyboard = buttons.map((row, ri) =>
        row.map((btn, bi) => ({
          text: btn.text,
          callback_data: `stars_preview_${ri}_${bi}`,
          ...(btn.style ? { style: btn.style } : {}),
        }))
      );
      await this.sendMessage(ADMIN_ID, text, kb.length > 0 ? kb : undefined);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error:
          db.redactProviderSensitiveText(err instanceof Error ? err.message : String(err)) ??
          'تعذر إرسال المعاينة إلى تيليجرام.',
      };
    }
  }

  public async notifyAdminNewStarsOrder(order: OrderRecord): Promise<void> {
    if (!ADMIN_ID) return;
    if (!this.isTokenConfigured() && !this.customTransport) return;

    try {
      const user = db.getUser(order.user_id);
      const userDisplay = (user?.first_name || order.user_name || `مستخدم #${order.user_id}`)
        .replace(/[`*_[\]()]/g, '');
      const text =
        '⭐ *طلب جديد: نجوم تيليجرام (Telegram Stars)*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
        `👤 *العميل:* ${userDisplay} (\`${order.user_id}\`)\n` +
        `⭐ *الباقة:* ${order.service_name || 'نجوم تيليجرام'}\n` +
        `🎯 *المستلم:* \`${order.target_link || '-'}\`\n` +
        `💰 *المبلغ المدفوع:* \`$${order.cost.toFixed(2)}\`\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        'بعد إرسال النجوم عبر Fragment / المزوّد اضغط «تم التسليم»:';

      await this.sendMessage(
        ADMIN_ID,
        text,
        [
          [
            {
              text: '✅ تم تسليم النجوم',
              callback_data: `adm_ord_done_${order.id}`,
              style: 'success',
            },
            {
              text: '❌ إلغاء واسترداد',
              callback_data: `adm_ord_ref_${order.id}`,
              style: 'danger',
            },
          ],
        ],
        'Markdown'
      );
    } catch {
      // Never throw from admin order alert
    }
  }

  // ==================== Official Telegram Stars (XTR) Wallet Top-Up ====================
  private isStarsTopupEnabled(): boolean {
    return db.getSetting(TELEGRAM_STARS_TOPUP_ENABLED_KEY, '1') !== '0';
  }

  private getStarsTopupUsdPerStar(): number {
    return resolveStarsTopupUsdPerStar(db.getSetting(TELEGRAM_STARS_TOPUP_RATE_KEY, ''));
  }

  private async renderStarsTopupMenu(
    chatId: number,
    msgId: number | undefined,
    user: UserRecord
  ): Promise<void> {
    if (!this.isStarsTopupEnabled()) {
      await this.sendOrEdit(
        chatId,
        msgId,
        '⭐ *شحن الرصيد عبر نجوم تيليجرام (XTR)*\n' +
          '━━━━━━━━━━━━━━━━━━\n' +
          '⚠️ هذه الوسيلة معطّلة مؤقتاً من قبل الإدارة. يرجى استخدام طرق الدفع الأخرى.',
        [[{ text: '🔙 العودة لبوابة الشحن', callback_data: 'deposit_menu', style: 'primary' }]],
        'Markdown'
      );
      return;
    }

    const rate = this.getStarsTopupUsdPerStar();
    const bal = this.fmtMoney(user.balance, user);
    const kb: InlineKeyboard = [];
    for (let i = 0; i < DEFAULT_TELEGRAM_STARS_TOPUP_AMOUNTS.length; i += 2) {
      const row: InlineKeyboardButton[] = [];
      for (const stars of DEFAULT_TELEGRAM_STARS_TOPUP_AMOUNTS.slice(i, i + 2)) {
        const creditUsd = computeUsdForStars(stars, rate);
        row.push({
          text: `⭐ ${stars.toLocaleString('en-US')} = $${creditUsd.toFixed(2)}`,
          callback_data: `stars_pay_amt_${stars}`,
          style: 'success',
        });
      }
      kb.push(row);
    }
    kb.push([{ text: '✏️ إدخال عدد نجوم مخصص', callback_data: 'stars_pay_custom', style: 'primary' }]);
    kb.push([{ text: '🔙 طرق الدفع الأخرى', callback_data: 'deposit_menu', style: 'danger' }]);

    await this.sendOrEdit(
      chatId,
      msgId,
      '⭐ *الشحن الفوري عبر نجوم تيليجرام (XTR)*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `💳 *رصيدك الحالي:* \`${bal}\`\n` +
        `💱 *سعر الصرف:* \`100 ⭐ = $${computeUsdForStars(100, rate).toFixed(2)}\`\n` +
        '⚡ تُضاف القيمة إلى محفظتك *تلقائياً وفورياً* بعد تأكيد الدفع داخل تيليجرام.\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        '👇 اختر باقة الشحن المطلوبة:',
      kb,
      'Markdown'
    );
  }

  private async sendStarsTopupInvoice(
    chatId: number,
    user: UserRecord,
    stars: number
  ): Promise<boolean> {
    if (!this.isStarsTopupEnabled()) {
      await this.sendMessage(chatId, '⚠️ الدفع عبر نجوم تيليجرام معطّل حالياً.');
      return false;
    }
    if (!this.isTokenConfigured() && !this.customTransport) {
      await this.sendMessage(chatId, '⚠️ تعذر إرسال فاتورة النجوم حالياً.');
      return false;
    }

    const rate = this.getStarsTopupUsdPerStar();
    const creditUsd = computeUsdForStars(stars, rate);
    const nonce = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const payload = buildStarsTopupPayload(user.telegram_id, stars, nonce);

    this.pendingStarsInvoices.set(payload, {
      userId: user.telegram_id,
      stars,
      creditUsd,
      rate,
    });
    if (this.pendingStarsInvoices.size > 2000) {
      const oldestKey = this.pendingStarsInvoices.keys().next().value;
      if (oldestKey) this.pendingStarsInvoices.delete(oldestKey);
    }

    const res = await this.apiCall('sendInvoice', {
      chat_id: chatId,
      title: 'شحن رصيد المحفظة بالنجوم',
      description: `إضافة $${creditUsd.toFixed(2)} إلى رصيد محفظتك مقابل ${stars.toLocaleString('en-US')} نجمة تيليجرام. يُضاف الرصيد تلقائياً فور إتمام الدفع.`,
      payload,
      provider_token: '',
      currency: TELEGRAM_STARS_PAY_CURRENCY,
      prices: [
        {
          label: `${stars.toLocaleString('en-US')} نجمة تيليجرام`,
          amount: stars,
        },
      ],
    });

    if (!res?.ok) {
      this.pendingStarsInvoices.delete(payload);
      await this.sendMessage(
        chatId,
        '⚠️ تعذر إنشاء فاتورة نجوم تيليجرام حالياً. يرجى المحاولة بعد قليل.',
        [[{ text: '🔙 العودة لبوابة الشحن', callback_data: 'deposit_menu', style: 'primary' }]]
      );
      return false;
    }
    return true;
  }

  private async handlePreCheckoutQuery(query: TelegramPreCheckoutQuery): Promise<void> {
    const parsed = parseStarsTopupPayload(query.invoice_payload);
    const user = db.getUser(query.from.id);

    let ok = true;
    let errorMessage = '';

    if (!this.isStarsTopupEnabled()) {
      ok = false;
      errorMessage = 'الدفع عبر نجوم تيليجرام معطّل مؤقتاً من الإدارة.';
    } else if (this.isMaintenanceActiveForUser(query.from.id)) {
      ok = false;
      errorMessage = 'البوت في وضع الصيانة حالياً. يرجى المحاولة لاحقاً.';
    } else if (user?.is_banned && query.from.id !== ADMIN_ID) {
      ok = false;
      errorMessage = 'عذراً، حسابك محظور من استخدام البوت.';
    } else if (query.currency !== TELEGRAM_STARS_PAY_CURRENCY) {
      ok = false;
      errorMessage = 'عملة الفاتورة غير مدعومة.';
    } else if (!parsed || parsed.userId !== query.from.id || parsed.stars !== query.total_amount) {
      ok = false;
      errorMessage = 'بيانات الفاتورة غير مطابقة أو منتهية. يرجى إنشاء فاتورة جديدة.';
    }

    await this.apiCall('answerPreCheckoutQuery', {
      pre_checkout_query_id: query.id,
      ok,
      ...(ok ? {} : { error_message: errorMessage }),
    });
  }

  private async handleSuccessfulStarsPayment(
    msg: TelegramMessage,
    sp: TelegramSuccessfulPayment
  ): Promise<void> {
    const from = msg.from;
    if (!from) return;
    const chatId = msg.chat.id;

    if (sp.currency !== TELEGRAM_STARS_PAY_CURRENCY) return;
    const chargeId = (sp.telegram_payment_charge_id || '').trim();
    if (!chargeId) return;

    const parsed = parseStarsTopupPayload(sp.invoice_payload);
    if (!parsed || parsed.userId !== from.id || parsed.stars !== sp.total_amount) {
      console.error('[TelegramBot] Rejected mismatched XTR successful_payment payload');
      return;
    }

    const quoted = this.pendingStarsInvoices.get(sp.invoice_payload);
    const rate = quoted?.rate ?? this.getStarsTopupUsdPerStar();
    const creditUsd =
      quoted && quoted.stars === parsed.stars && quoted.userId === from.id
        ? quoted.creditUsd
        : computeUsdForStars(parsed.stars, rate);
    this.pendingStarsInvoices.delete(sp.invoice_payload);

    const result = db.recordApprovedStarsTopup({
      userId: from.id,
      stars: parsed.stars,
      amountUsd: creditUsd,
      chargeId,
      invoicePayload: sp.invoice_payload,
      username: from.username || '',
      firstName: from.first_name || 'مستخدم',
    });

    if (result.alreadyProcessed) {
      return;
    }

    await this.sendMessage(
      chatId,
      '✅ *تم شحن محفظتك بنجاح عبر نجوم تيليجرام!*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `⭐ *النجوم المدفوعة:* \`${parsed.stars.toLocaleString('en-US')} ⭐\`\n` +
        `💰 *المبلغ المضاف:* \`$${result.deposit.amount.toFixed(2)}\`\n` +
        `💳 *رصيدك الجديد:* \`${this.fmtMoney(result.user.balance, result.user)}\`\n` +
        `🧾 *رقم العملية:* \`#${result.deposit.id}\`\n` +
        `🔑 *مرجع تيليجرام:* \`${chargeId}\``,
      [
        [{ text: '🛒 تصفح الخدمات الآن', callback_data: 'main_menu', style: 'success' }],
        [{ text: '👤 ملفي الشخصي', callback_data: 'my_profile', style: 'primary' }],
      ],
      'Markdown'
    );

    if (ADMIN_ID && (this.isTokenConfigured() || this.customTransport)) {
      try {
        const safeName = (result.user.first_name || `مستخدم #${from.id}`).replace(
          /[`*_[\]()]/g,
          ''
        );
        await this.sendMessage(
          ADMIN_ID,
          '⭐ *إيداع تلقائي جديد عبر نجوم تيليجرام (XTR)*\n' +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🧾 *رقم الإيداع:* \`#${result.deposit.id}\`\n` +
            `👤 *العميل:* ${safeName} (\`${from.id}\`)\n` +
            `⭐ *المدفوع:* \`${parsed.stars.toLocaleString('en-US')} ⭐\`\n` +
            `💰 *المضاف للمحفظة:* \`$${result.deposit.amount.toFixed(2)}\`\n` +
            `🔑 *مرجع الدفع:* \`${chargeId}\``,
          undefined,
          'Markdown'
        );
      } catch {
        // Never throw from admin alert
      }
    }
  }
}

export const telegramBot = new TelegramBotBridge();
