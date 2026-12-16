import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe2,
  Layers,
  Link2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import { api } from '../api';
import type {
  BotButtonRowWidth,
  BotMenuButtonRecord,
  CategoryRecord,
  ProviderDirectoryItem,
  ServiceApiType,
  ServiceRecord,
} from '../types';
import {
  COMMON_APP_CODE_PRESETS,
  composeStructuredServiceCode,
  DEFAULT_COUNTRIES_CATALOG,
  generateTelegramReplyMarkupConfig,
  getTelegramButtonColorClasses,
  getUtf8ByteLength,
  parseServiceCodeAndCountry,
  planButtonsFromCatalog,
  resolveCountryNameByCode,
  simulateTelegramBotStep,
  validateBotButtonStructure,
  type CountryCatalogEntry,
  type SimulatedTelegramScreen,
  type TelegramInlineButton,
} from '../utils/botStructureStudio';
import type { NotifyFn } from '../utils/toastQueue';

interface Props {
  categories: CategoryRecord[];
  services: ServiceRecord[];
  botButtons: BotMenuButtonRecord[];
  providers: ProviderDirectoryItem[];
  settings: Record<string, string>;
  botUsername: string;
  onRefresh: () => Promise<void>;
  onNotify: NotifyFn;
}

type StudioWorkspace = 'catalog' | 'generator' | 'simulator';

interface SimulatorLogEntry {
  id: number;
  buttonText: string;
  payload: string;
  payloadKind: 'callback_data' | 'url';
  bytes: number;
  routeType: SimulatedTelegramScreen['routeType'] | 'external_url';
  hasWarning: boolean;
}

function parseSavedCountries(rawJson?: string): CountryCatalogEntry[] {
  if (!rawJson) return DEFAULT_COUNTRIES_CATALOG;
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_COUNTRIES_CATALOG;
    return parsed
      .filter(
        (c): c is CountryCatalogEntry =>
          Boolean(c && typeof c === 'object' && typeof c.code === 'string' && typeof c.name === 'string')
      )
      .map((c) => ({
        code: c.code.trim(),
        name: c.name.trim(),
        englishName: (c.englishName || c.name).trim(),
        dialCode: (c.dialCode || '').trim(),
        flag: (c.flag || '🌍').trim(),
      }));
  } catch {
    return DEFAULT_COUNTRIES_CATALOG;
  }
}

export default function BotBuilderStudio({
  categories,
  services,
  botButtons,
  providers,
  settings,
  botUsername,
  onRefresh,
  onNotify,
}: Props) {
  const [workspace, setWorkspace] = useState<StudioWorkspace>('catalog');

  // --- Countries Directory State (persisted in settings.studio_countries_json) ---
  const [countries, setCountries] = useState<CountryCatalogEntry[]>(() =>
    parseSavedCountries(settings.studio_countries_json)
  );
  useEffect(() => {
    setCountries(parseSavedCountries(settings.studio_countries_json));
  }, [settings.studio_countries_json]);

  const [newCountryFlag, setNewCountryFlag] = useState('🌍');
  const [newCountryName, setNewCountryName] = useState('');
  const [newCountryCode, setNewCountryCode] = useState('');
  const [newCountryDial, setNewCountryDial] = useState('');
  const [savingCountries, setSavingCountries] = useState(false);

  // --- Structured Service + Country Quick Builder ---
  const [svcCatId, setSvcCatId] = useState<string>('0');
  const [svcType, setSvcType] = useState<ServiceApiType>('sms');
  const [svcProvider, setSvcProvider] = useState('GrizzlySMS');
  const [svcAppCode, setSvcAppCode] = useState('wa');
  const [svcCountryCode, setSvcCountryCode] = useState('53');
  const [svcName, setSvcName] = useState('');
  const [svcPrice, setSvcPrice] = useState('1.50');
  const [svcDesc, setSvcDesc] = useState('');
  const [autoCreateButton, setAutoCreateButton] = useState(false);
  const [creatingSvc, setCreatingSvc] = useState(false);

  // --- Catalog Filter & Inline Edit State ---
  const [svcSearch, setSvcSearch] = useState('');
  const [svcCatFilter, setSvcCatFilter] = useState<string>('all');
  const [svcTypeFilter, setSvcTypeFilter] = useState<'all' | ServiceApiType>('all');
  const [editingSvcId, setEditingSvcId] = useState<number | null>(null);
  const [editSvcDraft, setEditSvcDraft] = useState<{
    category_id: string;
    name: string;
    appCode: string;
    countryCode: string;
    provider_name: string;
    api_type: ServiceApiType;
    price: string;
    description: string;
  }>({
    category_id: '',
    name: '',
    appCode: '',
    countryCode: '',
    provider_name: '',
    api_type: 'sms',
    price: '1.00',
    description: '',
  });
  const [busySvcId, setBusySvcId] = useState<number | null>(null);

  // --- JSON & Batch Buttons Generator State ---
  const [genSource, setGenSource] = useState<'services' | 'categories'>('services');
  const [genRowWidth, setGenRowWidth] = useState<BotButtonRowWidth>('half');
  const [genIncludePrice, setGenIncludePrice] = useState(true);
  const [genSelectedIds, setGenSelectedIds] = useState<number[]>([]);
  const [genSearch, setGenSearch] = useState('');
  const [applyingBatch, setApplyingBatch] = useState(false);
  const [jsonIncludeAdmin, setJsonIncludeAdmin] = useState(false);
  const [jsonMode, setJsonMode] = useState<'reply_markup' | 'full_bundle'>('reply_markup');
  const [copiedJson, setCopiedJson] = useState(false);

  // --- Interactive Simulator State ---
  const [simAsAdmin, setSimAsAdmin] = useState(false);
  const [simCallback, setSimCallback] = useState<string>('main_menu');
  const [simLogs, setSimLogs] = useState<SimulatorLogEntry[]>([]);
  const [sweepReport, setSweepReport] = useState<{
    tested: number;
    passed: number;
    issues: number;
    ranAt: string;
  } | null>(null);

  // No auto-assignment to a category: services default to standalone (0) unless admin selects an admin-staging category.

  // Derived: live validation report & JSON config
  const validationReport = useMemo(
    () =>
      validateBotButtonStructure({
        buttons: botButtons,
        services,
        categories,
        providers,
      }),
    [botButtons, services, categories, providers]
  );

  const generatedConfig = useMemo(
    () =>
      generateTelegramReplyMarkupConfig({
        buttons: botButtons,
        services,
        categories,
        providers,
        countries,
        includeAdminButton: jsonIncludeAdmin,
        asAdmin: jsonIncludeAdmin,
        botUsername,
      }),
    [botButtons, services, categories, providers, countries, jsonIncludeAdmin, botUsername]
  );

  const jsonOutputText = useMemo(() => {
    if (jsonMode === 'reply_markup') {
      return JSON.stringify({ reply_markup: generatedConfig.reply_markup }, null, 2);
    }
    return JSON.stringify(generatedConfig, null, 2);
  }, [generatedConfig, jsonMode]);

  const linkedServiceButtonIds = useMemo(() => {
    const set = new Set<string>();
    for (const b of botButtons) {
      if (b.target_type === 'service') set.add(b.target_value.trim());
    }
    return set;
  }, [botButtons]);

  // Filtered Services Table
  const filteredServices = useMemo(() => {
    const q = svcSearch.trim().toLowerCase();
    return services.filter((s) => {
      if (svcCatFilter !== 'all' && String(s.category_id) !== svcCatFilter) return false;
      if (svcTypeFilter !== 'all' && s.api_type !== svcTypeFilter) return false;
      if (!q) return true;
      const { appCode, countryCode } = parseServiceCodeAndCountry(s.api_service_id);
      const cName = countryCode ? resolveCountryNameByCode(countryCode, countries).toLowerCase() : '';
      return (
        s.name.toLowerCase().includes(q) ||
        (s.provider_name || '').toLowerCase().includes(q) ||
        (s.api_service_id || '').toLowerCase().includes(q) ||
        appCode.toLowerCase().includes(q) ||
        countryCode.toLowerCase().includes(q) ||
        cName.includes(q)
      );
    });
  }, [services, svcSearch, svcCatFilter, svcTypeFilter, countries]);

  // Planned Batch Button Drafts
  const plannedDrafts = useMemo(
    () =>
      planButtonsFromCatalog({
        source: genSource,
        selectedIds: genSelectedIds,
        services,
        categories,
        existingButtons: botButtons,
        rowWidth: genRowWidth,
        includePriceInLabel: genIncludePrice,
      }),
    [genSource, genSelectedIds, services, categories, botButtons, genRowWidth, genIncludePrice]
  );

  const newPlannedDrafts = useMemo(
    () => plannedDrafts.filter((d) => !d.alreadyExists),
    [plannedDrafts]
  );

  // Simulator Current Screen
  const currentScreen = useMemo(
    () =>
      simulateTelegramBotStep(simCallback, {
        buttons: botButtons,
        services,
        categories,
        providers,
        countries,
        asAdmin: simAsAdmin,
        botUsername,
      }),
    [simCallback, botButtons, services, categories, providers, countries, simAsAdmin, botUsername]
  );

  const composedPreviewCode =
    svcType === 'sms'
      ? composeStructuredServiceCode(svcAppCode, svcCountryCode)
      : svcType === 'smm'
      ? svcAppCode.trim()
      : '';

  const persistCountries = async (nextList: CountryCatalogEntry[], successMsg: string) => {
    setSavingCountries(true);
    try {
      await api.updateSettings({ studio_countries_json: JSON.stringify(nextList) });
      setCountries(nextList);
      await onRefresh();
      onNotify(successMsg, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حفظ دليل الدول.', 'error');
    } finally {
      setSavingCountries(false);
    }
  };

  const handleAddCountry = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = newCountryCode.trim();
    const name = newCountryName.trim();
    if (!code || !name) {
      onNotify('يرجى إدخال اسم الدولة ورمزها البرمجي.', 'warning');
      return;
    }
    if (countries.some((c) => c.code.toLowerCase() === code.toLowerCase())) {
      onNotify(`رمز الدولة "${code}" موجود بالفعل في القائمة.`, 'warning');
      return;
    }
    const nextEntry: CountryCatalogEntry = {
      code,
      name,
      englishName: name,
      dialCode: newCountryDial.trim() || '',
      flag: newCountryFlag.trim() || '🌍',
    };
    await persistCountries([nextEntry, ...countries], `تمت إضافة الدولة ${nextEntry.flag} ${nextEntry.name} (${nextEntry.code}).`);
    setNewCountryName('');
    setNewCountryCode('');
    setNewCountryDial('');
    setSvcCountryCode(code);
  };

  const handleRemoveCountry = async (code: string) => {
    const next = countries.filter((c) => c.code !== code);
    if (next.length === 0) {
      onNotify('يجب الإبقاء على دولة واحدة على الأقل في الدليل.', 'warning');
      return;
    }
    await persistCountries(next, `تمت إزالة رمز الدولة (${code}) من الدليل.`);
  };

  const handleCreateStructuredService = async (e: React.FormEvent) => {
    e.preventDefault();
    const catId = svcCatId ? Number.parseInt(svcCatId, 10) : 0;
    const price = Number.parseFloat(svcPrice);
    if (!Number.isFinite(catId) || catId < 0 || !svcName.trim() || !Number.isFinite(price) || price < 0) {
      onNotify('يرجى التحقق من اسم الخدمة والسعر بالدولار.', 'warning');
      return;
    }
    const apiServiceId =
      svcType === 'manual' ? null : composedPreviewCode || null;

    setCreatingSvc(true);
    try {
      const created = (await api.addService({
        categoryId: catId,
        name: svcName.trim(),
        description:
          svcDesc.trim() ||
          (svcType === 'sms' && svcCountryCode
            ? `تفعيل فوري • رمز التطبيق ${svcAppCode || 'auto'} • الدولة ${resolveCountryNameByCode(svcCountryCode, countries)}`
            : 'تنفيذ تلقائي وسريع'),
        price,
        minAmount: svcType === 'smm' ? 10 : 1,
        maxAmount: svcType === 'smm' ? 100000 : 1,
        apiType: svcType,
        providerName: svcProvider,
        apiServiceId,
      })) as { service?: ServiceRecord };

      if (autoCreateButton && created?.service?.id) {
        await api.createBotButton({
          label: `${svcName.trim()} ($${formatUsdPrice(price)})`.slice(0, 64),
          target_type: 'service',
          target_value: String(created.service.id),
          row_width: 'half',
        });
      }

      setSvcName('');
      setSvcDesc('');
      await onRefresh();
      onNotify(
        autoCreateButton
          ? 'تمت إضافة الخدمة وإنشاء زر مباشر لها في بوت تيليجرام بنجاح.'
          : 'تمت إضافة الخدمة بالرمز والدولة والسعر إلى البوت والمتجر.',
        'success',
        { title: 'تم حفظ الخدمة' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إضافة الخدمة.', 'error');
    } finally {
      setCreatingSvc(false);
    }
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(jsonOutputText);
      setCopiedJson(true);
      onNotify('تم نسخ إعدادات أزرار بوت تيليجرام (JSON) إلى الحافظة.', 'success');
      window.setTimeout(() => setCopiedJson(false), 2200);
    } catch {
      onNotify('تعذر النسخ التلقائي؛ يمكنك تحديد النص ونسخه يدوياً.', 'warning');
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([jsonOutputText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download =
      jsonMode === 'reply_markup'
        ? 'telegram-reply-markup.json'
        : 'telegram-bot-studio-config.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify('تم تنزيل ملف إعدادات البوت بصيغة JSON.', 'success');
  };

  const handleApplyBatchButtons = async () => {
    if (newPlannedDrafts.length === 0) {
      onNotify('جميع العناصر المحددة مرتبطة بأزرار موجودة مسبقاً.', 'info');
      return;
    }
    setApplyingBatch(true);
    try {
      const res = await api.createBotButtonsBatch(
        newPlannedDrafts.map((d) => ({
          label: d.label,
          target_type: d.target_type,
          target_value: d.target_value,
          row_width: d.row_width,
        }))
      );
      setGenSelectedIds([]);
      await onRefresh();
      onNotify(
        `تم تطبيق ${res.addedCount} زر جديد على بوت تيليجرام مباشرة${
          res.skippedCount > 0 ? ` (تم تخطي ${res.skippedCount} مكرر)` : ''
        }.`,
        'success',
        { title: 'تم توليد الأزرار بنجاح' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تطبيق الأزرار المولّدة.', 'error');
    } finally {
      setApplyingBatch(false);
    }
  };

  const handleSimulatorClick = (btn: TelegramInlineButton) => {
    if (btn.url) {
      setSimLogs((prev) => [
        {
          id: Date.now() + Math.random(),
          buttonText: btn.text,
          payload: btn.url!,
          payloadKind: 'url',
          bytes: getUtf8ByteLength(btn.url!),
          routeType: 'external_url',
          hasWarning: !/^https?:\/\//i.test(btn.url!),
        },
        ...prev.slice(0, 14),
      ]);
      onNotify(`زر رابط خارجي صالح: ${btn.url}`, 'info', { title: 'محاكاة فتح رابط' });
      return;
    }
    const cb = btn.callback_data || 'main_menu';
    const nextScreen = simulateTelegramBotStep(cb, {
      buttons: botButtons,
      services,
      categories,
      providers,
      countries,
      asAdmin: simAsAdmin,
      botUsername,
    });
    setSimCallback(cb);
    setSimLogs((prev) => [
      {
        id: Date.now() + Math.random(),
        buttonText: btn.text,
        payload: cb,
        payloadKind: 'callback_data',
        bytes: nextScreen.callbackBytes,
        routeType: nextScreen.routeType,
        hasWarning: nextScreen.routeType === 'error' || nextScreen.warnings.length > 0,
      },
      ...prev.slice(0, 14),
    ]);
  };

  const handleRunFullSweep = () => {
    const activeChecks = validationReport.checks.filter((c) => c.isActive);
    let passed = 0;
    let issues = 0;
    const sweepLogs: SimulatorLogEntry[] = [];

    for (const check of activeChecks) {
      if (check.targetType === 'url') {
        const ok = check.status === 'pass';
        if (ok) passed += 1;
        else issues += 1;
        sweepLogs.push({
          id: Date.now() + check.buttonId,
          buttonText: check.label,
          payload: check.resolvedPayload,
          payloadKind: 'url',
          bytes: getUtf8ByteLength(check.resolvedPayload),
          routeType: 'external_url',
          hasWarning: !ok,
        });
      } else {
        const res = simulateTelegramBotStep(check.resolvedPayload, {
          buttons: botButtons,
          services,
          categories,
          providers,
          countries,
          asAdmin: simAsAdmin,
          botUsername,
        });
        const ok = check.status === 'pass' && res.routeType !== 'error' && res.warnings.length === 0;
        if (ok) passed += 1;
        else issues += 1;
        sweepLogs.push({
          id: Date.now() + check.buttonId,
          buttonText: check.label,
          payload: check.resolvedPayload,
          payloadKind: 'callback_data',
          bytes: res.callbackBytes,
          routeType: res.routeType,
          hasWarning: !ok,
        });
      }
    }

    setSimLogs(sweepLogs.slice(0, 15));
    setSweepReport({
      tested: activeChecks.length,
      passed,
      issues,
      ranAt: new Date().toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    });
    onNotify(
      issues === 0
        ? `اجتاز الفحص الشامل جميع الأزرار النشطة (${passed}/${activeChecks.length}) بنجاح.`
        : `تم فحص ${activeChecks.length} زر: ${passed} سليم و ${issues} يحتاج مراجعة.`,
      issues === 0 ? 'success' : 'warning',
      { title: 'نتيجة فحص هيكلة البوت' }
    );
  };

  const generatorCandidateItems = useMemo(() => {
    const q = genSearch.trim().toLowerCase();
    if (genSource === 'services') {
      return services
        .filter((s) => {
          if (!q) return true;
          return (
            s.name.toLowerCase().includes(q) ||
            (s.api_service_id || '').toLowerCase().includes(q) ||
            (s.provider_name || '').toLowerCase().includes(q)
          );
        })
        .map((s) => {
          const { appCode, countryCode } = parseServiceCodeAndCountry(s.api_service_id);
          return {
            id: s.id,
            title: s.name,
            meta: `$${formatUsdPrice(s.price)} • ${s.provider_name || 'مباشر'}${
              appCode ? ` • ${appCode}${countryCode ? `:${countryCode}` : ''}` : ''
            }`,
            active: s.is_active,
          };
        });
    }
    return categories
      .filter((c) => (!q ? true : c.name.toLowerCase().includes(q)))
      .map((c) => ({
        id: c.id,
        title: `${c.icon} ${c.name}`,
        meta: `${services.filter((s) => s.category_id === c.id && s.is_active).length} خدمة نشطة`,
        active: c.is_active,
      }));
  }, [genSource, genSearch, services, categories]);

  return (
    <div className="space-y-6">
      {/* Studio Top Banner & Health Strip */}
      <div className="rounded-2xl border border-slate-800 bg-gradient-to-l from-slate-900 via-slate-900 to-sky-950/40 p-5 space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400">
                <Wand2 className="h-5 w-5" />
              </div>
              <h2 className="text-lg font-extrabold text-white">
                استوديو تنظيم الخدمات والدول وهيكلة أزرار تيليجرام
              </h2>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              أضف ونظّم الخدمات والدول (بأسمائها ورموزها البرمجية وأسعارها)، ولّد إعدادات أزرار بوت تيليجرام بصيغة JSON أو طبّقها مباشرة، واختبر تدفق الأزرار في المحاكي التفاعلي.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 shrink-0">
            <div className="rounded-xl border border-slate-800 bg-slate-950/90 px-3 py-2">
              <div className="text-[11px] text-slate-400">الخدمات</div>
              <div className="font-mono text-base font-bold text-white">{services.length}</div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/90 px-3 py-2">
              <div className="text-[11px] text-slate-400">دليل الدول</div>
              <div className="font-mono text-base font-bold text-sky-400">{countries.length}</div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/90 px-3 py-2">
              <div className="text-[11px] text-slate-400">الأزرار النشطة</div>
              <div className="font-mono text-base font-bold text-emerald-400">
                {validationReport.totalActive}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/90 px-3 py-2">
              <div className="text-[11px] text-slate-400">سلامة الهيكلة</div>
              <div
                className={`text-xs font-extrabold mt-0.5 ${
                  validationReport.status === 'healthy'
                    ? 'text-emerald-400'
                    : validationReport.status === 'warnings'
                    ? 'text-amber-400'
                    : 'text-rose-400'
                }`}
              >
                {validationReport.status === 'healthy'
                  ? 'سليمة 100%'
                  : validationReport.status === 'warnings'
                  ? `${validationReport.warningCount} تحذير`
                  : `${validationReport.errorCount} خطأ`}
              </div>
            </div>
          </div>
        </div>

        {/* 3 Sub-Workspace Navigation */}
        <div className="flex flex-wrap gap-2 border-t border-slate-800/80 pt-3.5">
          <button
            type="button"
            onClick={() => setWorkspace('catalog')}
            className={`flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
              workspace === 'catalog'
                ? 'bg-sky-500 text-slate-950 shadow-md shadow-sky-500/20'
                : 'border border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            <Globe2 className="h-4 w-4" />
            <span>1. تنظيم الخدمات والدول والأسعار</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkspace('generator')}
            className={`flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
              workspace === 'generator'
                ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20'
                : 'border border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            <Code2 className="h-4 w-4" />
            <span>2. مولّد إعدادات الأزرار (JSON وتطبيق مباشر)</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkspace('simulator')}
            className={`flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
              workspace === 'simulator'
                ? 'bg-amber-400 text-slate-950 shadow-md shadow-amber-500/20'
                : 'border border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            <Play className="h-4 w-4" />
            <span>3. محاكي واختبار هيكلة أزرار البوت</span>
          </button>
        </div>
      </div>

      {/* ================================================================= */}
      {/* WORKSPACE 1: SERVICES & COUNTRIES ORGANIZER                       */}
      {/* ================================================================= */}
      {workspace === 'catalog' && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Structured Service + Country Form */}
            <form
              onSubmit={handleCreateStructuredService}
              className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-2 text-base font-bold text-white">
                    <Plus className="h-4 w-4 text-emerald-400" />
                    إضافة خدمة منظّمة (الاسم + الرمز + الدولة + السعر)
                  </h3>
                  <p className="text-xs text-slate-400">
                    اختر رمز التطبيق والدولة لتوليد كود الربط البرمجي تلقائياً وحفظها في البوت والمتجر.
                  </p>
                </div>
                {composedPreviewCode && (
                  <span
                    className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 font-mono text-xs font-bold text-sky-300"
                    dir="ltr"
                  >
                    API: {composedPreviewCode}
                  </span>
                )}
              </div>

              {/* Quick App Code Presets */}
              {svcType === 'sms' && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-400">اختيار سريع لرمز التطبيق:</div>
                  <div className="flex flex-wrap gap-1.5">
                    {COMMON_APP_CODE_PRESETS.slice(0, 8).map((preset) => {
                      const active = svcAppCode.toLowerCase() === preset.code;
                      return (
                        <button
                          key={preset.code}
                          type="button"
                          onClick={() => {
                            setSvcAppCode(preset.code);
                            const cEntry = countries.find((c) => c.code === svcCountryCode);
                            if (!svcName.trim() || svcName.includes('(')) {
                              setSvcName(
                                `${preset.icon} ${preset.name.split(' ')[0]} ${
                                  cEntry ? cEntry.name : ''
                                } (${svcProvider})`.replace(/\s+/g, ' ')
                              );
                            }
                          }}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                            active
                              ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                              : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          {preset.icon} {preset.name.split(' ')[0]}{' '}
                          <span className="font-mono text-slate-400" dir="ltr">
                            ({preset.code})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    التصنيف (اختياري)
                  </label>
                  <select
                    value={svcCatId}
                    onChange={(e) => setSvcCatId(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  >
                    <option value="0">🏷️ بدون قسم (خدمة مستقلة للبوت)</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.icon} {c.name} (إدارة فقط)
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">نوع الخدمة</label>
                  <select
                    value={svcType}
                    onChange={(e) => {
                      const next = e.target.value as ServiceApiType;
                      setSvcType(next);
                      if (next === 'sms') setSvcProvider('GrizzlySMS');
                      else if (next === 'smm') setSvcProvider('SMMKings');
                      else setSvcProvider('تنفيذ مباشر');
                    }}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  >
                    <option value="sms">أرقام افتراضية (SMS API)</option>
                    <option value="smm">سوشيال ميديا (SMM API)</option>
                    <option value="manual">تنفيذ يدوي / مباشر</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">المزود</label>
                  <select
                    value={svcProvider}
                    onChange={(e) => setSvcProvider(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  >
                    {svcType === 'sms' ? (
                      <>
                        <option value="GrizzlySMS">GrizzlySMS</option>
                        <option value="SMSPool">SMSPool</option>
                        <option value="Hero-SMS">Hero-SMS</option>
                        <option value="5sim">5sim</option>
                        <option value="Vak-SMS">Vak-SMS</option>
                      </>
                    ) : svcType === 'smm' ? (
                      <>
                        <option value="SMMKings">SMMKings</option>
                        <option value="JustAnotherPanel">JustAnotherPanel</option>
                        <option value="BulkFollows">BulkFollows</option>
                        <option value="Peakerr">Peakerr</option>
                      </>
                    ) : (
                      <option value="تنفيذ مباشر">تنفيذ مباشر</option>
                    )}
                  </select>
                </div>
              </div>

              {svcType !== 'manual' && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-300">
                      {svcType === 'sms' ? 'رمز التطبيق (مثل wa, tg)' : 'رقم الخدمة في المزود'}
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={svcAppCode}
                      onChange={(e) => setSvcAppCode(e.target.value)}
                      placeholder={svcType === 'sms' ? 'wa' : '7677'}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                    />
                  </div>

                  {svcType === 'sms' && (
                    <>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          اختيار الدولة من الدليل
                        </label>
                        <select
                          value={
                            countries.some((c) => c.code === svcCountryCode) ? svcCountryCode : ''
                          }
                          onChange={(e) => setSvcCountryCode(e.target.value)}
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          <option value="">-- اختر دولة --</option>
                          {countries.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.flag} {c.name} ({c.code})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-300">
                          رمز الدولة (ID / Code)
                        </label>
                        <input
                          type="text"
                          dir="ltr"
                          value={svcCountryCode}
                          onChange={(e) => setSvcCountryCode(e.target.value)}
                          placeholder="53"
                          className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                        />
                      </div>
                    </>
                  )}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    اسم الخدمة المعروض في البوت
                  </label>
                  <input
                    type="text"
                    required
                    value={svcName}
                    onChange={(e) => setSvcName(e.target.value)}
                    placeholder="مثال: 💬 واتساب السعودية (GrizzlySMS)"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">السعر ($)</label>
                  <input
                    type="number"
                    step="0.00001"
                    min="0"
                    required
                    dir="ltr"
                    value={svcPrice}
                    onChange={(e) => setSvcPrice(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm font-bold text-emerald-300"
                  />
                </div>
              </div>

              <input
                type="text"
                value={svcDesc}
                onChange={(e) => setSvcDesc(e.target.value)}
                placeholder="وصف قصير للخدمة (اختياري)..."
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 placeholder:text-slate-500"
              />

              <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={autoCreateButton}
                  onChange={(e) => setAutoCreateButton(e.target.checked)}
                  className="h-4 w-4 accent-emerald-500"
                />
                <span>إنشاء زر اختصار مباشر لهذه الخدمة في قائمة بوت تيليجرام فور الحفظ</span>
              </label>

              <button
                type="submit"
                disabled={creatingSvc}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                {creatingSvc ? 'جاري حفظ الخدمة...' : 'حفظ الخدمة وإضافتها للكتالوج'}
              </button>
            </form>

            {/* Countries Directory Organizer (Name, Code, Flag, Dial Code) */}
            <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900 p-5 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="flex items-center gap-2 text-base font-bold text-white">
                      <Globe2 className="h-4 w-4 text-sky-400" />
                      دليل الدول ورموزها ({countries.length})
                    </h3>
                    <p className="text-xs text-slate-400">
                      أضف أي دولة جديدة باسمها ورمزها البرمجي واضغط عليها لتعبئة النموذج فوراً.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingCountries}
                    onClick={() =>
                      void persistCountries(
                        DEFAULT_COUNTRIES_CATALOG,
                        'تمت استعادة دليل الدول الافتراضي.'
                      )
                    }
                    className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                    title="استعادة الدول الافتراضية"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </div>

                <form onSubmit={handleAddCountry} className="grid grid-cols-12 gap-2">
                  <input
                    type="text"
                    value={newCountryFlag}
                    onChange={(e) => setNewCountryFlag(e.target.value)}
                    placeholder="🇸🇦"
                    aria-label="علم الدولة"
                    className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center text-sm text-white"
                  />
                  <input
                    type="text"
                    required
                    value={newCountryName}
                    onChange={(e) => setNewCountryName(e.target.value)}
                    placeholder="اسم الدولة"
                    className="col-span-4 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                  />
                  <input
                    type="text"
                    required
                    dir="ltr"
                    value={newCountryCode}
                    onChange={(e) => setNewCountryCode(e.target.value)}
                    placeholder="الرمز (53)"
                    className="col-span-3 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-xs text-white"
                  />
                  <button
                    type="submit"
                    disabled={savingCountries}
                    className="col-span-3 flex items-center justify-center gap-1 rounded-lg bg-sky-500 px-2 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" /> إضافة
                  </button>
                  <input
                    type="text"
                    dir="ltr"
                    value={newCountryDial}
                    onChange={(e) => setNewCountryDial(e.target.value)}
                    placeholder="مفتاح الاتصال اختياري (مثل +966)"
                    className="col-span-12 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-300"
                  />
                </form>

                <div className="max-h-72 overflow-y-auto space-y-1.5 pl-1">
                  {countries.map((c) => {
                    const isSelected = svcCountryCode === c.code;
                    return (
                      <div
                        key={c.code}
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                          isSelected
                            ? 'border-sky-500/60 bg-sky-500/10'
                            : 'border-slate-800 bg-slate-950 hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSvcCountryCode(c.code);
                            const preset = COMMON_APP_CODE_PRESETS.find(
                              (p) => p.code === svcAppCode.toLowerCase()
                            );
                            if (svcType === 'sms' && preset) {
                              setSvcName(`${preset.icon} ${preset.name.split(' ')[0]} ${c.name} (${svcProvider})`);
                            }
                          }}
                          className="flex flex-1 items-center gap-2 text-right"
                        >
                          <span className="text-base">{c.flag}</span>
                          <span className="font-bold text-white">{c.name}</span>
                          <span
                            className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-sky-300"
                            dir="ltr"
                          >
                            ID: {c.code}
                          </span>
                          {c.dialCode && (
                            <span className="font-mono text-[11px] text-slate-500" dir="ltr">
                              {c.dialCode}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemoveCountry(c.code)}
                          className="rounded-md p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400"
                          title="إزالة الدولة من الدليل"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Structured Editable Catalog Table */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-white">
                  <Layers className="h-4 w-4 text-sky-400" />
                  جدول الخدمات والرموز والدول والأسعار ({filteredServices.length} / {services.length})
                </h3>
                <p className="text-xs text-slate-400">
                  عدّل اسم الخدمة أو رمز التطبيق أو رمز الدولة أو السعر مباشرة، أو أنشئ لها زراً في بوت تيليجرام بنقرة واحدة.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute right-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
                  <input
                    type="text"
                    value={svcSearch}
                    onChange={(e) => setSvcSearch(e.target.value)}
                    placeholder="بحث بالاسم، الرمز، الدولة، المزود..."
                    className="w-56 rounded-xl border border-slate-700 bg-slate-950 py-2 pr-8 pl-3 text-xs text-white placeholder:text-slate-500"
                  />
                </div>
                <select
                  value={svcCatFilter}
                  onChange={(e) => setSvcCatFilter(e.target.value)}
                  className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                >
                  <option value="all">جميع الخدمات</option>
                  <option value="0">🏷️ خدمات مستقلة بدون قسم</option>
                  {categories.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.icon} {c.name}
                    </option>
                  ))}
                </select>
                <select
                  value={svcTypeFilter}
                  onChange={(e) => setSvcTypeFilter(e.target.value as 'all' | ServiceApiType)}
                  className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                >
                  <option value="all">كل الأنواع</option>
                  <option value="sms">أرقام SMS</option>
                  <option value="smm">سوشيال SMM</option>
                  <option value="manual">مباشر</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-right text-xs">
                <thead className="border-b border-slate-800 bg-slate-950 text-[11px] text-slate-400">
                  <tr>
                    <th className="px-3.5 py-2.5 font-semibold">الخدمة والقسم</th>
                    <th className="px-3 py-2.5 font-semibold">رمز التطبيق / API</th>
                    <th className="px-3 py-2.5 font-semibold">الدولة والرمز</th>
                    <th className="px-3 py-2.5 font-semibold">المزود</th>
                    <th className="px-3 py-2.5 font-semibold">السعر ($)</th>
                    <th className="px-3 py-2.5 font-semibold">زر بالبوت</th>
                    <th className="px-3.5 py-2.5 font-semibold text-left">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 bg-slate-900/50">
                  {filteredServices.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        لا توجد خدمات مطابقة لمعايير التصفية الحالية.
                      </td>
                    </tr>
                  ) : (
                    filteredServices.map((s) => {
                      const { appCode, countryCode } = parseServiceCodeAndCountry(s.api_service_id);
                      const isEditing = editingSvcId === s.id;
                      const isLinkedBtn = linkedServiceButtonIds.has(String(s.id));
                      const isBusy = busySvcId === s.id;

                      return (
                        <React.Fragment key={s.id}>
                          <tr
                            className={`transition hover:bg-slate-800/40 ${
                              !s.is_active ? 'opacity-60' : ''
                            }`}
                          >
                            <td className="px-3.5 py-3">
                              <div className="font-bold text-white">{s.name}</div>
                              <div className="mt-0.5 text-[11px] text-slate-400">
                                {s.category_id > 0
                                  ? `${s.category_icon || '📁'} ${s.category_name} (إدارة فقط)`
                                  : '🏷️ خدمة مستقلة بدون قسم'}{' '}
                                • <span className="font-mono text-sky-400">#{s.id}</span>
                              </div>
                            </td>
                            <td className="px-3 py-3 font-mono text-sky-300" dir="ltr">
                              {appCode ? appCode : <span className="text-slate-600">—</span>}
                            </td>
                            <td className="px-3 py-3">
                              {countryCode ? (
                                <span className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200">
                                  <span>{resolveCountryNameByCode(countryCode, countries)}</span>
                                  <span className="font-mono text-sky-400" dir="ltr">
                                    ({countryCode})
                                  </span>
                                </span>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>
                            <td className="px-3 py-3 text-slate-300">
                              <span className="font-semibold text-emerald-300">
                                {s.provider_name || 'تنفيذ مباشر'}
                              </span>
                              <span className="mr-1 font-mono text-[10px] text-slate-500">
                                ({s.api_type})
                              </span>
                            </td>
                            <td className="px-3 py-3 font-mono font-bold text-emerald-400" dir="ltr">
                              ${formatUsdPrice(s.price)}
                            </td>
                            <td className="px-3 py-3">
                              {isLinkedBtn ? (
                                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-bold text-emerald-300">
                                  <Check className="h-3 w-3" /> مربوط بزر
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={async () => {
                                    setBusySvcId(s.id);
                                    try {
                                      await api.createBotButton({
                                        label: `${s.name} ($${formatUsdPrice(s.price)})`.slice(0, 64),
                                        target_type: 'service',
                                        target_value: String(s.id),
                                        row_width: 'half',
                                      });
                                      await onRefresh();
                                      onNotify(`تم إنشاء زر في البوت للخدمة "${s.name}".`, 'success');
                                    } catch (err) {
                                      onNotify(
                                        err instanceof Error ? err.message : 'تعذر إنشاء الزر.',
                                        'error'
                                      );
                                    } finally {
                                      setBusySvcId(null);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-bold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                                >
                                  <Link2 className="h-3 w-3" /> + زر بالبوت
                                </button>
                              )}
                            </td>
                            <td className="px-3.5 py-3">
                              <div className="flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  title="تعديل البيانات والرمز والسعر"
                                  onClick={() => {
                                    if (isEditing) {
                                      setEditingSvcId(null);
                                    } else {
                                      setEditingSvcId(s.id);
                                      setEditSvcDraft({
                                        category_id: String(s.category_id),
                                        name: s.name,
                                        appCode,
                                        countryCode,
                                        provider_name: s.provider_name || 'تنفيذ مباشر',
                                        api_type: s.api_type,
                                        price: formatUsdPrice(s.price),
                                        description: s.description || '',
                                      });
                                    }
                                  }}
                                  className="rounded-lg bg-slate-800 p-1.5 text-sky-300 hover:bg-slate-700"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title={s.is_active ? 'إخفاء الخدمة' : 'إظهار الخدمة'}
                                  disabled={isBusy}
                                  onClick={async () => {
                                    setBusySvcId(s.id);
                                    try {
                                      await api.toggleServiceVisibility(s.id);
                                      await onRefresh();
                                      onNotify(s.is_active ? 'تم إخفاء الخدمة.' : 'تم إظهار الخدمة.');
                                    } finally {
                                      setBusySvcId(null);
                                    }
                                  }}
                                  className={`rounded-lg p-1.5 ${
                                    s.is_active
                                      ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                                      : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                                  }`}
                                >
                                  {s.is_active ? (
                                    <EyeOff className="h-3.5 w-3.5" />
                                  ) : (
                                    <Eye className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  title="حذف الخدمة"
                                  disabled={isBusy}
                                  onClick={async () => {
                                    setBusySvcId(s.id);
                                    try {
                                      await api.deleteService(s.id);
                                      await onRefresh();
                                      onNotify('تم حذف الخدمة من الكتالوج.');
                                    } finally {
                                      setBusySvcId(null);
                                    }
                                  }}
                                  className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>

                          {/* Inline Row Editor */}
                          {isEditing && (
                            <tr className="bg-slate-950/90">
                              <td colSpan={7} className="p-4">
                                <div className="space-y-3">
                                  <div className="grid gap-2.5 sm:grid-cols-4">
                                    <div className="sm:col-span-2">
                                      <label className="mb-1 block text-[11px] text-slate-400">
                                        اسم الخدمة
                                      </label>
                                      <input
                                        type="text"
                                        value={editSvcDraft.name}
                                        onChange={(e) =>
                                          setEditSvcDraft((p) => ({ ...p, name: e.target.value }))
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-slate-400">
                                        التصنيف
                                      </label>
                                      <select
                                        value={editSvcDraft.category_id}
                                        onChange={(e) =>
                                          setEditSvcDraft((p) => ({
                                            ...p,
                                            category_id: e.target.value,
                                          }))
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                                      >
                                        <option value="0">🏷️ بدون قسم (خدمة مستقلة)</option>
                                        {categories.map((c) => (
                                          <option key={c.id} value={String(c.id)}>
                                            {c.icon} {c.name}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-slate-400">
                                        السعر ($)
                                      </label>
                                      <input
                                        type="number"
                                        step="0.00001"
                                        min="0"
                                        dir="ltr"
                                        value={editSvcDraft.price}
                                        onChange={(e) =>
                                          setEditSvcDraft((p) => ({ ...p, price: e.target.value }))
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs font-bold text-emerald-300"
                                      />
                                    </div>
                                  </div>

                                  <div className="grid gap-2.5 sm:grid-cols-4">
                                    <div>
                                      <label className="mb-1 block text-[11px] text-slate-400">
                                        النوع
                                      </label>
                                      <select
                                        value={editSvcDraft.api_type}
                                        onChange={(e) =>
                                          setEditSvcDraft((p) => ({
                                            ...p,
                                            api_type: e.target.value as ServiceApiType,
                                          }))
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                                      >
                                        <option value="sms">sms</option>
                                        <option value="smm">smm</option>
                                        <option value="manual">manual</option>
                                      </select>
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-slate-400">
                                        المزود
                                      </label>
                                      <input
                                        type="text"
                                        value={editSvcDraft.provider_name}
                                        onChange={(e) =>
                                          setEditSvcDraft((p) => ({
                                            ...p,
                                            provider_name: e.target.value,
                                          }))
                                        }
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-slate-400">
                                        رمز التطبيق / API
                                      </label>
                                      <input
                                        type="text"
                                        dir="ltr"
                                        value={editSvcDraft.appCode}
                                        onChange={(e) =>
                                          setEditSvcDraft((p) => ({ ...p, appCode: e.target.value }))
                                        }
                                        placeholder="wa أو 7677"
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white"
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-slate-400">
                                        رمز الدولة
                                      </label>
                                      <input
                                        type="text"
                                        dir="ltr"
                                        value={editSvcDraft.countryCode}
                                        onChange={(e) =>
                                          setEditSvcDraft((p) => ({
                                            ...p,
                                            countryCode: e.target.value,
                                          }))
                                        }
                                        placeholder="53"
                                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white"
                                      />
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const composed =
                                          editSvcDraft.api_type === 'manual'
                                            ? null
                                            : composeStructuredServiceCode(
                                                editSvcDraft.appCode,
                                                editSvcDraft.api_type === 'sms'
                                                  ? editSvcDraft.countryCode
                                                  : ''
                                              ) || null;
                                        try {
                                          await api.updateService(s.id, {
                                            category_id: Number.parseInt(editSvcDraft.category_id, 10),
                                            name: editSvcDraft.name,
                                            price: Number.parseFloat(editSvcDraft.price),
                                            api_type: editSvcDraft.api_type,
                                            provider_name: editSvcDraft.provider_name,
                                            api_service_id: composed,
                                            description: editSvcDraft.description,
                                          });
                                          setEditingSvcId(null);
                                          await onRefresh();
                                          onNotify('تم حفظ تعديلات الخدمة والرمز والسعر بنجاح.', 'success');
                                        } catch (err) {
                                          onNotify(
                                            err instanceof Error ? err.message : 'تعذر حفظ التعديلات.',
                                            'error'
                                          );
                                        }
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                                    >
                                      <Save className="h-3.5 w-3.5" /> حفظ التعديلات
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingSvcId(null)}
                                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                                    >
                                      <X className="h-3.5 w-3.5" /> إلغاء
                                    </button>
                                  </div>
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
        </div>
      )}

      {/* ================================================================= */}
      {/* WORKSPACE 2: TELEGRAM BUTTONS CONFIG GENERATOR (JSON + BATCH)     */}
      {/* ================================================================= */}
      {workspace === 'generator' && (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Batch Auto-Generator from Catalog */}
          <div className="lg:col-span-6 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div>
              <h3 className="flex items-center gap-2 text-base font-bold text-white">
                <Sparkles className="h-4 w-4 text-emerald-400" />
                توليد أزرار البوت تلقائياً من الخدمات والأقسام
              </h3>
              <p className="text-xs text-slate-400">
                اختر مجموعة خدمات أو أقسام وحدد تنسيق الصف لتوليد أزرارها وربطها مباشرة بقائمة البوت.
              </p>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="flex rounded-xl border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setGenSource('services');
                    setGenSelectedIds([]);
                  }}
                  className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition ${
                    genSource === 'services'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  من الخدمات ({services.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGenSource('categories');
                    setGenSelectedIds([]);
                  }}
                  className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition ${
                    genSource === 'categories'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  من الأقسام ({categories.length})
                </button>
              </div>

              <select
                aria-label="تخطيط الصفوف"
                value={genRowWidth}
                onChange={(e) => setGenRowWidth(e.target.value as BotButtonRowWidth)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-white"
              >
                <option value="half">نصف صف (زرّان متجاوران في كل صف)</option>
                <option value="full">عرض كامل (زر واحد في كل صف)</option>
              </select>
            </div>

            {genSource === 'categories' && (
              <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200">
                ⚠️ تنبيه: أزرار الأقسام مخفية تلقائياً عن المستخدمين في بوت تيليجرام وتظهر للمشرف فقط للاختبار. يُفضّل التوليد من <strong className="font-bold">الخدمات</strong> مباشرة.
              </div>
            )}

            {genSource === 'services' && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={genIncludePrice}
                  onChange={(e) => setGenIncludePrice(e.target.checked)}
                  className="h-4 w-4 accent-emerald-500"
                />
                <span>إظهار السعر ($) تلقائياً بجانب اسم كل زر</span>
              </label>
            )}

            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute right-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={genSearch}
                  onChange={(e) => setGenSearch(e.target.value)}
                  placeholder="تصفية العناصر..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-8 pl-3 text-xs text-white"
                />
              </div>
              <button
                type="button"
                onClick={() => setGenSelectedIds(generatorCandidateItems.slice(0, 20).map((i) => i.id))}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                تحديد الكل
              </button>
              <button
                type="button"
                onClick={() => setGenSelectedIds([])}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-400 hover:bg-slate-800"
              >
                مسح
              </button>
            </div>

            <div className="max-h-64 overflow-y-auto space-y-1.5 rounded-xl border border-slate-800 bg-slate-950 p-2.5">
              {generatorCandidateItems.map((item) => {
                const checked = genSelectedIds.includes(item.id);
                return (
                  <label
                    key={item.id}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition ${
                      checked
                        ? 'border-emerald-500/50 bg-emerald-500/10'
                        : 'border-slate-800/80 bg-slate-900/70 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setGenSelectedIds((prev) => [...prev, item.id]);
                          } else {
                            setGenSelectedIds((prev) => prev.filter((id) => id !== item.id));
                          }
                        }}
                        className="h-4 w-4 accent-emerald-500"
                      />
                      <div className="min-w-0">
                        <div className="truncate font-bold text-white">{item.title}</div>
                        <div className="text-[11px] text-slate-400" dir="ltr">
                          {item.meta}
                        </div>
                      </div>
                    </div>
                    {!item.active && (
                      <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300">
                        مخفي
                      </span>
                    )}
                  </label>
                );
              })}
            </div>

            {plannedDrafts.length > 0 && (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-white">
                    معاينة الدفعة ({newPlannedDrafts.length} زر جديد / {plannedDrafts.length} محدد)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {plannedDrafts.map((d) => (
                    <span
                      key={d.key}
                      className={`rounded-lg border px-2 py-1 text-[11px] font-semibold ${
                        d.alreadyExists
                          ? 'border-slate-700 bg-slate-900 text-slate-500 line-through'
                          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      }`}
                    >
                      {d.label}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={applyingBatch || newPlannedDrafts.length === 0}
              onClick={() => void handleApplyBatchButtons()}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
            >
              <Sparkles className="h-4 w-4" />
              {applyingBatch
                ? 'جاري إضافة الأزرار للبوت...'
                : `تطبيق ${newPlannedDrafts.length} زر مولّد على البوت مباشرة`}
            </button>
          </div>

          {/* Live Telegram Bot API JSON Output */}
          <div className="lg:col-span-6 rounded-2xl border border-slate-800 bg-slate-900 p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-2 text-base font-bold text-white">
                    <Code2 className="h-4 w-4 text-sky-400" />
                    إعدادات أزرار بوت تيليجرام (JSON)
                  </h3>
                  <p className="text-xs text-slate-400">
                    متوافقة مباشرة مع <span className="font-mono text-sky-300" dir="ltr">Telegram Bot API reply_markup</span>.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyJson()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-800"
                  >
                    {copiedJson ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-sky-400" />
                    )}
                    {copiedJson ? 'تم النسخ' : 'نسخ JSON'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400"
                  >
                    <Download className="h-3.5 w-3.5" /> تحميل الملف
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setJsonMode('reply_markup')}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                      jsonMode === 'reply_markup'
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Telegram reply_markup فقط
                  </button>
                  <button
                    type="button"
                    onClick={() => setJsonMode('full_bundle')}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                      jsonMode === 'full_bundle'
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    الحزمة الكاملة (أزرار + خدمات + دول)
                  </button>
                </div>
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={jsonIncludeAdmin}
                    onChange={(e) => setJsonIncludeAdmin(e.target.checked)}
                    className="h-3.5 w-3.5 accent-amber-400"
                  />
                  <span>تضمين زر الإدارة</span>
                </label>
              </div>

              {/* Metrics Strip */}
              <div className="grid grid-cols-3 gap-2 text-center text-[11px]">
                <div className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5">
                  <span className="text-slate-400">الصفوف: </span>
                  <strong className="font-mono text-white">{generatedConfig.metrics.rowCount}</strong>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5">
                  <span className="text-slate-400">أقصى callback: </span>
                  <strong
                    className={`font-mono ${
                      generatedConfig.metrics.maxCallbackBytes > 64
                        ? 'text-rose-400'
                        : 'text-emerald-400'
                    }`}
                    dir="ltr"
                  >
                    {generatedConfig.metrics.maxCallbackBytes}/64B
                  </strong>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5">
                  <span className="text-slate-400">روابط URL: </span>
                  <strong className="font-mono text-sky-400">
                    {generatedConfig.metrics.urlButtonsCount}
                  </strong>
                </div>
              </div>

              <pre
                dir="ltr"
                className="max-h-96 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3.5 font-mono text-[11px] leading-relaxed text-emerald-300"
              >
                {jsonOutputText}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* WORKSPACE 3: INTERACTIVE TELEGRAM SIMULATOR & STRUCTURE TESTER    */}
      {/* ================================================================= */}
      {workspace === 'simulator' && (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Interactive Telegram Phone/Chat Simulator */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-sky-500/20 text-sky-400">
                  <Bot className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">
                    محاكي بوت تيليجرام التفاعلي (@{botUsername})
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    اضغط على أي زر داخل المحاكي لاختبار انتقال القوائم وفحص بيانات الاستدعاء الفعلية.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSimAsAdmin((v) => !v)}
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
                    simAsAdmin
                      ? 'border-amber-400/50 bg-amber-400/15 text-amber-300'
                      : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {simAsAdmin ? 'وضع: مشرف (Admin)' : 'وضع: عميل عادي'}
                </button>
                <button
                  type="button"
                  onClick={() => setSimCallback('main_menu')}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-bold text-sky-300 hover:bg-slate-800"
                >
                  /start الرئيسية
                </button>
              </div>
            </div>

            {/* Simulated Telegram Chat Viewport */}
            <div className="rounded-2xl border border-slate-800 bg-[#0d1622] p-4 space-y-3">
              {/* Screen Metadata Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5 text-[11px]">
                <span className="font-bold text-sky-300">{currentScreen.title}</span>
                <div className="flex items-center gap-2" dir="ltr">
                  <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-slate-300">
                    cb: {currentScreen.callbackData}
                  </span>
                  <span
                    className={`rounded px-2 py-0.5 font-mono font-bold ${
                      currentScreen.callbackBytes > 64
                        ? 'bg-rose-500/20 text-rose-300'
                        : 'bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    {currentScreen.callbackBytes}/64B
                  </span>
                </div>
              </div>

              {/* Animated Dialog Bubble + Keyboard Container */}
              <div
                key={currentScreen.screenId}
                className="space-y-3 telegram-dialog-transition"
              >
                {/* Bot Message Bubble */}
                <div className="rounded-2xl rounded-tr-sm border border-slate-700/70 bg-slate-900/95 p-3.5 space-y-1.5 text-xs text-slate-100 leading-relaxed">
                  {currentScreen.messageLines.map((line, i) => (
                    <p key={i}>{line}</p>
                  ))}
                  {currentScreen.warnings.length > 0 && (
                    <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                      {currentScreen.warnings.map((w, idx) => (
                        <div key={idx}>⚠️ {w}</div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Interactive Telegram Inline Keyboard */}
                <div className="space-y-1.5">
                  {currentScreen.keyboard.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-700 py-6 text-center text-xs text-slate-500">
                      لا توجد أزرار في هذه الشاشة.
                    </div>
                  ) : (
                    currentScreen.keyboard.map((row, rowIdx) => (
                      <div
                        key={rowIdx}
                        className={`grid gap-1.5 ${row.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
                      >
                        {row.map((btn, btnIdx) => (
                          <button
                            key={`${rowIdx}-${btnIdx}-${btn.text}`}
                            type="button"
                            onClick={() => handleSimulatorClick(btn)}
                            className={`telegram-inline-btn flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-center text-xs font-bold active:scale-[0.99] ${getTelegramButtonColorClasses(
                              btn.style
                            )}`}
                          >
                            <span className="truncate">{btn.text}</span>
                            {btn.url && <ExternalLink className="h-3 w-3 shrink-0 opacity-90" />}
                          </button>
                        ))}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* Payload & Navigation Trace Log */}
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
                  <Terminal className="h-3.5 w-3.5 text-sky-400" />
                  سجل أوامر الاختبار (Callback / URL Inspector)
                </span>
                {simLogs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSimLogs([])}
                    className="text-[11px] text-slate-400 hover:text-white"
                  >
                    مسح السجل
                  </button>
                )}
              </div>
              {simLogs.length === 0 ? (
                <p className="text-[11px] text-slate-500">
                  اضغط على أي زر في المحاكي أعلاه أو شغّل الفحص الشامل لرؤية أوامر الاستدعاء ونتائجها هنا.
                </p>
              ) : (
                <div className="max-h-44 overflow-y-auto space-y-1.5">
                  {simLogs.map((log) => (
                    <div
                      key={log.id}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                        log.hasWarning
                          ? 'border-amber-500/30 bg-amber-500/5'
                          : 'border-slate-800 bg-slate-900/70'
                      }`}
                    >
                      <span className="font-semibold text-white">{log.buttonText}</span>
                      <div className="flex items-center gap-2 font-mono" dir="ltr">
                        <span className="text-sky-300">{log.payload}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 ${
                            log.bytes > 64
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {log.bytes}B
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Automated Structure Health Validator */}
          <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-white">
                  {validationReport.status === 'healthy' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : validationReport.status === 'warnings' ? (
                    <AlertTriangle className="h-4 w-4 text-amber-400" />
                  ) : (
                    <ShieldAlert className="h-4 w-4 text-rose-400" />
                  )}
                  فاحص سلامة هيكلة الأزرار
                </h3>
                <p className="text-xs text-slate-400">
                  يتحقق من حد 64 بايت لتيليجرام، صحة الروابط، ووجود الخدمات والأقسام المرتبطة.
                </p>
              </div>
            </div>

            {/* Summary KPI Badges */}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5">
                <div className="font-mono text-lg font-extrabold text-emerald-300">
                  {validationReport.passedCount}
                </div>
                <div className="text-[11px] text-emerald-200/80">زر سليم</div>
              </div>
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5">
                <div className="font-mono text-lg font-extrabold text-amber-300">
                  {validationReport.warningCount}
                </div>
                <div className="text-[11px] text-amber-200/80">تحذير</div>
              </div>
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5">
                <div className="font-mono text-lg font-extrabold text-rose-300">
                  {validationReport.errorCount}
                </div>
                <div className="text-[11px] text-rose-200/80">خطأ</div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleRunFullSweep}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300"
            >
              <Send className="h-3.5 w-3.5" />
              تشغيل اختبار شامل لجميع الأزرار النشطة ({validationReport.totalActive})
            </button>

            {sweepReport && (
              <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
                آخر فحص ({sweepReport.ranAt}): تم اختبار{' '}
                <strong>{sweepReport.tested}</strong> زر —{' '}
                <span className="text-emerald-300 font-bold">{sweepReport.passed} سليم</span>
                {sweepReport.issues > 0 && (
                  <span className="text-amber-300 font-bold"> • {sweepReport.issues} تنبيه</span>
                )}
              </div>
            )}

            {validationReport.globalIssues.map((issue, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                ❌ {issue.message}
              </div>
            ))}

            {/* Per-Button Diagnostics */}
            <div className="max-h-80 overflow-y-auto space-y-2 pl-1">
              {validationReport.checks.map((check) => (
                <div
                  key={check.buttonId}
                  className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                    !check.isActive
                      ? 'border-slate-800 bg-slate-950/50 opacity-60'
                      : check.status === 'error'
                      ? 'border-rose-500/40 bg-rose-950/20'
                      : check.status === 'warning'
                      ? 'border-amber-500/40 bg-amber-950/15'
                      : 'border-slate-800 bg-slate-950'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white truncate">{check.label}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          check.status === 'error'
                            ? 'bg-rose-500/20 text-rose-300'
                            : check.status === 'warning'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-emerald-500/15 text-emerald-300'
                        }`}
                      >
                        {check.status === 'error'
                          ? 'خطأ'
                          : check.status === 'warning'
                          ? 'تحذير'
                          : 'سليم'}
                      </span>
                      {check.isActive && check.targetType !== 'url' && (
                        <button
                          type="button"
                          onClick={() => setSimCallback(check.resolvedPayload)}
                          className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-sky-300 hover:bg-slate-700"
                        >
                          جرّب
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono" dir="ltr">
                    <span className="truncate">{check.resolvedPayload}</span>
                    {check.targetType !== 'url' && <span>{check.callbackBytes}/64B</span>}
                  </div>
                  {check.issues.length > 0 && (
                    <div className="space-y-1 pt-1">
                      {check.issues.map((iss, idx) => (
                        <div
                          key={idx}
                          className={`text-[11px] ${
                            iss.level === 'error' ? 'text-rose-300' : 'text-amber-300'
                          }`}
                        >
                          • {iss.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
