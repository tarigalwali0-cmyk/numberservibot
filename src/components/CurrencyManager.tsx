import React, { useMemo, useState } from 'react';
import {
  Check,
  Coins,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatCurrencyAmount,
  type CurrencyConfig,
  type CurrencySymbolPosition,
} from '../../shared/currencies';
import { api } from '../api';
import type { BotMenuButtonRecord } from '../types';
import type { NotifyFn } from '../utils/toastQueue';

interface Props {
  currencies: CurrencyConfig[];
  botButtons: BotMenuButtonRecord[];
  onRefresh: () => Promise<void>;
  onNotify: NotifyFn;
}

const POPULAR_CURRENCY_PRESETS: Array<{
  code: string;
  name: string;
  symbol: string;
  buttonLabel: string;
  ratePerUsd: string;
  decimals: number;
  symbolPosition: CurrencySymbolPosition;
}> = [
  {
    code: 'AED',
    name: 'درهم إماراتي 🇦🇪',
    symbol: 'د.إ',
    buttonLabel: 'درهم إماراتي 🇦🇪 (د.إ)',
    ratePerUsd: '3.67',
    decimals: 2,
    symbolPosition: 'suffix',
  },
  {
    code: 'EGP',
    name: 'جنيه مصري 🇪🇬',
    symbol: 'ج.م',
    buttonLabel: 'جنيه مصري 🇪🇬 (ج.م)',
    ratePerUsd: '49.5',
    decimals: 2,
    symbolPosition: 'suffix',
  },
  {
    code: 'IQD',
    name: 'دينار عراقي 🇮🇶',
    symbol: 'د.ع',
    buttonLabel: 'دينار عراقي 🇮🇶 (د.ع)',
    ratePerUsd: '1310',
    decimals: 0,
    symbolPosition: 'suffix',
  },
  {
    code: 'KWD',
    name: 'دينار كويتي 🇰🇼',
    symbol: 'د.ك',
    buttonLabel: 'دينار كويتي 🇰🇼 (د.ك)',
    ratePerUsd: '0.31',
    decimals: 2,
    symbolPosition: 'suffix',
  },
  {
    code: 'JOD',
    name: 'دينار أردني 🇯🇴',
    symbol: 'د.أ',
    buttonLabel: 'دينار أردني 🇯🇴 (د.أ)',
    ratePerUsd: '0.71',
    decimals: 2,
    symbolPosition: 'suffix',
  },
];

export default function CurrencyManager({ currencies, botButtons, onRefresh, onNotify }: Props) {
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    name: string;
    symbol: string;
    buttonLabel: string;
    ratePerUsd: string;
    decimals: string;
    symbolPosition: CurrencySymbolPosition;
  }>({
    name: '',
    symbol: '',
    buttonLabel: '',
    ratePerUsd: '1',
    decimals: '2',
    symbolPosition: 'suffix',
  });

  // New currency form state
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newSymbol, setNewSymbol] = useState('');
  const [newButtonLabel, setNewButtonLabel] = useState('');
  const [newRate, setNewRate] = useState('');
  const [newDecimals, setNewDecimals] = useState('2');
  const [newSymbolPosition, setNewSymbolPosition] = useState<CurrencySymbolPosition>('suffix');
  const [submitting, setSubmitting] = useState(false);
  const [busyCode, setBusyCode] = useState<string | null>(null);
  const [addingMenuBtn, setAddingMenuBtn] = useState(false);
  const [previewSelectedCode, setPreviewSelectedCode] = useState<string>('YER_N');

  const activeCurrencies = useMemo(() => currencies.filter((c) => c.isActive), [currencies]);
  const defaultCurrency = useMemo(
    () => currencies.find((c) => c.isDefault) ?? currencies[0],
    [currencies]
  );

  const previewCurrency = useMemo(
    () =>
      activeCurrencies.find((c) => c.code === previewSelectedCode) ??
      defaultCurrency ??
      currencies[0],
    [activeCurrencies, currencies, defaultCurrency, previewSelectedCode]
  );

  const existingCurrencyMenuBtn = useMemo(
    () =>
      botButtons.find(
        (b) => b.target_type === 'builtin' && b.target_value.trim() === 'currency_menu'
      ) ?? null,
    [botButtons]
  );

  const startEdit = (c: CurrencyConfig) => {
    setEditingCode(c.code);
    setEditDraft({
      name: c.name,
      symbol: c.symbol,
      buttonLabel: c.buttonLabel,
      ratePerUsd: String(c.ratePerUsd),
      decimals: String(c.decimals),
      symbolPosition: c.symbolPosition,
    });
  };

  const handleSaveEdit = async (code: string) => {
    setBusyCode(code);
    try {
      const rateNum = code === 'USD' ? 1 : Number.parseFloat(editDraft.ratePerUsd);
      await api.updateCurrency(code, {
        name: editDraft.name.trim(),
        symbol: editDraft.symbol.trim(),
        buttonLabel: editDraft.buttonLabel.trim() || `${editDraft.name.trim()} (${editDraft.symbol.trim()})`,
        ratePerUsd: rateNum,
        decimals: Number.parseInt(editDraft.decimals, 10) || 0,
        symbolPosition: editDraft.symbolPosition,
      });
      setEditingCode(null);
      await onRefresh();
      onNotify(`تم تحديث إعدادات العملة (${code}) وسعر الصرف بنجاح.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر حفظ تعديلات العملة.', 'error');
    } finally {
      setBusyCode(null);
    }
  };

  const handleCreateCurrency = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const cleanName = newName.trim();
      const cleanSymbol = newSymbol.trim();
      const res = await api.upsertCurrency({
        code: newCode.trim().toUpperCase(),
        name: cleanName,
        symbol: cleanSymbol,
        buttonLabel: newButtonLabel.trim() || `${cleanName} (${cleanSymbol})`,
        ratePerUsd: Number.parseFloat(newRate),
        decimals: Number.parseInt(newDecimals, 10) || 2,
        symbolPosition: newSymbolPosition,
        isActive: true,
      });
      setNewCode('');
      setNewName('');
      setNewSymbol('');
      setNewButtonLabel('');
      setNewRate('');
      setNewDecimals('2');
      setNewSymbolPosition('suffix');
      setPreviewSelectedCode(res.currency.code);
      await onRefresh();
      onNotify(`تمت إضافة العملة «${res.currency.name}» بسعر صرف ${res.currency.ratePerUsd} مقابل الدولار.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إضافة العملة الجديدة.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnsureMainMenuButton = async () => {
    setAddingMenuBtn(true);
    try {
      if (existingCurrencyMenuBtn) {
        if (!existingCurrencyMenuBtn.is_active) {
          await api.updateBotButton(existingCurrencyMenuBtn.id, { is_active: true });
          await onRefresh();
          onNotify('تم تفعيل زر «تغيير العملة» في القائمة الرئيسية للبوت.');
        } else {
          onNotify('زر «تغيير العملة» ظاهر ومفعّل بالفعل في القائمة الرئيسية للبوت.', 'info');
        }
      } else {
        await api.createBotButton({
          label: '💲 تغيير العملة',
          target_type: 'builtin',
          target_value: 'currency_menu',
          row_width: 'full',
          is_active: true,
        });
        await onRefresh();
        onNotify('تمت إضافة زر «💲 تغيير العملة» إلى القائمة الرئيسية للبوت بنجاح.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إضافة الزر للقائمة الرئيسية.', 'error');
    } finally {
      setAddingMenuBtn(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Summary & Quick Integration Header */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900 p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Coins className="h-4 w-4 text-amber-400" />
            <span>العملة المحاسبية الأساسية: الدولار الأمريكي (USD = 1.00)</span>
          </div>
          <p className="text-xs text-slate-400">
            يتم احتساب الأرصدة والخصومات بدقة بالدولار، بينما يختار العميل عملته المفضلة عبر أمر{' '}
            <code className="font-mono text-sky-300" dir="ltr">/currency</code> أو زر تغيير العملة فتظهر جميع الأسعار والأرصدة محوّلة تلقائياً.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={addingMenuBtn}
            onClick={() => void handleEnsureMainMenuButton()}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap transition ${
              existingCurrencyMenuBtn?.is_active
                ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
            }`}
          >
            {existingCurrencyMenuBtn?.is_active ? (
              <>
                <Check className="h-3.5 w-3.5" />
                <span>زر تغيير العملة مضاف بالقائمة</span>
              </>
            ) : (
              <>
                <Plus className="h-3.5 w-3.5" />
                <span>إضافة زر «💲 تغيير العملة» للقائمة الرئيسية</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={async () => {
              try {
                await api.resetCurrencies();
                await onRefresh();
                onNotify('تمت استعادة العملات الافتراضية (USD / SAR / YER_N / YER_S).');
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'تعذر استعادة الافتراضي.', 'error');
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>استعادة الافتراضي</span>
          </button>
        </div>
      </div>

      {/* Main Grid: Configured Currencies List + Telegram Preview */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Currencies Table / Rows */}
        <div className="xl:col-span-8 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-white">
                العملات المفعّلة وأسعار الصرف ({currencies.length})
              </h3>
              <p className="text-xs text-slate-400">
                عدّل سعر الصرف مقابل $1 أو نص الزر الذي يظهر للعملاء في تيليجرام.
              </p>
            </div>
            <div className="text-xs text-slate-400 font-mono tabular-nums">
              {activeCurrencies.length} نشطة · الافتراضية: {defaultCurrency?.code ?? 'USD'}
            </div>
          </div>

          <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-950">
            {currencies.map((c) => {
              const isEditing = editingCode === c.code;
              const isBusy = busyCode === c.code;
              const samplePrice = formatCurrencyAmount(0.7, c);
              return (
                <div key={c.code} className="p-4 space-y-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
                        <span>{c.name}</span>
                        <span className="font-mono text-xs text-slate-400" dir="ltr">
                          {c.code}
                        </span>
                        {c.isDefault && (
                          <span className="text-xs font-semibold text-amber-400">
                            · الافتراضية
                          </span>
                        )}
                        {!c.isActive && (
                          <span className="text-xs font-semibold text-rose-400">
                            · مخفية
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span>
                          نص الزر:{' '}
                          <strong className="text-slate-200">{c.buttonLabel}</strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-sky-300" dir="ltr">
                          $1 = {c.ratePerUsd} {c.symbol}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-emerald-400">
                          $0.70 ← {samplePrice}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {!c.isDefault && c.isActive && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setBusyCode(c.code);
                            try {
                              await api.updateCurrency(c.code, { isDefault: true });
                              await onRefresh();
                              onNotify(`تم تعيين «${c.name}» كعملة افتراضية للعملاء الجدد.`);
                            } catch (err) {
                              onNotify(
                                err instanceof Error ? err.message : 'تعذر تعيين العملة الافتراضية.',
                                'error'
                              );
                            } finally {
                              setBusyCode(null);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 whitespace-nowrap"
                        >
                          <Star className="h-3.5 w-3.5" /> تعيين افتراضية
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isBusy || c.isDefault}
                        title={c.isDefault ? 'لا يمكن إخفاء العملة الافتراضية' : undefined}
                        onClick={async () => {
                          setBusyCode(c.code);
                          try {
                            await api.updateCurrency(c.code, { isActive: !c.isActive });
                            await onRefresh();
                            onNotify(
                              c.isActive
                                ? `تم إخفاء عملة ${c.name} من البوت.`
                                : `تم تفعيل عملة ${c.name} في البوت.`
                            );
                          } catch (err) {
                            onNotify(
                              err instanceof Error ? err.message : 'تعذر تغيير حالة العملة.',
                              'error'
                            );
                          } finally {
                            setBusyCode(null);
                          }
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold whitespace-nowrap disabled:opacity-40 ${
                          c.isActive
                            ? 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                            : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                        }`}
                      >
                        {c.isActive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        <span>{c.isActive ? 'إخفاء' : 'تفعيل'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => (isEditing ? setEditingCode(null) : startEdit(c))}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-sky-300 hover:bg-slate-700 whitespace-nowrap"
                      >
                        <Pencil className="h-3.5 w-3.5" /> تعديل
                      </button>

                      {c.code !== 'USD' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          aria-label={`حذف ${c.name}`}
                          onClick={async () => {
                            setBusyCode(c.code);
                            try {
                              await api.deleteCurrency(c.code);
                              await onRefresh();
                              onNotify(`تم حذف العملة ${c.name}.`);
                            } catch (err) {
                              onNotify(
                                err instanceof Error ? err.message : 'تعذر حذف العملة.',
                                'error'
                              );
                            } finally {
                              setBusyCode(null);
                            }
                          }}
                          className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15 disabled:opacity-40"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditing && (
                    <div className="grid gap-3 border-t border-slate-800 pt-3 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">اسم العملة</label>
                        <input
                          type="text"
                          value={editDraft.name}
                          onChange={(e) => setEditDraft((p) => ({ ...p, name: e.target.value }))}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">رمز العرض</label>
                        <input
                          type="text"
                          value={editDraft.symbol}
                          onChange={(e) => setEditDraft((p) => ({ ...p, symbol: e.target.value }))}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">
                          سعر الصرف مقابل $1
                        </label>
                        <input
                          type="number"
                          step="0.00001"
                          min="0.00001"
                          disabled={c.code === 'USD'}
                          value={editDraft.ratePerUsd}
                          onChange={(e) =>
                            setEditDraft((p) => ({ ...p, ratePerUsd: e.target.value }))
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs tabular-nums text-emerald-300 disabled:opacity-60"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[11px] text-slate-400">
                          نص زر العملة في تيليجرام
                        </label>
                        <input
                          type="text"
                          maxLength={64}
                          value={editDraft.buttonLabel}
                          onChange={(e) =>
                            setEditDraft((p) => ({ ...p, buttonLabel: e.target.value }))
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-1 block text-[11px] text-slate-400">الكسور</label>
                          <select
                            value={editDraft.decimals}
                            onChange={(e) =>
                              setEditDraft((p) => ({ ...p, decimals: e.target.value }))
                            }
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-white"
                          >
                            <option value="0">0</option>
                            <option value="1">1</option>
                            <option value="2">2</option>
                            <option value="3">3</option>
                            <option value="4">4</option>
                            <option value="5">5</option>
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] text-slate-400">موضع الرمز</label>
                          <select
                            value={editDraft.symbolPosition}
                            onChange={(e) =>
                              setEditDraft((p) => ({
                                ...p,
                                symbolPosition: e.target.value as CurrencySymbolPosition,
                              }))
                            }
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white"
                          >
                            <option value="suffix">بعد الرقم</option>
                            <option value="prefix">قبل الرقم</option>
                          </select>
                        </div>
                      </div>
                      <div className="sm:col-span-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleSaveEdit(c.code)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                        >
                          <Save className="h-3.5 w-3.5" /> حفظ التعديلات
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingCode(null)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                        >
                          <X className="h-3.5 w-3.5" /> إلغاء
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Live Telegram Preview matching screenshot */}
        <div className="xl:col-span-4 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
          <div>
            <h3 className="text-base font-bold text-white">معاينة شاشة اختيار العملة في تيليجرام</h3>
            <p className="text-xs text-slate-400">
              اضغط على أي عملة بالمعاينة لمشاهدة كيف ستظهر الأسعار والرصيد للعميل.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0d1622] p-4 space-y-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900/95 p-3.5 space-y-1.5 text-xs text-slate-100">
              <div className="font-bold text-white">💲 اختر عملتك:</div>
              <div className="text-slate-400">━━━━━━━━━━━━━━━━━━</div>
              <div>
                💳 العملة الحالية:{' '}
                <strong className="text-sky-300">{previewCurrency?.name}</strong>
              </div>
              <div className="font-mono tabular-nums">
                💵 رصيدك الحالي:{' '}
                <strong className="text-emerald-400">
                  {previewCurrency ? formatCurrencyAmount(0.015, previewCurrency) : '$0.02'}
                </strong>
              </div>
            </div>

            <div className="space-y-1.5">
              {activeCurrencies.map((c) => {
                const selected = previewCurrency?.code === c.code;
                return (
                  <button
                    key={c.code}
                    type="button"
                    onClick={() => setPreviewSelectedCode(c.code)}
                    className={`w-full rounded-lg border px-3 py-2 text-center text-xs font-bold transition ${
                      selected
                        ? 'border-emerald-500/60 bg-emerald-600/30 text-white'
                        : 'border-sky-500/25 bg-[#1b2e46] text-slate-100 hover:bg-[#233b59]'
                    }`}
                  >
                    {selected ? `✅ ${c.buttonLabel}` : c.buttonLabel}
                  </button>
                );
              })}
              <div className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-center text-xs font-bold text-slate-200">
                ⬅️ رجوع
              </div>
            </div>

            {previewCurrency && (
              <div className="rounded-xl border border-slate-800 bg-slate-900/95 p-3.5 text-xs text-slate-200 space-y-1 font-mono tabular-nums">
                <div className="font-sans text-[11px] font-semibold text-slate-400">
                  مثال رسالة تأكيد الشراء بهذه العملة:
                </div>
                <div>💲 السعر: {formatCurrencyAmount(0.7, previewCurrency)}</div>
                <div>📦 الكمية المتوفرة: 25</div>
                <div>💳 رصيدك: {formatCurrencyAmount(0.015, previewCurrency)}</div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Add New Currency Form */}
      <form
        onSubmit={handleCreateCurrency}
        className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-base font-bold text-white">إضافة عملة جديدة للبوت</h3>
            <p className="text-xs text-slate-400">
              أضف أي عملة عربية أو عالمية وحدد سعر الصرف مقابل 1 دولار أمريكي.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {POPULAR_CURRENCY_PRESETS.map((preset) => (
              <button
                key={preset.code}
                type="button"
                onClick={() => {
                  setNewCode(preset.code);
                  setNewName(preset.name);
                  setNewSymbol(preset.symbol);
                  setNewButtonLabel(preset.buttonLabel);
                  setNewRate(preset.ratePerUsd);
                  setNewDecimals(String(preset.decimals));
                  setNewSymbolPosition(preset.symbolPosition);
                }}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-sky-500/50 hover:text-white whitespace-nowrap"
              >
                + {preset.code} ({preset.symbol})
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">
              كود العملة (إنجليزي) *
            </label>
            <input
              type="text"
              required
              dir="ltr"
              maxLength={12}
              placeholder="EGP أو AED"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value.toUpperCase())}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">اسم العملة *</label>
            <input
              type="text"
              required
              maxLength={60}
              placeholder="جنيه مصري 🇪🇬"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">الرمز *</label>
            <input
              type="text"
              required
              maxLength={20}
              placeholder="ج.م"
              value={newSymbol}
              onChange={(e) => setNewSymbol(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">
              سعر الصرف لكل $1 *
            </label>
            <input
              type="number"
              required
              step="0.00001"
              min="0.00001"
              placeholder="49.5"
              value={newRate}
              onChange={(e) => setNewRate(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs tabular-nums text-emerald-300"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">الكسور</label>
            <select
              value={newDecimals}
              onChange={(e) => setNewDecimals(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
            >
              <option value="0">0 (بدون كسور)</option>
              <option value="1">1</option>
              <option value="2">2 (0.00)</option>
              <option value="3">3 (0.000)</option>
              <option value="4">4 (0.0000)</option>
              <option value="5">5 (0.00000)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-300">موضع الرمز</label>
            <select
              value={newSymbolPosition}
              onChange={(e) => setNewSymbolPosition(e.target.value as CurrencySymbolPosition)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            >
              <option value="suffix">بعد الرقم (100 ريال)</option>
              <option value="prefix">قبل الرقم ($100)</option>
            </select>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 sm:items-end">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-slate-300">
              نص الزر في تيليجرام (اختياري)
            </label>
            <input
              type="text"
              maxLength={64}
              placeholder="مثال: جنيه مصري 🇪🇬 (ج.م)"
              value={newButtonLabel}
              onChange={(e) => setNewButtonLabel(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {submitting ? 'جاري الحفظ...' : 'إضافة وحفظ العملة'}
          </button>
        </div>
      </form>
    </div>
  );
}
