import { ADMIN_ID, BOT_TOKEN, CHANNEL_ID, isPlaceholderValue } from './config.ts';
import { db, type OrderRecord, type RequiredChannelRecord, type ServiceApiType } from './db.ts';
import { formatPublicChannelPurchaseMessage } from './purchaseNotification.ts';
import { smsClient } from './services/smsService.ts';
import { smmClient } from './services/smmService.ts';
import {
  cancelHeroSmsOrder,
  replaceHeroSmsOrderNumber,
} from './services/smsOrderActions.ts';
import {
  calculateSmmTotalCost,
  filterHeroApps,
  filterJapServices,
} from '../src/utils/providerCatalog.ts';

export interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

export interface TelegramPhotoSize {
  file_id: string;
}

export interface TelegramMessage {
  message_id: number;
  chat: { id: number };
  from?: TelegramUser;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: { file_id: string; file_name?: string };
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
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export type InlineKeyboard = InlineKeyboardButton[][];

export interface TelegramApiResponse {
  ok: boolean;
  result?: unknown;
  description?: string;
  error_code?: number;
}

export type TelegramTransport = (
  method: string,
  payload: Record<string, unknown>,
  timeoutMs: number
) => Promise<TelegramApiResponse | null>;

type ConversationState =
  | { type: 'deposit_receipt'; methodKey: string }
  | { type: 'order_link'; serviceId: number }
  | { type: 'order_qty'; serviceId: number; targetLink: string }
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
  | { type: 'adm_reward_val' }
  | { type: 'adm_add_channel' }
  | { type: 'herosms_search' }
  | { type: 'jap_search' }
  | { type: 'jap_order_link'; japServiceId: string }
  | { type: 'jap_order_qty'; japServiceId: string; targetLink: string };

const CACHE_TTL_MS = 10 * 60 * 1000;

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
  private channelCache = new Map<number, Map<string, number>>();
  private customTransport: TelegramTransport | null = null;

  setApiTransport(transport: TelegramTransport | null): void {
    this.customTransport = transport;
  }

  clearConversations(): void {
    this.conversations.clear();
    this.pendingNewServices.clear();
    this.channelCache.clear();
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
      return (await res.json()) as TelegramApiResponse;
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

    const res = await this.apiCall('sendMessage', payload);
    // Graceful fallback if Markdown syntax in custom admin text fails to parse
    if (res && !res.ok && parseMode && /can't parse entities/i.test(res.description || '')) {
      delete payload.parse_mode;
      return this.apiCall('sendMessage', payload);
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

    const res = await this.apiCall('editMessageText', payload);
    if (res && !res.ok) {
      const desc = res.description || '';
      if (/message is not modified/i.test(desc)) return res;
      if (parseMode && /can't parse entities/i.test(desc)) {
        delete payload.parse_mode;
        return this.apiCall('editMessageText', payload);
      }
      // Fallback to sending a fresh message if the original message cannot be edited
      return this.sendMessage(chatId, text, keyboard);
    }
    return res;
  }

  private async answerCallback(
    callbackQueryId: string,
    text?: string,
    showAlert = false
  ): Promise<void> {
    const payload: Record<string, unknown> = { callback_query_id: callbackQueryId };
    if (text) payload.text = text;
    if (showAlert) payload.show_alert = true;
    await this.apiCall('answerCallbackQuery', payload);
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
    const message = formatPublicChannelPurchaseMessage({
      orderId: order.id,
      serviceName: order.service_name || `خدمة #${order.service_id}`,
      apiType: order.api_type,
      cost: order.cost,
      quantity: order.quantity,
      status: order.status,
    });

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
      const res = await this.sendMessage(chatId, message);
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
        this.lastError = me?.description || 'فشل التحقق من توكن البوت (getMe).';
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
      this.lastError = err instanceof Error ? err.message : 'تعذر الاتصال بخوادم تيليجرام.';
      console.warn('[TelegramBot] Startup failed; continuing in web mode:', this.lastError);
    }
  }

  private async pollLoop() {
    while (this.running) {
      try {
        const data = await this.apiCall(
          'getUpdates',
          {
            offset: this.offset,
            timeout: 25,
            allowed_updates: ['message', 'callback_query'],
          },
          35000
        );
        if (data?.ok && Array.isArray(data.result)) {
          this.lastError = null;
          for (const upd of data.result as TelegramUpdate[]) {
            this.offset = upd.update_id + 1;
            try {
              await this.handleUpdate(upd);
            } catch (err) {
              console.error('[TelegramBot] Error handling update:', err);
            }
          }
        } else if (data && !data.ok) {
          this.lastError = data.description || 'getUpdates error';
          if (data.error_code === 409) {
            await this.apiCall('deleteWebhook', { drop_pending_updates: false });
          }
          await new Promise((r) => setTimeout(r, 3000));
        }
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : 'Polling network error';
        await new Promise((r) => setTimeout(r, 5000));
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
      { text: `📢 ${c.title || 'القناة الرسمية'}`, url: c.invite_link || 'https://t.me' },
    ]);
    kb.push([{ text: '✅ تحقق من الاشتراك الآن', callback_data: 'check_subscription' }]);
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

  // ==================== Keyboards ====================
  private getMainMenuKeyboard(userId: number): InlineKeyboard {
    const showHero = db.getSetting('show_herosms_section', '1') === '1';
    const showJap = db.getSetting('show_jap_section', '1') === '1';
    const heroLabel = db.getSetting('herosms_section_label', '📱 جميع برمجيات Hero-SMS');
    const japLabel = db.getSetting('jap_section_label', '🚀 جميع خدمات JAP');

    const kb: InlineKeyboard = [
      [{ text: '🛍️ تصفح الأقسام والخدمات', callback_data: 'categories_menu' }],
    ];
    const providerRow: Array<{ text: string; callback_data: string }> = [];
    if (showHero) providerRow.push({ text: heroLabel, callback_data: 'herosms_apps_p_0' });
    if (showJap) providerRow.push({ text: japLabel, callback_data: 'jap_cats_p_0' });
    if (providerRow.length > 0) kb.push(providerRow);

    kb.push(
      [
        { text: '💳 شحن الرصيد', callback_data: 'deposit_menu' },
        { text: '👤 حسابي ومحفظتي', callback_data: 'my_profile' },
      ],
      [
        { text: '📦 طلباتي الأخيرة', callback_data: 'my_orders' },
        { text: '👥 رابط الإحالة والأرباح', callback_data: 'my_referral' },
      ],
      [{ text: '💬 الدعم الفني والاستفسارات', callback_data: 'contact_support' }]
    );
    if (userId === ADMIN_ID) {
      kb.push([{ text: '⚙️ لوحة تحكم الإدارة (Admin)', callback_data: 'admin_dashboard' }]);
    }
    return kb;
  }

  private getAdminDashboardKeyboard(): InlineKeyboard {
    return [
      [
        { text: '📁 إدارة الأقسام', callback_data: 'adm_manage_cats' },
        { text: '🏷️ إدارة الخدمات والأسعار', callback_data: 'adm_manage_services' },
      ],
      [
        { text: '💳 بيانات طرق الدفع', callback_data: 'adm_manage_payments' },
        { text: '📝 نصوص ورسائل البوت', callback_data: 'adm_manage_texts' },
      ],
      [
        { text: '🔍 استعلام وإدارة مستخدم', callback_data: 'adm_start_lookup_user' },
        { text: '💰 تعديل رصيد مستخدم', callback_data: 'adm_start_edit_bal' },
      ],
      [
        { text: '🔌 مزود الأرقام (Hero-SMS)', callback_data: 'adm_herosms_menu' },
        { text: '🚀 مزود السوشيال (JustAnotherPanel)', callback_data: 'adm_jap_menu' },
      ],
      [
        { text: '📢 إذاعة عامة (Broadcast)', callback_data: 'adm_start_broadcast' },
        { text: '🔗 قنوات الاشتراك الإجباري', callback_data: 'adm_manage_channels' },
      ],
      [{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu' }],
    ];
  }

  // ==================== Main Update Dispatcher ====================
  async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.message) {
      await this.handleMessage(update.message);
      return;
    }
    if (update.callback_query) {
      await this.handleCallbackQuery(update.callback_query);
    }
  }

  // ==================== Message Handler ====================
  private async handleMessage(msg: TelegramMessage): Promise<void> {
    const from = msg.from;
    if (!from) return;
    const chatId = msg.chat.id;
    const text = (msg.text || '').trim();

    if (text === '/cancel') {
      const hadConv = this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        hadConv
          ? 'تم إلغاء العملية بنجاح. يمكنك العودة للقائمة الرئيسية عبر /start'
          : 'لا توجد عملية نشطة حالياً. أرسل /start للقائمة الرئيسية.'
      );
      return;
    }

    if (text.startsWith('/start')) {
      this.conversations.delete(from.id);
      const parts = text.split(/\s+/);
      let refId: number | null = null;
      if (parts[1]) {
        const clean = parts[1].replace(/^ref_/, '').replace(/^PLUS-/, '');
        if (/^\d+$/.test(clean)) refId = Number.parseInt(clean, 10);
      }
      await this.showMainMenu(from, chatId, undefined, refId);
      return;
    }

    if (text === '/admin') {
      this.conversations.delete(from.id);
      if (from.id !== ADMIN_ID) {
        await this.sendMessage(chatId, '⛔ ليس لديك صلاحية الوصول لهذه اللوحة.');
        return;
      }
      await this.showAdminDashboard(chatId);
      return;
    }

    // Active multi-step conversation handling
    const state = this.conversations.get(from.id);
    if (!state) return;

    await this.handleConversationStep(msg, from, state);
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
      if (editMessageId) await this.editMessage(chatId, editMessageId, bannedText);
      else await this.sendMessage(chatId, bannedText);
      return;
    }

    const { subscribed, missing } = await this.checkUserSubscriptions(from.id);
    if (!subscribed) {
      const subText = this.getSubscriptionText();
      const subKb = this.getJoinChannelKeyboard(missing);
      if (editMessageId) await this.editMessage(chatId, editMessageId, subText, subKb, 'Markdown');
      else await this.sendMessage(chatId, subText, subKb, 'Markdown');
      return;
    }

    const customWelcome = db.getSetting('welcome_text', '').trim();
    const defaultWelcome =
      `👋 *أهلاً بك يا ${dbUser.first_name} في بوت خدمات نمبر برو!* 🌟\n\n` +
      `🆔 *معرّف حسابك الخاص في البوت (ID):* \`${dbUser.account_id}\`\n` +
      `💰 *رصيدك المتوفر:* \`$${dbUser.balance.toFixed(2)}\`\n\n` +
      'المنصة الأولى المتكاملة لشراء وتفعيل:\n' +
      '• 📱 أرقام واتساب وتليجرام للتفعيل الفوري (SMS OTP)\n' +
      '• ✈️ حسابات تليجرام قديمة وجاهزة (Session / Tdata)\n' +
      '• 🚀 خدمات السوشيال ميديا (متابعين، لايكات، مشاهدات)\n' +
      '• 🎮 شحن شدات الألعاب بأسعار منافسة وتنفيذ فوري\n\n' +
      'اختر من القائمة أدناه للبدء:';

    const welcomeText = customWelcome
      ? customWelcome
          .replaceAll('{name}', dbUser.first_name)
          .replaceAll('{id}', String(dbUser.account_id))
          .replaceAll('{balance}', dbUser.balance.toFixed(2))
          .replaceAll('{tg_id}', String(dbUser.telegram_id))
      : defaultWelcome;

    const kb = this.getMainMenuKeyboard(from.id);
    if (editMessageId) await this.editMessage(chatId, editMessageId, welcomeText, kb, 'Markdown');
    else await this.sendMessage(chatId, welcomeText, kb, 'Markdown');
  }

  private async showAdminDashboard(chatId: number, editMessageId?: number): Promise<void> {
    const stats = db.getTotalStats();
    const text =
      '⚙️ *لوحة تحكم الإدارة العليا (Admin Dashboard):*\n' +
      '━━━━━━━━━━━━━━━━━━\n' +
      `👥 *إجمالي المستخدمين:* \`${stats.total_users}\` مستخدم\n` +
      `📦 *إجمالي الطلبات:* \`${stats.total_orders}\` طلب\n` +
      `💵 *حجم مبيعات الخدمات:* \`$${stats.orders_volume.toFixed(2)}\`\n` +
      `💳 *طلبات الشحن المقبولة:* \`${stats.approved_deposits}\` طلب\n` +
      `💰 *إجمالي مبالغ الإيداعات:* \`$${stats.deposits_volume.toFixed(2)}\`\n` +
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

    // Subscription verification button
    if (data === 'check_subscription') {
      const { subscribed, missing } = await this.checkUserSubscriptions(from.id, true);
      if (subscribed) {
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

    if (user.is_banned && from.id !== ADMIN_ID) {
      await this.answerCallback(cq.id, '⛔ حسابك محظور من استخدام البوت.', true);
      return;
    }

    // ---- User Navigation ----
    if (data === 'main_menu') {
      this.conversations.delete(from.id);
      await this.answerCallback(cq.id);
      await this.showMainMenu(from, chatId, msgId);
      return;
    }

    if (data === 'my_profile') {
      await this.answerCallback(cq.id);
      const refStats = db.getReferralStats(from.id);
      const text =
        '👤 *ملف الحساب والمحفظة:*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🆔 *معرّف حسابك في البوت (ID):* \`${user.account_id}\`\n` +
        `🆔 *معرّف تيليجرام:* \`${user.telegram_id}\`\n` +
        `👤 *الاسم:* ${user.first_name}\n` +
        `💵 *الرصيد المتاح:* \`$${user.balance.toFixed(2)}\`\n` +
        `👥 *عدد الإحالات الناجحة:* \`${refStats.count}\` مستخدم\n` +
        `🎁 *أرباح الإحالات:* \`$${refStats.earnings.toFixed(2)}\`\n` +
        `📅 *تاريخ الانضمام:* \`${user.created_at.slice(0, 10)}\`\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `💡 يمكنك مشاركة معرف حسابك \`${user.account_id}\` مع الإدارة عند شحن الرصيد يدوياً.`;

      await this.editMessage(
        chatId,
        msgId,
        text,
        [
          [{ text: '💳 شحن رصيد الآن', callback_data: 'deposit_menu' }],
          [{ text: '📦 سجل طلباتي', callback_data: 'my_orders' }],
          [{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu' }],
        ],
        'Markdown'
      );
      return;
    }

    if (data === 'my_referral') {
      await this.answerCallback(cq.id);
      const refLink = `https://t.me/${this.botUsername}?start=ref_${user.telegram_id}`;
      const refStats = db.getReferralStats(user.telegram_id);
      const rewardVal = db.getReferralReward();
      const customRef = db.getSetting('referral_text', '').trim();
      const text = customRef
        ? customRef
            .replaceAll('{reward}', rewardVal.toFixed(2))
            .replaceAll('{link}', refLink)
            .replaceAll('{count}', String(refStats.count))
            .replaceAll('{earnings}', refStats.earnings.toFixed(2))
        : `👥 *نظام الإحالة ومكافآت الأصدقاء:*\n━━━━━━━━━━━━━━━━━━\nاحصل على *$${rewardVal.toFixed(2)}* رصيد مجاني عن كل صديق ينضم عبر رابطك!\n\n🔗 *رابط الدعوة:*\n\`${refLink}\`\n\n📊 المدعوون: \`${refStats.count}\` | الأرباح: \`$${refStats.earnings.toFixed(2)}\``;

      const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(refLink)}&text=${encodeURIComponent('افضل بوت لشحن الالعاب والارقام الوهمية والسوشيال ميديا 🎁')}`;
      await this.editMessage(
        chatId,
        msgId,
        text,
        [
          [{ text: '📲 مشاركة الرابط مع الأصدقاء', url: shareUrl }],
          [{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu' }],
        ],
        'Markdown'
      );
      return;
    }

    if (data === 'my_orders') {
      await this.answerCallback(cq.id);
      const orders = db.getUserOrders(user.telegram_id, 5);
      let text: string;
      if (orders.length === 0) {
        text =
          '📦 *سجل طلباتك:*\n\nليس لديك أي طلبات سابقة حتى الآن. يمكنك تصفح الخدمات والطلب فوراً!';
      } else {
        const statusMap: Record<string, string> = {
          pending: '⏳ قيد الانتظار',
          processing: '⚙️ قيد التنفيذ',
          completed: '✅ مكتمل',
          cancelled: '❌ ملغي ومسترد',
        };
        text = '📦 *آخر طلباتك المسجلة:*\n━━━━━━━━━━━━━━━━━━\n';
        for (const o of orders) {
          text +=
            `🔹 *طلب #${o.id}* | ${o.service_name}\n` +
            `• الكمية: \`${o.quantity}\` | التكلفة: \`$${o.cost.toFixed(2)}\`\n` +
            `• الحالة: ${statusMap[o.status] || o.status}\n` +
            `• الرابط/الهدف: \`${o.target_link}\`\n\n`;
        }
      }
      await this.editMessage(
        chatId,
        msgId,
        text,
        [
          [{ text: '🛍️ طلب خدمة جديدة', callback_data: 'categories_menu' }],
          [{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu' }],
        ],
        'Markdown'
      );
      return;
    }

    if (data === 'contact_support') {
      await this.answerCallback(cq.id);
      const customSupport = db.getSetting('support_text', '').trim();
      const text = customSupport
        ? customSupport.replaceAll('{admin_id}', String(ADMIN_ID))
        : `💬 *الدعم الفني وخدمة العملاء:*\n━━━━━━━━━━━━━━━━━━\nفريق الدعم متواجد لخدمتك على مدار الساعة.\n🆔 معرف الأدمن: \`${ADMIN_ID}\``;

      await this.editMessage(
        chatId,
        msgId,
        text,
        [
          [{ text: '💬 مراسلة المشرف الآن', url: `tg://user?id=${ADMIN_ID}` }],
          [{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu' }],
        ],
        'Markdown'
      );
      return;
    }

    // ---- Deposit Menu & Methods ----
    if (data === 'deposit_menu') {
      await this.answerCallback(cq.id);
      const text = db.getSetting(
        'deposit_text',
        '💳 *بوابة شحن الرصيد:*\nاختر طريقة الدفع المناسبة لك لإظهار بيانات التحويل:'
      );
      const methods = db.getPaymentMethods();
      const kb: InlineKeyboard = Object.entries(methods).map(([k, v]) => [
        { text: `💵 ${v.title}`, callback_data: `dep_method_${k}` },
      ]);
      kb.push([{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu' }]);
      await this.editMessage(chatId, msgId, text, kb, 'Markdown');
      return;
    }

    if (data.startsWith('dep_method_')) {
      await this.answerCallback(cq.id);
      const key = data.replace('dep_method_', '');
      const method = db.getPaymentMethods()[key];
      if (!method) {
        await this.editMessage(chatId, msgId, 'طريقة دفع غير صالحة.');
        return;
      }
      const text =
        `💳 *بيانات التحويل عبر: ${method.title}*\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `${method.details}\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        '📝 *خطوات تأكيد الإيداع:*\n' +
        '1. قم بالتحويل إلى الحساب أعلاه.\n' +
        '2. قم بالتقاط صورة (Screenshot) لإشعار التحويل.\n' +
        '3. اضغط على زر «إرسال إشعار التحويل» أدناه ثم أرسل الصورة هنا.';

      await this.editMessage(
        chatId,
        msgId,
        text,
        [
          [{ text: '📸 إرسال إشعار التحويل الآن', callback_data: `start_submit_receipt_${key}` }],
          [{ text: '🔙 اختيار طريقة دفع أخرى', callback_data: 'deposit_menu' }],
        ],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('start_submit_receipt_')) {
      await this.answerCallback(cq.id);
      const methodKey = data.replace('start_submit_receipt_', '');
      this.conversations.set(from.id, { type: 'deposit_receipt', methodKey });
      await this.sendMessage(
        chatId,
        '📸 *يرجى الآن إرسال صورة الإيصال (Screenshot):*\n\n' +
          'يمكنك كتابة المبلغ المحول في وصف الصورة (Caption) أو إرسال الصورة مباشرة وسيقوم المشرف بمطابقتها وإيداع الرصيد فوراً.\n\n' +
          '⚠️ لإلغاء العملية في أي وقت أرسل /cancel',
        undefined,
        'Markdown'
      );
      return;
    }

    // ---- Categories & Services ----
    if (data === 'categories_menu') {
      await this.answerCallback(cq.id);
      const categories = db.getCategories();
      const showHero = db.getSetting('show_herosms_section', '1') === '1';
      const showJap = db.getSetting('show_jap_section', '1') === '1';
      const heroLabel = db.getSetting('herosms_section_label', '📱 جميع برمجيات Hero-SMS');
      const japLabel = db.getSetting('jap_section_label', '🚀 جميع خدمات JAP');
      const menuHeader = db.getSetting(
        'categories_menu_text',
        '🛍️ *الأقسام والخدمات المتوفرة:*\n━━━━━━━━━━━━━━━━━━\nاختر القسم أو المزود المباشر أدناه لاستعراض الخدمات والأسعار:'
      );

      const kb: InlineKeyboard = [];
      const providerRow: Array<{ text: string; callback_data: string }> = [];
      if (showHero) providerRow.push({ text: heroLabel, callback_data: 'herosms_apps_p_0' });
      if (showJap) providerRow.push({ text: japLabel, callback_data: 'jap_cats_p_0' });
      if (providerRow.length > 0) kb.push(providerRow);

      kb.push(
        ...categories.map((c) => [{ text: `${c.icon} ${c.name}`, callback_data: `cat_${c.id}` }]),
        [{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu' }]
      );

      const emptyNote =
        categories.length === 0 && !showHero && !showJap
          ? '\n\n⚠️ لا توجد أقسام ظاهرة حالياً.'
          : '';
      await this.editMessage(chatId, msgId, `${menuHeader}${emptyNote}`, kb, 'Markdown');
      return;
    }

    // ---- LIVE HERO-SMS ALL APPS & COUNTRIES ----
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
      await this.sendMessage(
        chatId,
        '🔍 *البحث في جميع برمجيات Hero-SMS:*\nأرسل اسم البرنامج بالعربي أو الإنجليزي (مثلاً: واتساب، تليجرام، OpenAI، Uber، PayPal)\n\nللإلغاء أرسل /cancel',
        undefined,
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

    // ---- LIVE JUSTANOTHERPANEL ALL CATEGORIES & SERVICES ----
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
      await this.sendMessage(
        chatId,
        '🔍 *البحث في جميع خدمات JustAnotherPanel:*\nأرسل كلمة البحث أو رقم الخدمة (مثلاً: Instagram Followers أو TikTok Views أو 1234)\n\nللإلغاء أرسل /cancel',
        undefined,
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
        await this.sendMessage(chatId, '⚠️ تعذر العثور على هذه الخدمة في JustAnotherPanel.');
        return;
      }
      this.conversations.set(from.id, { type: 'jap_order_link', japServiceId: svc.service });
      await this.sendMessage(
        chatId,
        `🚀 *طلب خدمة JAP #${svc.service}*\n` +
          `🏷️ ${svc.name}\n` +
          `💵 السعر لكل 1000: \`$${svc.sellRate.toFixed(2)}\`\n` +
          `📊 الحد: من \`${svc.min}\` إلى \`${svc.max}\`\n\n` +
          '🎯 *أرسل الآن الرابط أو المعرف المستهدف:*\n⚠️ للإلغاء أرسل /cancel',
        undefined,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('check_smm_')) {
      await this.answerCallback(cq.id);
      const orderId = Number.parseInt(data.replace('check_smm_', ''), 10);
      const order = db.getOrderById(orderId);
      if (!order || !order.external_order_id) {
        await this.sendMessage(chatId, '⚠️ هذا الطلب غير مرتبط بـ JustAnotherPanel.');
        return;
      }
      const statusRes = await smmClient.getOrderStatus(order.external_order_id);
      if (!statusRes.ok) {
        await this.sendMessage(chatId, `⚠️ ${statusRes.error || 'تعذر فحص حالة الطلب.'}`);
        return;
      }
      const remote = (statusRes.status || '').toLowerCase();
      if (remote.includes('complete')) db.updateOrderStatus(order.id, 'completed');
      else if (remote.includes('cancel')) db.updateOrderStatus(order.id, 'cancelled');
      await this.sendMessage(
        chatId,
        `🔄 *تحديث حالة طلب JAP #${order.external_order_id}:*\n` +
          `📌 الحالة: \`${statusRes.status || 'غير معروفة'}\`\n` +
          `📉 المتبقي: \`${statusRes.remains ?? '-'}\`\n` +
          `🎯 عدد البداية: \`${statusRes.startCount ?? '-'}\``,
        undefined,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('cat_')) {
      const catId = Number.parseInt(data.replace('cat_', ''), 10);
      const cat = db.getCategoryById(catId);
      if (!cat || !cat.is_active) {
        await this.answerCallback(cq.id, '⚠️ هذا القسم مخفي أو غير متاح حالياً.', true);
        return;
      }
      await this.answerCallback(cq.id);
      const services = db.getServicesByCategory(catId);
      const kb: InlineKeyboard = services.map((s) => [
        { text: `${s.name} — $${s.price.toFixed(2)}`, callback_data: `svc_${s.id}` },
      ]);
      kb.push([{ text: '🔙 العودة للأقسام', callback_data: 'categories_menu' }]);
      const introText = cat.description || 'اختر الخدمة المطلوبة لعرض التفاصيل وتأكيد الطلب:';
      const emptyNote =
        services.length === 0 ? '\n\n⚠️ لا توجد خدمات ظاهرة في هذا القسم حالياً.' : '';
      await this.editMessage(
        chatId,
        msgId,
        `📂 *قسم: ${cat.icon} ${cat.name}*\n━━━━━━━━━━━━━━━━━━\n${introText}${emptyNote}`,
        kb,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('svc_')) {
      const svcId = Number.parseInt(data.replace('svc_', ''), 10);
      const svc = db.getServiceById(svcId);
      const parentCat = svc ? db.getCategoryById(svc.category_id) : null;
      if (!svc || !svc.is_active || !parentCat || !parentCat.is_active) {
        await this.answerCallback(cq.id, '⚠️ هذه الخدمة مخفية أو غير متوفرة حالياً.', true);
        return;
      }
      await this.answerCallback(cq.id);
      let text =
        `🏷️ *الخدمة:* ${svc.name}\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `📝 *الوصف:* ${svc.description || 'تنفيذ تلقائي وسريع'}\n` +
        `💰 *السعر:* \`$${svc.price.toFixed(2)}\`\n` +
        `📊 *الحد الأدنى / الأقصى:* \`${svc.min_amount}\` — \`${svc.max_amount}\`\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `💵 *رصيدك الحالي:* \`$${user.balance.toFixed(2)}\`\n\n`;

      const kb: InlineKeyboard = [];
      if (user.balance < svc.price) {
        text += '⚠️ *تنبيه:* رصيدك الحالي أقل من سعر هذه الخدمة. يرجى شحن الرصيد أولاً.';
        kb.push([{ text: '💳 شحن الرصيد الآن', callback_data: 'deposit_menu' }]);
      } else {
        text += 'اضغط على «تأكيد وطلب الخدمة» للمتابعة.';
        kb.push([{ text: '⚡ تأكيد وطلب الخدمة الآن', callback_data: `order_start_${svc.id}` }]);
      }
      kb.push([{ text: '🔙 العودة للخدمات', callback_data: `cat_${svc.category_id}` }]);
      await this.editMessage(chatId, msgId, text, kb, 'Markdown');
      return;
    }

    if (data.startsWith('order_start_')) {
      await this.answerCallback(cq.id);
      const svcId = Number.parseInt(data.replace('order_start_', ''), 10);
      const svc = db.getServiceById(svcId);
      const parentCat = svc ? db.getCategoryById(svc.category_id) : null;
      if (!svc || !svc.is_active || !parentCat || !parentCat.is_active) {
        await this.sendMessage(chatId, '⚠️ هذه الخدمة مخفية أو غير موجودة حالياً.');
        return;
      }
      if (user.balance < svc.price) {
        await this.sendMessage(chatId, '⚠️ عذراً، رصيدك غير كافٍ. يرجى شحن الرصيد أولاً.');
        return;
      }

      if (svc.api_type === 'sms') {
        if (!smsClient.isConfigured()) {
          await this.sendMessage(
            chatId,
            '⚠️ مزود خدمة الأرقام (Hero-SMS) قيد التجهيز من قبل الإدارة حالياً.\nيرجى التواصل مع الدعم الفني أو المحاولة لاحقاً.'
          );
          return;
        }
        const lower = svc.name.toLowerCase();
        const smsCode = svc.name.includes('تليجرام') || lower.includes('telegram') ? 'tg' : 'wa';
        let countryCode = '0';
        if (svc.name.includes('أمريكي') || lower.includes('usa')) countryCode = '187';
        else if (svc.name.includes('بريطاني') || lower.includes('uk')) countryCode = '16';

        const numberRes = await smsClient.getNumberDetailed(smsCode, countryCode);
        if (!numberRes.ok || !numberRes.data) {
          await this.sendMessage(
            chatId,
            `⚠️ ${numberRes.error || 'لا تتوفر أرقام شاغرة لهذه الدولة حالياً في Hero-SMS.'}\nلم يتم خصم أي رصيد من حسابك.`
          );
          return;
        }
        const numberData = numberRes.data;

        const order = db.createOrder({
          userId: user.telegram_id,
          serviceId: svc.id,
          targetLink: `+${numberData.phone} (Act: ${numberData.id})`,
          quantity: 1,
          cost: svc.price,
          activationId: numberData.id,
          phoneNumber: `+${numberData.phone}`,
          smsServiceCode: smsCode,
          smsCountryId: countryCode,
        });
        if (!order) {
          await this.sendMessage(chatId, '⚠️ فشل تنفيذ الطلب بسبب عدم كفاية الرصيد.');
          return;
        }

        await this.notifyPublicChannelOfPurchase(order);
        const remBal = db.getUser(user.telegram_id)?.balance ?? 0;

        await this.sendMessage(
          chatId,
          '📱 *تم استخراج الرقم بنجاح من Hero-SMS!*\n' +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
            `📞 *الرقم:* \`+${numberData.phone}\`\n` +
            `🏷️ *الخدمة:* ${svc.name}\n` +
            `💰 *المبلغ المخصوم:* \`$${svc.price.toFixed(2)}\` (المتبقي: \`$${remBal.toFixed(2)}\`)\n` +
            '⏱️ *مهلة الاستلام:* 20 دقيقة\n' +
            '━━━━━━━━━━━━━━━━━━\n' +
            '⏳ *كود التفعيل (SMS):* `بانتظار وصول الكود...`\n' +
            '💡 إذا لم يصل الكود يمكنك استبدال الرقم برقم جديد فوراً أو إلغاء الشراء واسترداد رصيدك.',
          [
            [{ text: '📩 تحديث واستلام الكود (SMS)', callback_data: `chk_sms_${numberData.id}_${order.id}` }],
            [{ text: '🔄 استبدال الرقم برقم جديد فوراً', callback_data: `swap_sms_${order.id}` }],
            [{ text: '❌ إلغاء الشراء واسترداد الرصيد', callback_data: `cncl_sms_${numberData.id}_${order.id}` }],
          ],
          'Markdown'
        );
        return;
      }

      this.conversations.set(from.id, { type: 'order_link', serviceId: svc.id });
      await this.sendMessage(
        chatId,
        `📝 *إتمام طلب: ${svc.name}*\n━━━━━━━━━━━━━━━━━━\nأرسل الآن *الرابط* أو *المعرف* أو *الـ ID* المستهدف لتنفيذ الخدمة عليه:\n\n⚠️ لإلغاء الطلب أرسل /cancel`,
        undefined,
        'Markdown'
      );
      return;
    }

    // ---- SMS OTP Check, Instant Replace & Cancel ----
    if (data.startsWith('chk_sms_') || data.startsWith('check_sms_')) {
      const raw = data.replace(/^chk_sms_/, '').replace(/^check_sms_/, '');
      const parts = raw.split('_');
      const orderId = Number.parseInt(parts[1] || '0', 10);
      const order = orderId ? db.getOrderById(orderId) : null;
      const activationId = order?.activation_id || parts[0];

      if (order?.sms_code) {
        await this.answerCallback(cq.id, `🎉 الكود: ${order.sms_code}`, true);
        return;
      }
      if (order?.status === 'cancelled') {
        await this.answerCallback(cq.id, '⚠️ تم إلغاء هذا الطلب مسبقاً.', true);
        return;
      }

      const res = await smsClient.getStatusAndCode(activationId);
      if (res.status === 'ok' && res.code) {
        await smsClient.setStatus(activationId, 6);
        db.completeSmsOrder(orderId, res.code);
        await this.answerCallback(cq.id, '🎉 وصل كود التفعيل!');
        await this.sendMessage(
          chatId,
          `🎉 *وصل كود التفعيل بنجاح!*\n━━━━━━━━━━━━━━━━━━\n📞 *الرقم:* \`${order?.phone_number || '-'}\`\n🔢 *الكود:* \`${res.code}\`\n🔢 *رقم الطلب:* \`#${orderId}\``,
          undefined,
          'Markdown'
        );
      } else if (res.status === 'cancelled') {
        await this.answerCallback(cq.id, '⚠️ تم إلغاء هذا الرقم مسبقاً.', true);
      } else {
        await this.answerCallback(
          cq.id,
          '⏳ لم يصل الكود بعد! يمكنك الانتظار أو الضغط على «استبدال الرقم برقم جديد فوراً».',
          true
        );
      }
      return;
    }

    if (data.startsWith('swap_sms_')) {
      const orderId = Number.parseInt(data.replace('swap_sms_', ''), 10);
      const result = await replaceHeroSmsOrderNumber(orderId);

      if (result.status === 'replaced' && result.order && result.newActivationId && result.newPhone) {
        await this.answerCallback(cq.id, '🔄 تم إلغاء الرقم القديم وحجز رقم جديد فوراً!');
        await this.editMessage(
          chatId,
          msgId,
          '🔄 *تم استبدال الرقم بنجاح من Hero-SMS!*\n' +
            '━━━━━━━━━━━━━━━━━━\n' +
            `🔢 *رقم الطلب:* \`#${result.order.id}\`\n` +
            `🚫 *الرقم السابق (ملغي):* ~\`${result.oldPhone || '-'}\`~\n` +
            `📞 *الرقم الجديد:* \`${result.newPhone}\`\n` +
            `🏷️ *الخدمة:* ${result.order.service_name || 'رقم تفعيل'}\n` +
            '💰 *تكلفة الاستبدال:* `$0.00` (بدون خصم إضافي)\n' +
            '━━━━━━━━━━━━━━━━━━\n' +
            '⏳ *كود التفعيل (SMS):* `بانتظار وصول الكود للرقم الجديد...`',
          [
            [{ text: '📩 تحديث واستلام الكود (SMS)', callback_data: `chk_sms_${result.newActivationId}_${result.order.id}` }],
            [{ text: '🔄 استبدال الرقم برقم جديد فوراً', callback_data: `swap_sms_${result.order.id}` }],
            [{ text: '❌ إلغاء الشراء واسترداد الرصيد', callback_data: `cncl_sms_${result.newActivationId}_${result.order.id}` }],
          ],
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
        await this.answerCallback(cq.id, '💰 تم إلغاء الرقم القديم واسترداد كامل رصيدك!', true);
        await this.editMessage(
          chatId,
          msgId,
          `⚠️ *تم إلغاء الرقم القديم واسترداد الرصيد (#${orderId})*\n━━━━━━━━━━━━━━━━━━\n${result.error || 'لا تتوفر أرقام بديلة حالياً.'}\n\n💰 *المبلغ المسترد:* \`$${(result.refundedAmount ?? 0).toFixed(2)}\`\n💵 *رصيدك الحالي:* \`$${(result.newBalance ?? 0).toFixed(2)}\``,
          [[{ text: '📱 تصفح برمجيات Hero-SMS', callback_data: 'herosms_apps_p_0' }]],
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
      const parts = raw.split('_');
      const orderId = Number.parseInt(parts[1] || '0', 10);
      const result = await cancelHeroSmsOrder(orderId);

      if (result.status === 'cancelled') {
        await this.answerCallback(cq.id, '✅ تم إلغاء الرقم واسترداد الرصيد بنجاح!', true);
        await this.editMessage(
          chatId,
          msgId,
          `❌ *تم إلغاء طلب الرقم #${orderId} من Hero-SMS بنجاح!*\n\n💰 *المبلغ المسترد:* \`$${(result.refundedAmount ?? 0).toFixed(2)}\`\n💵 *رصيدك الحالي:* \`$${(result.newBalance ?? 0).toFixed(2)}\``,
          [[{ text: '📱 شراء رقم جديد', callback_data: 'herosms_apps_p_0' }]],
          'Markdown'
        );
        return;
      }

      if (result.status === 'code_already_arrived' && result.code) {
        await this.answerCallback(cq.id, `🎉 وصل الكود: ${result.code}`, true);
        await this.sendMessage(
          chatId,
          `🎉 *وصل كود التفعيل بالفعل!*\n🔢 *الكود:* \`${result.code}\`\n🔢 *رقم الطلب:* \`#${orderId}\``,
          undefined,
          'Markdown'
        );
        return;
      }

      await this.answerCallback(
        cq.id,
        `⚠️ ${result.error || 'تعذر إلغاء الرقم حالياً.'}`,
        true
      );
      return;
    }

    // ==================== Admin Callbacks ====================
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
      await this.apiCall('editMessageCaption', {
        chat_id: chatId,
        message_id: msgId,
        caption: `${cq.message?.caption || ''}\n\n✅ تمت الموافقة وإيداع $${dep.amount.toFixed(2)} بنجاح!`,
      });
      await this.sendMessage(
        dep.user_id,
        `🎉 *مبروك! تم تأكيد إيداع رصيدك بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم الطلب:* \`#${depId}\`\n💰 *المبلغ المضاف:* \`$${dep.amount.toFixed(2)}\`\n💵 *رصيدك الحالي:* \`$${newBal.toFixed(2)}\``,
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

    if (data === 'adm_manage_cats') {
      await this.answerCallback(cq.id);
      await this.showManageCategories(chatId, msgId);
      return;
    }

    if (data === 'adm_edit_cats_menu_text') {
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_cats_menu_text' });
      const current = db.getSetting('categories_menu_text', '');
      await this.sendMessage(
        chatId,
        `📝 *تعديل نص قائمة الأقسام الرئيسية:*\n\nالنص الحالي:\n${current}\n\nأرسل النص الجديد الآن (أو /cancel للإلغاء):`,
        undefined,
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
      await this.sendMessage(
        chatId,
        `✏️ *تعديل اسم زر القسم:*\nالاسم الحالي: ${db.getSetting(key, '')}\n\nأرسل الاسم الجديد للزر الآن (أو /cancel للإلغاء):`,
        undefined,
        'Markdown'
      );
      return;
    }

    if (data === 'adm_edit_psec_text_herosms' || data === 'adm_edit_psec_text_jap') {
      await this.answerCallback(cq.id);
      const sec = data === 'adm_edit_psec_text_herosms' ? 'herosms' : 'jap';
      const key = sec === 'herosms' ? 'herosms_section_text' : 'jap_section_text';
      this.conversations.set(from.id, { type: 'adm_edit_psec_text', section: sec });
      await this.sendMessage(
        chatId,
        `📝 *تعديل النص المكتوب داخل القسم:*\n\nالنص الحالي:\n${db.getSetting(key, '')}\n\nأرسل النص الجديد الآن (أو /cancel للإلغاء):`,
        undefined,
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
      await this.sendMessage(
        chatId,
        `✏️ *تعديل اسم وأيقونة القسم:*\nالاسم الحالي: ${cat.icon} ${cat.name}\n\nأرسل الاسم الجديد مع الأيقونة (مثال: \`💎 اشتراكات VIP\`) أو /cancel للإلغاء:`,
        undefined,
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
      await this.sendMessage(
        chatId,
        `📝 *تعديل النص المكتوب داخل قسم (${cat.icon} ${cat.name}):*\n\nالنص الحالي:\n${cat.description}\n\nأرسل النص الجديد الآن (أو /cancel للإلغاء):`,
        undefined,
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
      await this.sendMessage(
        chatId,
        '➕ أرسل اسم القسم الجديد مع الأيقونة (مثال: `💎 اشتراكات بريميوم`)\n\n⚠️ للإلغاء أرسل /cancel',
        undefined,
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
      await this.sendMessage(
        chatId,
        `✏️ *تعديل اسم الخدمة:*\nالاسم الحالي: ${svc.name}\n\nأرسل الاسم الجديد للخدمة (أو /cancel للإلغاء):`,
        undefined,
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
      await this.sendMessage(
        chatId,
        `📝 *تعديل النص/الوصف المكتوب للخدمة:*\n${svc.name}\n\nالنص الحالي:\n${svc.description}\n\nأرسل النص الجديد الآن (أو /cancel للإلغاء):`,
        undefined,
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
      await this.sendMessage(
        chatId,
        `💵 تعديل سعر: ${svc.name}\nالسعر الحالي: $${svc.price.toFixed(2)}\nأرسل السعر الجديد بالدولار (أو /cancel للإلغاء):`
      );
      return;
    }

    if (data === 'adm_start_add_svc') {
      await this.answerCallback(cq.id);
      const cats = db.getAllCategoriesAdmin();
      if (cats.length === 0) {
        await this.sendMessage(chatId, '⚠️ لا توجد أقسام حالياً. أضف قسماً أولاً.');
        return;
      }
      const kb: InlineKeyboard = [
        ...cats.map((c) => [
          {
            text: `${c.is_active ? '🟢' : '🔴'} ${c.icon} ${c.name}`,
            callback_data: `adm_addsvc_cat_${c.id}`,
          },
        ]),
        [{ text: '🔙 العودة لإدارة الخدمات', callback_data: 'adm_manage_services' }],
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
      await this.sendMessage(
        chatId,
        `➕ *إضافة خدمة في قسم (${cat.icon} ${cat.name}) — خطوة 2 من 4:*\n\n✏️ أرسل الآن *اسم الخدمة* الجديدة:\n(للإلغاء أرسل /cancel)`,
        undefined,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_addsvc_type_')) {
      await this.answerCallback(cq.id);
      const apiTypeRaw = data.replace('adm_addsvc_type_', '');
      const draft = this.pendingNewServices.get(from.id);
      if (!draft) {
        await this.sendMessage(chatId, '⚠️ انتهت جلسة إضافة الخدمة. اضغط إضافة خدمة جديدة للبدء مجدداً.');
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
        `✅ *تمت إضافة الخدمة الجديدة بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 رقم الخدمة: \`#${id}\`\n🏷️ الاسم: *${draft.name}*\n💰 السعر: \`$${draft.price.toFixed(2)}\`\n⚙️ النوع: \`${apiType}\``,
        [
          [{ text: '⚙️ فتح إعدادات الخدمة', callback_data: `adm_svc_opts_${id}` }],
          [{ text: '🏷️ العودة لكل الخدمات', callback_data: 'adm_manage_services' }],
        ],
        'Markdown'
      );
      return;
    }

    // ---- Admin Control Over ALL Hero-SMS Services (Rename / Custom Price / Cancel-Disable) ----
    if (data.startsWith('adm_ctrl_herosms_p_')) {
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(data.replace('adm_ctrl_herosms_p_', ''), 10) || 0);
      await this.showAdminHeroSmsControlPage(chatId, msgId, page, '');
      return;
    }

    if (data === 'adm_search_herosms_ctrl') {
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_hero_search_ctrl' });
      await this.sendMessage(
        chatId,
        '🔍 *البحث في برمجيات Hero-SMS للتحكم بها:*\nأرسل اسم البرنامج أو رمزه (مثلاً: واتساب أو wa أو تليجرام أو tg أو openai)\n\nللإلغاء أرسل /cancel',
        undefined,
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
      await this.sendMessage(
        chatId,
        `✏️ *تعديل اسم برنامج Hero-SMS (\`${code}\`):*\nأرسل الاسم الجديد الذي سيظهر للمستخدمين (أو /cancel للإلغاء):`,
        undefined,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_hero_price_')) {
      await this.answerCallback(cq.id);
      const code = data.replace('adm_hero_price_', '').trim();
      this.conversations.set(from.id, { type: 'adm_hero_price', code });
      await this.sendMessage(
        chatId,
        `💵 *تحديد سعر مخصص لبرنامج Hero-SMS (\`${code}\`):*\nأرسل السعر الثابت بالدولار (مثلاً: \`0.85\`) أو /cancel للإلغاء:`,
        undefined,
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

    // ---- Admin Control Over ALL JustAnotherPanel Services (Rename / Custom Price / Cancel-Disable) ----
    if (data.startsWith('adm_ctrl_jap_p_')) {
      await this.answerCallback(cq.id);
      const page = Math.max(0, Number.parseInt(data.replace('adm_ctrl_jap_p_', ''), 10) || 0);
      await this.showAdminJapControlPage(chatId, msgId, page, '');
      return;
    }

    if (data === 'adm_search_jap_ctrl') {
      await this.answerCallback(cq.id);
      this.conversations.set(from.id, { type: 'adm_jap_search_ctrl' });
      await this.sendMessage(
        chatId,
        '🔍 *البحث في خدمات JustAnotherPanel للتحكم بها:*\nأرسل رقم الخدمة أو اسمها (مثلاً: Instagram أو TikTok أو 1234)\n\nللإلغاء أرسل /cancel',
        undefined,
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
      await this.sendMessage(
        chatId,
        `✏️ *تعديل اسم خدمة JAP (#${serviceId}):*\nأرسل الاسم الجديد الذي سيظهر للمستخدمين (أو /cancel للإلغاء):`,
        undefined,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_jap_price_')) {
      await this.answerCallback(cq.id);
      const serviceId = data.replace('adm_jap_price_', '').trim();
      this.conversations.set(from.id, { type: 'adm_jap_price', serviceId });
      await this.sendMessage(
        chatId,
        `💵 *تعديل سعر خدمة JAP (#${serviceId}) لكل 1000:*\nأرسل السعر الجديد بالدولار (مثلاً: \`1.50\`) أو /cancel للإلغاء:`,
        undefined,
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
        { text: `✏️ تعديل: ${v.title}`, callback_data: `adm_edit_pm_${k}` },
      ]);
      kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }]);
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
      await this.sendMessage(
        chatId,
        `✏️ تعديل بيانات: ${pm.title}\nالبيانات الحالية:\n${pm.details}\n\nأرسل البيانات الجديدة بالكامل (أو /cancel للإلغاء):`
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
          [{ text: '👋 الرسالة الترحيبية (/start)', callback_data: 'adm_start_edit_welcome' }],
          [{ text: '📢 رسالة الاشتراك الإجباري', callback_data: 'adm_start_edit_sub_text' }],
          [{ text: '🔗 إدارة قنوات ومجموعات الاشتراك', callback_data: 'adm_manage_channels' }],
          [{ text: '💳 رسالة شحن الرصيد', callback_data: 'adm_start_edit_dep_text' }],
          [{ text: '💬 رسالة الدعم الفني', callback_data: 'adm_start_edit_sup_text' }],
          [{ text: '👥 رسالة الإحالة', callback_data: 'adm_start_edit_ref_text' }],
          [{ text: '🎁 تعديل قيمة مكافأة الإحالة ($)', callback_data: 'adm_start_edit_reward' }],
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }],
        ],
        'Markdown'
      );
      return;
    }

    const textPromptMap: Record<string, { state: ConversationState; prompt: string }> = {
      adm_start_edit_welcome: {
        state: { type: 'adm_welcome_text' },
        prompt: 'أرسل نص الرسالة الترحيبية الجديدة (المتغيرات: {name}, {id}, {balance}, {tg_id}) أو /cancel:',
      },
      adm_start_edit_sub_text: {
        state: { type: 'adm_sub_text' },
        prompt: 'أرسل نص رسالة الاشتراك الإجباري الجديد أو /cancel:',
      },
      adm_start_edit_dep_text: {
        state: { type: 'adm_dep_text' },
        prompt: 'أرسل نص تعليمات شحن الرصيد الجديد أو /cancel:',
      },
      adm_start_edit_sup_text: {
        state: { type: 'adm_sup_text' },
        prompt: 'أرسل نص الدعم الفني الجديد (يمكن استخدام {admin_id}) أو /cancel:',
      },
      adm_start_edit_ref_text: {
        state: { type: 'adm_ref_text' },
        prompt: 'أرسل نص الإحالة الجديد (المتغيرات: {link}, {reward}, {count}, {earnings}) أو /cancel:',
      },
      adm_start_edit_reward: {
        state: { type: 'adm_reward_val' },
        prompt: `القيمة الحالية لمكافأة الإحالة: $${db.getReferralReward().toFixed(2)}\nأرسل القيمة الجديدة بالدولار (أو /cancel):`,
      },
      adm_start_lookup_user: {
        state: { type: 'adm_lookup_user' },
        prompt: '🔍 أرسل آيدي البوت (Account ID مثل 1001) أو آيدي تيليجرام للاستعلام (أو /cancel):',
      },
      adm_start_edit_bal: {
        state: { type: 'adm_balance_edit' },
        prompt: '💰 أرسل المعطيات بالصيغة: <ID> <المبلغ> (مثال: 1001 5 أو 1001 -2) أو /cancel:',
      },
      adm_start_broadcast: {
        state: { type: 'adm_broadcast' },
        prompt: '📢 أرسل رسالة الإذاعة العامة المراد إرسالها لجميع المستخدمين (أو /cancel):',
      },
      adm_start_set_herosms_key: {
        state: { type: 'adm_herosms_key' },
        prompt: '🔑 أرسل مفتاح API Key الخاص بحسابك في hero-sms.com (أو /cancel):',
      },
      adm_start_set_jap_key: {
        state: { type: 'adm_jap_key' },
        prompt: '🔑 أرسل مفتاح API Key الخاص بحسابك في justanotherpanel.com (أو /cancel):',
      },
      adm_start_add_chan: {
        state: { type: 'adm_add_channel' },
        prompt: '➕ أرسل بيانات القناة مفصولة بـ |:\nايدي_القناة | اسم_القناة | رابط_الدعوة\n(أو /cancel للإلغاء)',
      },
    };

    if (data in textPromptMap) {
      await this.answerCallback(cq.id);
      const cfg = textPromptMap[data];
      this.conversations.set(from.id, cfg.state);
      await this.sendMessage(chatId, cfg.prompt);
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
        `🔌 *إعدادات مزود الأرقام الافتراضية (Hero-SMS):*\n🔑 المفتاح الحالي: \`${preview}\``,
        [
          [{ text: '🔑 إدخال / تحديث API Key', callback_data: 'adm_start_set_herosms_key' }],
          [{ text: '💰 فحص رصيد حساب Hero-SMS', callback_data: 'adm_check_herosms_bal' }],
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }],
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
          ? `✅ رصيد حسابك في Hero-SMS هو: $${res.balance?.toFixed(2)}`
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
        `🚀 *إعدادات مزود السوشيال ميديا (JustAnotherPanel):*\n🔑 المفتاح الحالي: \`${preview}\``,
        [
          [{ text: '🔑 إدخال / تحديث API Key', callback_data: 'adm_start_set_jap_key' }],
          [{ text: '💰 فحص رصيد حساب JAP', callback_data: 'adm_check_jap_bal' }],
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }],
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
          ? `✅ رصيد حسابك في JustAnotherPanel هو: $${res.balance?.toFixed(2)}`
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
    const heroLabel = db.getSetting('herosms_section_label', '📱 جميع برمجيات Hero-SMS');
    const japLabel = db.getSetting('jap_section_label', '🚀 جميع خدمات JAP');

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
        },
      ],
      [
        {
          text: `${japOn ? '🟢' : '🔴'} ${japLabel}`,
          callback_data: 'adm_psec_jap',
        },
      ],
      ...categories.map((c) => [
        {
          text: `${c.is_active ? '🟢' : '🔴'} ${c.icon} ${c.name}`,
          callback_data: `adm_cat_opts_${c.id}`,
        },
      ]),
      [{ text: '📝 تعديل نص قائمة الأقسام الرئيسية', callback_data: 'adm_edit_cats_menu_text' }],
      [{ text: '➕ إضافة قسم جديد', callback_data: 'adm_start_add_cat' }],
      [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }],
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
        },
      ],
      [
        { text: '📝 تعديل النص المكتوب في القسم', callback_data: `adm_edit_cat_desc_${cat.id}` },
        { text: '✏️ تعديل الاسم والأيقونة', callback_data: `adm_edit_cat_name_${cat.id}` },
      ],
      [
        {
          text: `🏷️ إظهار/إخفاء وتعديل خدمات القسم (${allSvcs.length})`,
          callback_data: `adm_cat_svcs_${cat.id}`,
        },
      ],
      [{ text: '🗑️ حذف القسم نهائياً', callback_data: `adm_del_cat_${cat.id}` }],
      [{ text: '🔙 العودة لإدارة الأقسام', callback_data: 'adm_manage_cats' }],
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
      isHero ? '📱 جميع برمجيات Hero-SMS' : '🚀 جميع خدمات JAP'
    );
    const sectionText = db.getSetting(
      isHero ? 'herosms_section_text' : 'jap_section_text',
      ''
    );

    const text =
      `⚙️ *التحكم بقسم المزود المباشر (${isHero ? 'Hero-SMS' : 'JustAnotherPanel'}):*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `📌 *الحالة:* ${isVisible ? '🟢 ظاهر في القائمة والأقسام' : '🔴 مخفي عن المستخدمين'}\n` +
      `🏷️ *اسم الزر:* ${label}\n\n` +
      `📝 *النص المكتوب في القسم:*\n${sectionText}`;

    const kb: InlineKeyboard = [
      [
        {
          text: isVisible ? '🙈 إخفاء القسم عن المستخدمين' : '👁️ إظهار القسم للمستخدمين',
          callback_data: `adm_toggle_psec_${section}`,
        },
      ],
      [
        { text: '📝 تعديل النص المكتوب في القسم', callback_data: `adm_edit_psec_text_${section}` },
        { text: '✏️ تعديل اسم الزر', callback_data: `adm_edit_psec_label_${section}` },
      ],
      [{ text: '🔙 العودة لإدارة الأقسام', callback_data: 'adm_manage_cats' }],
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
        text: `${s.is_active ? '🟢' : '🔴'} ${s.name} ($${s.price.toFixed(2)})`,
        callback_data: `adm_svc_opts_${s.id}`,
      },
    ]);
    kb.push([{ text: '➕ إضافة خدمة جديدة', callback_data: 'adm_start_add_svc' }]);
    kb.push([{ text: `🔙 العودة لإعدادات قسم ${cat.name}`, callback_data: `adm_cat_opts_${catId}` }]);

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
      `💰 *السعر:* \`$${svc.price.toFixed(2)}\` | ⚙️ *النوع:* \`${svc.api_type}\`\n\n` +
      `📝 *النص/الوصف المكتوب للخدمة:*\n${svc.description || '—'}`;

    const kb: InlineKeyboard = [
      [
        {
          text: svc.is_active ? '🙈 إخفاء الخدمة عن المستخدمين' : '👁️ إظهار الخدمة للمستخدمين',
          callback_data: `adm_toggle_svc_${svc.id}`,
        },
      ],
      [
        { text: '📝 تعديل نص/وصف الخدمة', callback_data: `adm_edit_svc_desc_${svc.id}` },
        { text: '✏️ تعديل اسم الخدمة', callback_data: `adm_edit_svc_name_${svc.id}` },
      ],
      [
        { text: '💵 تعديل السعر', callback_data: `adm_start_edit_price_${svc.id}` },
        { text: '🗑️ حذف نهائي', callback_data: `adm_del_svc_${svc.id}` },
      ],
      [
        { text: '📂 العودة لخدمات القسم', callback_data: `adm_cat_svcs_${svc.category_id}` },
        { text: '🏷️ كل الخدمات', callback_data: 'adm_manage_services' },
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
      [{ text: '➕ إضافة خدمة جديدة (خطوة بخطوة)', callback_data: 'adm_start_add_svc' }],
      [
        { text: '📱 خدمات Hero-SMS (اسم/سعر/إلغاء)', callback_data: 'adm_ctrl_herosms_p_0' },
        { text: '🚀 خدمات JAP (اسم/سعر/إلغاء)', callback_data: 'adm_ctrl_jap_p_0' },
      ],
      ...slice.map((s) => [
        {
          text: `${s.is_active ? '🟢' : '🔴'} ${s.category_icon} ${s.name} ($${s.price.toFixed(2)})`,
          callback_data: `adm_svc_opts_${s.id}`,
        },
      ]),
    ];
    if (totalPages > 1) {
      const navRow = [];
      if (safePage > 0) {
        navRow.push({ text: '➡️ السابق', callback_data: `adm_manage_services_p_${safePage - 1}` });
      }
      navRow.push({
        text: `${safePage + 1}/${totalPages}`,
        callback_data: `adm_manage_services_p_${safePage}`,
      });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `adm_manage_services_p_${safePage + 1}` });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }]);
    await this.editMessage(
      chatId,
      msgId,
      `🏷️ *مركز التحكم بجميع الخدمات (إضافة / إلغاء / تعديل الاسم والسعر):*\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🟢 خدمات البوت الظاهرة: \`${activeCount}\` من \`${services.length}\`\n` +
        'اختر خدمة أدناه أو تحكم بخدمات Hero-SMS و JustAnotherPanel المباشرة:',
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
      const err = `⚠️ ${res.error || 'تعذر جلب برمجيات Hero-SMS.'}`;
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
      [{ text: '🔍 بحث عن برنامج في Hero-SMS', callback_data: 'adm_search_herosms_ctrl' }],
    ];
    for (let i = 0; i < slice.length; i += 2) {
      const a1 = slice[i];
      const ov1 = db.getProviderOverride('herosms', a1.code);
      const row = [
        {
          text: `${ov1?.isDisabled ? '🔴' : '🟢'} ${a1.arabicName.slice(0, 22)}${ov1?.customPrice !== undefined ? ` ($${ov1.customPrice.toFixed(2)})` : ''}`,
          callback_data: `adm_hero_item_${a1.code}`,
        },
      ];
      if (slice[i + 1]) {
        const a2 = slice[i + 1];
        const ov2 = db.getProviderOverride('herosms', a2.code);
        row.push({
          text: `${ov2?.isDisabled ? '🔴' : '🟢'} ${a2.arabicName.slice(0, 22)}${ov2?.customPrice !== undefined ? ` ($${ov2.customPrice.toFixed(2)})` : ''}`,
          callback_data: `adm_hero_item_${a2.code}`,
        });
      }
      kb.push(row);
    }

    if (!query && totalPages > 1) {
      const navRow = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `adm_ctrl_herosms_p_${safePage - 1}` });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `adm_ctrl_herosms_p_${safePage}` });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `adm_ctrl_herosms_p_${safePage + 1}` });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة لإدارة الخدمات', callback_data: 'adm_manage_services' }]);

    const header = query
      ? `🔍 *نتائج البحث الإداري في Hero-SMS عن "${query}" (${filtered.length}):*`
      : `📱 *التحكم بجميع برمجيات Hero-SMS (${res.apps.length} برنامج):*\nاضغط على أي برنامج لتعديل اسمه أو سعره أو إلغائه/إخفائه:`;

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
        ? `$${ov.customPrice.toFixed(2)} (سعر مخصص)`
        : `تلقائي (سعر Hero-SMS + ${smsClient.getProfitMargin()}%)`;

    const text =
      `📱 *التحكم بخدمة Hero-SMS:*\n` +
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
        },
      ],
      [
        { text: '✏️ تعديل اسم الخدمة', callback_data: `adm_hero_rename_${code}` },
        { text: '💵 تحديد سعر مخصص', callback_data: `adm_hero_price_${code}` },
      ],
      ...(ov?.customPrice !== undefined
        ? [[{ text: '♻️ إرجاع السعر التلقائي', callback_data: `adm_hero_resetprice_${code}` }]]
        : []),
      [{ text: '🔙 العودة لبرمجيات Hero-SMS', callback_data: 'adm_ctrl_herosms_p_0' }],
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
      const err = `⚠️ ${res.error || 'تعذر جلب خدمات JustAnotherPanel.'}`;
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
      [{ text: '🔍 بحث برقم أو اسم خدمة JAP', callback_data: 'adm_search_jap_ctrl' }],
      ...slice.map((s) => {
        const ov = db.getProviderOverride('jap', s.service);
        return [
          {
            text: `${ov?.isDisabled ? '🔴' : '🟢'} #${s.service} ${s.name.slice(0, 28)} ($${s.sellRate.toFixed(2)})`,
            callback_data: `adm_jap_item_${s.service}`,
          },
        ];
      }),
    ];

    if (!query && totalPages > 1) {
      const navRow = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `adm_ctrl_jap_p_${safePage - 1}` });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `adm_ctrl_jap_p_${safePage}` });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `adm_ctrl_jap_p_${safePage + 1}` });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة لإدارة الخدمات', callback_data: 'adm_manage_services' }]);

    const header = query
      ? `🔍 *نتائج البحث الإداري في JAP عن "${query}" (${filtered.length}):*`
      : `🚀 *التحكم بجميع خدمات JustAnotherPanel (${res.services.length} خدمة):*\nاضغط على أي خدمة لتعديل اسمها أو سعرها أو إلغائها/إخفائها:`;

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
        ? `$${ov.customPrice.toFixed(2)} لكل 1000 (سعر مخصص)`
        : svc
          ? `$${svc.sellRate.toFixed(2)} لكل 1000 (تلقائي)`
          : 'تلقائي';

    const text =
      `🚀 *التحكم بخدمة JustAnotherPanel (#${serviceId}):*\n` +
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
        },
      ],
      [
        { text: '✏️ تعديل اسم الخدمة', callback_data: `adm_jap_rename_${serviceId}` },
        { text: '💵 تعديل السعر لكل 1000', callback_data: `adm_jap_price_${serviceId}` },
      ],
      ...(ov?.customPrice !== undefined
        ? [[{ text: '♻️ إرجاع السعر التلقائي', callback_data: `adm_jap_resetprice_${serviceId}` }]]
        : []),
      [{ text: '🔙 العودة لخدمات JAP', callback_data: 'adm_ctrl_jap_p_0' }],
    ];

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
  }

  private async showManageChannels(chatId: number, msgId: number): Promise<void> {
    const channels = db.getRequiredChannels();
    let text = '📢 *إدارة قنوات ومجموعات الاشتراك الإجباري:*\n━━━━━━━━━━━━━━━━━━\n';
    if (channels.length === 0) {
      text += '⚠️ لا توجد قنوات اشتراك إجباري حالياً.\n';
    } else {
      channels.forEach((ch, idx) => {
        text += `${idx + 1}. *${ch.title}*\n   🆔 المعرّف: \`${ch.channel_id}\`\n   🔗 ${ch.invite_link}\n\n`;
      });
    }
    const kb: InlineKeyboard = channels.map((ch) => [
      { text: `❌ حذف: ${ch.title.slice(0, 25)}`, callback_data: `adm_del_chan_${ch.id}` },
    ]);
    kb.push([{ text: '➕ إضافة قناة أو مجموعة جديدة', callback_data: 'adm_start_add_chan' }]);
    kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }]);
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
        await this.sendMessage(chatId, '⚠️ يرجى إرسال صورة إشعار التحويل بشكل صحيح (أو /cancel للإلغاء).');
        return;
      }

      const caption = (msg.caption || '').trim();
      let amount = 1.0;
      for (const word of caption.split(/\s+/)) {
        const val = Number.parseFloat(word.replace(/[$]|USD/gi, '').trim());
        if (Number.isFinite(val) && val > 0) {
          amount = val;
          break;
        }
      }

      const methodTitle = db.getPaymentMethods()[state.methodKey]?.title || state.methodKey;
      const dep = db.createDeposit(from.id, methodTitle, amount, caption || 'إيصال مرفق عبر تيليجرام', photoId);
      this.conversations.delete(from.id);

      await this.sendMessage(
        chatId,
        `✅ *تم استلام طلب شحن الرصيد بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *رقم الطلب:* \`#${dep.id}\`\n💳 *الطريقة:* ${methodTitle}\n💰 *المبلغ التقريبي:* \`$${amount.toFixed(2)}\`\n⏳ طلبك قيد المراجعة لدى الإدارة.`,
        undefined,
        'Markdown'
      );

      const adminCaption =
        `🔔 طلب شحن رصيد جديد!\n🔢 رقم الطلب: #${dep.id}\n👤 المستخدم: ${from.first_name || 'مستخدم'} (@${from.username || 'بدون معرف'})\n🆔 معرّف تيليجرام: ${from.id}\n💳 الطريقة: ${methodTitle}\n💰 المبلغ: $${amount.toFixed(2)}\n📝 ملاحظات: ${caption || 'لا يوجد'}`;

      const adminKb: InlineKeyboard = [
        [
          { text: '✅ موافقة وإيداع الرصيد', callback_data: `adm_appr_dep_${dep.id}` },
          { text: '❌ رفض الطلب', callback_data: `adm_rejc_dep_${dep.id}` },
        ],
      ];

      if (msg.photo?.length) {
        await this.apiCall('sendPhoto', {
          chat_id: ADMIN_ID,
          photo: photoId,
          caption: adminCaption,
          reply_markup: { inline_keyboard: adminKb },
        });
      } else {
        await this.sendMessage(ADMIN_ID, adminCaption, adminKb);
      }
      return;
    }

    if (state.type === 'order_link') {
      if (!text) {
        await this.sendMessage(chatId, 'يرجى إرسال الرابط أو المعرف المطلوب.');
        return;
      }
      const svc = db.getServiceById(state.serviceId);
      if (!svc) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, 'حدث خطأ في الطلب.');
        return;
      }

      if (svc.max_amount > svc.min_amount) {
        this.conversations.set(from.id, { type: 'order_qty', serviceId: svc.id, targetLink: text });
        await this.sendMessage(
          chatId,
          `🔢 *تحديد كمية الطلبية:*\n🏷️ *الخدمة:* ${svc.name}\n🎯 *الرابط:* \`${text}\`\n📊 *الحد:* \`${svc.min_amount}\` — \`${svc.max_amount}\`\n💰 *سعر كل ${svc.min_amount}:* \`$${svc.price.toFixed(2)}\`\n\nأرسل الآن الكمية المطلوبة (أو /cancel للإلغاء):`,
          undefined,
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
        await this.sendMessage(chatId, '⚠️ يرجى إدخال رقم صحيح للكمية.');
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
          `⚠️ الكمية خارج الحدود المسموحة (${svc.min_amount} — ${svc.max_amount}). أرسل كمية صالحة:`
        );
        return;
      }
      const totalCost = Math.max(0.01, Number(((svc.price / svc.min_amount) * qty).toFixed(2)));
      const user = db.getUser(from.id);
      if (!user || user.balance < totalCost) {
        this.conversations.delete(from.id);
        await this.sendMessage(
          chatId,
          `⚠️ رصيدك غير كافٍ! التكلفة المطلوبة $${totalCost.toFixed(2)} ورصيدك $${(user?.balance ?? 0).toFixed(2)}.`
        );
        return;
      }
      this.conversations.delete(from.id);
      await this.executeTelegramOrder(chatId, from, svc.id, state.targetLink, qty, totalCost);
      return;
    }

    // ---- Admin-Only Conversations ----
    if (from.id !== ADMIN_ID) {
      this.conversations.delete(from.id);
      return;
    }

    if (state.type === 'adm_broadcast') {
      this.conversations.delete(from.id);
      const content = text || msg.caption || '';
      if (!content) {
        await this.sendMessage(chatId, '⚠️ يرجى إرسال نص صالح للإذاعة.');
        return;
      }
      const delivery = await this.sendBroadcast(content);
      db.addBroadcastLog(content);
      await this.sendMessage(
        chatId,
        `✅ *اكتملت الإذاعة بنجاح!*\n• تم الإرسال إلى: \`${delivery.sent}\`\n• تعذر الإرسال إلى: \`${delivery.failed}\``,
        undefined,
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_balance_edit') {
      const parts = text.split(/\s+/);
      if (parts.length !== 2) {
        await this.sendMessage(chatId, 'صيغة غير صحيحة. يرجى إرسال: <ID> <المبلغ>');
        return;
      }
      const targetId = Number.parseInt(parts[0], 10);
      const amount = Number.parseFloat(parts[1]);
      if (!Number.isFinite(targetId) || !Number.isFinite(amount)) {
        await this.sendMessage(chatId, 'يرجى كتابة أرقام صحيحة.');
        return;
      }
      this.conversations.delete(from.id);
      const updated = db.updateBalance(targetId, amount);
      if (!updated) {
        await this.sendMessage(chatId, '❌ تعذر التعديل: المستخدم غير موجود أو الرصيد سيصبح سالباً.');
        return;
      }
      await this.sendMessage(
        chatId,
        `✅ *تم تحديث الرصيد بنجاح!*\n👤 ${updated.first_name} (#${updated.account_id})\n💰 المعدل: \`${amount >= 0 ? '+' : ''}${amount.toFixed(2)}\`\n💵 الرصيد الجديد: \`$${updated.balance.toFixed(2)}\``,
        undefined,
        'Markdown'
      );
      await this.sendMessage(
        updated.telegram_id,
        `🔔 قام المشرف بتعديل رصيدك بمقدار $${amount >= 0 ? '+' : ''}${amount.toFixed(2)}.\n💵 رصيدك الحالي: $${updated.balance.toFixed(2)}`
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
        [[{ text: '⚙️ فتح إعدادات القسم', callback_data: `adm_cat_opts_${id}` }]]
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
        [[{ text: '📂 العودة لإعدادات القسم', callback_data: `adm_cat_opts_${state.catId}` }]]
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
        [[{ text: '📂 العودة لإعدادات القسم', callback_data: `adm_cat_opts_${state.catId}` }]]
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
        [[{ text: '📁 العودة لإدارة الأقسام', callback_data: 'adm_manage_cats' }]]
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
        [[{ text: '⚙️ العودة لإعدادات القسم', callback_data: `adm_psec_${state.section}` }]]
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
        [[{ text: '⚙️ العودة لإعدادات القسم', callback_data: `adm_psec_${state.section}` }]]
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
        undefined,
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_add_svc_price') {
      const price = Number.parseFloat(text.replace('$', ''));
      if (!Number.isFinite(price) || price < 0) {
        await this.sendMessage(chatId, '⚠️ يرجى إرسال رقم سعر صالح (مثلاً: 1.50).');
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
        `➕ *إضافة خدمة (${state.name} — $${price.toFixed(2)}) — خطوة 4 من 4:*\n\n📝 أرسل *وصف الخدمة* (أو أرسل \`-\` لاستخدام وصف افتراضي):`,
        undefined,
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
          [{ text: '⚡ تنفيذ مباشر / يدوي (Manual)', callback_data: 'adm_addsvc_type_manual' }],
          [{ text: '📱 رقم افتراضي Hero-SMS (SMS)', callback_data: 'adm_addsvc_type_sms' }],
          [{ text: '🚀 خدمات سوشيال ميديا (SMM)', callback_data: 'adm_addsvc_type_smm' }],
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
        `✅ تم تعديل اسم برنامج Hero-SMS (\`${state.code}\`) إلى: *${text}*`,
        [[{ text: '⚙️ العودة لإعدادات البرنامج', callback_data: `adm_hero_item_${state.code}` }]],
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
        `✅ تم تحديد سعر برنامج Hero-SMS (\`${state.code}\`) إلى \`$${price.toFixed(2)}\` بنجاح!`,
        [[{ text: '⚙️ العودة لإعدادات البرنامج', callback_data: `adm_hero_item_${state.code}` }]],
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
        `✅ تم تعديل اسم خدمة JAP (#${state.serviceId}) إلى: *${text}*`,
        [[{ text: '⚙️ العودة لإعدادات الخدمة', callback_data: `adm_jap_item_${state.serviceId}` }]],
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
        `✅ تم تعديل سعر خدمة JAP (#${state.serviceId}) إلى \`$${price.toFixed(2)}\` لكل 1000!`,
        [[{ text: '⚙️ العودة لإعدادات الخدمة', callback_data: `adm_jap_item_${state.serviceId}` }]],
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
        `✅ تمت إضافة الخدمة #${id}: ${name} ($${price.toFixed(2)})`,
        [[{ text: '🏷️ فتح إعدادات الخدمة', callback_data: `adm_svc_opts_${id}` }]]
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
        `✅ تم تحديث سعر الخدمة إلى $${price.toFixed(2)} بنجاح!`,
        [[{ text: '🏷️ العودة لإعدادات الخدمة', callback_data: `adm_svc_opts_${state.serviceId}` }]]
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
        [[{ text: '🏷️ العودة لإعدادات الخدمة', callback_data: `adm_svc_opts_${state.serviceId}` }]]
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
        [[{ text: '🏷️ العودة لإعدادات الخدمة', callback_data: `adm_svc_opts_${state.serviceId}` }]]
      );
      return;
    }

    if (state.type === 'adm_edit_pm') {
      if (!text) return;
      const updated = db.updatePaymentMethod(state.pmKey, text);
      this.conversations.delete(from.id);
      await this.sendMessage(
        chatId,
        updated ? `✅ تم تحديث بيانات التحويل لـ (${updated.title}) بنجاح!` : '⚠️ طريقة الدفع غير موجودة.'
      );
      return;
    }

    if (state.type === 'adm_lookup_user') {
      if (!/^\d+$/.test(text)) {
        await this.sendMessage(chatId, 'يرجى إرسال رقم آيدي صالح.');
        return;
      }
      this.conversations.delete(from.id);
      const target = db.findUserByIdOrAccount(Number.parseInt(text, 10));
      if (!target) {
        await this.sendMessage(chatId, '❌ لم يتم العثور على أي مستخدم بهذا المعرف.');
        return;
      }
      const refStats = db.getReferralStats(target.telegram_id);
      const orders = db.getUserOrders(target.telegram_id, 5);
      await this.sendMessage(
        chatId,
        `👤 *بيانات المستخدم:*\n🆔 Account ID: \`${target.account_id}\`\n🆔 TG ID: \`${target.telegram_id}\`\n👤 الاسم: ${target.first_name}\n💵 الرصيد: \`$${target.balance.toFixed(2)}\`\n👥 الإحالات: \`${refStats.count}\` | 📦 الطلبات: \`${orders.length}\`\n🛡️ الحالة: ${target.is_banned ? '⛔ محظور' : '✅ نشط'}`,
        [
          [{ text: target.is_banned ? '🟢 إلغاء الحظر' : '🔴 حظر المستخدم', callback_data: `adm_toggle_ban_${target.telegram_id}` }],
          [{ text: '💰 تعديل رصيده', callback_data: 'adm_start_edit_bal' }],
          [{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }],
        ],
        'Markdown'
      );
      return;
    }

    if (state.type === 'adm_herosms_key') {
      if (text.length < 8) {
        await this.sendMessage(chatId, 'يرجى إرسال مفتاح API صالح.');
        return;
      }
      smsClient.setApiKey(text);
      this.conversations.delete(from.id);
      const res = await smsClient.getBalance();
      await this.sendMessage(
        chatId,
        res.ok
          ? `✅ تم ربط Hero-SMS بنجاح! الرصيد: $${res.balance?.toFixed(2)}`
          : '⚠️ تم حفظ المفتاح، لكن تعذر جلب الرصيد حالياً.'
      );
      return;
    }

    if (state.type === 'adm_jap_key') {
      if (text.length < 8) {
        await this.sendMessage(chatId, 'يرجى إرسال مفتاح API صالح.');
        return;
      }
      smmClient.setApiKey(text);
      this.conversations.delete(from.id);
      const res = await smmClient.getBalance();
      await this.sendMessage(
        chatId,
        res.ok
          ? `✅ تم ربط JustAnotherPanel بنجاح! الرصيد: $${res.balance?.toFixed(2)}`
          : '⚠️ تم حفظ المفتاح، لكن تعذر جلب الرصيد حالياً.'
      );
      return;
    }

    if (state.type === 'adm_welcome_text') {
      db.setSetting('welcome_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ الرسالة الترحيبية بنجاح!');
      return;
    }
    if (state.type === 'adm_sub_text') {
      db.setSetting('channel_sub_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة الاشتراك الإجباري بنجاح!');
      return;
    }
    if (state.type === 'adm_dep_text') {
      db.setSetting('deposit_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة شحن الرصيد بنجاح!');
      return;
    }
    if (state.type === 'adm_sup_text') {
      db.setSetting('support_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة الدعم الفني بنجاح!');
      return;
    }
    if (state.type === 'adm_ref_text') {
      db.setSetting('referral_text', text);
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, '✅ تم حفظ رسالة الإحالة بنجاح!');
      return;
    }
    if (state.type === 'adm_reward_val') {
      const val = Number.parseFloat(text.replace('$', ''));
      if (!Number.isFinite(val) || val < 0) {
        await this.sendMessage(chatId, 'يرجى إرسال رقم صالح للمكافأة.');
        return;
      }
      db.setSetting('referral_reward', String(val));
      this.conversations.delete(from.id);
      await this.sendMessage(chatId, `✅ تم تحديث قيمة مكافأة الإحالة إلى $${val.toFixed(2)} بنجاح!`);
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
        [[{ text: '📢 عرض قنوات الاشتراك الإجباري', callback_data: 'adm_manage_channels' }]]
      );
      return;
    }

    // ---- Live Hero-SMS Search ----
    if (state.type === 'herosms_search') {
      this.conversations.delete(from.id);
      await this.showHeroSmsAppsPage(chatId, undefined, 0, text);
      return;
    }

    // ---- Live JAP Search ----
    if (state.type === 'jap_search') {
      this.conversations.delete(from.id);
      const res = await smmClient.getServices();
      if (!res.ok) {
        await this.sendMessage(chatId, `⚠️ ${res.error || 'تعذر جلب خدمات JustAnotherPanel.'}`);
        return;
      }
      const matches = filterJapServices(res.services, 'all', text).slice(0, 12);
      if (matches.length === 0) {
        await this.sendMessage(
          chatId,
          `لم يتم العثور على خدمات مطابقة لـ "${text}" في JustAnotherPanel.`,
          [
            [{ text: '🔍 بحث جديد في JAP', callback_data: 'jap_search_services' }],
            [{ text: '🚀 تصفح جميع أقسام JAP', callback_data: 'jap_cats_p_0' }],
          ]
        );
        return;
      }
      const kb: InlineKeyboard = matches.map((s) => [
        {
          text: `#${s.service} | ${s.name.slice(0, 34)} — $${s.sellRate.toFixed(2)}/1K`,
          callback_data: `jap_svc_${s.service}`,
        },
      ]);
      kb.push([
        { text: '🔍 بحث جديد', callback_data: 'jap_search_services' },
        { text: '🔙 أقسام JAP', callback_data: 'jap_cats_p_0' },
      ]);
      await this.sendMessage(
        chatId,
        `🔎 *نتائج البحث في JustAnotherPanel عن "${text}"* (أول ${matches.length} نتيجة):`,
        kb,
        'Markdown'
      );
      return;
    }

    // ---- Live JAP Order: Step 1 Link ----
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
          `السعر لكل 1000: \`$${svc.sellRate.toFixed(2)}\`\n\n` +
          '⚠️ للإلغاء أرسل /cancel',
        undefined,
        'Markdown'
      );
      return;
    }

    // ---- Live JAP Order: Step 2 Quantity & Execution ----
    if (state.type === 'jap_order_qty') {
      const qty = Number.parseInt(text, 10);
      const svc = await smmClient.getServiceById(state.japServiceId);
      if (!svc) {
        this.conversations.delete(from.id);
        await this.sendMessage(chatId, '⚠️ الخدمة غير متوفرة حالياً.');
        return;
      }
      if (!Number.isFinite(qty) || qty < svc.min || qty > svc.max) {
        await this.sendMessage(chatId, `⚠️ الكمية يجب أن تكون بين ${svc.min} و ${svc.max}.`);
        return;
      }
      const totalCost = calculateSmmTotalCost(svc.rate, qty, smmClient.getProfitMargin());
      const user = db.getUser(from.id);
      if (!user || user.balance < totalCost) {
        this.conversations.delete(from.id);
        await this.sendMessage(
          chatId,
          `⚠️ رصيدك غير كافٍ! التكلفة المطلوبة \`$${totalCost.toFixed(2)}\` ورصيدك \`$${(user?.balance ?? 0).toFixed(2)}\`.`,
          undefined,
          'Markdown'
        );
        return;
      }

      const japRes = await smmClient.addOrderDetailed(svc.service, state.targetLink, qty);
      this.conversations.delete(from.id);
      if (!japRes.ok || !japRes.orderId) {
        await this.sendMessage(
          chatId,
          `⚠️ ${japRes.error || 'تعذر تنفيذ الطلب في JustAnotherPanel.'}\nلم يتم خصم أي رصيد من حسابك.`
        );
        return;
      }

      const order = db.createOrder({
        userId: from.id,
        serviceId: 0,
        serviceNameOverride: `[JAP #${svc.service}] ${svc.name}`,
        apiTypeOverride: 'smm',
        targetLink: state.targetLink,
        quantity: qty,
        cost: totalCost,
        externalOrderId: japRes.orderId,
      });

      if (!order) {
        await this.sendMessage(chatId, '⚠️ فشل تسجيل الطلب بسبب عدم كفاية الرصيد.');
        return;
      }

      await this.notifyPublicChannelOfPurchase(order);
      const remaining = db.getUser(from.id)?.balance ?? 0;
      await this.sendMessage(
        chatId,
        '✅ *تم تنفيذ طلبك الحقيقي عبر JustAnotherPanel بنجاح!*\n' +
          '━━━━━━━━━━━━━━━━━━\n' +
          `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
          `🌐 *JAP Order ID:* \`#${japRes.orderId}\`\n` +
          `🏷️ *الخدمة:* ${svc.name}\n` +
          `🎯 *الرابط:* \`${state.targetLink}\`\n` +
          `📊 *الكمية:* \`${qty}\`\n` +
          `💰 *المبلغ المخصوم:* \`$${totalCost.toFixed(2)}\`\n` +
          `💵 *الرصيد المتبقي:* \`$${remaining.toFixed(2)}\``,
        [[{ text: '🔄 فحص حالة الطلب في JAP', callback_data: `check_smm_${order.id}` }]],
        'Markdown'
      );
    }
  }

  // ==================== Live Hero-SMS & JAP Telegram Helpers ====================

  private async showHeroSmsAppsPage(
    chatId: number,
    msgId: number | undefined,
    page: number,
    searchQuery: string
  ): Promise<void> {
    const res = await smsClient.getServicesList();
    if (!res.ok || res.apps.length === 0) {
      const errText = `⚠️ ${res.error || 'تعذر جلب برمجيات Hero-SMS حالياً.'}`;
      if (msgId) await this.editMessage(chatId, msgId, errText);
      else await this.sendMessage(chatId, errText);
      return;
    }

    const list = filterHeroApps(res.apps, searchQuery);
    const perPage = 16;
    const totalPages = Math.max(1, Math.ceil(list.length / perPage));
    const safePage = Math.min(page, totalPages - 1);
    const slice = list.slice(safePage * perPage, (safePage + 1) * perPage);

    const kb: InlineKeyboard = [
      [{ text: '🔍 بحث عن برنامج في Hero-SMS', callback_data: 'herosms_search_apps' }],
    ];
    for (let i = 0; i < slice.length; i += 2) {
      const row = [
        { text: slice[i].arabicName.slice(0, 26), callback_data: `herosms_app_${slice[i].code}_p_0` },
      ];
      if (slice[i + 1]) {
        row.push({
          text: slice[i + 1].arabicName.slice(0, 26),
          callback_data: `herosms_app_${slice[i + 1].code}_p_0`,
        });
      }
      kb.push(row);
    }

    if (!searchQuery && totalPages > 1) {
      const navRow = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `herosms_apps_p_${safePage - 1}` });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `herosms_apps_p_${safePage}` });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `herosms_apps_p_${safePage + 1}` });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة للأقسام', callback_data: 'categories_menu' }]);

    const customHeroHeader = db.getSetting(
      'herosms_section_text',
      '📱 *جميع برمجيات Hero-SMS المتوفرة*\nاختر البرنامج لعرض الدول والأسعار الفورية:'
    );
    const header = searchQuery
      ? `🔍 *نتائج البحث في Hero-SMS عن "${searchQuery}"* (${list.length} برنامج):`
      : `${customHeroHeader}\n━━━━━━━━━━━━━━━━━━\n📊 الإجمالي: \`${res.apps.length}\` برنامج | صفحة ${safePage + 1} من ${totalPages}`;

    if (msgId) await this.editMessage(chatId, msgId, header, kb, 'Markdown');
    else await this.sendMessage(chatId, header, kb, 'Markdown');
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

    if (!countriesRes.ok || countriesRes.countries.length === 0) {
      const errText = `⚠️ ${countriesRes.error || 'لا تتوفر دول متاحة حالياً لهذا البرنامج في Hero-SMS.'}`;
      const kb: InlineKeyboard = [[{ text: '🔙 العودة لقائمة البرمجيات', callback_data: 'herosms_apps_p_0' }]];
      if (msgId) await this.editMessage(chatId, msgId, errText, kb);
      else await this.sendMessage(chatId, errText, kb);
      return;
    }

    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(countriesRes.countries.length / perPage));
    const safePage = Math.min(page, totalPages - 1);
    const slice = countriesRes.countries.slice(safePage * perPage, (safePage + 1) * perPage);

    const kb: InlineKeyboard = slice.map((c) => [
      {
        text: `${c.arabicCountryName} — $${c.sellPrice.toFixed(2)} (متاح: ${c.count})`,
        callback_data: `herosms_buy_${code}_${c.countryId}`,
      },
    ]);

    if (totalPages > 1) {
      const navRow = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `herosms_app_${code}_p_${safePage - 1}` });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `herosms_app_${code}_p_${safePage}` });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `herosms_app_${code}_p_${safePage + 1}` });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة لجميع برمجيات Hero-SMS', callback_data: 'herosms_apps_p_0' }]);

    const text =
      `📱 *البرنامج:* ${appLabel} (\`${code}\`)\n` +
      `🌍 *الدول المتوفرة:* ${countriesRes.countries.length} دولة (صفحة ${safePage + 1}/${totalPages})\n` +
      'اختر الدولة لشراء الرقم الفوري الآن:';

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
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
        `⚠️ رصيدك غير كافٍ! سعر الرقم \`$${sellPrice.toFixed(2)}\` ورصيدك \`$${user.balance.toFixed(2)}\`.`,
        undefined,
        'Markdown'
      );
      return;
    }

    const liveRes = await smsClient.getNumberDetailed(code, countryId);
    if (!liveRes.ok || !liveRes.data) {
      await this.sendMessage(
        chatId,
        `⚠️ ${liveRes.error || 'تعذر حجز الرقم من Hero-SMS.'}\nلم يتم خصم أي رصيد من حسابك.`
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
    });

    if (!order) {
      await this.sendMessage(chatId, '⚠️ فشل تسجيل الطلب بسبب عدم كفاية الرصيد.');
      return;
    }

    await this.notifyPublicChannelOfPurchase(order);
    const remBal = db.getUser(user.telegram_id)?.balance ?? 0;

    await this.sendMessage(
      chatId,
      '📱 *تم استخراج الرقم بنجاح من Hero-SMS!*\n' +
        '━━━━━━━━━━━━━━━━━━\n' +
        `🔢 *رقم الطلب:* \`#${order.id}\`\n` +
        `📞 *الرقم:* \`+${liveRes.data.phone}\`\n` +
        `🏷️ *البرنامج:* ${appLabel}\n` +
        `🌍 *الدولة:* ${countryLabel}\n` +
        `💰 *المبلغ المخصوم:* \`$${sellPrice.toFixed(2)}\` (المتبقي: \`$${remBal.toFixed(2)}\`)\n` +
        '━━━━━━━━━━━━━━━━━━\n' +
        '⏳ *كود التفعيل (SMS):* `بانتظار وصول الكود...`\n' +
        '💡 إذا لم يصل الكود يمكنك استبدال الرقم برقم جديد فوراً أو إلغاء الشراء واسترداد الرصيد.',
      [
        [{ text: '📩 تحديث واستلام الكود (SMS)', callback_data: `chk_sms_${liveRes.data.id}_${order.id}` }],
        [{ text: '🔄 استبدال الرقم برقم جديد فوراً', callback_data: `swap_sms_${order.id}` }],
        [{ text: '❌ إلغاء الشراء واسترداد الرصيد', callback_data: `cncl_sms_${liveRes.data.id}_${order.id}` }],
      ],
      'Markdown'
    );
  }

  private async showJapCategoriesPage(
    chatId: number,
    msgId: number | undefined,
    page: number
  ): Promise<void> {
    const res = await smmClient.getServices();
    if (!res.ok || res.categories.length === 0) {
      const errText = `⚠️ ${res.error || 'تعذر جلب أقسام JustAnotherPanel حالياً.'}`;
      if (msgId) await this.editMessage(chatId, msgId, errText);
      else await this.sendMessage(chatId, errText);
      return;
    }

    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(res.categories.length / perPage));
    const safePage = Math.min(page, totalPages - 1);
    const startIdx = safePage * perPage;
    const slice = res.categories.slice(startIdx, startIdx + perPage);

    const kb: InlineKeyboard = [
      [{ text: '🔍 بحث مباشر في جميع خدمات JAP', callback_data: 'jap_search_services' }],
      ...slice.map((cat, idx) => [
        { text: `📂 ${cat.slice(0, 48)}`, callback_data: `jap_cat_${startIdx + idx}_p_0` },
      ]),
    ];

    if (totalPages > 1) {
      const navRow = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `jap_cats_p_${safePage - 1}` });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `jap_cats_p_${safePage}` });
      if (safePage < totalPages - 1) navRow.push({ text: 'التالي ⬅️', callback_data: `jap_cats_p_${safePage + 1}` });
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة للأقسام', callback_data: 'categories_menu' }]);

    const customJapHeader = db.getSetting(
      'jap_section_text',
      '🚀 *جميع خدمات JustAnotherPanel المباشرة*\nاختر القسم لعرض الخدمات المتاحة:'
    );
    const text =
      `${customJapHeader}\n━━━━━━━━━━━━━━━━━━\n` +
      `📊 إجمالي الخدمات: \`${res.services.length}\` | إجمالي الأقسام: \`${res.categories.length}\`\n` +
      `صفحة ${safePage + 1} من ${totalPages}`;

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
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
    const safePage = Math.min(page, totalPages - 1);
    const slice = services.slice(safePage * perPage, (safePage + 1) * perPage);

    const kb: InlineKeyboard = slice.map((s) => [
      {
        text: `#${s.service} | ${s.name.slice(0, 32)} — $${s.sellRate.toFixed(2)}/1K`,
        callback_data: `jap_svc_${s.service}`,
      },
    ]);

    if (totalPages > 1) {
      const navRow = [];
      if (safePage > 0) navRow.push({ text: '➡️ السابق', callback_data: `jap_cat_${catIdx}_p_${safePage - 1}` });
      navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `jap_cat_${catIdx}_p_${safePage}` });
      if (safePage < totalPages - 1) {
        navRow.push({ text: 'التالي ⬅️', callback_data: `jap_cat_${catIdx}_p_${safePage + 1}` });
      }
      kb.push(navRow);
    }
    kb.push([{ text: '🔙 العودة لأقسام JAP', callback_data: 'jap_cats_p_0' }]);

    const text =
      `📂 *قسم JAP:* ${catName}\n` +
      `عدد الخدمات: \`${services.length}\` (صفحة ${safePage + 1}/${totalPages})\n` +
      'اختر الخدمة لعرض التفاصيل وتنفيذ الطلب:';

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
  }

  private async showJapServiceDetails(
    chatId: number,
    msgId: number | undefined,
    japServiceId: string
  ): Promise<void> {
    const svc = await smmClient.getServiceById(japServiceId);
    if (!svc) {
      const msg = '⚠️ الخدمة غير متوفرة حالياً في JustAnotherPanel.';
      if (msgId) await this.editMessage(chatId, msgId, msg);
      else await this.sendMessage(chatId, msg);
      return;
    }

    const text =
      `🚀 *تفاصيل خدمة JustAnotherPanel*\n` +
      '━━━━━━━━━━━━━━━━━━\n' +
      `🆔 *رقم الخدمة (ID):* \`#${svc.service}\`\n` +
      `🏷️ *الاسم:* ${svc.name}\n` +
      `📂 *القسم:* ${svc.category}\n` +
      `💰 *السعر لكل 1000:* \`$${svc.sellRate.toFixed(2)}\`\n` +
      `📊 *الحد الأدنى / الأقصى:* \`${svc.min}\` — \`${svc.max}\`\n` +
      `🛡️ *الضمان (Refill):* ${svc.refill ? 'نعم' : 'لا'} | *الإلغاء:* ${svc.cancel ? 'متاح' : 'غير متاح'}`;

    const kb: InlineKeyboard = [
      [{ text: '✅ طلب هذه الخدمة الآن', callback_data: `jap_order_start_${svc.service}` }],
      [{ text: '🔙 العودة لأقسام JAP', callback_data: 'jap_cats_p_0' }],
    ];

    if (msgId) await this.editMessage(chatId, msgId, text, kb, 'Markdown');
    else await this.sendMessage(chatId, text, kb, 'Markdown');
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
    if (svc.api_type === 'smm' && smmClient.isConfigured()) {
      externalOrderId = await smmClient.addOrder(svc.api_service_id || '1', targetLink, quantity);
    }

    const order = db.createOrder({
      userId: from.id,
      serviceId: svc.id,
      targetLink,
      quantity,
      cost,
      externalOrderId,
    });

    if (!order) {
      await this.sendMessage(chatId, '⚠️ فشل تنفيذ الطلب: رصيدك غير كافٍ أو حدث خطأ.');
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
      `💰 *المبلغ المخصوم:* \`$${cost.toFixed(2)}\`\n` +
      `💵 *الرصيد المتبقي:* \`$${remaining.toFixed(2)}\`\n`;
    if (externalOrderId) {
      successText += `🌐 *JAP Order ID:* \`#${externalOrderId}\`\n`;
    }
    await this.sendMessage(chatId, successText, undefined, 'Markdown');

    // Notify Admin
    await this.sendMessage(
      ADMIN_ID,
      `📦 *طلب خدمة جديد!*\n🔢 طلب \`#${order.id}\`\n👤 ${from.first_name || 'مستخدم'} (\`${from.id}\`)\n🏷️ ${svc.name}\n🎯 \`${targetLink}\`\n📊 الكمية: \`${quantity}\` | 💰 \`$${cost.toFixed(2)}\``,
      undefined,
      'Markdown'
    );
  }
}

export const telegramBot = new TelegramBotBridge();
