import express from 'express';
import { ADMIN_ID } from './config.ts';
import { db, type ServiceApiType } from './db.ts';
import { smsClient } from './services/smsService.ts';
import { smmClient } from './services/smmService.ts';
import {
  cancelHeroSmsOrder,
  inferSmsCoordsFromName,
  replaceHeroSmsOrderNumber,
  runAutoReplaceWatchdogSweep,
  runDeferredCancelBackgroundWorker,
} from './services/smsOrderActions.ts';
import {
  getSmsReplacementPolicy,
  updateSmsReplacementPolicy,
  type SmsReplacementPolicy,
  type SmsReplaceReason,
} from './services/grizzlyAutoReplace.ts';
import {
  checkProviderBalance,
  getProviderApiKey,
  getProviderDefinition,
  listProviderDirectory,
  setActivePrimaryProvider,
  toggleProviderEnabled,
} from './services/providerRegistry.ts';
import {
  fetchAllProvidersCatalogSummary,
  fetchProviderFullCatalog,
  fetchProviderServiceCountries,
  fetchUnifiedAllProvidersCatalog,
  importProviderServicesToBot,
  importSmsCountryServiceToBot,
  removeSmsCountryServiceFromBot,
} from './services/multiProviderCatalogService.ts';
import {
  getSmsCountryRule,
  isCountryVisibleToCustomers,
  mutateSmsCountryRule,
  saveSmsCountryRule,
  type CountryRuleAction,
  type SmsCountryRuleMode,
} from './services/smsCountryRules.ts';
import {
  checkProviderSmmOrderStatus,
  checkProviderSmsCode,
  executeProviderSmmOrder,
  executeProviderSmsOrder,
  generateCleanUniqueSimPhone,
  parseSmsApiServiceId,
  resolveProviderForOrder,
  resolveProviderForService,
} from './services/providerOrderRouter.ts';
import { DEFAULT_SUBMENU_PROMPT, validateBotButtonInput } from './services/botMenuBuilder.ts';
import { validateBotCommandInput } from './services/botCommandsRegistry.ts';
import { validateDefaultSystemButtonPatch } from './services/defaultBotButtonsConfig.ts';
import {
  createSmsEndpointMapping,
  deleteSmsEndpointMapping,
  listAllowlistedSmsProviders,
  listSmsEndpointMappings,
  setAllSmsEndpointMappingsActive,
  updateSmsEndpointMapping,
  type CreateSmsEndpointMappingInput,
} from './services/smsProviderAbstraction.ts';
import { telegrafServiceManager } from './bot/telegrafBot.ts';
import { telegramBot } from './telegramBot.ts';
import {
  calculateSmmTotalCost,
  filterHeroApps,
  filterJapServices,
} from '../src/utils/providerCatalog.ts';
import { filterAndPaginateCatalog } from '../src/utils/multiProviderCatalog.ts';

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
    botButtons: db.getBotButtons(false),
    userOrders: db.getUserOrders(currentUser.telegram_id, 25),
    userDeposits: db.getDeposits(currentUser.telegram_id),
    replacementPolicy: getSmsReplacementPolicy(),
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

  // SMS virtual number order flow — routed to the service's exact provider API
  if (svc.api_type === 'sms') {
    if (user.balance < svc.price) {
      res.status(400).json({ error: 'رصيدك الحالي أقل من سعر هذه الخدمة. يرجى شحن الرصيد أولاً.' });
      return;
    }

    const inferred = inferSmsCoordsFromName(svc.name);
    const { serviceCode: smsCode, countryId: countryCode } = parseSmsApiServiceId(
      svc.api_service_id,
      inferred.smsCode,
      inferred.countryId
    );
    const provider = resolveProviderForService(svc);
    const providerId = provider?.id ?? 'herosms';
    const providerName = provider?.name ?? svc.provider_name ?? 'Hero-SMS';

    let activationId: string;
    let phoneNumber: string;
    let providerLive = false;
    let finalSmsCode = smsCode;
    let finalCountryId = countryCode;

    if (providerId === 'herosms' && smsClient.isConfigured()) {
      const liveRes = await smsClient.getNumberCleanDetailed(
        smsCode,
        countryCode,
        db.getAllAvoidPhones(),
        6
      );
      if (!liveRes.ok || !liveRes.data) {
        res.status(503).json({
          error:
            liveRes.error ||
            `لا تتوفر أرقام شاغرة لهذه الدولة حالياً في ${providerName}. لم يتم خصم أي رصيد.`,
        });
        return;
      }
      activationId = liveRes.data.id;
      phoneNumber = liveRes.data.phone;
      providerLive = true;
    } else {
      const execRes = await executeProviderSmsOrder(providerId, {
        serviceCode: smsCode,
        countryId: countryCode,
        allowSimulationWhenUnconfigured: true,
        avoidPhones: db.getAllAvoidPhones(),
        maxDuplicateRetries: 5,
      });
      if (!execRes.ok || !execRes.activationId || !execRes.phoneNumber) {
        res.status(503).json({
          error:
            execRes.error ||
            `لا تتوفر أرقام شاغرة لهذه الدولة حالياً في ${providerName}. لم يتم خصم أي رصيد.`,
        });
        return;
      }
      activationId = execRes.activationId;
      phoneNumber = execRes.phoneNumber;
      providerLive = execRes.providerLive;
      finalSmsCode = execRes.smsServiceCode ?? smsCode;
      finalCountryId = execRes.smsCountryId ?? countryCode;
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
  let providerId: string | null = null;
  let providerName: string | null = svc.provider_name ?? null;
  let providerLive = false;

  if (svc.api_type === 'smm') {
    const provider = resolveProviderForService(svc);
    providerId = provider?.id ?? 'jap';
    providerName = provider?.name ?? svc.provider_name ?? 'JustAnotherPanel';

    const smmRes = await executeProviderSmmOrder(providerId, {
      apiServiceId: svc.api_service_id,
      serviceName: svc.name,
      targetLink: cleanTarget,
      quantity: requestedQty,
      allowSimulationWhenUnconfigured: true,
    });

    if (!smmRes.ok) {
      res.status(502).json({
        error: smmRes.error || `تعذر تنفيذ الطلب في ${providerName}. لم يتم خصم أي رصيد.`,
      });
      return;
    }
    externalOrderId = smmRes.externalOrderId ?? null;
    providerLive = smmRes.providerLive;
  }

  const order = db.createOrder({
    userId: user.telegram_id,
    serviceId: svc.id,
    targetLink: cleanTarget,
    quantity: requestedQty,
    cost: totalCost,
    externalOrderId,
    providerId,
    providerName,
  });

  if (!order) {
    res.status(400).json({ error: 'تعذر إنشاء الطلب.' });
    return;
  }

  const channelNotification = await telegramBot.notifyPublicChannelOfPurchase(order);

  res.status(201).json({
    order: db.getOrderById(order.id) ?? order,
    providerLive,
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

  const provider = resolveProviderForOrder(order);
  const providerId = provider?.id ?? 'herosms';
  const isSimulated = order.activation_id.startsWith('SIM');

  if (!isSimulated) {
    if (providerId === 'herosms' && smsClient.isConfigured()) {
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

    if (provider && getProviderApiKey(provider)) {
      const statusRes = await checkProviderSmsCode(provider.id, order.activation_id);
      if (statusRes.status === 'ok' && statusRes.code) {
        db.completeSmsOrder(order.id, statusRes.code);
        res.json({ status: 'ok', code: statusRes.code, order: db.getOrderById(order.id) });
        return;
      }
      res.json({ ...statusRes, order });
      return;
    }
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
  const body = (req.body ?? {}) as { userId?: number };
  const requestingUserId =
    body.userId !== undefined ? resolveUserId(body.userId) : undefined;
  const result = await cancelHeroSmsOrder(orderId, {
    requestingUserId,
    isAdmin: requestingUserId === undefined || requestingUserId === ADMIN_ID,
  });
  if (result.status === 'error') {
    res.status(400).json({ error: result.error || 'تعذر إلغاء الطلب.' });
    return;
  }
  if (result.status === 'cancel_failed') {
    res.status(409).json({
      status: result.status,
      earlyCancel: result.earlyCancel,
      retryAfterSeconds: result.retryAfterSeconds,
      error: result.error || 'تعذر إلغاء الحجز لدى المزود حالياً.',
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
    providerCancelQueued: Boolean(result.providerCancelQueued),
    deferredCancelJobId: result.deferredCancelJobId,
  });
});

// ---- Instant 1-Tap Zero-Fee Replace SMS Number (GrizzlySMS & All Providers) ----
app.post('/api/orders/:id/replace-sms', async (req, res) => {
  const orderId = Number.parseInt(req.params.id, 10);
  const body = (req.body ?? {}) as {
    reason?: unknown;
    queueIfEarlyCancel?: unknown;
    userId?: number;
  };
  const validReason: SmsReplaceReason =
    body.reason === 'banned' || body.reason === 'no_code' || body.reason === 'manual'
      ? body.reason
      : 'banned';
  const requestingUserId =
    body.userId !== undefined ? resolveUserId(body.userId) : undefined;

  const result = await replaceHeroSmsOrderNumber(orderId, {
    reason: validReason,
    queueIfEarlyCancel:
      typeof body.queueIfEarlyCancel === 'boolean' ? body.queueIfEarlyCancel : undefined,
    requestingUserId,
    isAdmin: requestingUserId === undefined || requestingUserId === ADMIN_ID,
  });
  if (result.status === 'error' || result.status === 'limit_reached') {
    res.status(400).json({
      status: result.status,
      error: result.error || 'تعذر استبدال الرقم.',
      replaceCount: result.replaceCount,
      maxFreeReplacements: result.maxFreeReplacements,
    });
    return;
  }
  if (result.status === 'cancel_failed') {
    res.status(409).json({
      status: result.status,
      earlyCancel: result.earlyCancel,
      retryAfterSeconds: result.retryAfterSeconds,
      error: result.error || 'تعذر إلغاء الحجز القديم من الموقع حالياً.',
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
    botButtons: db.getBotButtons(true),
    defaultSystemButtons: db.getDefaultSystemButtonsConfig(),
    botCommands: db.getBotCommands(true),
    broadcastLogs: db.getBroadcastLogs(),
    bot: telegramBot.getStatus(),
    providers: {
      heroSmsConfigured: smsClient.isConfigured(),
      japConfigured: smmClient.isConfigured(),
    },
    providerDirectory: listProviderDirectory(),
    databaseSummary: db.getDatabaseSummary(),
  });
});

app.get('/api/admin/database/status', (_req, res) => {
  res.json({ ok: true, ...db.getDatabaseSummary() });
});

app.post('/api/admin/database/save', (_req, res) => {
  const saved = db.saveAllToDatabase();
  res.json({
    ...saved,
    categories: db.getAllCategoriesAdmin(),
    services: db.getAllServicesAdmin(true),
    botButtons: db.getBotButtons(true),
    botCommands: db.getBotCommands(true),
    defaultSystemButtons: db.getDefaultSystemButtonsConfig(),
    settings: db.getAllSettings(),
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
  const {
    categoryId,
    name,
    description,
    replyMessage,
    reply_message,
    price,
    minAmount,
    maxAmount,
    apiType,
    providerName,
    apiServiceId,
  } = req.body as {
    categoryId?: number;
    name?: string;
    description?: string;
    replyMessage?: string | null;
    reply_message?: string | null;
    price?: number;
    minAmount?: number;
    maxAmount?: number;
    apiType?: ServiceApiType;
    providerName?: string | null;
    apiServiceId?: string | null;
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
  const defaultProvider =
    allowedType === 'sms' ? 'Hero-SMS' : allowedType === 'smm' ? 'JustAnotherPanel' : 'تنفيذ مباشر';
  const resolvedProvider = providerName?.trim() || defaultProvider;
  const resolvedApiId = apiServiceId?.trim() || null;
  const rawReply = (reply_message ?? replyMessage ?? '').trim();
  if (rawReply.length > 1500) {
    res.status(400).json({ error: 'رسالة الرد المخصصة للخدمة طويلة جداً (الحد الأقصى 1500 حرف).' });
    return;
  }

  const id = db.addService(
    catId,
    name,
    description || 'تنفيذ فوري',
    parsedPrice,
    minAmt,
    maxAmt,
    allowedType,
    resolvedApiId,
    resolvedProvider,
    rawReply || null
  );
  res.status(201).json({ service: db.getServiceById(id) });
});

app.patch('/api/admin/services/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const {
    category_id,
    name,
    description,
    reply_message,
    price,
    is_active,
    api_type,
    provider_name,
    api_service_id,
  } = req.body as {
    category_id?: number;
    name?: string;
    description?: string;
    reply_message?: string | null;
    price?: number;
    is_active?: boolean;
    api_type?: ServiceApiType;
    provider_name?: string | null;
    api_service_id?: string | null;
  };
  if (reply_message !== undefined && reply_message !== null && String(reply_message).trim().length > 1500) {
    res.status(400).json({ error: 'رسالة الرد المخصصة للخدمة طويلة جداً (الحد الأقصى 1500 حرف).' });
    return;
  }
  const updated = db.updateService(id, {
    category_id: category_id !== undefined ? Number.parseInt(String(category_id), 10) : undefined,
    name,
    description,
    reply_message,
    price: price !== undefined ? Number.parseFloat(String(price)) : undefined,
    is_active,
    api_type,
    provider_name,
    api_service_id,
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

// Helper: validates a target parent button and auto-promotes non-submenu custom parents cleanly
const resolveValidParentButton = (
  parentId: number | null,
  selfId?: number
): { ok: true } | { ok: false; error: string } => {
  if (parentId == null) return { ok: true };
  if (selfId !== undefined && db.hasParentButtonCycle(selfId, parentId)) {
    return { ok: false, error: 'لا يمكن وضع الزر بداخل نفسه أو داخل أحد أزراره الفرعية.' };
  }
  const parentBtn = db.getBotButtonById(parentId);
  if (!parentBtn) {
    return { ok: false, error: 'الزر الأب المحدد غير موجود.' };
  }
  if (parentBtn.is_system || parentBtn.target_type === 'url' || parentBtn.target_type === 'builtin') {
    return {
      ok: false,
      error: 'لا يمكن إضافة خيارات فرعية داخل رابط خارجي أو زر إجراء افتراضي.',
    };
  }
  if (parentBtn.target_type !== 'submenu') {
    const promotedPrompt =
      parentBtn.reply_message?.trim() ||
      (parentBtn.target_type === 'text' ? parentBtn.target_value.trim() : '') ||
      DEFAULT_SUBMENU_PROMPT;
    db.updateBotButton(parentBtn.id, {
      target_type: 'submenu',
      target_value: promotedPrompt,
      reply_message: promotedPrompt,
    });
  }
  return { ok: true };
};

// ---- Admin Manual Bot Menu Buttons Management ----
app.get('/api/admin/bot-buttons', (_req, res) => {
  res.json({ botButtons: db.getBotButtons(true) });
});

app.post('/api/admin/bot-buttons', (req, res) => {
  const body = req.body as {
    label?: string;
    target_type?: string;
    target_value?: string;
    reply_message?: string | null;
    parent_button_id?: number | null;
    row_width?: string;
    is_active?: boolean;
  };
  const checked = validateBotButtonInput(body);
  if (!checked.ok || !checked.normalized) {
    res.status(400).json({ error: checked.error || 'بيانات الزر غير صالحة.' });
    return;
  }
  const norm = checked.normalized;
  const parentCheck = resolveValidParentButton(norm.parent_button_id);
  if (!parentCheck.ok) {
    res.status(400).json({ error: parentCheck.error });
    return;
  }
  if (norm.target_type === 'service') {
    const targetSvc = db.getServiceById(Number(norm.target_value));
    if (!targetSvc) {
      res.status(400).json({ error: 'الخدمة المحددة غير موجودة في قاعدة البيانات.' });
      return;
    }
    if (norm.is_active !== false) {
      if (!targetSvc.is_active) {
        db.updateService(targetSvc.id, { is_active: true });
      }
      const targetCat = db.getCategoryById(targetSvc.category_id);
      if (targetCat && !targetCat.is_active) {
        db.updateCategory(targetCat.id, { is_active: true });
      }
    }
  }
  if (norm.target_type === 'category') {
    const targetCat = db.getCategoryById(Number(norm.target_value));
    if (!targetCat) {
      res.status(400).json({ error: 'القسم المحدد غير موجود في قاعدة البيانات.' });
      return;
    }
    if (norm.is_active !== false && !targetCat.is_active) {
      db.updateCategory(targetCat.id, { is_active: true });
    }
  }
  if (norm.target_type === 'provider' && !getProviderDefinition(norm.target_value)) {
    res.status(400).json({ error: 'مزود الخدمة المحدد غير معروف.' });
    return;
  }

  const created = db.addBotButton(norm);
  res.status(201).json({
    button: created,
    botButtons: db.getBotButtons(true),
    services: db.getAllServicesAdmin(true),
    categories: db.getAllCategoriesAdmin(),
  });
});

app.post('/api/admin/bot-buttons/:id/link-services', (req, res) => {
  const parentId = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(parentId) || parentId <= 0) {
    res.status(400).json({ error: 'معرف الزر الفرعي غير صالح.' });
    return;
  }
  const body = (req.body ?? {}) as {
    serviceIds?: unknown;
    rowWidth?: string;
    activateHiddenTargets?: boolean;
    replyMessage?: string | null;
  };
  const serviceIds = Array.isArray(body.serviceIds)
    ? body.serviceIds.map((v) => Number.parseInt(String(v), 10)).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  if (serviceIds.length === 0) {
    res.status(400).json({ error: 'يرجى تحديد خدمة واحدة على الأقل للربط.' });
    return;
  }
  if (serviceIds.length > 50) {
    res.status(400).json({ error: 'الحد الأقصى لربط الخدمات في الدفعة الواحدة هو 50 خدمة.' });
    return;
  }

  const result = db.linkServicesToSubmenuButton(parentId, serviceIds, {
    rowWidth: body.rowWidth === 'half' ? 'half' : 'full',
    activateHiddenTargets: body.activateHiddenTargets !== false,
    replyMessage: body.replyMessage ?? null,
  });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'تعذر ربط الخدمات بالزر الفرعي.' });
    return;
  }

  res.status(201).json({
    ok: true,
    addedButtons: result.addedButtons,
    addedCount: result.addedButtons.length,
    skippedServiceIds: result.skippedServiceIds,
    activatedServiceIds: result.activatedServiceIds,
    botButtons: db.getBotButtons(true),
    services: db.getAllServicesAdmin(true),
    categories: db.getAllCategoriesAdmin(),
  });
});

app.post('/api/admin/bot-buttons/batch', (req, res) => {
  const { buttons, parent_button_id: defaultParentButtonId } = req.body as {
    parent_button_id?: number | null;
    buttons?: Array<{
      label?: string;
      target_type?: string;
      target_value?: string;
      reply_message?: string | null;
      parent_button_id?: number | null;
      row_width?: string;
      is_active?: boolean;
    }>;
  };
  if (!Array.isArray(buttons) || buttons.length === 0) {
    res.status(400).json({ error: 'يرجى تحديد زر واحد على الأقل للتطبيق.' });
    return;
  }
  if (buttons.length > 40) {
    res.status(400).json({ error: 'الحد الأقصى للدفعة الواحدة هو 40 زراً.' });
    return;
  }

  const makeScopedKey = (b: {
    parent_button_id?: number | null;
    target_type: string;
    target_value: string;
    label: string;
  }) => {
    const scope = b.parent_button_id ?? 0;
    if (b.target_type === 'submenu') {
      return `parent:${scope}:submenu:${b.label.trim().toLowerCase()}`;
    }
    return `parent:${scope}:${b.target_type}:${b.target_value.trim().toLowerCase()}`;
  };

  const existing = db.getBotButtons(true);
  const existingKeys = new Set(existing.map(makeScopedKey));
  let addedCount = 0;
  let skippedCount = 0;

  for (const item of buttons) {
    const checked = validateBotButtonInput({
      ...item,
      parent_button_id:
        item.parent_button_id !== undefined ? item.parent_button_id : defaultParentButtonId,
    });
    if (!checked.ok || !checked.normalized) {
      skippedCount += 1;
      continue;
    }
    const norm = checked.normalized;
    const parentCheck = resolveValidParentButton(norm.parent_button_id);
    if (!parentCheck.ok) {
      skippedCount += 1;
      continue;
    }
    const key = makeScopedKey(norm);
    if (existingKeys.has(key)) {
      skippedCount += 1;
      continue;
    }
    if (norm.target_type === 'service' && !db.getServiceById(Number(norm.target_value))) {
      skippedCount += 1;
      continue;
    }
    if (norm.target_type === 'category' && !db.getCategoryById(Number(norm.target_value))) {
      skippedCount += 1;
      continue;
    }
    if (norm.target_type === 'provider' && !getProviderDefinition(norm.target_value)) {
      skippedCount += 1;
      continue;
    }
    db.addBotButton(norm);
    existingKeys.add(key);
    addedCount += 1;
  }

  res.status(201).json({
    ok: true,
    addedCount,
    skippedCount,
    botButtons: db.getBotButtons(true),
  });
});

app.post('/api/admin/bot-buttons/cleanup', (_req, res) => {
  const result = db.cleanupDuplicateAndOrphanBotButtons();
  res.json({
    ok: true,
    ...result,
  });
});

app.patch('/api/admin/bot-buttons/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const existing = db.getBotButtonById(id);
  if (!existing) {
    res.status(404).json({ error: 'الزر غير موجود.' });
    return;
  }
  const body = req.body as {
    label?: string;
    target_type?: string;
    target_value?: string;
    reply_message?: string | null;
    parent_button_id?: number | null;
    row_width?: string;
    is_active?: boolean;
  };
  const merged = {
    label: body.label ?? existing.label,
    target_type: body.target_type ?? existing.target_type,
    target_value: body.target_value ?? existing.target_value,
    reply_message: body.reply_message !== undefined ? body.reply_message : existing.reply_message ?? null,
    parent_button_id:
      body.parent_button_id !== undefined ? body.parent_button_id : existing.parent_button_id ?? null,
    row_width: body.row_width ?? existing.row_width,
    is_active: body.is_active ?? existing.is_active,
  };
  const checked = validateBotButtonInput(merged);
  if (!checked.ok || !checked.normalized) {
    res.status(400).json({ error: checked.error || 'بيانات تحديث الزر غير صالحة.' });
    return;
  }
  const norm = checked.normalized;
  const parentCheck = resolveValidParentButton(norm.parent_button_id, id);
  if (!parentCheck.ok) {
    res.status(400).json({ error: parentCheck.error });
    return;
  }
  if (norm.target_type === 'service') {
    const targetSvc = db.getServiceById(Number(norm.target_value));
    if (!targetSvc) {
      res.status(400).json({ error: 'الخدمة المحددة غير موجودة.' });
      return;
    }
    if (norm.is_active !== false) {
      if (!targetSvc.is_active) {
        db.updateService(targetSvc.id, { is_active: true });
      }
      const targetCat = db.getCategoryById(targetSvc.category_id);
      if (targetCat && !targetCat.is_active) {
        db.updateCategory(targetCat.id, { is_active: true });
      }
    }
  }
  if (norm.target_type === 'category') {
    const targetCat = db.getCategoryById(Number(norm.target_value));
    if (!targetCat) {
      res.status(400).json({ error: 'القسم المحدد غير موجود.' });
      return;
    }
    if (norm.is_active !== false && !targetCat.is_active) {
      db.updateCategory(targetCat.id, { is_active: true });
    }
  }
  if (norm.target_type === 'provider' && !getProviderDefinition(norm.target_value)) {
    res.status(400).json({ error: 'مزود الخدمة المحدد غير معروف.' });
    return;
  }

  const updated = db.updateBotButton(id, norm);
  res.json({ button: updated, botButtons: db.getBotButtons(true) });
});

app.post('/api/admin/bot-buttons/:id/toggle', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const updated = db.toggleBotButtonVisibility(id);
  if (!updated) {
    res.status(404).json({ error: 'الزر غير موجود.' });
    return;
  }
  res.json({ button: updated, botButtons: db.getBotButtons(true) });
});

app.post('/api/admin/bot-buttons/:id/move', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const { direction } = req.body as { direction?: string };
  if (direction !== 'up' && direction !== 'down') {
    res.status(400).json({ error: 'اتجاه التحريك غير صالح (up أو down).' });
    return;
  }
  if (!db.getBotButtonById(id)) {
    res.status(404).json({ error: 'الزر غير موجود.' });
    return;
  }
  const botButtons = db.moveBotButton(id, direction);
  res.json({ botButtons });
});

app.delete('/api/admin/bot-buttons/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!db.deleteBotButton(id)) {
    res.status(404).json({ error: 'الزر غير موجود.' });
    return;
  }
  res.json({ ok: true, botButtons: db.getBotButtons(true) });
});

app.post('/api/admin/bot-buttons/clear-all', (_req, res) => {
  const result = db.clearAllBotButtons();
  res.json({ ok: true, ...result });
});

app.delete('/api/admin/bot-buttons', (_req, res) => {
  const result = db.clearAllBotButtons();
  res.json({ ok: true, ...result });
});

app.post('/api/admin/bot-buttons/reset-defaults', (_req, res) => {
  const botButtons = db.resetDefaultBotButtons();
  res.json({ ok: true, botButtons, settings: db.getAllSettings() });
});

app.get('/api/admin/default-buttons', (_req, res) => {
  const botButtons = db.getBotButtons(true);
  res.json({
    defaultSystemButtons: db.getDefaultSystemButtonsConfig(),
    defaultMainButtons: botButtons.filter((b) => b.is_system),
  });
});

app.post('/api/admin/bot-buttons/bulk-default', (req, res) => {
  const { is_active } = (req.body ?? {}) as { is_active?: unknown };
  const botButtons = db.bulkToggleDefaultMainButtons(Boolean(is_active));
  res.json({
    ok: true,
    botButtons,
    settings: db.getAllSettings(),
  });
});

app.patch('/api/admin/default-buttons/system', (req, res) => {
  const body = (req.body ?? {}) as {
    group?: unknown;
    key?: unknown;
    label?: unknown;
    is_active?: unknown;
  };
  const group = body.group === 'sms_order' || body.group === 'nav' ? body.group : null;
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  if (!group || !key) {
    res.status(400).json({ error: 'يرجى تحديد المجموعة ومفتاح الزر الافتراضي.' });
    return;
  }
  const checked = validateDefaultSystemButtonPatch({
    label: body.label,
    is_active: body.is_active,
  });
  if (!checked.ok) {
    res.status(400).json({ error: checked.error || 'بيانات التعديل غير صالحة.' });
    return;
  }
  const updated = db.updateDefaultSystemButton(group, key, {
    label: checked.label,
    is_active: checked.is_active,
  });
  if (!updated) {
    res.status(404).json({ error: 'الزر الافتراضي المطلوب غير موجود.' });
    return;
  }
  res.json({ ok: true, defaultSystemButtons: updated });
});

app.post('/api/admin/default-buttons/reset-all', (_req, res) => {
  const botButtons = db.resetDefaultBotButtons();
  const defaultSystemButtons = db.resetDefaultSystemButtonsConfig();
  res.json({
    ok: true,
    botButtons,
    defaultSystemButtons,
    settings: db.getAllSettings(),
  });
});

// ---- Admin Core & Custom Telegram Slash Commands ----
app.get('/api/admin/bot-commands', (_req, res) => {
  res.json({ botCommands: db.getBotCommands(true) });
});

app.post('/api/admin/bot-commands', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const checked = validateBotCommandInput(body);
  if (!checked.ok || !checked.normalized) {
    res.status(400).json({ error: checked.error || 'بيانات الأمر غير صالحة.' });
    return;
  }
  const norm = checked.normalized;
  if (norm.action_type === 'category' && !db.getCategoryById(Number(norm.action_value))) {
    res.status(400).json({ error: 'القسم المحدد غير موجود.' });
    return;
  }
  if (norm.action_type === 'service' && !db.getServiceById(Number(norm.action_value))) {
    res.status(400).json({ error: 'الخدمة المحددة غير موجودة.' });
    return;
  }
  if (norm.action_type === 'provider' && !getProviderDefinition(norm.action_value)) {
    res.status(400).json({ error: 'المزود المحدد غير معروف.' });
    return;
  }

  const command = db.addBotCommand(norm);
  res.status(201).json({ command, botCommands: db.getBotCommands(true) });
});

app.patch('/api/admin/bot-commands/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const existing = db.getBotCommandById(id);
  if (!existing) {
    res.status(404).json({ error: 'الأمر غير موجود.' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const merged = {
    command: body.command ?? existing.command,
    description: body.description ?? existing.description,
    action_type: body.action_type ?? existing.action_type,
    action_value: body.action_value ?? existing.action_value,
    reply_message: body.reply_message !== undefined ? body.reply_message : existing.reply_message ?? null,
    scope: body.scope ?? existing.scope,
    is_active: body.is_active ?? existing.is_active,
  };
  const checked = validateBotCommandInput(merged);
  if (!checked.ok || !checked.normalized) {
    res.status(400).json({ error: checked.error || 'بيانات التحديث غير صالحة.' });
    return;
  }
  const norm = checked.normalized;
  if (norm.action_type === 'category' && !db.getCategoryById(Number(norm.action_value))) {
    res.status(400).json({ error: 'القسم المحدد غير موجود.' });
    return;
  }
  if (norm.action_type === 'service' && !db.getServiceById(Number(norm.action_value))) {
    res.status(400).json({ error: 'الخدمة المحددة غير موجودة.' });
    return;
  }
  if (norm.action_type === 'provider' && !getProviderDefinition(norm.action_value)) {
    res.status(400).json({ error: 'المزود المحدد غير معروف.' });
    return;
  }

  const updated = db.updateBotCommand(id, norm);
  res.json({ command: updated, botCommands: db.getBotCommands(true) });
});

app.post('/api/admin/bot-commands/:id/toggle', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const updated = db.toggleBotCommandActive(id);
  if (!updated) {
    res.status(404).json({ error: 'الأمر غير موجود.' });
    return;
  }
  res.json({ command: updated, botCommands: db.getBotCommands(true) });
});

app.post('/api/admin/bot-commands/:id/move', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const { direction } = (req.body ?? {}) as { direction?: string };
  if (direction !== 'up' && direction !== 'down') {
    res.status(400).json({ error: 'اتجاه التحريك غير صالح.' });
    return;
  }
  if (!db.getBotCommandById(id)) {
    res.status(404).json({ error: 'الأمر غير موجود.' });
    return;
  }
  const botCommands = db.moveBotCommand(id, direction);
  res.json({ botCommands });
});

app.delete('/api/admin/bot-commands/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!db.deleteBotCommand(id)) {
    res.status(404).json({ error: 'الأمر غير موجود.' });
    return;
  }
  res.json({ ok: true, botCommands: db.getBotCommands(true) });
});

app.post('/api/admin/bot-commands/sync-telegram', async (_req, res) => {
  const result = await telegramBot.syncCommandsWithTelegram();
  res.json(result);
});

app.post('/api/admin/bot-commands/reset-defaults', (_req, res) => {
  const botCommands = db.resetDefaultBotCommands();
  res.json({ ok: true, botCommands });
});

// ---- Step-by-Step Telegram Bot UI Builder Endpoints ----
app.post('/api/admin/wizard/create-section-button', (req, res) => {
  const body = (req.body ?? {}) as {
    label?: string;
    icon?: string;
    description?: string;
    rowWidth?: string;
    replyMessage?: string | null;
    existingCategoryId?: number;
  };
  const label = String(body.label ?? '').trim();
  const icon = String(body.icon ?? '📱').trim() || '📱';
  const description =
    String(body.description ?? '').trim() ||
    `خدمات ${label || 'القسم المخصص'} المربوطة مباشرة عبر لوحة التحكم.`;
  const rowWidth = body.rowWidth === 'half' ? 'half' : 'full';
  const replyMessage = body.replyMessage ? String(body.replyMessage).trim() : null;

  let category =
    body.existingCategoryId && Number.isFinite(Number(body.existingCategoryId))
      ? db.getCategoryById(Number(body.existingCategoryId))
      : null;

  if (!category) {
    if (!label) {
      res.status(400).json({ error: 'يرجى إدخال اسم الزر الرئيسي (مثل: شراء أرقام واتساب).' });
      return;
    }
    const newCatId = db.addCategory(label, icon, description);
    category = db.getCategoryById(newCatId);
  }

  if (!category) {
    res.status(400).json({ error: 'تعذر إنشاء القسم المرتبط بالزر.' });
    return;
  }

  const buttonLabel = label || `${category.icon} ${category.name}`;
  const existingBtn = db
    .getBotButtons(true)
    .find((b) => b.target_type === 'category' && b.target_value.trim() === String(category!.id));

  const button = existingBtn
    ? db.updateBotButton(existingBtn.id, {
        label: buttonLabel,
        row_width: rowWidth,
        reply_message: replyMessage,
        is_active: true,
      })
    : db.addBotButton({
        label: buttonLabel,
        target_type: 'category',
        target_value: String(category.id),
        reply_message: replyMessage,
        row_width: rowWidth,
        is_active: true,
      });

  res.status(201).json({
    ok: true,
    category,
    button,
    categories: db.getAllCategoriesAdmin(),
    botButtons: db.getBotButtons(true),
  });
});

app.post('/api/admin/wizard/test-bot-flow', async (req, res) => {
  const body = (req.body ?? {}) as {
    categoryId?: number;
    serviceId?: number;
    commandText?: string;
  };
  const result = await telegramBot.testBotButtonAndServicesFlow({
    categoryId:
      body.categoryId !== undefined && Number.isFinite(Number(body.categoryId))
        ? Number(body.categoryId)
        : undefined,
    serviceId:
      body.serviceId !== undefined && Number.isFinite(Number(body.serviceId))
        ? Number(body.serviceId)
        : undefined,
    commandText: body.commandText ? String(body.commandText) : undefined,
  });
  res.json(result);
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
    'categories_menu_text',
    'show_herosms_section',
    'show_jap_section',
    'herosms_section_label',
    'herosms_section_text',
    'jap_section_label',
    'jap_section_text',
    'provider_profit_margin',
    'studio_countries_json',
  ]);
  const updates = req.body as Record<string, unknown>;
  for (const [k, rawVal] of Object.entries(updates)) {
    if (!allowedKeys.has(k) || typeof rawVal !== 'string') continue;
    const v = rawVal.trim();
    if (k === 'referral_reward') {
      const parsed = Number.parseFloat(v);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500) continue;
      db.setSetting(k, String(parsed));
    } else if (k === 'provider_profit_margin') {
      const parsed = Number.parseFloat(v);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500) continue;
      db.setSetting(k, String(parsed));
    } else if (k === 'show_herosms_section' || k === 'show_jap_section') {
      db.setSetting(k, v === '0' ? '0' : '1');
      db.syncSystemSectionSettingToBotButton(k, db.getSetting(k));
    } else if (k === 'studio_countries_json') {
      try {
        const parsed = JSON.parse(v);
        if (Array.isArray(parsed) && parsed.length > 0 && parsed.length <= 200) {
          db.setSetting(k, JSON.stringify(parsed));
        }
      } catch {
        // Ignore malformed JSON
      }
    } else if (v.length <= 2500) {
      db.setSetting(k, v);
      if (k === 'herosms_section_label' || k === 'jap_section_label') {
        db.syncSystemSectionSettingToBotButton(k, db.getSetting(k));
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
  const result = await checkProviderBalance('herosms');
  res.json(result);
});

app.post('/api/admin/providers/jap/balance', async (_req, res) => {
  const result = await checkProviderBalance('jap');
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
  const includeHidden = req.query.includeHidden === '1';
  if (!serviceCode) {
    res.status(400).json({ ok: false, countries: [], error: 'يرجى تحديد كود البرنامج أولاً.' });
    return;
  }
  const result = await smsClient.getCountriesForService(serviceCode, forceRefresh);
  const rule = getSmsCountryRule('herosms', serviceCode);
  const filtered = includeHidden
    ? result.countries
    : result.countries.filter((c) => isCountryVisibleToCustomers(c.countryId, rule));
  res.json({
    ...result,
    countries: filtered,
    countryRule: rule,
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

  const liveRes = await smsClient.getNumberCleanDetailed(
    cleanCode,
    cleanCountry,
    db.getAllAvoidPhones(),
    6
  );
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
    providerId: 'herosms',
    providerName: smsClient.getActiveProviderName(),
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
    providerId: 'jap',
    providerName: smmClient.getActiveProviderName(),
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
    res.status(404).json({ error: 'هذا الطلب غير مرتبط بمعرف طلب خارجي لدى مزود السوشيال.' });
    return;
  }
  const provider = resolveProviderForOrder(order);
  const providerId = provider?.id ?? 'jap';
  const statusRes =
    providerId === 'jap'
      ? await smmClient.getOrderStatus(order.external_order_id)
      : await checkProviderSmmOrderStatus(providerId, order.external_order_id);

  if (!statusRes.ok) {
    res.status(502).json({
      error: statusRes.error || `تعذر فحص حالة الطلب من ${provider?.name ?? 'مزود السوشيال'}.`,
    });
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

// ---- Multi-Provider Directory, Live Balance Check, Activation & Toggle ----
app.get('/api/admin/providers', (_req, res) => {
  res.json({ providers: listProviderDirectory() });
});

app.post('/api/admin/providers/:id/balance', async (req, res) => {
  const providerId = String(req.params.id ?? '').trim().toLowerCase();
  const result = await checkProviderBalance(providerId);
  res.json(result);
});

app.post('/api/admin/providers/:id/activate', (req, res) => {
  const providerId = String(req.params.id ?? '').trim().toLowerCase();
  const result = setActivePrimaryProvider(providerId);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  if (result.provider.category === 'sms') {
    smsClient.clearCache();
  } else {
    smmClient.clearCache();
  }
  res.json({
    ok: true,
    provider: result.provider,
    providerDirectory: listProviderDirectory(),
  });
});

app.post('/api/admin/providers/:id/toggle', (req, res) => {
  const providerId = String(req.params.id ?? '').trim().toLowerCase();
  const updated = toggleProviderEnabled(providerId);
  if (!updated) {
    res.status(404).json({ error: 'المزود غير موجود.' });
    return;
  }
  res.json({
    ok: true,
    provider: updated,
    providerDirectory: listProviderDirectory(),
  });
});

// ---- Unified Multi-Provider Live API Catalogs (All 9 API-Linked Websites) ----
app.get('/api/providers/catalog-summary', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const summary = await fetchAllProvidersCatalogSummary(forceRefresh);
  const totalLiveServices = summary.reduce((acc, s) => acc + s.totalServices, 0);
  res.json({ ok: true, totalLiveServices, providers: summary });
});

app.get('/api/providers/catalog-all', async (req, res) => {
  const providerId = String(req.query.provider ?? 'all').trim().toLowerCase();
  const rawType = String(req.query.type ?? 'all').trim().toLowerCase();
  const serviceType: 'all' | 'sms' | 'smm' =
    rawType === 'sms' || rawType === 'smm' ? rawType : 'all';
  const rawImported = String(req.query.imported ?? 'all').trim().toLowerCase();
  const importedFilter: 'all' | 'imported' | 'not_imported' =
    rawImported === 'imported' || rawImported === 'not_imported' ? rawImported : 'all';
  const category = String(req.query.category ?? 'all');
  const q = String(req.query.q ?? '');
  const forceRefresh = req.query.refresh === '1';
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
  const rawLimit = String(req.query.limit ?? '30').trim().toLowerCase();
  const limit =
    rawLimit === 'all'
      ? 200
      : Math.min(200, Math.max(10, Number.parseInt(rawLimit, 10) || 30));

  const result = await fetchUnifiedAllProvidersCatalog({
    providerId,
    serviceType,
    importedFilter,
    category,
    q,
    page,
    limit,
    forceRefresh,
  });
  res.json(result);
});

app.get('/api/providers/catalog/:providerId', async (req, res) => {
  const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
  const category = String(req.query.category ?? 'all');
  const q = String(req.query.q ?? '');
  const forceRefresh = req.query.refresh === '1';
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
  const rawLimit = String(req.query.limit ?? '24').trim().toLowerCase();
  const limit =
    rawLimit === 'all'
      ? 500
      : Math.min(500, Math.max(10, Number.parseInt(rawLimit, 10) || 24));

  const catalog = await fetchProviderFullCatalog(providerId, forceRefresh);
  const paged = filterAndPaginateCatalog(catalog.items, { category, q, page, limit });

  res.json({
    ok: catalog.ok,
    providerId: catalog.providerId,
    providerName: catalog.providerName,
    categoryType: catalog.categoryType,
    configured: catalog.configured,
    publicCatalogAvailable: catalog.publicCatalogAvailable,
    liveApi: catalog.liveApi,
    isFallbackPreview: catalog.isFallbackPreview,
    envVar: catalog.envVar,
    marginPercent: catalog.marginPercent,
    error: catalog.error,
    ...paged,
  });
});

app.get('/api/providers/catalog/:providerId/countries', async (req, res) => {
  const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
  const serviceId = String(req.query.service ?? '').trim();
  const forceRefresh = req.query.refresh === '1';
  const includeHidden = req.query.includeHidden === '1';

  const result = await fetchProviderServiceCountries(
    providerId,
    serviceId,
    forceRefresh,
    fetch,
    includeHidden
  );
  res.json({
    ...result,
    providerId,
    serviceId,
  });
});

app.post('/api/providers/catalog/:providerId/order', async (req, res) => {
  const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
  const def = getProviderDefinition(providerId);
  if (!def) {
    res.status(404).json({ error: 'المزود غير معروف.' });
    return;
  }

  const { userId, serviceId, serviceName, countryId, countryName, targetLink, quantity, unitPrice } =
    req.body as {
      userId?: number;
      serviceId?: string;
      serviceName?: string;
      countryId?: string;
      countryName?: string;
      targetLink?: string;
      quantity?: number;
      unitPrice?: number;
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
  const cleanServiceName = String(serviceName ?? cleanServiceId).trim();
  if (!cleanServiceId || !cleanServiceName) {
    res.status(400).json({ error: 'يرجى تحديد الخدمة المطلوبة.' });
    return;
  }

  const safePrice = Math.max(0.05, Number(unitPrice) || 0.5);

  if (def.category === 'sms') {
    if (user.balance < safePrice) {
      res.status(400).json({
        error: `رصيدك غير كافٍ! سعر الرقم $${safePrice.toFixed(2)} ورصيدك $${user.balance.toFixed(2)}.`,
      });
      return;
    }

    const inferred = inferSmsCoordsFromName(`${cleanServiceName} ${countryName ?? ''}`);
    const resolvedCountryId = String(countryId ?? '').trim() || inferred.countryId;

    if (uid !== ADMIN_ID) {
      const countryRule = getSmsCountryRule(def.id, cleanServiceId);
      if (!isCountryVisibleToCustomers(resolvedCountryId, countryRule)) {
        res.status(403).json({
          error: 'هذه الدولة غير مفعّلة حالياً من قبل الإدارة لهذا التطبيق.',
        });
        return;
      }
    }

    const execRes = await executeProviderSmsOrder(def.id, {
      serviceCode: cleanServiceId.toLowerCase(),
      countryId: resolvedCountryId,
      allowSimulationWhenUnconfigured: true,
      avoidPhones: db.getAllAvoidPhones(),
      maxDuplicateRetries: 5,
    });
    if (!execRes.ok || !execRes.activationId || !execRes.phoneNumber) {
      res.status(502).json({
        error: execRes.error || `تعذر حجز الرقم من ${def.name} حالياً. لم يتم خصم أي رصيد.`,
      });
      return;
    }

    const label = countryName
      ? `[${def.name}] رقم ${cleanServiceName} — ${countryName}`
      : `[${def.name}] رقم ${cleanServiceName}`;

    const order = db.createOrder({
      userId: user.telegram_id,
      serviceId: 0,
      serviceNameOverride: label,
      apiTypeOverride: 'sms',
      targetLink: `+${execRes.phoneNumber} (Act: ${execRes.activationId})`,
      quantity: 1,
      cost: safePrice,
      activationId: execRes.activationId,
      phoneNumber: `+${execRes.phoneNumber}`,
      smsServiceCode: execRes.smsServiceCode ?? cleanServiceId.toLowerCase(),
      smsCountryId: execRes.smsCountryId ?? resolvedCountryId,
      providerId: def.id,
      providerName: def.name,
    });
    if (!order) {
      res.status(400).json({ error: 'فشل إنشاء الطلب بسبب عدم كفاية الرصيد.' });
      return;
    }
    const channelNotification = await telegramBot.notifyPublicChannelOfPurchase(order);
    res.status(201).json({
      order: db.getOrderById(order.id) ?? order,
      providerLive: execRes.providerLive,
      channelNotification,
      remainingBalance: db.getUser(user.telegram_id)?.balance ?? 0,
    });
    return;
  }

  // SMM direct order (real API v2 execution across JAP, Peakerr, SMMKings, BulkFollows)
  const cleanTarget = String(targetLink ?? '').trim();
  if (!cleanTarget) {
    res.status(400).json({ error: 'يرجى إدخال الرابط أو الحساب المستهدف.' });
    return;
  }
  const parsedQty = Math.max(1, Number.parseInt(String(quantity ?? 100), 10) || 100);
  const totalCost = Math.max(0.01, Number(((safePrice / 1000) * parsedQty).toFixed(2)));
  if (user.balance < totalCost) {
    res.status(400).json({
      error: `رصيدك غير كافٍ! التكلفة المطلوبة $${totalCost.toFixed(2)} ورصيدك $${user.balance.toFixed(2)}.`,
    });
    return;
  }

  const smmRes = await executeProviderSmmOrder(def.id, {
    apiServiceId: cleanServiceId,
    serviceName: cleanServiceName,
    targetLink: cleanTarget,
    quantity: parsedQty,
    allowSimulationWhenUnconfigured: true,
  });
  if (!smmRes.ok) {
    res.status(502).json({
      error: smmRes.error || `تعذر إرسال الطلب إلى ${def.name}. لم يتم خصم أي رصيد.`,
    });
    return;
  }

  const order = db.createOrder({
    userId: user.telegram_id,
    serviceId: 0,
    serviceNameOverride: `[${def.name} #${cleanServiceId}] ${cleanServiceName}`,
    apiTypeOverride: 'smm',
    targetLink: cleanTarget,
    quantity: parsedQty,
    cost: totalCost,
    externalOrderId: smmRes.externalOrderId ?? null,
    providerId: def.id,
    providerName: def.name,
  });
  if (!order) {
    res.status(400).json({ error: 'فشل تسجيل الطلب.' });
    return;
  }
  const channelNotification = await telegramBot.notifyPublicChannelOfPurchase(order);
  res.status(201).json({
    order: db.getOrderById(order.id) ?? order,
    providerLive: smmRes.providerLive,
    externalOrderId: smmRes.externalOrderId ?? null,
    channelNotification,
    remainingBalance: db.getUser(user.telegram_id)?.balance ?? 0,
  });
});

app.post('/api/admin/providers/catalog/:providerId/import', async (req, res) => {
  const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
  const {
    items,
    importTopCount,
    categoryId,
    customName,
    replyMessage,
    addToMainMenu,
    buttonLabel,
    buttonRowWidth,
  } = (req.body ?? {}) as {
    items?: Array<{
      id: string;
      name: string;
      category?: string;
      price: number;
      min?: number;
      max?: number;
      replyMessage?: string | null;
    }>;
    importTopCount?: number;
    categoryId?: number;
    customName?: string;
    replyMessage?: string | null;
    addToMainMenu?: boolean;
    buttonLabel?: string;
    buttonRowWidth?: 'full' | 'half';
  };

  let targetItems = items;
  if ((!targetItems || targetItems.length === 0) && importTopCount && importTopCount > 0) {
    const catalog = await fetchProviderFullCatalog(providerId, false);
    if (!catalog.ok || catalog.items.length === 0) {
      res.status(400).json({ error: catalog.error || 'لا توجد خدمات متاحة للاستيراد من هذا المزود حالياً.' });
      return;
    }
    const count = Math.min(100, Math.max(1, Number.parseInt(String(importTopCount), 10) || 15));
    targetItems = catalog.items.slice(0, count).map((it) => ({
      id: it.id,
      name: it.name,
      category: it.category,
      price: it.sellPrice > 0 ? it.sellPrice : 0.65,
      min: it.min,
      max: it.max,
    }));
  }

  const parsedCategoryId =
    categoryId !== undefined && Number.isFinite(Number(categoryId))
      ? Number(categoryId)
      : undefined;

  const result = importProviderServicesToBot(providerId, targetItems ?? [], {
    categoryId: parsedCategoryId,
    customName,
    replyMessage,
    addToMainMenu: Boolean(addToMainMenu),
    buttonLabel,
    buttonRowWidth: buttonRowWidth === 'full' ? 'full' : 'half',
  });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'تعذر استيراد الخدمات.' });
    return;
  }
  res.status(201).json({
    ...result,
    botButtons: db.getBotButtons(true),
  });
});

app.put('/api/admin/providers/catalog/:providerId/country-rules', (req, res) => {
  const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
  const def = getProviderDefinition(providerId);
  if (!def || def.category !== 'sms') {
    res.status(404).json({ error: 'مزود الأرقام غير معروف.' });
    return;
  }

  const { serviceId, action, countryId, mode } = (req.body ?? {}) as {
    serviceId?: string;
    action?: CountryRuleAction;
    countryId?: string;
    mode?: SmsCountryRuleMode;
  };
  const cleanSvc = String(serviceId ?? '').trim().toLowerCase();
  if (!cleanSvc) {
    res.status(400).json({ error: 'يرجى تحديد التطبيق (serviceId).' });
    return;
  }

  const allowedActions: CountryRuleAction[] = [
    'set_mode',
    'allow',
    'allow_only_this',
    'remove',
    'restore',
    'reset',
  ];
  const safeAction: CountryRuleAction =
    action && allowedActions.includes(action) ? action : 'set_mode';

  const current = getSmsCountryRule(def.id, cleanSvc);
  const next = mutateSmsCountryRule(current, {
    action: safeAction,
    countryId,
    mode,
  });
  const saved = saveSmsCountryRule(def.id, cleanSvc, next);
  res.json({ ok: true, providerId: def.id, serviceId: cleanSvc, countryRule: saved });
});

app.post('/api/admin/providers/catalog/:providerId/import-country', (req, res) => {
  const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
  const {
    serviceId,
    serviceName,
    countryId,
    countryName,
    price,
    customName,
    categoryId,
    replyMessage,
    addToMainMenu,
    buttonLabel,
    buttonRowWidth,
  } = (req.body ?? {}) as {
    serviceId?: string;
    serviceName?: string;
    countryId?: string;
    countryName?: string;
    price?: number;
    customName?: string;
    categoryId?: number;
    replyMessage?: string | null;
    addToMainMenu?: boolean;
    buttonLabel?: string;
    buttonRowWidth?: 'full' | 'half';
  };

  const result = importSmsCountryServiceToBot(providerId, {
    serviceId: String(serviceId ?? ''),
    serviceName: String(serviceName ?? ''),
    countryId: String(countryId ?? ''),
    countryName: String(countryName ?? ''),
    price: Number(price),
    customName,
    categoryId: categoryId !== undefined ? Number(categoryId) : undefined,
    replyMessage,
    addToMainMenu: Boolean(addToMainMenu),
    buttonLabel,
    buttonRowWidth: buttonRowWidth === 'full' ? 'full' : 'half',
  });
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'تعذر إضافة الخدمة.' });
    return;
  }
  res.status(201).json({
    ...result,
    botButtons: db.getBotButtons(true),
  });
});

app.delete('/api/admin/providers/catalog/:providerId/import-country', (req, res) => {
  const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
  const serviceId = String(req.query.serviceId ?? req.body?.serviceId ?? '').trim();
  const countryId = String(req.query.countryId ?? req.body?.countryId ?? '').trim();

  const result = removeSmsCountryServiceFromBot(providerId, serviceId, countryId);
  if (!result.ok) {
    res.status(404).json({ error: result.error || 'تعذر إزالة الخدمة.' });
    return;
  }
  res.json(result);
});

// ---- Interactive Dashboard "Try / Test Any Catalog Service" Endpoints ----
app.post('/api/admin/catalog/test-service', async (req, res) => {
  const body = (req.body ?? {}) as {
    providerId?: string;
    serviceId?: string;
    serviceName?: string;
    categoryType?: 'sms' | 'smm';
    countryId?: string;
    countryName?: string;
    targetLink?: string;
    quantity?: number;
    unitPrice?: number;
    sandboxMode?: boolean;
  };

  const providerId = String(body.providerId ?? '').trim().toLowerCase();
  const def = getProviderDefinition(providerId);
  if (!def) {
    res.status(404).json({ error: 'المزود المحدد غير موجود.' });
    return;
  }

  const cleanServiceId = String(body.serviceId ?? '').trim();
  const cleanServiceName = String(body.serviceName ?? cleanServiceId).trim();
  if (!cleanServiceId || !cleanServiceName) {
    res.status(400).json({ error: 'يرجى تحديد الخدمة المطلوبة للتجربة.' });
    return;
  }

  const adminUser = db.getUser(ADMIN_ID);
  if (!adminUser) {
    res.status(404).json({ error: 'حساب الإدارة غير موجود.' });
    return;
  }

  const sandboxMode = body.sandboxMode !== false;

  if (def.category === 'sms') {
    const inferred = inferSmsCoordsFromName(`${cleanServiceName} ${body.countryName ?? ''}`);
    const resolvedCountryId = String(body.countryId ?? '').trim() || inferred.countryId;
    const countryLabel = body.countryName?.trim() || `دولة #${resolvedCountryId}`;
    const safePrice = Math.max(0.05, Number(body.unitPrice) || 0.5);

    if (sandboxMode) {
      const simPhone = generateCleanUniqueSimPhone(resolvedCountryId, db.getAllAvoidPhones());
      const simActivationId = `SIM${Math.floor(100000 + Math.random() * 900000)}`;
      const order = db.createOrder({
        userId: ADMIN_ID,
        serviceId: 0,
        serviceNameOverride: `[تجربة ${def.name}] ${cleanServiceName} — ${countryLabel}`,
        apiTypeOverride: 'sms',
        targetLink: `+${simPhone} (Act: ${simActivationId})`,
        quantity: 1,
        cost: 0,
        activationId: simActivationId,
        phoneNumber: `+${simPhone}`,
        smsServiceCode: cleanServiceId.toLowerCase(),
        smsCountryId: resolvedCountryId,
        providerId: def.id,
        providerName: def.name,
      });
      res.status(201).json({
        ok: true,
        sandboxMode: true,
        providerLive: false,
        order,
        activationId: simActivationId,
        phoneNumber: `+${simPhone}`,
        message: `تم حجز رقم تجريبي (${def.name}) بدون خصم رصيد. يمكنك اختبار استلام الكود أو تغيير الرقم أو الإلغاء الآن.`,
        adminBalance: db.getUser(ADMIN_ID)?.balance ?? 0,
      });
      return;
    }

    if (!getProviderApiKey(def)) {
      res.status(400).json({
        error: `للتنفيذ الحي الفعلي على موقع ${def.name} يجب ضبط ${def.envVar} في إعدادات السيرفر، أو استخدام وضع التجربة الآمنة (Sandbox).`,
      });
      return;
    }
    if (adminUser.balance < safePrice) {
      res.status(400).json({
        error: `رصيد الإدارة غير كافٍ للتجربة الحية ($${safePrice.toFixed(2)} مطلوب).`,
      });
      return;
    }

    const execRes = await executeProviderSmsOrder(def.id, {
      serviceCode: cleanServiceId.toLowerCase(),
      countryId: resolvedCountryId,
      allowSimulationWhenUnconfigured: false,
      avoidPhones: db.getAllAvoidPhones(),
      maxDuplicateRetries: 5,
    });
    if (!execRes.ok || !execRes.activationId || !execRes.phoneNumber) {
      res.status(502).json({
        error: execRes.error || `تعذر حجز رقم حي من ${def.name} لهذه الدولة حالياً.`,
      });
      return;
    }

    const order = db.createOrder({
      userId: ADMIN_ID,
      serviceId: 0,
      serviceNameOverride: `[اختبار حي ${def.name}] ${cleanServiceName} — ${countryLabel}`,
      apiTypeOverride: 'sms',
      targetLink: `+${execRes.phoneNumber} (Act: ${execRes.activationId})`,
      quantity: 1,
      cost: safePrice,
      activationId: execRes.activationId,
      phoneNumber: `+${execRes.phoneNumber}`,
      smsServiceCode: execRes.smsServiceCode ?? cleanServiceId.toLowerCase(),
      smsCountryId: execRes.smsCountryId ?? resolvedCountryId,
      providerId: def.id,
      providerName: def.name,
    });

    res.status(201).json({
      ok: true,
      sandboxMode: false,
      providerLive: execRes.providerLive,
      order,
      activationId: execRes.activationId,
      phoneNumber: `+${execRes.phoneNumber}`,
      message: `تم حجز رقم حي فعلي من ${def.name} بنجاح! سيتم استرداد $${safePrice.toFixed(2)} فوراً إذا قمت بإلغاء الطلب.`,
      adminBalance: db.getUser(ADMIN_ID)?.balance ?? 0,
    });
    return;
  }

  // SMM Test Execution (Sandbox vs Live)
  const cleanTarget = String(body.targetLink ?? 'https://instagram.com/test_preview').trim();
  const parsedQty = Math.max(10, Number.parseInt(String(body.quantity ?? 100), 10) || 100);
  const unitRate = Math.max(0.01, Number(body.unitPrice) || 0.8);
  const estimatedCost = Math.max(0.01, Number(((unitRate / 1000) * parsedQty).toFixed(2)));

  if (sandboxMode) {
    const simExtId = `SIM-SMM-${Math.floor(10000 + Math.random() * 90000)}`;
    const order = db.createOrder({
      userId: ADMIN_ID,
      serviceId: 0,
      serviceNameOverride: `[تجربة ${def.name} #${cleanServiceId}] ${cleanServiceName}`,
      apiTypeOverride: 'smm',
      targetLink: cleanTarget,
      quantity: parsedQty,
      cost: 0,
      externalOrderId: simExtId,
      providerId: def.id,
      providerName: def.name,
    });
    res.status(201).json({
      ok: true,
      sandboxMode: true,
      providerLive: false,
      order,
      externalOrderId: simExtId,
      estimatedCustomerCost: estimatedCost,
      message: `تم تنفيذ محاكاة طلب سوشيال (${def.name}) بكمية ${parsedQty} بدون خصم رصيد. التكلفة التقديرية للعميل: $${estimatedCost.toFixed(2)}.`,
      adminBalance: db.getUser(ADMIN_ID)?.balance ?? 0,
    });
    return;
  }

  if (!getProviderApiKey(def)) {
    res.status(400).json({
      error: `للتنفيذ الحي الفعلي على ${def.name} يجب ضبط ${def.envVar} في السيرفر، أو استخدام التجربة الآمنة (Sandbox).`,
    });
    return;
  }
  if (adminUser.balance < estimatedCost) {
    res.status(400).json({
      error: `رصيد الإدارة غير كافٍ للتجربة الحية ($${estimatedCost.toFixed(2)} مطلوب).`,
    });
    return;
  }

  const smmRes = await executeProviderSmmOrder(def.id, {
    apiServiceId: cleanServiceId,
    serviceName: cleanServiceName,
    targetLink: cleanTarget,
    quantity: parsedQty,
    allowSimulationWhenUnconfigured: false,
  });
  if (!smmRes.ok) {
    res.status(502).json({
      error: smmRes.error || `تعذر إرسال الطلب التجريبي إلى ${def.name}.`,
    });
    return;
  }

  const order = db.createOrder({
    userId: ADMIN_ID,
    serviceId: 0,
    serviceNameOverride: `[اختبار حي ${def.name} #${cleanServiceId}] ${cleanServiceName}`,
    apiTypeOverride: 'smm',
    targetLink: cleanTarget,
    quantity: parsedQty,
    cost: estimatedCost,
    externalOrderId: smmRes.externalOrderId ?? null,
    providerId: def.id,
    providerName: def.name,
  });

  res.status(201).json({
    ok: true,
    sandboxMode: false,
    providerLive: smmRes.providerLive,
    order,
    externalOrderId: smmRes.externalOrderId ?? null,
    estimatedCustomerCost: estimatedCost,
    message: `تم إرسال الطلب التجريبي الحي إلى ${def.name} بنجاح! رقم الطلب الخارجي: ${smmRes.externalOrderId ?? '—'}.`,
    adminBalance: db.getUser(ADMIN_ID)?.balance ?? 0,
  });
});

app.post('/api/admin/catalog/test-service/:orderId/action', async (req, res) => {
  const orderId = Number.parseInt(req.params.orderId, 10);
  const { action } = (req.body ?? {}) as { action?: 'check' | 'swap' | 'cancel' | 'check_smm' };
  const order = db.getOrderById(orderId);
  if (!order) {
    res.status(404).json({ error: 'الطلب التجريبي غير موجود.' });
    return;
  }

  if (action === 'check_smm') {
    if (!order.external_order_id) {
      res.status(400).json({ error: 'لا يوجد رقم طلب خارجي للفحص.' });
      return;
    }
    if (order.external_order_id.startsWith('SIM')) {
      db.updateOrderStatus(order.id, 'completed');
      res.json({
        ok: true,
        status: 'Completed (Sandbox)',
        remains: '0',
        startCount: '1240',
        order: db.getOrderById(order.id),
      });
      return;
    }
    const provider = resolveProviderForOrder(order);
    const providerId = provider?.id ?? 'jap';
    const statusRes =
      providerId === 'jap'
        ? await smmClient.getOrderStatus(order.external_order_id)
        : await checkProviderSmmOrderStatus(providerId, order.external_order_id);
    if (statusRes.ok && (statusRes.status || '').toLowerCase().includes('complete')) {
      db.updateOrderStatus(order.id, 'completed');
    }
    res.json({
      ...statusRes,
      order: db.getOrderById(order.id),
    });
    return;
  }

  if (action === 'check') {
    if (order.sms_code) {
      res.json({ ok: true, status: 'ok', code: order.sms_code, order });
      return;
    }
    if (!order.activation_id) {
      res.status(400).json({ error: 'لا يوجد معرف تفعيل للطلب.' });
      return;
    }
    const isSimulated = order.activation_id.startsWith('SIM');
    const provider = resolveProviderForOrder(order);
    if (!isSimulated) {
      if ((provider?.id ?? 'herosms') === 'herosms' && smsClient.isConfigured()) {
        const statusRes = await smsClient.getStatusAndCode(order.activation_id);
        if (statusRes.status === 'ok' && statusRes.code) {
          await smsClient.setStatus(order.activation_id, 6).catch(() => {});
          db.completeSmsOrder(order.id, statusRes.code);
        }
        res.json({ ok: true, ...statusRes, order: db.getOrderById(order.id) });
        return;
      }
      if (provider && getProviderApiKey(provider)) {
        const statusRes = await checkProviderSmsCode(provider.id, order.activation_id);
        if (statusRes.status === 'ok' && statusRes.code) {
          db.completeSmsOrder(order.id, statusRes.code);
        }
        res.json({ ok: true, ...statusRes, order: db.getOrderById(order.id) });
        return;
      }
    }
    const simulatedCode = String(Math.floor(100000 + Math.random() * 900000));
    db.completeSmsOrder(order.id, simulatedCode);
    res.json({
      ok: true,
      status: 'ok',
      simulated: true,
      code: simulatedCode,
      order: db.getOrderById(order.id),
    });
    return;
  }

  if (action === 'swap') {
    const swapRes = await replaceHeroSmsOrderNumber(orderId, {
      reason: 'manual',
      isAdmin: true,
      requestingUserId: ADMIN_ID,
    });
    if (swapRes.status === 'error' || swapRes.status === 'limit_reached') {
      res.status(400).json({ error: swapRes.error || 'تعذر تغيير الرقم.' });
      return;
    }
    res.json({ ok: true, ...swapRes });
    return;
  }

  if (action === 'cancel') {
    const cancelRes = await cancelHeroSmsOrder(orderId, {
      isAdmin: true,
      requestingUserId: ADMIN_ID,
    });
    if (cancelRes.status === 'error') {
      res.status(400).json({ error: cancelRes.error || 'تعذر إلغاء الطلب التجريبي.' });
      return;
    }
    res.json({ ok: true, ...cancelRes });
    return;
  }

  res.status(400).json({ error: 'إجراء الاختبار غير معروف.' });
});

// ---- Telegraf Controller & Parameterized SMS Endpoint Mapping Config APIs ----
app.get('/api/sms-config/mappings', (_req, res) => {
  res.json({
    ok: true,
    providers: listAllowlistedSmsProviders(),
    mappings: listSmsEndpointMappings(),
    telegraf: telegrafServiceManager.getStatus(),
    replacementPolicy: getSmsReplacementPolicy(),
    deferredCancels: db.listDeferredCancels(30),
  });
});

app.get('/api/sms-config/replacement-policy', (_req, res) => {
  res.json({
    ok: true,
    policy: getSmsReplacementPolicy(),
  });
});

app.put('/api/sms-config/replacement-policy', (req, res) => {
  const body = (req.body ?? {}) as Partial<SmsReplacementPolicy>;
  const policy = updateSmsReplacementPolicy({
    autoReplaceEnabled:
      typeof body.autoReplaceEnabled === 'boolean' ? body.autoReplaceEnabled : undefined,
    autoReplaceTimeoutSec:
      body.autoReplaceTimeoutSec !== undefined ? Number(body.autoReplaceTimeoutSec) : undefined,
    maxFreeReplacements:
      body.maxFreeReplacements !== undefined ? Number(body.maxFreeReplacements) : undefined,
    unlimitedReplacements:
      typeof body.unlimitedReplacements === 'boolean' ? body.unlimitedReplacements : undefined,
    avoidDuplicateNumbers:
      typeof body.avoidDuplicateNumbers === 'boolean' ? body.avoidDuplicateNumbers : undefined,
    queueEarlyCancelAutoRetry:
      typeof body.queueEarlyCancelAutoRetry === 'boolean'
        ? body.queueEarlyCancelAutoRetry
        : undefined,
    instantSwapWithBackgroundCancel:
      typeof body.instantSwapWithBackgroundCancel === 'boolean'
        ? body.instantSwapWithBackgroundCancel
        : undefined,
  });
  res.json({ ok: true, policy });
});

app.get('/api/sms-config/deferred-cancels', (_req, res) => {
  const jobs = db.listDeferredCancels(50);
  const pendingCount = jobs.filter((j) => j.status === 'pending').length;
  res.json({
    ok: true,
    pendingCount,
    jobs,
  });
});

app.post('/api/sms-config/deferred-cancels/run', async (_req, res) => {
  try {
    const summary = await runDeferredCancelBackgroundWorker();
    const jobs = db.listDeferredCancels(50);
    const pendingCount = jobs.filter((j) => j.status === 'pending').length;
    res.json({
      ok: true,
      summary,
      pendingCount,
      jobs,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to run deferred cancellation sweep.',
    });
  }
});

app.post('/api/sms-config/mappings', (req, res) => {
  try {
    const body = (req.body ?? {}) as Partial<CreateSmsEndpointMappingInput> & {
      syncToBotCatalog?: boolean;
    };
    const created = createSmsEndpointMapping({
      buttonLabel: String(body.buttonLabel ?? ''),
      providerId: String(body.providerId ?? ''),
      endpointUrl: body.endpointUrl ? String(body.endpointUrl) : undefined,
      country_id: String(body.country_id ?? ''),
      countryName: body.countryName ? String(body.countryName) : undefined,
      service_id: String(body.service_id ?? ''),
      serviceName: body.serviceName ? String(body.serviceName) : undefined,
      priceUsd: body.priceUsd !== undefined ? Number(body.priceUsd) : 1.0,
      rowWidth: body.rowWidth === 'half' ? 'half' : 'full',
      isActive: body.isActive !== false,
    });

    let syncedServiceId: number | null = null;
    if (body.syncToBotCatalog) {
      const firstCat = db.getCategories()[0];
      if (firstCat) {
        syncedServiceId = db.addService(
          firstCat.id,
          created.buttonLabel,
          `SMS API ${created.providerName} (${created.service_id}:${created.country_id})`,
          created.priceUsd,
          1,
          1,
          'sms',
          `${created.service_id}:${created.country_id}`,
          created.providerName
        );
        db.addBotButton({
          label: created.buttonLabel,
          target_type: 'service',
          target_value: String(syncedServiceId),
          row_width: created.rowWidth,
          is_active: created.isActive,
        });
      }
    }

    res.status(201).json({
      ok: true,
      mapping: created,
      syncedServiceId,
      mappings: listSmsEndpointMappings(),
      telegraf: telegrafServiceManager.getStatus(),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to create SMS endpoint mapping.',
    });
  }
});

app.patch('/api/sms-config/mappings/bulk-active', (req, res) => {
  const body = (req.body ?? {}) as { isActive?: unknown };
  if (typeof body.isActive !== 'boolean') {
    res.status(400).json({ error: 'isActive boolean value is required.' });
    return;
  }
  const mappings = setAllSmsEndpointMappingsActive(body.isActive);
  res.json({
    ok: true,
    isActive: body.isActive,
    updatedCount: mappings.length,
    mappings,
    telegraf: telegrafServiceManager.getStatus(),
  });
});

app.patch('/api/sms-config/mappings/:id', (req, res) => {
  try {
    const id = String(req.params.id ?? '').trim();
    const updated = updateSmsEndpointMapping(
      id,
      (req.body ?? {}) as Partial<CreateSmsEndpointMappingInput>
    );
    if (!updated) {
      res.status(404).json({ error: 'Endpoint mapping not found.' });
      return;
    }
    res.json({
      ok: true,
      mapping: updated,
      mappings: listSmsEndpointMappings(),
      telegraf: telegrafServiceManager.getStatus(),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to update SMS endpoint mapping.',
    });
  }
});

app.delete('/api/sms-config/mappings/:id', (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!deleteSmsEndpointMapping(id)) {
    res.status(404).json({ error: 'Endpoint mapping not found.' });
    return;
  }
  res.json({
    ok: true,
    mappings: listSmsEndpointMappings(),
    telegraf: telegrafServiceManager.getStatus(),
  });
});

app.post('/api/sms-config/test-purchase', async (req, res) => {
  const body = (req.body ?? {}) as {
    providerId?: string;
    country_id?: string;
    service_id?: string;
    endpointUrl?: string;
    liveExecute?: boolean;
  };
  const { controller } = telegrafServiceManager.getBundle();
  const result = await controller.testParameterizedCommand({
    providerId: String(body.providerId ?? ''),
    country_id: String(body.country_id ?? ''),
    service_id: String(body.service_id ?? ''),
    endpointUrl: body.endpointUrl ? String(body.endpointUrl) : undefined,
    liveExecute: Boolean(body.liveExecute),
  });
  res.status(result.ok ? 200 : 400).json(result);
});

// ---- Background Zero-Fee Auto-Replace Watchdog (GrizzlySMS & SMS Orders) ----
let watchdogRunning = false;
const autoReplaceWatchdogTimer = setInterval(() => {
  if (watchdogRunning) return;
  watchdogRunning = true;
  void runAutoReplaceWatchdogSweep((event) => telegramBot.notifyWatchdogOrderEvent(event))
    .catch((err) => {
      console.error('[SmsAutoReplaceWatchdog] Sweep error:', err);
    })
    .finally(() => {
      watchdogRunning = false;
    });
}, 5_000);
autoReplaceWatchdogTimer.unref();




