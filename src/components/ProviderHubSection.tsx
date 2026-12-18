import { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  Layers,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Star,
  Wallet,
} from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import { api } from '../api';
import type { CategoryRecord, ProviderDirectoryItem } from '../types';
import type { NotifyFn } from '../utils/toastQueue';
import MultiProviderCatalogView from './MultiProviderCatalogView';

interface Props {
  providers: ProviderDirectoryItem[];
  botCategories?: CategoryRecord[];
  adminUserId: number;
  adminBalance: number;
  profitMarginDraft: string;
  onProfitMarginChange: (value: string) => void;
  onSyncComplete: () => Promise<void>;
  onOpenLogs?: (providerId?: string) => void;
  onNotify: NotifyFn;
}

type ProviderFilterTab = 'all' | 'sms' | 'smm';

export default function ProviderHubSection({
  providers,
  botCategories = [],
  adminUserId,
  adminBalance,
  profitMarginDraft,
  onProfitMarginChange,
  onSyncComplete,
  onOpenLogs,
  onNotify,
}: Props) {
  const [filterTab, setFilterTab] = useState<ProviderFilterTab>('all');
  const [browseProviderId, setBrowseProviderId] = useState<string>('herosms');
  const [syncingProviders, setSyncingProviders] = useState(false);
  const [syncSummary, setSyncSummary] = useState<{
    heroApps: number;
    heroCountries: number;
    japServices: number;
    japCategories: number;
  } | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [balanceResults, setBalanceResults] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  const smsProviders = useMemo(() => providers.filter((p) => p.category === 'sms'), [providers]);
  const smmProviders = useMemo(() => providers.filter((p) => p.category === 'smm'), [providers]);
  const activeSms = useMemo(() => smsProviders.find((p) => p.isPrimary), [smsProviders]);
  const activeSmm = useMemo(() => smmProviders.find((p) => p.isPrimary), [smmProviders]);

  const visibleProviders = useMemo(() => {
    if (filterTab === 'sms') return smsProviders;
    if (filterTab === 'smm') return smmProviders;
    return providers;
  }, [filterTab, providers, smsProviders, smmProviders]);

  const configuredCount = useMemo(
    () => providers.filter((p) => p.configured).length,
    [providers]
  );

  const handleSyncAll = async () => {
    setSyncingProviders(true);
    try {
      const res = await api.syncProviders(Number.parseFloat(profitMarginDraft));
      setSyncSummary({
        heroApps: res.heroSms.appsCount,
        heroCountries: res.heroSms.countriesCount,
        japServices: res.jap.servicesCount,
        japCategories: res.jap.categoriesCount,
      });
      await onSyncComplete();
      onNotify(
        `تمت المزامنة: ${res.heroSms.appsCount} برنامج في ${activeSms?.name ?? 'مزود SMS'} و ${res.jap.servicesCount} خدمة في ${activeSmm?.name ?? 'مزود SMM'}.`,
        'success',
        { title: 'تمت مزامنة الكتالوج' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذرت المزامنة.', 'error');
    } finally {
      setSyncingProviders(false);
    }
  };

  const handleCheckBalance = async (provider: ProviderDirectoryItem) => {
    setCheckingId(provider.id);
    try {
      const res = await api.checkProviderBalance(provider.id);
      if (res.ok && res.balance !== undefined) {
        const currencyLabel = res.currency === 'RUB' ? 'RUB' : '$';
        const formatted =
          res.currency === 'RUB'
            ? `${formatUsdPrice(res.balance)} ${currencyLabel}`
            : `${currencyLabel}${formatUsdPrice(res.balance)}`;
        setBalanceResults((prev) => ({
          ...prev,
          [provider.id]: { ok: true, text: `الرصيد المتاح: ${formatted}` },
        }));
        onNotify(`رصيد ${provider.name} الحالي: ${formatted}`, 'success', {
          title: `رصيد ${provider.name}`,
        });
      } else {
        const errText = res.error || 'تعذر فحص الرصيد.';
        setBalanceResults((prev) => ({
          ...prev,
          [provider.id]: { ok: false, text: errText },
        }));
        onNotify(errText, provider.configured ? 'error' : 'info', {
          title: provider.configured ? `تعذر فحص ${provider.name}` : `مفتاح ${provider.name} غير مضبوط`,
        });
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'تعذر الاتصال بالمزود.';
      setBalanceResults((prev) => ({
        ...prev,
        [provider.id]: { ok: false, text: errText },
      }));
      onNotify(errText, 'error');
    } finally {
      setCheckingId(null);
    }
  };

  const handleActivatePrimary = async (provider: ProviderDirectoryItem) => {
    setBusyActionId(provider.id);
    try {
      await api.activatePrimaryProvider(provider.id);
      await onSyncComplete();
      onNotify(
        `تم تعيين ${provider.name} كمزود أساسي لقسم ${provider.category === 'sms' ? 'الأرقام الافتراضية (SMS)' : 'خدمات السوشيال ميديا (SMM)'}.`,
        'success',
        { title: 'تم تبديل المزود الأساسي' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تبديل المزود الأساسي.', 'warning', {
        title: 'يتطلب إعداد المفتاح',
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleToggleEnabled = async (provider: ProviderDirectoryItem) => {
    setBusyActionId(provider.id);
    try {
      const res = await api.toggleProviderEnabled(provider.id);
      await onSyncComplete();
      onNotify(
        res.provider.enabled
          ? `تم تفعيل المزود ${provider.name}.`
          : `تم إيقاف المزود ${provider.name} مؤقتاً.`,
        res.provider.enabled ? 'success' : 'info',
        { title: res.provider.enabled ? 'تفعيل المزود' : 'إيقاف المزود' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تحديث حالة المزود.', 'error');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCopyEnvVar = (envVar: string) => {
    void navigator.clipboard?.writeText(envVar);
    onNotify(`تم نسخ اسم المتغير ${envVar}. أضفه في إعدادات البيئة (Secrets) على السيرفر.`, 'info', {
      title: 'تم النسخ',
      duration: 3000,
    });
  };

  return (
    <div className="space-y-6">
      {/* Active Primary Providers & Unified Sync Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <h3 className="text-base font-bold text-white">
              إدارة ومزامنة مزودي الخدمة ({providers.length} مزود معتمد)
            </h3>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>
                المتصل حالياً:{' '}
                <strong className="font-mono tabular-nums text-emerald-400">
                  {configuredCount}/{providers.length}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                مزود SMS الأساسي:{' '}
                <strong className="text-sky-300">{activeSms?.name ?? 'Hero-SMS'}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                مزود SMM الأساسي:{' '}
                <strong className="text-emerald-300">
                  {activeSmm?.name ?? 'JustAnotherPanel (JAP)'}
                </strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-300">
              <span className="whitespace-nowrap">هامش الربح (%):</span>
              <input
                type="number"
                min="0"
                max="500"
                step="1"
                value={profitMarginDraft}
                onChange={(e) => onProfitMarginChange(e.target.value)}
                className="w-16 bg-transparent font-mono tabular-nums font-bold text-emerald-400 focus:outline-none"
                dir="ltr"
              />
            </label>
            <button
              type="button"
              disabled={syncingProviders}
              onClick={handleSyncAll}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingProviders ? 'animate-spin' : ''}`} />
              <span>{syncingProviders ? 'جاري المزامنة...' : 'مزامنة الكتالوج الكامل الآن'}</span>
            </button>
            {onOpenLogs && (
              <button
                type="button"
                onClick={() => onOpenLogs('all')}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-bold text-amber-300 transition hover:bg-amber-500/20"
              >
                <Activity className="h-3.5 w-3.5" />
                <span>سجلات وأخطاء المزودين</span>
              </button>
            )}
          </div>
        </div>

        {/* Security Notice for Server-Side Secrets */}
        <div className="flex items-start gap-2.5 border-t border-slate-800 pt-3.5 text-xs text-slate-400">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
          <p className="leading-relaxed">
            لأقصى درجات الأمان، تُحفظ مفاتيح الـ API الخاصة بكل مزود داخل متغيرات البيئة على السيرفر فقط (
            <span className="font-mono text-slate-300">Settings → Secrets</span> أو ملف{' '}
            <span className="font-mono text-slate-300">.env</span>) ولا تُعرض في المتصفح أبداً. بعد إضافة
            مفتاح أي مزود متوافق يمكنك تفعيله كمزود أساسي بنقرة واحدة.
          </p>
        </div>

        {syncSummary && (
          <div className="grid gap-3 border-t border-slate-800 pt-4 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="text-[11px] text-slate-400">برمجيات {activeSms?.name ?? 'SMS'}</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-sky-400">
                {syncSummary.heroApps.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="text-[11px] text-slate-400">الدول المدعومة</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-400">
                {syncSummary.heroCountries.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="text-[11px] text-slate-400">خدمات {activeSmm?.name ?? 'SMM'}</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-400">
                {syncSummary.japServices.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="text-[11px] text-slate-400">أقسام السوشيال ميديا</div>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums text-amber-400">
                {syncSummary.japCategories.toLocaleString()}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Category Filter Segmented Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-slate-900 p-1">
          <button
            type="button"
            onClick={() => setFilterTab('all')}
            className={`whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
              filterTab === 'all'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            جميع المزودين ({providers.length})
          </button>
          <button
            type="button"
            onClick={() => setFilterTab('sms')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
              filterTab === 'sms'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" />
            <span>مزودو أرقام SMS ({smsProviders.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setFilterTab('smm')}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
              filterTab === 'smm'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
            <span>مزودو السوشيال ميديا SMM ({smmProviders.length})</span>
          </button>
        </div>
      </div>

      {/* Researched Multi-Provider Directory Grid */}
      <div className="grid gap-4 md:grid-cols-2">
        {visibleProviders.map((provider) => {
          const balResult = balanceResults[provider.id];
          const isChecking = checkingId === provider.id;
          const isBusy = busyActionId === provider.id;

          return (
            <div
              key={provider.id}
              data-provider-id={provider.id}
              className={`flex flex-col justify-between rounded-2xl border bg-slate-900 p-5 space-y-4 transition ${
                provider.isPrimary
                  ? 'border-emerald-500/45'
                  : 'border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="space-y-3">
                {/* Header & Status */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <h4 className="text-base font-bold text-white">{provider.name}</h4>
                      <a
                        href={provider.website}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`فتح موقع ${provider.name}`}
                        className="text-slate-400 transition hover:text-sky-400"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                      <span>{provider.category === 'sms' ? 'أرقام وتفعيل SMS' : 'خدمات سوشيال ميديا SMM'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-300" dir="ltr">
                        {provider.protocolLabel}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {provider.isPrimary && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                        <Star className="h-3 w-3" /> المزود الأساسي
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                        provider.configured
                          ? 'bg-sky-500/15 text-sky-300'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {provider.configured ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" /> متصل
                        </>
                      ) : (
                        'بانتظار المفتاح'
                      )}
                    </span>
                  </div>
                </div>

                {/* Research Summary & Best For */}
                <p className="text-xs leading-relaxed text-slate-300">{provider.summary}</p>
                <div className="text-xs text-slate-400">
                  <span className="font-semibold text-slate-200">الأفضل لـ: </span>
                  {provider.bestFor}
                </div>

                {/* Highlights */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
                  {provider.highlights.map((h, idx) => (
                    <span key={h} className="inline-flex items-center gap-1.5">
                      {idx > 0 && <span aria-hidden="true">·</span>}
                      <span>{h}</span>
                    </span>
                  ))}
                </div>

                {/* Server Env Var & Endpoint */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/90 pt-3 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-[11px] text-slate-400">متغير المفتاح في السيرفر:</div>
                    <div className="flex items-center gap-1.5">
                      <code className="font-mono text-xs font-semibold text-sky-300" dir="ltr">
                        {provider.envVar}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopyEnvVar(provider.envVar)}
                        aria-label={`نسخ اسم المتغير ${provider.envVar}`}
                        className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  <div className="text-left" dir="ltr">
                    <div className="text-[11px] text-slate-500">Endpoint</div>
                    <code className="font-mono text-[11px] text-slate-400">
                      {provider.endpointHost}
                    </code>
                  </div>
                </div>
              </div>

              {/* Action Buttons & Live Balance Result */}
              <div className="space-y-2.5 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isChecking}
                    onClick={() => void handleCheckBalance(provider)}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
                  >
                    <Wallet className="h-3.5 w-3.5" />
                    <span>{isChecking ? 'جاري الفحص...' : 'فحص الرصيد'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setBrowseProviderId(provider.id);
                      document
                        .getElementById('provider-api-catalog-explorer')
                        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs font-bold text-sky-300 transition hover:bg-sky-500/20"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>خدمات الموقع (API)</span>
                  </button>

                  {provider.supportsCatalogSwitch && !provider.isPrimary && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleActivatePrimary(provider)}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
                    >
                      <Star className="h-3.5 w-3.5" />
                      <span>تعيين كمزود أساسي</span>
                    </button>
                  )}

                  {!provider.isPrimary && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleToggleEnabled(provider)}
                      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-xl border px-3 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                        provider.enabled
                          ? 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                      }`}
                    >
                      <Power className="h-3.5 w-3.5" />
                      <span>{provider.enabled ? 'مفعّل' : 'متوقف'}</span>
                    </button>
                  )}

                  {onOpenLogs && (
                    <button
                      type="button"
                      onClick={() => onOpenLogs(provider.id)}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-300 transition hover:bg-amber-500/20"
                    >
                      <Activity className="h-3.5 w-3.5" />
                      <span>السجلات والأخطاء</span>
                    </button>
                  )}
                </div>

                {balResult && (
                  <div
                    className={`rounded-xl border px-3 py-2 text-xs ${
                      balResult.ok
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                        : 'border-slate-700 bg-slate-950 text-slate-300'
                    }`}
                  >
                    {balResult.text}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Embedded Live API Services Explorer & 1-Click Bot Importer */}
      <div id="provider-api-catalog-explorer" className="space-y-3 border-t border-slate-800 pt-6">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold text-white">
            استعراض واستيراد جميع الخدمات الحية من المواقع المرتبطة عبر API
          </h4>
        </div>
        <MultiProviderCatalogView
          userId={adminUserId}
          userBalance={adminBalance}
          isAdmin={true}
          initialProviderId={browseProviderId}
          botCategories={botCategories}
          onOrderSuccess={onSyncComplete}
          onCatalogUpdated={onSyncComplete}
          onNotify={onNotify}
        />
      </div>
    </div>
  );
}
