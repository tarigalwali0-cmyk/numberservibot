import { useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Coins,
  Copy,
  CreditCard,
  Crown,
  ExternalLink,
  Globe,
  Headphones,
  Layers,
  Package,
  RefreshCw,
  Repeat,
  Shield,
  ShoppingBag,
  Smartphone,
  User,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_CURRENCIES,
  formatCurrencyAmount,
  formatCurrencyAmountNumeric,
  formatUsdPrice,
  resolveCurrencyFromList,
  roundUsdPrecision,
} from '../../shared/currencies';
import { computeSmmTrackingSummary } from '../../shared/smmTracking';
import { api } from '../api';
import type { BootstrapData, ServiceRecord, WalletTransactionStatus } from '../types';
import {
  filterDepositRequests,
  filterWalletTransactions,
  WALLET_TX_STATUS_LABELS,
  WALLET_TX_TYPE_LABELS,
  type FinancialDatePreset,
} from '../utils/financialLedger';
import { formatOrderDateTime } from '../utils/orderExport';
import type { NotifyFn } from '../utils/toastQueue';
import LiveProvidersCatalog from './LiveProvidersCatalog';
import MultiProviderCatalogView from './MultiProviderCatalogView';

type UserSection =
  | 'catalog'
  | 'api_catalog'
  | 'grizzlysms'
  | 'smspool'
  | 'smmkings'
  | 'herosms'
  | 'jap'
  | 'deposit'
  | 'orders'
  | 'profile'
  | 'referral'
  | 'support';

interface Props {
  data: BootstrapData;
  onRefresh: () => Promise<void>;
  onSwitchUser: (telegramId: number) => void;
  onNotify: NotifyFn;
}

export default function StorefrontView({ data, onRefresh, onSwitchUser, onNotify }: Props) {
  const [section, setSection] = useState<UserSection>('catalog');
  const [apiProviderId, setApiProviderId] = useState<string>('grizzlysms');
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | 'all'>('all');
  const [selectedProvider, setSelectedProvider] = useState<string>('all');
  const [catalogQuery, setCatalogQuery] = useState('');
  const [activeService, setActiveService] = useState<ServiceRecord | null>(null);
  const [targetLink, setTargetLink] = useState('');
  const [quantity, setQuantity] = useState<number>(1);
  const [submitting, setSubmitting] = useState(false);
  const [busySmsOrderId, setBusySmsOrderId] = useState<number | null>(null);
  const [busySmmCheckId, setBusySmmCheckId] = useState<number | null>(null);
  const [smmLiveStatus, setSmmLiveStatus] = useState<
    Record<number, { status?: string; startCount?: string; remains?: string }>
  >({});

  const handleCheckSmmStatus = async (orderId: number) => {
    setBusySmmCheckId(orderId);
    try {
      const res = await api.checkSmmOrderStatus(orderId);
      await onRefresh();
      setSmmLiveStatus((prev) => ({
        ...prev,
        [orderId]: {
          status: res.status,
          startCount: res.startCount,
          remains: res.remains,
        },
      }));
      const deliveredInfo =
        res.delivered !== null && res.delivered !== undefined
          ? ` · كمية الوصول: ${res.delivered.toLocaleString('en-US')}`
          : '';
      const remainsInfo = res.remains !== undefined ? ` · المتبقي: ${res.remains}` : '';
      onNotify(
        `حالة المزود: ${res.statusLabelAr || res.status || 'محدثة'}${deliveredInfo}${remainsInfo}`,
        'success',
        { title: 'تحديث طلب SMM', duration: 4000 }
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر فحص حالة SMM.', 'error');
    } finally {
      setBusySmmCheckId(null);
    }
  };

  // Deposit form state
  const paymentKeys = Object.keys(data.paymentMethods);
  const [selectedPayKey, setSelectedPayKey] = useState<string>(paymentKeys[0] || 'kuraimi');
  const [depositAmount, setDepositAmount] = useState('10');
  const [receiptNote, setReceiptNote] = useState('');

  // Simulated referral test registration
  const [newUserName, setNewUserName] = useState('');
  const [switchingCurrency, setSwitchingCurrency] = useState(false);

  const [depositCurrencyCode, setDepositCurrencyCode] = useState<string>(
    () => data.currentUser.preferred_currency || 'USD'
  );
  const [walletHistoryTab, setWalletHistoryTab] = useState<'deposits' | 'ledger'>('deposits');
  const [walletStatusFilter, setWalletStatusFilter] = useState<'all' | WalletTransactionStatus>('all');
  const [walletDatePreset, setWalletDatePreset] = useState<FinancialDatePreset>('all');

  const activeCurrencies = useMemo(
    () => (data.currencies ?? DEFAULT_CURRENCIES).filter((c) => c.isActive),
    [data.currencies]
  );

  const activeCurrency = useMemo(
    () =>
      resolveCurrencyFromList(
        data.currencies ?? DEFAULT_CURRENCIES,
        data.currentUser.preferred_currency
      ),
    [data.currencies, data.currentUser.preferred_currency]
  );

  const selectedDepositCurrency = useMemo(
    () => activeCurrencies.find((c) => c.code === depositCurrencyCode) ?? activeCurrency,
    [activeCurrencies, depositCurrencyCode, activeCurrency]
  );

  const parsedDepositOriginal = useMemo(() => {
    const val = Number.parseFloat(depositAmount);
    return Number.isFinite(val) && val > 0 ? val : 0;
  }, [depositAmount]);

  const estimatedDepositUsd = useMemo(() => {
    if (parsedDepositOriginal <= 0) return 0;
    return selectedDepositCurrency.code === 'USD'
      ? roundUsdPrecision(parsedDepositOriginal)
      : roundUsdPrecision(parsedDepositOriginal / selectedDepositCurrency.ratePerUsd);
  }, [parsedDepositOriginal, selectedDepositCurrency]);

  const fmtMoney = (usdAmount: number) => formatCurrencyAmount(usdAmount, activeCurrency);

  const handleCurrencyChange = async (nextCode: string) => {
    setSwitchingCurrency(true);
    try {
      const res = await api.setUserCurrency(data.currentUser.telegram_id, nextCode);
      await onRefresh();
      onNotify(`تم تغيير عملة العرض إلى ${res.currency.name}`, 'info', {
        title: 'تحديث العملة',
        duration: 2800,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تغيير العملة.', 'error');
    } finally {
      setSwitchingCurrency(false);
    }
  };

  const availableProviders = useMemo(() => {
    const set = new Set<string>();
    for (const s of data.services) {
      if (s.provider_name) set.add(s.provider_name);
    }
    return Array.from(set);
  }, [data.services]);

  const filteredServices = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    return data.services.filter((s) => {
      if (selectedCategoryId !== 'all' && s.category_id !== selectedCategoryId) return false;
      if (selectedProvider !== 'all' && (s.provider_name || '') !== selectedProvider) return false;
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !s.description.toLowerCase().includes(q) &&
        !(s.provider_name || '').toLowerCase().includes(q) &&
        !(s.category_name || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [data.services, selectedCategoryId, selectedProvider, catalogQuery]);

  const estimatedCost = useMemo(() => {
    if (!activeService) return 0;
    if (activeService.max_amount <= activeService.min_amount) return activeService.price;
    const rate = activeService.price / activeService.min_amount;
    return Math.max(0.00001, roundUsdPrecision(rate * quantity));
  }, [activeService, quantity]);

  const welcomePreview = useMemo(() => {
    const raw = data.settings.welcome_text || '';
    const formattedBal = formatCurrencyAmount(data.currentUser.balance, activeCurrency);
    return raw
      .replaceAll('{name}', data.currentUser.first_name)
      .replaceAll('{id}', String(data.currentUser.account_id))
      .replaceAll('${balance}', formattedBal)
      .replaceAll('{balance}$', formattedBal)
      .replaceAll('{balance}', formattedBal)
      .replaceAll('{tg_id}', String(data.currentUser.telegram_id));
  }, [data.settings.welcome_text, data.currentUser, activeCurrency]);

  const referralLink = `https://t.me/${data.bot.username}?start=ref_${data.currentUser.telegram_id}`;

  const openOrderModal = (svc: ServiceRecord) => {
    setActiveService(svc);
    setTargetLink('');
    setQuantity(svc.min_amount);
  };

  const handleOrderSubmit = async () => {
    if (!activeService) return;
    setSubmitting(true);
    try {
      const res = await api.createOrder({
        userId: data.currentUser.telegram_id,
        serviceId: activeService.id,
        targetLink: activeService.api_type === 'sms' ? undefined : targetLink,
        quantity,
      });
      setActiveService(null);
      await onRefresh();
      setSection('orders');
      if (res.order.phone_number) {
        onNotify(`تم حجز الرقم ${res.order.phone_number} بنجاح! يمكنك فحص الكود من قائمة طلباتي.`);
      } else if (res.order.api_type === 'smm') {
        onNotify(
          `🚀 تم إرسال طلب SMM #${res.order.id} بنجاح!\nالهدف: ${res.order.target_link}\nالكمية: ${res.order.quantity}\nالتكلفة: ${fmtMoney(res.order.cost)}\nتم الانتقال لقائمة طلباتي لتتبع حالة الوصول والمتبقي.`,
          'success',
          { title: 'نجاح طلب سوشيال ميديا (SMM)', duration: 7000 }
        );
      } else {
        onNotify(`تم تأكيد الطلب #${res.order.id} وخصم ${fmtMoney(res.order.cost)} بنجاح.`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'فشل إنشاء الطلب.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckSms = async (orderId: number) => {
    try {
      const res = await api.checkSmsCode(orderId);
      await onRefresh();
      if (res.status === 'ok' && res.code) {
        onNotify(`وصل كود التفعيل بنجاح: ${res.code}`, 'success', { title: 'تم استلام الكود' });
      } else if (res.status === 'waiting') {
        onNotify('لم يصل كود التفعيل بعد، يرجى المحاولة بعد لحظات.', 'info', {
          title: 'بانتظار وصول الكود',
        });
      } else {
        onNotify(res.message || 'تعذر قراءة حالة التفعيل.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'خطأ أثناء فحص الكود.', 'error');
    }
  };

  const handleCancelSms = async (orderId: number) => {
    setBusySmsOrderId(orderId);
    try {
      const res = await api.cancelSmsOrder(orderId, data.currentUser.telegram_id);
      await onRefresh();
      if (res.status === 'code_already_arrived' && res.code) {
        onNotify(`وصل كود التفعيل بالفعل قبل الإلغاء: ${res.code}`, 'info', {
          title: 'تم استلام الكود مسبقاً',
        });
      } else {
        const bgNote = res.providerCancelQueued
          ? ' ويتم إلغاء الحجز من الموقع تلقائياً وسريعاً في الخلفية.'
          : '';
        onNotify(
          `تم إلغاء شراء الرقم فوراً (0 رسوم) واسترداد $${formatUsdPrice(res.refundedAmount)} إلى محفظتك. رصيدك الحالي: $${formatUsdPrice(res.newBalance)}${bgNote}`,
          'success',
          {
            title: 'تم الإلغاء الفوري والاسترداد 100%',
            duration: 6000,
          }
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر إلغاء الطلب.', 'error');
    } finally {
      setBusySmsOrderId(null);
    }
  };

  const handleReplaceSms = async (
    orderId: number,
    reason: 'banned' | 'no_code' | 'manual' = 'manual'
  ) => {
    setBusySmsOrderId(orderId);
    try {
      const res = await api.replaceSmsOrder(orderId, {
        reason,
        queueIfEarlyCancel: false,
        userId: data.currentUser.telegram_id,
      });
      await onRefresh();
      if (res.status === 'replaced' && res.newPhone) {
        if (res.backgroundCancelQueued) {
          onNotify(
            `تم تغيير الرقم وحجز الرقم الجديد ${res.newPhone} لك فوراً ($0.00)! والرقم السابق سيُلغى في الخلفية فور انتهاء مهلة الموقع.`,
            'success',
            {
              title: '⚡ تم تغيير الرقم فوراً ($0)',
              duration: 7000,
            }
          );
        } else {
          onNotify(
            `تم إلغاء الرقم القديم ($0 رسوم) وحجز رقم جديد فوراً: ${res.newPhone} بدون أي خصم إضافي!`,
            'success',
            {
              title: 'تم تغيير الرقم مجاناً ($0)',
            }
          );
        }
      } else if (res.status === 'queued_for_auto_replace') {
        onNotify(
          res.error ||
            `تمت جدولة الاستبدال التلقائي المجاني بعد ${res.retryAfterSeconds ?? 60} ثانية بدون أي رسوم ($0.00).`,
          'info',
          { title: 'تم تفعيل الاستبدال التلقائي ($0)', duration: 6500 }
        );
      } else if (res.status === 'code_already_arrived' && res.code) {
        onNotify(`وصل كود التفعيل على الرقم الحالي قبل الاستبدال: ${res.code}`, 'info', {
          title: 'تم استلام الكود',
        });
      } else if (res.status === 'cancelled_and_refunded') {
        onNotify(
          res.error ||
            `تم إلغاء الرقم القديم واسترداد $${formatUsdPrice(res.refundedAmount ?? 0)} لعدم توفر رقم بديل حالياً.`,
          'warning',
          { title: 'تم الإلغاء واسترداد 100% من الرصيد' }
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر استبدال الرقم حالياً.', 'error');
    } finally {
      setBusySmsOrderId(null);
    }
  };

  const handleSubmitDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.createDeposit({
        userId: data.currentUser.telegram_id,
        methodKey: selectedPayKey,
        amount: Number.parseFloat(depositAmount),
        currencyCode: selectedDepositCurrency.code,
        receiptNote: receiptNote || 'إيصال تحويل مرفق',
      });
      setReceiptNote('');
      await onRefresh();
      const dep = res.deposit;
      const summaryMsg =
        dep.currency_code && dep.currency_code !== 'USD' && dep.original_amount !== undefined
          ? `تم إرسال طلب الشحن #${dep.id} بمبلغ ${formatCurrencyAmountNumeric(dep.original_amount, selectedDepositCurrency.decimals)} ${dep.currency_symbol || ''} (يعادل $${formatUsdPrice(dep.amount)}) وهو الآن بانتظار موافقة المشرف.`
          : `تم إرسال طلب الشحن #${dep.id} بمبلغ $${formatUsdPrice(dep.amount)} وهو الآن بانتظار موافقة المشرف.`;
      onNotify(summaryMsg);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'فشل إرسال طلب الشحن.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTestReferralRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserName.trim()) return;
    try {
      const res = await api.registerUser({
        firstName: newUserName.trim(),
        referrerId: data.currentUser.telegram_id,
      });
      setNewUserName('');
      await onRefresh();
      onNotify(
        `تم تسجيل ${res.user.first_name} (ID: ${res.user.account_id}) عبر رابطك وإضافة ${fmtMoney(data.referralReward)} لمحفظتك!`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تسجيل المستخدم.', 'error');
    }
  };

  const copyText = (text: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).catch(() => {});
    onNotify(`تم النسخ إلى الحافظة بنجاح: ${text}`, 'info', { title: 'تم النسخ', duration: 2500 });
  };

  const showHeroSection = data.settings.show_herosms_section !== '0';
  const showJapSection = data.settings.show_jap_section !== '0';

  const navItems: Array<{ id: UserSection; label: string; icon: typeof ShoppingBag }> = [
    { id: 'catalog', label: data.isAdmin ? 'الأقسام والخدمات' : 'الخدمات المتاحة', icon: ShoppingBag },
    { id: 'grizzlysms', label: 'برمجيات Grizzly SMS', icon: Smartphone },
    { id: 'smspool', label: 'برمجيات SMSPool', icon: Shield },
    { id: 'smmkings', label: 'خدمات SMMKings', icon: Crown },
    { id: 'api_catalog', label: 'جميع خدمات المزودين (API)', icon: Layers },
    ...(showHeroSection
      ? [{ id: 'herosms' as const, label: data.settings.herosms_section_label || 'برمجيات Hero-SMS', icon: Smartphone }]
      : []),
    ...(showJapSection
      ? [{ id: 'jap' as const, label: data.settings.jap_section_label || 'خدمات JustAnotherPanel', icon: Globe }]
      : []),
    { id: 'deposit', label: 'شحن الرصيد', icon: CreditCard },
    { id: 'orders', label: `طلباتي (${data.userOrders.length})`, icon: Package },
    { id: 'profile', label: 'حسابي ومحفظتي', icon: User },
    { id: 'referral', label: 'الإحالة والأرباح', icon: Users },
    { id: 'support', label: 'الدعم والقنوات', icon: Headphones },
  ];

  const activeCategory = useMemo(
    () => (selectedCategoryId === 'all' ? null : data.categories.find((c) => c.id === selectedCategoryId) ?? null),
    [data.categories, selectedCategoryId]
  );

  const currentPayMethod = data.paymentMethods[selectedPayKey] || Object.values(data.paymentMethods)[0];

  return (
    <div className="space-y-6">
      {/* Welcome & Wallet Banner */}
      <div className="rounded-2xl border border-slate-800 bg-gradient-to-l from-slate-900 via-slate-900 to-sky-950/50 p-5 shadow-lg">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs text-sky-400 font-semibold">
              <span>معرّف الحساب (Account ID):</span>
              <span className="font-mono rounded bg-sky-500/15 px-2 py-0.5 text-sky-300">
                #{data.currentUser.account_id}
              </span>
              {data.currentUser.is_banned && (
                <span className="rounded bg-rose-500/20 px-2 py-0.5 text-rose-300">محظور</span>
              )}
            </div>
            <h2 className="text-xl font-bold text-white">
              أهلاً بك يا {data.currentUser.first_name}
            </h2>
            <p className="max-w-2xl whitespace-pre-line text-sm text-slate-300 leading-relaxed">
              {welcomePreview}
            </p>
          </div>
          <div className="flex flex-col gap-2.5 shrink-0 sm:flex-row sm:items-center">
            <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950/90 px-3 py-2.5">
              <Coins className="h-4 w-4 text-amber-400 shrink-0" />
              <label htmlFor="storefront-currency-select" className="sr-only">
                اختيار عملة العرض
              </label>
              <select
                id="storefront-currency-select"
                aria-label="اختيار عملة العرض"
                disabled={switchingCurrency}
                value={activeCurrency.code}
                onChange={(e) => void handleCurrencyChange(e.target.value)}
                className="bg-transparent text-xs font-bold text-slate-100 focus:outline-none disabled:opacity-50"
              >
                {activeCurrencies.map((c) => (
                  <option key={c.code} value={c.code} className="bg-slate-900 text-white">
                    {c.buttonLabel}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-5 py-3.5">
              <Wallet className="h-7 w-7 text-emerald-400" />
              <div>
                <div className="text-xs text-emerald-300">الرصيد المتاح ({activeCurrency.name})</div>
                <div
                  data-testid="storefront-wallet-balance"
                  className="font-mono text-2xl font-bold tabular-nums text-white"
                >
                  {fmtMoney(data.currentUser.balance)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                active
                  ? 'bg-sky-500 text-slate-950 shadow-md shadow-sky-500/20'
                  : 'border border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Custom Admin Bot Buttons Quick-Access Bar */}
      {(() => {
        const customButtons = (data.botButtons ?? []).filter(
          (b) =>
            !b.is_system &&
            b.is_active &&
            (b.parent_button_id ?? null) === null &&
            (data.isAdmin || b.target_type !== 'category')
        );
        if (customButtons.length === 0) return null;
        return (
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-sky-500/25 bg-sky-500/5 px-4 py-3">
            <span className="text-xs font-bold text-sky-300">أزرار سريعة مخصصة:</span>
            {customButtons.map((btn) => {
              if (btn.target_type === 'url') {
                return (
                  <a
                    key={btn.id}
                    href={btn.target_value}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg border border-sky-500/35 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/15"
                  >
                    {btn.label}
                  </a>
                );
              }
              return (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => {
                    if (btn.target_type === 'submenu') {
                      const children = (data.botButtons ?? []).filter(
                        (c) => c.is_active && (c.parent_button_id ?? null) === btn.id
                      );
                      setSection('catalog');
                      if (children.length > 0) {
                        onNotify(
                          `القائمة الفرعية تتضمن: ${children.map((c) => c.label).join(' • ')}`,
                          'info',
                          { title: btn.label, duration: 7000 }
                        );
                      } else if (btn.reply_message || btn.target_value) {
                        onNotify(btn.reply_message || btn.target_value, 'info', {
                          title: btn.label,
                          duration: 7000,
                        });
                      }
                    } else if (btn.target_type === 'service') {
                      const svc = data.services.find((s) => String(s.id) === btn.target_value);
                      if (svc) {
                        setSection('catalog');
                        openOrderModal(svc);
                      } else {
                        onNotify('الخدمة المرتبطة بهذا الزر غير متاحة حالياً.', 'warning');
                      }
                    } else if (btn.target_type === 'category') {
                      const catId = Number.parseInt(btn.target_value, 10);
                      setSection('catalog');
                      if (Number.isFinite(catId)) setSelectedCategoryId(catId);
                    } else if (btn.target_type === 'provider') {
                      if (btn.target_value === 'herosms') setSection('herosms');
                      else if (btn.target_value === 'jap') setSection('jap');
                      else if (
                        btn.target_value === 'grizzlysms' ||
                        btn.target_value === 'smspool' ||
                        btn.target_value === 'smmkings'
                      ) {
                        setSection(btn.target_value);
                      } else {
                        setApiProviderId(btn.target_value || 'grizzlysms');
                        setSection('api_catalog');
                      }
                    } else if (btn.target_type === 'builtin') {
                      if (btn.target_value === 'my_orders') {
                        setSection('orders');
                      } else if (btn.target_value === 'deposit_menu') {
                        setSection('deposit');
                      } else if (btn.target_value === 'my_profile') {
                        setSection('profile');
                      } else if (btn.target_value === 'my_referral') {
                        setSection('referral');
                      } else if (btn.target_value === 'contact_support') {
                        setSection('support');
                      } else if (btn.target_value === 'categories_menu') {
                        setSection('catalog');
                      } else if (btn.target_value === 'herosms_apps_p_0') {
                        setSection('herosms');
                      } else if (btn.target_value === 'jap_cats_p_0') {
                        setSection('jap');
                      } else if (btn.reply_message) {
                        onNotify(btn.reply_message, 'info', { title: btn.label, duration: 6000 });
                      }
                    } else if (btn.target_type === 'text') {
                      onNotify(btn.target_value, 'info', { title: btn.label, duration: 7000 });
                    }
                  }}
                  className="rounded-lg border border-sky-500/35 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/15"
                >
                  {btn.label}
                </button>
              );
            })}
          </div>
        );
      })()}

      {/* SECTION: CATALOG */}
      {section === 'catalog' && (
        <div className="space-y-5">
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-1 flex-wrap items-center gap-2.5">
              <input
                type="text"
                value={catalogQuery}
                onChange={(e) => setCatalogQuery(e.target.value)}
                placeholder="ابحث بالاسم أو المزود (مثل: SMSPool، Peakerr، ChatGPT، يوتيوب)..."
                className="min-w-[220px] flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <select
                aria-label="تصفية حسب المزود"
                value={selectedProvider}
                onChange={(e) => setSelectedProvider(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 focus:border-sky-500 focus:outline-none"
              >
                <option value="all">جميع المزودين ({availableProviders.length})</option>
                {availableProviders.map((prov) => (
                  <option key={prov} value={prov}>
                    المزود: {prov}
                  </option>
                ))}
              </select>
            </div>
            <div className="text-xs text-slate-400">
              عرض <span className="font-mono font-bold text-white">{filteredServices.length}</span> من{' '}
              <span className="font-mono text-slate-200">{data.services.length}</span> خدمة
            </div>
          </div>

          {data.categories.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSelectedCategoryId('all')}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                  selectedCategoryId === 'all'
                    ? 'bg-slate-100 text-slate-950'
                    : 'bg-slate-900 text-slate-300 border border-slate-800 hover:border-slate-700'
                }`}
              >
                الكل ({data.services.length})
              </button>
              {data.categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategoryId(cat.id)}
                  className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                    selectedCategoryId === cat.id
                      ? 'bg-slate-100 text-slate-950'
                      : 'bg-slate-900 text-slate-300 border border-slate-800 hover:border-slate-700'
                  }`}
                >
                  {cat.icon} {cat.name}
                </button>
              ))}
            </div>
          )}

          {activeCategory?.description && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3 text-sm text-slate-300">
              <span className="ml-2 font-bold text-white">
                {activeCategory.icon} {activeCategory.name}:
              </span>
              <span className="whitespace-pre-line">{activeCategory.description}</span>
            </div>
          )}

          {filteredServices.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center text-sm text-slate-400">
              لا توجد خدمات مطابقة لخيارات البحث الحالية.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {filteredServices.map((svc) => {
                const providerLabel = svc.provider_name?.trim();
                const badge =
                  svc.api_type === 'sms'
                    ? {
                        label: providerLabel ? `${providerLabel} • SMS` : 'Hero-SMS فوري',
                        cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
                      }
                    : svc.api_type === 'smm'
                      ? {
                          label: providerLabel ? `${providerLabel} • SMM` : 'JAP SMM تلقائي',
                          cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
                        }
                      : {
                          label: providerLabel || 'تنفيذ مباشر',
                          cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                        };

                return (
                  <div
                    key={svc.id}
                    className="storefront-service-card group flex flex-col justify-between rounded-2xl p-5 transition-all duration-300 hover:-translate-y-1.5 hover:border-sky-500/50 hover:shadow-2xl hover:shadow-sky-500/15"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs text-slate-400 group-hover:text-sky-300 transition-colors">
                          <span className="inline-block transition-transform duration-300 group-hover:scale-125 group-hover:rotate-6">
                            {svc.category_icon || '🏷️'}
                          </span>
                          <span>
                            {data.isAdmin ? `${svc.category_name}` : 'خدمة متوفرة عالية السرعة'}
                          </span>
                        </span>
                        <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-transform duration-300 group-hover:scale-105 ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-white leading-snug group-hover:text-sky-200 transition-colors">
                        {svc.name}
                      </h3>
                      <p className="text-xs text-slate-400 leading-relaxed line-clamp-2">{svc.description}</p>
                    </div>

                    <div className="mt-5 space-y-3 border-t border-slate-800/80 pt-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-400">
                          الحد: <span className="font-mono text-slate-200">{svc.min_amount}</span> —{' '}
                          <span className="font-mono text-slate-200">{svc.max_amount}</span>
                        </span>
                        <span className="font-mono text-lg font-bold tabular-nums text-emerald-400 group-hover:scale-105 transition-transform">
                          {fmtMoney(svc.price)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openOrderModal(svc)}
                        disabled={data.currentUser.is_banned}
                        className="w-full rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-md shadow-sky-500/20 transition-all duration-300 hover:bg-sky-400 hover:shadow-lg hover:shadow-sky-500/40 hover:scale-[1.02] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        طلب الخدمة الآن 🚀
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION: ALL LINKED API PROVIDERS & DIRECT TABS (GRIZZLY SMS / SMSPOOL / SMMKINGS) */}
      {(section === 'api_catalog' ||
        section === 'grizzlysms' ||
        section === 'smspool' ||
        section === 'smmkings') && (
        <MultiProviderCatalogView
          userId={data.currentUser.telegram_id}
          userBalance={data.currentUser.balance}
          isAdmin={data.isAdmin}
          initialProviderId={section === 'api_catalog' ? apiProviderId : section}
          botCategories={data.categories}
          onOrderSuccess={async () => {
            await onRefresh();
            setSection('orders');
          }}
          onCatalogUpdated={onRefresh}
          onNotify={onNotify}
        />
      )}

      {/* SECTION: LIVE HERO-SMS ALL APPS & COUNTRIES */}
      {section === 'herosms' && (
        <LiveProvidersCatalog
          mode="herosms"
          userId={data.currentUser.telegram_id}
          userBalance={data.currentUser.balance}
          onOrderSuccess={async () => {
            await onRefresh();
            setSection('orders');
          }}
          onNotify={onNotify}
        />
      )}

      {/* SECTION: LIVE JUSTANOTHERPANEL ALL SERVICES */}
      {section === 'jap' && (
        <LiveProvidersCatalog
          mode="jap"
          userId={data.currentUser.telegram_id}
          userBalance={data.currentUser.balance}
          onOrderSuccess={async () => {
            await onRefresh();
            setSection('orders');
          }}
          onNotify={onNotify}
        />
      )}

      {/* SECTION: DEPOSIT */}
      {section === 'deposit' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <h3 className="text-lg font-bold text-white">بوابة شحن الرصيد</h3>
            <p className="whitespace-pre-line text-sm text-slate-300">{data.settings.deposit_text}</p>

            {/* Step 1: Currency selection for deposit */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-amber-300">
                1. حدد نوع العملة التي ستقوم بالتحويل بها:
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {activeCurrencies.map((curr) => {
                  const isSelected = selectedDepositCurrency.code === curr.code;
                  return (
                    <button
                      key={curr.code}
                      type="button"
                      onClick={() => setDepositCurrencyCode(curr.code)}
                      className={`rounded-xl border p-3 text-right transition ${
                        isSelected
                          ? 'border-emerald-500 bg-emerald-500/15 text-white'
                          : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-sm font-bold">
                        <span>{curr.name}</span>
                        <span className="font-mono text-xs text-emerald-400">{curr.symbol}</span>
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-slate-400" dir="ltr">
                        {curr.code === 'USD'
                          ? 'العملة الأساسية ($ USD)'
                          : `$1 = ${curr.ratePerUsd} ${curr.symbol}`}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 2: Payment method selection */}
            <div className="space-y-2">
              <div className="text-xs font-bold text-sky-300">2. اختر وسيلة الدفع:</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {Object.entries(data.paymentMethods).map(([key, method]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSelectedPayKey(key)}
                    className={`rounded-xl border p-3 text-right text-sm font-semibold transition ${
                      selectedPayKey === key
                        ? 'border-sky-500 bg-sky-500/15 text-white'
                        : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {method.title}
                  </button>
                ))}
              </div>
            </div>

            {currentPayMethod && (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-2">
                <div className="text-xs font-semibold text-sky-400">بيانات التحويل — {currentPayMethod.title}</div>
                <pre className="whitespace-pre-wrap font-sans text-sm text-slate-200 leading-relaxed">
                  {currentPayMethod.details}
                </pre>
              </div>
            )}

            <form onSubmit={handleSubmitDeposit} className="space-y-3 pt-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  المبلغ المحول ({selectedDepositCurrency.name} — {selectedDepositCurrency.symbol})
                </label>
                <input
                  type="number"
                  step="0.00001"
                  min="0.00001"
                  required
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
                />
                <div className="mt-2 rounded-xl border border-slate-800 bg-slate-950/80 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-400">
                    {selectedDepositCurrency.code === 'USD'
                      ? 'سيتم إيداع المبلغ مباشرة بالدولار ($):'
                      : `سعر التحويل ($1 = ${selectedDepositCurrency.ratePerUsd} ${selectedDepositCurrency.symbol}) — المعادل لمحفظتك:`}
                  </span>
                  <span className="font-mono font-bold tabular-nums text-emerald-400" dir="ltr">
                    ${formatUsdPrice(estimatedDepositUsd)}
                  </span>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  رقم الحوالة / ملاحظة الإيصال
                </label>
                <input
                  type="text"
                  required
                  placeholder="مثال: رقم الإشعار 882190 - تم التحويل عبر الكريمي"
                  value={receiptNote}
                  onChange={(e) => setReceiptNote(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                {submitting ? 'جاري الإرسال...' : 'إرسال طلب تأكيد الإيداع'}
              </button>
            </form>
          </div>

          <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-lg font-bold text-white">سجل الشحن وحركات المحفظة</h3>
              <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => setWalletHistoryTab('deposits')}
                  className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                    walletHistoryTab === 'deposits'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  طلبات الشحن ({data.userDeposits.length})
                </button>
                <button
                  type="button"
                  onClick={() => setWalletHistoryTab('ledger')}
                  className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                    walletHistoryTab === 'ledger'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  العمليات المالية ({(data.userWalletTransactions ?? []).length})
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-y border-slate-800/80 py-2.5">
              <select
                aria-label="تصفية سجل المحفظة حسب الحالة"
                value={walletStatusFilter}
                onChange={(e) =>
                  setWalletStatusFilter(e.target.value as 'all' | WalletTransactionStatus)
                }
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                <option value="all">الحالة: الكل</option>
                <option value="pending">قيد المراجعة</option>
                <option value="approved">مقبول ومضاف</option>
                <option value="rejected">مرفوض</option>
                {walletHistoryTab === 'ledger' && <option value="completed">مكتمل</option>}
              </select>

              <select
                aria-label="تصفية سجل المحفظة حسب التاريخ"
                value={walletDatePreset}
                onChange={(e) => setWalletDatePreset(e.target.value as FinancialDatePreset)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                <option value="all">التاريخ: كل الأوقات</option>
                <option value="today">اليوم</option>
                <option value="7d">آخر 7 أيام</option>
                <option value="30d">آخر 30 يوماً</option>
              </select>
            </div>

            {walletHistoryTab === 'deposits' ? (
              (() => {
                const filteredDeps = filterDepositRequests(data.userDeposits, {
                  search: '',
                  status: walletStatusFilter,
                  datePreset: walletDatePreset,
                  dateFrom: '',
                  dateTo: '',
                });
                if (filteredDeps.length === 0) {
                  return (
                    <p className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-sm text-slate-400">
                      لا توجد طلبات شحن مطابقة للتصفية الحالية.
                    </p>
                  );
                }
                return (
                  <div className="space-y-3">
                    {filteredDeps.map((dep) => (
                      <div
                        key={dep.id}
                        className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs text-slate-400">
                            طلب #{dep.id} · {formatOrderDateTime(dep.created_at)}
                          </span>
                          <span
                            className={`rounded-md px-2 py-0.5 text-xs font-semibold ${
                              dep.status === 'approved'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : dep.status === 'rejected'
                                  ? 'bg-rose-500/15 text-rose-300'
                                  : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {dep.status === 'approved'
                              ? 'مقبول ومضاف'
                              : dep.status === 'rejected'
                                ? 'مرفوض'
                                : 'قيد المراجعة'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-semibold text-white">{dep.method}</span>
                          <span className="font-mono font-bold tabular-nums text-emerald-400">
                            ${formatUsdPrice(dep.amount)}
                          </span>
                        </div>
                        {dep.original_amount !== undefined &&
                          dep.currency_code &&
                          dep.currency_code !== 'USD' && (
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-sky-300">
                              <span>
                                المبلغ المحول: {dep.original_amount} {dep.currency_symbol || dep.currency_code}
                                {dep.currency_name ? ` (${dep.currency_name})` : ''}
                              </span>
                              {dep.exchange_rate ? (
                                <span className="font-mono text-slate-400" dir="ltr">
                                  $1 = {dep.exchange_rate} {dep.currency_symbol || dep.currency_code}
                                </span>
                              ) : null}
                            </div>
                          )}
                        <div className="text-xs text-slate-400">{dep.receipt_note}</div>
                      </div>
                    ))}
                  </div>
                );
              })()
            ) : (
              (() => {
                const filteredTxs = filterWalletTransactions(data.userWalletTransactions ?? [], {
                  search: '',
                  type: 'all',
                  status: walletStatusFilter,
                  direction: 'all',
                  datePreset: walletDatePreset,
                  dateFrom: '',
                  dateTo: '',
                });
                if (filteredTxs.length === 0) {
                  return (
                    <p className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-sm text-slate-400">
                      لا توجد عمليات مالية مطابقة للتصفية الحالية.
                    </p>
                  );
                }
                return (
                  <div className="space-y-2.5 max-h-[520px] overflow-y-auto">
                    {filteredTxs.map((tx) => (
                      <div
                        key={tx.id}
                        className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-mono text-slate-400" dir="ltr">
                            #{tx.id} · {formatOrderDateTime(tx.created_at)}
                          </span>
                          <span className="text-slate-300 font-semibold">
                            {WALLET_TX_STATUS_LABELS[tx.status]}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="font-semibold text-white">
                            {WALLET_TX_TYPE_LABELS[tx.type]} — {tx.method_or_source}
                          </span>
                          <span
                            className={`font-mono font-bold tabular-nums ${
                              tx.direction === 'credit' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                            dir="ltr"
                          >
                            {tx.direction === 'credit' ? '+' : '-'}${formatUsdPrice(tx.amount)}
                          </span>
                        </div>
                        {tx.note && <div className="text-xs text-slate-400">{tx.note}</div>}
                      </div>
                    ))}
                  </div>
                );
              })()
            )}
          </div>
        </div>
      )}

      {/* SECTION: ORDERS */}
      {section === 'orders' && (
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <h3 className="text-lg font-bold text-white">سجل طلباتي ({data.userOrders.length})</h3>
          {data.userOrders.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
              ليس لديك أي طلبات بعد. تصفح الأقسام واطلب خدمتك الأولى الآن.
            </p>
          ) : (
            <div className="space-y-3">
              {data.userOrders.map((order) => (
                <div
                  key={order.id}
                  className="order-tracking-row rounded-xl border border-slate-800 bg-slate-950/80 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-slate-400">#{order.id}</span>
                      <span className="font-bold text-white">{order.service_name}</span>
                    </div>
                    {(() => {
                      const st = order.status;
                      const badgeCls =
                        st === 'completed'
                          ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                          : st === 'cancelled'
                            ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                            : st === 'processing'
                              ? 'border-sky-500/30 bg-sky-500/15 text-sky-300'
                              : 'border-amber-500/30 bg-amber-500/15 text-amber-300';
                      const stLabel =
                        st === 'completed'
                          ? 'مكتمل'
                          : st === 'cancelled'
                            ? 'ملغي ومسترد'
                            : st === 'processing'
                              ? 'قيد التنفيذ'
                              : 'معلق';
                      const Icon = st === 'completed' ? CheckCircle2 : st === 'cancelled' ? XCircle : RefreshCw;
                      return (
                        <span className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-bold ${badgeCls}`}>
                          <Icon className={`h-3.5 w-3.5 ${st === 'processing' || st === 'pending' ? 'animate-spin' : ''}`} />
                          <span>{stLabel}</span>
                        </span>
                      );
                    })()}
                  </div>

                  <div className="grid gap-2 text-xs text-slate-300 sm:grid-cols-3">
                    <div>
                      الهدف / الرقم:{' '}
                      <span className="font-mono text-slate-100" dir="ltr">
                        {order.phone_number || order.target_link}
                      </span>
                    </div>
                    <div>
                      الكمية: <span className="font-mono text-slate-100">{order.quantity}</span>
                    </div>
                    <div>
                      التكلفة:{' '}
                      <span className="font-mono font-bold tabular-nums text-emerald-400">
                        {fmtMoney(order.cost)}
                      </span>
                    </div>
                  </div>

                  {order.sms_code && (
                    <div className="sms-code-arrival flex items-center justify-between rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2.5 text-sm shadow-lg shadow-emerald-500/10">
                      <span className="flex items-center gap-2.5 text-emerald-200 font-bold">
                        <CheckCircle2 className="h-4 w-4 text-emerald-400 animate-pulse" /> كود التفعيل (OTP):
                        <span className="font-mono text-base font-extrabold tracking-wider text-white">{order.sms_code}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText(order.sms_code!)}
                        className="flex items-center gap-1 rounded-md bg-emerald-500 px-3 py-1 text-xs font-bold text-slate-950 hover:bg-emerald-400 transition"
                      >
                        <Copy className="h-3.5 w-3.5" /> نسخ الكود
                      </button>
                    </div>
                  )}

                  {(order.api_type === 'smm' || order.external_order_id) &&
                    (() => {
                      const live = smmLiveStatus[order.id];
                      const hasTelemetry = Boolean(
                        live ||
                          order.smm_last_checked_at ||
                          (order.smm_remains !== undefined && order.smm_remains !== null) ||
                          (order.smm_delivered !== undefined && order.smm_delivered !== null) ||
                          order.smm_provider_status ||
                          order.status === 'completed'
                      );
                      const summary = computeSmmTrackingSummary({
                        quantity: order.quantity,
                        startCount: live?.startCount ?? order.smm_start_count,
                        remains: live?.remains ?? order.smm_remains,
                        providerStatus: live?.status ?? order.smm_provider_status,
                        fallbackOrderStatus: order.status,
                      });

                      return (
                        <div className="space-y-2.5 pt-1" data-testid={`smm-tracking-${order.id}`}>
                          <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-xs space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex flex-wrap items-center gap-2 text-sky-200 font-bold">
                                <span>🚀 متابعة طلب SMM الفورية من المزود</span>
                                {order.external_order_id && (
                                  <span
                                    className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-sky-300"
                                    dir="ltr"
                                  >
                                    #{order.external_order_id}
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                disabled={busySmmCheckId === order.id}
                                onClick={() => void handleCheckSmmStatus(order.id)}
                                className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 transition disabled:opacity-50"
                              >
                                <RefreshCw
                                  className={`h-3.5 w-3.5 ${busySmmCheckId === order.id ? 'animate-spin' : ''}`}
                                />
                                {busySmmCheckId === order.id ? 'جاري الفحص...' : '🔍 تحقق وفحص الحالة'}
                              </button>
                            </div>

                            {hasTelemetry ? (
                              <div className="space-y-2.5">
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                                    <span className="font-medium">نسبة تنفيذ الطلب والوصول الفوري</span>
                                    <span className="font-mono font-extrabold tabular-nums text-sky-300 bg-sky-500/15 px-2 py-0.5 rounded">
                                      {summary.progressPct}%
                                    </span>
                                  </div>
                                  <svg
                                    viewBox="0 0 100 6"
                                    preserveAspectRatio="none"
                                    className="h-2.5 w-full overflow-hidden rounded-full shadow-inner"
                                    aria-hidden="true"
                                  >
                                    <defs>
                                      <linearGradient id={`smm-grad-${order.id}`} x1="0%" y1="0%" x2="100%" y2="0%">
                                        <stop offset="0%" stopColor="#38bdf8" />
                                        <stop offset="100%" stopColor="#818cf8" />
                                      </linearGradient>
                                      <linearGradient id={`smm-complete-${order.id}`} x1="0%" y1="0%" x2="100%" y2="0%">
                                        <stop offset="0%" stopColor="#34d399" />
                                        <stop offset="100%" stopColor="#2dd4bf" />
                                      </linearGradient>
                                    </defs>
                                    <rect width="100" height="6" rx="3" className="fill-slate-950" />
                                    <rect
                                      width={`${summary.progressPct}%`}
                                      height="6"
                                      rx="3"
                                      fill={
                                        summary.progressPct >= 100
                                          ? `url(#smm-complete-${order.id})`
                                          : `url(#smm-grad-${order.id})`
                                      }
                                      className="transition-all duration-700 ease-out"
                                    />
                                  </svg>
                                </div>

                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
                                    <div className="text-[11px] text-slate-400">كمية الوصول</div>
                                    <div
                                      className="mt-0.5 font-mono text-xs font-bold tabular-nums text-emerald-300"
                                      dir="ltr"
                                    >
                                      {summary.deliveredCount !== null
                                        ? summary.deliveredCount.toLocaleString('en-US')
                                        : '-'}{' '}
                                      / {summary.quantity.toLocaleString('en-US')}
                                    </div>
                                  </div>
                                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
                                    <div className="text-[11px] text-slate-400">الكمية المتبقية</div>
                                    <div
                                      className="mt-0.5 font-mono text-xs font-bold tabular-nums text-amber-300"
                                      dir="ltr"
                                    >
                                      {summary.remainsText}
                                    </div>
                                  </div>
                                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
                                    <div className="text-[11px] text-slate-400">عدد البداية</div>
                                    <div
                                      className="mt-0.5 font-mono text-xs font-bold tabular-nums text-slate-100"
                                      dir="ltr"
                                    >
                                      {summary.startCountText}
                                    </div>
                                  </div>
                                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
                                    <div className="text-[11px] text-slate-400">حالة المزود</div>
                                    <div className="mt-0.5 text-xs font-semibold text-sky-300">
                                      {summary.statusLabelAr}
                                    </div>
                                  </div>
                                </div>

                                {summary.currentCount !== null && (
                                  <div className="text-[11px] text-slate-300">
                                    العدد الحالي المتوقع:{' '}
                                    <span className="font-mono font-bold tabular-nums text-white" dir="ltr">
                                      {summary.currentCount.toLocaleString('en-US')}
                                    </span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="text-slate-400">
                                اضغط على زر «تحقق وفحص الحالة» لجلب كمية الوصول والمتبقي الحالية من المزود.
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                  {order.api_type === 'sms' && order.status === 'processing' && (
                    <div className="space-y-2.5 pt-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-2 text-emerald-300 font-semibold">
                          <span>🛡️ التحكم بالرقم (الاستبدال يتم فقط عند اختيار العميل)</span>
                          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-200">
                            التغييرات: {order.replace_count ?? 0}{' '}
                            {data.replacementPolicy?.unlimitedReplacements !== false
                              ? '(غير محدود ∞)'
                              : `/ ${data.replacementPolicy?.maxFreeReplacements ?? 5}`}
                          </span>
                        </div>
                        <span className="text-[10px] text-slate-400">
                          اضغط «تغيير الرقم» إذا رغبت برقم جديد، أو «استلام الكود» للتحقق من وصول الرسالة.
                        </span>
                      </div>

                      {order.replaced_phones && order.replaced_phones.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          <span>الأرقام السابقة:</span>
                          {order.replaced_phones.map((oldP) => (
                            <span
                              key={oldP}
                              dir="ltr"
                              className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-400 line-through"
                            >
                              {oldP}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2" data-testid={`sms-actions-${order.id}`}>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id}
                          onClick={() => handleCheckSms(order.id)}
                          className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> استلام الكود
                        </button>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id}
                          onClick={() => handleReplaceSms(order.id, 'manual')}
                          className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/20 px-3.5 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/30 disabled:opacity-50"
                        >
                          <Repeat className="h-3.5 w-3.5" />
                          {busySmsOrderId === order.id ? 'جاري تغيير الرقم...' : 'تغيير الرقم'}
                        </button>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id}
                          onClick={() => handleCancelSms(order.id)}
                          className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                        >
                          <XCircle className="h-3.5 w-3.5" /> الغاء شراء الرقم
                        </button>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id}
                          onClick={() => copyText(order.phone_number || order.target_link || '')}
                          className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          <Copy className="h-3.5 w-3.5" /> نسخ الرقم
                        </button>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id}
                          onClick={() => setSection('catalog')}
                          className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                        >
                          <ArrowRight className="h-3.5 w-3.5" /> رجوع
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION: PROFILE */}
      {section === 'profile' && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4">
          <h3 className="text-lg font-bold text-white">ملف الحساب والمحفظة</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
              <div className="text-xs text-slate-400">معرّف البوت (Account ID)</div>
              <div className="mt-1 font-mono text-xl font-bold text-sky-400">#{data.currentUser.account_id}</div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
              <div className="text-xs text-slate-400">معرّف تيليجرام (Telegram ID)</div>
              <div className="mt-1 font-mono text-xl font-bold text-white">{data.currentUser.telegram_id}</div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
              <div className="text-xs text-slate-400">الرصيد المتاح ({activeCurrency.name})</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-400">
                {fmtMoney(data.currentUser.balance)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
              <div className="text-xs text-slate-400">الاسم واليوزر</div>
              <div className="mt-1 text-base font-bold text-white">
                {data.currentUser.first_name} (@{data.currentUser.username})
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
              <div className="text-xs text-slate-400">الإحالات الناجحة</div>
              <div className="mt-1 font-mono text-xl font-bold text-white">{data.referralStats.count}</div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
              <div className="text-xs text-slate-400">أرباح الإحالات</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-400">
                {fmtMoney(data.referralStats.earnings)}
              </div>
            </div>
          </div>
          <p className="text-xs text-slate-400">
            يمكنك مشاركة معرّف حسابك <span className="font-mono text-sky-300">#{data.currentUser.account_id}</span> مع
            الإدارة عند شحن الرصيد يدوياً.
          </p>
        </div>
      )}

      {/* SECTION: REFERRAL */}
      {section === 'referral' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4">
            <h3 className="text-lg font-bold text-white">نظام الإحالة ومكافآت الأصدقاء</h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              احصل على{' '}
              <span className="font-mono font-bold tabular-nums text-emerald-400">
                {fmtMoney(data.referralReward)}
              </span>{' '}
              رصيد تلقائي عن كل صديق ينضم عبر رابط الدعوة الخاص بك.
            </p>
            <div className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 p-3">
              <code className="flex-1 truncate font-mono text-xs text-sky-300" dir="ltr">
                {referralLink}
              </code>
              <button
                type="button"
                onClick={() => copyText(referralLink)}
                className="flex shrink-0 items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400"
              >
                <Copy className="h-3.5 w-3.5" /> نسخ
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
                <div className="text-xs text-slate-400">عدد المدعوين</div>
                <div className="mt-1 font-mono text-2xl font-bold text-white">{data.referralStats.count}</div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
                <div className="text-xs text-slate-400">إجمالي الأرباح</div>
                <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-400">
                  {fmtMoney(data.referralStats.earnings)}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4">
            <h3 className="text-base font-bold text-white">تجربة دعوة مستخدم جديد</h3>
            <p className="text-xs text-slate-400">
              جرّب تسجيل صديق جديد باستخدام رابط إحالتك لمشاهدة توليد Account ID تسلسلي وإضافة مكافأة الإحالة فوراً.
            </p>
            <form onSubmit={handleTestReferralRegister} className="space-y-3">
              <input
                type="text"
                required
                placeholder="اسم المستخدم الجديد (مثال: خالد علي)"
                value={newUserName}
                onChange={(e) => setNewUserName(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                className="w-full rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-sky-400"
              >
                تسجيل مستخدم عبر رابط الإحالة
              </button>
            </form>
            <div className="border-t border-slate-800 pt-3">
              <div className="mb-2 text-xs text-slate-400">الحسابات المسجلة (اضغط للتبديل):</div>
              <div className="flex flex-wrap gap-2">
                {data.users.map((u) => (
                  <button
                    key={u.telegram_id}
                    type="button"
                    onClick={() => onSwitchUser(u.telegram_id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs ${
                      u.telegram_id === data.currentUser.telegram_id
                        ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                        : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {u.first_name} (#{u.account_id})
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECTION: SUPPORT & CHANNELS */}
      {section === 'support' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-3">
            <h3 className="text-lg font-bold text-white">الدعم الفني وخدمة العملاء</h3>
            <p className="whitespace-pre-line text-sm text-slate-300 leading-relaxed">
              {(data.settings.support_text || '').replaceAll('{admin_id}', String(data.adminId))}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-3">
            <h3 className="text-lg font-bold text-white">قنوات الاشتراك الإجباري</h3>
            <p className="text-xs text-slate-400 whitespace-pre-line">{data.settings.channel_sub_text}</p>
            <div className="space-y-2 pt-2">
              {data.requiredChannels.map((ch) => (
                <a
                  key={ch.id}
                  href={ch.invite_link}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-sm text-sky-300 hover:border-sky-500/50"
                >
                  <span className="font-semibold">{ch.title}</span>
                  <ExternalLink className="h-4 w-4" />
                </a>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ORDER MODAL */}
      {activeService && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs text-sky-400 font-semibold">تأكيد طلب الخدمة</div>
                <h3 className="mt-1 text-lg font-bold text-white">{activeService.name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveService(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <XCircle className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs text-slate-400">{activeService.description}</p>

            {activeService.api_type === 'sms' ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200 flex items-start gap-2.5">
                <Smartphone className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
                <span>
                  سيتم حجز رقم افتراضي فوري وتخصيص طلب لتلقي كود التفعيل (OTP). يمكنك إلغاء الرقم واسترداد الرصيد قبل
                  وصول الكود.
                </span>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    الرابط أو المعرف (Link / ID)
                  </label>
                  <input
                    type="text"
                    placeholder="https://... أو معرّف الحساب / ID اللعبة"
                    value={targetLink}
                    onChange={(e) => setTargetLink(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none"
                  />
                </div>
                {activeService.max_amount > activeService.min_amount && (
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-300">
                      الكمية ({activeService.min_amount} — {activeService.max_amount})
                    </label>
                    <input
                      type="number"
                      min={activeService.min_amount}
                      max={activeService.max_amount}
                      value={quantity}
                      onChange={(e) => setQuantity(Number.parseInt(e.target.value, 10) || activeService.min_amount)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-sm">
              <span className="text-slate-400">التكلفة الإجمالية:</span>
              <span className="font-mono text-lg font-bold tabular-nums text-emerald-400">
                {fmtMoney(estimatedCost)}
              </span>
            </div>

            {data.currentUser.balance < estimatedCost && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
                رصيدك الحالي ({fmtMoney(data.currentUser.balance)}) أقل من تكلفة الطلب. يرجى شحن الرصيد أولاً.
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={handleOrderSubmit}
                disabled={submitting || data.currentUser.balance < estimatedCost}
                className="flex-1 rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
              >
                {submitting ? 'جاري التنفيذ...' : 'تأكيد وتنفيذ الطلب'}
              </button>
              <button
                type="button"
                onClick={() => setActiveService(null)}
                className="rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-800"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
