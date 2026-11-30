import express from 'express';
import { ADMIN_ID } from './config.ts';
import { db, type ServiceApiType } from './db.ts';
import { smsClient } from './services/smsService.ts';
import { smmClient } from './services/smmService.ts';
import { cancelHeroSmsOrder, replaceHeroSmsOrderNumber } from './services/smsOrderActions.ts';
import { telegramBot } from './telegramBot.ts';
import {
  calculateSmmTotalCost,
  filterHeroApps,
  filterJapServices,
} from '../src/utils/providerCatalog.ts';

export const app = express();
app.use(express.json({ limit: '2mb' }));

function resolveUserId(raw: unknown): number {
  const parsed = Number.parseInt(String(raw ?? ADMIN_ID), 10);
  if (Number.isFinite(parsed) && db.getUser(parsed)) {
    return parsed;
  }
  return ADMIN_ID;
}

// ---- Health ----
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    runtime: 'nodejs',
    bot: telegramBot.getStatus(),
    providers: {
      heroSmsConfigured: smsClient.isConfigured(),
      japConfigured: smmClient.isConfigured(),
    },
  });
});

// ---- Telegram Webhook Endpoint (for Vercel / Webhook mode) ----
app.post('/api/telegram/webhook', async (req, res) => {
  try {
    if (req.body && typeof req.body === 'object') {
      await telegramBot.handleUpdate(req.body);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[TelegramWebhook] Failed processing update:', err);
    res.status(200).json({ ok: false });
  }
});

// ---- Bootstrap State ----
app.get('/api/bootstrap', (req, res) => {
  const activeUserId = resolveUserId(req.query.userId);
  const currentUser = db.getUser(activeUserId) ?? db.getUser(ADMIN_ID)!;
  const referralStats = db.getReferralStats(currentUser.telegram_id);

  res.json({
    adminId: ADMIN_ID,
    currentUser,
    isAdmin: currentUser.telegram_id === ADMIN_ID,
    referralStats,
    referralReward: db.getReferralReward(),
    users: db.getAllUsers(),
    categories: db.getCategories(),
    services: db.getActiveServices(),
    paymentMethods: db.getPaymentMethods(),
    requiredChannels: db.getRequiredChannels(),
    settings: db.getAllSettings(),
    userOrders: db.getUserOrders(currentUser.telegram_id, 25),
    userDeposits: db.getDeposits(currentUser.telegram_id),
    bot: telegramBot.getStatus(),
    providers: {
      heroSmsConfigured: smsClient.isConfigured(),
      japConfigured: smmClient.isConfigured(),
    },
  });
});

// ---- User Registration / Demo Account Creation ----
app.post('/api/users/register', (req, res) => {
  const { firstName, username, referrerId } = req.body as {
    firstName?: string;
    username?: string;
    referrerId?: number | string;
  };
  if (!firstName || !firstName.trim()) {
    res.status(400).json({ error: 'يرجى إدخال اسم المستخدم.' });
    return;
  }
  const telegramId = Math.floor(600000000 + Math.random() * 300000000);
  const cleanRef =
    referrerId !== undefined && referrerId !== ''
      ? Number.parseInt(String(referrerId).replace(/^ref_/, '').replace(/^PLUS-/, ''), 10)
      : null;

  const user = db.getOrCreateUser(
    telegramId,
    (username || '').trim() || `user_${telegramId}`,
    firstName.trim(),
    Number.isFinite(cleanRef) ? cleanRef : null
  );
  res.status(201).json({ user });
});

// ---- Create Service Order (SMS / SMM / Manual) ----
app.post('/api/orders', async (req, res) => {
  const { userId, serviceId, targetLink, quantity } = req.body as {
    userId?: number;
    serviceId?: number;
    targetLink?: string;
    quantity?: number;
  };

  const uid = resolveUserId(userId);
  const user = db.getUser(uid);
  if (!user) {
    res.status(404).json({ error: 'المستخدم غير موجود.' });
    return;
  }
  if (user.is_banned) {
    res.status(403).json({ error: 'تم حظر هذا الحساب من تنفيذ الطلبات.' });
    return;
  }

  const svc = db.getServiceById(Number(serviceId));
  const parentCat = svc ? db.getCategoryById(svc.category_id) : null;
  if (!svc || !svc.is_active || !parentCat || !parentCat.is_active) {
    res.status(404).json({ error: 'الخدمة غير متوفرة حالياً.' });
    return;
  }

  // SMS virtual number order flow
  if (svc.api_type === 'sms') {
    if (user.balance < svc.price) {
      res.status(400).json({ error: 'رصيدك الحالي أقل من سعر هذه الخدمة. يرجى شحن الرصيد أولاً.' });
      return;
    }

    const svcNameLower = svc.name.toLowerCase();
    const smsCode = svc.name.includes('تليجرام') || svcNameLower.includes('telegram') ? 'tg' : 'wa';
    let countryCode = '0';
    let dialPrefix = '7';
    if (svc.name.includes('أمريكي') || svcNameLower.includes('usa')) {
      countryCode = '187';
      dialPrefix = '1';
    } else if (svc.name.includes('بريطاني') || svcNameLower.includes('uk')) {
      countryCode = '16';
      dialPrefix = '44';
    }

    let activationId: string;
    let phoneNumber: string;
    let providerLive = false;

    if (smsClient.isConfigured()) {
      const liveRes = await smsClient.getNumberDetailed(smsCode, countryCode);
      if (!liveRes.ok || !liveRes.data) {
        res.status(503).json({
          error: liveRes.error || 'لا تتوفر أرقام شاغرة لهذه الدولة حالياً في Hero-SMS. لم يتم خصم أي رصيد.',
        });
        return;
      }
      activationId = liveRes.data.id;
      phoneNumber = liveRes.data.phone;
      providerLive = true;
    } else {
      activationId = `SIM${Math.floor(100000 + Math.random() * 900000)}`;
      phoneNumber = `${dialPrefix}${Math.floor(2000000000 + Math.random() * 7000000000)}`;
    }

    const order = db.createOrder({
      userId: user.telegram_id,
      serviceId: svc.id,
      targetLink: `+${phoneNumber} (Act: ${activationId})`,
      quantity: 1,
      cost: svc.price,
      activationId,
      phoneNumber: `+${phoneNumber}`,
      smsServiceCode: smsCode,
      smsCountryId: countryCode,
    });

    if (!order) {
      res.status(400).json({ error: 'فشل تنفيذ الطلب بسبب عدم كفاية الرصيد.' });
      return;
    }

    const channelNotification = await telegramBot.notifyPublicChannelOfPurchase(order);

    res.status(201).json({
      order: db.getOrderById(order.id) ?? order,
      providerLive,
      channelNotification,
      remainingBalance: db.getUser(user.telegram_id)?.balance ?? 0,
    });
    return;
  }

  // SMM or Manual order flow
  const cleanTarget = (targetLink ?? '').trim();
  if (!cleanTarget) {
    res.status(400).json({ error: 'يرجى إدخال الرابط أو المعرف المستهدف لتنفيذ الخدمة.' });
    return;
  }

  const requestedQty =
    svc.max_amount > svc.min_amount ? Number.parseInt(String(quantity ?? svc.min_amount), 10) : svc.min_amount;

  if (!Number.isFinite(requestedQty) || requestedQty < svc.min_amount || requestedQty > svc.max_amount) {
    res.status(400).json({
      error: `الكمية يجب أن تكون بين ${svc.min_amount} و ${svc.max_amount}.`,
    });
    return;
  }

  const unitRate = svc.price / svc.min_amount;
  const totalCost = Math.max(0.01, Number((unitRate * requestedQty).toFixed(2)));

  if (user.balance < totalCost) {
    res.status(400).json({
      error: `رصيدك غير كافٍ! التكلفة المطلوبة $${totalCost.toFixed(2)} ورصيدك $${user.balance.toFixed(2)}.`,
    });
    return;
  }

  let externalOrderId: string | null = null;
  if (svc.api_type === 'smm' && smmClient.isConfigured() && svc.api_service_id) {
    const japRes = await smmClient.addOrderDetailed(svc.api_service_id, cleanTarget, requestedQty);
    if (!japRes.ok || !japRes.orderId) {
      res.status(502).json({
        error: japRes.error || 'تعذر تنفيذ الطلب في JustAnotherPanel. لم يتم خصم أي رصيد.',
      });
      return;
    }
    externalOrderId = japRes.orderId;
  }

  const order = db.createOrder({
    userId: user.telegram_id,
    serviceId: svc.id,
    targetLink: cleanTarget,
    quantity: requestedQty,
    cost: totalCost,
    externalOrderId,
  });

  if (!order) {
    res.status(400).json({ error: 'تعذر إنشاء الطلب.' });
    return;
  }

  const channelNotification = await telegramBot.notifyPublicChannelOfPurchase(order);

  res.status(201).json({
    order: db.getOrderById(order.id) ?? order,
    channelNotification,
    remainingBalance: db.getUser(user.telegram_id)?.balance ?? 0,
  });
});

// ---- Check SMS Activation Code ----
app.post('/api/orders/:id/check-sms', async (req, res) => {
  const orderId = Number.parseInt(req.params.id, 10);
  const order = db.getOrderById(orderId);
  if (!order || !order.activation_id) {
    res.status(404).json({ error: 'طلب الرقم غير موجود.' });
    return;
  }
  if (order.status === 'cancelled') {
    res.status(400).json({ error: 'تم إلغاء هذا الطلب مسبقاً.' });
    return;
  }
  if (order.sms_code) {
    res.json({ status: 'ok', code: order.sms_code, order });
    return;
  }

  if (smsClient.isConfigured() && !order.activation_id.startsWith('SIM')) {
    const statusRes = await smsClient.getStatusAndCode(order.activation_id);
    if (statusRes.status === 'ok' && statusRes.code) {
      await smsClient.setStatus(order.activation_id, 6);
      db.completeSmsOrder(order.id, statusRes.code);
      res.json({ status: 'ok', code: statusRes.code, order: db.getOrderById(order.id) });
      return;
    }
    res.json({ ...statusRes, order });
    return;
  }

  const simulatedCode = String(Math.floor(100000 + Math.random() * 900000));
  db.completeSmsOrder(order.id, simulatedCode);
  res.json({
    status: 'ok',
    simulated: true,
    code: simulatedCode,
    order: db.getOrderById(order.id),
  });
});

// ---- Cancel SMS Order & Refund ----
app.post('/api/orders/:id/cancel-sms', async (req, res) => {
  const orderId = Number.parseInt(req.params.id, 10);
  const result = await cancelHeroSmsOrder(orderId);
  if (result.status === 'error') {
    res.status(400).json({ error: result.error || 'تعذر إلغاء الطلب.' });
    return;
  }
  if (result.status === 'cancel_failed') {
    res.status(409).json({
      status: result.status,
      earlyCancel: result.earlyCancel,
      error: result.error || 'تعذر إلغاء الحجز لدى Hero-SMS حالياً.',
      order: result.order,
    });
    return;
  }
  if (result.status === 'code_already_arrived') {
    res.json({
      status: 'code_already_arrived',
      code: result.code,
      order: result.order,
      refundedAmount: 0,
      newBalance: db.getUser(result.order?.user_id ?? ADMIN_ID)?.balance ?? 0,
    });
    return;
  }
  res.json({
    status: 'cancelled',
    order: result.order,
    refundedAmount: result.refundedAmount ?? 0,
    newBalance: result.newBalance ?? 0,
  });
});

// ---- Instant 1-Tap Replace Hero-SMS Number ----
app.post('/api/orders/:id/replace-sms', async (req, res) => {
  const orderId = Number.parseInt(req.params.id, 10);
  const result = await replaceHeroSmsOrderNumber(orderId);
  if (result.status === 'error') {
    res.status(400).json({ error: result.error || 'تعذر استبدال الرقم.' });
    return;
  }
  if (result.status === 'cancel_failed') {
    res.status(409).json({
      status: result.status,
      earlyCancel: result.earlyCancel,
      error: result.error || 'تعذر إلغاء الحجز القديم من موقع Hero-SMS حالياً.',
      order: result.order,
    });
    return;
  }
  res.json(result);
});

// ---- Submit Deposit Request ----
app.post('/api/deposits', (req, res) => {
  const { userId, methodKey, amount, receiptNote } = req.body as {
    userId?: number;
    methodKey?: string;
    amount?: number;
    receiptNote?: string;
  };
  const uid = resolveUserId(userId);
  const user = db.getUser(uid);
  if (!user) {
    res.status(404).json({ error: 'المستخدم غير موجود.' });
    return;
  }

  const methods = db.getPaymentMethods();
  const method = methodKey ? methods[methodKey] : undefined;
  if (!method) {
    res.status(400).json({ error: 'طريقة دفع غير صالحة.' });
    return;
  }

  const parsedAmount = Number.parseFloat(String(amount ?? '0'));
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    res.status(400).json({ error: 'يرجى إدخال مبلغ شحن صحيح أكبر من 0.' });
    return;
  }

  const deposit = db.createDeposit(
    user.telegram_id,
    method.title,
    parsedAmount,
    receiptNote || 'إيصال تحويل عبر المنصة'
  );
  res.status(201).json({ deposit });
});

// ================= ADMIN ROUTES =================

app.get('/api/admin/overview', (_req, res) => {
  res.json({
    stats: db.getTotalStats(),
    dailyMetrics: db.getDailyPerformance(30),
    deposits: db.getDeposits(),
    orders: db.getAllOrders(100),
    users: db.getAllUsers(),
    categories: db.getAllCategoriesAdmin(),
    services: db.getAllServicesAdmin(true),
    paymentMethods: db.getPaymentMethods(),
    channels: db.getRequiredChannels(),
    publicChannelId: telegramBot.getPublicChannelId(),
    settings: db.getAllSettings(),
    broadcastLogs: db.getBroadcastLogs(),
    bot: telegramBot.getStatus(),
    providers: {
      heroSmsConfigured: smsClient.isConfigured(),
      japConfigured: smmClient.isConfigured(),
    },
  });
});

app.post('/api/admin/deposits/:id/approve', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const dep = db.approveDeposit(id);
  if (!dep) {
    res.status(400).json({ error: 'هذا الطلب تمت معالجته مسبقاً أو غير موجود.' });
    return;
  }
  res.json({ deposit: dep, user: db.getUser(dep.user_id) });
});

app.post('/api/admin/deposits/:id/reject', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const dep = db.rejectDeposit(id);
  if (!dep) {
    res.status(400).json({ error: 'هذا الطلب تمت معالجته مسبقاً أو غير موجود.' });
    return;
  }
  res.json({ deposit: dep });
});

app.post('/api/admin/categories', (req, res) => {
  const { name, icon, description } = req.body as {
    name?: string;
    icon?: string;
    description?: string;
  };
  if (!name || !name.trim()) {
    res.status(400).json({ error: 'يرجى إدخال اسم القسم.' });
    return;
  }
  const id = db.addCategory(name, icon || '📁', description || '');
  res.status(201).json({ category: db.getCategoryById(id) });
});

app.patch('/api/admin/categories/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const { name, icon, description, is_active } = req.body as {
    name?: string;
    icon?: string;
    description?: string;
    is_active?: boolean;
  };
  const updated = db.updateCategory(id, { name, icon, description, is_active });
  if (!updated) {
    res.status(404).json({ error: 'القسم غير موجود.' });
    return;
  }
  res.json({ category: updated });
});

app.post('/api/admin/categories/:id/toggle', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const updated = db.toggleCategoryVisibility(id);
  if (!updated) {
    res.status(404).json({ error: 'القسم غير موجود.' });
    return;
  }
  res.json({ category: updated });
});

app.delete('/api/admin/categories/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!db.deleteCategory(id)) {
    res.status(404).json({ error: 'القسم غير موجود.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/admin/services', (req, res) => {
  const { categoryId, name, description, price, minAmount, maxAmount, apiType } = req.body as {
    categoryId?: number;
    name?: string;
    description?: string;
    price?: number;
    minAmount?: number;
    maxAmount?: number;
    apiType?: ServiceApiType;
  };
  const catId = Number.parseInt(String(categoryId), 10);
  const parsedPrice = Number.parseFloat(String(price));
  if (!db.getCategoryById(catId) || !name?.trim() || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
    res.status(400).json({ error: 'يرجى التحقق من القسم واسم الخدمة والسعر.' });
    return;
  }
  const allowedType: ServiceApiType =
    apiType === 'sms' || apiType === 'smm' || apiType === 'manual' ? apiType : 'manual';
  const minAmt = Math.max(1, Number.parseInt(String(minAmount ?? 1), 10) || 1);
  const maxAmt = Math.max(minAmt, Number.parseInt(String(maxAmount ?? minAmt), 10) || minAmt);

  const id = db.addService(catId, name, description || 'تنفيذ فوري', parsedPrice, minAmt, maxAmt, allowedType);
  res.status(201).json({ service: db.getServiceById(id) });
});

app.patch('/api/admin/services/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const { name, description, price, is_active } = req.body as {
    name?: string;
    description?: string;
    price?: number;
    is_active?: boolean;
  };
  const updated = db.updateService(id, {
    name,
    description,
    price: price !== undefined ? Number.parseFloat(String(price)) : undefined,
    is_active,
  });
  if (!updated) {
    res.status(404).json({ error: 'الخدمة غير موجودة.' });
    return;
  }
  res.json({ service: updated });
});

app.post('/api/admin/services/:id/toggle', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const updated = db.toggleServiceVisibility(id);
  if (!updated) {
    res.status(404).json({ error: 'الخدمة غير موجودة.' });
    return;
  }
  res.json({ service: updated });
});

app.patch('/api/admin/services/:id/price', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const price = Number.parseFloat(String((req.body as { price?: number }).price));
  if (!Number.isFinite(price) || price < 0) {
    res.status(400).json({ error: 'يرجى إدخال سعر صالح.' });
    return;
  }
  const updated = db.updateServicePrice(id, price);
  if (!updated) {
    res.status(404).json({ error: 'الخدمة غير موجودة.' });
    return;
  }
  res.json({ service: updated });
});

app.delete('/api/admin/services/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!db.deleteService(id)) {
    res.status(404).json({ error: 'الخدمة غير موجودة.' });
    return;
  }
  res.json({ ok: true });
});

app.put('/api/admin/payment-methods/:key', (req, res) => {
  const { details, title } = req.body as { details?: string; title?: string };
  if (!details || !details.trim()) {
    res.status(400).json({ error: 'يرجى إدخال تفاصيل الحساب.' });
    return;
  }
  const updated = db.updatePaymentMethod(req.params.key, details, title);
  if (!updated) {
    res.status(404).json({ error: 'طريقة الدفع غير موجودة.' });
    return;
  }
  res.json({ paymentMethod: updated });
});

app.put('/api/admin/settings', (req, res) => {
  const allowedKeys = new Set([
    'welcome_text',
    'channel_sub_text',
    'deposit_text',
    'support_text',
    'referral_text',
    'referral_reward',
    'public_channel_id',
  ]);
  const updates = req.body as Record<string, string>;
  for (const [k, v] of Object.entries(updates)) {
    if (allowedKeys.has(k) && typeof v === 'string') {
      if (k === 'referral_reward') {
        const parsed = Number.parseFloat(v);
        if (!Number.isFinite(parsed) || parsed < 0) continue;
        db.setSetting(k, String(parsed));
      } else {
        db.setSetting(k, v.trim());
      }
    }
  }
  res.json({ settings: db.getAllSettings() });
});

app.get('/api/admin/users/lookup/:identifier', (req, res) => {
  const id = Number.parseInt(req.params.identifier, 10);
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: 'يرجى إدخال رقم آيدي صالح.' });
    return;
  }
  const user = db.findUserByIdOrAccount(id);
  if (!user) {
    res.status(404).json({ error: 'لم يتم العثور على مستخدم بهذا المعرف.' });
    return;
  }
  res.json({
    user,
    referralStats: db.getReferralStats(user.telegram_id),
    orders: db.getUserOrders(user.telegram_id, 10),
  });
});

app.post('/api/admin/users/:identifier/balance', (req, res) => {
  const id = Number.parseInt(req.params.identifier, 10);
  const amount = Number.parseFloat(String((req.body as { amount?: number }).amount));
  if (!Number.isFinite(id) || !Number.isFinite(amount)) {
    res.status(400).json({ error: 'يرجى إدخال معرف ومبلغ صحيحين.' });
    return;
  }
  const updated = db.updateBalance(id, amount);
  if (!updated) {
    res.status(400).json({ error: 'تعذر التعديل: المستخدم غير موجود أو الرصيد سيصبح سالباً.' });
    return;
  }
  res.json({ user: updated });
});

app.post('/api/admin/users/:identifier/toggle-ban', (req, res) => {
  const id = Number.parseInt(req.params.identifier, 10);
  const updated = db.toggleUserBan(id);
  if (!updated) {
    res.status(404).json({ error: 'المستخدم غير موجود.' });
    return;
  }
  res.json({ user: updated });
});

app.post('/api/admin/channels', (req, res) => {
  const { channelId, title, inviteLink } = req.body as {
    channelId?: string;
    title?: string;
    inviteLink?: string;
  };
  if (!channelId?.trim() || !title?.trim() || !inviteLink?.trim().startsWith('http')) {
    res.status(400).json({ error: 'يرجى إدخال معرف القناة والاسم ورابط دعوة يبدأ بـ https://' });
    return;
  }
  const channel = db.addRequiredChannel(channelId, title, inviteLink);
  res.status(201).json({ channel });
});

app.delete('/api/admin/channels/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!db.deleteRequiredChannel(id)) {
    res.status(404).json({ error: 'القناة غير موجودة.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/admin/broadcast', async (req, res) => {
  const { message } = req.body as { message?: string };
  if (!message || !message.trim()) {
    res.status(400).json({ error: 'يرجى كتابة نص الإذاعة.' });
    return;
  }
  const delivery = await telegramBot.sendBroadcast(message.trim());
  const log = db.addBroadcastLog(message.trim());
  res.status(201).json({ log, delivery });
});

app.post('/api/admin/providers/herosms/balance', async (_req, res) => {
  const result = await smsClient.getBalance();
  res.json(result);
});

app.post('/api/admin/providers/jap/balance', async (_req, res) => {
  const result = await smmClient.getBalance();
  res.json(result);
});

// ---- Live Full Provider Catalogs (Hero-SMS All Apps + Countries & JustAnotherPanel All Services) ----

app.get('/api/providers/herosms/apps', async (req, res) => {
  const q = String(req.query.q ?? '');
  const forceRefresh = req.query.refresh === '1';
  const [appsRes, countriesMap] = await Promise.all([
    smsClient.getServicesList(forceRefresh),
    smsClient.getCountries(forceRefresh),
  ]);
  const filtered = filterHeroApps(appsRes.apps, q);
  res.json({
    ok: appsRes.ok,
    configured: smsClient.isConfigured(),
    total: appsRes.apps.length,
    filteredTotal: filtered.length,
    countriesCount: countriesMap.size,
    marginPercent: smsClient.getProfitMargin(),
    apps: filtered,
    error: appsRes.error,
  });
});

app.get('/api/providers/herosms/countries', async (req, res) => {
  const serviceCode = String(req.query.service ?? '').trim().toLowerCase();
  const forceRefresh = req.query.refresh === '1';
  if (!serviceCode) {
    res.status(400).json({ ok: false, countries: [], error: 'يرجى تحديد كود البرنامج أولاً.' });
    return;
  }
  const result = await smsClient.getCountriesForService(serviceCode, forceRefresh);
  res.json({
    ...result,
    serviceCode,
    marginPercent: smsClient.getProfitMargin(),
  });
});

app.post('/api/providers/herosms/order', async (req, res) => {
  const { userId, serviceCode, serviceName, countryId, countryName, expectedPrice } = req.body as {
    userId?: number;
    serviceCode?: string;
    serviceName?: string;
    countryId?: string;
    countryName?: string;
    expectedPrice?: number;
  };

  const uid = resolveUserId(userId);
  const user = db.getUser(uid);
  if (!user) {
    res.status(404).json({ error: 'المستخدم غير موجود.' });
    return;
  }
  if (user.is_banned) {
    res.status(403).json({ error: 'تم حظر هذا الحساب من تنفيذ الطلبات.' });
    return;
  }

  const cleanCode = String(serviceCode ?? '').trim().toLowerCase();
  const cleanCountry = String(countryId ?? '').trim();
  if (!cleanCode || !cleanCountry) {
    res.status(400).json({ error: 'يرجى اختيار البرنامج والدولة المطلوبة.' });
    return;
  }

  if (!smsClient.isConfigured()) {
    res.status(503).json({ error: 'مفتاح Hero-SMS غير مضبوط على السيرفر.' });
    return;
  }

  // Resolve live sell price for the selected app + country
  const countriesRes = await smsClient.getCountriesForService(cleanCode);
  const matchedCountry = countriesRes.countries.find((c) => c.countryId === cleanCountry);
  const finalPrice = matchedCountry?.sellPrice ?? Math.max(0.05, Number(expectedPrice) || 0.5);

  if (user.balance < finalPrice) {
    res.status(400).json({
      error: `رصيدك غير كافٍ! سعر الرقم $${finalPrice.toFixed(2)} ورصيدك الحالي $${user.balance.toFixed(2)}.`,
    });
    return;
  }

  const liveRes = await smsClient.getNumberDetailed(cleanCode, cleanCountry);
  if (!liveRes.ok || !liveRes.data) {
    res.status(502).json({
      error: liveRes.error || 'تعذر استخراج الرقم من Hero-SMS حالياً. لم يتم خصم أي رصيد.',
    });
    return;
  }

  const resolvedAppLabel = serviceName?.trim() || cleanCode.toUpperCase();
  const resolvedCountryLabel =
    countryName?.trim() || matchedCountry?.arabicCountryName || `دولة #${cleanCountry}`;

  const order = db.createOrder({
    userId: user.telegram_id,
    serviceId: 0,
    serviceNameOverride: `رقم ${resolvedAppLabel} — ${resolvedCountryLabel}`,
    apiTypeOverride: 'sms',
    targetLink: `+${liveRes.data.phone} (Act: ${liveRes.data.id})`,
    quantity: 1,
    cost: finalPrice,
    activationId: liveRes.data.id,
    phoneNumber: `+${liveRes.data.phone}`,
    smsServiceCode: cleanCode,
    smsCountryId: cleanCountry,
  });

  if (!order) {
    res.status(400).json({ error: 'فشل تسجيل الطلب بسبب عدم كفاية الرصيد.' });
    return;
  }

  const channelNotification = await telegramBot.notifyPublicChannelOfPurchase(order);
  res.status(201).json({
    order: db.getOrderById(order.id) ?? order,
    providerLive: true,
    channelNotification,
    remainingBalance: db.getUser(user.telegram_id)?.balance ?? 0,
  });
});

app.get('/api/providers/jap/services', async (req, res) => {
  const category = String(req.query.category ?? 'all');
  const q = String(req.query.q ?? '');
  const forceRefresh = req.query.refresh === '1';
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
  const limit = Math.min(100, Math.max(10, Number.parseInt(String(req.query.limit ?? '30'), 10) || 30));

  const result = await smmClient.getServices(forceRefresh);
  const filtered = filterJapServices(result.services, category, q);
  const start = (page - 1) * limit;
  const paginated = filtered.slice(start, start + limit);

  res.json({
    ok: result.ok,
    configured: smmClient.isConfigured(),
    total: result.services.length,
    filteredTotal: filtered.length,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
    categories: result.categories,
    marginPercent: smmClient.getProfitMargin(),
    services: paginated,
    error: result.error,
  });
});

app.post('/api/providers/jap/order', async (req, res) => {
  const { userId, serviceId, targetLink, quantity } = req.body as {
    userId?: number;
    serviceId?: string | number;
    targetLink?: string;
    quantity?: number;
  };

  const uid = resolveUserId(userId);
  const user = db.getUser(uid);
  if (!user) {
    res.status(404).json({ error: 'المستخدم غير موجود.' });
    return;
  }
  if (user.is_banned) {
    res.status(403).json({ error: 'تم حظر هذا الحساب من تنفيذ الطلبات.' });
    return;
  }

  const cleanServiceId = String(serviceId ?? '').trim();
  const cleanLink = String(targetLink ?? '').trim();
  const parsedQty = Number.parseInt(String(quantity ?? '0'), 10);

  if (!cleanServiceId || !cleanLink) {
    res.status(400).json({ error: 'يرجى تحديد الخدمة وإدخال الرابط المستهدف.' });
    return;
  }

  const japService = await smmClient.getServiceById(cleanServiceId);
  if (!japService) {
    res.status(404).json({ error: 'الخدمة المطلوبة غير موجودة في قائمة JustAnotherPanel.' });
    return;
  }

  if (!Number.isFinite(parsedQty) || parsedQty < japService.min || parsedQty > japService.max) {
    res.status(400).json({
      error: `الكمية يجب أن تكون بين ${japService.min} و ${japService.max}.`,
    });
    return;
  }

  const totalCost = calculateSmmTotalCost(japService.rate, parsedQty, smmClient.getProfitMargin());
  if (user.balance < totalCost) {
    res.status(400).json({
      error: `رصيدك غير كافٍ! التكلفة المطلوبة $${totalCost.toFixed(2)} ورصيدك الحالي $${user.balance.toFixed(2)}.`,
    });
    return;
  }

  const japRes = await smmClient.addOrderDetailed(japService.service, cleanLink, parsedQty);
  if (!japRes.ok || !japRes.orderId) {
    res.status(502).json({
      error: japRes.error || 'تعذر تنفيذ الطلب في JustAnotherPanel. لم يتم خصم أي رصيد.',
    });
    return;
  }

  const order = db.createOrder({
    userId: user.telegram_id,
    serviceId: 0,
    serviceNameOverride: `[JAP #${japService.service}] ${japService.name}`,
    apiTypeOverride: 'smm',
    targetLink: cleanLink,
    quantity: parsedQty,
    cost: totalCost,
    externalOrderId: japRes.orderId,
  });

  if (!order) {
    res.status(400).json({ error: 'فشل تسجيل الطلب بسبب عدم كفاية الرصيد.' });
    return;
  }

  const channelNotification = await telegramBot.notifyPublicChannelOfPurchase(order);
  res.status(201).json({
    order: db.getOrderById(order.id) ?? order,
    externalOrderId: japRes.orderId,
    channelNotification,
    remainingBalance: db.getUser(user.telegram_id)?.balance ?? 0,
  });
});

app.post('/api/orders/:id/check-smm', async (req, res) => {
  const orderId = Number.parseInt(req.params.id, 10);
  const order = db.getOrderById(orderId);
  if (!order || !order.external_order_id) {
    res.status(404).json({ error: 'هذا الطلب غير مرتبط بمعرف طلب خارجي في JustAnotherPanel.' });
    return;
  }
  const statusRes = await smmClient.getOrderStatus(order.external_order_id);
  if (!statusRes.ok) {
    res.status(502).json({ error: statusRes.error || 'تعذر فحص حالة الطلب من JustAnotherPanel.' });
    return;
  }

  const remote = (statusRes.status || '').toLowerCase();
  if (remote.includes('complete')) {
    db.updateOrderStatus(order.id, 'completed');
  } else if (remote.includes('cancel')) {
    db.updateOrderStatus(order.id, 'cancelled');
  }

  res.json({
    ...statusRes,
    order: db.getOrderById(order.id) ?? order,
  });
});

app.post('/api/admin/providers/sync', async (req, res) => {
  const { profitMargin } = (req.body ?? {}) as { profitMargin?: number | string };
  if (profitMargin !== undefined && profitMargin !== '') {
    const parsedMargin = Number.parseFloat(String(profitMargin));
    if (Number.isFinite(parsedMargin) && parsedMargin >= 0 && parsedMargin <= 500) {
      db.setSetting('provider_profit_margin', String(parsedMargin));
    }
  }

  const [heroApps, heroCountries, japRes] = await Promise.all([
    smsClient.getServicesList(true),
    smsClient.getCountries(true),
    smmClient.getServices(true),
  ]);

  res.json({
    ok: true,
    profitMargin: smsClient.getProfitMargin(),
    heroSms: {
      ok: heroApps.ok,
      appsCount: heroApps.apps.length,
      countriesCount: heroCountries.size,
      error: heroApps.error,
    },
    jap: {
      ok: japRes.ok,
      servicesCount: japRes.services.length,
      categoriesCount: japRes.categories.length,
      error: japRes.error,
    },
  });
});
