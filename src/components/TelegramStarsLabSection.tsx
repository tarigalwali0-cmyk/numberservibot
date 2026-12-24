import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Star,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { api } from '../api';
import type { NotifyFn } from '../utils/toastQueue';

interface Props {
  onNotify: NotifyFn;
  onRefreshOverview?: () => Promise<void>;
}

type StarsDiagnostics = Awaited<ReturnType<typeof api.getStarsDiagnostics>>;
type RecipientCheckResult = Awaited<ReturnType<typeof api.checkStarsRecipient>>;
type TestOrderResult = Awaited<ReturnType<typeof api.runStarsTestOrder>>;
type OrderStatusResult = Awaited<ReturnType<typeof api.checkStarsExternalOrderStatus>>;
type PreviewScenario =
  | 'stars_menu'
  | 'stars_confirm'
  | 'stars_delivered'
  | 'stars_failed'
  | 'xtr_invoice'
  | 'xtr_paid';
type PreviewResult = Awaited<ReturnType<typeof api.previewStarsBotResponses>>;

const CHECKLIST_STORAGE_KEY = 'stars_lab_checklist_v1';
const PACKAGE_OPTIONS = [50, 100, 250, 500, 1000];

const VERIFICATION_STEPS: Array<{
  id: string;
  title: string;
  detail: string;
  hint: string;
  link?: { label: string; href: string };
}> = [
  {
    id: 'sandbox_key',
    title: 'استخراج مفتاح الاختبار أو الإنتاج من مزوّد النجوم',
    detail:
      'ابدأ بمفتاح تجريبي (sk_test_) من KRAB.GG لتجربة ربط الطلبات والردود دون خصم أي رصيد، ثم استبدله بمفتاح مباشر (sk_live_) عند الجاهزية.',
    hint: 'لا تُدخل المفتاح داخل واجهة لوحة التحكم؛ أضفه في متغيرات البيئة فقط.',
    link: { label: 'توثيق KRAB.GG', href: 'https://krab.gg/en/developers/reference' },
  },
  {
    id: 'fund_supplier',
    title: 'شحن رصيد صغير في محفظة المزوّد ($2 إلى $5)',
    detail:
      'لتجربة وصول نجوم حقيقية إلى حساب تيليجرام، اشحن مبلغاً صغيراً بعملة USDT على شبكة TON داخل حسابك لدى KRAB.GG أو Gramix.',
    hint: 'تكلفة باقة 50 نجمة تقل عادةً عن دولار واحد وهي الأنسب لأول اختبار حي.',
    link: { label: 'Gramix Resellers API', href: 'https://gramix.io/resellers/api' },
  },
  {
    id: 'set_env',
    title: 'ضبط متغيرات البيئة واختيار المزوّد الفعّال',
    detail:
      'أضف KRAB_API_KEY أو GRAMIX_API_KEY في إعدادات التشغيل (Secrets / Environment)، ثم اختر وضع التسليم المفضل أدناه أو عبر STARS_FULFILLMENT_PROVIDER.',
    hint: 'اضغط "تحديث البيانات" في الأعلى للتأكد من ظهور الرصيد والحالة الحية.',
  },
  {
    id: 'send_test_50',
    title: 'إرسال طلب اختباري لباقة 50 نجمة إلى حسابك الشخصي',
    detail:
      'استخدم قسم "التحقق من المعرف واختبار الوصول" أدناه لفحص المعرف أولاً ثم تنفيذ الطلب ومراقبة رقم الطلب الخارجي وزمن الاستجابة.',
    hint: 'يمكنك أيضاً تجربة الشراء الفعلي من داخل بوت تيليجرام نفسه بعد شحن رصيدك.',
  },
  {
    id: 'confirm_telegram',
    title: 'التأكد من وصول النجوم وتجربة إيداع XTR',
    detail:
      'افتح تطبيق تيليجرام ثم الإعدادات ← نجومي (My Stars) للتحقق من زيادة الرصيد مباشرة، وجرّب إرسال معاينة الردود لحسابك وتنفيذ شحن XTR.',
    hint: 'العميل لا يرى أبداً اسم المزوّد الداخلي؛ تظهر له رسائل متجرك فقط.',
    link: { label: 'Fragment Stars (بديل يدوي)', href: 'https://fragment.com/stars' },
  },
];

const SCENARIOS: Array<{ id: PreviewScenario; label: string; group: 'store' | 'xtr' }> = [
  { id: 'stars_menu', label: 'قائمة الباقات', group: 'store' },
  { id: 'stars_confirm', label: 'تأكيد الشراء', group: 'store' },
  { id: 'stars_delivered', label: 'نجاح التسليم', group: 'store' },
  { id: 'stars_failed', label: 'تعثر التسليم', group: 'store' },
  { id: 'xtr_invoice', label: 'فاتورة شحن XTR', group: 'xtr' },
  { id: 'xtr_paid', label: 'اكتمال شحن XTR', group: 'xtr' },
];

const SUPPLIER_LABELS: Record<'auto' | 'krab' | 'gramix' | 'manual', string> = {
  auto: 'تلقائي (KRAB ثم Gramix ثم يدوي)',
  krab: 'KRAB.GG',
  gramix: 'Gramix.io',
  manual: 'يدوي عبر Fragment',
};

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ar-EG', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatOrderStatus(status: string): { label: string; className: string } {
  const s = status.toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'delivered') {
    return { label: 'مكتمل', className: 'text-emerald-300' };
  }
  if (s === 'cancelled' || s === 'canceled' || s === 'refunded' || s === 'failed') {
    return { label: 'فشل / مسترد', className: 'text-rose-300' };
  }
  return { label: 'قيد التنفيذ', className: 'text-amber-300' };
}

function telegramButtonClass(style: 'primary' | 'success' | 'danger'): string {
  if (style === 'success') {
    return 'bg-[#1c5942] hover:bg-[#226b50] text-emerald-50 border border-emerald-700/40';
  }
  if (style === 'danger') {
    return 'bg-[#642833] hover:bg-[#76303d] text-rose-50 border border-rose-700/40';
  }
  return 'bg-[#2b5278] hover:bg-[#33608d] text-sky-50 border border-sky-600/30';
}

function TelegramBubblePreview({
  title,
  subtitle,
  text,
  buttons,
}: {
  title: string;
  subtitle: string;
  text: string;
  buttons: Array<Array<{ text: string; style: 'primary' | 'success' | 'danger' }>>;
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-[#0e1621] p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
        <div>
          <h4 className="text-sm font-semibold text-slate-100">{title}</h4>
          <p className="text-xs text-slate-400">{subtitle}</p>
        </div>
        <span className="text-[11px] text-slate-400 font-mono">Telegram</span>
      </div>

      <div className="max-w-full rounded-2xl rounded-tr-sm bg-[#182533] border border-[#243447] px-3.5 py-3 text-slate-100 text-[13px] leading-relaxed whitespace-pre-wrap">
        {text}
        <div className="mt-2 flex items-center justify-end gap-1 text-[11px] text-slate-400 tabular-nums">
          <span>14:32</span>
          <Check className="w-3.5 h-3.5 text-sky-400" />
        </div>
      </div>

      {buttons.length > 0 && (
        <div className="space-y-1.5">
          {buttons.map((row, rowIdx) => (
            <div
              key={rowIdx}
              className="grid gap-1.5"
              style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}
            >
              {row.map((btn, btnIdx) => (
                <div
                  key={btnIdx}
                  className={`rounded-lg px-2.5 py-2 text-center text-xs font-medium transition-colors truncate ${telegramButtonClass(
                    btn.style
                  )}`}
                >
                  {btn.text}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function TelegramStarsLabSection({ onNotify, onRefreshOverview }: Props) {
  const [diagnostics, setDiagnostics] = useState<StarsDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem(CHECKLIST_STORAGE_KEY);
      return saved ? (JSON.parse(saved) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  const [savingSupplier, setSavingSupplier] = useState(false);

  // Interactive test form state
  const [username, setUsername] = useState('@');
  const [starsCount, setStarsCount] = useState<number>(50);
  const [testSupplier, setTestSupplier] = useState<'krab' | 'gramix'>('krab');
  const [confirmLiveSpend, setConfirmLiveSpend] = useState(false);
  const [checkingRecipient, setCheckingRecipient] = useState(false);
  const [recipientResult, setRecipientResult] = useState<RecipientCheckResult | null>(null);
  const [runningTest, setRunningTest] = useState(false);
  const [testResult, setTestResult] = useState<TestOrderResult | null>(null);
  const [pollingStatusId, setPollingStatusId] = useState<string | null>(null);
  const [polledStatuses, setPolledStatuses] = useState<Record<string, OrderStatusResult>>({});

  // Bot preview state
  const [activeScenario, setActiveScenario] = useState<PreviewScenario>('stars_menu');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [sendingPreview, setSendingPreview] = useState(false);
  const [previewData, setPreviewData] = useState<PreviewResult | null>(null);

  const loadDiagnostics = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const data = await api.getStarsDiagnostics();
      setDiagnostics(data);
      if (data.activeSupplier === 'gramix' || data.activeSupplier === 'krab') {
        setTestSupplier(data.activeSupplier);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات تشخيص نجوم تيليجرام.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const loadPreview = useCallback(
    async (scenario: PreviewScenario, sendToAdminTelegram = false) => {
      if (sendToAdminTelegram) setSendingPreview(true);
      else setPreviewLoading(true);
      try {
        const res = await api.previewStarsBotResponses({
          scenario,
          username: username.trim().length > 1 ? username.trim() : '@ahmed_store',
          stars: starsCount,
          sendToAdminTelegram,
        });
        setPreviewData(res);
        if (sendToAdminTelegram) {
          if (res.sentToTelegram) {
            onNotify('تم إرسال رسالة المعاينة إلى حساب المشرف في تيليجرام.', 'success');
          } else {
            onNotify(res.sendError || 'تعذر إرسال المعاينة إلى تيليجرام.', 'error');
          }
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'فشل توليد معاينة الرد.', 'error');
      } finally {
        setPreviewLoading(false);
        setSendingPreview(false);
      }
    },
    [username, starsCount, onNotify]
  );

  useEffect(() => {
    void loadDiagnostics(false);
  }, [loadDiagnostics]);

  useEffect(() => {
    void loadPreview(activeScenario, false);
    // Load initial preview when scenario changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeScenario]);

  const toggleStep = (id: string) => {
    setCheckedSteps((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota issues
      }
      return next;
    });
  };

  const completedStepsCount = useMemo(
    () => VERIFICATION_STEPS.filter((s) => checkedSteps[s.id]).length,
    [checkedSteps]
  );

  const handleSupplierPreferenceChange = async (
    nextMode: 'auto' | 'krab' | 'gramix' | 'manual'
  ) => {
    setSavingSupplier(true);
    try {
      await api.updateSettings({ stars_supplier_provider: nextMode });
      onNotify(`تم حفظ وضع التسليم: ${SUPPLIER_LABELS[nextMode]}`, 'success');
      await loadDiagnostics(true);
      if (onRefreshOverview) await onRefreshOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تحديث وضع التسليم.', 'error');
    } finally {
      setSavingSupplier(false);
    }
  };

  const selectedSupplierConfigured =
    testSupplier === 'krab' ? Boolean(diagnostics?.krab.configured) : Boolean(diagnostics?.gramix.configured);
  const selectedSupplierIsTestMode =
    testSupplier === 'krab' ? Boolean(diagnostics?.krab.testMode) : false;

  const handleCheckRecipient = async () => {
    if (!username.trim() || username.trim() === '@') {
      onNotify('أدخل معرف تيليجرام صحيحاً مثل @username.', 'error');
      return;
    }
    setCheckingRecipient(true);
    setRecipientResult(null);
    try {
      const res = await api.checkStarsRecipient({ username: username.trim(), stars: starsCount });
      setRecipientResult(res);
      if (res.accountValid === true) {
        onNotify('تم التحقق من المعرف وهو جاهز لاستلام النجوم.', 'success');
      } else if (res.accountValid === false) {
        onNotify(res.note || 'المعرف غير صالح لاستلام النجوم.', 'error');
      } else {
        onNotify(res.note || 'صيغة المعرف صحيحة محلياً.', 'info');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر فحص المعرف.', 'error');
    } finally {
      setCheckingRecipient(false);
    }
  };

  const handleRunTestOrder = async () => {
    if (!username.trim() || username.trim() === '@') {
      onNotify('أدخل معرف المستلم قبل تنفيذ طلب الاختبار.', 'error');
      return;
    }
    if (!selectedSupplierConfigured) {
      onNotify(
        testSupplier === 'krab'
          ? 'مفتاح KRAB_API_KEY غير مضبوط في متغيرات البيئة.'
          : 'مفتاح GRAMIX_API_KEY غير مضبوط في متغيرات البيئة.',
        'error'
      );
      return;
    }
    if (!selectedSupplierIsTestMode && !confirmLiveSpend) {
      onNotify('يجب تفعيل خيار تأكيد الخصم من رصيد المزوّد قبل الاختبار الحي.', 'error');
      return;
    }

    setRunningTest(true);
    setTestResult(null);
    try {
      const res = await api.runStarsTestOrder({
        username: username.trim(),
        stars: starsCount,
        supplier: testSupplier,
        confirmLiveSpend: selectedSupplierIsTestMode ? true : confirmLiveSpend,
      });
      setTestResult(res);
      if (res.ok) {
        onNotify(
          res.testMode
            ? 'تم تنفيذ الطلب التجريبي بنجاح (بدون خصم حقيقي).'
            : 'تم إرسال طلب النجوم الحقيقي للمزوّد.',
          'success'
        );
        await loadDiagnostics(true);
      } else {
        onNotify(res.error || 'فشل تنفيذ طلب الاختبار.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تنفيذ طلب الاختبار.', 'error');
    } finally {
      setRunningTest(false);
    }
  };

  const handlePollOrderStatus = async (orderId: string, supplier: 'krab' | 'gramix') => {
    setPollingStatusId(orderId);
    try {
      const res = await api.checkStarsExternalOrderStatus({ orderId, supplier });
      setPolledStatuses((prev) => ({ ...prev, [orderId]: res }));
      if (res.ok) {
        onNotify(`حالة الطلب ${orderId}: ${formatOrderStatus(res.status ?? '').label}`, 'info');
      } else {
        onNotify(res.error || 'تعذر فحص حالة الطلب.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر فحص حالة الطلب.', 'error');
    } finally {
      setPollingStatusId(null);
    }
  };

  const activeSupplierHeadline = useMemo(() => {
    if (!diagnostics) return '—';
    if (diagnostics.activeSupplier === 'krab') {
      if (diagnostics.krab.keyValid === false) return 'KRAB.GG (مفتاح غير صالح)';
      return diagnostics.krab.testMode ? 'KRAB.GG (اختباري)' : 'KRAB.GG (مباشر)';
    }
    if (diagnostics.activeSupplier === 'gramix') return 'Gramix.io (مباشر)';
    return 'يدوي عبر Fragment';
  }, [diagnostics]);

  const activeBalanceDisplay = useMemo(() => {
    if (!diagnostics) return '—';
    if (diagnostics.krab.balance) {
      return `${diagnostics.krab.balance.balance.toFixed(2)} ${diagnostics.krab.balance.currency}`;
    }
    if (diagnostics.gramix.balance) {
      return `${diagnostics.gramix.balance.usdt} USDT`;
    }
    if (diagnostics.krab.configured && diagnostics.krab.keyValid === false) {
      return 'مرفوض (Invalid Key)';
    }
    if (diagnostics.krab.configured && diagnostics.krab.testMode) {
      return diagnostics.krab.quote50
        ? `50 ⭐ = ${diagnostics.krab.quote50.price} ${diagnostics.krab.quote50.currency}`
        : 'وضع اختباري (sk_test_)';
    }
    return 'غير مرتبط';
  }, [diagnostics]);

  if (loading && !diagnostics) {
    return (
      <div className="space-y-4">
        <div className="h-24 rounded-xl border border-slate-800 bg-slate-900/50 animate-pulse" />
        <div className="h-64 rounded-xl border border-slate-800 bg-slate-900/50 animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header action bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-slate-300">
            تحقق من اتصال المزوّدين، أرسل طلب اختبار حقيقي أو تجريبي لنجوم تيليجرام، وعاين ردود البوت الفورية.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadDiagnostics(true)}
          disabled={refreshing}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          تحديث البيانات
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-sm text-rose-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {diagnostics?.krab.configured && diagnostics.krab.keyValid === false && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
          <div className="space-y-1">
            <p className="font-semibold text-rose-100">
              مفتاح KRAB_API_KEY الحالي مرفوض من المزوّد ({diagnostics.krab.error || 'Invalid API key.'})
            </p>
            <p className="text-rose-200/90 leading-relaxed">
              لن يتم تسليم أي نجوم عبر KRAB.GG حتى تستبدل قيمة <code className="font-mono">KRAB_API_KEY</code> في إعدادات
              الأسرار / متغيرات البيئة (Secrets) بمفتاح الإنتاج الصحيح (<code className="font-mono">sk_live_...</code>) ثم
              إعادة تحميل/نشر التطبيق.
            </p>
          </div>
        </div>
      )}

      {diagnostics?.krab.configured &&
        diagnostics.krab.testMode &&
        diagnostics.krab.keyValid !== false && (
          <div className="rounded-xl border border-amber-500/35 bg-amber-950/25 px-4 py-3 text-xs text-amber-200 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <div className="space-y-1">
              <p className="font-semibold text-amber-100">
                أنت تعمل حالياً بمفتاح اختباري (sk_test_) — لا يتم إرسال نجوم حقيقية
              </p>
              <p className="text-amber-200/90 leading-relaxed">
                للتسليم الفعلي لنجوم تيليجرام، استخرج مفتاح الإنتاج (<code className="font-mono">sk_live_...</code>) من
                <code className="font-mono mx-1">@apistarsbot</code> وأضفه في Secrets باسم
                <code className="font-mono mx-1">KRAB_API_KEY</code> ثم أعد تشغيل المعاينة.
              </p>
            </div>
          </div>
        )}

      {/* Top flat summary strip */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 lg:divide-x lg:divide-x-reverse divide-slate-800">
          <div className="p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <ShieldCheck className="w-4 h-4 text-sky-400 shrink-0" />
              <span>وضع التسليم النشط</span>
            </div>
            <div className="mt-2 text-base font-semibold text-slate-100">{activeSupplierHeadline}</div>
            <p className="mt-1 text-xs text-slate-400">
              {diagnostics?.bot.tokenConfigured ? 'رمز البوت مضبوط' : 'رمز البوت غير مضبوط'}
            </p>
          </div>

          <div className="p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Wallet className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>رصيد المزوّد</span>
            </div>
            <div
              className={`mt-2 text-base font-semibold tabular-nums ${
                diagnostics?.krab.configured && diagnostics.krab.keyValid === false
                  ? 'text-rose-300'
                  : 'text-slate-100'
              }`}
            >
              {activeBalanceDisplay}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {diagnostics?.krab.error ||
                diagnostics?.gramix.error ||
                (diagnostics?.krab.configured && diagnostics.krab.testMode
                  ? 'تسعير اختباري حي (لا يُقرأ الرصيد في sk_test_)'
                  : 'جاهز للاستعلام المباشر')}
            </p>
          </div>

          <div className="p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Star className="w-4 h-4 text-amber-400 shrink-0" />
              <span>شحن المحفظة بالنجوم (XTR)</span>
            </div>
            <div className="mt-2 text-base font-semibold text-slate-100 tabular-nums">
              {diagnostics ? `100 ⭐ = $${diagnostics.xtrTopup.preview100.toFixed(2)}` : '—'}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {diagnostics?.xtrTopup.enabled ? 'مفعّل داخل البوت' : 'متوقف حالياً'}
            </p>
          </div>

          <div className="p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Clock className="w-4 h-4 text-slate-400 shrink-0" />
              <span>طلبات النجوم المسجلة</span>
            </div>
            <div className="mt-2 text-base font-semibold text-slate-100 tabular-nums">
              {diagnostics?.recentOrders.length ?? 0}
            </div>
            <p className="mt-1 text-xs text-slate-400 tabular-nums">
              {diagnostics?.packages.filter((p) => p.isActive).length ?? 0} باقة مفعّلة للبيع
            </p>
          </div>
        </div>
      </div>

      {/* Section 1: Interactive Step-by-Step Guide */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              الدليل التفاعلي للتحقق من وصول النجوم الحقيقية
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              تُحفظ علامات الإنجاز في متصفحك تلقائياً لمساعدتك على متابعة التجهيز خطوة بخطوة.
            </p>
          </div>
          <span className="text-sm font-medium text-sky-300 tabular-nums whitespace-nowrap shrink-0">
            تم إنجاز {completedStepsCount} من {VERIFICATION_STEPS.length}
          </span>
        </div>

        {/* Supplier selector */}
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-slate-200">المزوّد المفضّل لتسليم النجوم</p>
            <p className="text-xs text-slate-400 mt-0.5">
              يُطبّق فوراً على طلبات العملاء الجديدة مع بقاء زر الصيانة فعّالاً.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(['auto', 'krab', 'gramix', 'manual'] as const).map((mode) => {
              const active = diagnostics?.preferredSupplier === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  disabled={savingSupplier}
                  onClick={() => void handleSupplierPreferenceChange(mode)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer border ${
                    active
                      ? 'border-sky-500 bg-sky-500/15 text-sky-200'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {mode === 'auto'
                    ? 'تلقائي'
                    : mode === 'krab'
                    ? 'KRAB.GG'
                    : mode === 'gramix'
                    ? 'Gramix'
                    : 'يدوي'}
                </button>
              );
            })}
          </div>
        </div>

        {/* Checklist */}
        <div className="divide-y divide-slate-800/80">
          {VERIFICATION_STEPS.map((step, index) => {
            const done = Boolean(checkedSteps[step.id]);
            return (
              <div key={step.id} className="py-3.5 flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => toggleStep(step.id)}
                  aria-label={`تحديد الخطوة ${index + 1}`}
                  className={`mt-0.5 w-6 h-6 rounded-md border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                    done
                      ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                      : 'border-slate-600 bg-slate-950 text-slate-400 hover:border-slate-400'
                  }`}
                >
                  {done ? <Check className="w-3.5 h-3.5" /> : <span className="text-[11px] tabular-nums">{index + 1}</span>}
                </button>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4
                      className={`text-sm font-medium ${
                        done ? 'text-slate-400 line-through' : 'text-slate-100'
                      }`}
                    >
                      {step.title}
                    </h4>
                    {step.link && (
                      <a
                        href={step.link.href}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300 whitespace-nowrap shrink-0"
                      >
                        {step.link.label}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">{step.detail}</p>
                  <p className="text-xs text-slate-500">{step.hint}</p>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 2: Interactive Recipient Check & Real/Sandbox Delivery Test */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-5">
        <div className="border-b border-slate-800 pb-4">
          <h3 className="text-base font-semibold text-slate-100">
            التحقق من المعرف واختبار الوصول الحقيقي
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            افحص صلاحية الحساب وسعر الجملة أولاً، ثم نفّذ طلباً اختبارياً عبر KRAB.GG أو Gramix وتابع حالته مباشرة.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300" htmlFor="stars-test-username">
              معرف المستلم في تيليجرام
            </label>
            <input
              id="stars-test-username"
              type="text"
              dir="ltr"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="@username"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300" htmlFor="stars-test-qty">
              عدد النجوم (الباقة)
            </label>
            <select
              id="stars-test-qty"
              value={starsCount}
              onChange={(e) => setStarsCount(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none tabular-nums"
            >
              {PACKAGE_OPTIONS.map((qty) => (
                <option key={qty} value={qty}>
                  {qty.toLocaleString('en-US')} ⭐
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300" htmlFor="stars-test-supplier">
              مزوّد الاختبار
            </label>
            <select
              id="stars-test-supplier"
              value={testSupplier}
              onChange={(e) => {
                setTestSupplier(e.target.value === 'gramix' ? 'gramix' : 'krab');
                setConfirmLiveSpend(false);
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              <option value="krab">
                KRAB.GG {diagnostics?.krab.configured ? (diagnostics.krab.testMode ? '(وضع اختباري)' : '(وضع مباشر)') : '(غير مضبوط)'}
              </option>
              <option value="gramix">
                Gramix.io {diagnostics?.gramix.configured ? '(وضع مباشر)' : '(غير مضبوط)'}
              </option>
            </select>
          </div>
        </div>

        {/* Live spend confirmation gate */}
        {!selectedSupplierIsTestMode && (
          <label className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-950/20 px-3.5 py-2.5 text-xs text-amber-200 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmLiveSpend}
              onChange={(e) => setConfirmLiveSpend(e.target.checked)}
              className="mt-0.5 rounded border-amber-500/50 bg-slate-950 text-amber-500 focus:ring-amber-500"
            />
            <span>
              أؤكد خصم تكلفة الاختبار الحقيقي ({starsCount.toLocaleString('en-US')} نجمة) من رصيد{' '}
              {testSupplier === 'krab' ? 'KRAB.GG' : 'Gramix.io'} وإرسالها مباشرة إلى المعرف المحدد.
            </span>
          </label>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleCheckRecipient()}
            disabled={checkingRecipient}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <UserCheck className="w-4 h-4 text-sky-400" />
            {checkingRecipient ? 'جاري الفحص...' : 'تحقق من المعرف وتسعير الجملة'}
          </button>

          <button
            type="button"
            onClick={() => void handleRunTestOrder()}
            disabled={
              runningTest ||
              !selectedSupplierConfigured ||
              (testSupplier === 'krab' && diagnostics?.krab.keyValid === false) ||
              (!selectedSupplierIsTestMode && !confirmLiveSpend)
            }
            className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Sparkles className="w-4 h-4" />
            {runningTest
              ? 'جاري إرسال الطلب...'
              : selectedSupplierIsTestMode
              ? 'تنفيذ طلب اختباري (Sandbox)'
              : 'تنفيذ طلب الاختبار الحقيقي'}
          </button>

          {!selectedSupplierConfigured && (
            <span className="text-xs text-amber-300">
              أضف {testSupplier === 'krab' ? 'KRAB_API_KEY' : 'GRAMIX_API_KEY'} في متغيرات البيئة لتفعيل التنفيذ.
            </span>
          )}
          {selectedSupplierConfigured &&
            testSupplier === 'krab' &&
            diagnostics?.krab.keyValid === false && (
              <span className="text-xs text-rose-300">
                المفتاح الحالي غير صالح لدى KRAB.GG — استبدله بمفتاح sk_live_ صالح في Secrets.
              </span>
            )}
        </div>

        {/* Recipient check result */}
        {recipientResult && (
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
              <CheckCircle2
                className={`w-4 h-4 ${
                  recipientResult.accountValid === false ? 'text-rose-400' : 'text-emerald-400'
                }`}
              />
              <span>نتيجة فحص المعرف: {recipientResult.display ?? username}</span>
            </div>
            <p className="text-xs text-slate-300">{recipientResult.note}</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 text-xs tabular-nums">
              <div>
                <span className="text-slate-400 block">الاسم الظاهر</span>
                <span className="text-slate-100 font-medium">{recipientResult.accountName || '—'}</span>
              </div>
              <div>
                <span className="text-slate-400 block">سعر الجملة</span>
                <span className="text-slate-100 font-medium">
                  {recipientResult.wholesalePrice !== null && recipientResult.wholesalePrice !== undefined
                    ? `${recipientResult.wholesalePrice} ${recipientResult.wholesaleCurrency ?? 'USDT'}`
                    : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">سعر متجرك</span>
                <span className="text-slate-100 font-medium">
                  {recipientResult.storePrice !== null && recipientResult.storePrice !== undefined
                    ? `$${recipientResult.storePrice.toFixed(2)}`
                    : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">الربح التقديري</span>
                <span
                  className={`font-medium ${
                    (recipientResult.estimatedProfit ?? 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {recipientResult.estimatedProfit !== null && recipientResult.estimatedProfit !== undefined
                    ? `$${recipientResult.estimatedProfit.toFixed(3)}`
                    : '—'}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Test order execution result */}
        {testResult && (
          <div
            className={`rounded-lg border p-4 space-y-2.5 ${
              testResult.ok
                ? 'border-emerald-500/30 bg-emerald-950/20'
                : 'border-rose-500/30 bg-rose-950/20'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium text-slate-100">
                {testResult.ok ? 'تم إرسال طلب الاختبار بنجاح' : 'فشل طلب الاختبار'}
              </div>
              {testResult.latencyMs !== undefined && (
                <span className="text-xs text-slate-300 tabular-nums">
                  زمن الاستجابة: {testResult.latencyMs} ms
                </span>
              )}
            </div>
            {testResult.ok ? (
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-4 tabular-nums text-slate-200">
                  <span>
                    المعرف الخارجي: <strong dir="ltr">{testResult.orderId}</strong>
                  </span>
                  <span>
                    الحالة:{' '}
                    <strong className={formatOrderStatus(testResult.status ?? '').className}>
                      {formatOrderStatus(testResult.status ?? '').label}
                    </strong>
                    {testResult.rawStatus ? ` (${testResult.rawStatus})` : ''}
                  </span>
                  {testResult.price !== null && testResult.price !== undefined && (
                    <span>التكلفة: {testResult.price}</span>
                  )}
                </div>
                {testResult.orderId && testResult.supplier && (
                  <button
                    type="button"
                    disabled={pollingStatusId === testResult.orderId}
                    onClick={() => void handlePollOrderStatus(testResult.orderId!, testResult.supplier!)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        pollingStatusId === testResult.orderId ? 'animate-spin' : ''
                      }`}
                    />
                    فحص حالة الطلب
                  </button>
                )}
              </div>
            ) : (
              <p className="text-xs text-rose-200">{testResult.error}</p>
            )}
            {testResult.orderId && polledStatuses[testResult.orderId] && (
              <p className="text-xs text-slate-300 tabular-nums">
                آخر تحديث من المزوّد:{' '}
                {polledStatuses[testResult.orderId].ok
                  ? `${formatOrderStatus(polledStatuses[testResult.orderId].status ?? '').label} (${
                      polledStatuses[testResult.orderId].rawStatus ?? ''
                    })`
                  : polledStatuses[testResult.orderId].error}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Section 3: Instant Bot Response Previewer */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              معاينة الردود الفورية للبوت
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              استعرض نص وأزرار الرسائل كما تصل للعميل وللمشرف في جميع سيناريوهات النجوم وشحن XTR.
            </p>
          </div>
          <button
            type="button"
            disabled={sendingPreview || !diagnostics?.bot.tokenConfigured}
            onClick={() => void loadPreview(activeScenario, true)}
            className="inline-flex items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {sendingPreview ? 'جاري الإرسال...' : 'إرسال المعاينة إلى حسابي في تيليجرام'}
          </button>
        </div>

        {/* Scenario buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {SCENARIOS.map((sc) => {
            const active = activeScenario === sc.id;
            return (
              <button
                key={sc.id}
                type="button"
                onClick={() => setActiveScenario(sc.id)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-sky-500 bg-sky-600 text-white'
                    : 'border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {sc.label}
              </button>
            );
          })}
        </div>

        {previewLoading && !previewData ? (
          <div className="h-56 rounded-xl border border-slate-800 bg-slate-950/50 animate-pulse" />
        ) : previewData ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <TelegramBubblePreview
              title="ما يراه العميل"
              subtitle="بدون أي ذكر لاسم المزوّد الداخلي"
              text={previewData.customer.text}
              buttons={previewData.customer.buttons}
            />
            <TelegramBubblePreview
              title="ما يراه المشرف"
              subtitle="يتضمن تفاصيل الطلب وأزرار التحكم السريع"
              text={previewData.admin.text}
              buttons={previewData.admin.buttons}
            />
          </div>
        ) : null}
      </section>

      {/* Section 4: Recent Stars Orders Table */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-slate-100">آخر طلبات نجوم تيليجرام</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              متابعة أحدث عمليات النجوم وحالة تسليمها لدى المزوّد.
            </p>
          </div>
        </div>

        {!diagnostics || diagnostics.recentOrders.length === 0 ? (
          <div className="px-5 py-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-slate-300">لا توجد طلبات نجوم مسجلة حتى الآن</p>
            <p className="text-xs text-slate-500">
              عند إرسال أول طلب عبر البوت ستظهر تفاصيله وحالته المباشرة هنا.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3 font-medium">رقم الطلب</th>
                  <th className="px-4 py-3 font-medium">المستلم</th>
                  <th className="px-4 py-3 font-medium">الباقة</th>
                  <th className="px-4 py-3 font-medium">السعر</th>
                  <th className="px-4 py-3 font-medium">المزوّد</th>
                  <th className="px-4 py-3 font-medium">المرجع الخارجي</th>
                  <th className="px-4 py-3 font-medium">الحالة</th>
                  <th className="px-4 py-3 font-medium">التاريخ</th>
                  <th className="px-4 py-3 font-medium">فحص</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 tabular-nums">
                {diagnostics.recentOrders.map((order) => {
                  const statusMeta = formatOrderStatus(order.status);
                  const canPoll =
                    Boolean(order.externalOrderId) &&
                    (order.providerId === 'krab' || order.providerId === 'gramix');
                  const polled = order.externalOrderId ? polledStatuses[order.externalOrderId] : undefined;
                  return (
                    <tr key={order.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3 font-medium text-slate-100">#{order.id}</td>
                      <td className="px-4 py-3 text-slate-200" dir="ltr">
                        {order.targetLink}
                      </td>
                      <td className="px-4 py-3 text-slate-300">{order.serviceName}</td>
                      <td className="px-4 py-3 text-slate-200">${order.cost.toFixed(2)}</td>
                      <td className="px-4 py-3 text-slate-400">
                        {order.providerId === 'krab'
                          ? 'KRAB.GG'
                          : order.providerId === 'gramix'
                          ? 'Gramix'
                          : 'يدوي'}
                      </td>
                      <td className="px-4 py-3 text-slate-400 font-mono" dir="ltr">
                        {order.externalOrderId || '—'}
                      </td>
                      <td className={`px-4 py-3 font-medium ${statusMeta.className}`}>
                        {polled?.ok && polled.status
                          ? formatOrderStatus(polled.status).label
                          : statusMeta.label}
                      </td>
                      <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                        {formatDate(order.createdAt)}
                      </td>
                      <td className="px-4 py-3">
                        {canPoll ? (
                          <button
                            type="button"
                            disabled={pollingStatusId === order.externalOrderId}
                            onClick={() =>
                              void handlePollOrderStatus(
                                order.externalOrderId!,
                                order.providerId as 'krab' | 'gramix'
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3 h-3 ${
                                pollingStatusId === order.externalOrderId ? 'animate-spin' : ''
                              }`}
                            />
                            تحديث
                          </button>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
