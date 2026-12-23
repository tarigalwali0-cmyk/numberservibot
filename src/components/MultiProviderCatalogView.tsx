import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  Filter,
  FlaskConical,
  Globe,
  Heart,
  Layers,
  Loader2,
  MapPin,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { formatUsdPrice, roundUsdPrecision } from '../../shared/currencies';
import { api } from '../api';
import type {
  AdminCatalogTestResult,
  BotButtonRowWidth,
  CategoryRecord,
  OrderRecord,
  ProviderCatalogSummaryItem,
} from '../types';
import type { NotifyFn } from '../utils/toastQueue';
import type {
  ProviderCatalogServiceItem,
  ProviderCountryPriceItem,
} from '../utils/multiProviderCatalog';

interface AnnotatedCountryItem extends ProviderCountryPriceItem {
  importedServiceId?: number | null;
  hiddenForUsers?: boolean;
  inAllowedList?: boolean;
  inBlockedList?: boolean;
}

interface CountryRuleState {
  mode: 'exclude' | 'only_allowed';
  allowedIds: string[];
  blockedIds: string[];
}

interface Props {
  userId: number;
  userBalance: number;
  isAdmin: boolean;
  initialProviderId?: string;
  botCategories?: CategoryRecord[];
  onOrderSuccess: () => Promise<void>;
  onCatalogUpdated: () => Promise<void>;
  onNotify: NotifyFn;
}

const FALLBACK_PROVIDER_SUMMARY: ProviderCatalogSummaryItem[] = [
  { providerId: 'fivesim', providerName: '5sim', category: 'sms', configured: false, publicCatalogAvailable: true, totalServices: 0, ok: true, envVar: 'FIVESIM_API_KEY' },
  { providerId: 'smspool', providerName: 'SMSPool', category: 'sms', configured: false, publicCatalogAvailable: true, totalServices: 0, ok: true, envVar: 'SMSPOOL_API_KEY' },
  { providerId: 'herosms', providerName: 'Hero-SMS', category: 'sms', configured: true, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'HERO_SMS_API_KEY' },
  { providerId: 'jap', providerName: 'JustAnotherPanel (JAP)', category: 'smm', configured: true, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'JAP_API_KEY' },
  { providerId: 'grizzlysms', providerName: 'GrizzlySMS', category: 'sms', configured: false, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'GRIZZLY_SMS_API_KEY' },
  { providerId: 'vaksms', providerName: 'Vak-SMS', category: 'sms', configured: false, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'VAKSMS_API_KEY' },
  { providerId: 'peakerr', providerName: 'Peakerr', category: 'smm', configured: false, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'PEAKERR_API_KEY' },
  { providerId: 'smmkings', providerName: 'SMMKings', category: 'smm', configured: false, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'SMMKINGS_API_KEY' },
  { providerId: 'bulkfollows', providerName: 'BulkFollows', category: 'smm', configured: false, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'BULKFOLLOWS_API_KEY' },
];

export default function MultiProviderCatalogView({
  userId,
  userBalance,
  isAdmin,
  initialProviderId = 'all',
  botCategories = [],
  onOrderSuccess,
  onCatalogUpdated,
  onNotify,
}: Props) {
  const [summary, setSummary] = useState<ProviderCatalogSummaryItem[]>([]);
  const [totalLiveAll, setTotalLiveAll] = useState(0);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const [selectedProviderId, setSelectedProviderId] = useState(initialProviderId);
  const [serviceTypeFilter, setServiceTypeFilter] = useState<'all' | 'sms' | 'smm'>('all');
  const [importedFilter, setImportedFilter] = useState<'all' | 'imported' | 'not_imported'>('all');
  const [items, setItems] = useState<ProviderCatalogServiceItem[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [providerMeta, setProviderMeta] = useState<{
    providerName: string;
    categoryType: 'sms' | 'smm' | 'all';
    configured: boolean;
    publicCatalogAvailable: boolean;
    liveApi: boolean;
    isFallbackPreview: boolean;
    envVar: string;
    total: number;
    filteredTotal: number;
    importedTotal: number;
    page: number;
    totalPages: number;
    error?: string;
  }>({
    providerName: 'جميع المواقع المرتبطة (9 مواقع)',
    categoryType: 'all',
    configured: true,
    publicCatalogAvailable: true,
    liveApi: true,
    isFallbackPreview: false,
    envVar: '',
    total: 0,
    filteredTotal: 0,
    importedTotal: 0,
    page: 1,
    totalPages: 1,
  });

  const [searchQ, setSearchQ] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [page, setPage] = useState(1);
  const [pageLimit, setPageLimit] = useState<number>(30);
  const [importTargetCategoryId, setImportTargetCategoryId] = useState<string>('');
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importingBatch, setImportingBatch] = useState(false);

  // Live SMS Countries Modal State
  const [activeSmsItem, setActiveSmsItem] = useState<ProviderCatalogServiceItem | null>(null);
  const [countries, setCountries] = useState<AnnotatedCountryItem[]>([]);
  const [countryRule, setCountryRule] = useState<CountryRuleState>({
    mode: 'exclude',
    allowedIds: [],
    blockedIds: [],
  });
  const [countrySearch, setCountrySearch] = useState('');
  const [countryFilter, setCountryFilter] = useState<'all' | 'imported' | 'visible' | 'hidden'>('all');
  const [targetCategoryId, setTargetCategoryId] = useState<string>('');
  const [customCountryPrice, setCustomCountryPrice] = useState<string>('');
  const [loadingCountries, setLoadingCountries] = useState(false);
  const [countriesError, setCountriesError] = useState<string | null>(null);
  const [smsPurchaseApology, setSmsPurchaseApology] = useState<{
    country: ProviderCountryPriceItem;
    message: string;
  } | null>(null);
  const [orderingCountryId, setOrderingCountryId] = useState<string | null>(null);
  const [busyCountryActionId, setBusyCountryActionId] = useState<string | null>(null);

  // Direct SMM Order Modal State
  const [activeSmmItem, setActiveSmmItem] = useState<ProviderCatalogServiceItem | null>(null);
  const [smmLink, setSmmLink] = useState('');
  const [smmQty, setSmmQty] = useState('100');
  const [submittingSmm, setSubmittingSmm] = useState(false);
  const [smmOrderError, setSmmOrderError] = useState<string | null>(null);

  // Interactive "Try Service & Like -> Publish to Bot" Modal State
  const [testItem, setTestItem] = useState<ProviderCatalogServiceItem | null>(null);
  const [testCountries, setTestCountries] = useState<AnnotatedCountryItem[]>([]);
  const [loadingTestCountries, setLoadingTestCountries] = useState(false);
  const [testCountrySearch, setTestCountrySearch] = useState('');
  const [selectedTestCountryId, setSelectedTestCountryId] = useState('');
  const [testSandboxMode, setTestSandboxMode] = useState(true);
  const [testSmmLink, setTestSmmLink] = useState('https://instagram.com/numberservicbot_test');
  const [testSmmQty, setTestSmmQty] = useState('100');
  const [runningTest, setRunningTest] = useState(false);
  const [activeTestResult, setActiveTestResult] = useState<AdminCatalogTestResult | null>(null);
  const [activeTestOrder, setActiveTestOrder] = useState<OrderRecord | null>(null);
  const [testActionLog, setTestActionLog] = useState<string | null>(null);
  const [runningTestAction, setRunningTestAction] = useState<string | null>(null);

  // Publish-to-Bot Form inside the Tester Modal
  const [publishCustomName, setPublishCustomName] = useState('');
  const [publishCategoryId, setPublishCategoryId] = useState('0');
  const [publishPrice, setPublishPrice] = useState('');
  const [publishReplyMessage, setPublishReplyMessage] = useState('');
  const [publishAddButton, setPublishAddButton] = useState(true);
  const [publishButtonLabel, setPublishButtonLabel] = useState('');
  const [publishButtonWidth, setPublishButtonWidth] = useState<BotButtonRowWidth>('half');
  const [publishingService, setPublishingService] = useState(false);

  const loadSummary = useCallback(async (refresh = false) => {
    setLoadingSummary(true);
    try {
      const res = await api.getProvidersCatalogSummary(refresh);
      setSummary(res.providers);
      setTotalLiveAll(res.totalLiveServices);
    } catch {
      // ignore non-fatal summary error
    } finally {
      setLoadingSummary(false);
    }
  }, []);

  const loadCatalog = useCallback(
    async (
      providerId: string,
      opts?: {
        q?: string;
        category?: string;
        type?: 'all' | 'sms' | 'smm';
        imported?: 'all' | 'imported' | 'not_imported';
        page?: number;
        limit?: number;
        refresh?: boolean;
      }
    ) => {
      setLoadingCatalog(true);
      try {
        const res = await api.getAllProvidersCatalog({
          providerId,
          type: opts?.type ?? serviceTypeFilter,
          imported: opts?.imported ?? importedFilter,
          category: opts?.category ?? selectedCategory,
          q: opts?.q ?? searchQ,
          page: opts?.page ?? page,
          limit: opts?.limit ?? pageLimit,
          refresh: opts?.refresh,
        });

        setItems(res.items);
        setCategories(res.categories);
        if (res.providers.length > 0) {
          setSummary(res.providers);
          setTotalLiveAll(res.providers.reduce((acc, p) => acc + p.totalServices, 0));
        }

        const matchedProv =
          providerId !== 'all'
            ? res.providers.find((p) => p.providerId === providerId)
            : undefined;

        setProviderMeta({
          providerName:
            providerId === 'all'
              ? 'جميع المواقع المرتبطة (9 مواقع)'
              : matchedProv?.providerName ?? providerId,
          categoryType:
            providerId === 'all' ? 'all' : matchedProv?.category ?? 'sms',
          configured: providerId === 'all' ? true : Boolean(matchedProv?.configured),
          publicCatalogAvailable:
            providerId === 'all' ? true : Boolean(matchedProv?.publicCatalogAvailable),
          liveApi:
            providerId === 'all'
              ? res.providers.some((p) => p.liveApi)
              : Boolean(matchedProv?.liveApi),
          isFallbackPreview:
            providerId !== 'all' && Boolean(matchedProv?.isFallbackPreview),
          envVar: matchedProv?.envVar ?? '',
          total: res.total,
          filteredTotal: res.filteredTotal,
          importedTotal: res.importedTotal,
          page: res.page,
          totalPages: res.totalPages,
          error: matchedProv?.error,
        });
        setPage(res.page);
      } catch (err) {
        setItems([]);
        setProviderMeta((prev) => ({
          ...prev,
          error: err instanceof Error ? err.message : 'تعذر تحميل الخدمات.',
        }));
      } finally {
        setLoadingCatalog(false);
      }
    },
    [importedFilter, page, pageLimit, searchQ, selectedCategory, serviceTypeFilter]
  );

  useEffect(() => {
    void loadSummary(false);
  }, [loadSummary]);

  useEffect(() => {
    setSelectedProviderId(initialProviderId);
    setSearchQ('');
    setSelectedCategory('all');
    setPage(1);
  }, [initialProviderId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadCatalog(selectedProviderId, {
        q: searchQ,
        category: selectedCategory,
        type: serviceTypeFilter,
        imported: importedFilter,
        page: 1,
        limit: pageLimit,
      });
    }, 180);
    return () => clearTimeout(timer);
  }, [selectedProviderId, searchQ, selectedCategory, serviceTypeFilter, importedFilter, pageLimit]);

  const handleSelectProvider = (providerId: string) => {
    setSelectedProviderId(providerId);
    setSearchQ('');
    setSelectedCategory('all');
    setPage(1);
  };

  const reloadCountriesForItem = useCallback(
    async (item: ProviderCatalogServiceItem, refresh = false) => {
      setLoadingCountries(true);
      setCountriesError(null);
      try {
        const res = await api.getProviderCatalogCountries(item.providerId, item.id, refresh, isAdmin);
        setCountries(res.countries);
        if (res.countryRule) {
          setCountryRule(res.countryRule);
        }
        if (!res.ok && res.error) {
          setCountriesError(res.error);
        }
      } catch (err) {
        setCountriesError(err instanceof Error ? err.message : 'تعذر جلب الدول والأسعار.');
      } finally {
        setLoadingCountries(false);
      }
    },
    [isAdmin]
  );

  const handleOpenCountries = async (item: ProviderCatalogServiceItem) => {
    setActiveSmsItem(item);
    setCountrySearch('');
    setCountryFilter('all');
    setCustomCountryPrice('');
    setCountries([]);
    setSmsPurchaseApology(null);
    setCountryRule({ mode: 'exclude', allowedIds: [], blockedIds: [] });
    await reloadCountriesForItem(item, false);
  };

  // Interactive Try Service Modal Open
  const handleOpenTryModal = async (item: ProviderCatalogServiceItem) => {
    setTestItem(item);
    setActiveTestResult(null);
    setActiveTestOrder(null);
    setTestActionLog(null);
    setTestCountries([]);
    setTestCountrySearch('');
    setSelectedTestCountryId('');
    setTestSandboxMode(true);
    setTestSmmLink('https://instagram.com/numberservicbot_test');
    setTestSmmQty(String(item.min ?? 100));

    // Pre-fill Publish-to-Bot form cleanly
    const defaultTitle =
      item.categoryType === 'sms' ? `رقم ${item.name} (${item.providerName})` : item.name;
    setPublishCustomName(defaultTitle);
    setPublishCategoryId(importTargetCategoryId || '0');
    setPublishPrice(item.sellPrice > 0 ? formatUsdPrice(item.sellPrice) : '0.75');
    setPublishReplyMessage('');
    setPublishAddButton(true);
    setPublishButtonLabel(
      `${item.categoryType === 'sms' ? '📲' : '🚀'} ${item.name.slice(0, 32)}`
    );
    setPublishButtonWidth('half');

    if (item.categoryType === 'sms') {
      setLoadingTestCountries(true);
      try {
        const res = await api.getProviderCatalogCountries(item.providerId, item.id, false, true);
        setTestCountries(res.countries);
        if (res.countries[0]) {
          const first = res.countries[0];
          setSelectedTestCountryId(first.countryId);
          setPublishPrice(first.sellPrice > 0 ? formatUsdPrice(first.sellPrice) : '0.75');
          setPublishCustomName(`رقم ${item.name} — ${first.countryName} (${item.providerName})`);
          setPublishButtonLabel(`📲 ${item.name} — ${first.countryName}`.slice(0, 42));
        }
      } catch {
        setTestCountries([]);
      } finally {
        setLoadingTestCountries(false);
      }
    }
  };

  const selectedTestCountry = testCountries.find((c) => c.countryId === selectedTestCountryId) ?? null;

  const handleSelectTestCountry = (country: AnnotatedCountryItem) => {
    if (!testItem) return;
    setSelectedTestCountryId(country.countryId);
    setPublishPrice(country.sellPrice > 0 ? formatUsdPrice(country.sellPrice) : '0.75');
    setPublishCustomName(`رقم ${testItem.name} — ${country.countryName} (${testItem.providerName})`);
    setPublishButtonLabel(`📲 ${testItem.name} — ${country.countryName}`.slice(0, 42));
  };

  const handleRunTestService = async () => {
    if (!testItem) return;
    setRunningTest(true);
    setTestActionLog(null);
    try {
      const unitPrice =
        testItem.categoryType === 'sms'
          ? selectedTestCountry?.sellPrice ?? (Number.parseFloat(publishPrice) || 0.75)
          : testItem.sellPrice > 0
            ? testItem.sellPrice
            : 0.8;

      const res = await api.runAdminCatalogTestService({
        providerId: testItem.providerId,
        serviceId: testItem.id,
        serviceName: testItem.name,
        categoryType: testItem.categoryType,
        countryId: testItem.categoryType === 'sms' ? selectedTestCountryId || '187' : undefined,
        countryName: testItem.categoryType === 'sms' ? selectedTestCountry?.countryName : undefined,
        targetLink: testItem.categoryType === 'smm' ? testSmmLink : undefined,
        quantity: testItem.categoryType === 'smm' ? Number.parseInt(testSmmQty, 10) || 100 : 1,
        unitPrice,
        sandboxMode: testSandboxMode,
      });

      setActiveTestResult(res);
      setActiveTestOrder(res.order ?? null);
      setTestActionLog(res.message || 'تم تنفيذ الاختبار بنجاح.');
      await onOrderSuccess();
      onNotify(res.message || 'تمت تجربة الخدمة بنجاح.', 'success', {
        title: testSandboxMode ? 'تجربة آمنة (Sandbox)' : 'تنفيذ اختبار حي',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تشغيل تجربة الخدمة.';
      setTestActionLog(msg);
      onNotify(msg, 'error');
    } finally {
      setRunningTest(false);
    }
  };

  const handleRunTestOrderAction = async (action: 'check' | 'swap' | 'cancel' | 'check_smm') => {
    if (!activeTestOrder) return;
    setRunningTestAction(action);
    try {
      const res = await api.runAdminCatalogTestAction(activeTestOrder.id, action);
      if (res.order) {
        setActiveTestOrder(res.order);
      }

      if (action === 'check') {
        if (res.code) {
          setTestActionLog(`تم استلام كود التفعيل بنجاح: ${res.code}`);
          onNotify(`وصل الكود بنجاح: ${res.code}`, 'success', { title: 'نجاح تجربة الكود' });
        } else {
          setTestActionLog('ما زال الرقم بانتظار وصول رسالة الكود من المزود.');
        }
      } else if (action === 'swap') {
        setTestActionLog(
          res.newPhone
            ? `تم تغيير الرقم بنجاح إلى ${res.newPhone} (الرقم القديم: ${res.oldPhone ?? '—'}).`
            : 'تمت معالجة طلب تغيير الرقم.'
        );
        onNotify(`تم تغيير الرقم إلى ${res.newPhone ?? 'رقم جديد'} بنجاح.`, 'success');
      } else if (action === 'cancel') {
        setTestActionLog(
          `تم إلغاء الطلب التجريبي بنجاح${res.refundedAmount ? ` واسترداد $${formatUsdPrice(res.refundedAmount)}` : ''}.`
        );
        onNotify('تم إلغاء الطلب التجريبي بنجاح.', 'info');
      } else if (action === 'check_smm') {
        setTestActionLog(
          `حالة الطلب من المزود: ${res.status ?? 'قيد التنفيذ'}${res.remains !== undefined ? ` · المتبقي: ${res.remains}` : ''}`
        );
        onNotify(`حالة الطلب: ${res.status ?? 'قيد التنفيذ'}`, 'info');
      }
      await onOrderSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء التجريبي.';
      setTestActionLog(msg);
      onNotify(msg, 'error');
    } finally {
      setRunningTestAction(null);
    }
  };

  const handlePublishTestedServiceToBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testItem) return;
    setPublishingService(true);
    try {
      const catId =
        publishCategoryId === '0'
          ? 0
          : publishCategoryId
            ? Number.parseInt(publishCategoryId, 10)
            : 0;
      const finalPrice = Math.max(
        0.01,
        Number.parseFloat(publishPrice) ||
          selectedTestCountry?.sellPrice ||
          (testItem.sellPrice > 0 ? testItem.sellPrice : 0.75)
      );

      if (testItem.categoryType === 'sms' && selectedTestCountry) {
        const res = await api.importProviderCountryService(testItem.providerId, {
          serviceId: testItem.id,
          serviceName: testItem.name,
          countryId: selectedTestCountry.countryId,
          countryName: selectedTestCountry.countryName,
          price: finalPrice,
          customName: publishCustomName.trim() || undefined,
          categoryId: Number.isFinite(catId) ? catId : undefined,
          replyMessage: publishReplyMessage.trim() || null,
          addToMainMenu: publishAddButton,
          buttonLabel: publishButtonLabel.trim() || undefined,
          buttonRowWidth: publishButtonWidth,
        });
        await Promise.all([
          onCatalogUpdated(),
          loadCatalog(selectedProviderId, { page, limit: pageLimit }),
        ]);
        onNotify(
          res.alreadyExists
            ? 'هذه الخدمة بهذه الدولة مضافة مسبقاً للبوت.'
            : `تمت إضافة «${publishCustomName || testItem.name}» وتوفيرها للعملاء في البوت بنجاح${publishAddButton ? ' مع ربط زر رئيسي لها' : ''}!`,
          res.alreadyExists ? 'info' : 'success',
          { title: 'تم النشر في البوت للعملاء' }
        );
        setTestItem(null);
      } else {
        const res = await api.importProviderCatalogServices(testItem.providerId, {
          items: [
            {
              id: testItem.id,
              name: testItem.name,
              category: testItem.category,
              price: finalPrice,
              min: testItem.min,
              max: testItem.max,
              replyMessage: publishReplyMessage.trim() || null,
            },
          ],
          categoryId: Number.isFinite(catId) ? catId : undefined,
          customName: publishCustomName.trim() || undefined,
          replyMessage: publishReplyMessage.trim() || null,
          addToMainMenu: publishAddButton,
          buttonLabel: publishButtonLabel.trim() || undefined,
          buttonRowWidth: publishButtonWidth,
        });
        await Promise.all([
          onCatalogUpdated(),
          loadCatalog(selectedProviderId, { page, limit: pageLimit }),
        ]);
        onNotify(
          res.addedCount > 0
            ? `تمت إضافة «${publishCustomName || testItem.name}» وتوفيرها للعملاء في البوت بنجاح${publishAddButton ? ' مع ربط زر مباشر لها' : ''}!`
            : 'هذه الخدمة مضافة مسبقاً في البوت.',
          res.addedCount > 0 ? 'success' : 'info',
          { title: 'تم النشر في البوت للعملاء' }
        );
        setTestItem(null);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر نشر الخدمة في البوت.', 'error');
    } finally {
      setPublishingService(false);
    }
  };

  const handleImportCountryService = async (country: AnnotatedCountryItem) => {
    if (!activeSmsItem) return;
    setBusyCountryActionId(`imp:${country.countryId}`);
    try {
      const parsedOverride = Number.parseFloat(customCountryPrice);
      const sellPrice =
        Number.isFinite(parsedOverride) && parsedOverride > 0 ? parsedOverride : country.sellPrice;
      const catId = targetCategoryId ? Number.parseInt(targetCategoryId, 10) : undefined;

      const res = await api.importProviderCountryService(activeSmsItem.providerId, {
        serviceId: activeSmsItem.id,
        serviceName: activeSmsItem.name,
        countryId: country.countryId,
        countryName: country.countryName,
        price: sellPrice,
        categoryId: Number.isFinite(catId) ? catId : undefined,
      });
      await Promise.all([
        onCatalogUpdated(),
        reloadCountriesForItem(activeSmsItem, false),
      ]);
      onNotify(
        res.alreadyExists
          ? `خدمة ${activeSmsItem.name} — ${country.countryName} مضافة مسبقاً للبوت.`
          : `تمت إضافة خدمة «${activeSmsItem.name} — ${country.countryName}» إلى البوت بسعر $${formatUsdPrice(sellPrice)} بنجاح!`,
        res.alreadyExists ? 'info' : 'success',
        { title: 'تمت إضافة الدولة للبوت' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إضافة الدولة للبوت.', 'error');
    } finally {
      setBusyCountryActionId(null);
    }
  };

  const handleRemoveCountryService = async (country: AnnotatedCountryItem) => {
    if (!activeSmsItem) return;
    setBusyCountryActionId(`imp:${country.countryId}`);
    try {
      await api.removeProviderCountryService(
        activeSmsItem.providerId,
        activeSmsItem.id,
        country.countryId
      );
      await Promise.all([
        onCatalogUpdated(),
        reloadCountriesForItem(activeSmsItem, false),
      ]);
      onNotify(
        `تمت إزالة خدمة «${activeSmsItem.name} — ${country.countryName}» من البوت.`,
        'info',
        { title: 'تمت الإزالة من البوت' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إزالة الخدمة.', 'error');
    } finally {
      setBusyCountryActionId(null);
    }
  };

  const handleCountryRuleAction = async (
    action: 'set_mode' | 'allow' | 'allow_only_this' | 'remove' | 'restore' | 'reset',
    opts?: { countryId?: string; countryName?: string; mode?: 'exclude' | 'only_allowed' }
  ) => {
    if (!activeSmsItem) return;
    setBusyCountryActionId(`rule:${opts?.countryId ?? action}`);
    try {
      const res = await api.updateProviderCountryRule(activeSmsItem.providerId, {
        serviceId: activeSmsItem.id,
        action,
        countryId: opts?.countryId,
        mode: opts?.mode,
      });
      setCountryRule(res.countryRule);
      await reloadCountriesForItem(activeSmsItem, false);
      if (action === 'allow_only_this') {
        onNotify(
          `تم تفعيل وضع «الدول المطلوبة فقط» وإضافة ${opts?.countryName ?? 'الدولة'} بنجاح — لن يرى العملاء سوى الدول المختارة.`,
          'success',
          { title: 'تخصيص الدول المطلوبة فقط' }
        );
      } else if (action === 'allow') {
        onNotify(`تم تفعيل دولة ${opts?.countryName ?? ''} ضمن الدول المسموحة للعملاء.`, 'success');
      } else if (action === 'remove') {
        onNotify(`تمت إزالة/إخفاء دولة ${opts?.countryName ?? ''} عن العملاء.`, 'warning', {
          title: 'تمت إزالة الدولة',
        });
      } else if (action === 'restore') {
        onNotify(`تمت استعادة دولة ${opts?.countryName ?? ''} لتظهر للعملاء مجدداً.`, 'success');
      } else if (action === 'reset') {
        onNotify('تمت إعادة ضبط قائمة الدول لتظهر جميع الدول الافتراضية.', 'info');
      } else if (action === 'set_mode') {
        onNotify(
          opts?.mode === 'only_allowed'
            ? 'تم التبديل لوضع «عرض الدول المحددة فقط».'
            : 'تم التبديل لوضع «عرض جميع الدول ما عدا المحذوفة».',
          'info'
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تحديث إعدادات الدول.', 'error');
    } finally {
      setBusyCountryActionId(null);
    }
  };

  const handleBuySmsCountry = async (country: ProviderCountryPriceItem) => {
    if (!activeSmsItem) return;
    setOrderingCountryId(country.countryId);
    setSmsPurchaseApology(null);
    try {
      if (activeSmsItem.providerId === 'herosms') {
        await api.createHeroSmsDirectOrder({
          userId,
          serviceCode: activeSmsItem.id,
          serviceName: activeSmsItem.name,
          countryId: country.countryId,
          countryName: country.countryName,
          expectedPrice: country.sellPrice,
        });
      } else {
        await api.createProviderCatalogOrder(activeSmsItem.providerId, {
          userId,
          serviceId: activeSmsItem.id,
          serviceName: activeSmsItem.name,
          countryId: country.countryId,
          countryName: country.countryName,
          unitPrice: country.sellPrice,
        });
      }
      setActiveSmsItem(null);
      setSmsPurchaseApology(null);
      await onOrderSuccess();
      onNotify(
        `تم حجز رقم ${activeSmsItem.name} (${country.countryName}) من ${activeSmsItem.providerName} بنجاح!`,
        'success',
        { title: 'تم حجز الرقم' }
      );
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'تعذر تنفيذ الطلب.';
      const isStockOut = /NO_NUMBERS|لا توجد أرقام|نفذ|stock|available|رصيد.*مزود/i.test(rawMsg);
      const apologyMsg = isStockOut
        ? `نعتذر لك، نفذ مخزون الأرقام لدولة ${country.countryName} حالياً لدى ${activeSmsItem.providerName}. لم يتم خصم أي مبلغ من رصيدك.`
        : `نعتذر لك، تعذر إتمام الحجز لدى ${activeSmsItem.providerName} مؤقتاً (${rawMsg}). لم يتم خصم أي مبلغ من رصيدك.`;
      setSmsPurchaseApology({ country, message: apologyMsg });
      onNotify(apologyMsg, 'error');
    } finally {
      setOrderingCountryId(null);
    }
  };

  const handleSubmitSmmOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSmmItem) return;
    setSubmittingSmm(true);
    setSmmOrderError(null);
    try {
      const qty = Number.parseInt(smmQty, 10) || activeSmmItem.min || 100;
      if (activeSmmItem.providerId === 'jap') {
        await api.createJapDirectOrder({
          userId,
          serviceId: activeSmmItem.id,
          targetLink: smmLink,
          quantity: qty,
        });
      } else {
        await api.createProviderCatalogOrder(activeSmmItem.providerId, {
          userId,
          serviceId: activeSmmItem.id,
          serviceName: activeSmmItem.name,
          targetLink: smmLink,
          quantity: qty,
          unitPrice: activeSmmItem.sellPrice,
        });
      }
      setActiveSmmItem(null);
      setSmmOrderError(null);
      setSmmLink('');
      await onOrderSuccess();
      onNotify(`تم إرسال طلب ${activeSmmItem.name} عبر ${activeSmmItem.providerName} بنجاح!`, 'success', {
        title: 'تم تأكيد الطلب',
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'تعذر إرسال الطلب.';
      const apologyMsg = `نعتذر لك، تعذر إرسال الطلب عبر ${activeSmmItem.providerName} مؤقتاً (${rawMsg}). لم يتم خصم أي رصيد من محفظتك.`;
      setSmmOrderError(apologyMsg);
      onNotify(apologyMsg, 'error');
    } finally {
      setSubmittingSmm(false);
    }
  };

  const handleImportSingle = async (item: ProviderCatalogServiceItem) => {
    const key = `${item.providerId}:${item.id}`;
    setImportingId(key);
    try {
      const catId = importTargetCategoryId
        ? Number.parseInt(importTargetCategoryId, 10)
        : undefined;
      const res = await api.importProviderCatalogServices(item.providerId, {
        items: [
          {
            id: item.id,
            name: item.name,
            category: item.category,
            price: item.sellPrice > 0 ? item.sellPrice : 0.65,
            min: item.min,
            max: item.max,
          },
        ],
        categoryId: Number.isFinite(catId) ? catId : undefined,
      });
      await Promise.all([
        onCatalogUpdated(),
        loadCatalog(selectedProviderId, { page, limit: pageLimit }),
      ]);
      onNotify(
        res.addedCount > 0
          ? `تمت إضافة «${item.name}» إلى كتالوج البوت والمتجر بنجاح.`
          : `الخدمة «${item.name}» مضافة مسبقاً في هذا القسم.`,
        res.addedCount > 0 ? 'success' : 'info'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر استيراد الخدمة.', 'error');
    } finally {
      setImportingId(null);
    }
  };

  const handleImportBatch = async (count: number) => {
    if (selectedProviderId === 'all') return;
    setImportingBatch(true);
    try {
      const catId = importTargetCategoryId
        ? Number.parseInt(importTargetCategoryId, 10)
        : undefined;
      const res = await api.importProviderCatalogServices(selectedProviderId, {
        importTopCount: count,
        categoryId: Number.isFinite(catId) ? catId : undefined,
      });
      await Promise.all([
        onCatalogUpdated(),
        loadCatalog(selectedProviderId, { page, limit: pageLimit }),
      ]);
      onNotify(
        `تم استيراد ${res.addedCount} خدمة جديدة من ${providerMeta.providerName} إلى البوت (${res.skippedCount} موجودة مسبقاً).`,
        'success',
        { title: 'تم استيراد الخدمات' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر استيراد الدفعة.', 'error');
    } finally {
      setImportingBatch(false);
    }
  };

  const copyEnv = (envVar: string) => {
    void navigator.clipboard?.writeText(envVar);
    onNotify(`تم نسخ اسم المتغير ${envVar} لإضافته في إعدادات السيرفر (Secrets).`, 'info', {
      title: 'تم النسخ',
      duration: 2800,
    });
  };

  const visibleCountries = countries.filter((c) => {
    if (countryFilter === 'imported' && !c.importedServiceId) return false;
    if (countryFilter === 'visible' && c.hiddenForUsers) return false;
    if (countryFilter === 'hidden' && !c.hiddenForUsers) return false;
    if (countrySearch.trim()) {
      const q = countrySearch.trim().toLowerCase();
      return (
        c.countryName.toLowerCase().includes(q) ||
        c.countryId.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const visibleTestCountries = testCountries.filter((c) => {
    if (!testCountrySearch.trim()) return true;
    const q = testCountrySearch.trim().toLowerCase();
    return c.countryName.toLowerCase().includes(q) || c.countryId.toLowerCase().includes(q);
  });

  const importedCountriesCount = countries.filter((c) => Boolean(c.importedServiceId)).length;
  const visibleToCustomersCount = countries.filter((c) => !c.hiddenForUsers).length;
  const hiddenFromCustomersCount = countries.filter((c) => Boolean(c.hiddenForUsers)).length;

  const smmComputedCost = activeSmmItem
    ? Math.max(
        0.00001,
        roundUsdPrecision(
          (activeSmmItem.sellPrice / 1000) * (Number.parseInt(smmQty, 10) || activeSmmItem.min || 100)
        )
      )
    : 0;

  const testSmmEstimatedCost = testItem
    ? Math.max(
        0.00001,
        roundUsdPrecision(
          ((testItem.sellPrice > 0 ? testItem.sellPrice : 0.8) / 1000) *
            (Number.parseInt(testSmmQty, 10) || testItem.min || 100)
        )
      )
    : 0;

  const providerCards = summary.length > 0 ? summary : FALLBACK_PROVIDER_SUMMARY;

  return (
    <section className="space-y-4" data-testid="multi-provider-api-catalog">
      {/* Header Summary + All 9 Providers Grid */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-base font-bold text-white">
              <Layers className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span>كتالوج جميع الخدمات والبرمجيات من المواقع المرتبطة</span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              إجمالي الخدمات والبرمجيات المتوفرة الآن عبر 9 مواقع:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-emerald-400">
                {totalLiveAll.toLocaleString()}
              </strong>{' '}
              خدمة · المضاف للبوت للعملاء:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-sky-400">
                {providerMeta.importedTotal.toLocaleString()}
              </strong>
            </p>
          </div>
          <button
            type="button"
            disabled={loadingSummary || loadingCatalog}
            onClick={() => {
              void loadSummary(true);
              void loadCatalog(selectedProviderId, { page: 1, refresh: true });
            }}
            className="inline-flex items-center gap-1.5 self-start rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-slate-600 hover:text-white disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingSummary || loadingCatalog ? 'animate-spin' : ''}`} />
            <span>تحديث جميع المواقع</span>
          </button>
        </div>

        {/* All-in-One Tab + All 9 Providers Switcher Rail (mobile) / Grid (desktop) */}
        <div className="flex items-stretch gap-2 overflow-x-auto pb-1.5 sm:grid sm:grid-cols-2 lg:grid-cols-5 sm:overflow-visible sm:pb-0">
          <button
            type="button"
            data-provider-tab="all"
            onClick={() => handleSelectProvider('all')}
            className={`flex min-h-[68px] min-w-[172px] shrink-0 flex-col justify-between rounded-xl border p-3 text-right transition sm:min-w-0 ${
              selectedProviderId === 'all'
                ? 'border-amber-400 bg-amber-500/15 text-white'
                : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="truncate text-xs font-extrabold">🌐 جميع المواقع (9)</span>
              <Layers className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px]">
              <span className="font-mono font-bold tabular-nums text-emerald-400" dir="ltr">
                {totalLiveAll.toLocaleString()} خدمة
              </span>
              <span className="text-slate-400">تصفح شامل</span>
            </div>
          </button>

          {providerCards.map((prov) => {
            const active = selectedProviderId === prov.providerId;
            return (
              <button
                key={prov.providerId}
                type="button"
                data-provider-tab={prov.providerId}
                onClick={() => handleSelectProvider(prov.providerId)}
                className={`flex min-h-[68px] min-w-[162px] shrink-0 flex-col justify-between rounded-xl border p-3 text-right transition sm:min-w-0 ${
                  active
                    ? 'border-sky-500 bg-sky-500/15 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-xs font-bold">{prov.providerName}</span>
                  {prov.category === 'sms' ? (
                    <Smartphone className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  ) : (
                    <Globe className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  )}
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px]">
                  <span className="font-mono font-bold tabular-nums text-emerald-400" dir="ltr">
                    {prov.totalServices > 0 ? `${prov.totalServices.toLocaleString()} خدمة` : 'جاهز'}
                  </span>
                  <span
                    className={
                      prov.liveApi
                        ? 'text-sky-300'
                        : prov.isFallbackPreview
                          ? 'text-amber-300/90'
                          : 'text-slate-500'
                    }
                  >
                    {prov.liveApi ? 'API حي' : prov.isFallbackPreview ? 'معاينة جاهزة' : prov.category.toUpperCase()}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Catalog Filter & Search Toolbar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-bold text-white">
                تصفح وتجربة: {providerMeta.providerName}
              </h4>
              {providerMeta.isFallbackPreview && selectedProviderId !== 'all' && (
                <span className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300">
                  معاينة مرجعية (التنفيذ الحي يتطلب {providerMeta.envVar})
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              المعروض:{' '}
              <strong dir="ltr" className="font-mono text-white">
                {providerMeta.filteredTotal.toLocaleString()}
              </strong>{' '}
              من أصل{' '}
              <strong dir="ltr" className="font-mono text-emerald-400">
                {providerMeta.total.toLocaleString()}
              </strong>{' '}
              خدمة وبرمجية · جرب أي خدمة ثم أضفها للبوت لتظهر لعملائك فوراً
            </p>
          </div>

          {isAdmin && selectedProviderId !== 'all' && providerMeta.total > 0 && (
            <button
              type="button"
              disabled={importingBatch}
              onClick={() => void handleImportBatch(20)}
              className="inline-flex items-center gap-1.5 self-start rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>
                {importingBatch
                  ? 'جاري استيراد الخدمات...'
                  : `استيراد أبرز 20 خدمة من ${providerMeta.providerName} للبوت`}
              </span>
            </button>
          )}
        </div>

        {/* Quick Filter Buttons Row: SMS vs SMM & Imported Status */}
        <div className="flex flex-col gap-2 border-b border-slate-800/80 pb-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:overflow-visible sm:pb-0">
            {(
              [
                { id: 'all', label: 'جميع الأنواع' },
                { id: 'sms', label: '📲 برمجيات وأرقام SMS' },
                { id: 'smm', label: '🚀 خدمات سوشيال SMM' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                data-type-filter={t.id}
                onClick={() => {
                  setServiceTypeFilter(t.id);
                  setSelectedCategory('all');
                }}
                className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                  serviceTypeFilter === t.id
                    ? 'border-sky-400 bg-sky-500/20 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {isAdmin && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:overflow-visible sm:pb-0">
              {(
                [
                  { id: 'all', label: 'الكل' },
                  { id: 'imported', label: `مضافة للبوت (${providerMeta.importedTotal})` },
                  { id: 'not_imported', label: 'غير مضافة بعد' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  data-imported-filter={f.id}
                  onClick={() => setImportedFilter(f.id)}
                  className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-lg border px-3 py-2 text-xs font-semibold transition ${
                    importedFilter === f.id
                      ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid gap-2.5 md:grid-cols-12">
          <div className="relative md:col-span-4">
            <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              aria-label="بحث في جميع الخدمات والبرمجيات"
              placeholder="ابحث بالاسم (واتساب، تليجرام، ChatGPT، متابعين، يوتيوب...) أو الكود"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-3">
            <select
              aria-label="تصفية حسب قسم المزود"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
            >
              <option value="all">جميع الأقسام ({categories.length})</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <select
              aria-label="عدد الخدمات المعروضة"
              value={String(pageLimit)}
              onChange={(e) => setPageLimit(Number.parseInt(e.target.value, 10) || 30)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
            >
              <option value="30">عرض 30 خدمة</option>
              <option value="60">عرض 60 خدمة</option>
              <option value="120">عرض 120 خدمة</option>
            </select>
          </div>
          {isAdmin && (
            <div className="md:col-span-3">
              <select
                aria-label="القسم المستهدف عند الإضافة للبوت"
                value={importTargetCategoryId}
                onChange={(e) => setImportTargetCategoryId(e.target.value)}
                className="w-full rounded-xl border border-emerald-500/35 bg-slate-950 px-3 py-2 text-xs text-emerald-200 focus:border-emerald-400 focus:outline-none"
              >
                <option value="0">🏷️ بدون قسم — خدمة مستقلة للبوت (موصى به)</option>
                <option value="">تصنيف الإدارة التلقائي (للاختبار فقط)</option>
                {botCategories.map((cat) => (
                  <option key={cat.id} value={String(cat.id)}>
                    تصنيف الإدارة: {cat.icon} {cat.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Results Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 overflow-hidden">
        {loadingCatalog && items.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>جاري تجميع وتجهيز جميع الخدمات من المواقع المرتبطة...</span>
          </div>
        ) : items.length === 0 ? (
          <div className="p-8 text-center space-y-3">
            <div className="text-sm font-bold text-white">
              {providerMeta.error
                ? `نعتذر لك، تعذر جلب خدمات ${providerMeta.providerName} مؤقتاً`
                : 'لا توجد خدمات مطابقة للبحث الحالي'}
            </div>
            {providerMeta.error && (
              <div className="mx-auto max-w-lg space-y-2.5">
                <p className="text-xs text-amber-200/90">{providerMeta.error}</p>
                <button
                  type="button"
                  disabled={loadingCatalog}
                  onClick={() => void loadCatalog(selectedProviderId, { page: 1, refresh: true })}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
                  <span>إعادة المحاولة الآن</span>
                </button>
              </div>
            )}
            {providerMeta.envVar && !providerMeta.configured && (
              <div className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2 text-xs">
                <span className="text-slate-400">مفتاح الموقع في السيرفر:</span>
                <code className="font-mono font-bold text-sky-400" dir="ltr">
                  {providerMeta.envVar}
                </code>
                <button
                  type="button"
                  onClick={() => copyEnv(providerMeta.envVar)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  title="نسخ"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-semibold">الموقع / الكود</th>
                    <th className="px-4 py-3 font-semibold">اسم الخدمة والبرمجية</th>
                    <th className="px-4 py-3 font-semibold">السعر / التوفر</th>
                    <th className="px-4 py-3 font-semibold">التجربة والإضافة للبوت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {items.map((item) => {
                    const rowKey = `${item.providerId}:${item.id}`;
                    return (
                      <tr key={rowKey} className="hover:bg-slate-800/35">
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-bold text-white">{item.providerName}</div>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <code className="font-mono text-[11px] text-sky-400" dir="ltr">
                              {item.id}
                            </code>
                            <span
                              className={`text-[10px] ${
                                item.liveApi ? 'text-emerald-400' : 'text-amber-300/90'
                              }`}
                            >
                              {item.liveApi ? '· حي' : '· مرجعي'}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-white">{item.name}</span>
                            {item.imported && (
                              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                                <CheckCircle2 className="h-2.5 w-2.5" /> مضافة للبوت
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                            <span>{item.category}</span>
                            {item.min !== undefined && item.max !== undefined && (
                              <>
                                <span>·</span>
                                <span className="font-mono" dir="ltr">
                                  {item.min.toLocaleString()}–{item.max.toLocaleString()}
                                </span>
                              </>
                            )}
                            {item.refill && (
                              <>
                                <span>·</span>
                                <span className="inline-flex items-center gap-0.5 text-emerald-400">
                                  <ShieldCheck className="h-3 w-3" /> تعويض
                                </span>
                              </>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {item.sellPrice > 0 ? (
                            <div className="font-mono text-sm font-bold text-emerald-400" dir="ltr">
                              ${formatUsdPrice(item.sellPrice)}
                            </div>
                          ) : (
                            <div className="text-[11px] text-slate-400">حسب الدولة</div>
                          )}
                          {item.quantityAvailable !== undefined && item.quantityAvailable > 0 && (
                            <div className="font-mono text-[11px] text-slate-400" dir="ltr">
                              {item.quantityAvailable.toLocaleString()} رقم
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isAdmin && (
                              <button
                                type="button"
                                data-testid={`try-service-${item.providerId}-${item.id}`}
                                onClick={() => void handleOpenTryModal(item)}
                                className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-300"
                              >
                                <FlaskConical className="h-3.5 w-3.5" />
                                <span>تجربة وإضافة للبوت</span>
                              </button>
                            )}

                            {item.categoryType === 'sms' ? (
                              <button
                                type="button"
                                onClick={() => void handleOpenCountries(item)}
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/20"
                              >
                                <MapPin className="h-3.5 w-3.5" />
                                <span>الدول والأسعار</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveSmmItem(item);
                                  setSmmOrderError(null);
                                  setSmmLink('');
                                  setSmmQty(String(item.min ?? 100));
                                }}
                                className="min-h-[44px] rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                              >
                                تنفيذ مباشر
                              </button>
                            )}

                            {isAdmin && (
                              <button
                                type="button"
                                disabled={importingId === rowKey || item.imported}
                                onClick={() => void handleImportSingle(item)}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                                  item.imported
                                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                                    : 'border-slate-700 bg-slate-950 text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300'
                                }`}
                              >
                                {item.imported ? (
                                  <>
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    <span>مضافة</span>
                                  </>
                                ) : (
                                  <>
                                    <Download className="h-3.5 w-3.5" />
                                    <span>{importingId === rowKey ? 'جاري...' : 'إضافة سريعة'}</span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {providerMeta.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-slate-800 px-4 py-3 text-xs text-slate-400">
                <span>
                  صفحة <strong className="font-mono text-white">{providerMeta.page}</strong> من{' '}
                  <strong className="font-mono text-white">{providerMeta.totalPages}</strong>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={providerMeta.page <= 1 || loadingCatalog}
                    onClick={() => void loadCatalog(selectedProviderId, { page: providerMeta.page - 1 })}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                  >
                    السابق
                  </button>
                  <button
                    type="button"
                    disabled={providerMeta.page >= providerMeta.totalPages || loadingCatalog}
                    onClick={() => void loadCatalog(selectedProviderId, { page: providerMeta.page + 1 })}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                  >
                    التالي
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* INTERACTIVE MODAL: Try / Test Any Service + "Like & Add to Bot for Customers" */}
      {testItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm overflow-y-auto"
          role="dialog"
          aria-modal="true"
          data-testid="service-tester-publish-modal"
        >
          <div className="my-auto w-full max-w-4xl rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl space-y-5">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-amber-400 font-bold">
                  <span>{testItem.providerName}</span>
                  <span>·</span>
                  <code className="font-mono text-sky-400" dir="ltr">
                    #{testItem.id}
                  </code>
                  <span>·</span>
                  <span>{testItem.categoryType === 'sms' ? 'خدمة تفعيل وأرقام SMS' : 'خدمة سوشيال ميديا SMM'}</span>
                </div>
                <h4 className="mt-1 text-base font-extrabold text-white">
                  تجربة الخدمة وتوفيرها للعملاء: {testItem.name}
                </h4>
              </div>
              <button
                type="button"
                aria-label="إغلاق نافذة التجربة"
                onClick={() => setTestItem(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              {/* LEFT / FIRST: Interactive Try / Test Runner */}
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold text-white">
                    <FlaskConical className="h-4 w-4 text-amber-400" />
                    <span>1. تجربة الخدمة قبل إضافتها</span>
                  </div>
                  <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setTestSandboxMode(true)}
                      className={`rounded-md px-2 py-1 font-semibold transition ${
                        testSandboxMode ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      تجربة آمنة ($0)
                    </button>
                    <button
                      type="button"
                      onClick={() => setTestSandboxMode(false)}
                      className={`rounded-md px-2 py-1 font-semibold transition ${
                        !testSandboxMode ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      اختبار حي (API)
                    </button>
                  </div>
                </div>

                {testItem.categoryType === 'sms' ? (
                  <div className="space-y-3">
                    <div className="relative">
                      <Search className="pointer-events-none absolute right-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                      <input
                        type="text"
                        placeholder="ابحث عن دولة للتجربة (مثال: أمريكا، السعودية، بريطانيا...)"
                        value={testCountrySearch}
                        onChange={(e) => setTestCountrySearch(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 py-1.5 pr-8 pl-3 text-xs text-white focus:border-sky-500 focus:outline-none"
                      />
                    </div>

                    {loadingTestCountries ? (
                      <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400">
                        <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                        <span>جاري جلب الدول والأسعار...</span>
                      </div>
                    ) : visibleTestCountries.length === 0 ? (
                      <div className="rounded-lg border border-slate-800 p-3 text-center text-xs text-slate-500">
                        لا توجد دول متاحة للتجربة، يمكنك التجربة باستخدام الإعداد الافتراضي.
                      </div>
                    ) : (
                      <div className="max-h-44 space-y-1.5 overflow-y-auto pl-1">
                        {visibleTestCountries.slice(0, 40).map((c) => {
                          const isSelected = selectedTestCountryId === c.countryId;
                          return (
                            <button
                              key={c.countryId}
                              type="button"
                              onClick={() => handleSelectTestCountry(c)}
                              className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-right text-xs transition ${
                                isSelected
                                  ? 'border-sky-400 bg-sky-500/15 text-white'
                                  : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                              }`}
                            >
                              <span className="truncate font-semibold">{c.countryName}</span>
                              <span className="flex items-center gap-2 shrink-0 font-mono">
                                <span className="text-[11px] text-slate-400">
                                  ({c.count.toLocaleString()})
                                </span>
                                <span className="font-bold text-emerald-400" dir="ltr">
                                  ${formatUsdPrice(c.sellPrice)}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <button
                      type="button"
                      data-testid="run-service-test-btn"
                      disabled={runningTest}
                      onClick={() => void handleRunTestService()}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                    >
                      {runningTest ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                      <span>
                        {runningTest
                          ? 'جاري بدء التجربة...'
                          : testSandboxMode
                            ? `تجربة حجز رقم (${selectedTestCountry?.countryName || 'افتراضي'}) مجاناً`
                            : `اختبار حجز رقم حي فعلي (${selectedTestCountry?.countryName || 'افتراضي'})`}
                      </span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-300">
                        رابط أو حساب التجربة
                      </label>
                      <input
                        type="text"
                        dir="ltr"
                        value={testSmmLink}
                        onChange={(e) => setTestSmmLink(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-300">
                          الكمية ({(testItem.min ?? 10).toLocaleString()}–{(testItem.max ?? 50000).toLocaleString()})
                        </label>
                        <input
                          type="number"
                          min={testItem.min ?? 10}
                          max={testItem.max ?? 1000000}
                          value={testSmmQty}
                          onChange={(e) => setTestSmmQty(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
                        />
                      </div>
                      <div className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-2">
                        <div className="text-[11px] text-slate-400">التكلفة للعميل</div>
                        <div className="font-mono text-sm font-bold text-emerald-400" dir="ltr">
                          ${formatUsdPrice(testSmmEstimatedCost)}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="run-service-test-btn"
                      disabled={runningTest}
                      onClick={() => void handleRunTestService()}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                    >
                      {runningTest ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                      <span>
                        {runningTest
                          ? 'جاري الاختبار...'
                          : testSandboxMode
                            ? 'تجربة محاكاة الطلب مجاناً'
                            : 'اختبار إرسال طلب حي فعلي'}
                      </span>
                    </button>
                  </div>
                )}

                {/* Active Test Order Live Result & Controls */}
                {activeTestOrder && (
                  <div
                    data-testid="service-test-result-box"
                    className="rounded-xl border border-emerald-500/35 bg-slate-900 p-3.5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-emerald-300">
                        طلب تجربة #{activeTestOrder.id}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {activeTestResult?.providerLive ? 'LIVE API' : 'Sandbox Preview'}
                      </span>
                    </div>

                    {activeTestOrder.phone_number && (
                      <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2">
                        <div>
                          <div className="text-[11px] text-slate-400">الرقم التجريبي</div>
                          <div className="font-mono text-sm font-bold text-white" dir="ltr">
                            {activeTestOrder.phone_number}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(activeTestOrder.phone_number || '');
                            onNotify('تم نسخ الرقم التجريبي.', 'info');
                          }}
                          className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
                        >
                          نسخ
                        </button>
                      </div>
                    )}

                    {activeTestOrder.sms_code && (
                      <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-300">
                        كود التفعيل المستلم: <span className="font-mono text-sm" dir="ltr">{activeTestOrder.sms_code}</span>
                      </div>
                    )}

                    {activeTestOrder.api_type === 'sms' && activeTestOrder.status !== 'cancelled' ? (
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          disabled={runningTestAction !== null}
                          onClick={() => void handleRunTestOrderAction('check')}
                          className="rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                        >
                          {runningTestAction === 'check' ? '...' : '📩 استلام الكود'}
                        </button>
                        <button
                          type="button"
                          disabled={runningTestAction !== null}
                          onClick={() => void handleRunTestOrderAction('swap')}
                          className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-bold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
                        >
                          {runningTestAction === 'swap' ? '...' : '🔄 تغيير الرقم'}
                        </button>
                        <button
                          type="button"
                          disabled={runningTestAction !== null}
                          onClick={() => void handleRunTestOrderAction('cancel')}
                          className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-bold text-rose-300 hover:bg-rose-500/25 disabled:opacity-50"
                        >
                          {runningTestAction === 'cancel' ? '...' : '❌ إلغاء واسترداد'}
                        </button>
                      </div>
                    ) : activeTestOrder.api_type === 'smm' ? (
                      <button
                        type="button"
                        disabled={runningTestAction !== null}
                        onClick={() => void handleRunTestOrderAction('check_smm')}
                        className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-bold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
                      >
                        {runningTestAction === 'check_smm' ? 'جاري الفحص...' : '🔍 فحص حالة الطلب التجريبي'}
                      </button>
                    ) : null}
                  </div>
                )}

                {testActionLog && (
                  <div className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-200">
                    {testActionLog}
                  </div>
                )}
              </div>

              {/* RIGHT / SECOND: "Like It -> Publish to Bot for Customers" Form */}
              <form
                onSubmit={handlePublishTestedServiceToBot}
                className="rounded-xl border border-emerald-500/35 bg-slate-950 p-4 space-y-3"
              >
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-300">
                  <Heart className="h-4 w-4 text-rose-400" />
                  <span>2. أعجبتني — توفيرها للعملاء في البوت</span>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-400">
                  عدّل الاسم والسعر والقسم ورسالة الرد التي سيراها العميل، ثم احفظ لنشرها مباشرة في المتجر وبوت تليجرام.
                </p>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    اسم الخدمة الظاهر للعملاء
                  </label>
                  <input
                    type="text"
                    required
                    value={publishCustomName}
                    onChange={(e) => setPublishCustomName(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-emerald-400 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-300">
                      التصنيف (اختياري — للإدارة فقط)
                    </label>
                    <select
                      value={publishCategoryId}
                      onChange={(e) => setPublishCategoryId(e.target.value)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white focus:border-emerald-400 focus:outline-none"
                    >
                      <option value="0">🏷️ بدون قسم — ربط مباشر بالبوت (موصى به)</option>
                      <option value="">تصنيف الإدارة التلقائي ({testItem.providerName})</option>
                      {botCategories.map((cat) => (
                        <option key={cat.id} value={String(cat.id)}>
                          {cat.icon} {cat.name} (إدارة فقط)
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-300">
                      سعر البيع للعملاء ($)
                    </label>
                    <input
                      type="number"
                      step="0.00001"
                      min="0.00001"
                      required
                      value={publishPrice}
                      onChange={(e) => setPublishPrice(e.target.value)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-emerald-300 focus:border-emerald-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    رسالة الرد التلقائي عند الطلب (اختياري)
                  </label>
                  <textarea
                    rows={2}
                    placeholder="مثال: أهلاً {first_name}، تم تجهيز طلبك من {service} بسعر ${price}..."
                    value={publishReplyMessage}
                    onChange={(e) => setPublishReplyMessage(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-900 p-2.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900 p-3 space-y-2.5">
                  <label className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={publishAddButton}
                      onChange={(e) => setPublishAddButton(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500"
                    />
                    <span>إضافة وربط زر مباشر للخدمة في القائمة الرئيسية للبوت (/start)</span>
                  </label>

                  {publishAddButton && (
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      <input
                        type="text"
                        placeholder="نص الزر في البوت"
                        value={publishButtonLabel}
                        onChange={(e) => setPublishButtonLabel(e.target.value)}
                        className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                      />
                      <select
                        value={publishButtonWidth}
                        onChange={(e) => setPublishButtonWidth(e.target.value === 'full' ? 'full' : 'half')}
                        className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                      >
                        <option value="half">نصف صف</option>
                        <option value="full">عرض كامل</option>
                      </select>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  data-testid="publish-tested-service-btn"
                  disabled={publishingService}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  <MessageSquare className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {publishingService ? 'جاري النشر للعملاء...' : 'حفظ وإضافة للبوت للعملاء الآن'}
                  </span>
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Live SMS Countries & Prices Bottom Sheet (Mobile) / Modal (Desktop) */}
      {activeSmsItem && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl border-t border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl sm:border">
            <div className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-slate-700 sm:hidden" />
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 pt-4 pb-3">
              <div>
                <div className="text-xs font-semibold text-sky-400">
                  {activeSmsItem.providerName} — كود: {activeSmsItem.id}
                </div>
                <h4 className="mt-0.5 text-base font-bold text-white">
                  دول وأسعار تفعيل {activeSmsItem.name}
                </h4>
              </div>
              <button
                type="button"
                aria-label="إغلاق نافذة الدول"
                onClick={() => setActiveSmsItem(null)}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">

            {isAdmin && (
              <div className="rounded-xl border border-sky-500/30 bg-sky-950/20 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-sky-300">
                    <Filter className="h-3.5 w-3.5" />
                    <span>التحكم بالدول المطلوبة فقط أو إزالة دول ({activeSmsItem.name})</span>
                  </div>
                  {(countryRule.mode === 'only_allowed' ||
                    countryRule.blockedIds.length > 0 ||
                    countryRule.allowedIds.length > 0) && (
                    <button
                      type="button"
                      disabled={busyCountryActionId !== null}
                      onClick={() => void handleCountryRuleAction('reset')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:border-slate-500 hover:text-white"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>إعادة ضبط جميع الدول</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyCountryActionId !== null}
                    onClick={() =>
                      void handleCountryRuleAction('set_mode', { mode: 'exclude' })
                    }
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      countryRule.mode === 'exclude'
                        ? 'border-sky-400 bg-sky-500/20 text-white'
                        : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    عرض الكل ما عدا المُزالة ({countryRule.blockedIds.length} مُزالة)
                  </button>
                  <button
                    type="button"
                    disabled={busyCountryActionId !== null}
                    onClick={() =>
                      void handleCountryRuleAction('set_mode', { mode: 'only_allowed' })
                    }
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      countryRule.mode === 'only_allowed'
                        ? 'border-emerald-400 bg-emerald-500/20 text-white'
                        : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    عرض الدول المطلوبة فقط ({countryRule.allowedIds.length} محددة)
                  </button>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      التصنيف عند الإضافة للبوت (الأقسام مخفية عن عملاء تيليجرام):
                    </label>
                    <select
                      aria-label="القسم المستهدف لإضافة الدولة"
                      value={targetCategoryId}
                      onChange={(e) => setTargetCategoryId(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
                    >
                      <option value="0">🏷️ بدون قسم — خدمة مستقلة للبوت</option>
                      <option value="">تصنيف الإدارة التلقائي ({activeSmsItem.providerName})</option>
                      {botCategories.map((cat) => (
                        <option key={cat.id} value={String(cat.id)}>
                          {cat.icon} {cat.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      سعر بيع مخصص عند الإضافة ($ — اختياري):
                    </label>
                    <input
                      type="number"
                      step="0.00001"
                      min="0.00001"
                      placeholder="اتركه فارغاً لاستخدام سعر المزود + هامش الربح"
                      value={customCountryPrice}
                      onChange={(e) => setCustomCountryPrice(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white placeholder:font-sans placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  placeholder="ابحث عن دولة بالعربي أو الإنجليزي (مثال: السعودية، الإمارات، مصر، USA)..."
                  value={countrySearch}
                  onChange={(e) => setCountrySearch(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
              </div>

              {isAdmin && (
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'all', label: `الكل (${countries.length})` },
                      { id: 'imported', label: `مضافة للبوت (${importedCountriesCount})` },
                      { id: 'visible', label: `ظاهرة (${visibleToCustomersCount})` },
                      { id: 'hidden', label: `مخفية (${hiddenFromCustomersCount})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCountryFilter(tab.id)}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                        countryFilter === tab.id
                          ? 'border-sky-400 bg-sky-500/20 text-white'
                          : 'border-slate-800 bg-slate-950 text-slate-400 hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {smsPurchaseApology && (
              <div
                role="alert"
                className="flex flex-col gap-2.5 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3.5 text-xs text-amber-100 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                  <span>{smsPurchaseApology.message}</span>
                </div>
                <button
                  type="button"
                  disabled={orderingCountryId !== null}
                  onClick={() => void handleBuySmsCountry(smsPurchaseApology.country)}
                  className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-3.5 py-2 font-bold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>إعادة المحاولة الآن</span>
                </button>
              </div>
            )}

            {loadingCountries ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>جاري جلب الأسعار المباشرة من {activeSmsItem.providerName}...</span>
              </div>
            ) : countriesError ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-4 space-y-2.5 text-xs text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                  <span>نعتذر لك، {countriesError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void reloadCountriesForItem(activeSmsItem, true)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-3.5 py-2 font-bold text-amber-200 hover:bg-amber-500/25"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>إعادة المحاولة الآن</span>
                </button>
              </div>
            ) : visibleCountries.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center space-y-2.5">
                <p className="text-xs text-slate-300">
                  نعتذر لك، لا توجد دول متوفرة حالياً ضمن هذا الخيار في {activeSmsItem.providerName}.
                </p>
                <button
                  type="button"
                  onClick={() => void reloadCountriesForItem(activeSmsItem, true)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-sky-300 hover:border-slate-600"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>تحديث المخزون والمحاولة مجدداً</span>
                </button>
              </div>
            ) : (
              <div className="max-h-[380px] space-y-2 overflow-y-auto pl-1">
                {visibleCountries.slice(0, 100).map((c) => {
                  const isImported = Boolean(c.importedServiceId);
                  const isBusyImport = busyCountryActionId === `imp:${c.countryId}`;
                  const isBusyRule = busyCountryActionId === `rule:${c.countryId}`;
                  return (
                    <div
                      key={c.countryId}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 transition ${
                        c.hiddenForUsers
                          ? 'border-rose-500/25 bg-rose-950/10 opacity-80'
                          : isImported
                            ? 'border-emerald-500/35 bg-emerald-950/10'
                            : 'border-slate-800 bg-slate-950'
                      }`}
                    >
                      <div className="min-w-[180px]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold text-white">{c.countryName}</span>
                          {isImported && (
                            <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              مضافة للبوت
                            </span>
                          )}
                          {isAdmin && c.hiddenForUsers && (
                            <span className="rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                              مخفية عن العملاء
                            </span>
                          )}
                          {isAdmin && countryRule.mode === 'only_allowed' && c.inAllowedList && (
                            <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                              مسموحة فقط
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                          <span>
                            المتاح:{' '}
                            <strong className="font-mono text-emerald-400" dir="ltr">
                              {c.count.toLocaleString()}
                            </strong>
                          </span>
                          <span>·</span>
                          <span className="font-mono text-slate-500">ID: {c.countryId}</span>
                          {c.operator && (
                            <>
                              <span>·</span>
                              <span className="font-mono text-slate-300">{c.operator}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-emerald-400" dir="ltr">
                          ${formatUsdPrice(c.sellPrice)}
                        </span>

                        {isAdmin && (
                          <>
                            {isImported ? (
                              <button
                                type="button"
                                disabled={isBusyImport}
                                onClick={() => void handleRemoveCountryService(c)}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>{isBusyImport ? '...' : 'إزالة من البوت'}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusyImport}
                                onClick={() => void handleImportCountryService(c)}
                                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                              >
                                <Plus className="h-3 w-3" />
                                <span>{isBusyImport ? 'جاري...' : 'إضافة للبوت'}</span>
                              </button>
                            )}

                            {countryRule.mode === 'only_allowed' ? (
                              c.inAllowedList ? (
                                <button
                                  type="button"
                                  disabled={isBusyRule}
                                  onClick={() =>
                                    void handleCountryRuleAction('remove', {
                                      countryId: c.countryId,
                                      countryName: c.countryName,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                                >
                                  <EyeOff className="h-3 w-3" />
                                  <span>إزالة الدولة</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isBusyRule}
                                  onClick={() =>
                                    void handleCountryRuleAction('allow', {
                                      countryId: c.countryId,
                                      countryName: c.countryName,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
                                >
                                  <Eye className="h-3 w-3" />
                                  <span>إظهار هذه الدولة</span>
                                </button>
                              )
                            ) : c.inBlockedList ? (
                              <button
                                type="button"
                                disabled={isBusyRule}
                                onClick={() =>
                                  void handleCountryRuleAction('restore', {
                                    countryId: c.countryId,
                                    countryName: c.countryName,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
                              >
                                <Eye className="h-3 w-3" />
                                <span>استعادة الدولة</span>
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusyRule}
                                  title="تفعيل وضع الدول المطلوبة فقط مع هذه الدولة"
                                  onClick={() =>
                                    void handleCountryRuleAction('allow_only_this', {
                                      countryId: c.countryId,
                                      countryName: c.countryName,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                                >
                                  <ShieldCheck className="h-3 w-3" />
                                  <span>هذه الدولة فقط</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusyRule}
                                  onClick={() =>
                                    void handleCountryRuleAction('remove', {
                                      countryId: c.countryId,
                                      countryName: c.countryName,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
                                >
                                  <EyeOff className="h-3 w-3" />
                                  <span>إزالة الدولة</span>
                                </button>
                              </>
                            )}
                          </>
                        )}

                        <button
                          type="button"
                          disabled={orderingCountryId === c.countryId || c.count === 0}
                          onClick={() => void handleBuySmsCountry(c)}
                          className="min-h-[44px] rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40 whitespace-nowrap"
                        >
                          {orderingCountryId === c.countryId
                            ? 'جاري الحجز...'
                            : c.count === 0
                              ? 'نفذ المخزون'
                              : 'شراء رقم'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            </div>
          </div>
        </div>
      )}

      {/* Direct SMM Order Bottom Sheet (Mobile) / Modal (Desktop) */}
      {activeSmmItem && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border-t border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl sm:border">
            <div className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-slate-700 sm:hidden" />
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 pt-4 pb-3">
              <div>
                <div className="font-mono text-xs text-sky-400">
                  {activeSmmItem.providerName} #{activeSmmItem.id}
                </div>
                <h4 className="mt-0.5 text-sm font-bold text-white">{activeSmmItem.name}</h4>
                <p className="text-xs text-slate-400">{activeSmmItem.category}</p>
              </div>
              <button
                type="button"
                aria-label="إغلاق نافذة الطلب"
                onClick={() => setActiveSmmItem(null)}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitSmmOrder} className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  الرابط أو الحساب المستهدف
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  placeholder="https://..."
                  value={smmLink}
                  onChange={(e) => setSmmLink(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  الكمية ({(activeSmmItem.min ?? 10).toLocaleString()} —{' '}
                  {(activeSmmItem.max ?? 100000).toLocaleString()})
                </label>
                <input
                  type="number"
                  required
                  min={activeSmmItem.min ?? 10}
                  max={activeSmmItem.max ?? 1000000}
                  value={smmQty}
                  onChange={(e) => setSmmQty(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>

              {smmOrderError && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-100"
                >
                  <div className="flex items-start gap-2 font-semibold text-amber-300">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{smmOrderError}</span>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-xs">
                <span className="text-slate-400">
                  التكلفة (رصيدك: <strong className="font-mono text-slate-200">${formatUsdPrice(userBalance)}</strong>)
                </span>
                <span className="font-mono text-base font-bold text-emerald-400" dir="ltr">
                  ${formatUsdPrice(smmComputedCost)}
                </span>
              </div>
              <button
                type="submit"
                disabled={submittingSmm}
                className="min-h-[44px] w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {submittingSmm ? 'جاري إرسال الطلب...' : 'تأكيد وتنفيذ الطلب'}
              </button>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
