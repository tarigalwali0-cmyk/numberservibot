import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  Filter,
  Globe,
  Layers,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { CategoryRecord } from '../types';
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

interface ProviderSummaryItem {
  providerId: string;
  providerName: string;
  category: 'sms' | 'smm';
  configured: boolean;
  publicCatalogAvailable: boolean;
  totalServices: number;
  ok: boolean;
  envVar: string;
  error?: string;
}

export default function MultiProviderCatalogView({
  userId,
  userBalance,
  isAdmin,
  initialProviderId = 'fivesim',
  botCategories = [],
  onOrderSuccess,
  onCatalogUpdated,
  onNotify,
}: Props) {
  const [summary, setSummary] = useState<ProviderSummaryItem[]>([]);
  const [totalLiveAll, setTotalLiveAll] = useState(0);
  const [loadingSummary, setLoadingSummary] = useState(false);

  const [selectedProviderId, setSelectedProviderId] = useState(initialProviderId);
  const [items, setItems] = useState<ProviderCatalogServiceItem[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [providerMeta, setProviderMeta] = useState<{
    providerName: string;
    categoryType: 'sms' | 'smm';
    configured: boolean;
    publicCatalogAvailable: boolean;
    envVar: string;
    total: number;
    filteredTotal: number;
    page: number;
    totalPages: number;
    error?: string;
  }>({
    providerName: '5sim',
    categoryType: 'sms',
    configured: false,
    publicCatalogAvailable: true,
    envVar: 'FIVESIM_API_KEY',
    total: 0,
    filteredTotal: 0,
    page: 1,
    totalPages: 1,
  });

  const [searchQ, setSearchQ] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [page, setPage] = useState(1);
  const [pageLimit, setPageLimit] = useState<number>(100);
  const [importTargetCategoryId, setImportTargetCategoryId] = useState<string>('');
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [importingBatch, setImportingBatch] = useState(false);

  // Live SMS countries modal state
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
  const [orderingCountryId, setOrderingCountryId] = useState<string | null>(null);
  const [busyCountryActionId, setBusyCountryActionId] = useState<string | null>(null);

  // Direct SMM order modal state
  const [activeSmmItem, setActiveSmmItem] = useState<ProviderCatalogServiceItem | null>(null);
  const [smmLink, setSmmLink] = useState('');
  const [smmQty, setSmmQty] = useState('100');
  const [submittingSmm, setSubmittingSmm] = useState(false);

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
      opts?: { q?: string; category?: string; page?: number; limit?: number; refresh?: boolean }
    ) => {
      setLoadingCatalog(true);
      try {
        const res = await api.getProviderCatalog(providerId, {
          q: opts?.q ?? searchQ,
          category: opts?.category ?? selectedCategory,
          page: opts?.page ?? page,
          limit: opts?.limit ?? pageLimit,
          refresh: opts?.refresh,
        });
        setItems(res.items);
        setCategories(res.categories);
        setProviderMeta({
          providerName: res.providerName,
          categoryType: res.categoryType,
          configured: res.configured,
          publicCatalogAvailable: res.publicCatalogAvailable,
          envVar: res.envVar,
          total: res.total,
          filteredTotal: res.filteredTotal,
          page: res.page,
          totalPages: res.totalPages,
          error: res.error,
        });
        setPage(res.page);
      } catch (err) {
        setItems([]);
        setProviderMeta((prev) => ({
          ...prev,
          error: err instanceof Error ? err.message : 'تعذر تحميل خدمات المزود.',
        }));
      } finally {
        setLoadingCatalog(false);
      }
    },
    [page, pageLimit, searchQ, selectedCategory]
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
        page: 1,
        limit: pageLimit,
      });
    }, 180);
    return () => clearTimeout(timer);
  }, [selectedProviderId, searchQ, selectedCategory, pageLimit]);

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
    setCountryRule({ mode: 'exclude', allowedIds: [], blockedIds: [] });
    await reloadCountriesForItem(item, false);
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
          : `تمت إضافة خدمة «${activeSmsItem.name} — ${country.countryName}» إلى البوت بسعر $${sellPrice.toFixed(2)} بنجاح!`,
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
      await onOrderSuccess();
      onNotify(
        `تم حجز رقم ${activeSmsItem.name} (${country.countryName}) من ${activeSmsItem.providerName} بنجاح!`,
        'success',
        { title: 'تم حجز الرقم' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تنفيذ الطلب.', 'error');
    } finally {
      setOrderingCountryId(null);
    }
  };

  const handleSubmitSmmOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSmmItem) return;
    setSubmittingSmm(true);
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
      setSmmLink('');
      await onOrderSuccess();
      onNotify(`تم إرسال طلب ${activeSmmItem.name} عبر ${activeSmmItem.providerName} بنجاح!`, 'success', {
        title: 'تم تأكيد الطلب',
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إرسال الطلب.', 'error');
    } finally {
      setSubmittingSmm(false);
    }
  };

  const handleImportSingle = async (item: ProviderCatalogServiceItem) => {
    setImportingId(item.id);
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

  const importedCountriesCount = countries.filter((c) => Boolean(c.importedServiceId)).length;
  const visibleToCustomersCount = countries.filter((c) => !c.hiddenForUsers).length;
  const hiddenFromCustomersCount = countries.filter((c) => Boolean(c.hiddenForUsers)).length;

  const smmComputedCost = activeSmmItem
    ? Math.max(
        0.01,
        Number(
          ((activeSmmItem.sellPrice / 1000) * (Number.parseInt(smmQty, 10) || activeSmmItem.min || 100)).toFixed(2)
        )
      )
    : 0;

  return (
    <section className="space-y-4" data-testid="multi-provider-api-catalog">
      {/* Header Summary */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-base font-bold text-white">
              <Layers className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span>جميع الخدمات الحية عبر API من المواقع المرتبطة</span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              إجمالي الخدمات المتوفرة مباشرة عبر API الآن:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-emerald-400">
                {totalLiveAll.toLocaleString()}
              </strong>{' '}
              خدمة موزعة على 9 مواقع SMS و SMM مرتبطة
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
            <span>تحديث جميع المزودين</span>
          </button>
        </div>

        {/* All 9 Providers Switcher Grid */}
        <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {(summary.length > 0
            ? summary
            : [
                { providerId: 'fivesim', providerName: '5sim', category: 'sms' as const, configured: false, publicCatalogAvailable: true, totalServices: 0, ok: true, envVar: 'FIVESIM_API_KEY' },
                { providerId: 'smspool', providerName: 'SMSPool', category: 'sms' as const, configured: false, publicCatalogAvailable: true, totalServices: 0, ok: true, envVar: 'SMSPOOL_API_KEY' },
                { providerId: 'herosms', providerName: 'Hero-SMS', category: 'sms' as const, configured: true, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'HERO_SMS_API_KEY' },
                { providerId: 'jap', providerName: 'JustAnotherPanel (JAP)', category: 'smm' as const, configured: true, publicCatalogAvailable: false, totalServices: 0, ok: true, envVar: 'JAP_API_KEY' },
                { providerId: 'grizzlysms', providerName: 'GrizzlySMS', category: 'sms' as const, configured: false, publicCatalogAvailable: false, totalServices: 0, ok: false, envVar: 'GRIZZLY_SMS_API_KEY' },
                { providerId: 'vaksms', providerName: 'Vak-SMS', category: 'sms' as const, configured: false, publicCatalogAvailable: false, totalServices: 0, ok: false, envVar: 'VAKSMS_API_KEY' },
                { providerId: 'peakerr', providerName: 'Peakerr', category: 'smm' as const, configured: false, publicCatalogAvailable: false, totalServices: 0, ok: false, envVar: 'PEAKERR_API_KEY' },
                { providerId: 'smmkings', providerName: 'SMMKings', category: 'smm' as const, configured: false, publicCatalogAvailable: false, totalServices: 0, ok: false, envVar: 'SMMKINGS_API_KEY' },
                { providerId: 'bulkfollows', providerName: 'BulkFollows', category: 'smm' as const, configured: false, publicCatalogAvailable: false, totalServices: 0, ok: false, envVar: 'BULKFOLLOWS_API_KEY' },
              ]
          ).map((prov) => {
            const active = selectedProviderId === prov.providerId;
            return (
              <button
                key={prov.providerId}
                type="button"
                data-provider-tab={prov.providerId}
                onClick={() => handleSelectProvider(prov.providerId)}
                className={`flex flex-col justify-between rounded-xl border p-3 text-right transition ${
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
                  {prov.totalServices > 0 ? (
                    <span className="font-mono font-bold text-emerald-400" dir="ltr">
                      {prov.totalServices.toLocaleString()} خدمة
                    </span>
                  ) : prov.publicCatalogAvailable || prov.configured ? (
                    <span className="text-sky-300">جاهز للجلب</span>
                  ) : (
                    <span className="text-slate-500">بانتظار المفتاح</span>
                  )}
                  <span className="text-slate-500">{prov.category.toUpperCase()}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Provider Toolbar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h4 className="text-sm font-bold text-white">
              كتالوج موقع: {providerMeta.providerName}
            </h4>
            <p className="text-xs text-slate-400">
              الخدمات المتاحة:{' '}
              <strong dir="ltr" className="font-mono text-emerald-400">
                {providerMeta.total.toLocaleString()}
              </strong>{' '}
              · المعروض بعد التصفية:{' '}
              <strong dir="ltr" className="font-mono text-white">
                {providerMeta.filteredTotal.toLocaleString()}
              </strong>
            </p>
          </div>

          {isAdmin && providerMeta.total > 0 && (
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

        <div className="grid gap-2.5 md:grid-cols-12">
          <div className="relative md:col-span-4">
            <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              aria-label="بحث في خدمات المزود"
              placeholder={`ابحث في جميع خدمات ${providerMeta.providerName}...`}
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
              onChange={(e) => setPageLimit(Number.parseInt(e.target.value, 10) || 100)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
            >
              <option value="24">عرض 24 خدمة</option>
              <option value="100">عرض 100 خدمة</option>
              <option value="500">عرض الكل (500)</option>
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
                <option value="">القسم التلقائي لـ {providerMeta.providerName}</option>
                {botCategories.map((cat) => (
                  <option key={cat.id} value={String(cat.id)}>
                    أضف إلى: {cat.icon} {cat.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Results Area */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 overflow-hidden">
        {loadingCatalog && items.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>جاري جلب جميع الخدمات المباشرة من {providerMeta.providerName} عبر API...</span>
          </div>
        ) : providerMeta.error && items.length === 0 ? (
          <div className="p-8 text-center space-y-3">
            <div className="text-sm font-bold text-white">{providerMeta.providerName}</div>
            <p className="mx-auto max-w-lg text-xs leading-relaxed text-slate-300">
              {providerMeta.error}
            </p>
            {providerMeta.envVar && !providerMeta.configured && (
              <div className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2 text-xs">
                <span className="text-slate-400">متغير المفتاح في السيرفر:</span>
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
        ) : items.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            لا توجد خدمات مطابقة للبحث الحالي.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-semibold">الكود / ID</th>
                    <th className="px-4 py-3 font-semibold">اسم الخدمة والقسم</th>
                    <th className="px-4 py-3 font-semibold">
                      {providerMeta.categoryType === 'sms' ? 'المخزون / السعر' : 'السعر / 1000'}
                    </th>
                    <th className="px-4 py-3 font-semibold">الإجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {items.map((item) => (
                    <tr key={`${item.providerId}-${item.id}`} className="hover:bg-slate-800/35">
                      <td className="px-4 py-3 font-mono text-sky-400 whitespace-nowrap" dir="ltr">
                        {item.id}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-bold text-white">{item.name}</div>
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
                            ${item.sellPrice.toFixed(2)}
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
                          {item.categoryType === 'sms' ? (
                            <button
                              type="button"
                              onClick={() => void handleOpenCountries(item)}
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400"
                            >
                              <MapPin className="h-3.5 w-3.5" />
                              <span>الدول والأسعار</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setActiveSmmItem(item);
                                setSmmLink('');
                                setSmmQty(String(item.min ?? 100));
                              }}
                              className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                            >
                              طلب الخدمة
                            </button>
                          )}

                          {isAdmin && (
                            <button
                              type="button"
                              disabled={importingId === item.id || item.imported}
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
                                  <span>مضافة للبوت</span>
                                </>
                              ) : (
                                <>
                                  <Download className="h-3.5 w-3.5" />
                                  <span>{importingId === item.id ? 'جاري...' : 'إضافة للبوت'}</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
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

      {/* Live SMS Countries & Prices Modal */}
      {activeSmsItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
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
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Admin Precision Country Control Panel */}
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

                {/* Mode switch */}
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

                {/* Target Category & Optional Custom Price for 1-click country service import */}
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      القسم عند إضافة دولة كخدمة مستقلة بالبوت:
                    </label>
                    <select
                      aria-label="القسم المستهدف لإضافة الدولة"
                      value={targetCategoryId}
                      onChange={(e) => setTargetCategoryId(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
                    >
                      <option value="">القسم التلقائي (خدمات أرقام {activeSmsItem.providerName})</option>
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
                      step="0.01"
                      min="0.01"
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

            {loadingCountries ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>جاري جلب الأسعار المباشرة من {activeSmsItem.providerName}...</span>
              </div>
            ) : countriesError ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-4 text-xs text-amber-200">
                {countriesError}
              </div>
            ) : visibleCountries.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                لا توجد دول مطابقة لخيارات البحث أو التصفية الحالية.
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
                          ${c.sellPrice.toFixed(2)}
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
                          disabled={orderingCountryId === c.countryId}
                          onClick={() => void handleBuySmsCountry(c)}
                          className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                        >
                          {orderingCountryId === c.countryId ? 'جاري الحجز...' : 'شراء رقم'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Direct SMM Order Modal */}
      {activeSmmItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <div className="font-mono text-xs text-sky-400">
                  {activeSmmItem.providerName} #{activeSmmItem.id}
                </div>
                <h4 className="mt-0.5 text-sm font-bold text-white">{activeSmmItem.name}</h4>
                <p className="text-xs text-slate-400">{activeSmmItem.category}</p>
              </div>
              <button
                type="button"
                onClick={() => setActiveSmmItem(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitSmmOrder} className="space-y-3">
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
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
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
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-xs">
                <span className="text-slate-400">
                  التكلفة (رصيدك: <strong className="font-mono text-slate-200">${userBalance.toFixed(2)}</strong>)
                </span>
                <span className="font-mono text-base font-bold text-emerald-400" dir="ltr">
                  ${smmComputedCost.toFixed(2)}
                </span>
              </div>
              <button
                type="submit"
                disabled={submittingSmm}
                className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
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
