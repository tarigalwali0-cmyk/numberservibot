import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Columns2,
  Eye,
  EyeOff,
  MessageSquareText,
  Navigation,
  PhoneCall,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { api } from '../api';
import type {
  BotButtonStyle,
  BotMenuButtonRecord,
  DefaultSystemButtonsConfig,
} from '../types';
import {
  getTelegramButtonColorClasses,
  inferPreviewButtonStyle,
  REPLY_TEMPLATE_VARIABLES,
} from '../utils/botStructureStudio';
import type { NotifyFn } from '../utils/toastQueue';
import ConfirmModal from './ConfirmModal';

interface Props {
  botButtons: BotMenuButtonRecord[];
  defaultSystemButtons?: DefaultSystemButtonsConfig;
  onRefresh: () => Promise<void>;
  onNotify: NotifyFn;
}

const DEFAULT_FALLBACK_SYSTEM_BUTTONS: DefaultSystemButtonsConfig = {
  smsOrderButtons: [
    {
      key: 'check_code',
      label: '📩 استلام الكود',
      defaultLabel: '📩 استلام الكود',
      description: 'فحص وصول كود التفعيل (OTP) للرقم المشتَرى',
      is_active: true,
    },
    {
      key: 'swap_number',
      label: '🔄 تغيير الرقم',
      defaultLabel: '🔄 تغيير الرقم',
      description: 'استبدال الرقم يدوياً برقم جديد نظيف مجاناً',
      is_active: true,
    },
    {
      key: 'cancel_order',
      label: '❌ الغاء شراء الرقم',
      defaultLabel: '❌ الغاء شراء الرقم',
      description: 'إلغاء الطلب فوراً واسترداد 100% من الرصيد للمحفظة',
      is_active: true,
    },
    {
      key: 'copy_number',
      label: '📋 نسخ الرقم',
      defaultLabel: '📋 نسخ الرقم',
      description: 'عرض ونسخ رقم الهاتف سريعاً داخل المحادثة',
      is_active: true,
    },
    {
      key: 'back_home',
      label: '🔙 رجوع',
      defaultLabel: '🔙 رجوع',
      description: 'العودة إلى القائمة الرئيسية للبوت',
      is_active: true,
    },
  ],
  navButtons: [
    {
      key: 'back_main',
      label: '🔙 العودة للقائمة الرئيسية',
      defaultLabel: '🔙 العودة للقائمة الرئيسية',
      description: 'زر الرجوع الافتراضي في جميع القوائم الفرعية',
      is_active: true,
    },
    {
      key: 'back_categories',
      label: '🔙 العودة للأقسام',
      defaultLabel: '🔙 العودة للأقسام',
      description: 'زر الرجوع من داخل الخدمات إلى قائمة الأقسام',
      is_active: true,
    },
    {
      key: 'admin_panel',
      label: '⚙️ لوحة تحكم الإدارة (Admin)',
      defaultLabel: '⚙️ لوحة تحكم الإدارة (Admin)',
      description: 'زر دخول الأدمن الظاهر أسفل القائمة الرئيسية للمشرف',
      is_active: true,
    },
  ],
};

const SYSTEM_BUTTON_HINTS: Record<string, string> = {
  categories_menu: 'يفتح قائمة الأقسام والخدمات المصنفة (خاص بالإدارة للاختبار فقط — مخفي عن العملاء)',
  herosms_apps_p_0: 'يعرض جميع تطبيقات أرقام Hero-SMS',
  jap_cats_p_0: 'يعرض أقسام خدمات السوشيال ميديا JAP',
  mp_sms_grizzlysms_p_0: 'يعرض جميع تطبيقات Grizzly SMS',
  mp_sms_smspool_p_0: 'يعرض جميع تطبيقات SMSPool',
  mp_smm_smmkings_cats_p_0: 'يعرض أقسام خدمات SMMKings',
  all_api_providers: 'يفتح قائمة جميع مواقع التزويد المرتبطة',
  deposit_menu: 'يعرض طرق شحن الرصيد المتاحة للعملاء',
  my_profile: 'يعرض رصيد المحفظة وآيدي الحساب والإحصائيات',
  my_orders: 'يعرض سجل طلبات المستخدم وحالتها',
  my_referral: 'يعرض رابط الدعوة وأرباح الإحالات',
  currency_menu: 'يفتح قائمة اختيار العملة للعميل (دولار، سعودي، يمني...)',
  stars_menu: 'يفتح قسم شراء نجوم تيليجرام (Telegram Stars)',
  contact_support: 'يعرض بيانات التواصل مع الدعم الفني',
};

export default function DefaultBotButtonsManager({
  botButtons,
  defaultSystemButtons,
  onRefresh,
  onNotify,
}: Props) {
  const systemConfig = defaultSystemButtons ?? DEFAULT_FALLBACK_SYSTEM_BUTTONS;

  const defaultMainButtons = useMemo(
    () => botButtons.filter((b) => b.is_system),
    [botButtons]
  );

  const [mainSearch, setMainSearch] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expandedReplyId, setExpandedReplyId] = useState<number | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [confirmBulkHideOpen, setConfirmBulkHideOpen] = useState(false);

  // Draft states for inline editing
  const [mainLabelDrafts, setMainLabelDrafts] = useState<Record<number, string>>({});
  const [mainReplyDrafts, setMainReplyDrafts] = useState<Record<number, string>>({});
  const [mainStyleDrafts, setMainStyleDrafts] = useState<Record<number, BotButtonStyle>>({});
  const [smsLabelDrafts, setSmsLabelDrafts] = useState<Record<string, string>>({});
  const [smsStyleDrafts, setSmsStyleDrafts] = useState<Record<string, BotButtonStyle>>({});
  const [navLabelDrafts, setNavLabelDrafts] = useState<Record<string, string>>({});
  const [navStyleDrafts, setNavStyleDrafts] = useState<Record<string, BotButtonStyle>>({});

  useEffect(() => {
    const labels: Record<number, string> = {};
    const replies: Record<number, string> = {};
    const styles: Record<number, BotButtonStyle> = {};
    for (const btn of defaultMainButtons) {
      labels[btn.id] = btn.label;
      replies[btn.id] = btn.reply_message ?? '';
      styles[btn.id] = btn.button_style ?? inferPreviewButtonStyle(btn) ?? 'default';
    }
    setMainLabelDrafts(labels);
    setMainReplyDrafts(replies);
    setMainStyleDrafts(styles);
  }, [defaultMainButtons]);

  useEffect(() => {
    const smsMap: Record<string, string> = {};
    const smsStyles: Record<string, BotButtonStyle> = {};
    for (const item of systemConfig.smsOrderButtons) {
      smsMap[item.key] = item.label;
      smsStyles[item.key] =
        item.button_style ??
        (item.key === 'cancel_order' || item.key === 'back_home'
          ? 'danger'
          : item.key === 'swap_number'
            ? 'primary'
            : 'success');
    }
    setSmsLabelDrafts(smsMap);
    setSmsStyleDrafts(smsStyles);

    const navMap: Record<string, string> = {};
    const navStyles: Record<string, BotButtonStyle> = {};
    for (const item of systemConfig.navButtons) {
      navMap[item.key] = item.label;
      navStyles[item.key] =
        item.button_style ?? (item.key === 'admin_panel' ? 'primary' : 'danger');
    }
    setNavLabelDrafts(navMap);
    setNavStyleDrafts(navStyles);
  }, [systemConfig]);

  const filteredMainButtons = useMemo(() => {
    const q = mainSearch.trim().toLowerCase();
    if (!q) return defaultMainButtons;
    return defaultMainButtons.filter(
      (b) =>
        b.label.toLowerCase().includes(q) ||
        b.target_value.toLowerCase().includes(q) ||
        (b.reply_message || '').toLowerCase().includes(q) ||
        (SYSTEM_BUTTON_HINTS[b.target_value] || '').toLowerCase().includes(q)
    );
  }, [defaultMainButtons, mainSearch]);

  const rootButtons = useMemo(
    () => botButtons.filter((b) => (b.parent_button_id ?? null) === null),
    [botButtons]
  );

  // Live main menu keyboard rows preview
  const liveMainMenuPreviewRows = useMemo(() => {
    const active = rootButtons.filter((b) => b.is_active);
    const rows: BotMenuButtonRecord[][] = [];
    let halfBuffer: BotMenuButtonRecord[] = [];
    for (const btn of active) {
      if (btn.row_width === 'full') {
        if (halfBuffer.length > 0) {
          rows.push(halfBuffer);
          halfBuffer = [];
        }
        rows.push([btn]);
      } else {
        halfBuffer.push(btn);
        if (halfBuffer.length === 2) {
          rows.push(halfBuffer);
          halfBuffer = [];
        }
      }
    }
    if (halfBuffer.length > 0) rows.push(halfBuffer);
    return rows;
  }, [rootButtons]);

  const activeMainDefaultCount = defaultMainButtons.filter((b) => b.is_active).length;
  const activeSmsOrderCount = systemConfig.smsOrderButtons.filter((b) => b.is_active).length;
  const activeNavCount = systemConfig.navButtons.filter((b) => b.is_active).length;

  const adminNavBtn = systemConfig.navButtons.find((b) => b.key === 'admin_panel');

  const handleBulkDefaultMain = async (isActive: boolean) => {
    setBusyKey(isActive ? 'bulk_show' : 'bulk_hide');
    try {
      await api.bulkToggleDefaultMainButtons(isActive);
      await onRefresh();
      onNotify(
        isActive
          ? 'تم تفعيل جميع الأزرار الافتراضية في القائمة الرئيسية للبوت.'
          : 'تم إخفاء جميع الأزرار الافتراضية من القائمة الرئيسية (يمكنك إظهار أي زر بشكل فردي في أي وقت).',
        isActive ? 'success' : 'info'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تحديث الأزرار الافتراضية.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleResetAll = async () => {
    setBusyKey('reset_all');
    try {
      await api.resetAllDefaultButtons();
      setConfirmResetAll(false);
      await onRefresh();
      onNotify(
        'تمت استعادة جميع الأزرار الافتراضية (القائمة الرئيسية، أزرار الأرقام، وأزرار التنقل والإدارة) إلى وضع المصنع.',
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر استعادة الإعدادات الافتراضية.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveMainDefaultButton = async (btn: BotMenuButtonRecord) => {
    const nextLabel = (mainLabelDrafts[btn.id] ?? btn.label).trim();
    if (!nextLabel) {
      onNotify('يرجى إدخال اسم صالح للزر.', 'warning');
      return;
    }
    const nextReply = (mainReplyDrafts[btn.id] ?? '').trim() || null;
    const fallbackStyle = btn.button_style ?? inferPreviewButtonStyle(btn) ?? 'default';
    const nextStyle = mainStyleDrafts[btn.id] ?? fallbackStyle;
    setBusyKey(`main_save_${btn.id}`);
    try {
      await api.updateBotButton(btn.id, {
        label: nextLabel,
        reply_message: nextReply,
        button_style: nextStyle,
      });
      await onRefresh();
      onNotify(`تم حفظ تعديلات الزر «${nextLabel}» ومزامنتها مع البوت.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حفظ الزر.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveSystemButton = async (
    group: 'sms_order' | 'nav',
    key: string,
    labelVal: string,
    isActiveVal?: boolean,
    buttonStyleVal?: BotButtonStyle
  ) => {
    const clean = labelVal.trim();
    if (!clean) {
      onNotify('يرجى إدخال اسم الزر قبل الحفظ.', 'warning');
      return;
    }
    setBusyKey(`${group}_${key}`);
    try {
      await api.updateDefaultSystemButton({
        group,
        key,
        label: clean,
        is_active: isActiveVal,
        ...(buttonStyleVal ? { button_style: buttonStyleVal } : {}),
      });
      await onRefresh();
      onNotify(`تم تحديث الزر «${clean}» بنجاح.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حفظ الزر الافتراضي.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Control & Summary Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h3 className="flex items-center gap-2 text-base font-bold text-white">
              <SlidersHorizontal className="h-4 w-4 text-amber-400" />
              التحكم الكامل في الأزرار الافتراضية للبوت
            </h3>
            <p className="text-xs text-slate-400">
              عدّل مسميات وترتيب وظهور جميع الأزرار الافتراضية في القائمة الرئيسية، أزرار التحكم بطلبات الأرقام (5 أزرار)، وأزرار التنقل ولوحة الإدارة فوراً.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleBulkDefaultMain(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap"
            >
              <Eye className="h-3.5 w-3.5" />
              تفعيل كل أزرار القائمة الرئيسية
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => setConfirmBulkHideOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 whitespace-nowrap"
            >
              <EyeOff className="h-3.5 w-3.5" />
              إخفاء كل الافتراضية الرئيسية
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => setConfirmResetAll(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              استعادة الافتراضي للكل
            </button>
          </div>
        </div>

        {confirmResetAll && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-950/35 px-4 py-3 text-xs">
            <div className="space-y-0.5 text-amber-100">
              <div className="font-bold">
                هل أنت متأكد من استعادة وضع المصنع لجميع الأزرار ({botButtons.filter((b) => !b.is_system).length} زر مخصص حالياً)؟
              </div>
              <div className="text-[11px] text-amber-200/80">
                سيؤدي هذا إلى إعادة ضبط الأزرار الافتراضية وحذف الأزرار المخصصة المضافة يدوياً.
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleResetAll()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {busyKey === 'reset_all' ? 'جاري الاستعادة...' : 'نعم، استعادة الافتراضي للكل'}
              </button>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => setConfirmResetAll(false)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
              >
                تراجع
              </button>
            </div>
          </div>
        )}

        {/* Metrics Strip */}
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950 px-4 py-3">
            <div className="text-[11px] text-slate-400">أزرار القائمة الرئيسية الافتراضية</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-400">
              {activeMainDefaultCount} / {defaultMainButtons.length} نشط
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950 px-4 py-3">
            <div className="text-[11px] text-slate-400">أزرار طلب شراء الرقم (SMS)</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-sky-400">
              {activeSmsOrderCount} / {systemConfig.smsOrderButtons.length} نشط
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950 px-4 py-3">
            <div className="text-[11px] text-slate-400">أزرار التنقل والإدارة</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-amber-400">
              {activeNavCount} / {systemConfig.navButtons.length} نشط
            </div>
          </div>
        </div>
      </div>

      {/* Main Split Grid: Left Controls / Right Live Previews */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Left 7 Columns: Main Menu Default Buttons */}
        <div className="xl:col-span-7 space-y-6">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="flex items-center gap-2 text-sm font-bold text-white">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  1. أزرار القائمة الرئيسية الافتراضية ({filteredMainButtons.length} / {defaultMainButtons.length})
                </h4>
                <p className="mt-0.5 text-xs text-slate-400">
                  تظهر عند إرسال /start وتتزامن تلقائياً مع قائمة /services وإعدادات الأقسام.
                </p>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={mainSearch}
                  onChange={(e) => setMainSearch(e.target.value)}
                  placeholder="ابحث باسم الزر أو الإجراء..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-8 pl-3 text-xs text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
                />
              </div>
            </div>

            {filteredMainButtons.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 py-8 px-4 text-center text-xs text-slate-400 leading-relaxed">
                {defaultMainButtons.length === 0
                  ? 'تم إلغاء أزرار القائمة الرئيسية الافتراضية للبدء ببناء أزرار البوت يدوياً من الصفر عبر تبويب «هيكلة الأزرار والردود». يمكنك الضغط على «استعادة الافتراضي للكل» في أي وقت لإرجاعها.'
                  : 'لا توجد أزرار افتراضية مطابقة للبحث الحالي.'}
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredMainButtons.map((btn) => {
                  const realIdx = rootButtons.findIndex((b) => b.id === btn.id);
                  const draftLabel = mainLabelDrafts[btn.id] ?? btn.label;
                  const draftReply = mainReplyDrafts[btn.id] ?? '';
                  const currentResolvedStyle =
                    btn.button_style ?? inferPreviewButtonStyle(btn) ?? 'default';
                  const draftStyle = mainStyleDrafts[btn.id] ?? currentResolvedStyle;
                  const isDirty =
                    draftLabel.trim() !== btn.label ||
                    draftReply.trim() !== (btn.reply_message ?? '').trim() ||
                    draftStyle !== currentResolvedStyle;
                  const isReplyOpen = expandedReplyId === btn.id;
                  const isBusy = busyKey !== null;

                  return (
                    <div
                      key={btn.id}
                      className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                        btn.is_active
                          ? 'border-slate-800 bg-slate-950'
                          : 'border-rose-500/30 bg-rose-950/10 opacity-85'
                      }`}
                    >
                      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                btn.is_active
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-rose-500/15 text-rose-300'
                              }`}
                            >
                              {btn.is_active ? 'ظاهر' : 'مخفي'}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500" dir="ltr">
                              {btn.target_value}
                            </span>
                            {btn.reply_message && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                                <MessageSquareText className="h-3 w-3" />
                                رد مخصص
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400">
                            {SYSTEM_BUTTON_HINTS[btn.target_value] || 'إجراء نظامي مدمج بالبوت'}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={realIdx <= 0 || isBusy}
                            title="تحريك لأعلى"
                            onClick={async () => {
                              setBusyKey(`move_up_${btn.id}`);
                              try {
                                await api.moveBotButton(btn.id, 'up');
                                await onRefresh();
                              } finally {
                                setBusyKey(null);
                              }
                            }}
                            className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={realIdx === rootButtons.length - 1 || isBusy}
                            title="تحريك لأسفل"
                            onClick={async () => {
                              setBusyKey(`move_down_${btn.id}`);
                              try {
                                await api.moveBotButton(btn.id, 'down');
                                await onRefresh();
                              } finally {
                                setBusyKey(null);
                              }
                            }}
                            className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyKey(`width_${btn.id}`);
                              try {
                                await api.updateBotButton(btn.id, {
                                  row_width: btn.row_width === 'full' ? 'half' : 'full',
                                });
                                await onRefresh();
                              } finally {
                                setBusyKey(null);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-700 whitespace-nowrap"
                          >
                            <Columns2 className="h-3 w-3" />
                            {btn.row_width === 'full' ? 'عرض كامل' : 'نصف صف'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusyKey(`toggle_${btn.id}`);
                              try {
                                await api.toggleBotButtonVisibility(btn.id);
                                await onRefresh();
                                onNotify(
                                  btn.is_active
                                    ? `تم إخفاء زر «${btn.label}» من البوت.`
                                    : `تم إظهار زر «${btn.label}» في البوت.`
                                );
                              } finally {
                                setBusyKey(null);
                              }
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap ${
                              btn.is_active
                                ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                                : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                            }`}
                          >
                            {btn.is_active ? (
                              <EyeOff className="h-3 w-3" />
                            ) : (
                              <Eye className="h-3 w-3" />
                            )}
                            {btn.is_active ? 'إخفاء' : 'إظهار'}
                          </button>
                        </div>
                      </div>

                      {/* Inline Label Edit + Style Color + Reply Toggle + Save */}
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          maxLength={64}
                          value={draftLabel}
                          onChange={(e) =>
                            setMainLabelDrafts((p) => ({ ...p, [btn.id]: e.target.value }))
                          }
                          aria-label={`تعديل اسم ${btn.target_value}`}
                          className="min-w-[180px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white focus:border-amber-400 focus:outline-none"
                        />
                        <select
                          value={draftStyle}
                          onChange={(e) =>
                            setMainStyleDrafts((p) => ({
                              ...p,
                              [btn.id]: e.target.value as BotButtonStyle,
                            }))
                          }
                          aria-label={`لون الزر ${btn.target_value}`}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white focus:border-amber-400 focus:outline-none"
                        >
                          <option value="success">🟢 أخضر (خدمة/طلب)</option>
                          <option value="primary">🔵 أزرق (إعدادات/دعم)</option>
                          <option value="danger">🔴 أحمر (رجوع/إلغاء)</option>
                          <option value="default">⚪ رمادي افتراضي</option>
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedReplyId(isReplyOpen ? null : btn.id)
                          }
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold whitespace-nowrap ${
                            isReplyOpen || btn.reply_message
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                              : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                          }`}
                        >
                          <MessageSquareText className="h-3.5 w-3.5" />
                          {isReplyOpen ? 'إغلاق الرد' : 'رسالة الرد'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || !isDirty}
                          onClick={() => void handleSaveMainDefaultButton(btn)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40 whitespace-nowrap"
                        >
                          <Save className="h-3.5 w-3.5" />
                          حفظ
                        </button>
                      </div>

                      {isReplyOpen && (
                        <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                          <label className="block text-[11px] font-semibold text-amber-300">
                            رسالة تمهيدية مخصصة تظهر أعلى الشاشة عند الضغط على هذا الزر (اختياري):
                          </label>
                          <textarea
                            rows={2}
                            maxLength={1500}
                            value={draftReply}
                            onChange={(e) =>
                              setMainReplyDrafts((p) => ({ ...p, [btn.id]: e.target.value }))
                            }
                            placeholder="مثال: أهلاً {user_name}! رصيدك الحالي ${balance}. اختر ما يناسبك أدناه:"
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white placeholder:text-slate-500"
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap gap-1">
                              {REPLY_TEMPLATE_VARIABLES.map((v) => (
                                <button
                                  key={v.token}
                                  type="button"
                                  onClick={() =>
                                    setMainReplyDrafts((p) => ({
                                      ...p,
                                      [btn.id]: p[btn.id] ? `${p[btn.id]} ${v.token}` : v.token,
                                    }))
                                  }
                                  className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500"
                                >
                                  <span className="font-mono text-sky-300" dir="ltr">
                                    {v.token}
                                  </span>{' '}
                                  <span className="text-slate-400">({v.label})</span>
                                </button>
                              ))}
                            </div>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleSaveMainDefaultButton(btn)}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1 text-[11px] font-bold text-slate-950 hover:bg-emerald-400"
                            >
                              <Save className="h-3 w-3" /> حفظ الرسالة والاسم
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right 5 Columns: SMS Order 5 Default Buttons + Navigation/Admin Buttons + Live Preview */}
        <div className="xl:col-span-5 space-y-6">
          {/* 2. SMS Order Action Buttons */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div>
              <h4 className="flex items-center gap-2 text-sm font-bold text-white">
                <PhoneCall className="h-4 w-4 text-sky-400" />
                2. أزرار طلب شراء الرقم الافتراضية (5 أزرار)
              </h4>
              <p className="mt-0.5 text-xs text-slate-400">
                تتحكم في الأزرار الخمسة التي تظهر للعميل مباشرة أسفل كل رقم يتم شراؤه من أي موقع SMS.
              </p>
            </div>

            <div className="space-y-2.5">
              {systemConfig.smsOrderButtons.map((item) => {
                const draft = smsLabelDrafts[item.key] ?? item.label;
                const defaultSmsStyle: BotButtonStyle =
                  item.button_style ??
                  (item.key === 'cancel_order' || item.key === 'back_home'
                    ? 'danger'
                    : item.key === 'swap_number'
                      ? 'primary'
                      : 'success');
                const draftStyle = smsStyleDrafts[item.key] ?? defaultSmsStyle;
                const isDirty = draft.trim() !== item.label || draftStyle !== defaultSmsStyle;
                return (
                  <div
                    key={item.key}
                    className={`rounded-xl border p-3 space-y-2 ${
                      item.is_active
                        ? 'border-slate-800 bg-slate-950'
                        : 'border-rose-500/30 bg-rose-950/10 opacity-85'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-200">{item.description}</div>
                        <div className="text-[10px] text-slate-500">
                          الافتراضي: <span className="text-slate-400">{item.defaultLabel}</span> •{' '}
                          <span className="font-mono" dir="ltr">
                            {item.key}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() =>
                          void handleSaveSystemButton(
                            'sms_order',
                            item.key,
                            draft || item.label,
                            !item.is_active,
                            draftStyle
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold whitespace-nowrap ${
                          item.is_active
                            ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                            : 'bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                        }`}
                      >
                        {item.is_active ? (
                          <Eye className="h-3 w-3" />
                        ) : (
                          <EyeOff className="h-3 w-3" />
                        )}
                        {item.is_active ? 'مفعل' : 'مخفي'}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        maxLength={64}
                        value={draft}
                        onChange={(e) =>
                          setSmsLabelDrafts((p) => ({ ...p, [item.key]: e.target.value }))
                        }
                        aria-label={`تعديل زر ${item.key}`}
                        className="min-w-[150px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white focus:border-sky-400 focus:outline-none"
                      />
                      <select
                        value={draftStyle}
                        onChange={(e) =>
                          setSmsStyleDrafts((p) => ({
                            ...p,
                            [item.key]: e.target.value as BotButtonStyle,
                          }))
                        }
                        aria-label={`لون زر ${item.key}`}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-semibold text-white focus:border-sky-400 focus:outline-none"
                      >
                        <option value="success">🟢 أخضر</option>
                        <option value="primary">🔵 أزرق</option>
                        <option value="danger">🔴 أحمر</option>
                        <option value="default">⚪ رمادي</option>
                      </select>
                      <button
                        type="button"
                        disabled={busyKey !== null || !isDirty}
                        onClick={() =>
                          void handleSaveSystemButton(
                            'sms_order',
                            item.key,
                            draft,
                            undefined,
                            draftStyle
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40 whitespace-nowrap"
                      >
                        <Save className="h-3 w-3" /> حفظ
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Live SMS Order Card Preview */}
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2 telegram-dialog-transition">
              <div className="text-[11px] font-bold text-sky-300">
                معاينة حية لبطاقة الرقم في تليجرام
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-xs text-slate-200 space-y-1">
                <div className="font-bold text-emerald-300">✅ تم حجز رقم جديد بنجاح!</div>
                <div className="font-mono text-[11px] text-slate-300" dir="ltr">
                  +1 415 555 0199
                </div>
              </div>
              <div className="space-y-1.5">
                {systemConfig.smsOrderButtons
                  .filter((b) => b.is_active)
                  .map((b) => {
                    const resolvedSmsStyle: BotButtonStyle =
                      smsStyleDrafts[b.key] ??
                      b.button_style ??
                      (b.key === 'cancel_order' || b.key === 'back_home'
                        ? 'danger'
                        : b.key === 'swap_number'
                          ? 'primary'
                          : 'success');
                    return (
                      <div
                        key={b.key}
                        className={`telegram-inline-btn rounded-lg border px-3 py-1.5 text-center text-xs font-bold ${getTelegramButtonColorClasses(
                          resolvedSmsStyle
                        )}`}
                      >
                        {smsLabelDrafts[b.key] || b.label}
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>

          {/* 3. Navigation & Admin Default Buttons */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div>
              <h4 className="flex items-center gap-2 text-sm font-bold text-white">
                <Navigation className="h-4 w-4 text-amber-400" />
                3. أزرار التنقل ولوحة الإدارة الافتراضية
              </h4>
              <p className="mt-0.5 text-xs text-slate-400">
                تخصيص أزرار العودة المستخدمة داخل شاشات البوت وزر دخول لوحة الإدارة.
              </p>
            </div>

            <div className="space-y-2.5">
              {systemConfig.navButtons.map((item) => {
                const draft = navLabelDrafts[item.key] ?? item.label;
                const defaultNavStyle: BotButtonStyle =
                  item.button_style ?? (item.key === 'admin_panel' ? 'primary' : 'danger');
                const draftStyle = navStyleDrafts[item.key] ?? defaultNavStyle;
                const isDirty = draft.trim() !== item.label || draftStyle !== defaultNavStyle;
                const isBackBtn = item.key === 'back_main' || item.key === 'back_categories';
                return (
                  <div
                    key={item.key}
                    className={`rounded-xl border p-3 space-y-2 ${
                      item.is_active
                        ? 'border-slate-800 bg-slate-950'
                        : 'border-rose-500/30 bg-rose-950/10 opacity-85'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
                          {item.key === 'admin_panel' && (
                            <ShieldCheck className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          )}
                          <span>{item.description}</span>
                        </div>
                        <div className="text-[10px] text-slate-500">
                          الافتراضي: <span className="text-slate-400">{item.defaultLabel}</span> •{' '}
                          <span className="font-mono" dir="ltr">
                            {item.key}
                          </span>
                        </div>
                      </div>
                      {!isBackBtn ? (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void handleSaveSystemButton(
                              'nav',
                              item.key,
                              draft || item.label,
                              !item.is_active,
                              draftStyle
                            )
                          }
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold whitespace-nowrap ${
                            item.is_active
                              ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                              : 'bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                          }`}
                        >
                          {item.is_active ? (
                            <Eye className="h-3 w-3" />
                          ) : (
                            <EyeOff className="h-3 w-3" />
                          )}
                          {item.is_active ? 'ظاهر للمشرف' : 'مخفي'}
                        </button>
                      ) : (
                        <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                          مطلوب للتنقل
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        maxLength={64}
                        value={draft}
                        onChange={(e) =>
                          setNavLabelDrafts((p) => ({ ...p, [item.key]: e.target.value }))
                        }
                        aria-label={`تعديل زر ${item.key}`}
                        className="min-w-[150px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white focus:border-amber-400 focus:outline-none"
                      />
                      <select
                        value={draftStyle}
                        onChange={(e) =>
                          setNavStyleDrafts((p) => ({
                            ...p,
                            [item.key]: e.target.value as BotButtonStyle,
                          }))
                        }
                        aria-label={`لون زر ${item.key}`}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] font-semibold text-white focus:border-amber-400 focus:outline-none"
                      >
                        <option value="danger">🔴 أحمر</option>
                        <option value="primary">🔵 أزرق</option>
                        <option value="success">🟢 أخضر</option>
                        <option value="default">⚪ رمادي</option>
                      </select>
                      <button
                        type="button"
                        disabled={busyKey !== null || !isDirty}
                        onClick={() =>
                          void handleSaveSystemButton(
                            'nav',
                            item.key,
                            draft,
                            undefined,
                            draftStyle
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-40 whitespace-nowrap"
                      >
                        <Save className="h-3 w-3" /> حفظ
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Live Main Menu Telegram Layout Preview */}
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2 telegram-dialog-transition">
              <div className="text-[11px] font-bold text-amber-300">
                معاينة حية لترتيب القائمة الرئيسية في تليجرام
              </div>
              {liveMainMenuPreviewRows.length === 0 && !adminNavBtn?.is_active ? (
                <div className="rounded-lg border border-dashed border-slate-800 py-5 text-center text-xs text-slate-500">
                  جميع الأزرار مخفية حالياً
                </div>
              ) : (
                <div className="space-y-1.5">
                  {liveMainMenuPreviewRows.map((row, rIdx) => (
                    <div
                      key={rIdx}
                      className={`grid gap-1.5 ${row.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
                    >
                      {row.map((btn) => {
                        const liveStyle =
                          mainStyleDrafts[btn.id] ??
                          btn.button_style ??
                          inferPreviewButtonStyle(btn) ??
                          'default';
                        return (
                          <div
                            key={btn.id}
                            className={`telegram-inline-btn truncate rounded-lg border px-2.5 py-1.5 text-center text-[11px] font-bold ${getTelegramButtonColorClasses(
                              liveStyle
                            )}`}
                          >
                            {mainLabelDrafts[btn.id] ?? btn.label}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                  {adminNavBtn?.is_active && (
                    <div
                      className={`telegram-inline-btn truncate rounded-lg border px-2.5 py-1.5 text-center text-[11px] font-bold ${getTelegramButtonColorClasses(
                        navStyleDrafts.admin_panel ?? adminNavBtn.button_style ?? 'primary'
                      )}`}
                    >
                      {navLabelDrafts.admin_panel ?? adminNavBtn.label}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <ConfirmModal
        isOpen={confirmBulkHideOpen}
        title="تأكيد تعطيل وإخفاء الأزرار الافتراضية"
        message={`هل أنت متأكد من إخفاء جميع الأزرار الافتراضية الرئيسية (${activeMainDefaultCount} زر نشط حالياً) من واجهة البوت دفعة واحدة؟`}
        confirmText="نعم، إخفاء الكل"
        cancelText="إلغاء"
        isDangerous
        onConfirm={async () => {
          setConfirmBulkHideOpen(false);
          await handleBulkDefaultMain(false);
        }}
        onCancel={() => setConfirmBulkHideOpen(false)}
      />
    </div>
  );
}
