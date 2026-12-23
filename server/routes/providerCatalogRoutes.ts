import type { Express } from 'express';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';
import { hasValidAdminSession, requireAdminAuth } from '../security/auth.ts';
import { mutationRateLimiter } from '../security/firewall.ts';
import {
  fetchAllProvidersCatalogSummary,
  fetchProviderFullCatalog,
  fetchProviderServiceCountries,
  fetchUnifiedAllProvidersCatalog,
  importProviderServicesToBot,
  importSmsCountryServiceToBot,
  removeSmsCountryServiceFromBot,
} from '../services/multiProviderCatalogService.ts';
import {
  checkProviderSmmOrderStatus,
  executeProviderSmmOrder,
  executeProviderSmsOrder,
  generateCleanUniqueSimPhone,
  resolveProviderForOrder,
} from '../services/providerOrderRouter.ts';
import {
  checkProviderBalance,
  getProviderApiKey,
  getProviderDefinition,
  listProviderDirectory,
  setActivePrimaryProvider,
  toggleProviderEnabled,
} from '../services/providerRegistry.ts';
import { smmClient } from '../services/smmService.ts';
import { formatUsdPrice, roundUsdPrecision } from '../../shared/currencies.ts';
import {
  getSmsCountryRule,
  isCountryVisibleToCustomers,
  mutateSmsCountryRule,
  saveSmsCountryRule,
  type CountryRuleAction,
  type SmsCountryRuleMode,
} from '../services/smsCountryRules.ts';
import {
  cancelHeroSmsOrder,
  inferSmsCoordsFromName,
  replaceHeroSmsOrderNumber,
} from '../services/smsOrderActions.ts';
import { smsClient } from '../services/smsService.ts';
import {
  calculateSmmTotalCost,
  filterHeroApps,
  filterJapServices,
} from '../../src/utils/providerCatalog.ts';
import { filterAndPaginateCatalog } from '../../src/utils/multiProviderCatalog.ts';
import {
  checkMaintenanceForCaller,
  checkSmsActivationCodeUnified,
  finalizeOrderPurchaseResponse,
  generateSecureNumericCode,
  parsePositiveInt,
  resolveCustomerContext,
  resolveServerCatalogUnitPrice,
  validateCleanText,
  validateIdentifierCode,
  validateSafeTargetLink,
} from './sharedHelpers.ts';

export function registerProviderCatalogRoutes(app: Express): void {
  // ---- Admin Provider Balance, Sync, Directory & Toggles ----
  app.post('/api/admin/providers/herosms/balance', requireAdminAuth, async (_req, res) => {
    res.json(await checkProviderBalance('herosms'));
  });

  app.post('/api/admin/providers/jap/balance', requireAdminAuth, async (_req, res) => {
    res.json(await checkProviderBalance('jap'));
  });

  app.post('/api/admin/providers/sync', requireAdminAuth, async (req, res) => {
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

  app.get('/api/admin/providers', requireAdminAuth, (_req, res) => {
    res.json({ providers: listProviderDirectory() });
  });

  app.post('/api/admin/providers/:id/balance', requireAdminAuth, async (req, res) => {
    const providerId = String(req.params.id ?? '').trim().toLowerCase();
    res.json(await checkProviderBalance(providerId));
  });

  app.post('/api/admin/providers/:id/activate', requireAdminAuth, (req, res) => {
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

  app.post('/api/admin/providers/:id/toggle', requireAdminAuth, (req, res) => {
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

  // ---- Hero-SMS & JAP Direct Storefront Browse + Authoritative Purchase ----
  app.get('/api/providers/herosms/apps', async (req, res) => {
    const q = String(req.query.q ?? '');
    const forceRefresh = req.query.refresh === '1';
    const result = await smsClient.getServicesList(forceRefresh);
    const filtered = filterHeroApps(result.apps, q);

    res.json({
      ok: result.ok,
      configured: smsClient.isConfigured(),
      total: result.apps.length,
      apps: filtered,
      error: result.error,
    });
  });

  app.get('/api/providers/herosms/countries', async (req, res) => {
    const serviceCode = String(req.query.service ?? '').trim().toLowerCase();
    const forceRefresh = req.query.refresh === '1';
    const includeHidden = req.query.includeHidden === '1' && hasValidAdminSession(req);
    if (!serviceCode) {
      res.status(400).json({ error: 'يرجى تحديد رمز التطبيق (service).' });
      return;
    }
    const result = await smsClient.getCountriesForService(serviceCode, forceRefresh);
    const rule = getSmsCountryRule('herosms', serviceCode);
    const filteredCountries = includeHidden
      ? result.countries
      : result.countries.filter((c) => isCountryVisibleToCustomers(c.countryId, rule));

    res.json({
      ...result,
      countries: filteredCountries,
      totalBeforeFilter: result.countries.length,
      countryRule: rule,
      serviceCode,
      marginPercent: smsClient.getProfitMargin(),
    });
  });

  app.post('/api/providers/herosms/order', mutationRateLimiter, async (req, res) => {
    const { userId, serviceCode, serviceName, countryId, countryName, expectedPrice } =
      (req.body ?? {}) as {
        userId?: number;
        serviceCode?: string;
        serviceName?: string;
        countryId?: string;
        countryName?: string;
        expectedPrice?: number;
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

    if (user.telegram_id !== ADMIN_ID) {
      const rule = getSmsCountryRule('herosms', cleanCode);
      if (!isCountryVisibleToCustomers(cleanCountry, rule)) {
        res.status(403).json({ error: 'هذه الدولة غير مفعّلة حالياً من قبل الإدارة لهذا التطبيق.' });
        return;
      }
    }

    // Authoritative server-side sell price (prevents price tampering from client)
    const countriesRes = await smsClient.getCountriesForService(cleanCode);
    const matchedCountry = countriesRes.countries.find((c) => c.countryId === cleanCountry);
    let finalPrice = matchedCountry?.sellPrice;
    if (finalPrice === undefined || !Number.isFinite(finalPrice) || finalPrice <= 0) {
      const catalogPricing = await resolveServerCatalogUnitPrice({
        providerId: 'herosms',
        serviceId: cleanCode,
        countryId: cleanCountry,
        categoryType: 'sms',
      });
      if (!catalogPricing.found) {
        res.status(404).json({
          error: 'التطبيق أو الدولة المطلوبة غير متوفرة حالياً في قائمة المزود.',
        });
        return;
      }
      finalPrice = catalogPricing.price;
    }

    if (user.balance < finalPrice) {
      res.status(400).json({
        error: `رصيدك غير كافٍ! سعر الرقم $${formatUsdPrice(finalPrice)} ورصيدك الحالي $${formatUsdPrice(user.balance)}.`,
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

    res
      .status(201)
      .json(await finalizeOrderPurchaseResponse(order, user.telegram_id, { providerLive: true }));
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

  app.post('/api/providers/jap/order', mutationRateLimiter, async (req, res) => {
    const { userId, serviceId, targetLink, quantity } = (req.body ?? {}) as {
      userId?: number;
      serviceId?: string | number;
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

    const cleanServiceId = String(serviceId ?? '').trim();
    const linkCheck = validateSafeTargetLink(targetLink);
    const parsedQty = parsePositiveInt(quantity);

    if (!cleanServiceId || !linkCheck.ok) {
      res.status(400).json({
        error: !linkCheck.ok ? linkCheck.error : 'يرجى تحديد الخدمة وإدخال الرابط المستهدف.',
      });
      return;
    }

    const japService = await smmClient.getServiceById(cleanServiceId);
    if (!japService) {
      res.status(404).json({ error: 'الخدمة المطلوبة غير موجودة في قائمة JustAnotherPanel.' });
      return;
    }

    if (parsedQty === null || parsedQty < japService.min || parsedQty > japService.max) {
      res.status(400).json({
        error: `الكمية يجب أن تكون بين ${japService.min} و ${japService.max}.`,
      });
      return;
    }

    const totalCost = calculateSmmTotalCost(japService.rate, parsedQty, smmClient.getProfitMargin());
    if (user.balance < totalCost) {
      res.status(400).json({
        error: `رصيدك غير كافٍ! التكلفة المطلوبة $${formatUsdPrice(totalCost)} ورصيدك الحالي $${formatUsdPrice(user.balance)}.`,
      });
      return;
    }

    const japRes = await smmClient.addOrderDetailed(japService.service, linkCheck.value, parsedQty);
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
      targetLink: linkCheck.value,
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

    res
      .status(201)
      .json(
        await finalizeOrderPurchaseResponse(order, user.telegram_id, {
          externalOrderId: japRes.orderId,
        })
      );
  });

  // ---- Unified Multi-Provider Live API Catalogs ----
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
    const providerCheck = validateIdentifierCode(String(req.params.providerId ?? '').toLowerCase(), 'معرّف المزود');
    if (!providerCheck.ok) {
      res.status(400).json({ ok: false, error: providerCheck.error });
      return;
    }
    const providerId = providerCheck.value;
    const category = String(req.query.category ?? 'all').slice(0, 120);
    const q = String(req.query.q ?? '').slice(0, 160);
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
    const providerCheck = validateIdentifierCode(String(req.params.providerId ?? '').toLowerCase(), 'معرّف المزود');
    if (!providerCheck.ok) {
      res.status(400).json({ ok: false, error: providerCheck.error });
      return;
    }
    const providerId = providerCheck.value;
    const rawServiceId = String(req.query.service ?? '').trim();
    if (rawServiceId) {
      const svcCheck = validateIdentifierCode(rawServiceId, 'معرّف الخدمة');
      if (!svcCheck.ok) {
        res.status(400).json({ ok: false, error: svcCheck.error });
        return;
      }
    }
    const serviceId = rawServiceId;
    const forceRefresh = req.query.refresh === '1';
    const includeHidden = req.query.includeHidden === '1' && hasValidAdminSession(req);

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

  app.post('/api/providers/catalog/:providerId/order', mutationRateLimiter, async (req, res) => {
    const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
    const def = getProviderDefinition(providerId);
    if (!def) {
      res.status(404).json({ error: 'المزود غير معروف.' });
      return;
    }

    const { userId, serviceId, serviceName, countryId, countryName, targetLink, quantity, unitPrice } =
      (req.body ?? {}) as {
        userId?: number;
        serviceId?: string;
        serviceName?: string;
        countryId?: string;
        countryName?: string;
        targetLink?: string;
        quantity?: number;
        unitPrice?: number;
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

    const serviceIdCheck = validateIdentifierCode(serviceId, 'معرّف الخدمة');
    if (!serviceIdCheck.ok) {
      res.status(400).json({ error: serviceIdCheck.error });
      return;
    }
    const cleanServiceId = serviceIdCheck.value;

    const serviceNameCheck = validateCleanText(serviceName ?? cleanServiceId, {
      fieldLabel: 'اسم الخدمة',
      minLength: 1,
      maxLength: 200,
    });
    if (!serviceNameCheck.ok) {
      res.status(400).json({ error: serviceNameCheck.error });
      return;
    }
    const cleanServiceName = serviceNameCheck.value;

    const rawCountryId = String(countryId ?? '').trim();
    if (rawCountryId) {
      const countryCheck = validateIdentifierCode(rawCountryId, 'معرّف الدولة');
      if (!countryCheck.ok) {
        res.status(400).json({ error: countryCheck.error });
        return;
      }
    }

    const inferred = inferSmsCoordsFromName(`${cleanServiceName} ${countryName ?? ''}`);
    const resolvedCountryId = rawCountryId || inferred.countryId;

    if (def.category === 'sms') {
      const authoritativePricing = await resolveServerCatalogUnitPrice({
        providerId: def.id,
        serviceId: cleanServiceId,
        countryId: resolvedCountryId,
        categoryType: 'sms',
      });
      if (!authoritativePricing.found) {
        res.status(404).json({
          error: 'الخدمة أو الدولة المطلوبة غير متوفرة حالياً لدى المزود.',
        });
        return;
      }
      const safePrice = authoritativePricing.price;

      if (user.balance < safePrice) {
        res.status(400).json({
          error: `رصيدك غير كافٍ! سعر الرقم $${formatUsdPrice(safePrice)} ورصيدك $${formatUsdPrice(user.balance)}.`,
        });
        return;
      }

      if (user.telegram_id !== ADMIN_ID) {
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

      const resolvedCountry = countryName?.trim() || authoritativePricing.countryName;
      const label = resolvedCountry
        ? `[${def.name}] رقم ${cleanServiceName} — ${resolvedCountry}`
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
      res.status(201).json(
        await finalizeOrderPurchaseResponse(order, user.telegram_id, {
          providerLive: execRes.providerLive,
        })
      );
      return;
    }

    // SMM direct order: validate target link and quantity syntax first, then resolve authoritative server price
    const linkCheck = validateSafeTargetLink(targetLink);
    if (!linkCheck.ok) {
      res.status(400).json({ error: linkCheck.error });
      return;
    }
    const parsedQty =
      quantity === undefined || quantity === null || String(quantity).trim() === ''
        ? 100
        : parsePositiveInt(quantity);
    if (parsedQty === null) {
      res.status(400).json({ error: 'الكمية يجب أن تكون رقماً صحيحاً موجباً.' });
      return;
    }

    const authoritativePricing = await resolveServerCatalogUnitPrice({
      providerId: def.id,
      serviceId: cleanServiceId,
      categoryType: 'smm',
    });
    if (!authoritativePricing.found) {
      res.status(404).json({
        error: 'الخدمة المطلوبة غير متوفرة حالياً في قائمة المزود.',
      });
      return;
    }
    const safePrice = authoritativePricing.price;

    const minAllowed = authoritativePricing.min ?? 1;
    const maxAllowed = authoritativePricing.max ?? 1_000_000;
    if (parsedQty < minAllowed || parsedQty > maxAllowed) {
      res.status(400).json({
        error: `الكمية المطلوبة يجب أن تكون بين ${minAllowed} و ${maxAllowed}.`,
      });
      return;
    }

    const totalCost = Math.max(0.00001, roundUsdPrecision((safePrice / 1000) * parsedQty));
    if (user.balance < totalCost) {
      res.status(400).json({
        error: `رصيدك غير كافٍ! التكلفة المطلوبة $${formatUsdPrice(totalCost)} ورصيدك $${formatUsdPrice(user.balance)}.`,
      });
      return;
    }

    const smmRes = await executeProviderSmmOrder(def.id, {
      apiServiceId: cleanServiceId,
      serviceName: cleanServiceName,
      targetLink: linkCheck.value,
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
      targetLink: linkCheck.value,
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
    res.status(201).json(
      await finalizeOrderPurchaseResponse(order, user.telegram_id, {
        providerLive: smmRes.providerLive,
        externalOrderId: smmRes.externalOrderId ?? null,
      })
    );
  });

  // ---- Admin Catalog Imports & Country Rules ----
  app.post('/api/admin/providers/catalog/:providerId/import', requireAdminAuth, async (req, res) => {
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

    let targetItems = Array.isArray(items)
      ? items
          .filter(
            (it) =>
              it &&
              typeof it.id === 'string' &&
              typeof it.name === 'string' &&
              Number.isFinite(Number(it.price)) &&
              Number(it.price) >= 0 &&
              Number(it.price) <= 100_000
          )
          .slice(0, 500)
          .map((it) => ({
            id: it.id.trim().slice(0, 80),
            name: it.name.trim().slice(0, 140),
            category: typeof it.category === 'string' ? it.category.trim().slice(0, 80) : undefined,
            price: Number(it.price),
            min: Number.isFinite(Number(it.min)) ? Math.max(1, Math.trunc(Number(it.min))) : undefined,
            max: Number.isFinite(Number(it.max)) ? Math.max(1, Math.trunc(Number(it.max))) : undefined,
            replyMessage:
              typeof it.replyMessage === 'string' ? it.replyMessage.trim().slice(0, 1500) : null,
          }))
      : undefined;
    if ((!targetItems || targetItems.length === 0) && importTopCount && importTopCount > 0) {
      const catalog = await fetchProviderFullCatalog(providerId, false);
      if (!catalog.ok || catalog.items.length === 0) {
        res.status(400).json({
          error: catalog.error || 'لا توجد خدمات متاحة للاستيراد من هذا المزود حالياً.',
        });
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
        replyMessage: null,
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

  app.put('/api/admin/providers/catalog/:providerId/country-rules', requireAdminAuth, (req, res) => {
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

  app.post('/api/admin/providers/catalog/:providerId/import-country', requireAdminAuth, (req, res) => {
    const providerId = String(req.params.providerId ?? '').trim().toLowerCase();
    const body = (req.body ?? {}) as {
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
      serviceId: String(body.serviceId ?? ''),
      serviceName: String(body.serviceName ?? ''),
      countryId: String(body.countryId ?? ''),
      countryName: String(body.countryName ?? ''),
      price: Number(body.price),
      customName: body.customName,
      categoryId: body.categoryId !== undefined ? Number(body.categoryId) : undefined,
      replyMessage: body.replyMessage,
      addToMainMenu: Boolean(body.addToMainMenu),
      buttonLabel: body.buttonLabel,
      buttonRowWidth: body.buttonRowWidth === 'full' ? 'full' : 'half',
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

  app.delete('/api/admin/providers/catalog/:providerId/import-country', requireAdminAuth, (req, res) => {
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
  app.post('/api/admin/catalog/test-service', requireAdminAuth, async (req, res) => {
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
      const pricing = await resolveServerCatalogUnitPrice({
        providerId: def.id,
        serviceId: cleanServiceId,
        countryId: resolvedCountryId,
        categoryType: 'sms',
        fallbackPriceHint: body.unitPrice,
        allowFallbackHint: true,
      });
      const safePrice = pricing.price;

      if (sandboxMode) {
        const simPhone = generateCleanUniqueSimPhone(resolvedCountryId, db.getAllAvoidPhones());
        const simActivationId = `SIM${generateSecureNumericCode(6)}`;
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
          error: `رصيد الإدارة غير كافٍ للتجربة الحية ($${formatUsdPrice(safePrice)} مطلوب).`,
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
        message: `تم حجز رقم حي فعلي من ${def.name} بنجاح! سيتم استرداد $${formatUsdPrice(safePrice)} فوراً إذا قمت بإلغاء الطلب.`,
        adminBalance: db.getUser(ADMIN_ID)?.balance ?? 0,
      });
      return;
    }

    // SMM Test Execution (Sandbox vs Live)
    const linkCheck = validateSafeTargetLink(body.targetLink ?? 'https://instagram.com/test_preview');
    if (!linkCheck.ok) {
      res.status(400).json({ error: linkCheck.error });
      return;
    }
    const parsedQty = Math.max(10, parsePositiveInt(body.quantity ?? 100) ?? 100);
    const pricing = await resolveServerCatalogUnitPrice({
      providerId: def.id,
      serviceId: cleanServiceId,
      categoryType: 'smm',
      fallbackPriceHint: body.unitPrice,
      allowFallbackHint: true,
    });
    const estimatedCost = Math.max(0.00001, roundUsdPrecision((pricing.price / 1000) * parsedQty));

    if (sandboxMode) {
      const simExtId = `SIM-SMM-${generateSecureNumericCode(5)}`;
      const order = db.createOrder({
        userId: ADMIN_ID,
        serviceId: 0,
        serviceNameOverride: `[تجربة ${def.name} #${cleanServiceId}] ${cleanServiceName}`,
        apiTypeOverride: 'smm',
        targetLink: linkCheck.value,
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
        message: `تم تنفيذ محاكاة طلب سوشيال (${def.name}) بكمية ${parsedQty} بدون خصم رصيد. التكلفة التقديرية للعميل: $${formatUsdPrice(estimatedCost)}.`,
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
        error: `رصيد الإدارة غير كافٍ للتجربة الحية ($${formatUsdPrice(estimatedCost)} مطلوب).`,
      });
      return;
    }

    const smmRes = await executeProviderSmmOrder(def.id, {
      apiServiceId: cleanServiceId,
      serviceName: cleanServiceName,
      targetLink: linkCheck.value,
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
      targetLink: linkCheck.value,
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

  app.post('/api/admin/catalog/test-service/:orderId/action', requireAdminAuth, async (req, res) => {
    const orderId = parsePositiveInt(req.params.orderId);
    const { action } = (req.body ?? {}) as { action?: 'check' | 'swap' | 'cancel' | 'check_smm' };
    const order = orderId !== null ? db.getOrderById(orderId) : null;
    if (!order || orderId === null) {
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
      if (!order.activation_id) {
        res.status(400).json({ error: 'لا يوجد معرف تفعيل للطلب.' });
        return;
      }
      const checked = await checkSmsActivationCodeUnified(order);
      res.json({ ok: true, ...checked });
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
}
