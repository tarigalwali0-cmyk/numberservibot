import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { ADMIN_ID } from './server/config.ts';
import { db, type ServiceApiType } from './server/db.ts';
import { smsClient } from './server/services/smsService.ts';
import { smmClient } from './server/services/smmService.ts';
import { telegramBot } from './server/telegramBot.ts';

const PORT = 3000;
const HOST = '0.0.0.0';

const app = express();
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
    services: db.getAllServicesAdmin(),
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
  if (!svc || !svc.is_active) {
    res.status(404).json({ error: 'الخدمة غير متوفرة حالياً.' });
    return;
  }

  // SMS virtual number order flow (ported from handlers/services_handlers.py)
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
      const liveNumber = await smsClient.getNumber(smsCode, countryCode);
      if (!liveNumber) {
        res.status(503).json({
          error: 'لا تتوفر أرقام شاغرة لهذه الدولة حالياً في Hero-SMS. لم يتم خصم أي رصيد.',
        });
        return;
      }
      activationId = liveNumber.id;
      phoneNumber = liveNumber.phone;
      providerLive = true;
    } else {
      // Preview fallback when HERO_SMS_API_KEY is not configured in environment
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
  if (svc.api_type === 'smm' && smmClient.isConfigured()) {
    externalOrderId = await smmClient.addOrder(svc.api_service_id || '1', cleanTarget, requestedQty);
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

  // Simulated OTP delivery when running in local preview mode without HERO_SMS_API_KEY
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
  const order = db.getOrderById(orderId);
  if (!order) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }
  if (order.status !== 'processing' && order.status !== 'pending') {
    res.status(400).json({ error: 'لا يمكن إلغاء هذا الطلب في حالته الحالية.' });
    return;
  }

  if (order.activation_id && smsClient.isConfigured() && !order.activation_id.startsWith('SIM')) {
    await smsClient.setStatus(order.activation_id, 8);
  }

  const cancelled = db.cancelAndRefundOrder(order.id);
  const user = db.getUser(order.user_id);
  res.json({
    order: cancelled,
    refundedAmount: order.cost,
    newBalance: user?.balance ?? 0,
  });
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
    deposits: db.getDeposits(),
    orders: db.getAllOrders(50),
    users: db.getAllUsers(),
    categories: db.getCategories(),
    services: db.getAllServicesAdmin(),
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
  const { name, icon } = req.body as { name?: string; icon?: string };
  if (!name || !name.trim()) {
    res.status(400).json({ error: 'يرجى إدخال اسم القسم.' });
    return;
  }
  const id = db.addCategory(name, icon || '📁');
  res.status(201).json({ category: db.getCategoryById(id) });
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

// ---- Frontend Serving (Vite Middleware in Dev / Static dist in Production) ----
async function startServer() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const useViteDev = process.env.VITE_DEV === '1' || !fs.existsSync(path.join(distDir, 'index.html'));

  if (useViteDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`[Number Servi Bot] Server listening on http://${HOST}:${PORT}`);
    void telegramBot.startIfConfigured();
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
