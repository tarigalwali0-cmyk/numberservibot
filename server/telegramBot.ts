import { ADMIN_ID, BOT_TOKEN, CHANNEL_ID } from './config.ts';
import { db, type OrderRecord } from './db.ts';
import { formatPublicChannelPurchaseMessage } from './purchaseNotification.ts';

interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    chat: { id: number };
    from?: TelegramUser;
    text?: string;
  };
  callback_query?: {
    id: string;
    from: TelegramUser;
    data?: string;
    message?: { chat: { id: number }; message_id: number };
  };
}

class TelegramBotBridge {
  private running = false;
  private offset = 0;
  private botUsername = 'numberservicbot';

  isTokenConfigured(): boolean {
    return Boolean(BOT_TOKEN);
  }

  getStatus() {
    return {
      configured: this.isTokenConfigured(),
      running: this.running,
      username: this.botUsername,
    };
  }

  private async apiCall(method: string, payload: Record<string, unknown>, timeoutMs = 8000) {
    if (!BOT_TOKEN) return null;
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return (await res.json()) as { ok: boolean; result?: unknown; description?: string };
  }

  async sendBroadcast(text: string): Promise<{ sent: number; failed: number }> {
    const users = db.getAllUsers().filter((u) => !u.is_banned);
    if (!BOT_TOKEN) {
      return { sent: users.length, failed: 0 };
    }
    let sent = 0;
    let failed = 0;
    for (const user of users) {
      try {
        const res = await this.apiCall('sendMessage', { chat_id: user.telegram_id, text });
        if (res?.ok) sent += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }
    return { sent, failed };
  }

  getPublicChannelId(): string {
    const custom = db.getSetting('public_channel_id', '').trim();
    if (custom) return custom;
    if (CHANNEL_ID) return CHANNEL_ID;
    const firstRequired = db.getRequiredChannels()[0];
    return firstRequired?.channel_id ?? '';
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

    if (!channelId) {
      const error = 'لم يتم تحديد معرف القناة العامة (CHANNEL_ID).';
      db.setOrderChannelNotification(order.id, false, message, error);
      return { sent: false, channelId: '', message, error };
    }

    if (!BOT_TOKEN) {
      const error = 'BOT_TOKEN غير مضبوط (تم تسجيل رسالة القناة للمعاينة).';
      db.setOrderChannelNotification(order.id, false, message, error);
      return { sent: false, channelId, message, error };
    }

    try {
      const chatId = /^-?\d+$/.test(channelId) ? Number.parseInt(channelId, 10) : channelId;
      const res = await this.apiCall('sendMessage', {
        chat_id: chatId,
        text: message,
      });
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
    if (!BOT_TOKEN || this.running) return;
    try {
      const me = await this.apiCall('getMe', {});
      if (me?.ok && me.result && typeof me.result === 'object' && 'username' in me.result) {
        this.botUsername = String((me.result as { username?: string }).username || this.botUsername);
      }
      this.running = true;
      void this.pollLoop();
      console.log(`[TelegramBot] Long polling started as @${this.botUsername}`);
    } catch (err) {
      console.warn('[TelegramBot] Could not connect to Telegram API; continuing in web mode:', err);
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
          for (const upd of data.result as TelegramUpdate[]) {
            this.offset = upd.update_id + 1;
            await this.handleUpdate(upd);
          }
        }
      } catch {
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  private async handleUpdate(update: TelegramUpdate) {
    if (update.message?.from && update.message.text) {
      const from = update.message.from;
      const chatId = update.message.chat.id;
      const text = update.message.text.trim();

      if (text.startsWith('/start')) {
        const parts = text.split(/\s+/);
        let refId: number | null = null;
        if (parts[1]) {
          const clean = parts[1].replace(/^ref_/, '').replace(/^PLUS-/, '');
          if (/^\d+$/.test(clean)) refId = Number.parseInt(clean, 10);
        }
        const dbUser = db.getOrCreateUser(from.id, from.username || '', from.first_name || 'مستخدم', refId);
        const welcome = db
          .getSetting('welcome_text')
          .replaceAll('{name}', dbUser.first_name)
          .replaceAll('{id}', String(dbUser.account_id))
          .replaceAll('{balance}', dbUser.balance.toFixed(2))
          .replaceAll('{tg_id}', String(dbUser.telegram_id));

        const inline_keyboard = [
          [{ text: '🛍️ تصفح الأقسام والخدمات', callback_data: 'categories_menu' }],
          [
            { text: '💳 شحن الرصيد', callback_data: 'deposit_menu' },
            { text: '👤 حسابي ومحفظتي', callback_data: 'my_profile' },
          ],
          [
            { text: '📦 طلباتي الأخيرة', callback_data: 'my_orders' },
            { text: '👥 رابط الإحالة', callback_data: 'my_referral' },
          ],
        ];
        await this.apiCall('sendMessage', {
          chat_id: chatId,
          text: welcome,
          reply_markup: { inline_keyboard },
        });
      } else if (text === '/admin' && from.id === ADMIN_ID) {
        const stats = db.getTotalStats();
        await this.apiCall('sendMessage', {
          chat_id: chatId,
          text:
            `⚙️ لوحة تحكم الإدارة\n` +
            `👥 المستخدمون: ${stats.total_users}\n` +
            `📦 الطلبات: ${stats.total_orders} ($${stats.orders_volume.toFixed(2)})\n` +
            `💳 الإيداعات المقبولة: ${stats.approved_deposits} ($${stats.deposits_volume.toFixed(2)})`,
        });
      }
      return;
    }

    if (update.callback_query) {
      const cq = update.callback_query;
      await this.apiCall('answerCallbackQuery', { callback_query_id: cq.id });
      const chatId = cq.message?.chat.id;
      if (!chatId) return;

      const user = db.getOrCreateUser(cq.from.id, cq.from.username || '', cq.from.first_name || 'مستخدم');
      if (cq.data === 'categories_menu') {
        const cats = db.getCategories();
        const lines = cats.map((c) => `${c.icon} ${c.name}`).join('\n');
        await this.apiCall('sendMessage', {
          chat_id: chatId,
          text: `🛍️ الأقسام المتاحة:\n${lines}`,
        });
      } else if (cq.data === 'my_profile') {
        const ref = db.getReferralStats(user.telegram_id);
        await this.apiCall('sendMessage', {
          chat_id: chatId,
          text: `👤 حسابك:\n🆔 ID: ${user.account_id}\n💵 الرصيد: $${user.balance.toFixed(2)}\n👥 الإحالات: ${ref.count} ($${ref.earnings.toFixed(2)})`,
        });
      } else if (cq.data === 'my_orders') {
        const orders = db.getUserOrders(user.telegram_id, 5);
        const text =
          orders.length === 0
            ? '📦 ليس لديك أي طلبات بعد.'
            : orders
                .map((o) => `🔹 #${o.id} | ${o.service_name} | $${o.cost.toFixed(2)} (${o.status})`)
                .join('\n');
        await this.apiCall('sendMessage', { chat_id: chatId, text });
      } else if (cq.data === 'deposit_menu') {
        const methods = db.getPaymentMethods();
        const text = Object.values(methods)
          .map((m) => `💵 ${m.title}\n${m.details}`)
          .join('\n\n');
        await this.apiCall('sendMessage', { chat_id: chatId, text: `💳 طرق الشحن:\n\n${text}` });
      } else if (cq.data === 'my_referral') {
        const link = `https://t.me/${this.botUsername}?start=ref_${user.telegram_id}`;
        await this.apiCall('sendMessage', {
          chat_id: chatId,
          text: `👥 رابط الإحالة الخاص بك:\n${link}`,
        });
      }
    }
  }
}

export const telegramBot = new TelegramBotBridge();
