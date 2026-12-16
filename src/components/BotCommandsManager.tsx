import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  EyeOff,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { formatUsdPrice } from '../../shared/currencies';
import { api } from '../api';
import type {
  BotCommandActionType,
  BotCommandRecord,
  BotCommandScope,
  BotFlowTestResult,
  CategoryRecord,
  ProviderDirectoryItem,
  ServiceRecord,
} from '../types';
import type { NotifyFn } from '../utils/toastQueue';

interface Props {
  commands: BotCommandRecord[];
  categories: CategoryRecord[];
  services: ServiceRecord[];
  providers: ProviderDirectoryItem[];
  onRefresh: () => Promise<void>;
  onNotify: NotifyFn;
  compact?: boolean;
}

const ACTION_TYPE_LABELS: Record<BotCommandActionType, string> = {
  builtin: 'شاشة أساسية بالبوت',
  category: 'فتح زر / قسم خدمات',
  service: 'فتح خدمة محددة',
  provider: 'فتح مزود API مباشر',
  text: 'إرسال رد نصي مخصص',
};

const BUILTIN_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'main_menu', label: 'القائمة الرئيسية (/start)' },
  { value: 'categories_menu', label: 'قائمة الأقسام والخدمات (/services)' },
  { value: 'quick_buy', label: 'الشراء السريع بالأوامر (/buy)' },
  { value: 'my_orders', label: 'سجل طلباتي (/orders)' },
  { value: 'my_profile', label: 'ملف الحساب والمحفظة (/wallet)' },
  { value: 'deposit_menu', label: 'بوابة شحن الرصيد (/deposit)' },
  { value: 'all_api_providers', label: 'جميع مزودي الـ API (/providers)' },
  { value: 'my_referral', label: 'رابط الإحالة والمكافآت (/referral)' },
  { value: 'currency_menu', label: 'تغيير العملة (/currency)' },
  { value: 'contact_support', label: 'الدعم الفني (/support)' },
  { value: 'help_menu', label: 'دليل الأوامر (/help)' },
  { value: 'cancel_action', label: 'إلغاء العملية الجارية (/cancel)' },
  { value: 'admin_panel', label: 'لوحة تحكم الأدمن (/admin)' },
];

export default function BotCommandsManager({
  commands,
  categories,
  services,
  providers,
  onRefresh,
  onNotify,
  compact = false,
}: Props) {
  const [commandInput, setCommandInput] = useState('');
  const [description, setDescription] = useState('');
  const [actionType, setActionType] = useState<BotCommandActionType>('category');
  const [actionValue, setActionValue] = useState<string>(
    categories[0] ? String(categories[0].id) : 'categories_menu'
  );
  const [replyMessage, setReplyMessage] = useState('');
  const [scope, setScope] = useState<BotCommandScope>('public');
  const [submitting, setSubmitting] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<{
    command: string;
    description: string;
    action_type: BotCommandActionType;
    action_value: string;
    reply_message: string;
    scope: BotCommandScope;
  }>({
    command: '',
    description: '',
    action_type: 'builtin',
    action_value: 'main_menu',
    reply_message: '',
    scope: 'public',
  });

  const [syncingTelegram, setSyncingTelegram] = useState(false);
  const [syncPreview, setSyncPreview] = useState<{
    syncedToTelegram: boolean;
    commands: Array<{ command: string; description: string }>;
    note?: string;
  } | null>(null);

  const [testingCommand, setTestingCommand] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<BotFlowTestResult | null>(null);

  const handleActionTypeChange = (nextType: BotCommandActionType) => {
    setActionType(nextType);
    if (nextType === 'builtin') setActionValue('categories_menu');
    else if (nextType === 'category') setActionValue(categories[0] ? String(categories[0].id) : '');
    else if (nextType === 'service') setActionValue(services[0] ? String(services[0].id) : '');
    else if (nextType === 'provider') setActionValue(providers[0]?.id || 'herosms');
    else setActionValue('custom_reply');
  };

  const handleCreateCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.createBotCommand({
        command: commandInput,
        description,
        action_type: actionType,
        action_value: actionValue,
        reply_message: replyMessage.trim() || null,
        scope,
        is_active: true,
      });
      setCommandInput('');
      setDescription('');
      setReplyMessage('');
      await onRefresh();
      onNotify('تم حفظ الأمر الجديد وتفعيله في بوت تليجرام بنجاح.', 'success', {
        title: 'حفظ الأمر',
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حفظ الأمر.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (cmd: BotCommandRecord) => {
    setEditingId(cmd.id);
    setEditDraft({
      command: cmd.command,
      description: cmd.description,
      action_type: cmd.action_type,
      action_value: cmd.action_value,
      reply_message: cmd.reply_message ?? '',
      scope: cmd.scope,
    });
  };

  const handleSaveEdit = async (id: number) => {
    try {
      await api.updateBotCommand(id, {
        command: editDraft.command,
        description: editDraft.description,
        action_type: editDraft.action_type,
        action_value: editDraft.action_value,
        reply_message: editDraft.reply_message.trim() || null,
        scope: editDraft.scope,
      });
      setEditingId(null);
      await onRefresh();
      onNotify('تم تحديث إعدادات الأمر بنجاح.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تحديث الأمر.', 'error');
    }
  };

  const handleSyncTelegram = async () => {
    setSyncingTelegram(true);
    try {
      const res = await api.syncBotCommandsWithTelegram();
      setSyncPreview({
        syncedToTelegram: res.syncedToTelegram,
        commands: res.payload.commands,
        note: res.error,
      });
      onNotify(
        res.syncedToTelegram
          ? `تمت مزامنة ${res.payload.commands.length} أمر مع قائمة أوامر تليجرام (setMyCommands) بنجاح!`
          : `تم حفظ وتجهيز ${res.payload.commands.length} أمر في الداش بورد وجاهزة للمزامنة.`,
        res.syncedToTelegram ? 'success' : 'info',
        { title: 'مزامنة أوامر البوت' }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'فشلت مزامنة الأوامر.', 'error');
    } finally {
      setSyncingTelegram(false);
    }
  };

  const handleTestCommand = async (cmdName: string) => {
    setTestingCommand(cmdName);
    try {
      const res = await api.testWizardBotFlow({ commandText: `/${cmdName}` });
      setTestResult(res);
      onNotify(res.summary, res.ok ? 'success' : 'warning', {
        title: `اختبار /${cmdName}`,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر اختبار الأمر.', 'error');
    } finally {
      setTestingCommand(null);
    }
  };

  const activePublicCount = commands.filter((c) => c.is_active && c.scope === 'public').length;

  return (
    <div className="space-y-5" data-testid="bot-commands-manager">
      {/* Header & Sync Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="flex items-center gap-2 text-base font-bold text-white">
              <Terminal className="h-4 w-4 text-amber-400" />
              <span>أوامر التحكم الأساسية والمخصصة لبوت تليجرام</span>
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              جميع الأوامر المحفوظة هنا ({commands.length} أمر — {activePublicCount} أمر عام مفعّل)
              تعمل مباشرة داخل بوت تليجرام وتُزامن مع قائمة <code dir="ltr" className="font-mono text-sky-300">setMyCommands</code>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={syncingTelegram}
              onClick={() => void handleSyncTelegram()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>
                {syncingTelegram ? 'جاري المزامنة...' : 'حفظ ومزامنة الأوامر مع تليجرام'}
              </span>
            </button>
            <button
              type="button"
              onClick={async () => {
                await api.resetDefaultBotCommands();
                await onRefresh();
                onNotify('تمت استعادة الأوامر الأساسية الافتراضية.', 'info');
              }}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>استعادة الافتراضي</span>
            </button>
          </div>
        </div>

        {syncPreview && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/15 p-3.5 text-xs space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-emerald-300">
                قائمة الأوامر الجاهزة لتليجرام ({syncPreview.commands.length} أمر):
              </span>
              {syncPreview.note && (
                <span className="text-[11px] text-slate-300">{syncPreview.note}</span>
              )}
            </div>
            <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3" dir="ltr">
              {syncPreview.commands.map((item) => (
                <div
                  key={item.command}
                  className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-[11px]"
                >
                  <span className="font-mono font-bold text-amber-300">/{item.command}</span>{' '}
                  <span className="text-slate-400">— {item.description}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Add Custom Command Form */}
      {!compact && (
        <form
          onSubmit={handleCreateCommand}
          className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Plus className="h-4 w-4 text-sky-400" />
            <span>إضافة أو تخصيص أمر جديد للبوت (Slash Command)</span>
          </div>

          <div className="grid gap-3 md:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs text-slate-400">
                الأمر (بالإنجليزية بدون /):
              </label>
              <input
                type="text"
                required
                dir="ltr"
                placeholder="whatsapp"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-amber-400 focus:outline-none"
              />
            </div>
            <div className="md:col-span-2">
              <label className="mb-1 block text-xs text-slate-400">
                وصف الأمر في قائمة تليجرام:
              </label>
              <input
                type="text"
                required
                placeholder="شراء أرقام واتساب فورية"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">الصلاحية / الظهور:</label>
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as BotCommandScope)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
              >
                <option value="public">عام لجميع المستخدمين</option>
                <option value="admin">للمشرف فقط</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-slate-400">نوع الوظيفة عند إرسال الأمر:</label>
              <select
                value={actionType}
                onChange={(e) => handleActionTypeChange(e.target.value as BotCommandActionType)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
              >
                <option value="category">فتح زر / قسم خدمات (مثل شراء أرقام واتساب)</option>
                <option value="service">فتح خدمة محددة مباشرة</option>
                <option value="provider">فتح مزود API مباشر (Hero-SMS / GrizzlySMS...)</option>
                <option value="builtin">شاشة نظام أساسية في البوت</option>
                <option value="text">إرسال رد نصي مخصص</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-400">الوجهة المرتبطة:</label>
              {actionType === 'category' ? (
                <select
                  value={actionValue}
                  onChange={(e) => setActionValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={String(cat.id)}>
                      {cat.icon} {cat.name}
                    </option>
                  ))}
                </select>
              ) : actionType === 'service' ? (
                <select
                  value={actionValue}
                  onChange={(e) => setActionValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                >
                  {services.map((svc) => (
                    <option key={svc.id} value={String(svc.id)}>
                      #{svc.id} — {svc.name} (${formatUsdPrice(svc.price)})
                    </option>
                  ))}
                </select>
              ) : actionType === 'provider' ? (
                <select
                  value={actionValue}
                  onChange={(e) => setActionValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.category.toUpperCase()})
                    </option>
                  ))}
                </select>
              ) : actionType === 'builtin' ? (
                <select
                  value={actionValue}
                  onChange={(e) => setActionValue(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                >
                  {BUILTIN_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  placeholder="نص رسالة الرد..."
                  value={replyMessage}
                  onChange={(e) => setReplyMessage(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none"
                />
              )}
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{submitting ? 'جاري الحفظ...' : 'حفظ الأمر في الداش بورد'}</span>
          </button>
        </form>
      )}

      {/* Live Command Execution Preview */}
      {testResult && (
        <div className="rounded-2xl border border-sky-500/35 bg-sky-950/15 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-bold text-sky-300">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              <span>{testResult.summary}</span>
            </div>
            <button
              type="button"
              onClick={() => setTestResult(null)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {testResult.steps
            .filter((s) => s.stepName.startsWith('تنفيذ الأمر'))
            .map((step) => (
              <div
                key={step.stepName}
                className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs space-y-2"
              >
                <div className="whitespace-pre-wrap leading-relaxed text-slate-200">
                  {step.screenText}
                </div>
                {step.buttons.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 border-t border-slate-800 pt-2">
                    {step.buttons.flat().map((btn, i) => (
                      <span
                        key={`${btn.text}-${i}`}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-sky-300"
                      >
                        {btn.text}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
        </div>
      )}

      {/* Commands Table */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="border-b border-slate-800 bg-slate-950/70 text-slate-400">
              <tr>
                <th className="px-4 py-3 font-semibold">الأمر</th>
                <th className="px-4 py-3 font-semibold">الوصف والوظيفة</th>
                <th className="px-4 py-3 font-semibold">الربط الحالي</th>
                <th className="px-4 py-3 font-semibold">الحالة</th>
                <th className="px-4 py-3 font-semibold">التحكم والاختبار</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {commands.map((cmd, index) => {
                const isEditing = editingId === cmd.id;
                return (
                  <tr key={cmd.id} className="hover:bg-slate-800/35">
                    <td className="px-4 py-3 whitespace-nowrap" dir="ltr">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editDraft.command}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, command: e.target.value }))
                          }
                          className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-amber-300"
                        />
                      ) : (
                        <code className="font-mono text-xs font-bold text-amber-400">
                          /{cmd.command}
                        </code>
                      )}
                    </td>

                    <td className="px-4 py-3">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editDraft.description}
                          onChange={(e) =>
                            setEditDraft((prev) => ({ ...prev, description: e.target.value }))
                          }
                          className="w-full min-w-[200px] rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white"
                        />
                      ) : (
                        <div>
                          <div className="font-semibold text-white">{cmd.description}</div>
                          <div className="text-[11px] text-slate-500">
                            {cmd.scope === 'admin' ? 'خاص بالمشرف' : 'عام للمشتركين'}
                            {cmd.is_system ? ' · أمر أساسي' : ' · أمر مخصص'}
                          </div>
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3">
                      {isEditing ? (
                        <div className="flex flex-wrap gap-1.5">
                          <select
                            value={editDraft.action_type}
                            onChange={(e) => {
                              const t = e.target.value as BotCommandActionType;
                              setEditDraft((prev) => ({
                                ...prev,
                                action_type: t,
                                action_value:
                                  t === 'builtin'
                                    ? 'categories_menu'
                                    : t === 'category'
                                      ? categories[0]
                                        ? String(categories[0].id)
                                        : ''
                                      : t === 'service'
                                        ? services[0]
                                          ? String(services[0].id)
                                          : ''
                                        : t === 'provider'
                                          ? providers[0]?.id || 'herosms'
                                          : 'custom_reply',
                              }));
                            }}
                            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-white"
                          >
                            {Object.entries(ACTION_TYPE_LABELS).map(([k, lbl]) => (
                              <option key={k} value={k}>
                                {lbl}
                              </option>
                            ))}
                          </select>
                          {editDraft.action_type === 'text' && (
                            <input
                              type="text"
                              placeholder="رسالة الرد..."
                              value={editDraft.reply_message}
                              onChange={(e) =>
                                setEditDraft((prev) => ({
                                  ...prev,
                                  reply_message: e.target.value,
                                }))
                              }
                              className="w-40 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-white"
                            />
                          )}
                        </div>
                      ) : (
                        <div className="text-[11px] text-slate-300">
                          <span>{ACTION_TYPE_LABELS[cmd.action_type]}</span>
                          <span className="mx-1 text-slate-600">·</span>
                          <code dir="ltr" className="font-mono text-sky-400">
                            {cmd.action_value}
                          </code>
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        className={`text-xs font-bold ${
                          cmd.is_active ? 'text-emerald-400' : 'text-slate-500'
                        }`}
                      >
                        {cmd.is_active ? 'مفعّل' : 'معطّل'}
                      </span>
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-1">
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleSaveEdit(cmd.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-emerald-400"
                            >
                              <Save className="h-3 w-3" /> حفظ
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                            >
                              إلغاء
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={testingCommand === cmd.command || !cmd.is_active}
                              onClick={() => void handleTestCommand(cmd.command)}
                              title="تجربة الأمر داخل البوت"
                              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-40"
                            >
                              {testingCommand === cmd.command ? (
                                <RefreshCw className="h-3 w-3 animate-spin" />
                              ) : (
                                <Play className="h-3 w-3" />
                              )}
                              <span>تجربة</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => startEdit(cmd)}
                              title="تعديل"
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await api.toggleBotCommandActive(cmd.id);
                                await onRefresh();
                              }}
                              title={cmd.is_active ? 'تعطيل' : 'تفعيل'}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-amber-300"
                            >
                              {cmd.is_active ? (
                                <Eye className="h-3.5 w-3.5" />
                              ) : (
                                <EyeOff className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={index === 0}
                              onClick={async () => {
                                await api.moveBotCommand(cmd.id, 'up');
                                await onRefresh();
                              }}
                              title="تحريك لأعلى"
                              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={index === commands.length - 1}
                              onClick={async () => {
                                await api.moveBotCommand(cmd.id, 'down');
                                await onRefresh();
                              }}
                              title="تحريك لأسفل"
                              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-30"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            {!cmd.is_system && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.deleteBotCommand(cmd.id);
                                  await onRefresh();
                                  onNotify('تم حذف الأمر المخصص.', 'info');
                                }}
                                title="حذف الأمر"
                                className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
