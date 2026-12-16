import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  FolderPlus,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  Save,
  Smartphone,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { formatUsdPrice, roundUsdPrecision } from '../../shared/currencies';
import { api } from '../api';
import type {
  BotButtonRowWidth,
  BotCommandRecord,
  BotFlowTestResult,
  BotMenuButtonRecord,
  CategoryRecord,
  ProviderDirectoryItem,
  ServiceApiType,
  ServiceRecord,
} from '../types';
import type { NotifyFn } from '../utils/toastQueue';
import BotCommandsManager from './BotCommandsManager';
import MultiProviderCatalogView from './MultiProviderCatalogView';

interface Props {
  adminUserId: number;
  adminBalance: number;
  commands: BotCommandRecord[];
  botButtons: BotMenuButtonRecord[];
  categories: CategoryRecord[];
  services: ServiceRecord[];
  providers: ProviderDirectoryItem[];
  onRefresh: () => Promise<void>;
  onNotify: NotifyFn;
}

type WizardStep = 1 | 2 | 3 | 4;

const STEP_LABELS: Array<{ id: WizardStep; title: string; subtitle: string }> = [
  {
    id: 1,
    title: 'أوامر البوت الأساسية',
    subtitle: 'حفظ ومزامنة جميع أوامر /start و/services و/buy مع البوت',
  },
  {
    id: 2,
    title: 'خدمات المزودين (Hero-SMS وغيرها)',
    subtitle: 'عرض جميع خدمات التليجرام هنا وإضافتها يدوياً عند الحاجة',
  },
  {
    id: 3,
    title: 'تأسيس أزرار البوت الرئيسية',
    subtitle: 'إنشاء أزرار مثل «شراء أرقام واتساب» في القائمة الرئيسية',
  },
  {
    id: 4,
    title: 'ربط الخدمات بالموقع المختار والاختبار',
    subtitle: 'إضافة خدمات داخل الزر وتحديد موقع التزويد ثم اختبار البوت',
  },
];

const QUICK_BUTTON_PRESETS: Array<{ label: string; icon: string; desc: string }> = [
  {
    label: '📱 شراء أرقام واتساب',
    icon: '📱',
    desc: 'أرقام واتساب فورية للتفعيل مع استبدال مرن أو إلغاء فوري',
  },
  {
    label: '✈️ شراء أرقام تليجرام',
    icon: '✈️',
    desc: 'أرقام تليجرام للتفعيل الفوري من أفضل الدول',
  },
  {
    label: '🤖 أرقام ChatGPT و OpenAI',
    icon: '🤖',
    desc: 'أرقام تفعيل حسابات OpenAI و ChatGPT',
  },
  {
    label: '📸 رشق متابعين ومشاهدات',
    icon: '🚀',
    desc: 'خدمات السوشيال ميديا السريعة من المزودين المعتمدين',
  },
];

const QUICK_WHATSAPP_TEMPLATES: Array<{
  name: string;
  apiCode: string;
  price: string;
  providerName: string;
}> = [
  {
    name: 'رقم واتساب السعودية (WhatsApp KSA)',
    apiCode: 'wa:53',
    price: '1.25',
    providerName: 'Hero-SMS',
  },
  {
    name: 'رقم واتساب أمريكا (WhatsApp USA)',
    apiCode: 'wa:187',
    price: '0.85',
    providerName: 'GrizzlySMS',
  },
  {
    name: 'رقم واتساب بريطانيا (WhatsApp UK)',
    apiCode: 'wa:16',
    price: '0.95',
    providerName: '5sim',
  },
  {
    name: 'رقم واتساب الإمارات (WhatsApp UAE)',
    apiCode: 'wa:95',
    price: '1.35',
    providerName: 'SMSPool',
  },
];

export default function BotStepByStepBuilder({
  adminUserId,
  adminBalance,
  commands,
  botButtons,
  categories,
  services,
  providers,
  onRefresh,
  onNotify,
}: Props) {
  const [step, setStep] = useState<WizardStep>(1);

  // Step 3: Main Button creation state
  const [btnLabel, setBtnLabel] = useState('📱 شراء أرقام واتساب');
  const [btnIcon, setBtnIcon] = useState('📱');
  const [btnDesc, setBtnDesc] = useState(
    'اختر الدولة أو الباقة المناسبة لشراء رقم واتساب فوري من البوت:'
  );
  const [btnRowWidth, setBtnRowWidth] = useState<BotButtonRowWidth>('full');
  const [btnReplyMsg, setBtnReplyMsg] = useState('');
  const [creatingBtn, setCreatingBtn] = useState(false);

  // Step 4: Selected Main Button (category-linked) & Services management state
  const categoryButtons = useMemo(
    () => botButtons.filter((b) => b.target_type === 'category'),
    [botButtons]
  );

  const [selectedCatId, setSelectedCatId] = useState<number>(() => {
    const firstBtn = categoryButtons[0];
    if (firstBtn) return Number.parseInt(firstBtn.target_value, 10) || categories[0]?.id || 1;
    return categories[0]?.id || 1;
  });

  // Step 4: Add Service directly inside selected button
  const [svcName, setSvcName] = useState('رقم واتساب السعودية (WhatsApp KSA)');
  const [svcProviderName, setSvcProviderName] = useState<string>(
    providers.find((p) => p.category === 'sms')?.name ?? 'Hero-SMS'
  );
  const [svcApiType, setSvcApiType] = useState<ServiceApiType>('sms');
  const [svcApiCode, setSvcApiCode] = useState('wa:53');
  const [svcPrice, setSvcPrice] = useState('1.25');
  const [svcDesc, setSvcDesc] = useState('رقم تفعيل واتساب سريع مع استبدال يدوي أو استرداد فوري');
  const [addingService, setAddingService] = useState(false);

  // Step 4: Inline provider/price edit drafts
  const [svcProviderDrafts, setSvcProviderDrafts] = useState<Record<number, string>>({});
  const [svcApiCodeDrafts, setSvcApiCodeDrafts] = useState<Record<number, string>>({});
  const [svcPriceDrafts, setSvcPriceDrafts] = useState<Record<number, string>>({});
  const [savingSvcId, setSavingSvcId] = useState<number | null>(null);

  // Step 4: Live Telegram Bot Test Runner state
  const [testingFlow, setTestingFlow] = useState(false);
  const [flowResult, setFlowResult] = useState<BotFlowTestResult | null>(null);

  const selectedCategory = useMemo(
    () => categories.find((c) => c.id === selectedCatId) ?? categories[0] ?? null,
    [categories, selectedCatId]
  );

  const selectedButton = useMemo(
    () =>
      categoryButtons.find((b) => Number.parseInt(b.target_value, 10) === selectedCatId) ?? null,
    [categoryButtons, selectedCatId]
  );

  const servicesInSelectedButton = useMemo(
    () => services.filter((s) => s.category_id === (selectedCategory?.id ?? selectedCatId)),
    [services, selectedCategory, selectedCatId]
  );

  const handleCreateMainButton = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!btnLabel.trim()) return;
    setCreatingBtn(true);
    try {
      const res = await api.createWizardSectionButton({
        label: btnLabel.trim(),
        icon: btnIcon.trim() || '📱',
        description: btnDesc.trim(),
        rowWidth: btnRowWidth,
        replyMessage: btnReplyMsg.trim() || null,
      });
      await onRefresh();
      setSelectedCatId(res.category.id);
      onNotify(
        `تم تأسيس الزر الرئيسي «${res.button.label}» وإضافته لقائمة /start في تليجرام! انتقل الآن للخطوة 4 لإضافة خدماته وربطها بالموقع.`,
        'success',
        { title: 'تم تأسيس الزر بنجاح' }
      );
      setStep(4);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إنشاء الزر الرئيسي.', 'error');
    } finally {
      setCreatingBtn(false);
    }
  };

  const handleAddServiceToSelectedButton = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetCatId = selectedCategory?.id ?? selectedCatId;
    if (!targetCatId || !svcName.trim()) return;
    setAddingService(true);
    try {
      const parsedPrice = Math.max(0.00001, roundUsdPrecision(Number.parseFloat(svcPrice) || 1.0));
      await api.addService({
        categoryId: targetCatId,
        name: svcName.trim(),
        description: svcDesc.trim() || `خدمة مربوطة عبر ${svcProviderName}`,
        price: parsedPrice,
        minAmount: 1,
        maxAmount: svcApiType === 'sms' ? 1 : 50000,
        apiType: svcApiType,
        providerName: svcProviderName,
        apiServiceId: svcApiCode.trim() || null,
      });
      await onRefresh();
      onNotify(
        `تمت إضافة الخدمة «${svcName.trim()}» وربطها بموقع ${svcProviderName} داخل زر «${selectedButton?.label || selectedCategory?.name}»!`,
        'success',
        { title: 'تم ربط الخدمة بالزر' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إضافة الخدمة للزر.', 'error');
    } finally {
      setAddingService(false);
    }
  };

  const handleSaveServiceBinding = async (svc: ServiceRecord) => {
    setSavingSvcId(svc.id);
    try {
      const nextProvider = svcProviderDrafts[svc.id] ?? svc.provider_name ?? 'Hero-SMS';
      const nextApiCode = svcApiCodeDrafts[svc.id] ?? svc.api_service_id ?? '';
      const nextPriceRaw = svcPriceDrafts[svc.id];
      const nextPrice =
        nextPriceRaw !== undefined && Number.isFinite(Number.parseFloat(nextPriceRaw))
          ? Math.max(0.00001, roundUsdPrecision(Number.parseFloat(nextPriceRaw)))
          : svc.price;

      const provObj = providers.find(
        (p) => p.name.toLowerCase() === nextProvider.trim().toLowerCase() || p.id === nextProvider
      );
      const nextApiType: ServiceApiType =
        provObj?.category === 'sms' ? 'sms' : provObj?.category === 'smm' ? 'smm' : svc.api_type;

      await api.updateService(svc.id, {
        provider_name: nextProvider,
        api_service_id: nextApiCode.trim() || null,
        api_type: nextApiType,
        price: nextPrice,
      });
      await onRefresh();
      onNotify(`تم حفظ ربط الخدمة «${svc.name}» مع موقع ${nextProvider} بنجاح.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حفظ تعديل الخدمة.', 'error');
    } finally {
      setSavingSvcId(null);
    }
  };

  const handleRunBotVerification = async (specificSvcId?: number) => {
    const targetCatId = selectedCategory?.id ?? selectedCatId;
    setTestingFlow(true);
    try {
      const res = await api.testWizardBotFlow({
        categoryId: targetCatId,
        serviceId: specificSvcId ?? servicesInSelectedButton.find((s) => s.is_active)?.id,
      });
      setFlowResult(res);
      onNotify(res.summary, res.ok ? 'success' : 'warning', {
        title: res.ok ? 'نجح التحقق داخل البوت' : 'نتيجة التحقق من البوت',
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'فشل تشغيل اختبار البوت.', 'error');
    } finally {
      setTestingFlow(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="bot-step-by-step-builder">
      {/* 4-Step Progress Navigation */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Rocket className="h-4 w-4 text-amber-400" />
            <span>معالج إعداد واجهة مستخدم البوت خطوة بخطوة</span>
          </div>
          <span className="text-xs text-slate-400">
            الخطوة <strong className="font-mono text-amber-400">{step}</strong> من 4
          </span>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {STEP_LABELS.map((item) => {
            const active = step === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-wizard-step={item.id}
                onClick={() => setStep(item.id)}
                className={`rounded-xl border p-3 text-right transition ${
                  active
                    ? 'border-amber-400 bg-amber-400/15 text-white'
                    : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-extrabold ${
                      active ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {item.id}
                  </span>
                  <span className="text-xs font-bold">{item.title}</span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                  {item.subtitle}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* STEP 1: Save & Sync All Core Commands */}
      {step === 1 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-950/15 p-4">
            <div className="flex items-center gap-2.5 text-xs text-amber-100">
              <Terminal className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                الخطوة الأولى: راجع جميع الأوامر الأساسية لبوت تليجرام واحفظها وقم بمزامنتها، ثم
                انتقل للخطوة التالية لاستعراض جميع خدمات المزودين.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300"
            >
              <span>التالي: جميع خدمات البوت والمزودين</span>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          </div>

          <BotCommandsManager
            commands={commands}
            categories={categories}
            services={services}
            providers={providers}
            onRefresh={onRefresh}
            onNotify={onNotify}
          />
        </div>
      )}

      {/* STEP 2: Full Mirror of All Telegram Provider Services (Hero-SMS & Others) */}
      {step === 2 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-500/30 bg-sky-950/15 p-4">
            <div className="flex items-center gap-2.5 text-xs text-sky-100">
              <Layers className="h-4 w-4 shrink-0 text-sky-400" />
              <span>
                الخطوة الثانية: أدخل على أي موقع مزود (مثل <strong className="text-white">Hero-SMS</strong>)
                لتظهر لك جميع الخدمات المتوفرة في تليجرام كاملة، ويمكنك اختيار القسم أو الزر
                وإضافتها يدوياً.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300"
            >
              <span>التالي: تأسيس أزرار البوت الرئيسية</span>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          </div>

          <MultiProviderCatalogView
            userId={adminUserId}
            userBalance={adminBalance}
            isAdmin={true}
            initialProviderId="herosms"
            botCategories={categories}
            onOrderSuccess={onRefresh}
            onCatalogUpdated={onRefresh}
            onNotify={onNotify}
          />
        </div>
      )}

      {/* STEP 3: Create / Pick Main Menu Buttons (e.g. شراء أرقام واتساب) */}
      {step === 3 && (
        <div className="grid gap-6 lg:grid-cols-12">
          <form
            onSubmit={handleCreateMainButton}
            className="lg:col-span-6 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
          >
            <div className="flex items-center gap-2 text-base font-bold text-white">
              <FolderPlus className="h-4 w-4 text-amber-400" />
              <span>تأسيس زر رئيسي جديد في واجهة البوت (/start)</span>
            </div>
            <p className="text-xs leading-relaxed text-slate-400">
              عند إنشاء زر رئيسي مثل <strong className="text-white">«📱 شراء أرقام واتساب»</strong>،
              سيتم إنشاء قسم مخصص له وإظهاره تلقائياً في القائمة الرئيسية للبوت، ثم تنتقل للخطوة
              الرابعة لإضافة خدماته وربطها بأي موقع تختاره.
            </p>

            {/* Quick Presets */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-400">قوالب سريعة جاهزة:</div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_BUTTON_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setBtnLabel(preset.label);
                      setBtnIcon(preset.icon);
                      setBtnDesc(preset.desc);
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-amber-400/50 hover:text-amber-300"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <div className="sm:col-span-3">
                <label className="mb-1 block text-xs text-slate-400">اسم الزر في البوت:</label>
                <input
                  type="text"
                  required
                  value={btnLabel}
                  onChange={(e) => setBtnLabel(e.target.value)}
                  placeholder="📱 شراء أرقام واتساب"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">الأيقونة:</label>
                <input
                  type="text"
                  value={btnIcon}
                  onChange={(e) => setBtnIcon(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-center text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-400">وصف الزر عند فتحه:</label>
                <input
                  type="text"
                  value={btnDesc}
                  onChange={(e) => setBtnDesc(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">حجم الزر بالصف:</label>
                <select
                  value={btnRowWidth}
                  onChange={(e) => setBtnRowWidth(e.target.value as BotButtonRowWidth)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                >
                  <option value="full">عرض كامل (سطر مستقل)</option>
                  <option value="half">نصف صف (زرين بجانب بعض)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-400">
                رسالة ترحيب مخصصة داخل الزر (اختياري):
              </label>
              <textarea
                rows={2}
                value={btnReplyMsg}
                onChange={(e) => setBtnReplyMsg(e.target.value)}
                placeholder="مثال: أهلاً {user}، اختر الدولة المطلوبة لتفعيل رقم واتساب فوري. رصيدك: ${balance}"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={creatingBtn}
              className="w-full rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
            >
              {creatingBtn
                ? 'جاري تأسيس الزر...'
                : 'تأسيس الزر وإضافته للبوت ← المتابعة لإضافة خدماته'}
            </button>
          </form>

          {/* Existing Section Buttons List */}
          <div className="lg:col-span-6 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-bold text-white">
                الأزرار الرئيسية المرتبطة بالخدمات ({categoryButtons.length})
              </h4>
              <button
                type="button"
                onClick={() => setStep(4)}
                className="text-xs font-bold text-sky-400 hover:text-sky-300"
              >
                إدارة خدمات الأزرار ←
              </button>
            </div>
            <div className="max-h-[420px] space-y-2 overflow-y-auto pl-1">
              {categoryButtons.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  لا توجد أزرار أقسام مضافة بعد. أسّس أول زر من النموذج المقابل.
                </div>
              ) : (
                categoryButtons.map((btn) => {
                  const cid = Number.parseInt(btn.target_value, 10);
                  const svcCount = services.filter((s) => s.category_id === cid).length;
                  return (
                    <div
                      key={btn.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-3"
                    >
                      <div>
                        <div className="text-xs font-bold text-white">{btn.label}</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          الخدمات المربوطة: <strong className="font-mono text-emerald-400">{svcCount}</strong>
                          <span className="mx-1.5">·</span>
                          <span>{btn.is_active ? 'ظاهر في /start' : 'مخفي'}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (Number.isFinite(cid)) setSelectedCatId(cid);
                          setStep(4);
                        }}
                        className="inline-flex items-center gap-1 rounded-xl bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 whitespace-nowrap"
                      >
                        <Smartphone className="h-3.5 w-3.5" />
                        <span>إضافة وربط الخدمات</span>
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* STEP 4: Manage Services Inside Chosen Button + Provider Selector + Real Bot Test */}
      {step === 4 && (
        <div className="space-y-5">
          {/* Button / Section Selector + Test Button Trigger */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="space-y-1">
                <h3 className="text-base font-bold text-white">
                  إضافة وربط الخدمات بالزر الرئيسي واختيار الموقع المزود
                </h3>
                <p className="text-xs text-slate-400">
                  اختر الزر الرئيسي (مثل <strong className="text-amber-300">شراء أرقام واتساب</strong>)
                  ثم أضف خدماته وحدد الموقع المناسب لكل خدمة، وبعدها اضغط على زر الاختبار للتأكد من
                  عملها في بوت تليجرام بنجاح.
                </p>
              </div>

              <button
                type="button"
                disabled={testingFlow}
                onClick={() => void handleRunBotVerification()}
                data-testid="run-wizard-bot-test"
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {testingFlow ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                <span>
                  {testingFlow
                    ? 'جاري فحص مسار البوت...'
                    : 'اختبار عمل الزر والخدمات في البوت الآن'}
                </span>
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  اختر الزر / القسم لإدارة خدماته:
                </label>
                <select
                  aria-label="الزر المختار في البوت"
                  value={String(selectedCategory?.id ?? selectedCatId)}
                  onChange={(e) => {
                    setSelectedCatId(Number.parseInt(e.target.value, 10));
                    setFlowResult(null);
                  }}
                  className="w-full rounded-xl border border-amber-400/40 bg-slate-950 px-3 py-2 text-xs font-bold text-white focus:border-amber-400 focus:outline-none"
                >
                  {categories.map((cat) => {
                    const matchedBtn = categoryButtons.find(
                      (b) => Number.parseInt(b.target_value, 10) === cat.id
                    );
                    const count = services.filter((s) => s.category_id === cat.id).length;
                    return (
                      <option key={cat.id} value={String(cat.id)}>
                        {matchedBtn ? matchedBtn.label : `${cat.icon} ${cat.name}`} ({count} خدمة)
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="flex items-end gap-2">
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5 text-amber-400" />
                  <span>تأسيس زر رئيسي جديد</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3.5 py-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 whitespace-nowrap"
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>استيراد من Hero-SMS لهذا الزر</span>
                </button>
              </div>
            </div>
          </div>

          {/* Real Bot Verification Result Panel */}
          {flowResult && (
            <div
              data-testid="wizard-bot-test-result"
              className={`rounded-2xl border p-5 space-y-4 ${
                flowResult.ok
                  ? 'border-emerald-500/40 bg-emerald-950/15'
                  : 'border-amber-500/40 bg-amber-950/15'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-white">
                  {flowResult.ok ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                  ) : (
                    <XCircle className="h-5 w-5 text-amber-400" />
                  )}
                  <span>{flowResult.summary}</span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                  <span>
                    ظهور الزر بـ /start:{' '}
                    <strong className={flowResult.checks.startMenuHasButton ? 'text-emerald-400' : 'text-rose-400'}>
                      {flowResult.checks.startMenuHasButton ? 'ناجح' : 'غير ظاهر'}
                    </strong>
                  </span>
                  <span>·</span>
                  <span>
                    الخدمات داخل الزر:{' '}
                    <strong className="font-mono text-white">
                      {flowResult.checks.servicesFoundInButton}
                    </strong>
                  </span>
                  <span>·</span>
                  <span>
                    فتح الخدمة والمزود:{' '}
                    <strong className={flowResult.checks.serviceOpensWithProvider ? 'text-emerald-400' : 'text-amber-300'}>
                      {flowResult.checks.serviceOpensWithProvider ? 'ناجح' : 'بانتظار خدمة'}
                    </strong>
                  </span>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                {flowResult.steps.map((st) => (
                  <div
                    key={st.stepName}
                    className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs font-bold text-sky-300">
                      <span>{st.stepName}</span>
                      <span>{st.ok ? '✅' : '⚠️'}</span>
                    </div>
                    <div className="max-h-40 overflow-y-auto whitespace-pre-wrap text-[11px] leading-relaxed text-slate-200">
                      {st.screenText}
                    </div>
                    {st.buttons.length > 0 && (
                      <div className="space-y-1 border-t border-slate-800 pt-2">
                        {st.buttons.slice(0, 6).map((row, rIdx) => (
                          <div key={rIdx} className="flex flex-wrap gap-1">
                            {row.map((b, bIdx) => (
                              <span
                                key={`${b.text}-${bIdx}`}
                                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-200"
                              >
                                {b.text}
                              </span>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Add Service Directly Inside Selected Button & Link to Any Provider */}
          <form
            onSubmit={handleAddServiceToSelectedButton}
            className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-white">
                إضافة خدمة جديدة داخل زر «{selectedButton?.label || selectedCategory?.name}» وربطها بموقع مزود
              </h4>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_WHATSAPP_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.apiCode}
                    type="button"
                    onClick={() => {
                      setSvcName(tpl.name);
                      setSvcApiCode(tpl.apiCode);
                      setSvcPrice(tpl.price);
                      setSvcProviderName(tpl.providerName);
                      setSvcApiType('sms');
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300"
                  >
                    {tpl.name.split('(')[0].trim()} ({tpl.providerName})
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-5">
              <div className="md:col-span-2">
                <label className="mb-1 block text-xs text-slate-400">اسم الخدمة داخل الزر:</label>
                <input
                  type="text"
                  required
                  value={svcName}
                  onChange={(e) => setSvcName(e.target.value)}
                  placeholder="رقم واتساب السعودية"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  الموقع المزود المناسب (API):
                </label>
                <select
                  aria-label="الموقع المزود للخدمة"
                  value={svcProviderName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSvcProviderName(val);
                    const matched = providers.find((p) => p.name === val);
                    if (matched) setSvcApiType(matched.category);
                  }}
                  className="w-full rounded-xl border border-emerald-500/40 bg-slate-950 px-3 py-2 text-xs font-bold text-emerald-300 focus:border-emerald-400 focus:outline-none"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.name}>
                      {p.name} ({p.category.toUpperCase()})
                    </option>
                  ))}
                  <option value="تنفيذ مباشر">تنفيذ يدوي / مباشر</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  كود الخدمة:الدولة (مثال wa:53):
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={svcApiCode}
                  onChange={(e) => setSvcApiCode(e.target.value)}
                  placeholder="wa:53"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">السعر ($):</label>
                <input
                  type="number"
                  step="0.00001"
                  min="0.00001"
                  required
                  dir="ltr"
                  value={svcPrice}
                  onChange={(e) => setSvcPrice(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-400 focus:border-sky-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <input
                type="text"
                placeholder="وصف مختصر يظهر للمشتري داخل البوت..."
                value={svcDesc}
                onChange={(e) => setSvcDesc(e.target.value)}
                className="min-w-[260px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={addingService}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{addingService ? 'جاري الإضافة...' : 'إضافة الخدمة لهذا الزر وربطها بالموقع'}</span>
              </button>
            </div>
          </form>

          {/* Services Currently Attached Inside This Button */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <h4 className="text-sm font-bold text-white">
                الخدمات المربوطة حالياً داخل «{selectedButton?.label || selectedCategory?.name}» ({servicesInSelectedButton.length})
              </h4>
            </div>

            {servicesInSelectedButton.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                لا توجد خدمات مضافة داخل هذا الزر بعد. أضف أول خدمة من النموذج أعلاه أو استوردها من
                Hero-SMS.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
                    <tr>
                      <th className="px-4 py-3 font-semibold">الخدمة</th>
                      <th className="px-4 py-3 font-semibold">الموقع المزود المرتبط</th>
                      <th className="px-4 py-3 font-semibold">كود API / الدولة</th>
                      <th className="px-4 py-3 font-semibold">السعر ($)</th>
                      <th className="px-4 py-3 font-semibold">حفظ / اختبار / حذف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {servicesInSelectedButton.map((svc) => {
                      const draftProv = svcProviderDrafts[svc.id] ?? svc.provider_name ?? 'Hero-SMS';
                      const draftCode = svcApiCodeDrafts[svc.id] ?? svc.api_service_id ?? '';
                      const draftPrice = svcPriceDrafts[svc.id] ?? formatUsdPrice(svc.price);
                      return (
                        <tr key={svc.id} className="hover:bg-slate-800/30">
                          <td className="px-4 py-3">
                            <div className="font-bold text-white">{svc.name}</div>
                            <div className="text-[11px] text-slate-500">
                              ID #{svc.id} · {svc.is_active ? 'مفعّلة' : 'مخفية'}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <select
                              aria-label={`موقع التزويد لخدمة ${svc.name}`}
                              value={draftProv}
                              onChange={(e) =>
                                setSvcProviderDrafts((prev) => ({
                                  ...prev,
                                  [svc.id]: e.target.value,
                                }))
                              }
                              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-semibold text-emerald-300"
                            >
                              {providers.map((p) => (
                                <option key={p.id} value={p.name}>
                                  {p.name}
                                </option>
                              ))}
                              <option value="تنفيذ مباشر">تنفيذ مباشر</option>
                            </select>
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="text"
                              dir="ltr"
                              value={draftCode}
                              onChange={(e) =>
                                setSvcApiCodeDrafts((prev) => ({
                                  ...prev,
                                  [svc.id]: e.target.value,
                                }))
                              }
                              className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-sky-300"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              step="0.00001"
                              min="0.00001"
                              dir="ltr"
                              value={draftPrice}
                              onChange={(e) =>
                                setSvcPriceDrafts((prev) => ({
                                  ...prev,
                                  [svc.id]: e.target.value,
                                }))
                              }
                              className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-emerald-400"
                            />
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={savingSvcId === svc.id}
                                onClick={() => void handleSaveServiceBinding(svc)}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                              >
                                <Save className="h-3 w-3" />
                                <span>حفظ الربط</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRunBotVerification(svc.id)}
                                title="اختبار هذه الخدمة في البوت"
                                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2 py-1.5 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
                              >
                                <Play className="h-3 w-3" />
                                <span>اختبار</span>
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.toggleServiceVisibility(svc.id);
                                  await onRefresh();
                                }}
                                title={svc.is_active ? 'إخفاء' : 'إظهار'}
                                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-amber-300"
                              >
                                {svc.is_active ? (
                                  <Eye className="h-3.5 w-3.5" />
                                ) : (
                                  <EyeOff className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.deleteService(svc.id);
                                  await onRefresh();
                                  onNotify('تم حذف الخدمة من هذا الزر.', 'info');
                                }}
                                title="حذف الخدمة"
                                className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
