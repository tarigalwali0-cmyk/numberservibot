import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Clock,
  Code2,
  Eye,
  EyeOff,
  Globe2,
  Lock,
  LogOut,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  Shield,
  ShoppingBag,
  Sliders,
  Terminal,
  ToggleLeft,
  ToggleRight,
  Trash2,
  UserCircle2,
  X,
  Zap,
} from 'lucide-react';
import { formatUsdPrice } from '../shared/currencies';
import { api, setAdminAuthRequiredHandler, setAdminSessionToken } from './api';
import AdminAuthGate from './components/AdminAuthGate';
import AdminDashboardView, { type AdminTab } from './components/AdminDashboardView';
import ConfirmModal from './components/ConfirmModal';
import StorefrontView from './components/StorefrontView';
import ToastContainer from './components/ToastContainer';
import type {
  BootstrapData,
  BotButtonRowWidth,
  SmsConfigDashboardResponse,
  SmsEndpointMappingRecord,
  SmsPurchaseTestResult,
  SmsReplacementPolicy,
} from './types';
import { filterSmsEndpointMappings } from './utils/smsMappingsFilter';
import {
  createToastItem,
  dismissToast,
  enqueueToast,
  type NotifyFn,
  type ToastItem,
} from './utils/toastQueue';

type AppMode = 'storefront' | 'config' | 'admin';

export default function App() {
  const [activeUserId, setActiveUserId] = useState<number | undefined>(undefined);
  const [data, setData] = useState<BootstrapData | null>(null);
  const [mode, setMode] = useState<AppMode>('storefront');
  const [adminInitialTab, setAdminInitialTab] = useState<AdminTab>('overview');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeqRef = useRef(0);

  // ---- SMS Endpoint Mapping & Telegraf Config Dashboard State ----
  const [smsConfig, setSmsConfig] = useState<SmsConfigDashboardResponse | null>(null);
  const [smsConfigLoading, setSmsConfigLoading] = useState(false);
  const [pendingDeleteMapping, setPendingDeleteMapping] = useState<SmsEndpointMappingRecord | null>(null);
  const [confirmBulkToggleOpen, setConfirmBulkToggleOpen] = useState(false);

  // Create Mapping Form State
  const [cfgProviderId, setCfgProviderId] = useState('grizzlysms');
  const [cfgEndpointUrl, setCfgEndpointUrl] = useState(
    'https://api.grizzlysms.com/stubs/handler_api.php'
  );
  const [cfgServiceId, setCfgServiceId] = useState('wa');
  const [cfgServiceName, setCfgServiceName] = useState('WhatsApp');
  const [cfgCountryId, setCfgCountryId] = useState('53');
  const [cfgCountryName, setCfgCountryName] = useState('Saudi Arabia');
  const [cfgButtonLabel, setCfgButtonLabel] = useState('');
  const [cfgPriceUsd, setCfgPriceUsd] = useState('1.50');
  const [cfgRowWidth, setCfgRowWidth] = useState<BotButtonRowWidth>('half');
  const [cfgSyncToBotCatalog, setCfgSyncToBotCatalog] = useState(true);
  const [cfgSubmitting, setCfgSubmitting] = useState(false);

  // Inline Editing State
  const [editingMappingId, setEditingMappingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    buttonLabel: string;
    providerId: string;
    endpointUrl: string;
    country_id: string;
    countryName: string;
    service_id: string;
    serviceName: string;
    priceUsd: string;
    rowWidth: BotButtonRowWidth;
  }>({
    buttonLabel: '',
    providerId: 'grizzlysms',
    endpointUrl: '',
    country_id: '',
    countryName: '',
    service_id: '',
    serviceName: '',
    priceUsd: '1.00',
    rowWidth: 'full',
  });

  // Telegraf Parameterized Purchase Tester State
  const [testResult, setTestResult] = useState<SmsPurchaseTestResult | null>(null);
  const [testingMappingId, setTestingMappingId] = useState<string | null>(null);

  // Bulk Toggle & Real-Time Mappings Search State
  const [mappingSearch, setMappingSearch] = useState('');
  const [bulkTogglingMappings, setBulkTogglingMappings] = useState(false);

  // SMS Number Replacement Policy State (Customer-initiated only by default)
  const [policyDraft, setPolicyDraft] = useState<SmsReplacementPolicy>({
    autoReplaceEnabled: false,
    autoReplaceTimeoutSec: 120,
    maxFreeReplacements: 5,
    unlimitedReplacements: true,
    avoidDuplicateNumbers: true,
    queueEarlyCancelAutoRetry: false,
    instantSwapWithBackgroundCancel: true,
  });
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [runningDeferredSweep, setRunningDeferredSweep] = useState(false);

  const allMappingsActive = Boolean(
    smsConfig && smsConfig.mappings.length > 0 && smsConfig.mappings.every((m) => m.isActive)
  );

  const filteredSmsMappings = useMemo(
    () => filterSmsEndpointMappings(smsConfig?.mappings ?? [], mappingSearch),
    [smsConfig?.mappings, mappingSearch]
  );

  const handleDismissToast = useCallback((id: string) => {
    setToasts((prev) => dismissToast(prev, id));
  }, []);

  const notify: NotifyFn = useCallback((message, typeOrOptions, options) => {
    toastSeqRef.current += 1;
    const id = `toast-${Date.now()}-${toastSeqRef.current}`;
    const item = createToastItem(id, message, typeOrOptions, options);
    setToasts((prev) => enqueueToast(prev, item));
    return id;
  }, []);

  const loadBootstrap = useCallback(
    async (uid?: number) => {
      try {
        const res = await api.getBootstrap(uid);
        setData(res);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'تعذر الاتصال بالسيرفر.', 'error');
      }
    },
    [notify]
  );

  const loadSmsConfig = useCallback(async () => {
    setSmsConfigLoading(true);
    try {
      const res = await api.getSmsConfigDashboard();
      setSmsConfig(res);
      if (res.replacementPolicy) {
        setPolicyDraft(res.replacementPolicy);
      }
      if (res.providers.length > 0 && !res.providers.some((p) => p.id === cfgProviderId)) {
        setCfgProviderId(res.providers[0].id);
        setCfgEndpointUrl(res.providers[0].endpointUrl);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load SMS endpoint config.', 'error');
    } finally {
      setSmsConfigLoading(false);
    }
  }, [cfgProviderId, notify]);

  useEffect(() => {
    setAdminAuthRequiredHandler(() => {
      setData((prev) =>
        prev
          ? {
              ...prev,
              isAdmin: false,
              adminAuth: {
                authenticated: false,
                adminClaimed: prev.adminAuth?.adminClaimed ?? true,
                envPasscodeConfigured: prev.adminAuth?.envPasscodeConfigured ?? false,
              },
            }
          : prev
      );
    });
    return () => setAdminAuthRequiredHandler(null);
  }, []);

  useEffect(() => {
    void loadBootstrap(activeUserId);
  }, [activeUserId, loadBootstrap]);

  useEffect(() => {
    if (mode === 'config' && data?.isAdmin) {
      void loadSmsConfig();
    }
  }, [mode, data?.isAdmin, loadSmsConfig]);

  const handleAdminLogout = async () => {
    try {
      await api.logoutAdmin();
    } catch {
      // Clear local session regardless of network response
    }
    setAdminSessionToken(null);
    setSmsConfig(null);
    const fallbackCustomer =
      data && activeUserId === data.adminId
        ? data.users.find((u) => u.telegram_id !== data.adminId)?.telegram_id
        : activeUserId;
    if (data && activeUserId === data.adminId) {
      setActiveUserId(fallbackCustomer);
    }
    setMode('storefront');
    await loadBootstrap(fallbackCustomer);
    notify('تم قفل جلسة الإدارة وتسجيل الخروج بأمان.', 'info');
  };

  const handleProviderSelect = (nextId: string) => {
    setCfgProviderId(nextId);
    const matched = smsConfig?.providers.find((p) => p.id === nextId);
    if (matched) {
      setCfgEndpointUrl(matched.endpointUrl);
    }
  };

  const handleCreateMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    const label =
      cfgButtonLabel.trim() ||
      `${cfgServiceName.trim() || cfgServiceId.toUpperCase()} — ${cfgCountryName.trim() || `#${cfgCountryId}`}`;
    setCfgSubmitting(true);
    try {
      const res = await api.createSmsEndpointMapping({
        buttonLabel: label,
        providerId: cfgProviderId,
        endpointUrl: cfgEndpointUrl.trim(),
        country_id: cfgCountryId.trim(),
        countryName: cfgCountryName.trim() || `Country #${cfgCountryId.trim()}`,
        service_id: cfgServiceId.trim(),
        serviceName: cfgServiceName.trim() || cfgServiceId.trim().toUpperCase(),
        priceUsd: Number.parseFloat(cfgPriceUsd) || 1.0,
        rowWidth: cfgRowWidth,
        syncToBotCatalog: cfgSyncToBotCatalog,
      });
      setSmsConfig((prev) =>
        prev ? { ...prev, mappings: res.mappings, telegraf: res.telegraf } : prev
      );
      setCfgButtonLabel('');
      if (cfgSyncToBotCatalog) {
        await loadBootstrap(activeUserId);
      }
      notify(
        `Mapped ${res.mapping.providerName} (${res.mapping.service_id}:${res.mapping.country_id}) to Telegram button "${res.mapping.buttonLabel}".`,
        'success',
        { title: 'Endpoint Mapping Saved' }
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not save mapping.', 'error');
    } finally {
      setCfgSubmitting(false);
    }
  };

  const handleRunParameterizedTest = async (
    mapping: Pick<SmsEndpointMappingRecord, 'id' | 'providerId' | 'country_id' | 'service_id' | 'endpointUrl'>
  ) => {
    setTestingMappingId(mapping.id);
    try {
      const res = await api.testSmsPurchaseCommand({
        providerId: mapping.providerId,
        country_id: mapping.country_id,
        service_id: mapping.service_id,
        endpointUrl: mapping.endpointUrl,
        liveExecute: false,
      });
      setTestResult(res);
      notify(
        `Verified Telegraf command ${res.command} with country_id=${res.country_id} & service_id=${res.service_id}.`,
        'info',
        { title: 'Parameterized Purchase Preview' }
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Command validation failed.', 'error');
    } finally {
      setTestingMappingId(null);
    }
  };

  const startEditMapping = (m: SmsEndpointMappingRecord) => {
    setEditingMappingId(m.id);
    setEditDraft({
      buttonLabel: m.buttonLabel,
      providerId: m.providerId,
      endpointUrl: m.endpointUrl,
      country_id: m.country_id,
      countryName: m.countryName,
      service_id: m.service_id,
      serviceName: m.serviceName,
      priceUsd: formatUsdPrice(m.priceUsd),
      rowWidth: m.rowWidth,
    });
  };

  const handleSaveEditMapping = async (id: string) => {
    try {
      const res = await api.updateSmsEndpointMapping(id, {
        buttonLabel: editDraft.buttonLabel,
        providerId: editDraft.providerId,
        endpointUrl: editDraft.endpointUrl,
        country_id: editDraft.country_id,
        countryName: editDraft.countryName,
        service_id: editDraft.service_id,
        serviceName: editDraft.serviceName,
        priceUsd: Number.parseFloat(editDraft.priceUsd) || 1.0,
        rowWidth: editDraft.rowWidth,
      });
      setSmsConfig((prev) =>
        prev ? { ...prev, mappings: res.mappings, telegraf: res.telegraf } : prev
      );
      setEditingMappingId(null);
      notify('Updated SMS endpoint mapping and Telegraf callback.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update mapping.', 'error');
    }
  };

  const executeBulkToggleMappings = async () => {
    if (!smsConfig || smsConfig.mappings.length === 0) return;
    const nextActive = !allMappingsActive;
    setConfirmBulkToggleOpen(false);
    setBulkTogglingMappings(true);
    try {
      const res = await api.setAllSmsEndpointMappingsActive(nextActive);
      setSmsConfig((prev) =>
        prev ? { ...prev, mappings: res.mappings, telegraf: res.telegraf } : prev
      );
      notify(
        nextActive
          ? `Activated all ${res.mappings.length} SMS endpoint mappings.`
          : `Deactivated all ${res.mappings.length} SMS endpoint mappings.`,
        nextActive ? 'success' : 'info',
        { title: nextActive ? 'All Mappings Activated' : 'All Mappings Deactivated' }
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Bulk toggle failed.', 'error');
    } finally {
      setBulkTogglingMappings(false);
    }
  };

  const executeDeleteMapping = async () => {
    if (!pendingDeleteMapping) return;
    const target = pendingDeleteMapping;
    setPendingDeleteMapping(null);
    try {
      const res = await api.deleteSmsEndpointMapping(target.id);
      setSmsConfig((prev) =>
        prev ? { ...prev, mappings: res.mappings, telegraf: res.telegraf } : prev
      );
      notify(`Deleted SMS endpoint mapping (${target.buttonLabel}).`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to delete SMS endpoint mapping.', 'error');
    }
  };

  const handleSaveReplacementPolicy = async () => {
    setSavingPolicy(true);
    try {
      const res = await api.updateSmsReplacementPolicy(policyDraft);
      setPolicyDraft(res.policy);
      setSmsConfig((prev) => (prev ? { ...prev, replacementPolicy: res.policy } : prev));
      await loadBootstrap(activeUserId);
      notify(
        res.policy.instantSwapWithBackgroundCancel
          ? 'Saved Instant Swap + Background Auto-Cancel policy. Users receive a fresh number immediately at $0 while old numbers auto-cancel silently once the provider cooldown ends.'
          : 'Saved strict zero-fee replacement policy. Old numbers cancel via status=8 before booking a replacement at $0 extra fee.',
        'success',
        { title: 'Zero-Fee Replacement Policy Saved' }
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save replacement policy.', 'error');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleRunDeferredCancelsNow = async () => {
    setRunningDeferredSweep(true);
    try {
      const res = await api.runDeferredCancelsNow();
      setSmsConfig((prev) => (prev ? { ...prev, deferredCancels: res.jobs } : prev));
      notify(
        `Background cancel sweep complete — Checked: ${res.summary.checked}, Cancelled: ${res.summary.cancelled}, Still waiting: ${res.pendingCount}, Expired: ${res.summary.expired}.`,
        res.summary.cancelled > 0 ? 'success' : 'info',
        { title: 'Background Cancel Worker Sweep' }
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to run background cancel worker.', 'error');
    } finally {
      setRunningDeferredSweep(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100" dir="rtl">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-40 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-extrabold tracking-tight text-white">Number Servi Bot</h1>
              <p className="text-xs text-slate-400">خدمات الأرقام الافتراضية والسوشيال ميديا</p>
            </div>
          </div>

          {data && (
            <div className="flex flex-wrap items-center gap-2">
              {/* Role / Account Switcher */}
              <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-1.5">
                <UserCircle2 className="h-4 w-4 text-slate-400" />
                <select
                  aria-label="تبديل الحساب النشط"
                  value={data.currentUser.telegram_id}
                  onChange={(e) => {
                    const nextId = Number.parseInt(e.target.value, 10);
                    setActiveUserId(nextId);
                    const matched = data.users.find((u) => u.telegram_id === nextId);
                    if (matched) {
                      notify(
                        `تم التبديل إلى حساب ${matched.first_name} (#${matched.account_id})`,
                        'info',
                        {
                          title: 'تبديل الحساب النشط',
                          duration: 2800,
                        }
                      );
                    }
                  }}
                  className="bg-transparent text-xs font-semibold text-slate-200 focus:outline-none"
                >
                  {data.users
                    .filter((u) => data.isAdmin || u.telegram_id !== data.adminId)
                    .map((u) => (
                      <option key={u.telegram_id} value={u.telegram_id} className="bg-slate-900">
                        {u.first_name} (#{u.account_id}) — ${formatUsdPrice(u.balance)}
                      </option>
                    ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => setMode('storefront')}
                className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                  mode === 'storefront'
                    ? 'bg-sky-500 text-slate-950'
                    : 'border border-slate-800 bg-slate-900 text-slate-300 hover:text-white'
                }`}
              >
                <ShoppingBag className="h-4 w-4" /> بوابة الخدمات
              </button>

              <button
                type="button"
                onClick={() => setMode('config')}
                className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                  mode === 'config'
                    ? 'bg-indigo-500 text-white shadow-md shadow-indigo-500/20'
                    : 'border border-indigo-500/35 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20'
                }`}
              >
                <Sliders className="h-4 w-4" /> Telegraf & SMS API Config
                {!data.isAdmin && <Lock className="h-3.5 w-3.5 opacity-80" />}
              </button>

              <button
                type="button"
                onClick={() => {
                  setAdminInitialTab('overview');
                  setMode('admin');
                }}
                className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition whitespace-nowrap ${
                  mode === 'admin'
                    ? 'bg-amber-400 text-slate-950'
                    : 'border border-slate-800 bg-slate-900 text-slate-300 hover:text-white'
                }`}
              >
                <Shield className="h-4 w-4" /> لوحة الإدارة
                {!data.isAdmin && <Lock className="h-3.5 w-3.5 text-amber-400" />}
              </button>

              {data.isAdmin && (
                <button
                  type="button"
                  onClick={() => void handleAdminLogout()}
                  title="قفل جلسة الإدارة"
                  className="flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-bold text-rose-300 transition hover:bg-rose-500/20 whitespace-nowrap"
                >
                  <LogOut className="h-3.5 w-3.5" /> قفل الإدارة
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-4 py-6">
        {!data ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-12 text-center text-sm text-slate-400">
            جاري تحميل منصة Number Servi Bot...
          </div>
        ) : mode === 'config' && !data.isAdmin ? (
          <AdminAuthGate
            adminAuth={
              data.adminAuth ?? {
                authenticated: false,
                adminClaimed: false,
                envPasscodeConfigured: false,
              }
            }
            targetTitle="Telegraf & SMS API Config"
            onAuthenticated={() => loadBootstrap(activeUserId)}
            onCancel={() => setMode('storefront')}
            onNotify={notify}
          />
        ) : mode === 'config' ? (
          /* ================================================================= */
          /* REACT CONFIGURATION DASHBOARD (SMS ENDPOINTS + TELEGRAF BUTTONS)  */
          /* ================================================================= */
          <section dir="ltr" className="space-y-6 text-left">
            {/* Header & Telegraf Base Controller Architecture Summary */}
            <div className="rounded-2xl border border-slate-800 bg-gradient-to-r from-slate-900 via-slate-900 to-indigo-950/40 p-5 space-y-4">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-500/30 bg-indigo-500/15 text-indigo-400">
                      <Server className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-lg font-extrabold text-white">
                        Telegraf Bot & External SMS API Configuration Dashboard
                      </h2>
                      <p className="text-xs text-slate-400">
                        Map verified external SMS provider endpoints to parameterized{' '}
                        <code className="text-sky-300">country_id</code> and{' '}
                        <code className="text-sky-300">service_id</code> Telegram button actions.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadSmsConfig()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${smsConfigLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>
              </div>

              {/* Architecture & Provider Status Strip */}
              {smsConfig && (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 border-t border-slate-800/80 pt-4">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] text-slate-400">Bot Framework & Controller</div>
                    <div className="mt-1 font-mono text-xs font-bold text-indigo-300">
                      telegraf • BaseBotController
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] text-slate-400">Active Mapped Buttons</div>
                    <div className="mt-1 font-mono text-lg font-extrabold text-emerald-400">
                      {smsConfig.telegraf.activeMappedButtons} / {smsConfig.mappings.length}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] text-slate-400">Allowlisted SMS Providers</div>
                    <div className="mt-1 font-mono text-lg font-extrabold text-sky-400">
                      {smsConfig.providers.length} HTTPS
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] text-slate-400">Registered Telegraf Commands</div>
                    <div className="mt-1 font-mono text-[11px] text-slate-200 truncate">
                      /start, /services, /buy, /status, /cancel
                    </div>
                  </div>
                </div>
              )}
            </div>

            {smsConfigLoading && !smsConfig ? (
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-10 text-center text-sm text-slate-400">
                Loading SMS endpoint mappings and Telegraf controller configuration...
              </div>
            ) : smsConfig ? (
              <div className="space-y-6">
                {/* Top Grid: Create Mapping Form + Live Telegraf Keyboard & Request Inspector */}
                <div className="grid gap-6 lg:grid-cols-12">
                  {/* Create New Endpoint-to-(country_id, service_id) Mapping */}
                  <form
                    onSubmit={handleCreateMapping}
                    className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="flex items-center gap-2 text-base font-bold text-white">
                          <Plus className="h-4 w-4 text-emerald-400" />
                          Map External SMS API Endpoint to Country & Service ID
                        </h3>
                        <p className="text-xs text-slate-400">
                          Parameterizes purchases with exact <code className="text-sky-300">country_id</code> &{' '}
                          <code className="text-sky-300">service_id</code> for Telegraf commands.
                        </p>
                      </div>
                      <span className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 font-mono text-[11px] font-bold text-indigo-300">
                        cb: buy_sms:{cfgProviderId}:{cfgServiceId || '?'}:{cfgCountryId || '?'}
                      </span>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          SMS Provider (Allowlisted HTTPS)
                        </label>
                        <select
                          aria-label="SMS Provider"
                          value={cfgProviderId}
                          onChange={(e) => handleProviderSelect(e.target.value)}
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          {smsConfig.providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} — {p.protocolLabel} {p.configured ? '(Key Set)' : '(Dry-Run)'}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          Button Row Width
                        </label>
                        <select
                          aria-label="Button Row Width"
                          value={cfgRowWidth}
                          onChange={(e) => setCfgRowWidth(e.target.value as BotButtonRowWidth)}
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          <option value="full">Full Width (1 button per row)</option>
                          <option value="half">Half Width (2 buttons side-by-side)</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-300">
                        External SMS API Endpoint URL
                      </label>
                      <input
                        type="url"
                        required
                        value={cfgEndpointUrl}
                        onChange={(e) => setCfgEndpointUrl(e.target.value)}
                        placeholder="https://api.grizzlysms.com/stubs/handler_api.php"
                        className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-sky-300"
                      />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          service_id *
                        </label>
                        <input
                          type="text"
                          required
                          value={cfgServiceId}
                          onChange={(e) => setCfgServiceId(e.target.value)}
                          placeholder="wa"
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          Service Name
                        </label>
                        <input
                          type="text"
                          value={cfgServiceName}
                          onChange={(e) => setCfgServiceName(e.target.value)}
                          placeholder="WhatsApp"
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          country_id *
                        </label>
                        <input
                          type="text"
                          required
                          value={cfgCountryId}
                          onChange={(e) => setCfgCountryId(e.target.value)}
                          placeholder="53"
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          Country Name
                        </label>
                        <input
                          type="text"
                          value={cfgCountryName}
                          onChange={(e) => setCfgCountryName(e.target.value)}
                          placeholder="Saudi Arabia"
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          Telegram Inline Button Label
                        </label>
                        <input
                          type="text"
                          maxLength={64}
                          value={cfgButtonLabel}
                          onChange={(e) => setCfgButtonLabel(e.target.value)}
                          placeholder="e.g. 🇸🇦 WhatsApp Saudi Arabia ($1.50)"
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          Price (USD)
                        </label>
                        <input
                          type="number"
                          step="0.00001"
                          min="0.00001"
                          required
                          value={cfgPriceUsd}
                          onChange={(e) => setCfgPriceUsd(e.target.value)}
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs font-bold text-emerald-300"
                        />
                      </div>
                    </div>

                    <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={cfgSyncToBotCatalog}
                        onChange={(e) => setCfgSyncToBotCatalog(e.target.checked)}
                        className="h-4 w-4 accent-indigo-500"
                      />
                      <span>Also publish as a live Service & Menu Button in the storefront and bot</span>
                    </label>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="submit"
                        disabled={cfgSubmitting}
                        className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <Plus className="h-4 w-4" />
                        {cfgSubmitting ? 'Saving Mapping...' : 'Save Endpoint & Button Mapping'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleRunParameterizedTest({
                            id: 'draft_preview',
                            providerId: cfgProviderId,
                            country_id: cfgCountryId,
                            service_id: cfgServiceId,
                            endpointUrl: cfgEndpointUrl,
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-4 py-2.5 text-xs font-bold text-indigo-200 hover:bg-indigo-500/25"
                      >
                        <Play className="h-3.5 w-3.5" /> Test /buy Command
                      </button>
                    </div>
                  </form>

                  {/* Live Telegraf Inline Keyboard & Parameterized Request Inspector */}
                  <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900 p-5 flex flex-col justify-between space-y-4">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                          <Code2 className="h-4 w-4 text-indigo-400" />
                          Telegraf Inline Keyboard Preview
                        </h3>
                        <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          Markup.inlineKeyboard
                        </span>
                      </div>

                      <div className="rounded-xl border border-slate-800 bg-[#0d1622] p-3.5 space-y-2.5">
                        <div className="rounded-lg bg-slate-900/90 px-3 py-2 text-[11px] text-slate-300">
                          🤖 Click any button below to test its parameterized Telegraf{' '}
                          <code className="text-sky-300">buy_sms</code> action:
                        </div>
                        {smsConfig.telegraf.inlineKeyboardPreview.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-slate-800 py-5 text-center text-xs text-slate-500">
                            No active buttons mapped.
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {smsConfig.telegraf.inlineKeyboardPreview.map((row, rowIdx) => (
                              <div
                                key={rowIdx}
                                className={`grid gap-1.5 ${row.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
                              >
                                {row.map((btn) => {
                                  const matched = smsConfig.mappings.find(
                                    (m) => m.commandCallback === btn.callback_data
                                  );
                                  return (
                                    <button
                                      key={btn.callback_data + btn.text}
                                      type="button"
                                      onClick={() => {
                                        if (matched) void handleRunParameterizedTest(matched);
                                      }}
                                      className="rounded-lg border border-sky-500/30 bg-[#1a2c42] px-2.5 py-2 text-center text-xs font-bold text-slate-100 transition hover:border-sky-400 hover:bg-[#223956]"
                                    >
                                      <span className="block truncate">{btn.text}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Parameterized Request Abstraction Output */}
                      <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 space-y-2">
                        <div className="flex items-center justify-between text-xs font-bold text-slate-200">
                          <span className="flex items-center gap-1.5">
                            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                            SMS Provider Abstraction Inspector
                          </span>
                          {testResult && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                testResult.ok
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-300'
                              }`}
                            >
                              {testResult.ok ? 'VALIDATED' : 'ERROR'}
                            </span>
                          )}
                        </div>
                        {!testResult ? (
                          <p className="text-[11px] text-slate-500">
                            Click any button above or &ldquo;Test /buy&rdquo; on a row to inspect the
                            parameterized outbound request (<code className="text-sky-300">country_id</code>{' '}
                            &amp; <code className="text-sky-300">service_id</code>).
                          </p>
                        ) : (
                          <div className="space-y-2">
                            <div className="rounded-lg bg-slate-900 p-2 font-mono text-[11px] text-sky-300 whitespace-pre-wrap">
                              {testResult.replyText}
                            </div>
                            {testResult.requestPreview && (
                              <pre className="max-h-40 overflow-auto rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 font-mono text-[10px] text-emerald-300">
                                {JSON.stringify(testResult.requestPreview, null, 2)}
                              </pre>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Central Button & Endpoint Mappings Table */}
                <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div>
                      <h3 className="flex items-center gap-2 text-base font-bold text-white">
                        <Globe2 className="h-4 w-4 text-sky-400" />
                        Configured SMS Endpoint Mappings & Bot Buttons (
                        {mappingSearch.trim()
                          ? `${filteredSmsMappings.length} of ${smsConfig.mappings.length}`
                          : smsConfig.mappings.length}
                        )
                      </h3>
                      <p className="text-xs text-slate-400">
                        Central table linking external SMS provider API endpoints to{' '}
                        <code className="text-sky-300">country_id</code>,{' '}
                        <code className="text-sky-300">service_id</code>, and Telegram{' '}
                        <code className="text-sky-300">callback_data</code>.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <div className="relative min-w-[240px] flex-1 sm:w-72 sm:flex-initial">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                        <input
                          type="text"
                          value={mappingSearch}
                          onChange={(e) => setMappingSearch(e.target.value)}
                          placeholder="Search label, provider, or service_id..."
                          aria-label="Search SMS endpoint mappings"
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-9 pr-8 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                        />
                        {mappingSearch && (
                          <button
                            type="button"
                            onClick={() => setMappingSearch('')}
                            aria-label="Clear mappings search"
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={bulkTogglingMappings || smsConfig.mappings.length === 0}
                        onClick={() => setConfirmBulkToggleOpen(true)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                          allMappingsActive
                            ? 'border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                            : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                        }`}
                      >
                        {allMappingsActive ? (
                          <>
                            <ToggleRight className="h-4 w-4" />
                            {bulkTogglingMappings ? 'Updating...' : 'Deactivate All'}
                          </>
                        ) : (
                          <>
                            <ToggleLeft className="h-4 w-4" />
                            {bulkTogglingMappings ? 'Updating...' : 'Activate All'}
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-800 bg-slate-950 text-[11px] text-slate-400">
                        <tr>
                          <th className="px-3.5 py-2.5 font-semibold">Button Label</th>
                          <th className="px-3 py-2.5 font-semibold">Provider & HTTPS Endpoint</th>
                          <th className="px-3 py-2.5 font-semibold">service_id</th>
                          <th className="px-3 py-2.5 font-semibold">country_id</th>
                          <th className="px-3 py-2.5 font-semibold">Price / Layout</th>
                          <th className="px-3 py-2.5 font-semibold">Telegraf Callback</th>
                          <th className="px-3.5 py-2.5 font-semibold text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80 bg-slate-900/50">
                        {filteredSmsMappings.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-400">
                              {mappingSearch.trim() ? (
                                <div className="flex flex-col items-center gap-2">
                                  <span>
                                    No SMS endpoint mappings match{' '}
                                    <code className="rounded bg-slate-800 px-1.5 py-0.5 text-sky-300">
                                      {mappingSearch}
                                    </code>
                                    .
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setMappingSearch('')}
                                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                                  >
                                    Clear Search
                                  </button>
                                </div>
                              ) : (
                                'No SMS endpoint mappings configured yet.'
                              )}
                            </td>
                          </tr>
                        ) : (
                          filteredSmsMappings.map((m) => {
                            const isEditing = editingMappingId === m.id;
                            return (
                              <React.Fragment key={m.id}>
                                <tr className={!m.isActive ? 'opacity-55' : ''}>
                                <td className="px-3.5 py-3">
                                  <div className="font-bold text-white">{m.buttonLabel}</div>
                                  <div className="text-[11px] text-slate-400">
                                    {m.serviceName} • {m.countryName}
                                  </div>
                                </td>
                                <td className="px-3 py-3">
                                  <div className="font-semibold text-emerald-300">{m.providerName}</div>
                                  <div className="max-w-xs truncate font-mono text-[10px] text-slate-400">
                                    {m.endpointUrl}
                                  </div>
                                </td>
                                <td className="px-3 py-3 font-mono font-bold text-sky-300">
                                  {m.service_id}
                                </td>
                                <td className="px-3 py-3 font-mono font-bold text-amber-300">
                                  {m.country_id}
                                </td>
                                <td className="px-3 py-3">
                                  <span className="font-mono font-bold text-emerald-400">
                                    ${formatUsdPrice(m.priceUsd)}
                                  </span>
                                  <span className="ml-1.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                    {m.rowWidth}
                                  </span>
                                </td>
                                <td className="px-3 py-3 font-mono text-[11px] text-indigo-300">
                                  {m.commandCallback}
                                </td>
                                <td className="px-3.5 py-3">
                                  <div className="flex items-center justify-end gap-1">
                                    <button
                                      type="button"
                                      disabled={testingMappingId === m.id}
                                      onClick={() => void handleRunParameterizedTest(m)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/15 px-2 py-1 text-[11px] font-bold text-indigo-300 hover:bg-indigo-500/25"
                                      title="Test parameterized purchase request"
                                    >
                                      <Play className="h-3 w-3" /> Test
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        isEditing ? setEditingMappingId(null) : startEditMapping(m)
                                      }
                                      className="rounded-lg bg-slate-800 p-1.5 text-sky-300 hover:bg-slate-700"
                                      title="Edit mapping"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const res = await api.updateSmsEndpointMapping(m.id, {
                                          isActive: !m.isActive,
                                        });
                                        setSmsConfig((prev) =>
                                          prev
                                            ? { ...prev, mappings: res.mappings, telegraf: res.telegraf }
                                            : prev
                                        );
                                      }}
                                      className={`rounded-lg p-1.5 ${
                                        m.isActive
                                          ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                                          : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                                      }`}
                                      title={m.isActive ? 'Disable button' : 'Enable button'}
                                    >
                                      {m.isActive ? (
                                        <EyeOff className="h-3.5 w-3.5" />
                                      ) : (
                                        <Eye className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setPendingDeleteMapping(m)}
                                      className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                                      title="Delete mapping"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </td>
                              </tr>

                              {isEditing && (
                                <tr className="bg-slate-950/95">
                                  <td colSpan={7} className="p-4">
                                    <div className="grid gap-2.5 sm:grid-cols-6">
                                      <input
                                        type="text"
                                        value={editDraft.buttonLabel}
                                        onChange={(e) =>
                                          setEditDraft((p) => ({ ...p, buttonLabel: e.target.value }))
                                        }
                                        placeholder="Button label"
                                        className="sm:col-span-2 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                                      />
                                      <input
                                        type="text"
                                        value={editDraft.service_id}
                                        onChange={(e) =>
                                          setEditDraft((p) => ({ ...p, service_id: e.target.value }))
                                        }
                                        placeholder="service_id"
                                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-sky-300"
                                      />
                                      <input
                                        type="text"
                                        value={editDraft.country_id}
                                        onChange={(e) =>
                                          setEditDraft((p) => ({ ...p, country_id: e.target.value }))
                                        }
                                        placeholder="country_id"
                                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-amber-300"
                                      />
                                      <input
                                        type="number"
                                        step="0.00001"
                                        min="0.00001"
                                        value={editDraft.priceUsd}
                                        onChange={(e) =>
                                          setEditDraft((p) => ({ ...p, priceUsd: e.target.value }))
                                        }
                                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-emerald-300"
                                      />
                                      <select
                                        value={editDraft.rowWidth}
                                        onChange={(e) =>
                                          setEditDraft((p) => ({
                                            ...p,
                                            rowWidth: e.target.value as BotButtonRowWidth,
                                          }))
                                        }
                                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                                      >
                                        <option value="full">full</option>
                                        <option value="half">half</option>
                                      </select>
                                    </div>
                                    <div className="mt-2.5 flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => void handleSaveEditMapping(m.id)}
                                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                                      >
                                        <Save className="h-3.5 w-3.5" /> Save Changes
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingMappingId(null)}
                                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                                      >
                                        <X className="h-3.5 w-3.5" /> Cancel
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Customer-Initiated Zero-Fee SMS Replacement Policy */}
                <div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-r from-slate-900 via-slate-900 to-emerald-950/30 p-5 space-y-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <h3 className="flex items-center gap-2 text-base font-bold text-white">
                        <Shield className="h-4 w-4 text-emerald-400" />
                        Customer-Initiated SMS Replacement Policy (Auto-Replace OFF)
                      </h3>
                      <p className="text-xs text-slate-300">
                        Automatic timeout number swapping is disabled — numbers are only replaced when the customer explicitly taps{' '}
                        <strong className="text-emerald-300">«تغيير الرقم»</strong>, cancelling the old activation via{' '}
                        <code className="text-emerald-300">setStatus(status=8)</code> with{' '}
                        <strong className="text-emerald-300">$0.00 extra fee</strong>.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={savingPolicy}
                      onClick={() => void handleSaveReplacementPolicy()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {savingPolicy ? 'Saving...' : 'Save Replacement Policy'}
                    </button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs">
                      <input
                        type="checkbox"
                        checked={policyDraft.instantSwapWithBackgroundCancel}
                        onChange={(e) =>
                          setPolicyDraft((p) => ({
                            ...p,
                            instantSwapWithBackgroundCancel: e.target.checked,
                          }))
                        }
                        className="mt-0.5 h-4 w-4 accent-emerald-400"
                      />
                      <div>
                        <div className="flex items-center gap-1 font-bold text-emerald-200">
                          <Zap className="h-3.5 w-3.5 text-emerald-400" />
                          Instant Swap + Background Cancel
                        </div>
                        <div className="mt-0.5 text-[11px] text-emerald-100/80">
                          When a customer clicks «تغيير الرقم», books a fresh number immediately while cancelling the old number in the background once unlocked.
                        </div>
                      </div>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs">
                      <input
                        type="checkbox"
                        checked={policyDraft.autoReplaceEnabled}
                        onChange={(e) =>
                          setPolicyDraft((p) => ({ ...p, autoReplaceEnabled: e.target.checked }))
                        }
                        className="mt-0.5 h-4 w-4 accent-emerald-500"
                      />
                      <div>
                        <div className="font-bold text-white">Auto-Replace on Timeout (Optional)</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          Disabled by default so numbers only change on customer selection.
                        </div>
                      </div>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs">
                      <input
                        type="checkbox"
                        checked={policyDraft.queueEarlyCancelAutoRetry}
                        onChange={(e) =>
                          setPolicyDraft((p) => ({
                            ...p,
                            queueEarlyCancelAutoRetry: e.target.checked,
                          }))
                        }
                        className="mt-0.5 h-4 w-4 accent-emerald-500"
                      />
                      <div>
                        <div className="font-bold text-white">Auto-Queue Early Cancel (Optional)</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          Disabled by default; no background auto-replacement without customer trigger.
                        </div>
                      </div>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs">
                      <input
                        type="checkbox"
                        checked={policyDraft.avoidDuplicateNumbers}
                        onChange={(e) =>
                          setPolicyDraft((p) => ({ ...p, avoidDuplicateNumbers: e.target.checked }))
                        }
                        className="mt-0.5 h-4 w-4 accent-emerald-500"
                      />
                      <div>
                        <div className="font-bold text-white">Skip Duplicate Banned Numbers</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          Cancels &amp; retries automatically if provider returns a previously banned phone.
                        </div>
                      </div>
                    </label>

                    <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 space-y-2">
                      <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-emerald-300">Unlimited Changes (∞)</span>
                        <input
                          type="checkbox"
                          checked={policyDraft.unlimitedReplacements !== false}
                          onChange={(e) =>
                            setPolicyDraft((p) => ({
                              ...p,
                              unlimitedReplacements: e.target.checked,
                            }))
                          }
                          className="h-4 w-4 accent-emerald-400"
                        />
                      </label>
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-semibold text-slate-300">
                          {policyDraft.unlimitedReplacements !== false ? 'Swap Limit' : 'Max Free Swaps'}
                        </label>
                        {policyDraft.unlimitedReplacements !== false ? (
                          <span className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] font-bold text-emerald-300">
                            Unlimited ∞
                          </span>
                        ) : (
                          <input
                            type="number"
                            min={1}
                            max={10}
                            aria-label="Max free replacements per order"
                            value={policyDraft.maxFreeReplacements}
                            onChange={(e) =>
                              setPolicyDraft((p) => ({
                                ...p,
                                maxFreeReplacements: Number.parseInt(e.target.value, 10) || 5,
                              }))
                            }
                            className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-right font-mono text-xs text-emerald-300"
                          />
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-semibold text-slate-300">
                          Timeout (sec)
                        </label>
                        <input
                          type="number"
                          min={30}
                          max={600}
                          aria-label="Auto-replace timeout seconds"
                          value={policyDraft.autoReplaceTimeoutSec}
                          onChange={(e) =>
                            setPolicyDraft((p) => ({
                              ...p,
                              autoReplaceTimeoutSec: Number.parseInt(e.target.value, 10) || 120,
                            }))
                          }
                          className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-right font-mono text-xs text-sky-300"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Background Deferred Cancellation Queue Monitor */}
                <div className="rounded-2xl border border-sky-500/25 bg-slate-900 p-5 space-y-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <h3 className="flex items-center gap-2 text-base font-bold text-white">
                        <Clock className="h-4 w-4 text-sky-400" />
                        Background Deferred Cancellation Monitor (
                        {(smsConfig.deferredCancels ?? []).filter((j) => j.status === 'pending').length}{' '}
                        Pending / {(smsConfig.deferredCancels ?? []).length} Total)
                      </h3>
                      <p className="text-xs text-slate-400">
                        Cancelled or replaced numbers waiting out provider cancel cooldowns are tracked here and cancelled automatically via{' '}
                        <code className="text-sky-300">status=8</code> every 5s — users get instant refunds &amp; fresh numbers with zero delay.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={runningDeferredSweep}
                      onClick={() => void handleRunDeferredCancelsNow()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${runningDeferredSweep ? 'animate-spin' : ''}`} />
                      {runningDeferredSweep ? 'Running Sweep...' : 'Run Background Cancel Sweep'}
                    </button>
                  </div>

                  {(smsConfig.deferredCancels ?? []).length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/60 px-4 py-6 text-center text-xs text-slate-400">
                      No old numbers waiting in the background cancellation queue right now. When a user swaps an active number during a provider cooldown, the replaced activation appears here and cancels automatically once unlocked.
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-slate-800">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-800 bg-slate-950 text-[11px] text-slate-400">
                          <tr>
                            <th className="px-3.5 py-2.5 font-semibold">Replaced Phone &amp; Activation</th>
                            <th className="px-3.5 py-2.5 font-semibold">Provider</th>
                            <th className="px-3.5 py-2.5 font-semibold">Order</th>
                            <th className="px-3.5 py-2.5 font-semibold">Background Status</th>
                            <th className="px-3.5 py-2.5 font-semibold">Cooldown Unlock</th>
                            <th className="px-3.5 py-2.5 font-semibold text-right">Attempts</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80 bg-slate-900/50">
                          {(smsConfig.deferredCancels ?? []).map((job) => {
                            const unlockRemainingSec = Math.max(
                              0,
                              Math.ceil((Date.parse(job.unlock_at) - Date.now()) / 1000)
                            );
                            const badgeStyle =
                              job.status === 'cancelled'
                                ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                                : job.status === 'pending'
                                  ? 'border-amber-500/30 bg-amber-500/15 text-amber-300'
                                  : 'border-rose-500/30 bg-rose-500/15 text-rose-300';
                            const statusLabel =
                              job.status === 'cancelled'
                                ? 'Auto-Cancelled ($0)'
                                : job.status === 'pending'
                                  ? unlockRemainingSec > 0
                                    ? `Monitoring (${unlockRemainingSec}s left)`
                                    : 'Ready to Cancel'
                                  : job.status === 'expired'
                                    ? 'Expired'
                                    : 'Failed';
                            return (
                              <tr key={job.id}>
                                <td className="px-3.5 py-2.5">
                                  <div className="font-mono font-bold text-white" dir="ltr">
                                    {job.phone_number}
                                  </div>
                                  <div className="font-mono text-[10px] text-slate-400">
                                    Act: {job.activation_id}
                                  </div>
                                </td>
                                <td className="px-3.5 py-2.5 font-semibold text-sky-300">
                                  {job.provider_name}
                                </td>
                                <td className="px-3.5 py-2.5 font-mono text-slate-300">
                                  #{job.order_id}
                                </td>
                                <td className="px-3.5 py-2.5">
                                  <span
                                    className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${badgeStyle}`}
                                  >
                                    {statusLabel}
                                  </span>
                                  {job.last_error && job.status !== 'cancelled' && (
                                    <div className="mt-0.5 max-w-xs truncate text-[10px] text-slate-400">
                                      {job.last_error}
                                    </div>
                                  )}
                                </td>
                                <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-300">
                                  {job.completed_at
                                    ? new Date(job.completed_at).toLocaleTimeString()
                                    : new Date(job.unlock_at).toLocaleTimeString()}
                                </td>
                                <td className="px-3.5 py-2.5 text-right font-mono text-slate-300">
                                  {job.attempts} / {job.max_attempts}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Allowlisted Provider Directory Reference */}
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  {smsConfig.providers.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-xl border border-slate-800 bg-slate-900 p-3.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white">{p.name}</span>
                        {p.configured ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                            {p.envVar}
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono text-[10px] text-sky-300">{p.endpointUrl}</div>
                      <div className="text-[10px] text-slate-400">{p.protocolLabel}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>
        ) : mode === 'admin' && !data.isAdmin ? (
          <AdminAuthGate
            adminAuth={
              data.adminAuth ?? {
                authenticated: false,
                adminClaimed: false,
                envPasscodeConfigured: false,
              }
            }
            targetTitle="لوحة الإدارة"
            onAuthenticated={() => loadBootstrap(activeUserId)}
            onCancel={() => setMode('storefront')}
            onNotify={notify}
          />
        ) : mode === 'admin' && data.isAdmin ? (
          <AdminDashboardView
            initialTab={adminInitialTab}
            onRefreshParent={() => loadBootstrap(activeUserId)}
            onNotify={notify}
          />
        ) : (
          <StorefrontView
            data={data}
            onRefresh={() => loadBootstrap(activeUserId)}
            onSwitchUser={(tid) => setActiveUserId(tid)}
            onNotify={notify}
          />
        )}
      </main>

      {/* Confirmation Modals for Critical SMS Endpoint Actions */}
      <ConfirmModal
        isOpen={pendingDeleteMapping !== null}
        title="تأكيد حذف نقطة النهاية"
        message={`هل أنت متأكد من حذف نقطة النهاية "${pendingDeleteMapping?.buttonLabel ?? ''}" (${pendingDeleteMapping?.providerName ?? ''} — ${pendingDeleteMapping?.service_id ?? ''})؟`}
        confirmText="تأكيد الحذف"
        cancelText="إلغاء"
        isDangerous
        onConfirm={executeDeleteMapping}
        onCancel={() => setPendingDeleteMapping(null)}
      />

      <ConfirmModal
        isOpen={confirmBulkToggleOpen}
        title={allMappingsActive ? 'تأكيد تعطيل جميع نقاط النهاية' : 'تأكيد تفعيل جميع نقاط النهاية'}
        message={
          allMappingsActive
            ? `سيؤدي هذا الإجراء إلى تعطيل جميع نقاط نهاية SMS (${smsConfig?.mappings.length ?? 0} نقطة) وإيقافها في البوت مؤقتاً. هل أنت متأكد من المتابعة؟`
            : `سيتم تفعيل جميع نقاط نهاية SMS (${smsConfig?.mappings.length ?? 0} نقطة) دفعة واحدة. هل تريد المتابعة؟`
        }
        confirmText={allMappingsActive ? 'تعطيل الكل' : 'تفعيل الكل'}
        cancelText="إلغاء"
        isDangerous={allMappingsActive}
        onConfirm={executeBulkToggleMappings}
        onCancel={() => setConfirmBulkToggleOpen(false)}
      />

      {/* Customizable Toast Notifications */}
      <ToastContainer toasts={toasts} onDismiss={handleDismissToast} position="bottom-left" />
    </div>
  );
}
