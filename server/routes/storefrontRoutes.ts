import type { Express } from 'express';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';
import { isAdminPasscodeClaimed, isEnvPasscodeConfigured } from '../security/auth.ts';
import { mutationRateLimiter, verifyTelegramWebhookRequest } from '../security/firewall.ts';
import { getSmsReplacementPolicy, type SmsReplaceReason } from '../services/grizzlyAutoReplace.ts';
import {
  TELEGRAM_STARS_PROVIDER_NAME,
  isTelegramStarsService,
  normalizeTelegramStarsUsername,
} from '../../shared/telegramStars.ts';
import {
  executeProviderSmmOrder,
  executeProviderSmsOrder,
  parseSmsApiServiceId,
  resolveProviderForOrder,
  resolveProviderForService,
} from '../services/providerOrderRouter.ts';
import { smmClient } from '../services/smmService.ts';
import {
  cancelHeroSmsOrder,
  inferSmsCoordsFromName,
  replaceHeroSmsOrderNumber,
} from '../services/smsOrderActions.ts';
import { smsClient } from '../services/smsService.ts';
import { telegramBot } from '../telegramBot.ts';
import { calculateSmmTotalCost } from '../../src/utils/providerCatalog.ts';
import { computeSmmTrackingSummary } from '../../shared/smmTracking.ts';
import { normalizeCurrencyCode, parseLocalizedNumber, roundUsdPrecision } from '../../shared/currencies.ts';
import {
  checkMaintenanceForCaller,
  checkSmsActivationCodeUnified,
  finalizeOrderPurchaseResponse,
  generateSecureDemoTelegramId,
  parsePositiveInt,
  resolveBootstrapUser,
  resolveCustomerContext,
  validateCleanText,
  validateSafeTargetLink,
  verifyOrderCallerAccess,
} from './sharedHelpers.ts';

const MAX_SEEN_WEBHOOK_UPDATES = 2000;
const seenWebhookUpdateIds = new Set<number>();

function recordWebhookUpdateId(updateId: number): boolean {
  if (seenWebhookUpdateIds.has(updateId)) return false;
  if (seenWebhookUpdateIds.size >= MAX_SEEN_WEBHOOK_UPDATES) {
    const oldest = seenWebhookUpdateIds.values().next().value;
    if (oldest !== undefined) {
      seenWebhookUpdateIds.delete(oldest);
    }
  }
  seenWebhookUpdateIds.add(updateId);
  return true;
}

export function registerStorefrontRoutes(app: Express): void {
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
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'unknown';
    const secretConfigured = Boolean((process.env.TELEGRAM_WEBHOOK_SECRET ?? '').trim());
    const secretValid = verifyTelegramWebhookRequest(req);
    const bodyObj =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : null;
    const rawUpdateId = bodyObj?.update_id;
    const updateId =
      typeof rawUpdateId === 'number' && Number.isSafeInteger(rawUpdateId) && rawUpdateId > 0
        ? rawUpdateId
        : null;

    if (!secretValid) {
      db.recordWebhookAudit({
        ip: clientIp,
        method: req.method,
        path: req.path,
        secretValid: false,
        secretConfigured,
        updateId,
        statusCode: 403,
        error: 'Invalid Telegram webhook secret token.',
      });
      res.status(403).json({ ok: false, error: 'Invalid Telegram webhook secret token.' });
      return;
    }

    if (!bodyObj || (rawUpdateId !== undefined && updateId === null)) {
      db.recordWebhookAudit({
        ip: clientIp,
        method: req.method,
        path: req.path,
        secretValid: true,
        secretConfigured,
        updateId: null,
        statusCode: 400,
        error: 'Invalid Telegram webhook payload.',
      });
      res.status(400).json({ ok: false, error: 'Invalid Telegram webhook payload.' });
      return;
    }

    if (updateId !== null && !recordWebhookUpdateId(updateId)) {
      res.json({ ok: true, deduplicated: true });
      return;
    }

    try {
      await telegramBot.handleUpdate(
        bodyObj as unknown as Parameters<typeof telegramBot.handleUpdate>[0]
      );
      db.recordWebhookAudit({
        ip: clientIp,
        method: req.method,
        path: req.path,
        secretValid: true,
        secretConfigured,
        updateId,
        statusCode: 200,
      });
      res.json({ ok: true });
    } catch (err) {
      const errMsg =
        db.redactProviderSensitiveText(err instanceof Error ? err.message : String(err)) ??
        'Failed updating Telegram webhook state';
      console.error('[TelegramWebhook] Failed processing update:', errMsg);
      db.recordWebhookAudit({
        ip: clientIp,
        method: req.method,
        path: req.path,
        secretValid: true,
        secretConfigured,
        updateId,
        statusCode: 200,
        error: errMsg,
      });
      res.status(200).json({ ok: false });
    }
  });

  // ---- Bootstrap State ----
  app.get('/api/bootstrap', (req, res) => {
    const { isAdmin, user: currentUser } = resolveBootstrapUser(req, req.query.userId);
    const referralStats = db.getReferralStats(currentUser.telegram_id);

    // Expose only non-sensitive customer accounts on public storefront selector; full user directory requires admin auth
    const visibleUsers = isAdmin
      ? db.getAllUsers()
      : db.getAllUsers().filter((u) => u.telegram_id !== ADMIN_ID);

    res.json({
      adminId: ADMIN_ID,
      currentUser,
      isAdmin,
      adminAuth: {
        authenticated: isAdmin,
        adminClaimed: isAdminPasscodeClaimed(),
        envPasscodeConfigured: isEnvPasscodeConfigured(),
      },
      referralStats,
      referralReward: db.getReferralReward(),
      users: visibleUsers,
      categories: isAdmin ? db.getCategories() : [],
      services: db.getActiveServices(),
      paymentMethods: db.getPaymentMethods(),
      requiredChannels: db.getRequiredChannels(),
      settings: db.getAllSettings(),
      botButtons: db.getBotButtons(false),
      userOrders: db.getUserOrders(currentUser.telegram_id, 25),
      userDeposits: db.getDeposits(currentUser.telegram_id),
      userWalletTransactions: db.getWalletTransactions(currentUser.telegram_id),
      currencies: db.getCurrencies(false),
      defaultCurrency: db.getDefaultCurrency(),
      replacementPolicy: getSmsReplacementPolicy(),
      bot: telegramBot.getStatus(),
      providers: {
        heroSmsConfigured: smsClient.isConfigured(),
        japConfigured: smmClient.isConfigured(),
      },
    });
  });

  // ---- User Registration / Demo Account Creation ----
  app.post('/api/users/register', mutationRateLimiter, (req, res) => {
    const { firstName, username, referrerId } = (req.body ?? {}) as {
      firstName?: string;
      username?: string;
      referrerId?: number | string;
    };
    const nameCheck = validateCleanText(firstName, {
      fieldLabel: 'اسم المستخدم',
      minLength: 1,
      maxLength: 64,
    });
    if (!nameCheck.ok) {
      res.status(400).json({ error: nameCheck.error });
      return;
    }

    let cleanRefRaw: number | null = null;
    if (referrerId !== undefined && referrerId !== null && String(referrerId).trim() !== '') {
      const refStripped = String(referrerId).trim().replace(/^ref_/, '').replace(/^PLUS-/, '');
      cleanRefRaw = parsePositiveInt(refStripped);
      if (cleanRefRaw === null) {
        res.status(400).json({ error: 'معرّف الإحالة غير صالح.' });
        return;
      }
    }

    const telegramId = generateSecureDemoTelegramId();
    const cleanUsername =
      String(username ?? '')
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, '')
        .slice(0, 32) || `user_${telegramId}`;

    const user = db.getOrCreateUser(telegramId, cleanUsername, nameCheck.value, cleanRefRaw);
    res.status(201).json({ user });
  });

  // ---- Update Customer Display Currency ----
  app.post('/api/users/currency', mutationRateLimiter, (req, res) => {
    const { userId, currencyCode } = (req.body ?? {}) as {
      userId?: number;
      currencyCode?: string;
    };
    const caller = resolveCustomerContext(req, userId);
    if (!caller.ok) {
      res.status(caller.status).json({
        error: caller.error,
        requiresAdminAuth: caller.requiresAdminAuth,
      });
      return;
    }
    const updated = db.setUserPreferredCurrency(caller.user.telegram_id, String(currencyCode ?? ''));
    if (!updated) {
      res.status(400).json({ error: 'العملة المختارة غير متاحة أو غير مفعّلة حالياً.' });
      return;
    }
    res.json({
      user: updated.user,
      currency: updated.currency,
      currencies: db.getCurrencies(false),
    });
  });

  // ---- Create Service Order (SMS / SMM / Manual) ----
  app.post('/api/orders', mutationRateLimiter, async (req, res) => {
    const { userId, serviceId, targetLink, quantity } = (req.body ?? {}) as {
      userId?: number;
      serviceId?: number;
      targetLink?: string;
      quantity?: number;
    };

    const caller = resolveCustomerContext(req, userId);
    if (!caller.ok) {
      res.status(caller.status).json({
        error: caller.error,
        requiresAdminAuth: caller.requiresAdminAuth,
      });
      return;
    }
    const maintenanceError = checkMaintenanceForCaller(caller);
    if (maintenanceError) {
      res.status(503).json({ error: maintenanceError, maintenanceMode: true });
      return;
    }
    const { user } = caller;
    if (user.is_banned) {
      res.status(403).json({ error: 'تم حظر هذا الحساب من تنفيذ الطلبات.' });
      return;
    }

    const svcId = parsePositiveInt(serviceId);
    const svc = svcId !== null ? db.getServiceById(svcId) : null;
    if (!svc || !svc.is_active) {
      res.status(404).json({ error: 'الخدمة غير متوفرة حالياً.' });
      return;
    }

    // 1. SMS virtual number order flow — routed to the service's exact provider API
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
      let providerCost: number | null = null;
      let activationExpiresAt: string | null = null;
      let canGetAnotherSms: boolean | null = null;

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
        providerCost = liveRes.data.cost ?? null;
        activationExpiresAt = liveRes.data.expiresAt ?? null;
        canGetAnotherSms = liveRes.data.canGetAnotherSms ?? null;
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
        res.status(400).json({ error: 'رصيدك غير كافٍ لتنفيذ الطلب.' });
        return;
      }

      res.status(201).json(await finalizeOrderPurchaseResponse(order, user.telegram_id, { providerLive }));
      return;
    }

    // 2. SMM, Telegram Stars & Manual orders
    const isStarsSvc = isTelegramStarsService(svc);
    let safeTargetLink: string;
    if (isStarsSvc) {
      const check = normalizeTelegramStarsUsername(String(targetLink ?? ''));
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      safeTargetLink = check.display;
    } else {
      const linkCheck = validateSafeTargetLink(targetLink);
      if (!linkCheck.ok) {
        res.status(400).json({ error: linkCheck.error });
        return;
      }
      safeTargetLink = linkCheck.value;
    }

    const parsedQty = parsePositiveInt(quantity);
    if (parsedQty === null || parsedQty < svc.min_amount || parsedQty > svc.max_amount) {
      res.status(400).json({
        error: `الكمية المطلوبة يجب أن تكون بين ${svc.min_amount} و ${svc.max_amount}.`,
      });
      return;
    }

    const totalCost =
      svc.api_type === 'smm'
        ? calculateSmmTotalCost(svc.price, parsedQty, 0)
        : roundUsdPrecision(svc.price * parsedQty);

    if (user.balance < totalCost) {
      res.status(400).json({ error: 'رصيدك غير كافٍ لإتمام هذا الطلب. يرجى شحن محفظتك أولاً.' });
      return;
    }

    let externalOrderId: string | null = null;
    let providerLive = false;
    const provider = resolveProviderForService(svc);
    const providerId = provider?.id ?? (svc.api_type === 'smm' ? 'jap' : undefined);
    const providerName =
      provider?.name ??
      svc.provider_name ??
      (isStarsSvc ? TELEGRAM_STARS_PROVIDER_NAME : 'تنفيذ مباشر');

    if (svc.api_type === 'smm') {
      if (providerId === 'jap' && svc.api_service_id && smmClient.isConfigured()) {
        const japRes = await smmClient.addOrderDetailed(svc.api_service_id, safeTargetLink, parsedQty);
        if (!japRes.ok || !japRes.orderId) {
          res.status(502).json({
            error: japRes.error || 'تعذر تنفيذ الطلب من مزود JustAnotherPanel. لم يتم خصم أي رصيد.',
          });
          return;
        }
        externalOrderId = japRes.orderId;
        providerLive = true;
      } else if (providerId && svc.api_service_id) {
        const smmRes = await executeProviderSmmOrder(providerId, {
          apiServiceId: svc.api_service_id,
          serviceName: svc.name,
          targetLink: safeTargetLink,
          quantity: parsedQty,
          allowSimulationWhenUnconfigured: true,
        });
        if (!smmRes.ok) {
          res.status(502).json({
            error: smmRes.error || `تعذر إرسال الطلب إلى ${providerName}. لم يتم خصم أي رصيد.`,
          });
          return;
        }
        externalOrderId = smmRes.externalOrderId ?? null;
        providerLive = smmRes.providerLive;
      }
    }

    const order = db.createOrder({
      userId: user.telegram_id,
      serviceId: svc.id,
      targetLink: safeTargetLink,
      quantity: parsedQty,
      cost: totalCost,
      externalOrderId,
      providerId,
      providerName,
    });

    if (!order) {
      res.status(400).json({ error: 'رصيدك غير كافٍ.' });
      return;
    }

    if (isStarsSvc) {
      const starsOutcome = await telegramBot.dispatchStarsOrderFulfillment(order, {
        notifyAdminOnResult: true,
      });
      if (starsOutcome.attempted && starsOutcome.externalOrderId) {
        providerLive = true;
      }
    }

    res.status(201).json(await finalizeOrderPurchaseResponse(order, user.telegram_id, { providerLive }));
  });

  // ---- Check SMS Activation Code ----
  app.post('/api/orders/:id/check-sms', async (req, res) => {
    const orderId = parsePositiveInt(req.params.id);
    const order = orderId !== null ? db.getOrderById(orderId) : null;
    if (!order || !order.activation_id) {
      res.status(404).json({ error: 'طلب الرقم غير موجود.' });
      return;
    }
    const access = verifyOrderCallerAccess(req, order, req.body?.userId ?? req.query.userId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }
    if (order.status === 'cancelled') {
      res.status(400).json({ error: 'تم إلغاء هذا الطلب مسبقاً.' });
      return;
    }

    res.json(await checkSmsActivationCodeUnified(order));
  });

  // ---- Cancel SMS Order & Refund ----
  app.post('/api/orders/:id/cancel-sms', mutationRateLimiter, async (req, res) => {
    const orderId = parsePositiveInt(req.params.id);
    const existingOrder = orderId !== null ? db.getOrderById(orderId) : null;
    if (!existingOrder) {
      res.status(404).json({ error: 'الطلب غير موجود.' });
      return;
    }
    const access = verifyOrderCallerAccess(req, existingOrder, req.body?.userId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const result = await cancelHeroSmsOrder(existingOrder.id, {
      requestingUserId: access.requestingUserId,
      isAdmin: access.isAdmin,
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
      if (result.order && result.code) {
        void telegramBot.notifyCustomerOrderStatusUpdate(result.order, {
          code: result.code,
          deduplicateKey: 'completed',
        });
      }
      res.json({
        status: 'code_already_arrived',
        code: result.code,
        order: result.order,
        refundedAmount: 0,
        newBalance: db.getUser(result.order?.user_id ?? existingOrder.user_id)?.balance ?? 0,
      });
      return;
    }
    if (result.order) {
      void telegramBot.notifyCustomerOrderStatusUpdate(result.order, {
        refundedAmount: result.refundedAmount ?? 0,
        newBalance: result.newBalance ?? 0,
        deduplicateKey: 'cancelled',
      });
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

  // ---- Instant 1-Tap Zero-Fee Replace SMS Number ----
  app.post('/api/orders/:id/replace-sms', mutationRateLimiter, async (req, res) => {
    const orderId = parsePositiveInt(req.params.id);
    const existingOrder = orderId !== null ? db.getOrderById(orderId) : null;
    if (!existingOrder) {
      res.status(404).json({ error: 'الطلب غير موجود.' });
      return;
    }
    const body = (req.body ?? {}) as {
      reason?: unknown;
      queueIfEarlyCancel?: unknown;
      userId?: number;
    };
    const access = verifyOrderCallerAccess(req, existingOrder, body.userId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const validReason: SmsReplaceReason =
      body.reason === 'banned' || body.reason === 'no_code' || body.reason === 'manual'
        ? body.reason
        : 'banned';

    const result = await replaceHeroSmsOrderNumber(existingOrder.id, {
      reason: validReason,
      queueIfEarlyCancel:
        typeof body.queueIfEarlyCancel === 'boolean' ? body.queueIfEarlyCancel : undefined,
      requestingUserId: access.requestingUserId,
      isAdmin: access.isAdmin,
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
        stackedLimitReached: result.stackedLimitReached,
        pendingBackgroundCount: result.pendingBackgroundCount,
        maxStackedSwaps: result.maxStackedSwaps,
        retryAfterSeconds: result.retryAfterSeconds,
        error: result.error || 'تعذر إلغاء الحجز القديم من الموقع حالياً.',
        order: result.order,
      });
      return;
    }
    res.json(result);
  });

  // ---- Check SMM Order Status ----
  app.post('/api/orders/:id/check-smm', async (req, res) => {
    const orderId = parsePositiveInt(req.params.id);
    const order = orderId !== null ? db.getOrderById(orderId) : null;
    if (!order || !order.external_order_id) {
      res.status(404).json({ error: 'هذا الطلب غير مرتبط بمعرف طلب خارجي لدى مزود السوشيال.' });
      return;
    }
    const access = verifyOrderCallerAccess(req, order, req.body?.userId ?? req.query.userId);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error });
      return;
    }

    const provider = resolveProviderForOrder(order);
    const providerId = provider?.id ?? 'jap';
    const { checkProviderSmmOrderStatus } = await import('../services/providerOrderRouter.ts');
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

    const summary = computeSmmTrackingSummary({
      quantity: order.quantity,
      startCount: statusRes.startCount,
      remains: statusRes.remains,
      providerStatus: statusRes.status,
      fallbackOrderStatus: order.status,
    });
    const updatedOrder =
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
      }) ?? order;

    if (
      updatedOrder &&
      (summary.mappedOrderStatus === 'completed' || summary.mappedOrderStatus === 'cancelled')
    ) {
      void telegramBot.notifyCustomerOrderStatusUpdate(updatedOrder, {
        delivered: summary.deliveredCount,
        remainsCount: summary.remainsCount,
        progressPct: summary.progressPct,
        statusLabelAr: summary.statusLabelAr,
        deduplicateKey: summary.mappedOrderStatus,
      });
    }

    res.json({
      ...statusRes,
      delivered: summary.deliveredCount,
      remainsCount: summary.remainsCount,
      progressPct: summary.progressPct,
      currentCount: summary.currentCount,
      statusLabelAr: summary.statusLabelAr,
      order: updatedOrder,
    });
  });

  // ---- Submit Deposit Request ----
  app.post('/api/deposits', mutationRateLimiter, (req, res) => {
    const { userId, methodKey, amount, receiptNote, currencyCode } = (req.body ?? {}) as {
      userId?: number;
      methodKey?: string;
      amount?: number;
      receiptNote?: string;
      currencyCode?: string;
    };
    const caller = resolveCustomerContext(req, userId);
    if (!caller.ok) {
      res.status(caller.status).json({
        error: caller.error,
        requiresAdminAuth: caller.requiresAdminAuth,
      });
      return;
    }
    const maintenanceError = checkMaintenanceForCaller(caller);
    if (maintenanceError) {
      res.status(503).json({ error: maintenanceError, maintenanceMode: true });
      return;
    }
    const { user } = caller;

    const methods = db.getPaymentMethods();
    const method = methodKey ? methods[methodKey] : undefined;
    if (!method) {
      res.status(400).json({ error: 'طريقة دفع غير صالحة.' });
      return;
    }

    const activeCurrencies = db.getCurrencies(false);
    const normalizedRequestedCode = currencyCode ? normalizeCurrencyCode(String(currencyCode)) : '';
    const selectedCurrency = normalizedRequestedCode
      ? activeCurrencies.find((c) => c.code === normalizedRequestedCode)
      : activeCurrencies.find((c) => c.code === 'USD') ?? db.getDefaultCurrency();

    if (!selectedCurrency) {
      res.status(400).json({ error: 'العملة المختارة للشحن غير مفعّلة أو غير صالحة.' });
      return;
    }

    const parsedAmount = parseLocalizedNumber(String(amount ?? '0'));
    if (parsedAmount === null || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      res.status(400).json({ error: 'يرجى إدخال مبلغ شحن صحيح أكبر من 0.' });
      return;
    }

    const amountUsd =
      selectedCurrency.code === 'USD'
        ? roundUsdPrecision(parsedAmount)
        : roundUsdPrecision(parsedAmount / selectedCurrency.ratePerUsd);

    if (!Number.isFinite(amountUsd) || amountUsd < 0.00001 || amountUsd > 50_000) {
      res.status(400).json({ error: 'المبلغ المحول يعادل قيمة غير صالحة بالدولار (الحد الأقصى $50,000).' });
      return;
    }

    const noteCheck = validateCleanText(receiptNote, {
      fieldLabel: 'رقم الحوالة / ملاحظة الإيصال',
      minLength: 3,
      maxLength: 500,
      allowNewlines: true,
    });
    if (!noteCheck.ok) {
      res.status(400).json({ error: noteCheck.error });
      return;
    }

    const deposit = db.createDeposit(user.telegram_id, method.title, amountUsd, noteCheck.value, 'web-receipt', {
      currencyCode: selectedCurrency.code,
      currencyName: selectedCurrency.name,
      currencySymbol: selectedCurrency.symbol,
      originalAmount: roundUsdPrecision(parsedAmount),
      exchangeRate: selectedCurrency.ratePerUsd,
    });
    res.status(201).json({ deposit });
  });
}
