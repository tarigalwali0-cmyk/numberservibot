import {
  ADMIN_ID,
  CHANNEL_ID,
  CHANNEL_INVITE_LINK,
  CHANNEL_USERNAME,
  DEFAULT_PAYMENT_METHODS,
  REFERRAL_REWARD,
  type PaymentMethod,
} from './config.ts';
import { formatPublicChannelPurchaseMessage } from './purchaseNotification.ts';

export interface UserRecord {
  telegram_id: number;
  account_id: number;
  username: string;
  first_name: string;
  balance: number;
  referred_by: number | null;
  is_banned: boolean;
  created_at: string;
}

export interface CategoryRecord {
  id: number;
  name: string;
  icon: string;
  is_active: boolean;
}

export type ServiceApiType = 'sms' | 'smm' | 'manual';

export interface ServiceRecord {
  id: number;
  category_id: number;
  name: string;
  description: string;
  price: number;
  min_amount: number;
  max_amount: number;
  api_type: ServiceApiType;
  api_service_id: string | null;
  is_active: boolean;
}

export interface DepositRecord {
  id: number;
  user_id: number;
  user_name?: string;
  account_id?: number;
  method: string;
  amount: number;
  receipt_note: string;
  receipt_file_id: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

export interface OrderRecord {
  id: number;
  user_id: number;
  user_name?: string;
  user_account_id?: number;
  service_id: number;
  service_name?: string;
  api_type?: ServiceApiType;
  target_link: string;
  quantity: number;
  cost: number;
  status: 'pending' | 'processing' | 'completed' | 'cancelled';
  activation_id?: string | null;
  phone_number?: string | null;
  sms_code?: string | null;
  external_order_id?: string | null;
  channel_notified?: boolean;
  channel_notification_error?: string | null;
  channel_message?: string | null;
  created_at: string;
}

export interface RequiredChannelRecord {
  id: number;
  channel_id: string;
  title: string;
  invite_link: string;
  is_active: boolean;
}

export interface BroadcastLogRecord {
  id: number;
  message: string;
  recipients_count: number;
  created_at: string;
}

class InMemoryDatabase {
  private users = new Map<number, UserRecord>();
  private categories = new Map<number, CategoryRecord>();
  private services = new Map<number, ServiceRecord>();
  private deposits = new Map<number, DepositRecord>();
  private orders = new Map<number, OrderRecord>();
  private settings = new Map<string, string>();
  private requiredChannels = new Map<number, RequiredChannelRecord>();
  private broadcastLogs: BroadcastLogRecord[] = [];
  private paymentMethods: Record<string, PaymentMethod> = {};

  private nextAccountId = 1001;
  private nextCategoryId = 1;
  private nextServiceId = 1;
  private nextDepositId = 1;
  private nextOrderId = 1;
  private nextChannelId = 1;
  private nextBroadcastId = 1;

  constructor() {
    this.seedDefaults();
  }

  private seedDefaults() {
    this.paymentMethods = structuredClone(DEFAULT_PAYMENT_METHODS);

    // Seed default text settings matching original Python defaults
    this.settings.set(
      'welcome_text',
      '👋 أهلاً بك يا {name} في بوت خدمات نمبر برو! 🌟\n\n🆔 معرّف حسابك الخاص (ID): {id}\n💰 رصيدك المتوفر: ${balance}\n\nالمنصة الأولى المتكاملة لشراء وتفعيل الأرقام الافتراضية وخدمات السوشيال ميديا وشحن الألعاب.'
    );
    this.settings.set(
      'channel_sub_text',
      '⚠️ عذراً، يجب عليك الانضمام إلى القنوات والمجموعات التالية أولاً لاستخدام البوت!\n\n👇 يرجى الانضمام إلى الروابط أدناه ثم الضغط على زر «تحقق من الاشتراك»:'
    );
    this.settings.set(
      'deposit_text',
      '💳 بوابة شحن الرصيد:\nاختر طريقة الدفع المناسبة لك لإظهار بيانات التحويل، ثم أرسل بيانات/إشعار التحويل لتأكيد الإيداع في محفظتك فوراً.'
    );
    this.settings.set(
      'support_text',
      '💬 الدعم الفني وخدمة العملاء:\nإذا واجهتك أي مشكلة في شحن الرصيد أو تنفيذ الطلبات، فريق الدعم متواجد لخدمتك على مدار الساعة.\nمعرف الأدمن: {admin_id}'
    );
    this.settings.set(
      'referral_text',
      '👥 نظام الإحالة ومكافآت الأصدقاء:\nاحصل على ${reward} رصيد مجاني يُضاف لمحفظتك تلقائياً عن كل صديق ينضم عبر رابطك الخاص!\n\n🔗 رابط الدعوة: {link}'
    );
    this.settings.set('referral_reward', String(REFERRAL_REWARD));
    this.settings.set('public_channel_id', CHANNEL_ID);

    // Seed default required channel
    this.addRequiredChannel(
      CHANNEL_ID,
      `قناة @${CHANNEL_USERNAME} الرسمية`,
      CHANNEL_INVITE_LINK
    );

    // Seed default admin and demo customer accounts
    this.createSeedUser({
      telegram_id: ADMIN_ID,
      username: 'admin_owner',
      first_name: 'المشرف العام',
      balance: 25.0,
      referred_by: null,
    });
    this.createSeedUser({
      telegram_id: 500100200,
      username: 'ahmed_user',
      first_name: 'أحمد محمد',
      balance: 8.5,
      referred_by: ADMIN_ID,
    });

    // Seed exact 6 categories from database/db.py
    const catDefs: Array<[string, string]> = [
      ['أرقام واتساب وتفعيل SMS', '📱'],
      ['حسابات تليجرام جاهزة (Session/Tdata)', '✈️'],
      ['خدمات إنستغرام (متابعين ولايكات)', '📷'],
      ['خدمات تيك توك (مشاهدات ومتابعين)', '🎵'],
      ['خدمات تيليجرام (أعضاء ومشاهدات)', '📢'],
      ['شحن ألعاب (شدات ببجي وفري فاير)', '🎮'],
    ];
    const catMap = new Map<string, number>();
    for (const [name, icon] of catDefs) {
      const id = this.addCategory(name, icon);
      catMap.set(name, id);
    }

    // Seed exact 11 services from database/db.py
    const svcDefs: Array<[string, string, string, number, number, number, ServiceApiType]> = [
      ['أرقام واتساب وتفعيل SMS', 'رقم واتساب أمريكي (+1) مع كود تفعيل فوري', 'رقم مؤقت لاستلام كود واتساب لمرة واحدة', 0.5, 1, 1, 'sms'],
      ['أرقام واتساب وتفعيل SMS', 'رقم تليجرام بريطاني (+44) كود فوري', 'رقم مؤقت لاستلام كود تليجرام لمرة واحدة', 0.75, 1, 1, 'sms'],
      ['أرقام واتساب وتفعيل SMS', 'رقم واتساب روسي (+7) جاهز', 'رقم وهمي مخصص لواتساب', 0.6, 1, 1, 'sms'],
      ['حسابات تليجرام جاهزة (Session/Tdata)', 'حساب تليجرام عمر شهر مع ملف Session', 'حساب جاهز ونظيف مفعل برقم دولي', 1.2, 1, 10, 'manual'],
      ['خدمات إنستغرام (متابعين ولايكات)', 'متابعين إنستغرام مكس [ضمان 30 يوم]', 'سرعة 10K باليوم - حقيقي مكس', 0.8, 100, 50000, 'smm'],
      ['خدمات إنستغرام (متابعين ولايكات)', 'لايكات إنستغرام فورية [سريعة جداً]', 'تبدأ فوراً بدون كلمة سر', 0.2, 50, 20000, 'smm'],
      ['خدمات تيك توك (مشاهدات ومتابعين)', 'مشاهدات تيك توك فائقة السرعة [مليون مشاهدة]', 'السرعة: مليون خلال ساعة', 0.05, 1000, 1000000, 'smm'],
      ['خدمات تيك توك (مشاهدات ومتابعين)', 'متابعين تيك توك حقيقيين', 'متابعين بجودة عالية مع ضمان', 1.5, 100, 20000, 'smm'],
      ['خدمات تيليجرام (أعضاء ومشاهدات)', 'أعضاء قنوات ومجموعات تليجرام [ثابتين]', 'إضافة سريعة وأعضاء حسابات حقيقية', 0.9, 100, 25000, 'smm'],
      ['شحن ألعاب (شدات ببجي وفري فاير)', 'شحن 60 شدة ببجي موبايل (UC)', 'الشحن فوري عبر الـ ID الرسمي', 0.95, 1, 1, 'manual'],
      ['شحن ألعاب (شدات ببجي وفري فاير)', 'شحن 325 شدة ببجي موبايل (UC)', 'الشحن فوري عبر الـ ID الرسمي', 4.8, 1, 1, 'manual'],
    ];

    for (const [catName, name, desc, price, minAmount, maxAmount, apiType] of svcDefs) {
      const catId = catMap.get(catName);
      if (catId !== undefined) {
        this.addService(catId, name, desc, price, minAmount, maxAmount, apiType);
      }
    }

    // Seed initial transaction history records for immediate admin visibility
    const demoOrders: Array<{
      userId: number;
      serviceId: number;
      targetLink: string;
      quantity: number;
      cost: number;
      status: OrderRecord['status'];
      smsCode?: string;
      channelNotified: boolean;
    }> = [
      {
        userId: 500100200,
        serviceId: 1,
        targetLink: '+14155550192 (Act: SIM810244)',
        quantity: 1,
        cost: 0.5,
        status: 'completed',
        smsCode: '482910',
        channelNotified: true,
      },
      {
        userId: ADMIN_ID,
        serviceId: 5,
        targetLink: 'https://instagram.com/numberservi',
        quantity: 500,
        cost: 4.0,
        status: 'processing',
        channelNotified: true,
      },
    ];

    for (const sample of demoOrders) {
      const user = this.users.get(sample.userId);
      const svc = this.services.get(sample.serviceId);
      if (!user || !svc) continue;
      const id = this.nextOrderId++;
      this.orders.set(id, {
        id,
        user_id: user.telegram_id,
        user_name: user.first_name,
        user_account_id: user.account_id,
        service_id: svc.id,
        service_name: svc.name,
        api_type: svc.api_type,
        target_link: sample.targetLink,
        quantity: sample.quantity,
        cost: sample.cost,
        status: sample.status,
        sms_code: sample.smsCode ?? null,
        channel_notified: sample.channelNotified,
        channel_notification_error: null,
        channel_message: formatPublicChannelPurchaseMessage({
          orderId: id,
          serviceName: svc.name,
          apiType: svc.api_type,
          cost: sample.cost,
          quantity: sample.quantity,
          status: sample.status,
        }),
        created_at: new Date().toISOString(),
      });
    }
  }

  private createSeedUser(data: {
    telegram_id: number;
    username: string;
    first_name: string;
    balance: number;
    referred_by: number | null;
  }) {
    const account_id = this.nextAccountId++;
    this.users.set(data.telegram_id, {
      telegram_id: data.telegram_id,
      account_id,
      username: data.username,
      first_name: data.first_name,
      balance: data.balance,
      referred_by: data.referred_by,
      is_banned: false,
      created_at: new Date().toISOString(),
    });
  }

  // ---- Users ----
  getOrCreateUser(
    telegramId: number,
    username: string,
    firstName: string,
    referrerId: number | null = null
  ): UserRecord {
    const existing = this.users.get(telegramId);
    if (existing) {
      existing.username = username || existing.username;
      existing.first_name = firstName || existing.first_name;
      return existing;
    }

    let validReferrer: number | null = null;
    if (referrerId && referrerId !== telegramId && this.users.has(referrerId)) {
      validReferrer = referrerId;
    }

    const user: UserRecord = {
      telegram_id: telegramId,
      account_id: this.nextAccountId++,
      username: username || `user_${telegramId}`,
      first_name: firstName || 'مستخدم جديد',
      balance: 0,
      referred_by: validReferrer,
      is_banned: false,
      created_at: new Date().toISOString(),
    };
    this.users.set(telegramId, user);

    if (validReferrer !== null) {
      const reward = this.getReferralReward();
      const refUser = this.users.get(validReferrer);
      if (refUser) {
        refUser.balance = Number((refUser.balance + reward).toFixed(2));
      }
    }

    return user;
  }

  getUser(telegramId: number): UserRecord | null {
    return this.users.get(telegramId) ?? null;
  }

  findUserByIdOrAccount(identifier: number): UserRecord | null {
    const direct = this.users.get(identifier);
    if (direct) return direct;
    for (const user of this.users.values()) {
      if (user.account_id === identifier) return user;
    }
    return null;
  }

  getAllUsers(): UserRecord[] {
    return Array.from(this.users.values()).sort((a, b) => a.account_id - b.account_id);
  }

  updateBalance(identifier: number, delta: number): UserRecord | null {
    const user = this.findUserByIdOrAccount(identifier);
    if (!user) return null;
    const nextBalance = Number((user.balance + delta).toFixed(2));
    if (nextBalance < 0) return null;
    user.balance = nextBalance;
    return user;
  }

  toggleUserBan(identifier: number): UserRecord | null {
    const user = this.findUserByIdOrAccount(identifier);
    if (!user) return null;
    user.is_banned = !user.is_banned;
    return user;
  }

  getReferralReward(): number {
    const raw = Number.parseFloat(this.getSetting('referral_reward', String(REFERRAL_REWARD)));
    return Number.isFinite(raw) && raw >= 0 ? raw : REFERRAL_REWARD;
  }

  getReferralStats(telegramId: number): { count: number; earnings: number } {
    let count = 0;
    for (const user of this.users.values()) {
      if (user.referred_by === telegramId) count += 1;
    }
    const earnings = Number((count * this.getReferralReward()).toFixed(2));
    return { count, earnings };
  }

  // ---- Categories ----
  getCategories(): CategoryRecord[] {
    return Array.from(this.categories.values()).filter((c) => c.is_active);
  }

  getCategoryById(id: number): CategoryRecord | null {
    return this.categories.get(id) ?? null;
  }

  addCategory(name: string, icon = '📁'): number {
    const id = this.nextCategoryId++;
    this.categories.set(id, { id, name: name.trim(), icon: icon.trim() || '📁', is_active: true });
    return id;
  }

  deleteCategory(id: number): boolean {
    const cat = this.categories.get(id);
    if (!cat || !cat.is_active) return false;
    cat.is_active = false;
    return true;
  }

  // ---- Services ----
  getServicesByCategory(categoryId: number): ServiceRecord[] {
    return Array.from(this.services.values()).filter(
      (s) => s.category_id === categoryId && s.is_active
    );
  }

  getServiceById(id: number): ServiceRecord | null {
    return this.services.get(id) ?? null;
  }

  getAllServicesAdmin(): Array<ServiceRecord & { category_name: string; category_icon: string }> {
    const result: Array<ServiceRecord & { category_name: string; category_icon: string }> = [];
    for (const svc of this.services.values()) {
      if (!svc.is_active) continue;
      const cat = this.categories.get(svc.category_id);
      if (!cat || !cat.is_active) continue;
      result.push({
        ...svc,
        category_name: cat.name,
        category_icon: cat.icon,
      });
    }
    return result.sort((a, b) => a.category_id - b.category_id || a.id - b.id);
  }

  addService(
    categoryId: number,
    name: string,
    description: string,
    price: number,
    minAmount = 1,
    maxAmount = 100000,
    apiType: ServiceApiType = 'manual',
    apiServiceId: string | null = null
  ): number {
    const id = this.nextServiceId++;
    this.services.set(id, {
      id,
      category_id: categoryId,
      name: name.trim(),
      description: description.trim() || 'تنفيذ تلقائي وسريع',
      price: Number(price.toFixed(2)),
      min_amount: minAmount,
      max_amount: maxAmount,
      api_type: apiType,
      api_service_id: apiServiceId,
      is_active: true,
    });
    return id;
  }

  updateServicePrice(serviceId: number, newPrice: number): ServiceRecord | null {
    const svc = this.services.get(serviceId);
    if (!svc || !svc.is_active) return null;
    svc.price = Number(newPrice.toFixed(2));
    return svc;
  }

  deleteService(serviceId: number): boolean {
    const svc = this.services.get(serviceId);
    if (!svc || !svc.is_active) return false;
    svc.is_active = false;
    return true;
  }

  // ---- Deposits ----
  createDeposit(
    userId: number,
    method: string,
    amount: number,
    receiptNote: string,
    receiptFileId = 'web-receipt'
  ): DepositRecord {
    const id = this.nextDepositId++;
    const user = this.users.get(userId);
    const deposit: DepositRecord = {
      id,
      user_id: userId,
      user_name: user?.first_name ?? `User ${userId}`,
      account_id: user?.account_id ?? userId,
      method,
      amount: Number(amount.toFixed(2)),
      receipt_note: receiptNote.trim(),
      receipt_file_id: receiptFileId,
      status: 'pending',
      created_at: new Date().toISOString(),
    };
    this.deposits.set(id, deposit);
    return deposit;
  }

  getDeposit(id: number): DepositRecord | null {
    return this.deposits.get(id) ?? null;
  }

  getDeposits(userId?: number): DepositRecord[] {
    const list = Array.from(this.deposits.values());
    const filtered = userId !== undefined ? list.filter((d) => d.user_id === userId) : list;
    return filtered.sort((a, b) => b.id - a.id);
  }

  approveDeposit(depositId: number): DepositRecord | null {
    const dep = this.deposits.get(depositId);
    if (!dep || dep.status !== 'pending') return null;
    dep.status = 'approved';
    const user = this.users.get(dep.user_id);
    if (user) {
      user.balance = Number((user.balance + dep.amount).toFixed(2));
    }
    return dep;
  }

  rejectDeposit(depositId: number): DepositRecord | null {
    const dep = this.deposits.get(depositId);
    if (!dep || dep.status !== 'pending') return null;
    dep.status = 'rejected';
    return dep;
  }

  // ---- Orders ----
  createOrder(params: {
    userId: number;
    serviceId: number;
    targetLink: string;
    quantity: number;
    cost: number;
    activationId?: string | null;
    phoneNumber?: string | null;
    externalOrderId?: string | null;
  }): OrderRecord | null {
    const user = this.users.get(params.userId);
    const svc = this.services.get(params.serviceId);
    if (!user || !svc || user.is_banned || user.balance < params.cost) {
      return null;
    }

    user.balance = Number((user.balance - params.cost).toFixed(2));
    const id = this.nextOrderId++;
    const order: OrderRecord = {
      id,
      user_id: params.userId,
      user_name: user.first_name,
      user_account_id: user.account_id,
      service_id: params.serviceId,
      service_name: svc.name,
      api_type: svc.api_type,
      target_link: params.targetLink,
      quantity: params.quantity,
      cost: Number(params.cost.toFixed(2)),
      status: 'processing',
      activation_id: params.activationId ?? null,
      phone_number: params.phoneNumber ?? null,
      sms_code: null,
      external_order_id: params.externalOrderId ?? null,
      channel_notified: false,
      channel_notification_error: null,
      channel_message: null,
      created_at: new Date().toISOString(),
    };
    this.orders.set(id, order);
    return order;
  }

  setOrderChannelNotification(
    orderId: number,
    notified: boolean,
    message: string,
    error: string | null = null
  ): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order) return null;
    order.channel_notified = notified;
    order.channel_message = message;
    order.channel_notification_error = error;
    return order;
  }

  getOrderById(id: number): OrderRecord | null {
    return this.orders.get(id) ?? null;
  }

  getUserOrders(userId: number, limit = 25): OrderRecord[] {
    return Array.from(this.orders.values())
      .filter((o) => o.user_id === userId)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  getAllOrders(limit = 50): OrderRecord[] {
    return Array.from(this.orders.values())
      .map((o) => {
        const user = this.users.get(o.user_id);
        return {
          ...o,
          user_name: o.user_name ?? user?.first_name ?? `مستخدم #${o.user_id}`,
          user_account_id: o.user_account_id ?? user?.account_id ?? o.user_id,
        };
      })
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  completeSmsOrder(orderId: number, code: string): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order) return null;
    order.sms_code = code;
    order.status = 'completed';
    return order;
  }

  cancelAndRefundOrder(orderId: number): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order || order.status === 'cancelled' || order.status === 'completed') return null;
    order.status = 'cancelled';
    const user = this.users.get(order.user_id);
    if (user) {
      user.balance = Number((user.balance + order.cost).toFixed(2));
    }
    return order;
  }

  // ---- Stats ----
  getTotalStats() {
    let ordersVolume = 0;
    for (const o of this.orders.values()) {
      if (o.status !== 'cancelled') {
        ordersVolume += o.cost;
      }
    }
    let approvedDeposits = 0;
    let pendingDeposits = 0;
    let depositsVolume = 0;
    for (const d of this.deposits.values()) {
      if (d.status === 'approved') {
        approvedDeposits += 1;
        depositsVolume += d.amount;
      } else if (d.status === 'pending') {
        pendingDeposits += 1;
      }
    }
    return {
      total_users: this.users.size,
      total_orders: this.orders.size,
      orders_volume: Number(ordersVolume.toFixed(2)),
      approved_deposits: approvedDeposits,
      pending_deposits: pendingDeposits,
      deposits_volume: Number(depositsVolume.toFixed(2)),
    };
  }

  // ---- Settings & Payment Methods ----
  getSetting(key: string, fallback = ''): string {
    return this.settings.get(key) ?? fallback;
  }

  setSetting(key: string, value: string): void {
    this.settings.set(key, value);
  }

  getAllSettings(): Record<string, string> {
    return Object.fromEntries(this.settings.entries());
  }

  getPaymentMethods(): Record<string, PaymentMethod> {
    return structuredClone(this.paymentMethods);
  }

  updatePaymentMethod(key: string, details: string, title?: string): PaymentMethod | null {
    const existing = this.paymentMethods[key];
    if (!existing) return null;
    existing.details = details.trim();
    if (title && title.trim()) {
      existing.title = title.trim();
    }
    return existing;
  }

  // ---- Required Channels ----
  getRequiredChannels(): RequiredChannelRecord[] {
    return Array.from(this.requiredChannels.values()).filter((c) => c.is_active);
  }

  addRequiredChannel(channelId: string, title: string, inviteLink: string): RequiredChannelRecord {
    const id = this.nextChannelId++;
    const record: RequiredChannelRecord = {
      id,
      channel_id: channelId.trim(),
      title: title.trim(),
      invite_link: inviteLink.trim(),
      is_active: true,
    };
    this.requiredChannels.set(id, record);
    return record;
  }

  deleteRequiredChannel(id: number): boolean {
    const chan = this.requiredChannels.get(id);
    if (!chan || !chan.is_active) return false;
    chan.is_active = false;
    return true;
  }

  // ---- Broadcast ----
  addBroadcastLog(message: string): BroadcastLogRecord {
    const activeUsers = Array.from(this.users.values()).filter((u) => !u.is_banned);
    const log: BroadcastLogRecord = {
      id: this.nextBroadcastId++,
      message: message.trim(),
      recipients_count: activeUsers.length,
      created_at: new Date().toISOString(),
    };
    this.broadcastLogs.unshift(log);
    return log;
  }

  getBroadcastLogs(): BroadcastLogRecord[] {
    return this.broadcastLogs.slice(0, 20);
  }
}

export const db = new InMemoryDatabase();
