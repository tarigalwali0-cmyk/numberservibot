import { useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Columns2,
  Eye,
  Monitor,
  Radio,
  RotateCcw,
  Save,
  Send,
  Smartphone,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import { formatUsdPrice, roundUsdPrecision } from '../../shared/currencies';
import { api } from '../api';
import type { OrderRecord, ServiceRecord } from '../types';
import type { NotifyFn } from '../utils/toastQueue';
import {
  buildChannelBroadcastKeyboard,
  CHANNEL_BROADCAST_PRESETS,
  CHANNEL_BROADCAST_VARIABLES,
  CHANNEL_TEMPLATE_SETTING_KEYS,
  DEFAULT_CHANNEL_BOT_BUTTON_LABEL,
  DEFAULT_CHANNEL_BROADCAST_TEMPLATE,
  DEFAULT_CHANNEL_ORDER_BUTTON_LABEL,
  parseTelegramPreviewLine,
  renderChannelBroadcastMessage,
  resolveChannelBroadcastConfig,
  type ChannelButtonLayout,
  type ChannelPreviewInlineButton,
} from '../../shared/channelBroadcastTemplate';

interface Props {
  settings: Record<string, string>;
  publicChannelId: string;
  botUsername: string;
  services: ServiceRecord[];
  onRefresh: () => Promise<void>;
  onNotify: NotifyFn;
}

type PreviewViewportMode = 'both' | 'desktop' | 'mobile';

function renderTelegramMessageLines(text: string, compact = false) {
  const lines = text.split('\n');
  return (
    <div className={`space-y-0.5 leading-relaxed ${compact ? 'text-[12.5px]' : 'text-[13.5px]'}`}>
      {lines.map((line, lineIdx) => {
        if (!line.trim()) {
          return <div key={lineIdx} className="h-2" aria-hidden="true" />;
        }
        const tokens = parseTelegramPreviewLine(line);
        return (
          <div key={lineIdx} className="break-words text-[#f5f5f5]">
            {tokens.map((tok, tokIdx) => {
              if (tok.type === 'bold') {
                return (
                  <strong key={tokIdx} className="font-bold text-white">
                    {tok.text}
                  </strong>
                );
              }
              if (tok.type === 'code') {
                return (
                  <code
                    key={tokIdx}
                    dir="ltr"
                    className="rounded bg-[#0e1621]/90 px-1.5 py-0.5 font-mono text-[0.9em] text-[#7cc4fa]"
                  >
                    {tok.text}
                  </code>
                );
              }
              if (tok.type === 'link') {
                return (
                  <span
                    key={tokIdx}
                    dir="ltr"
                    className="inline-block break-all text-[#64b5f6] underline decoration-[#64b5f6]/50 underline-offset-2"
                  >
                    {tok.text}
                  </span>
                );
              }
              return <span key={tokIdx}>{tok.text}</span>;
            })}
          </div>
        );
      })}
    </div>
  );
}

export default function ChannelTemplateEditor({
  settings,
  publicChannelId,
  botUsername,
  services,
  onRefresh,
  onNotify,
}: Props) {
  const initialConfig = useMemo(
    () =>
      resolveChannelBroadcastConfig({
        ...settings,
        public_channel_id: settings.public_channel_id || publicChannelId,
      }),
    [settings, publicChannelId]
  );

  const [channelIdDraft, setChannelIdDraft] = useState(
    initialConfig.publicChannelId || publicChannelId
  );
  const [enabledDraft, setEnabledDraft] = useState(initialConfig.enabled);
  const [templateDraft, setTemplateDraft] = useState(initialConfig.template);
  const [orderBtnEnabledDraft, setOrderBtnEnabledDraft] = useState(
    initialConfig.orderButtonEnabled
  );
  const [orderBtnLabelDraft, setOrderBtnLabelDraft] = useState(
    initialConfig.orderButtonLabel
  );
  const [botBtnEnabledDraft, setBotBtnEnabledDraft] = useState(initialConfig.botButtonEnabled);
  const [botBtnLabelDraft, setBotBtnLabelDraft] = useState(initialConfig.botButtonLabel);
  const [buttonLayoutDraft, setButtonLayoutDraft] = useState<ChannelButtonLayout>(
    initialConfig.buttonLayout
  );

  const [previewMode, setPreviewMode] = useState<PreviewViewportMode>('both');
  const [sampleServiceId, setSampleServiceId] = useState<number>(services[0]?.id ?? 1);
  const [sampleQuantity, setSampleQuantity] = useState<string>('1');
  const [sampleStatus, setSampleStatus] = useState<OrderRecord['status']>('completed');
  const [inspectedButton, setInspectedButton] = useState<ChannelPreviewInlineButton | null>(null);

  const [saving, setSaving] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [lastInsertedToken, setLastInsertedToken] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const selectedService = useMemo(
    () => services.find((s) => s.id === sampleServiceId) ?? services[0] ?? null,
    [services, sampleServiceId]
  );

  const resolvedSampleQty = Math.max(1, Number.parseInt(sampleQuantity, 10) || 1);
  const resolvedSampleCost = useMemo(() => {
    if (!selectedService) return 0.5;
    if (selectedService.api_type === 'smm') {
      return roundUsdPrecision((selectedService.price * resolvedSampleQty) / 1000) || selectedService.price;
    }
    return roundUsdPrecision(selectedService.price * resolvedSampleQty);
  }, [selectedService, resolvedSampleQty]);

  const renderedPreviewText = useMemo(
    () =>
      renderChannelBroadcastMessage(templateDraft, {
        orderId: 42,
        serviceId: selectedService?.id ?? 1,
        serviceName: selectedService?.name ?? 'رقم واتساب أمريكي (+1) مع كود تفعيل فوري',
        apiType: selectedService?.api_type ?? 'sms',
        providerName: selectedService?.provider_name ?? 'Hero-SMS',
        cost: resolvedSampleCost,
        quantity: resolvedSampleQty,
        status: sampleStatus,
        customerName: 'أحمد محمد',
        botUsername,
        createdAt: '2026-12-13T15:30:00.000Z',
      }),
    [templateDraft, selectedService, resolvedSampleCost, resolvedSampleQty, sampleStatus, botUsername]
  );

  const previewKeyboard = useMemo(
    () =>
      buildChannelBroadcastKeyboard(
        {
          orderButtonEnabled: orderBtnEnabledDraft,
          orderButtonLabel: orderBtnLabelDraft,
          botButtonEnabled: botBtnEnabledDraft,
          botButtonLabel: botBtnLabelDraft,
          buttonLayout: buttonLayoutDraft,
        },
        {
          botUsername,
          serviceId: selectedService?.id ?? 1,
          serviceName: selectedService?.name ?? 'رقم واتساب أمريكي',
          priceUsd: resolvedSampleCost,
        }
      ),
    [
      orderBtnEnabledDraft,
      orderBtnLabelDraft,
      botBtnEnabledDraft,
      botBtnLabelDraft,
      buttonLayoutDraft,
      botUsername,
      selectedService,
      resolvedSampleCost,
    ]
  );

  const channelDisplayTitle = channelIdDraft.trim() || '@numberservicbot_channel';

  const insertVariableAtCursor = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setTemplateDraft((prev) => (prev ? `${prev} ${token}` : token));
      setLastInsertedToken(token);
      return;
    }

    const start = el.selectionStart ?? templateDraft.length;
    const end = el.selectionEnd ?? templateDraft.length;
    const before = templateDraft.slice(0, start);
    const after = templateDraft.slice(end);
    const nextValue = `${before}${token}${after}`;
    setTemplateDraft(nextValue);
    setLastInsertedToken(token);

    requestAnimationFrame(() => {
      el.focus();
      const nextPos = start + token.length;
      el.setSelectionRange(nextPos, nextPos);
    });
  };

  const applyPreset = (presetId: string) => {
    const preset = CHANNEL_BROADCAST_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setTemplateDraft(preset.template);
    setOrderBtnLabelDraft(preset.orderButtonLabel);
    setBotBtnLabelDraft(preset.botButtonLabel);
    setButtonLayoutDraft(preset.buttonLayout);
    setOrderBtnEnabledDraft(true);
    setBotBtnEnabledDraft(true);
    onNotify(`تم تطبيق «${preset.title}» في المحرر — اضغط حفظ لتثبيت التعديلات.`, 'info');
  };

  const handleResetDefaults = () => {
    setEnabledDraft(true);
    setTemplateDraft(DEFAULT_CHANNEL_BROADCAST_TEMPLATE);
    setOrderBtnEnabledDraft(true);
    setOrderBtnLabelDraft(DEFAULT_CHANNEL_ORDER_BUTTON_LABEL);
    setBotBtnEnabledDraft(true);
    setBotBtnLabelDraft(DEFAULT_CHANNEL_BOT_BUTTON_LABEL);
    setButtonLayoutDraft('row');
    onNotify('تمت استعادة القالب الافتراضي في المحرر.', 'info');
  };

  const handleSaveSettings = async () => {
    const cleanTemplate = templateDraft.trim() || DEFAULT_CHANNEL_BROADCAST_TEMPLATE;
    setSaving(true);
    try {
      await api.updateSettings({
        [CHANNEL_TEMPLATE_SETTING_KEYS.channelId]: channelIdDraft.trim(),
        [CHANNEL_TEMPLATE_SETTING_KEYS.enabled]: enabledDraft ? '1' : '0',
        [CHANNEL_TEMPLATE_SETTING_KEYS.template]: cleanTemplate,
        [CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonEnabled]: orderBtnEnabledDraft ? '1' : '0',
        [CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonLabel]:
          orderBtnLabelDraft.trim() || DEFAULT_CHANNEL_ORDER_BUTTON_LABEL,
        [CHANNEL_TEMPLATE_SETTING_KEYS.botButtonEnabled]: botBtnEnabledDraft ? '1' : '0',
        [CHANNEL_TEMPLATE_SETTING_KEYS.botButtonLabel]:
          botBtnLabelDraft.trim() || DEFAULT_CHANNEL_BOT_BUTTON_LABEL,
        [CHANNEL_TEMPLATE_SETTING_KEYS.buttonLayout]: buttonLayoutDraft,
      });
      await onRefresh();
      onNotify('تم حفظ قالب إشعارات القناة العامة والأزرار بنجاح في قاعدة البيانات.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حفظ قالب القناة.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    setSendingTest(true);
    try {
      const res = await api.sendTestChannelTemplate({
        channelId: channelIdDraft.trim(),
        template: templateDraft,
        orderButtonEnabled: orderBtnEnabledDraft,
        orderButtonLabel: orderBtnLabelDraft,
        botButtonEnabled: botBtnEnabledDraft,
        botButtonLabel: botBtnLabelDraft,
        buttonLayout: buttonLayoutDraft,
        serviceId: selectedService?.id ?? 1,
        serviceName: selectedService?.name,
        priceUsd: resolvedSampleCost,
        quantity: resolvedSampleQty,
        status: sampleStatus,
      });
      if (res.sent) {
        onNotify(`تم إرسال رسالة تجريبية للقناة (${res.channelId}) بنجاح.`, 'success');
      } else {
        onNotify(res.error || 'تم تجهيز المعاينة ولكن تعذر الإرسال المباشر.', 'warning');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'فشل اختبار إرسال رسالة القناة.', 'error');
    } finally {
      setSendingTest(false);
    }
  };

  const renderPreviewButtons = (compact = false) => {
    if (previewKeyboard.length === 0) return null;
    return (
      <div className="mt-1.5 space-y-1.5">
        {previewKeyboard.map((row, rIdx) => (
          <div
            key={rIdx}
            className={`grid gap-1.5 ${row.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
          >
            {row.map((btn, bIdx) => (
              <button
                key={`${rIdx}-${bIdx}-${btn.kind}`}
                type="button"
                onClick={() => setInspectedButton(btn)}
                title={btn.url}
                className={`group relative flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#2f4b6e]/70 bg-[#22354a]/95 px-2.5 text-center font-semibold text-white transition hover:border-[#4c79ad] hover:bg-[#2a425c] ${
                  compact ? 'min-h-[36px] text-[11.5px]' : 'min-h-[40px] text-xs'
                }`}
              >
                <span className="truncate">{btn.text}</span>
                <ArrowUpRight className="h-3 w-3 shrink-0 text-[#7cc4fa] opacity-80 transition group-hover:opacity-100" />
              </button>
            ))}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Top Action & Channel Binding Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-500/30 bg-sky-500/15 text-sky-400">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-white">
                محرر رسالة القناة العامة التلقائية
              </h3>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-400">
                خصّص نص إشعارات الشراء التي تُرسل تلقائياً إلى القناة مع المتغيرات الحية والأزرار
                المضمنة لطلب الخدمة مباشرة داخل البوت.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setEnabledDraft((v) => !v)}
              aria-pressed={enabledDraft}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                enabledDraft
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
              }`}
            >
              {enabledDraft ? (
                <ToggleRight className="h-4 w-4" />
              ) : (
                <ToggleLeft className="h-4 w-4" />
              )}
              <span>{enabledDraft ? 'النشر التلقائي مفعّل' : 'النشر التلقائي متوقف'}</span>
            </button>

            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>استعادة الافتراضي</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSendTest()}
              disabled={sendingTest}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3.5 py-2 text-xs font-bold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{sendingTest ? 'جاري الاختبار...' : 'إرسال تجريبي للقناة'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSaveSettings()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'جاري الحفظ...' : 'حفظ قالب القناة'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Split Workspace: Visual Editor + Live Mobile/Desktop Preview */}
      <div className="grid gap-6 xl:grid-cols-12 xl:items-start">
        {/* LEFT/FIRST COLUMN: VISUAL TEMPLATE & INLINE BUTTON EDITOR */}
        <div className="space-y-5 rounded-2xl border border-slate-800 bg-slate-900 p-5 xl:col-span-6">
          {/* Channel ID + Quick Presets */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="channel-template-target-id"
                className="mb-1.5 block text-xs font-bold text-slate-300"
              >
                معرّف القناة العامة المستهدفة
              </label>
              <input
                id="channel-template-target-id"
                type="text"
                dir="ltr"
                value={channelIdDraft}
                onChange={(e) => setChannelIdDraft(e.target.value)}
                placeholder="-1006030566028 أو @channel"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-bold text-slate-300">
                قوالب جاهزة سريعة
              </span>
              <div className="flex flex-wrap gap-1.5">
                {CHANNEL_BROADCAST_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyPreset(preset.id)}
                    title={preset.subtitle}
                    className="whitespace-nowrap shrink-0 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-amber-400/60 hover:text-amber-300"
                  >
                    {preset.title}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Message Template Textarea */}
          <div className="space-y-2.5 border-t border-slate-800 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="channel-broadcast-template-textarea"
                className="text-xs font-bold text-white"
              >
                نص قالب إشعار القناة (يدعم تنسيق *غامق* و `كود`)
              </label>
              <div className="flex items-center gap-2 text-[11px] text-slate-400">
                <span className="font-mono tabular-nums">{templateDraft.length} / 3000 حرف</span>
                {lastInsertedToken && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-400" dir="ltr">
                      أُدرج {lastInsertedToken}
                    </span>
                  </>
                )}
              </div>
            </div>

            <textarea
              id="channel-broadcast-template-textarea"
              ref={textareaRef}
              rows={9}
              value={templateDraft}
              onChange={(e) => setTemplateDraft(e.target.value)}
              placeholder="اكتب نص رسالة القناة وأدرج المتغيرات الحية أدناه..."
              className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3.5 text-sm leading-relaxed text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
            />

            {/* Clickable Live Variable Tags */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-300">
                المتغيرات الحية (اضغط على أي متغير لإدراجه عند موضع المؤشر):
              </div>
              <div className="flex flex-wrap gap-2">
                {CHANNEL_BROADCAST_VARIABLES.map((variable) => (
                  <button
                    key={variable.key}
                    type="button"
                    onClick={() => insertVariableAtCursor(variable.token)}
                    title={`${variable.description} — مثال: ${variable.sampleValue}`}
                    aria-label={`إدراج متغير ${variable.label} ${variable.token}`}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs transition hover:border-sky-500 hover:bg-slate-800"
                  >
                    <span className="font-semibold text-slate-200">{variable.label}</span>
                    <code
                      dir="ltr"
                      className="font-mono text-[11px] font-semibold text-sky-300"
                    >
                      {variable.token}
                    </code>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Inline Buttons Configuration */}
          <div className="space-y-4 border-t border-slate-800 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-white">
                  الأزرار المضمنة أسفل رسالة القناة (Inline Buttons)
                </h4>
                <p className="text-[11px] text-slate-400">
                  تنقل العميل مباشرة لفتح الخدمة أو البوت في محادثة البوت الخاصة وليس داخل القناة.
                </p>
              </div>

              <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => setButtonLayoutDraft('row')}
                  className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                    buttonLayoutDraft === 'row'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  صف واحد (جنباً لجنب)
                </button>
                <button
                  type="button"
                  onClick={() => setButtonLayoutDraft('stacked')}
                  className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                    buttonLayoutDraft === 'stacked'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  عمودي (سطر لكل زر)
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {/* Order Service Direct Deep Link Button */}
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="channel-order-btn-label"
                    className="text-xs font-bold text-white"
                  >
                    زر طلب الخدمة المباشر
                  </label>
                  <button
                    type="button"
                    onClick={() => setOrderBtnEnabledDraft((v) => !v)}
                    aria-pressed={orderBtnEnabledDraft}
                    className={`whitespace-nowrap shrink-0 rounded-md px-2 py-0.5 text-[11px] font-bold ${
                      orderBtnEnabledDraft
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {orderBtnEnabledDraft ? 'مفعّل' : 'مخفي'}
                  </button>
                </div>
                <input
                  id="channel-order-btn-label"
                  type="text"
                  maxLength={64}
                  value={orderBtnLabelDraft}
                  onChange={(e) => setOrderBtnLabelDraft(e.target.value)}
                  placeholder={DEFAULT_CHANNEL_ORDER_BUTTON_LABEL}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
                <div className="truncate font-mono text-[10px] text-sky-400" dir="ltr">
                  {`https://t.me/${botUsername}?start=svc_${selectedService?.id ?? 1}`}
                </div>
              </div>

              {/* Bot Main Link Button */}
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="channel-bot-btn-label"
                    className="text-xs font-bold text-white"
                  >
                    زر الانتقال لبوت الخدمة
                  </label>
                  <button
                    type="button"
                    onClick={() => setBotBtnEnabledDraft((v) => !v)}
                    aria-pressed={botBtnEnabledDraft}
                    className={`whitespace-nowrap shrink-0 rounded-md px-2 py-0.5 text-[11px] font-bold ${
                      botBtnEnabledDraft
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {botBtnEnabledDraft ? 'مفعّل' : 'مخفي'}
                  </button>
                </div>
                <input
                  id="channel-bot-btn-label"
                  type="text"
                  maxLength={64}
                  value={botBtnLabelDraft}
                  onChange={(e) => setBotBtnLabelDraft(e.target.value)}
                  placeholder={DEFAULT_CHANNEL_BOT_BUTTON_LABEL}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
                <div className="truncate font-mono text-[10px] text-slate-400" dir="ltr">
                  {`https://t.me/${botUsername}`}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT/SECOND COLUMN: LIVE MOBILE & DESKTOP PREVIEW BOX */}
        <div
          data-testid="channel-live-preview-box"
          className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-5 xl:col-span-6"
        >
          {/* Preview Toolbar: Viewport Switcher & Sample Data */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-sky-400" />
              <h4 className="text-sm font-extrabold text-white">
                المعاينة الحية على تيليجرام
              </h4>
            </div>

            <div
              role="group"
              aria-label="وضع معاينة الجهاز"
              className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1"
            >
              <button
                type="button"
                onClick={() => setPreviewMode('both')}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                  previewMode === 'both'
                    ? 'bg-amber-400 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                <span>موبايل + سطح المكتب</span>
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('desktop')}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                  previewMode === 'desktop'
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
                <span>سطح المكتب</span>
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('mobile')}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                  previewMode === 'mobile'
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                <span>موبايل</span>
              </button>
            </div>
          </div>

          {/* Sample Data Selector for Live Substitution */}
          <div className="grid gap-2.5 rounded-xl border border-slate-800 bg-slate-950 p-3 sm:grid-cols-12">
            <div className="sm:col-span-6">
              <label
                htmlFor="preview-sample-service"
                className="mb-1 block text-[11px] font-semibold text-slate-400"
              >
                خدمة تجريبية للمعاينة
              </label>
              <select
                id="preview-sample-service"
                value={selectedService?.id ?? ''}
                onChange={(e) => setSampleServiceId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                {services.length === 0 ? (
                  <option value="1">رقم واتساب أمريكي (+1)</option>
                ) : (
                  services.map((svc) => (
                    <option key={svc.id} value={svc.id}>
                      {svc.name} (${formatUsdPrice(svc.price)})
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="preview-sample-qty"
                className="mb-1 block text-[11px] font-semibold text-slate-400"
              >
                الكمية
              </label>
              <input
                id="preview-sample-qty"
                type="number"
                min={1}
                value={sampleQuantity}
                onChange={(e) => setSampleQuantity(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono tabular-nums text-xs text-white focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-4">
              <label
                htmlFor="preview-sample-status"
                className="mb-1 block text-[11px] font-semibold text-slate-400"
              >
                حالة الطلب
              </label>
              <select
                id="preview-sample-status"
                value={sampleStatus}
                onChange={(e) => setSampleStatus(e.target.value as OrderRecord['status'])}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                <option value="completed">✅ مكتمل</option>
                <option value="processing">⚙️ قيد التنفيذ</option>
                <option value="pending">⏳ قيد الانتظار</option>
                <option value="cancelled">❌ ملغي ومسترد</option>
              </select>
            </div>
          </div>

          {/* Preview Canvases */}
          <div className="space-y-5">
            {/* DESKTOP TELEGRAM PREVIEW */}
            {(previewMode === 'both' || previewMode === 'desktop') && (
              <div data-testid="telegram-preview-desktop" className="space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1.5 font-bold text-slate-200">
                    <Monitor className="h-3.5 w-3.5 text-sky-400" />
                    معاينة سطح المكتب (Telegram Desktop)
                  </span>
                  <span className="font-mono text-[11px] tabular-nums">1440px Frame</span>
                </div>

                <div className="overflow-hidden rounded-xl border border-[#233346] bg-[#0e1621] shadow-lg">
                  {/* Desktop Window Header */}
                  <div className="flex items-center justify-between border-b border-[#1c2938] bg-[#17212b] px-4 py-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#2b5278] text-xs font-extrabold text-white">
                        NS
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-bold text-white">
                          قناة إشعارات البوت العامة
                        </div>
                        <div className="truncate font-mono text-[10px] text-[#7f91a4]" dir="ltr">
                          {channelDisplayTitle} · 1,240 subscribers
                        </div>
                      </div>
                    </div>
                    <span className="font-mono text-[10px] text-[#7f91a4]">Telegram Desktop</span>
                  </div>

                  {/* Desktop Chat Area */}
                  <div className="bg-[radial-gradient(circle_at_top_right,#172536_0%,#0e1621_70%)] p-4">
                    <div className="max-w-[460px]">
                      <div className="rounded-xl border border-[#223244] bg-[#182533] px-4 py-3 shadow-sm">
                        <div className="mb-1.5 text-[11px] font-bold text-[#64b5f6]">
                          Number Servi Channel
                        </div>
                        {renderTelegramMessageLines(renderedPreviewText, false)}
                        <div className="mt-2 flex items-center justify-end gap-2 font-mono text-[10px] tabular-nums text-[#7f91a4]">
                          <span>👁 148</span>
                          <span>15:31</span>
                        </div>
                      </div>
                      {renderPreviewButtons(false)}
                    </div>
                  </div>

                  {/* Desktop Channel Footer */}
                  <div className="border-t border-[#1c2938] bg-[#17212b] py-2 text-center text-[11px] font-semibold tracking-wide text-[#64b5f6]">
                    كتم إشعارات القناة
                  </div>
                </div>
              </div>
            )}

            {/* MOBILE TELEGRAM PREVIEW */}
            {(previewMode === 'both' || previewMode === 'mobile') && (
              <div data-testid="telegram-preview-mobile" className="space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1.5 font-bold text-slate-200">
                    <Smartphone className="h-3.5 w-3.5 text-emerald-400" />
                    معاينة الموبايل (Telegram Mobile)
                  </span>
                  <span className="font-mono text-[11px] tabular-nums">340px Frame</span>
                </div>

                <div className="mx-auto w-full max-w-[340px] overflow-hidden rounded-[26px] border-2 border-slate-700 bg-[#0e1621] shadow-xl">
                  {/* Mobile Status Bar */}
                  <div
                    dir="ltr"
                    className="flex items-center justify-between bg-[#17212b] px-5 pt-2 pb-1 font-mono text-[10px] tabular-nums text-slate-300"
                  >
                    <span>9:41</span>
                    <span>5G · 100%</span>
                  </div>

                  {/* Mobile Telegram Channel Header */}
                  <div className="flex items-center justify-between border-b border-[#1c2938] bg-[#17212b] px-3.5 py-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#2b5278] text-[10px] font-extrabold text-white">
                        NS
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-bold text-white">
                          قناة البوت العامة
                        </div>
                        <div className="truncate font-mono text-[10px] text-[#7f91a4]" dir="ltr">
                          {channelDisplayTitle}
                        </div>
                      </div>
                    </div>
                    <span className="text-[10px] text-[#7f91a4]">مشترك</span>
                  </div>

                  {/* Mobile Chat Area */}
                  <div className="bg-[#0e1621] p-3">
                    <div className="rounded-xl border border-[#223244] bg-[#182533] px-3 py-2.5">
                      <div className="mb-1 text-[10.5px] font-bold text-[#64b5f6]">
                        Number Servi Channel
                      </div>
                      {renderTelegramMessageLines(renderedPreviewText, true)}
                      <div className="mt-1.5 flex items-center justify-end gap-2 font-mono text-[9.5px] tabular-nums text-[#7f91a4]">
                        <span>👁 148</span>
                        <span>15:31</span>
                      </div>
                    </div>
                    {renderPreviewButtons(true)}
                  </div>

                  {/* Mobile Channel Bottom Bar */}
                  <div className="border-t border-[#1c2938] bg-[#17212b] py-2 text-center text-[11px] font-semibold text-[#64b5f6]">
                    كتم الإشعارات
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Interactive Button Deep-Link Inspector */}
          {inspectedButton && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/35 bg-sky-950/20 px-3.5 py-2.5 text-xs">
              <div className="space-y-0.5 min-w-0">
                <div className="font-bold text-white">
                  معاينة وجهة الزر: {inspectedButton.text}
                </div>
                <div className="truncate font-mono text-[11px] text-sky-300" dir="ltr">
                  {inspectedButton.url}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedButton(null)}
                className="whitespace-nowrap shrink-0 rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                إخفاء
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
