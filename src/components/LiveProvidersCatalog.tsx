import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, Globe, Loader2, RefreshCw, Search, ShieldCheck, Smartphone, X } from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import { api } from '../api';
import type { NotifyFn } from '../utils/toastQueue';
import {
  calculateSmmTotalCost,
  type HeroAppItem,
  type HeroCountryPriceItem,
  type JapServiceItem,
} from '../utils/providerCatalog';

interface Props {
  mode: 'herosms' | 'jap';
  userId: number;
  userBalance: number;
  onOrderSuccess: () => Promise<void>;
  onNotify: NotifyFn;
}

export default function LiveProvidersCatalog({
  mode,
  userId,
  userBalance,
  onOrderSuccess,
  onNotify,
}: Props) {
  // ---- Hero-SMS States ----
  const [heroApps, setHeroApps] = useState<HeroAppItem[]>([]);
  const [heroTotalApps, setHeroTotalApps] = useState(0);
  const [heroCountriesTotal, setHeroCountriesTotal] = useState(0);
  const [heroAppSearch, setHeroAppSearch] = useState('');
  const [heroVisibleLimit, setHeroVisibleLimit] = useState(60);
  const [selectedApp, setSelectedApp] = useState<HeroAppItem | null>(null);
  const [heroCountries, setHeroCountries] = useState<HeroCountryPriceItem[]>([]);
  const [heroCountrySearch, setHeroCountrySearch] = useState('');
  const [loadingHeroApps, setLoadingHeroApps] = useState(false);
  const [loadingHeroCountries, setLoadingHeroCountries] = useState(false);
  const [heroError, setHeroError] = useState<string | null>(null);
  const [heroCountryError, setHeroCountryError] = useState<string | null>(null);
  const [heroPurchaseApology, setHeroPurchaseApology] = useState<{
    country: HeroCountryPriceItem;
    message: string;
  } | null>(null);
  const [buyingCountryId, setBuyingCountryId] = useState<string | null>(null);

  // ---- JustAnotherPanel States ----
  const [japServices, setJapServices] = useState<JapServiceItem[]>([]);
  const [japCategories, setJapCategories] = useState<string[]>([]);
  const [japTotal, setJapTotal] = useState(0);
  const [japFilteredTotal, setJapFilteredTotal] = useState(0);
  const [japPage, setJapPage] = useState(1);
  const [japTotalPages, setJapTotalPages] = useState(1);
  const [japCategory, setJapCategory] = useState('all');
  const [japSearch, setJapSearch] = useState('');
  const [japMargin, setJapMargin] = useState(20);
  const [loadingJap, setLoadingJap] = useState(false);
  const [japError, setJapError] = useState<string | null>(null);

  // ---- JAP Order Modal ----
  const [activeJapService, setActiveJapService] = useState<JapServiceItem | null>(null);
  const [japLink, setJapLink] = useState('');
  const [japQty, setJapQty] = useState('100');
  const [submittingJap, setSubmittingJap] = useState(false);
  const [japOrderError, setJapOrderError] = useState<string | null>(null);

  const loadHeroApps = useCallback(async (refresh = false) => {
    setLoadingHeroApps(true);
    setHeroError(null);
    try {
      const res = await api.getHeroSmsApps('', refresh);
      setHeroApps(res.apps);
      setHeroTotalApps(res.total);
      setHeroCountriesTotal(res.countriesCount);
      if (!res.ok && res.error) {
        setHeroError(res.error);
      }
      setSelectedApp((prev) => {
        if (prev && res.apps.some((a) => a.code === prev.code)) return prev;
        return res.apps[0] ?? null;
      });
    } catch (err) {
      setHeroError(err instanceof Error ? err.message : 'تعذر تحميل برمجيات Hero-SMS.');
    } finally {
      setLoadingHeroApps(false);
    }
  }, []);

  const loadHeroCountries = useCallback(async (serviceCode: string, refresh = false) => {
    setLoadingHeroCountries(true);
    setHeroCountryError(null);
    setHeroPurchaseApology(null);
    try {
      const res = await api.getHeroSmsCountries(serviceCode, refresh);
      setHeroCountries(res.countries);
      if (!res.ok && res.error) {
        setHeroCountryError(res.error);
      }
    } catch (err) {
      setHeroCountries([]);
      setHeroCountryError(err instanceof Error ? err.message : 'تعذر تحميل دول هذا البرنامج.');
    } finally {
      setLoadingHeroCountries(false);
    }
  }, []);

  const loadJapCatalog = useCallback(
    async (opts?: { page?: number; category?: string; q?: string; refresh?: boolean }) => {
      setLoadingJap(true);
      setJapError(null);
      const targetPage = opts?.page ?? japPage;
      const targetCategory = opts?.category ?? japCategory;
      const targetQ = opts?.q ?? japSearch;
      try {
        const res = await api.getJapServices({
          category: targetCategory,
          q: targetQ,
          page: targetPage,
          limit: 24,
          refresh: opts?.refresh,
        });
        setJapServices(res.services);
        setJapCategories(res.categories);
        setJapTotal(res.total);
        setJapFilteredTotal(res.filteredTotal);
        setJapPage(res.page);
        setJapTotalPages(res.totalPages);
        setJapMargin(res.marginPercent);
        if (!res.ok && res.error) {
          setJapError(res.error);
        }
      } catch (err) {
        setJapError(err instanceof Error ? err.message : 'تعذر تحميل خدمات JustAnotherPanel.');
      } finally {
        setLoadingJap(false);
      }
    },
    [japCategory, japPage, japSearch]
  );

  useEffect(() => {
    if (mode === 'herosms' && heroApps.length === 0) {
      void loadHeroApps();
    }
  }, [mode, heroApps.length, loadHeroApps]);

  useEffect(() => {
    if (mode === 'herosms' && selectedApp) {
      void loadHeroCountries(selectedApp.code);
    }
  }, [mode, selectedApp, loadHeroCountries]);

  useEffect(() => {
    if (mode === 'jap') {
      const timer = setTimeout(() => {
        void loadJapCatalog({ page: 1, category: japCategory, q: japSearch });
      }, 200);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [mode, japCategory, japSearch]);

  const filteredHeroApps = useMemo(() => {
    const q = heroAppSearch.trim().toLowerCase();
    if (!q) return heroApps;
    return heroApps.filter(
      (a) =>
        a.code.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        a.arabicName.toLowerCase().includes(q)
    );
  }, [heroApps, heroAppSearch]);

  const filteredHeroCountries = useMemo(() => {
    const q = heroCountrySearch.trim().toLowerCase();
    if (!q) return heroCountries;
    return heroCountries.filter(
      (c) =>
        c.countryId.includes(q) ||
        c.countryName.toLowerCase().includes(q) ||
        c.arabicCountryName.toLowerCase().includes(q)
    );
  }, [heroCountries, heroCountrySearch]);

  const handleBuyHeroNumber = async (country: HeroCountryPriceItem) => {
    if (!selectedApp) return;
    setBuyingCountryId(country.countryId);
    setHeroPurchaseApology(null);
    try {
      const res = await api.createHeroSmsDirectOrder({
        userId,
        serviceCode: selectedApp.code,
        serviceName: selectedApp.arabicName,
        countryId: country.countryId,
        countryName: country.arabicCountryName,
        expectedPrice: country.sellPrice,
      });
      await onOrderSuccess();
      onNotify(
        `تم استخراج الرقم ${res.order.phone_number ?? ''} لبرنامج ${selectedApp.arabicName} بنجاح!`
      );
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'تعذر شراء الرقم من Hero-SMS.';
      const isStockOut = /NO_NUMBERS|لا توجد أرقام|نفذ|stock|available|رصيد.*مزود/i.test(rawMsg);
      const apologyMsg = isStockOut
        ? `نعتذر لك، نفذ مخزون الأرقام لدولة ${country.arabicCountryName} حالياً لدى Hero-SMS. لم يتم خصم أي مبلغ من رصيدك.`
        : `نعتذر لك، تعذر إتمام الحجز لدى Hero-SMS مؤقتاً (${rawMsg}). لم يتم خصم أي مبلغ من رصيدك.`;
      setHeroPurchaseApology({ country, message: apologyMsg });
      onNotify(apologyMsg, 'error');
    } finally {
      setBuyingCountryId(null);
    }
  };

  const handleSubmitJapOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeJapService) return;
    setSubmittingJap(true);
    setJapOrderError(null);
    try {
      const res = await api.createJapDirectOrder({
        userId,
        serviceId: activeJapService.service,
        targetLink: japLink,
        quantity: Number.parseInt(japQty, 10) || activeJapService.min,
      });
      setActiveJapService(null);
      setJapOrderError(null);
      setJapLink('');
      await onOrderSuccess();
      onNotify(`تم إرسال طلب JustAnotherPanel بنجاح (JAP #${res.externalOrderId}).`);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'تعذر تنفيذ الطلب في JustAnotherPanel.';
      const apologyMsg = `نعتذر لك، تعذر تنفيذ الطلب لدى JustAnotherPanel مؤقتاً (${rawMsg}). لم يتم خصم أي رصيد من محفظتك.`;
      setJapOrderError(apologyMsg);
      onNotify(apologyMsg, 'error');
    } finally {
      setSubmittingJap(false);
    }
  };

  // ==================== HERO-SMS FULL APPS VIEW ====================
  if (mode === 'herosms') {
    const shownApps = filteredHeroApps.slice(0, heroVisibleLimit);

    return (
      <section className="space-y-4" data-testid="herosms-live-catalog">
        {/* Summary Bar */}
        <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-base font-bold text-white">
              <Smartphone className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span>جميع برمجيات وأرقام Hero-SMS المباشرة</span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              إجمالي البرمجيات:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-sky-400">
                {heroTotalApps}
              </strong>{' '}
              · الدول المدعومة:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-emerald-400">
                {heroCountriesTotal}
              </strong>{' '}
              · اختر أي برنامج لعرض الدول والأسعار الفورية
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadHeroApps(true)}
            disabled={loadingHeroApps}
            className="flex items-center gap-1.5 self-start rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-slate-600 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingHeroApps ? 'animate-spin' : ''}`} />
            <span>تحديث البرمجيات</span>
          </button>
        </div>

        {heroError && (
          <div
            role="alert"
            className="flex flex-col gap-2.5 rounded-xl border border-rose-500/35 bg-rose-950/30 px-4 py-3.5 text-xs text-rose-200 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
              <span>نعتذر لك، تعذر الاتصال بخدمة Hero-SMS حالياً ({heroError}).</span>
            </div>
            <button
              type="button"
              onClick={() => void loadHeroApps(true)}
              disabled={loadingHeroApps}
              className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/20 px-3.5 py-2 font-bold text-rose-100 hover:bg-rose-500/30 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingHeroApps ? 'animate-spin' : ''}`} />
              <span>إعادة المحاولة الآن</span>
            </button>
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-12">
          {/* Right Column: ALL Hero-SMS Apps List */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                aria-label="بحث في جميع برمجيات Hero-SMS"
                placeholder={`ابحث في ${heroTotalApps || ''} برنامج (واتساب، تليجرام، OpenAI، Uber...)`}
                value={heroAppSearch}
                onChange={(e) => {
                  setHeroAppSearch(e.target.value);
                  setHeroVisibleLimit(60);
                }}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>

            {loadingHeroApps && heroApps.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>جاري جلب جميع برمجيات Hero-SMS...</span>
              </div>
            ) : shownApps.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                لا توجد برمجيات مطابقة لبحثك.
              </div>
            ) : (
              <div className="max-h-[480px] space-y-1.5 overflow-y-auto pl-1">
                {shownApps.map((app) => {
                  const isActive = selectedApp?.code === app.code;
                  return (
                    <button
                      key={app.code}
                      type="button"
                      onClick={() => setSelectedApp(app)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-right transition ${
                        isActive
                          ? 'border-sky-500 bg-sky-500/15 text-white'
                          : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-bold">{app.arabicName}</div>
                        <div className="truncate text-[11px] text-slate-500">{app.name}</div>
                      </div>
                      <span
                        dir="ltr"
                        className="font-mono text-[11px] font-semibold text-sky-400 shrink-0"
                      >
                        {app.code}
                      </span>
                    </button>
                  );
                })}
                {filteredHeroApps.length > shownApps.length && (
                  <button
                    type="button"
                    onClick={() => setHeroVisibleLimit((n) => n + 80)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 text-xs font-semibold text-sky-400 hover:bg-slate-800"
                  >
                    عرض المزيد ({filteredHeroApps.length - shownApps.length} برنامج متبقي)
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Left Column: Live Countries & Prices for Selected App */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3">
            <div className="flex flex-col gap-2 border-b border-slate-800 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h4 className="text-sm font-bold text-white">
                  {selectedApp ? `دول وأسعار: ${selectedApp.arabicName}` : 'اختر برنامجاً من القائمة'}
                </h4>
                {selectedApp && (
                  <p className="text-xs text-slate-400">
                    الكود: <span className="font-mono text-sky-400">{selectedApp.code}</span> · الدول
                    المتوفرة:{' '}
                    <span className="font-mono tabular-nums text-emerald-400">
                      {heroCountries.length}
                    </span>
                  </p>
                )}
              </div>
              {selectedApp && (
                <div className="relative w-full sm:w-56">
                  <Search className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    aria-label="بحث عن دولة"
                    placeholder="ابحث عن دولة..."
                    value={heroCountrySearch}
                    onChange={(e) => setHeroCountrySearch(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-1.5 pr-8 pl-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                </div>
              )}
            </div>

            {heroPurchaseApology && (
              <div
                role="alert"
                className="flex flex-col gap-2.5 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3.5 text-xs text-amber-100 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                  <span>{heroPurchaseApology.message}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={buyingCountryId !== null}
                    onClick={() => void handleBuyHeroNumber(heroPurchaseApology.country)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-3.5 py-2 font-bold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>إعادة المحاولة الآن</span>
                  </button>
                </div>
              </div>
            )}

            {loadingHeroCountries ? (
              <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                <span>جاري جلب الأسعار والمخزون المباشر من Hero-SMS...</span>
              </div>
            ) : heroCountryError ? (
              <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-4 space-y-2.5 text-xs text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                  <span>نعتذر لك، {heroCountryError}</span>
                </div>
                {selectedApp && (
                  <button
                    type="button"
                    onClick={() => void loadHeroCountries(selectedApp.code, true)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-3.5 py-2 font-bold text-amber-200 hover:bg-amber-500/25"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>إعادة المحاولة الآن</span>
                  </button>
                )}
              </div>
            ) : filteredHeroCountries.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center space-y-2">
                <p className="text-xs text-slate-300">
                  نعتذر لك، لا توجد دول متوفرة لهذا البرنامج حالياً لدى Hero-SMS.
                </p>
                {selectedApp && (
                  <button
                    type="button"
                    onClick={() => void loadHeroCountries(selectedApp.code, true)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-sky-300 hover:border-slate-600"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>تحديث المخزون والمحاولة مجدداً</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="max-h-[460px] space-y-2 overflow-y-auto pl-1">
                {filteredHeroCountries.slice(0, 80).map((c) => (
                  <div
                    key={c.countryId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white">
                        {c.arabicCountryName}{' '}
                        <span className="font-normal text-slate-500">({c.countryName})</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        المتاح:{' '}
                        <span
                          dir="ltr"
                          className={`inline-block font-mono tabular-nums font-semibold ${
                            c.count > 0 ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {c.count.toLocaleString()}
                        </span>{' '}
                        رقم
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        dir="ltr"
                        className="font-mono text-sm font-bold tabular-nums text-emerald-400"
                      >
                        ${formatUsdPrice(c.sellPrice)}
                      </span>
                      <button
                        type="button"
                        disabled={buyingCountryId === c.countryId || c.count === 0}
                        onClick={() => void handleBuyHeroNumber(c)}
                        className="min-h-[44px] rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40 whitespace-nowrap"
                      >
                        {buyingCountryId === c.countryId
                          ? 'جاري الحجز...'
                          : c.count === 0
                            ? 'نفذ المخزون'
                            : 'شراء رقم'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    );
  }

  // ==================== JUSTANOTHERPANEL ALL SERVICES VIEW ====================
  const computedJapCost = activeJapService
    ? calculateSmmTotalCost(
        activeJapService.rate,
        Number.parseInt(japQty, 10) || activeJapService.min,
        japMargin
      )
    : 0;

  return (
    <section className="space-y-4" data-testid="jap-live-catalog">
      {/* Header & Filters */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-base font-bold text-white">
              <Globe className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              <span>جميع خدمات السوشيال ميديا — JustAnotherPanel</span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              إجمالي الخدمات المباشرة:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-emerald-400">
                {japTotal.toLocaleString()}
              </strong>{' '}
              · الأقسام:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-sky-400">
                {japCategories.length}
              </strong>{' '}
              · النتائج الحالية:{' '}
              <strong dir="ltr" className="inline-block font-mono tabular-nums text-slate-200">
                {japFilteredTotal.toLocaleString()}
              </strong>
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadJapCatalog({ page: 1, refresh: true })}
            disabled={loadingJap}
            className="flex items-center gap-1.5 self-start rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-slate-600 hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingJap ? 'animate-spin' : ''}`} />
            <span>تحديث خدمات JAP</span>
          </button>
        </div>

        <div className="grid gap-2.5 md:grid-cols-12">
          <div className="relative md:col-span-5">
            <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              aria-label="بحث في خدمات JustAnotherPanel"
              placeholder="ابحث باسم الخدمة أو رقم ID (مثال: Instagram، TikTok، YouTube...)"
              value={japSearch}
              onChange={(e) => setJapSearch(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-7">
            <select
              aria-label="تصفية حسب قسم JustAnotherPanel"
              value={japCategory}
              onChange={(e) => setJapCategory(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
            >
              <option value="all">جميع الأقسام ({japCategories.length} قسم)</option>
              {japCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {japError && (
        <div
          role="alert"
          className="flex flex-col gap-2.5 rounded-xl border border-rose-500/35 bg-rose-950/30 px-4 py-3.5 text-xs text-rose-200 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
            <span>نعتذر لك، تعذر جلب خدمات JustAnotherPanel حالياً ({japError}).</span>
          </div>
          <button
            type="button"
            onClick={() => void loadJapCatalog({ page: 1, refresh: true })}
            disabled={loadingJap}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/20 px-3.5 py-2 font-bold text-rose-100 hover:bg-rose-500/30 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingJap ? 'animate-spin' : ''}`} />
            <span>إعادة المحاولة الآن</span>
          </button>
        </div>
      )}

      {/* Services Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 overflow-hidden">
        {loadingJap && japServices.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>جاري جلب جميع خدمات JustAnotherPanel المباشرة...</span>
          </div>
        ) : japServices.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            لا توجد خدمات مطابقة لمعايير البحث الحالية.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-semibold">ID</th>
                    <th className="px-4 py-3 font-semibold">اسم الخدمة والقسم</th>
                    <th className="px-4 py-3 font-semibold">السعر / 1000</th>
                    <th className="px-4 py-3 font-semibold">الحد الأدنى — الأقصى</th>
                    <th className="px-4 py-3 font-semibold">الإجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {japServices.map((svc) => (
                    <tr key={svc.service} className="hover:bg-slate-800/35">
                      <td className="px-4 py-3 font-mono tabular-nums text-sky-400 whitespace-nowrap">
                        #{svc.service}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{svc.name}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                          <span>{svc.category}</span>
                          {svc.refill && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-0.5 text-emerald-400">
                                <ShieldCheck className="h-3 w-3" /> تعويض Refill
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          dir="ltr"
                          className="inline-block font-mono text-sm font-bold tabular-nums text-emerald-400"
                        >
                          ${formatUsdPrice(svc.sellRate)}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {svc.min.toLocaleString()} — {svc.max.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveJapService(svc);
                            setJapOrderError(null);
                            setJapLink('');
                            setJapQty(String(svc.min));
                          }}
                          className="min-h-[44px] rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                        >
                          طلب الخدمة
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {japTotalPages > 1 && (
              <div className="flex items-center justify-between border-t border-slate-800 px-4 py-3 text-xs text-slate-400">
                <span>
                  صفحة{' '}
                  <strong className="font-mono tabular-nums text-white">{japPage}</strong> من{' '}
                  <strong className="font-mono tabular-nums text-white">{japTotalPages}</strong>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={japPage <= 1 || loadingJap}
                    onClick={() => void loadJapCatalog({ page: japPage - 1 })}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                  >
                    السابق
                  </button>
                  <button
                    type="button"
                    disabled={japPage >= japTotalPages || loadingJap}
                    onClick={() => void loadJapCatalog({ page: japPage + 1 })}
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

      {/* JAP Direct Order Bottom Sheet (Mobile) / Modal (Desktop) */}
      {activeJapService && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="تأكيد طلب خدمة JustAnotherPanel"
        >
          <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border-t border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl sm:border">
            <div className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-slate-700 sm:hidden" />
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 pt-4 pb-3 sm:px-5">
              <div>
                <div className="font-mono text-xs text-sky-400">
                  JustAnotherPanel #{activeJapService.service}
                </div>
                <h4 className="mt-0.5 text-sm font-bold text-white">{activeJapService.name}</h4>
                <p className="text-xs text-slate-400">{activeJapService.category}</p>
              </div>
              <button
                type="button"
                aria-label="إغلاق نافذة الطلب"
                onClick={() => setActiveJapService(null)}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitJapOrder} className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  الرابط أو الحساب المستهدف
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  placeholder="https://instagram.com/username"
                  value={japLink}
                  onChange={(e) => setJapLink(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  الكمية (من {activeJapService.min.toLocaleString()} إلى{' '}
                  {activeJapService.max.toLocaleString()})
                </label>
                <input
                  type="number"
                  required
                  min={activeJapService.min}
                  max={activeJapService.max}
                  value={japQty}
                  onChange={(e) => setJapQty(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm tabular-nums text-white focus:border-emerald-500 focus:outline-none"
                />
              </div>

              {japOrderError && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-100 space-y-2"
                >
                  <div className="flex items-start gap-2 font-semibold text-amber-300">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{japOrderError}</span>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-xs">
                <span className="text-slate-400">
                  التكلفة الإجمالية (رصيدك:{' '}
                  <strong dir="ltr" className="font-mono text-slate-200">
                    ${formatUsdPrice(userBalance)}
                  </strong>
                  )
                </span>
                <span
                  dir="ltr"
                  className="font-mono text-base font-bold tabular-nums text-emerald-400"
                >
                  ${formatUsdPrice(computedJapCost)}
                </span>
              </div>

              <button
                type="submit"
                disabled={submittingJap}
                className="min-h-[44px] w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {submittingJap ? 'جاري إرسال الطلب لـ JustAnotherPanel...' : 'تأكيد وتنفيذ الطلب الآن'}
              </button>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
