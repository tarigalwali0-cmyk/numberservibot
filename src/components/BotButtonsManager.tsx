import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Columns2,
  Eye,
  EyeOff,
  Link2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import type {
  BotButtonRowWidth,
  BotButtonTargetType,
  BotMenuButtonRecord,
  CategoryRecord,
  ProviderDirectoryItem,
  ServiceRecord,
} from '../types';
import type { NotifyFn } from '../utils/toastQueue';

interface Props {
  buttons: BotMenuButtonRecord[];
  services: ServiceRecord[];
  categories: CategoryRecord[];
  providers: ProviderDirectoryItem[];
  onRefresh: () => Promise<void>;
  onNotify: NotifyFn;
}

const TARGET_TYPE_LABELS: Record<BotButtonTargetType, string> = {
  service: 'ربط بخدمة محددة',
  category: 'ربط بقسم خدمات',
  provider: 'ربط بمزود API مباشر',
  text: 'رسالة نصية مخصصة',
  url: 'رابط خارجي (URL)',
  builtin: 'إجراء افتراضي بالبوت',
};

const BUILTIN_LABELS: Record<string, string> = {
  categories_menu: 'تصفح الأقسام والخدمات',
  herosms_apps_p_0: 'جميع برمجيات Hero-SMS',
  jap_cats_p_0: 'جميع خدمات JAP',
  mp_sms_grizzlysms_p_0: 'جميع برمجيات Grizzly SMS',
  mp_sms_smspool_p_0: 'جميع برمجيات SMSPool',
  mp_smm_smmkings_cats_p_0: 'جميع خدمات SMMKings',
  all_api_providers: 'جميع المواقع المرتبطة (API)',
  deposit_menu: 'شحن الرصيد',
  my_profile: 'حسابي ومحفظتي',
  my_orders: 'طلباتي الأخيرة',
  my_referral: 'رابط الإحالة والأرباح',
  contact_support: 'الدعم الفني والاستفسارات',
};

function packPreviewRows(buttons: BotMenuButtonRecord[]): BotMenuButtonRecord[][] {
  const active = [...buttons]
    .filter((b) => b.is_active)
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const rows: BotMenuButtonRecord[][] = [];
  let pendingHalf: BotMenuButtonRecord | null = null;
  for (const btn of active) {
    if (btn.row_width === 'full') {
      if (pendingHalf) {
        rows.push([pendingHalf]);
        pendingHalf = null;
      }
      rows.push([btn]);
    } else {
      if (pendingHalf) {
        rows.push([pendingHalf, btn]);
        pendingHalf = null;
      } else {
        pendingHalf = btn;
      }
    }
  }
  if (pendingHalf) rows.push([pendingHalf]);
  return rows;
}

export const BotButtonsManager: React.FC<Props> = ({
  buttons,
  services,
  categories,
  providers,
  onRefresh,
  onNotify,
}) => {
  const [label, setLabel] = useState('');
  const [targetType, setTargetType] = useState<BotButtonTargetType>('service');
  const [targetValue, setTargetValue] = useState<string>(String(services[0]?.id ?? ''));
  const [rowWidth, setRowWidth] = useState<BotButtonRowWidth>('full');
  const [serviceSearch, setServiceSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<{
    label: string;
    target_type: BotButtonTargetType;
    target_value: string;
    row_width: BotButtonRowWidth;
  }>({
    label: '',
    target_type: 'service',
    target_value: '',
    row_width: 'full',
  });
  const [busyId, setBusyId] = useState<number | null>(null);

  const filteredServices = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.provider_name || '').toLowerCase().includes(q) ||
        (s.category_name || '').toLowerCase().includes(q)
    );
  }, [services, serviceSearch]);

  const previewRows = useMemo(() => packPreviewRows(buttons), [buttons]);

  const handleTargetTypeChange = (nextType: BotButtonTargetType) => {
    setTargetType(nextType);
    if (nextType === 'service') {
      setTargetValue(String(services[0]?.id ?? ''));
    } else if (nextType === 'category') {
      setTargetValue(String(categories[0]?.id ?? ''));
    } else if (nextType === 'provider') {
      setTargetValue(providers[0]?.id ?? 'herosms');
    } else if (nextType === 'builtin') {
      setTargetValue('categories_menu');
    } else {
      setTargetValue('');
    }
  };

  const describeTarget = (btn: BotMenuButtonRecord): string => {
    if (btn.target_type === 'service') {
      const svc = services.find((s) => String(s.id) === btn.target_value);
      return svc
        ? `خدمة: ${svc.name} ($${svc.price.toFixed(2)}${svc.provider_name ? ` • ${svc.provider_name}` : ''})`
        : `خدمة #${btn.target_value}`;
    }
    if (btn.target_type === 'category') {
      const cat = categories.find((c) => String(c.id) === btn.target_value);
      return cat ? `قسم: ${cat.icon} ${cat.name}` : `قسم #${btn.target_value}`;
    }
    if (btn.target_type === 'provider') {
      const prov = providers.find((p) => p.id === btn.target_value);
      return prov ? `مزود API: ${prov.name}` : `مزود: ${btn.target_value}`;
    }
    if (btn.target_type === 'url') {
      return `رابط: ${btn.target_value}`;
    }
    if (btn.target_type === 'text') {
      const snippet =
        btn.target_value.length > 48 ? `${btn.target_value.slice(0, 48)}...` : btn.target_value;
      return `نص مخصص: ${snippet}`;
    }
    return `إجراء افتراضي: ${BUILTIN_LABELS[btn.target_value] || btn.target_value}`;
  };

  const handleCreateButton = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) {
      onNotify('يرجى إدخال اسم الزر الجديد.', 'warning');
      return;
    }
    if (!targetValue.trim()) {
      onNotify('يرجى تحديد الخدمة أو الوجهة المرتبطة بالزر.', 'warning');
      return;
    }
    setSubmitting(true);
    try {
      await api.createBotButton({
        label: label.trim(),
        target_type: targetType,
        target_value: targetValue.trim(),
        row_width: rowWidth,
      });
      setLabel('');
      if (targetType === 'text' || targetType === 'url') setTargetValue('');
      await onRefresh();
      onNotify('تمت إضافة الزر الجديد وربطه بالبوت بنجاح.', 'success', {
        title: 'تم تحديث أزرار البوت',
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إضافة الزر.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedServicePreview =
    targetType === 'service'
      ? services.find((s) => String(s.id) === targetValue)
      : undefined;

  return (
    <div className="space-y-6">
      {/* Top 2-column Creation + Live Telegram Preview */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Add New Button & Link to Service */}
        <form
          onSubmit={handleCreateButton}
          className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 text-base font-bold text-white">
                <Plus className="h-4 w-4 text-emerald-400" />
                إضافة زر جديد للقائمة الرئيسية وربطه بخدمة
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                سمِّ الزر كما تحب واربطه فوراً بأي خدمة أو قسم أو مزود API ليظهر مباشرة في البوت والمتجر.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                اسم الزر الجديد (يمكنك إضافة إيموجي)
              </label>
              <input
                type="text"
                required
                maxLength={64}
                placeholder="مثال: 🔥 رقم واتساب أمريكي فوري"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  نوع ربط الزر
                </label>
                <select
                  value={targetType}
                  onChange={(e) => handleTargetTypeChange(e.target.value as BotButtonTargetType)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                >
                  <option value="service">🏷️ ربط بخدمة محددة</option>
                  <option value="category">📂 ربط بقسم خدمات</option>
                  <option value="provider">🌐 ربط بمزود API مباشر</option>
                  <option value="text">📝 رسالة نصية مخصصة</option>
                  <option value="url">🔗 رابط خارجي (URL)</option>
                  <option value="builtin">⚙️ إجراء افتراضي بالبوت</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  حجم الزر في الصف
                </label>
                <select
                  value={rowWidth}
                  onChange={(e) => setRowWidth(e.target.value as BotButtonRowWidth)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                >
                  <option value="full">عرض كامل (زر واحد في الصف)</option>
                  <option value="half">نصف صف (زرّان متجاوران)</option>
                </select>
              </div>
            </div>

            {/* Dynamic Target Selector */}
            {targetType === 'service' && (
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <label className="block text-xs font-semibold text-sky-300">
                  اختر الخدمة المراد ربطها بهذا الزر ({services.length} خدمة)
                </label>
                <div className="relative">
                  <Search className="pointer-events-none absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                  <input
                    type="text"
                    value={serviceSearch}
                    onChange={(e) => setServiceSearch(e.target.value)}
                    placeholder="ابحث باسم الخدمة أو المزود لتسهيل الاختيار..."
                    className="w-full rounded-lg border border-slate-800 bg-slate-900 py-2 pr-8 pl-3 text-xs text-white placeholder:text-slate-500"
                  />
                </div>
                <select
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                >
                  {filteredServices.length === 0 && (
                    <option value="">لا توجد خدمات مطابقة للبحث</option>
                  )}
                  {filteredServices.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.category_icon ? `${s.category_icon} ` : ''}
                      {s.name} — ${s.price.toFixed(2)}
                      {s.provider_name ? ` (${s.provider_name})` : ''}
                    </option>
                  ))}
                </select>
                {selectedServicePreview && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
                    <span>
                      الخدمة المختارة: <strong>{selectedServicePreview.name}</strong>
                    </span>
                    <span className="font-mono text-emerald-300">
                      ${selectedServicePreview.price.toFixed(2)} •{' '}
                      {selectedServicePreview.provider_name || 'تنفيذ مباشر'}
                    </span>
                  </div>
                )}
              </div>
            )}

            {targetType === 'category' && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  اختر القسم المرتبط
                </label>
                <select
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.icon} {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {targetType === 'provider' && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  اختر مزود API المرتبط
                </label>
                <select
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.category === 'sms' ? '📱' : '🚀'} {p.name} ({p.category.toUpperCase()})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {targetType === 'builtin' && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  اختر الإجراء الافتراضي
                </label>
                <select
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                >
                  {Object.entries(BUILTIN_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {targetType === 'text' && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  النص الذي يظهر عند الضغط على الزر
                </label>
                <textarea
                  rows={3}
                  required
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  placeholder="اكتب الرسالة التوضيحية أو العروض التي ستظهر للعميل..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs text-white"
                />
              </div>
            )}

            {targetType === 'url' && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  الرابط الخارجي (يجب أن يبدأ بـ https://)
                </label>
                <input
                  type="url"
                  dir="ltr"
                  required
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  placeholder="https://t.me/numberservicbot"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-white"
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {submitting ? 'جاري حفظ الزر...' : 'إضافة الزر وربطه فوراً'}
          </button>
        </form>

        {/* Live Telegram Inline Keyboard Preview */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-900 p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-bold text-white">
                <SlidersHorizontal className="h-4 w-4 text-sky-400" />
                معاينة أزرار البوت في تليجرام
              </h3>
              <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                متزامن فورياً
              </span>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-950 p-3.5 space-y-2.5">
              <div className="rounded-xl bg-slate-900/90 px-3 py-2 text-[11px] text-slate-300 leading-relaxed">
                👋 أهلاً بك في بوت خدمات نمبر برو! اختر الخدمة المطلوبة من الأزرار أدناه:
              </div>

              {previewRows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 py-6 text-center text-xs text-slate-500">
                  لا توجد أزرار ظاهرة حالياً
                </div>
              ) : (
                <div className="space-y-1.5">
                  {previewRows.map((row, idx) => (
                    <div
                      key={idx}
                      className={`grid gap-1.5 ${row.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
                    >
                      {row.map((btn) => (
                        <div
                          key={btn.id}
                          className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-center text-xs font-semibold ${
                            btn.is_system
                              ? 'border-slate-700/80 bg-slate-800/80 text-slate-100'
                              : 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                          }`}
                        >
                          <span className="truncate">{btn.label}</span>
                          {!btn.is_system && <Link2 className="h-3 w-3 shrink-0 text-sky-400" />}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            أي تعديل تقوم به هنا (إضافة زر، تغيير الاسم، تغيير الخدمة المرتبطة، الترتيب، أو الحذف)
            ينعكس مباشرة داخل بوت تليجرام <span className="font-mono text-sky-300" dir="ltr">/start</span>{' '}
            وكذلك في شريط الاختصارات بالمتجر.
          </p>
        </div>
      </div>

      {/* Existing Buttons Full Manual Control List */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white">
              إدارة أزرار القائمة الرئيسية ({buttons.length} زر)
            </h3>
            <p className="text-xs text-slate-400">
              يمكنك إعادة تسمية أي زر، تغيير الخدمة المرتبطة به، التحكم بترتيبه وعرضه، إخفاؤه أو حذفه نهائياً.
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              await api.resetDefaultBotButtons();
              await onRefresh();
              onNotify('تمت استعادة الأزرار الافتراضية للبوت بنجاح.', 'info');
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            استعادة الأزرار الافتراضية
          </button>
        </div>

        <div className="space-y-2.5">
          {buttons.map((btn, index) => {
            const isEditing = editingId === btn.id;
            const isBusy = busyId === btn.id;
            return (
              <div
                key={btn.id}
                className={`rounded-xl border px-4 py-3 space-y-3 ${
                  btn.is_active
                    ? 'border-slate-800 bg-slate-950'
                    : 'border-rose-500/30 bg-rose-950/10 opacity-85'
                }`}
              >
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
                      <span>{btn.label}</span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                          btn.is_active
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {btn.is_active ? 'ظاهر' : 'مخفي'}
                      </span>
                      <span className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
                        {btn.row_width === 'full' ? 'عرض كامل' : 'نصف صف'}
                      </span>
                      {!btn.is_system && (
                        <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
                          زر مخصص
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-400">
                      <span className="text-slate-500">{TARGET_TYPE_LABELS[btn.target_type]}:</span>{' '}
                      <span className="text-slate-200">{describeTarget(btn)}</span>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={index === 0 || isBusy}
                      title="تحريك لأعلى"
                      onClick={async () => {
                        setBusyId(btn.id);
                        try {
                          await api.moveBotButton(btn.id, 'up');
                          await onRefresh();
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={index === buttons.length - 1 || isBusy}
                      title="تحريك لأسفل"
                      onClick={async () => {
                        setBusyId(btn.id);
                        try {
                          await api.moveBotButton(btn.id, 'down');
                          await onRefresh();
                        } finally {
                          setBusyId(null);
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
                        setBusyId(btn.id);
                        try {
                          await api.updateBotButton(btn.id, {
                            row_width: btn.row_width === 'full' ? 'half' : 'full',
                          });
                          await onRefresh();
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                    >
                      <Columns2 className="h-3.5 w-3.5" />
                      {btn.row_width === 'full' ? 'نصف صف' : 'عرض كامل'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (isEditing) {
                          setEditingId(null);
                        } else {
                          setEditingId(btn.id);
                          setEditDraft({
                            label: btn.label,
                            target_type: btn.target_type,
                            target_value: btn.target_value,
                            row_width: btn.row_width,
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-sky-300 hover:bg-slate-700"
                    >
                      <Pencil className="h-3.5 w-3.5" /> تعديل والربط
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={async () => {
                        setBusyId(btn.id);
                        try {
                          await api.toggleBotButtonVisibility(btn.id);
                          await onRefresh();
                          onNotify(btn.is_active ? 'تم إخفاء الزر.' : 'تم إظهار الزر.');
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold ${
                        btn.is_active
                          ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                          : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      }`}
                    >
                      {btn.is_active ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      {btn.is_active ? 'إخفاء' : 'إظهار'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      title="حذف الزر"
                      onClick={async () => {
                        setBusyId(btn.id);
                        try {
                          await api.deleteBotButton(btn.id);
                          await onRefresh();
                          onNotify('تم حذف الزر من قائمة البوت.');
                        } finally {
                          setBusyId(null);
                        }
                      }}
                      className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Inline Edit Panel */}
                {isEditing && (
                  <div className="space-y-3 border-t border-slate-800 pt-3">
                    <div className="grid gap-2.5 sm:grid-cols-3">
                      <input
                        type="text"
                        maxLength={64}
                        value={editDraft.label}
                        onChange={(e) => setEditDraft((p) => ({ ...p, label: e.target.value }))}
                        placeholder="اسم الزر"
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      />
                      <select
                        value={editDraft.target_type}
                        onChange={(e) => {
                          const nt = e.target.value as BotButtonTargetType;
                          let nv = '';
                          if (nt === 'service') nv = String(services[0]?.id ?? '');
                          else if (nt === 'category') nv = String(categories[0]?.id ?? '');
                          else if (nt === 'provider') nv = providers[0]?.id ?? 'herosms';
                          else if (nt === 'builtin') nv = 'categories_menu';
                          setEditDraft((p) => ({ ...p, target_type: nt, target_value: nv }));
                        }}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="service">ربط بخدمة محددة</option>
                        <option value="category">ربط بقسم خدمات</option>
                        <option value="provider">ربط بمزود API</option>
                        <option value="text">رسالة نصية مخصصة</option>
                        <option value="url">رابط خارجي (URL)</option>
                        <option value="builtin">إجراء افتراضي بالبوت</option>
                      </select>
                      <select
                        value={editDraft.row_width}
                        onChange={(e) =>
                          setEditDraft((p) => ({ ...p, row_width: e.target.value as BotButtonRowWidth }))
                        }
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        <option value="full">عرض كامل</option>
                        <option value="half">نصف صف</option>
                      </select>
                    </div>

                    {editDraft.target_type === 'service' && (
                      <select
                        value={editDraft.target_value}
                        onChange={(e) => setEditDraft((p) => ({ ...p, target_value: e.target.value }))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        {services.map((s) => (
                          <option key={s.id} value={String(s.id)}>
                            {s.category_icon ? `${s.category_icon} ` : ''}
                            {s.name} — ${s.price.toFixed(2)}
                            {s.provider_name ? ` (${s.provider_name})` : ''}
                          </option>
                        ))}
                      </select>
                    )}

                    {editDraft.target_type === 'category' && (
                      <select
                        value={editDraft.target_value}
                        onChange={(e) => setEditDraft((p) => ({ ...p, target_value: e.target.value }))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={String(c.id)}>
                            {c.icon} {c.name}
                          </option>
                        ))}
                      </select>
                    )}

                    {editDraft.target_type === 'provider' && (
                      <select
                        value={editDraft.target_value}
                        onChange={(e) => setEditDraft((p) => ({ ...p, target_value: e.target.value }))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.category.toUpperCase()})
                          </option>
                        ))}
                      </select>
                    )}

                    {editDraft.target_type === 'builtin' && (
                      <select
                        value={editDraft.target_value}
                        onChange={(e) => setEditDraft((p) => ({ ...p, target_value: e.target.value }))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white"
                      >
                        {Object.entries(BUILTIN_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    )}

                    {editDraft.target_type === 'text' && (
                      <textarea
                        rows={2}
                        value={editDraft.target_value}
                        onChange={(e) => setEditDraft((p) => ({ ...p, target_value: e.target.value }))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs text-white"
                      />
                    )}

                    {editDraft.target_type === 'url' && (
                      <input
                        type="url"
                        dir="ltr"
                        value={editDraft.target_value}
                        onChange={(e) => setEditDraft((p) => ({ ...p, target_value: e.target.value }))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
                      />
                    )}

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.updateBotButton(btn.id, editDraft);
                            setEditingId(null);
                            await onRefresh();
                            onNotify('تم حفظ تعديلات الزر بنجاح.', 'success');
                          } catch (err) {
                            onNotify(
                              err instanceof Error ? err.message : 'تعذر تحديث الزر.',
                              'error'
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                      >
                        <Save className="h-3.5 w-3.5" /> حفظ التعديلات
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                      >
                        إلغاء
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
