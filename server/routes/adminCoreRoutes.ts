import type { Express } from 'express';
import { BOT_TOKEN, isPlaceholderValue } from '../config.ts';
import { db, DEFAULT_MAINTENANCE_TEXT, type ServiceApiType } from '../db.ts';
import { requireAdminAuth } from '../security/auth.ts';
import { isValidExternalButtonUrl } from '../services/botMenuBuilder.ts';
import { listProviderDirectory } from '../services/providerRegistry.ts';
import { checkProviderSmmOrderStatus, resolveProviderForOrder } from '../services/providerOrderRouter.ts';
import { smmClient } from '../services/smmService.ts';
import { smsClient } from '../services/smsService.ts';
import { telegramBot } from '../telegramBot.ts';
import { parsePositiveInt } from './sharedHelpers.ts';
import { computeSmmTrackingSummary } from '../../shared/smmTracking.ts';
import {
  CHANNEL_TEMPLATE_SETTING_KEYS,
  DEFAULT_CHANNEL_BOT_BUTTON_LABEL,
  DEFAULT_CHANNEL_BROADCAST_TEMPLATE,
  DEFAULT_CHANNEL_ORDER_BUTTON_LABEL,
} from '../../shared/channelBroadcastTemplate.ts';

export function registerAdminCoreRoutes(app: Express): void {
  app.get('/api/admin/overview', requireAdminAuth, (_req, res) => {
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
      currencies: db.getCurrencies(true),
      broadcastLogs: db.getBroadcastLogs(),
      bot: telegramBot.getStatus(),
      providers: {
        heroSmsConfigured: smsClient.isConfigured(),
        japConfigured: smmClient.isConfigured(),
      },
      providerDirectory: listProviderDirectory(),
      providerErrorCount: db.getProviderOrderLogs({ status: 'error' }).length,
      walletTransactions: db.getWalletTransactions(),
      databaseSummary: db.getDatabaseSummary(),
    });
  });

  app.get('/api/admin/financial-ledger', requireAdminAuth, (_req, res) => {
    res.json({
      ok: true,
      transactions: db.getWalletTransactions(),
      deposits: db.getDeposits(),
      stats: db.getTotalStats(),
    });
  });

  app.get('/api/admin/database/status', requireAdminAuth, (_req, res) => {
    res.json({ ok: true, ...db.getDatabaseSummary() });
  });

  app.get('/api/admin/webhook-logs', requireAdminAuth, (_req, res) => {
    const rawSecret = (process.env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
    const secretConfigured = Boolean(rawSecret);
    const configuredSecretMasked = secretConfigured
      ? rawSecret.length <= 12
        ? '••••••••'
        : `${rawSecret.slice(0, 4)}...${rawSecret.slice(-4)}`
      : 'غير مفعل (يعمل بدون مفتاح سر)';
    res.json({
      ok: true,
      webhookLogs: db.getWebhookLogs(),
      secretConfigured,
      configuredSecretMasked,
    });
  });

  app.post('/api/admin/webhook-logs/clear', requireAdminAuth, (_req, res) => {
    db.clearWebhookLogs();
    res.json({ ok: true });
  });

  app.get('/api/admin/provider-logs', requireAdminAuth, (req, res) => {
    const rawProvider = String(req.query.providerId ?? 'all').trim().toLowerCase() || 'all';
    const rawStatus = String(req.query.status ?? 'all').trim().toLowerCase();
    const statusFilter =
      rawStatus === 'error' || rawStatus === 'success' ? rawStatus : ('all' as const);
    const rawAction = String(req.query.action ?? 'all').trim().toLowerCase();
    const search = String(req.query.search ?? '').trim();

    const directory = listProviderDirectory();
    const allLogs = db.getProviderOrderLogs();
    const allOrders = db.getAllOrders(500);
    const allDeferredCancels = db.getAllDeferredCancels();

    const enrichedOrders = allOrders.map((order) => {
      const def = resolveProviderForOrder(order);
      return {
        ...order,
        resolved_provider_id: def?.id ?? (order.provider_id || 'manual'),
        resolved_provider_name:
          def?.name ?? (order.provider_name || (order.api_type === 'manual' ? 'تنفيذ مباشر' : 'غير محدد')),
      };
    });

    const filteredLogs = db.getProviderOrderLogs({
      providerId: rawProvider,
      status: statusFilter,
      action:
        rawAction === 'all'
          ? 'all'
          : (rawAction as NonNullable<Parameters<typeof db.getProviderOrderLogs>[0]>['action']),
      search,
    });

    const q = search.toLowerCase();
    const filteredOrders = enrichedOrders.filter((order) => {
      if (rawProvider !== 'all' && order.resolved_provider_id !== rawProvider) return false;
      if (statusFilter === 'error') {
        const hasIssue =
          order.status === 'cancelled' ||
          Boolean(order.channel_notification_error) ||
          (order.replace_count ?? 0) > 0;
        if (!hasIssue) return false;
      } else if (statusFilter === 'success') {
        if (order.status === 'cancelled') return false;
      }
      if (!q) return true;
      return (
        String(order.id).includes(q) ||
        order.resolved_provider_id.includes(q) ||
        order.resolved_provider_name.toLowerCase().includes(q) ||
        (order.service_name ?? '').toLowerCase().includes(q) ||
        (order.phone_number ?? '').toLowerCase().includes(q) ||
        (order.activation_id ?? '').toLowerCase().includes(q) ||
        (order.external_order_id ?? '').toLowerCase().includes(q) ||
        (order.channel_notification_error ?? '').toLowerCase().includes(q)
      );
    });

    const filteredDeferred = allDeferredCancels.filter((dc) => {
      if (rawProvider !== 'all' && dc.provider_id.toLowerCase() !== rawProvider) return false;
      if (statusFilter === 'error' && dc.status !== 'failed' && !dc.last_error) return false;
      if (!q) return true;
      return (
        dc.provider_id.toLowerCase().includes(q) ||
        dc.provider_name.toLowerCase().includes(q) ||
        dc.activation_id.toLowerCase().includes(q) ||
        dc.phone_number.toLowerCase().includes(q) ||
        (dc.last_error ?? '').toLowerCase().includes(q)
      );
    });

    const providerSummaries = directory.map((p) => {
      const pLogs = allLogs.filter((l) => l.provider_id === p.id);
      const pErrs = pLogs.filter((l) => l.status === 'error');
      const pOrders = enrichedOrders.filter((o) => o.resolved_provider_id === p.id);
      const pCancelled = pOrders.filter((o) => o.status === 'cancelled');
      const lastErr = pErrs[0] ?? null;
      return {
        id: p.id,
        name: p.name,
        category: p.category,
        configured: p.configured,
        enabled: p.enabled,
        isPrimary: p.isPrimary,
        envVar: p.envVar,
        endpointHost: p.endpointHost,
        totalLogs: pLogs.length,
        errorLogs: pErrs.length,
        totalOrders: pOrders.length,
        cancelledOrders: pCancelled.length,
        lastErrorAt: lastErr?.timestamp ?? null,
        lastErrorMessage: lastErr?.error_message ?? null,
      };
    });

    res.json({
      ok: true,
      logs: filteredLogs,
      providerOrders: filteredOrders,
      deferredCancels: filteredDeferred,
      providerSummaries,
    });
  });

  app.post('/api/admin/provider-logs/clear', requireAdminAuth, (req, res) => {
    const { providerId } = (req.body ?? {}) as { providerId?: string };
    const removed = db.clearProviderOrderLogs(providerId);
    res.json({ ok: true, removed });
  });

  app.post('/api/admin/database/save', requireAdminAuth, (_req, res) => {
    const saved = db.saveAllToDatabase();
    res.json({
      ...saved,
      categories: db.getAllCategoriesAdmin(),
      services: db.getAllServicesAdmin(true),
      botButtons: db.getBotButtons(true),
      botCommands: db.getBotCommands(true),
      defaultSystemButtons: db.getDefaultSystemButtonsConfig(),
      currencies: db.getCurrencies(true),
      settings: db.getAllSettings(),
    });
  });

  app.get('/api/admin/backup/export', requireAdminAuth, (_req, res) => {
    const backup = db.exportWorkspaceConfig();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="bot-workspace-backup-${new Date().toISOString().slice(0, 10)}.json"`
    );
    res.send(JSON.stringify(backup, null, 2));
  });

  app.post('/api/admin/backup/import', requireAdminAuth, (req, res) => {
    const backup = req.body;
    if (!backup || !Array.isArray(backup.categories) || !Array.isArray(backup.services)) {
      res.status(400).json({ error: 'ملف النسخة الاحتياطية غير صالح أو تالف.' });
      return;
    }
    try {
      db.importWorkspaceConfig(backup);
      res.json({
        ok: true,
        message: 'تم استعادة النسخة الاحتياطية وتحديث إعدادات البوت والخدمات بنجاح.',
        summary: db.getDatabaseSummary(),
      });
    } catch {
      res.status(400).json({
        error: 'فشل استعادة النسخة الاحتياطية: تنسيق البيانات غير صالح.',
      });
    }
  });

  // ---- Deposits ----
  app.post('/api/admin/deposits/:id/approve', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const dep = id !== null ? db.approveDeposit(id) : null;
    if (!dep) {
      res.status(400).json({ error: 'هذا الطلب تمت معالجته مسبقاً أو غير موجود.' });
      return;
    }
    void telegramBot.notifyCustomerDepositDecision(dep, true);
    res.json({ deposit: dep, user: db.getUser(dep.user_id) });
  });

  app.post('/api/admin/deposits/:id/reject', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const body = (req.body ?? {}) as { reason?: unknown };
    const cleanReason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    const dep = id !== null ? db.rejectDeposit(id, cleanReason || null) : null;
    if (!dep) {
      res.status(400).json({ error: 'هذا الطلب تمت معالجته مسبقاً أو غير موجود.' });
      return;
    }
    void telegramBot.notifyCustomerDepositDecision(dep, false, cleanReason || null);
    res.json({ deposit: dep });
  });

  app.get('/api/admin/deposits/:id/receipt', requireAdminAuth, async (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (id === null) {
      res.status(400).json({ error: 'معرف طلب الشحن غير صالح.' });
      return;
    }
    const dep = db.getDeposits().find((d) => d.id === id);
    if (!dep) {
      res.status(404).json({ error: 'طلب الشحن غير موجود.' });
      return;
    }
    const fileId = (dep.receipt_file_id ?? '').trim();
    if (!fileId || !/^[A-Za-z0-9_-]{8,256}$/.test(fileId)) {
      res.status(404).json({ error: 'لا توجد صورة إيصال مرفقة لهذا الطلب.' });
      return;
    }
    if (!BOT_TOKEN || isPlaceholderValue(BOT_TOKEN)) {
      res.status(503).json({ error: 'تعذر عرض الإيصال لأن توكن بوت تيليجرام غير مهيأ على الخادم.' });
      return;
    }
    try {
      const metaRes = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`,
        { signal: AbortSignal.timeout(10000) }
      );
      if (!metaRes.ok) {
        res.status(502).json({ error: 'تعذر جلب بيانات ملف الإيصال من تيليجرام.' });
        return;
      }
      const meta = (await metaRes.json()) as {
        ok?: boolean;
        result?: { file_path?: string; file_size?: number };
      };
      const filePath = meta?.result?.file_path?.trim();
      if (!meta?.ok || !filePath || filePath.includes('..') || filePath.startsWith('/')) {
        res.status(404).json({ error: 'ملف الإيصال غير متاح على تيليجرام.' });
        return;
      }
      const fileRes = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`, {
        signal: AbortSignal.timeout(15000),
      });
      if (!fileRes.ok) {
        res.status(502).json({ error: 'تعذر تحميل صورة الإيصال من تيليجرام.' });
        return;
      }
      const buf = Buffer.from(await fileRes.arrayBuffer());
      if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
        res.status(413).json({ error: 'حجم ملف الإيصال غير مسموح به.' });
        return;
      }
      const lower = filePath.toLowerCase();
      const contentType = lower.endsWith('.png')
        ? 'image/png'
        : lower.endsWith('.webp')
        ? 'image/webp'
        : lower.endsWith('.gif')
        ? 'image/gif'
        : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
        ? 'image/jpeg'
        : 'application/octet-stream';
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(buf);
    } catch {
      res.status(502).json({ error: 'انتهت مهلة الاتصال أثناء تحميل صورة الإيصال.' });
    }
  });

  // ---- Categories ----
  app.post('/api/admin/categories', requireAdminAuth, (req, res) => {
    const { name, icon, description } = (req.body ?? {}) as {
      name?: string;
      icon?: string;
      description?: string;
    };
    const cleanName = String(name ?? '').trim();
    if (!cleanName || cleanName.length > 80) {
      res.status(400).json({ error: 'يرجى إدخال اسم القسم (حتى 80 حرفاً).' });
      return;
    }
    const id = db.addCategory(
      cleanName,
      String(icon ?? '📁').trim().slice(0, 12) || '📁',
      String(description ?? '').trim().slice(0, 500)
    );
    res.status(201).json({ category: db.getCategoryById(id) });
  });

  app.patch('/api/admin/categories/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const { name, icon, description, is_active } = (req.body ?? {}) as {
      name?: string;
      icon?: string;
      description?: string;
      is_active?: boolean;
    };
    const updated =
      id !== null
        ? db.updateCategory(id, {
            name: name !== undefined ? String(name).trim().slice(0, 80) : undefined,
            icon: icon !== undefined ? String(icon).trim().slice(0, 12) : undefined,
            description:
              description !== undefined ? String(description).trim().slice(0, 500) : undefined,
            is_active: typeof is_active === 'boolean' ? is_active : undefined,
          })
        : null;
    if (!updated) {
      res.status(404).json({ error: 'القسم غير موجود.' });
      return;
    }
    res.json({ category: updated });
  });

  app.post('/api/admin/categories/:id/toggle', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const updated = id !== null ? db.toggleCategoryVisibility(id) : null;
    if (!updated) {
      res.status(404).json({ error: 'القسم غير موجود.' });
      return;
    }
    res.json({ category: updated });
  });

  app.delete('/api/admin/categories/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (id === null || !db.deleteCategory(id)) {
      res.status(404).json({ error: 'القسم غير موجود.' });
      return;
    }
    res.json({ ok: true });
  });

  // ---- Services ----
  app.post('/api/admin/services', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as {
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
    const rawCatId = body.categoryId;
    const hasExplicitPositiveCat =
      rawCatId !== undefined && rawCatId !== null && Number(rawCatId) > 0;
    const catId = hasExplicitPositiveCat ? parsePositiveInt(rawCatId) : 0;
    const parsedPrice = Number.parseFloat(String(body.price));
    const cleanName = String(body.name ?? '').trim();
    if (
      catId === null ||
      (catId > 0 && !db.getCategoryById(catId)) ||
      !cleanName ||
      cleanName.length > 140 ||
      !Number.isFinite(parsedPrice) ||
      parsedPrice < 0 ||
      parsedPrice > 100_000
    ) {
      res.status(400).json({ error: 'يرجى التحقق من بيانات الخدمة واسمها والسعر.' });
      return;
    }
    const allowedType: ServiceApiType =
      body.apiType === 'sms' || body.apiType === 'smm' || body.apiType === 'manual'
        ? body.apiType
        : 'manual';
    const minAmt = Math.max(1, Number.parseInt(String(body.minAmount ?? 1), 10) || 1);
    const maxAmt = Math.max(minAmt, Number.parseInt(String(body.maxAmount ?? minAmt), 10) || minAmt);
    const defaultProvider =
      allowedType === 'sms'
        ? 'Hero-SMS'
        : allowedType === 'smm'
          ? 'JustAnotherPanel'
          : 'تنفيذ مباشر';
    const resolvedProvider = body.providerName?.trim().slice(0, 64) || defaultProvider;
    const resolvedApiId = body.apiServiceId?.trim().slice(0, 80) || null;
    const rawReply = String(body.reply_message ?? body.replyMessage ?? '').trim();
    if (rawReply.length > 1500) {
      res.status(400).json({ error: 'رسالة الرد المخصصة للخدمة طويلة جداً (الحد الأقصى 1500 حرف).' });
      return;
    }

    const id = db.addService(
      catId,
      cleanName,
      String(body.description ?? 'تنفيذ فوري').trim().slice(0, 600),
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

  app.patch('/api/admin/services/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (id === null) {
      res.status(404).json({ error: 'الخدمة غير موجودة.' });
      return;
    }
    const body = (req.body ?? {}) as {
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
    if (
      body.reply_message !== undefined &&
      body.reply_message !== null &&
      String(body.reply_message).trim().length > 1500
    ) {
      res.status(400).json({ error: 'رسالة الرد المخصصة للخدمة طويلة جداً (الحد الأقصى 1500 حرف).' });
      return;
    }
    const parsedPrice =
      body.price !== undefined ? Number.parseFloat(String(body.price)) : undefined;
    if (
      parsedPrice !== undefined &&
      (!Number.isFinite(parsedPrice) || parsedPrice < 0 || parsedPrice > 100_000)
    ) {
      res.status(400).json({ error: 'يرجى إدخال سعر صالح.' });
      return;
    }
    const nextCatId =
      body.category_id === 0
        ? 0
        : body.category_id !== undefined
          ? parsePositiveInt(body.category_id) ?? undefined
          : undefined;
    const updated = db.updateService(id, {
      category_id: nextCatId,
      name: body.name !== undefined ? String(body.name).trim().slice(0, 140) : undefined,
      description:
        body.description !== undefined ? String(body.description).trim().slice(0, 600) : undefined,
      reply_message:
        body.reply_message !== undefined
          ? body.reply_message === null
            ? null
            : String(body.reply_message).trim().slice(0, 1500) || null
          : undefined,
      price: parsedPrice,
      is_active: typeof body.is_active === 'boolean' ? body.is_active : undefined,
      api_type:
        body.api_type === 'sms' || body.api_type === 'smm' || body.api_type === 'manual'
          ? body.api_type
          : undefined,
      provider_name:
        body.provider_name !== undefined
          ? typeof body.provider_name === 'string'
            ? body.provider_name.trim().slice(0, 64) || null
            : null
          : undefined,
      api_service_id:
        body.api_service_id !== undefined
          ? typeof body.api_service_id === 'string'
            ? body.api_service_id.trim().slice(0, 80) || null
            : null
          : undefined,
    });
    if (!updated) {
      res.status(404).json({ error: 'الخدمة غير موجودة.' });
      return;
    }
    res.json({ service: updated });
  });

  app.post('/api/admin/services/:id/toggle', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const updated = id !== null ? db.toggleServiceVisibility(id) : null;
    if (!updated) {
      res.status(404).json({ error: 'الخدمة غير موجودة.' });
      return;
    }
    res.json({ service: updated });
  });

  app.patch('/api/admin/services/:id/price', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const price = Number.parseFloat(String((req.body as { price?: number }).price));
    if (id === null || !Number.isFinite(price) || price < 0 || price > 100_000) {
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

  app.delete('/api/admin/services/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (id === null || !db.deleteService(id)) {
      res.status(404).json({ error: 'الخدمة غير موجودة.' });
      return;
    }
    res.json({ ok: true });
  });

  // ---- Payment Methods & Settings ----
  app.put('/api/admin/payment-methods/:key', requireAdminAuth, (req, res) => {
    const { details, title } = (req.body ?? {}) as { details?: string; title?: string };
    if (!details || !details.trim()) {
      res.status(400).json({ error: 'يرجى إدخال تفاصيل الحساب.' });
      return;
    }
    const updated = db.updatePaymentMethod(
      String(req.params.key ?? ''),
      details.trim().slice(0, 1500),
      title ? title.trim().slice(0, 120) : undefined
    );
    if (!updated) {
      res.status(404).json({ error: 'طريقة الدفع غير موجودة.' });
      return;
    }
    res.json({ paymentMethod: updated });
  });

  app.put('/api/admin/settings', requireAdminAuth, (req, res) => {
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
      'human_verification_enabled',
      'maintenance_mode',
      'maintenance_text',
      'herosms_section_label',
      'herosms_section_text',
      'jap_section_label',
      'jap_section_text',
      'provider_profit_margin',
      'studio_countries_json',
      CHANNEL_TEMPLATE_SETTING_KEYS.enabled,
      CHANNEL_TEMPLATE_SETTING_KEYS.template,
      CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonEnabled,
      CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonLabel,
      CHANNEL_TEMPLATE_SETTING_KEYS.botButtonEnabled,
      CHANNEL_TEMPLATE_SETTING_KEYS.botButtonLabel,
      CHANNEL_TEMPLATE_SETTING_KEYS.buttonLayout,
    ]);
    const updates = (req.body ?? {}) as Record<string, unknown>;
    for (const [k, rawVal] of Object.entries(updates)) {
      if (!allowedKeys.has(k) || typeof rawVal !== 'string') continue;
      const v = rawVal.trim();
      if (k === 'referral_reward' || k === 'provider_profit_margin') {
        const parsed = Number.parseFloat(v);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 500) continue;
        db.setSetting(k, String(parsed));
      } else if (k === 'maintenance_mode') {
        db.setSetting(k, v === '1' ? '1' : '0');
      } else if (k === 'maintenance_text') {
        const nextText = rawVal.replace(/\r\n/g, '\n').trim();
        if (nextText.length <= 2500) {
          db.setSetting(k, nextText || DEFAULT_MAINTENANCE_TEXT);
        }
      } else if (
        k === 'show_herosms_section' ||
        k === 'show_jap_section' ||
        k === 'human_verification_enabled' ||
        k === CHANNEL_TEMPLATE_SETTING_KEYS.enabled ||
        k === CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonEnabled ||
        k === CHANNEL_TEMPLATE_SETTING_KEYS.botButtonEnabled
      ) {
        db.setSetting(k, v === '0' ? '0' : '1');
        if (k === 'show_herosms_section' || k === 'show_jap_section') {
          db.syncSystemSectionSettingToBotButton(k, db.getSetting(k));
        }
      } else if (k === CHANNEL_TEMPLATE_SETTING_KEYS.buttonLayout) {
        db.setSetting(k, v === 'stacked' ? 'stacked' : 'row');
      } else if (
        k === CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonLabel ||
        k === CHANNEL_TEMPLATE_SETTING_KEYS.botButtonLabel
      ) {
        const fallbackLabel =
          k === CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonLabel
            ? DEFAULT_CHANNEL_ORDER_BUTTON_LABEL
            : DEFAULT_CHANNEL_BOT_BUTTON_LABEL;
        db.setSetting(k, (v || fallbackLabel).slice(0, 64));
      } else if (k === CHANNEL_TEMPLATE_SETTING_KEYS.template) {
        const nextTemplate = rawVal.replace(/\r\n/g, '\n').trim();
        if (nextTemplate.length <= 3000) {
          db.setSetting(k, nextTemplate || DEFAULT_CHANNEL_BROADCAST_TEMPLATE);
        }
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

  app.post('/api/admin/channel-template/test', requireAdminAuth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await telegramBot.sendTestChannelTemplateMessage({
      channelId: typeof body.channelId === 'string' ? body.channelId : undefined,
      template: typeof body.template === 'string' ? body.template : undefined,
      orderButtonEnabled:
        typeof body.orderButtonEnabled === 'boolean' ? body.orderButtonEnabled : undefined,
      orderButtonLabel:
        typeof body.orderButtonLabel === 'string' ? body.orderButtonLabel : undefined,
      botButtonEnabled:
        typeof body.botButtonEnabled === 'boolean' ? body.botButtonEnabled : undefined,
      botButtonLabel:
        typeof body.botButtonLabel === 'string' ? body.botButtonLabel : undefined,
      buttonLayout: body.buttonLayout === 'stacked' ? 'stacked' : 'row',
      serviceId: body.serviceId !== undefined ? Number(body.serviceId) : undefined,
      serviceName: typeof body.serviceName === 'string' ? body.serviceName : undefined,
      priceUsd: body.priceUsd !== undefined ? Number(body.priceUsd) : undefined,
      quantity: body.quantity !== undefined ? Number(body.quantity) : undefined,
      status:
        body.status === 'pending' ||
        body.status === 'processing' ||
        body.status === 'completed' ||
        body.status === 'cancelled'
          ? body.status
          : undefined,
    });
    res.json(result);
  });

  // ---- Users & Balances ----
  app.get('/api/admin/users/lookup/:identifier', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.identifier);
    if (id === null) {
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

  app.post('/api/admin/users/:identifier/balance', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.identifier);
    const body = (req.body ?? {}) as { amount?: number; note?: string };
    const amount = Number.parseFloat(String(body.amount));
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : undefined;
    if (id === null || !Number.isFinite(amount) || Math.abs(amount) > 100_000) {
      res.status(400).json({ error: 'يرجى إدخال معرف ومبلغ صحيحين.' });
      return;
    }
    const updated = db.updateBalance(id, amount, note);
    if (!updated) {
      res.status(400).json({ error: 'تعذر التعديل: المستخدم غير موجود أو الرصيد سيصبح سالباً.' });
      return;
    }
    res.json({ user: updated });
  });

  app.post('/api/admin/users/:identifier/toggle-ban', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.identifier);
    const updated = id !== null ? db.toggleUserBan(id) : null;
    if (!updated) {
      res.status(404).json({ error: 'المستخدم غير موجود.' });
      return;
    }
    res.json({ user: updated });
  });

  // ---- Required Channels & Broadcast ----
  app.post('/api/admin/channels', requireAdminAuth, (req, res) => {
    const { channelId, title, inviteLink } = (req.body ?? {}) as {
      channelId?: string;
      title?: string;
      inviteLink?: string;
    };
    const cleanChan = String(channelId ?? '').trim();
    const cleanTitle = String(title ?? '').trim();
    const cleanLink = String(inviteLink ?? '').trim();
    if (!cleanChan || !cleanTitle || !isValidExternalButtonUrl(cleanLink)) {
      res.status(400).json({ error: 'يرجى إدخال معرف القناة والاسم ورابط دعوة يبدأ بـ https://' });
      return;
    }
    const channel = db.addRequiredChannel(cleanChan, cleanTitle, cleanLink);
    res.status(201).json({ channel });
  });

  app.delete('/api/admin/channels/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (id === null || !db.deleteRequiredChannel(id)) {
      res.status(404).json({ error: 'القناة غير موجودة.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/admin/broadcast', requireAdminAuth, async (req, res) => {
    const { message } = (req.body ?? {}) as { message?: string };
    const cleanMsg = String(message ?? '').trim();
    if (!cleanMsg || cleanMsg.length > 3500) {
      res.status(400).json({ error: 'يرجى كتابة نص الإذاعة (حتى 3500 حرف).' });
      return;
    }
    const delivery = await telegramBot.sendBroadcast(cleanMsg);
    const log = db.addBroadcastLog(cleanMsg);
    res.status(201).json({ log, delivery });
  });

  // ---- Multi-Currency & Exchange Rates ----
  app.get('/api/admin/currencies', requireAdminAuth, (_req, res) => {
    res.json({
      currencies: db.getCurrencies(true),
      defaultCurrency: db.getDefaultCurrency(),
    });
  });

  app.post('/api/admin/currencies', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = db.upsertCurrency({
      code: String(body.code ?? ''),
      name: typeof body.name === 'string' ? body.name : undefined,
      symbol: typeof body.symbol === 'string' ? body.symbol : undefined,
      buttonLabel: typeof body.buttonLabel === 'string' ? body.buttonLabel : undefined,
      ratePerUsd: body.ratePerUsd !== undefined ? Number(body.ratePerUsd) : undefined,
      decimals: body.decimals !== undefined ? Number(body.decimals) : undefined,
      symbolPosition: body.symbolPosition === 'prefix' ? 'prefix' : 'suffix',
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
      isDefault: body.isDefault !== undefined ? Boolean(body.isDefault) : false,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(201).json({
      currency: result.currency,
      currencies: result.currencies,
      defaultCurrency: db.getDefaultCurrency(),
    });
  });

  app.patch('/api/admin/currencies/:code', requireAdminAuth, (req, res) => {
    const code = String(req.params.code ?? '');
    const existing = db.getCurrencyByCode(code);
    if (!existing) {
      res.status(404).json({ error: 'العملة غير موجودة.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = db.upsertCurrency({
      code: existing.code,
      name: body.name !== undefined ? String(body.name) : existing.name,
      symbol: body.symbol !== undefined ? String(body.symbol) : existing.symbol,
      buttonLabel: body.buttonLabel !== undefined ? String(body.buttonLabel) : existing.buttonLabel,
      ratePerUsd: body.ratePerUsd !== undefined ? Number(body.ratePerUsd) : existing.ratePerUsd,
      decimals: body.decimals !== undefined ? Number(body.decimals) : existing.decimals,
      symbolPosition:
        body.symbolPosition === 'prefix' || body.symbolPosition === 'suffix'
          ? body.symbolPosition
          : existing.symbolPosition,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : existing.isActive,
      isDefault: body.isDefault !== undefined ? Boolean(body.isDefault) : existing.isDefault,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({
      currency: result.currency,
      currencies: result.currencies,
      defaultCurrency: db.getDefaultCurrency(),
    });
  });

  app.delete('/api/admin/currencies/:code', requireAdminAuth, (req, res) => {
    const result = db.deleteCurrency(String(req.params.code ?? ''));
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({
      ok: true,
      currencies: result.currencies,
      defaultCurrency: db.getDefaultCurrency(),
    });
  });

  app.post('/api/admin/currencies/reset', requireAdminAuth, (_req, res) => {
    const currencies = db.resetDefaultCurrencies();
    res.json({
      ok: true,
      currencies,
      defaultCurrency: db.getDefaultCurrency(),
    });
  });

  app.post('/api/admin/orders/check-smm-active', requireAdminAuth, async (_req, res) => {
    const candidates = db.getActiveProcessingSmmOrders(25);

    let updatedCount = 0;
    let failedCount = 0;

    for (const order of candidates) {
      const provider = resolveProviderForOrder(order);
      const providerId = provider?.id ?? 'jap';
      const statusRes =
        providerId === 'jap'
          ? await smmClient.getOrderStatus(order.external_order_id!)
          : await checkProviderSmmOrderStatus(providerId, order.external_order_id!);
      if (!statusRes.ok) {
        failedCount += 1;
        continue;
      }
      const summary = computeSmmTrackingSummary({
        quantity: order.quantity,
        startCount: statusRes.startCount,
        remains: statusRes.remains,
        providerStatus: statusRes.status,
        fallbackOrderStatus: order.status,
      });
      const updatedOrder = db.updateOrderSmmTracking(order.id, {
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
      updatedCount += 1;
    }

    res.json({
      ok: true,
      checkedCount: candidates.length,
      updatedCount,
      failedCount,
    });
  });
}
