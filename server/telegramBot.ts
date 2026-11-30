import { ADMIN_ID, BOT_TOKEN, CHANNEL_ID, isPlaceholderValue } from './config.ts';
import { db, type OrderRecord, type RequiredChannelRecord } from './db.ts';
import { formatPublicChannelPurchaseMessage } from './purchaseNotification.ts';
import { smsClient } from './services/smsService.ts';
import { smmClient } from './services/smmService.ts';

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
  | { type: 'adm_add_svc' }
  | { type: 'adm_edit_price'; serviceId: number }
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
  | { type: 'adm_add_channel' };

const CACHE_TTL_MS = 10 * 60 * 1000;

class TelegramBotBridge {
  private running = false;
  private connected = false;
  private lastError: string | null = null;
  private offset = 0;
  private botUsername = 'numberservicbot';
  private conversations = new Map<number, ConversationState>();
  private channelCache = new Map<number, Map<string, number>>();
  private customTransport: TelegramTransport | null = null;

  setApiTransport(transport: TelegramTransport | null): void {
    this.customTransport = transport;
  }

  clearConversations(): void {
    this.conversations.clear();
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
    const kb: InlineKeyboard = [
      [{ text: '🛍️ تصفح الأقسام والخدمات', callback_data: 'categories_menu' }],
      [
        { text: '💳 شحن الرصيد', callback_data: 'deposit_menu' },
        { text: '👤 حسابي ومحفظتي', callback_data: 'my_profile' },
      ],
      [
        { text: '📦 طلباتي الأخيرة', callback_data: 'my_orders' },
        { text: '👥 رابط الإحالة والأرباح', callback_data: 'my_referral' },
      ],
      [{ text: '💬 الدعم الفني والاستفسارات', callback_data: 'contact_support' }],
    ];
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
      if (categories.length === 0) {
        await this.editMessage(chatId, msgId, 'لا توجد أقسام متاحة حالياً.');
        return;
      }
      const kb: InlineKeyboard = categories.map((c) => [
        { text: `${c.icon} ${c.name}`, callback_data: `cat_${c.id}` },
      ]);
      kb.push([{ text: '🔙 العودة للقائمة الرئيسية', callback_data: 'main_menu' }]);
      await this.editMessage(
        chatId,
        msgId,
        '🛍️ *الأقسام والخدمات المتوفرة:*\n━━━━━━━━━━━━━━━━━━\nاختر الفئة أو القسم الذي تريده لعرض قائمة الخدمات والأسعار:',
        kb,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('cat_')) {
      await this.answerCallback(cq.id);
      const catId = Number.parseInt(data.replace('cat_', ''), 10);
      const cat = db.getCategoryById(catId);
      if (!cat) {
        await this.editMessage(chatId, msgId, 'القسم غير موجود.');
        return;
      }
      const services = db.getServicesByCategory(catId);
      const kb: InlineKeyboard = services.map((s) => [
        { text: `${s.name} — $${s.price.toFixed(2)}`, callback_data: `svc_${s.id}` },
      ]);
      kb.push([{ text: '🔙 العودة للأقسام', callback_data: 'categories_menu' }]);
      await this.editMessage(
        chatId,
        msgId,
        `📂 *قسم: ${cat.icon} ${cat.name}*\n━━━━━━━━━━━━━━━━━━\nاختر الخدمة المطلوبة لعرض التفاصيل وتأكيد الطلب:`,
        kb,
        'Markdown'
      );
      return;
    }

    if (data.startsWith('svc_')) {
      await this.answerCallback(cq.id);
      const svcId = Number.parseInt(data.replace('svc_', ''), 10);
      const svc = db.getServiceById(svcId);
      if (!svc) {
        await this.editMessage(chatId, msgId, 'الخدمة غير متوفرة.');
        return;
      }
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
      if (!svc) {
        await this.sendMessage(chatId, 'الخدمة غير موجودة.');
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

        const numberData = await smsClient.getNumber(smsCode, countryCode);
        if (!numberData) {
          await this.sendMessage(
            chatId,
            '⚠️ نعتذر، لا تتوفر أرقام شاغرة لهذه الدولة حالياً في Hero-SMS.\nلم يتم خصم أي رصيد من حسابك.'
          );
          return;
        }

        const order = db.createOrder({
          userId: user.telegram_id,
          serviceId: svc.id,
          targetLink: `+${numberData.phone} (Act: ${numberData.id})`,
          quantity: 1,
          cost: svc.price,
          activationId: numberData.id,
          phoneNumber: `+${numberData.phone}`,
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
            '⏳ *كود التفعيل (SMS):* `بانتظار وصول الكود...`',
          [
            [{ text: '🔄 فحص كود التفعيل الآن', callback_data: `chk_sms_${numberData.id}_${order.id}` }],
            [{ text: '❌ إلغاء واسترداد الرصيد', callback_data: `cncl_sms_${numberData.id}_${order.id}` }],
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

    // ---- SMS OTP Check & Cancel ----
    if (data.startsWith('chk_sms_')) {
      const parts = data.replace('chk_sms_', '').split('_');
      const activationId = parts[0];
      const orderId = Number.parseInt(parts[1] || '0', 10);
      const res = await smsClient.getStatusAndCode(activationId);
      if (res.status === 'ok' && res.code) {
        await smsClient.setStatus(activationId, 6);
        db.completeSmsOrder(orderId, res.code);
        await this.answerCallback(cq.id, '🎉 وصل كود التفعيل!');
        await this.sendMessage(
          chatId,
          `🎉 *وصل كود التفعيل بنجاح!*\n━━━━━━━━━━━━━━━━━━\n🔢 *الكود:* \`${res.code}\`\n🔢 *رقم الطلب:* \`#${orderId}\``,
          undefined,
          'Markdown'
        );
      } else if (res.status === 'cancelled') {
        await this.answerCallback(cq.id, '⚠️ تم إلغاء هذا الرقم مسبقاً.', true);
      } else {
        await this.answerCallback(cq.id, '⏳ لم يصل الكود بعد! يرجى الانتظار والمحاولة مجدداً.', true);
      }
      return;
    }

    if (data.startsWith('cncl_sms_')) {
      const parts = data.replace('cncl_sms_', '').split('_');
      const activationId = parts[0];
      const orderId = Number.parseInt(parts[1] || '0', 10);
      await smsClient.setStatus(activationId, 8);
      const cancelled = db.cancelAndRefundOrder(orderId);
      const newBal = db.getUser(from.id)?.balance ?? 0;
      const refund = cancelled?.cost ?? 0;
      await this.answerCallback(cq.id, '✅ تم إلغاء الرقم واسترداد الرصيد بنجاح!', true);
      await this.editMessage(
        chatId,
        msgId,
        `❌ *تم إلغاء طلب الرقم #${orderId} بنجاح!*\n\n💰 *المبلغ المسترد:* \`$${refund.toFixed(2)}\`\n💵 *رصيدك الحالي:* \`$${newBal.toFixed(2)}\``,
        undefined,
        'Markdown'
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

    if (data.startsWith('adm_del_cat_')) {
      const catId = Number.parseInt(data.replace('adm_del_cat_', ''), 10);
      const ok = db.deleteCategory(catId);
      await this.answerCallback(cq.id, ok ? '✅ تم إزالة القسم بنجاح!' : 'فشل حذف القسم.', true);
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
      await this.showManageServices(chatId, msgId);
      return;
    }

    if (data.startsWith('adm_svc_opts_')) {
      await this.answerCallback(cq.id);
      const svcId = Number.parseInt(data.replace('adm_svc_opts_', ''), 10);
      const svc = db.getServiceById(svcId);
      if (!svc) return;
      await this.editMessage(
        chatId,
        msgId,
        `🏷️ *خيارات الخدمة:*\n📌 *الاسم:* ${svc.name}\n💰 *السعر:* \`$${svc.price.toFixed(2)}\`\n⚙️ *النوع:* \`${svc.api_type}\``,
        [
          [{ text: '💵 تعديل السعر', callback_data: `adm_start_edit_price_${svc.id}` }],
          [{ text: '❌ حذف الخدمة', callback_data: `adm_del_svc_${svc.id}` }],
          [{ text: '🔙 العودة لقائمة الخدمات', callback_data: 'adm_manage_services' }],
        ],
        'Markdown'
      );
      return;
    }

    if (data.startsWith('adm_del_svc_')) {
      const svcId = Number.parseInt(data.replace('adm_del_svc_', ''), 10);
      db.deleteService(svcId);
      await this.answerCallback(cq.id, '✅ تم حذف الخدمة بنجاح!', true);
      await this.showManageServices(chatId, msgId);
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
      const cats = db.getCategories();
      const catList = cats.map((c) => `• ID: ${c.id} - ${c.icon} ${c.name}`).join('\n');
      this.conversations.set(from.id, { type: 'adm_add_svc' });
      await this.sendMessage(
        chatId,
        `➕ إضافة خدمة جديدة:\n${catList}\n\nأرسل البيانات مفصولة بـ |:\n<معرف القسم> | <اسم الخدمة> | <السعر> | <الوصف>\n\nللإلغاء أرسل /cancel`
      );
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
    const categories = db.getCategories();
    let text = '📁 *لوحة إدارة الأقسام:*\n━━━━━━━━━━━━━━━━━━\n';
    if (categories.length === 0) text += '⚠️ لا يوجد أي قسم متاح حالياً.\n';
    else categories.forEach((c, idx) => (text += `${idx + 1}. ${c.icon} *${c.name}* (ID: \`${c.id}\`)\n`));

    const kb: InlineKeyboard = categories.map((c) => [
      { text: `❌ حذف قسم: ${c.icon} ${c.name}`, callback_data: `adm_del_cat_${c.id}` },
    ]);
    kb.push([{ text: '➕ إضافة قسم جديد', callback_data: 'adm_start_add_cat' }]);
    kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }]);
    await this.editMessage(chatId, msgId, text, kb, 'Markdown');
  }

  private async showManageServices(chatId: number, msgId: number): Promise<void> {
    const services = db.getAllServicesAdmin();
    const kb: InlineKeyboard = services.slice(0, 15).map((s) => [
      { text: `${s.category_icon} ${s.name} ($${s.price.toFixed(2)})`, callback_data: `adm_svc_opts_${s.id}` },
    ]);
    kb.push([{ text: '➕ إضافة خدمة جديدة', callback_data: 'adm_start_add_svc' }]);
    kb.push([{ text: '🔙 العودة للوحة الإدارة', callback_data: 'admin_dashboard' }]);
    await this.editMessage(
      chatId,
      msgId,
      `🏷️ *إدارة الخدمات والأسعار:*\nإجمالي الخدمات النشطة: \`${services.length}\` خدمة`,
      kb,
      'Markdown'
    );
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
      await this.sendMessage(chatId, `✅ تمت إضافة القسم #${id}: ${icon} ${name}`);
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
      await this.sendMessage(chatId, `✅ تمت إضافة الخدمة #${id}: ${name} ($${price.toFixed(2)})`);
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
      await this.sendMessage(chatId, `✅ تم تحديث سعر الخدمة إلى $${price.toFixed(2)} بنجاح!`);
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
    }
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
