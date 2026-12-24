import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Coins,
  Copy,
  CreditCard,
  Crown,
  ExternalLink,
  Globe,
  Headphones,
  Layers,
  MoreHorizontal,
  Package,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Shield,
  ShoppingBag,
  Smartphone,
  User,
  Users,
  Wallet,
  Wrench,
  X,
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
import { sanitizeExternalHref } from '../utils/safeHref';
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

const SMS_AUTO_POLL_INTERVAL_SEC = 5;
const UNSAFE_HTML_OR_SCHEME_RE = /^(javascript|data|vbscript|file|about):|<[^>]*>/i;

function validateClientTargetLink(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return 'يرجى إدخال الرابط أو المعرّف المستهدف.';
  if (clean.length < 2) return 'الرابط أو المعرّف قصير جداً (حرفان على الأقل).';
  if (clean.length > 500) return 'الرابط المستهدف طويل جداً (الحد الأقصى 500 حرف).';
  if (UNSAFE_HTML_OR_SCHEME_RE.test(clean)) return 'صيغة الرابط أو الوسوم غير مسموح بها أمنياً.';
  if (/^https?:\/\//i.test(clean)) {
    if (/\s/.test(clean)) return 'الرابط لا يجب أن يحتوي على مسافات.';
    try {
      const parsed = new URL(clean);
      if (!parsed.hostname || !parsed.hostname.includes('.')) {
        return 'صيغة رابط الموقع غير مكتملة.';
      }
    } catch {
      return 'صيغة الرابط غير صالحة.';
    }
  }
  return null;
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
  const [quantityInput, setQuantityInput] = useState<string>('1');
  const [orderTouched, setOrderTouched] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busySmsOrderId, setBusySmsOrderId] = useState<number | null>(null);
  const [checkingSmsOrderId, setCheckingSmsOrderId] = useState<number | null>(null);
  const [busySmmCheckId, setBusySmmCheckId] = useState<number | null>(null);
  const [ordersStatusFilter, setOrdersStatusFilter] = useState<'all' | 'processing' | 'completed' | 'cancelled'>('all');
  const [autoPollSms, setAutoPollSms] = useState(true);
  const [pollCountdown, setPollCountdown] = useState(SMS_AUTO_POLL_INTERVAL_SEC);
  const [isAutoPollingNow, setIsAutoPollingNow] = useState(false);
  const pollInFlightRef = useRef(false);
  const [smmLiveStatus, setSmmLiveStatus] = useState<
    Record<number, { status?: string; startCount?: string; remains?: string }>
  >({});

  const handleCheckSmmStatus = async (orderId: number) => {
    setBusySmmCheckId(orderId);
    try {
      const res = await api.checkSmmOrderStatus(orderId, data.currentUser.telegram_id);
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
  const [depositTouched, setDepositTouched] = useState(false);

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
    setQuantityInput(String(svc.min_amount));
    setOrderTouched(false);
    setCheckoutError(null);
  };

  const orderValidation = useMemo(() => {
    if (!activeService || activeService.api_type === 'sms') {
      return { linkError: null as string | null, qtyError: null as string | null, validQty: 1 };
    }
    const linkError = validateClientTargetLink(targetLink);
    const trimmedQty = quantityInput.trim();
    const parsedInt = /^\d+$/.test(trimmedQty) ? Number.parseInt(trimmedQty, 10) : Number.NaN;
    let qtyError: string | null = null;
    if (activeService.max_amount > activeService.min_amount) {
      if (!Number.isInteger(parsedInt)) {
        qtyError = 'يرجى إدخال كمية صحيحة بالأرقام فقط.';
      } else if (parsedInt < activeService.min_amount || parsedInt > activeService.max_amount) {
        qtyError = `الكمية يجب أن تكون بين ${activeService.min_amount.toLocaleString('en-US')} و ${activeService.max_amount.toLocaleString('en-US')}.`;
      }
    }
    return {
      linkError,
      qtyError,
      validQty: Number.isInteger(parsedInt) ? parsedInt : activeService.min_amount,
    };
  }, [activeService, targetLink, quantityInput]);

  useEffect(() => {
    if (!activeService && !mobileMoreOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (mobileMoreOpen) {
          setMobileMoreOpen(false);
        } else if (activeService && !submitting) {
          setActiveService(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeService, mobileMoreOpen, submitting]);

  const waitingSmsOrders = useMemo(
    () =>
      data.userOrders.filter(
        (o) => o.api_type === 'sms' && o.status === 'processing' && !o.sms_code
      ),
    [data.userOrders]
  );

  const pollWaitingSmsOrders = useCallback(
    async (silent = true) => {
      if (pollInFlightRef.current || waitingSmsOrders.length === 0) return;
      pollInFlightRef.current = true;
      setIsAutoPollingNow(true);
      try {
        let receivedAny = false;
        for (const ord of waitingSmsOrders.slice(0, 4)) {
          try {
            const res = await api.checkSmsCode(ord.id, data.currentUser.telegram_id);
            if (res.status === 'ok' && res.code) {
              receivedAny = true;
              onNotify(`وصل كود التفعيل للرقم ${ord.phone_number || ''}: ${res.code}`, 'success', {
                title: `تم استلام الكود (#${ord.id})`,
                duration: 7000,
              });
            }
          } catch {
            // Keep background polling resilient per order
          }
        }
        if (receivedAny || !silent) {
          await onRefresh();
        }
      } finally {
        pollInFlightRef.current = false;
        setIsAutoPollingNow(false);
        setPollCountdown(SMS_AUTO_POLL_INTERVAL_SEC);
      }
    },
    [waitingSmsOrders, data.currentUser.telegram_id, onNotify, onRefresh]
  );

  useEffect(() => {
    if (section !== 'orders' || !autoPollSms || waitingSmsOrders.length === 0) {
      setPollCountdown(SMS_AUTO_POLL_INTERVAL_SEC);
      return;
    }
    const timer = window.setInterval(() => {
      setPollCountdown((prev) => {
        if (prev <= 1) {
          void pollWaitingSmsOrders(true);
          return SMS_AUTO_POLL_INTERVAL_SEC;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [section, autoPollSms, waitingSmsOrders.length, pollWaitingSmsOrders]);

  const handleOrderSubmit = async () => {
    if (!activeService) return;
    setOrderTouched(true);
    setCheckoutError(null);
    if (orderValidation.linkError || orderValidation.qtyError) {
      onNotify(orderValidation.linkError || orderValidation.qtyError || 'يرجى التحقق من الحقول المدخلة.', 'warning');
      return;
    }
    setSubmitting(true);
    try {
      const submitQty =
        activeService.api_type === 'sms' ? 1 : orderValidation.validQty;
      const res = await api.createOrder({
        userId: data.currentUser.telegram_id,
        serviceId: activeService.id,
        targetLink: activeService.api_type === 'sms' ? undefined : targetLink.trim(),
        quantity: submitQty,
      });
      setActiveService(null);
      setCheckoutError(null);
      await onRefresh();
      setSection('orders');
      if (res.order.phone_number) {
        setAutoPollSms(true);
        onNotify(`تم حجز الرقم ${res.order.phone_number} بنجاح! بدأ الفحص التلقائي لوصول الكود.`, 'success', {
          title: 'تم حجز الرقم الافتراضي',
        });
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
      const rawMsg = err instanceof Error ? err.message : 'تعذر تنفيذ الطلب مؤقتاً.';
      const friendlyMsg = /NO_NUMBERS|لا توجد أرقام|نفذ|stock|available/i.test(rawMsg)
        ? 'نعتذر لك، نفذ مخزون الأرقام لهذه الخدمة حالياً لدى المزود المحدد. لم يتم خصم أي مبلغ من رصيدك ويمكنك المحاولة مجدداً بعد لحظات.'
        : rawMsg;
      setCheckoutError(friendlyMsg);
      onNotify(friendlyMsg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckSms = async (orderId: number) => {
    setCheckingSmsOrderId(orderId);
    try {
      const res = await api.checkSmsCode(orderId, data.currentUser.telegram_id);
      await onRefresh();
      if (res.status === 'ok' && res.code) {
        onNotify(`وصل كود التفعيل بنجاح: ${res.code}`, 'success', { title: 'تم استلام الكود' });
      } else if (res.status === 'waiting') {
        onNotify('لم يصل كود التفعيل بعد، سيواصل النظام المتابعة أو يمكنك المحاولة بعد لحظات.', 'info', {
          title: 'بانتظار وصول الكود',
        });
      } else {
        onNotify(res.message || 'تعذر قراءة حالة التفعيل.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'خطأ أثناء فحص الكود.', 'error');
    } finally {
      setCheckingSmsOrderId(null);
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

  const depositValidation = useMemo(() => {
    let amountError: string | null = null;
    if (parsedDepositOriginal <= 0) {
      amountError = 'يرجى إدخال مبلغ صحيح أكبر من 0.';
    } else if (estimatedDepositUsd < 0.00001 || estimatedDepositUsd > 50_000) {
      amountError = 'المبلغ المحول يجب أن يعادل قيمة بين $0.00001 و $50,000.';
    }

    const cleanNote = receiptNote.trim();
    let noteError: string | null = null;
    if (cleanNote.length < 3) {
      noteError = 'يرجى إدخال رقم الحوالة أو ملاحظة الإيصال (3 أحرف على الأقل).';
    } else if (cleanNote.length > 500) {
      noteError = 'ملاحظة الإيصال طويلة جداً (الحد الأقصى 500 حرف).';
    } else if (/<[^>]*>/.test(cleanNote)) {
      noteError = 'ملاحظة الإيصال تحتوي على وسوم غير مسموح بها.';
    }

    return { amountError, noteError };
  }, [parsedDepositOriginal, estimatedDepositUsd, receiptNote]);

  const handleSubmitDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDepositTouched(true);
    if (depositValidation.amountError || depositValidation.noteError) {
      onNotify(
        depositValidation.amountError || depositValidation.noteError || 'يرجى مراجعة بيانات طلب الشحن.',
        'warning'
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.createDeposit({
        userId: data.currentUser.telegram_id,
        methodKey: selectedPayKey,
        amount: Number.parseFloat(depositAmount),
        currencyCode: selectedDepositCurrency.code,
        receiptNote: receiptNote.trim(),
      });
      setReceiptNote('');
      setDepositTouched(false);
      await onRefresh();
      const dep = res.deposit;
      const summaryMsg =
        dep.currency_code && dep.currency_code !== 'USD' && dep.original_amount !== undefined
          ? `تم إرسال طلب الشحن #${dep.id} بمبلغ ${formatCurrencyAmountNumeric(dep.original_amount, selectedDepositCurrency.decimals)} ${dep.currency_symbol || ''} (يعادل $${formatUsdPrice(dep.amount)}) وهو الآن بانتظار موافقة المشرف.`
          : `تم إرسال طلب الشحن #${dep.id} بمبلغ $${formatUsdPrice(dep.amount)} وهو الآن بانتظار موافقة المشرف.`;
      onNotify(summaryMsg, 'success');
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

  const maintenanceMode = (data.settings.maintenance_mode ?? '0') === '1';
  const maintenanceMessage =
    data.settings.maintenance_text?.trim() ||
    'البوت والمتجر حالياً في حالة صيانة مؤقتة لتطوير الخدمات وتحسين الأداء.\nسوف تعود الخدمة للعمل في أقرب وقت ممكن، شكراً لتفهمكم وصبركم!';

  if (maintenanceMode && !data.isAdmin) {
    return (
      <div className="mx-auto max-w-2xl py-8 sm:py-12">
        <div
          data-testid="storefront-maintenance-screen"
          className="rounded-2xl border border-amber-500/30 bg-slate-900 px-6 py-10 text-center space-y-5"
        >
          <div className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-300">
            <Wrench className="h-7 w-7" />
          </div>
          <div className="space-y-2.5">
            <h2 className="text-xl sm:text-2xl font-extrabold text-white [text-wrap:balance]">
              البوت والمتجر في حالة صيانة حالياً
            </h2>
            <p className="mx-auto max-w-xl whitespace-pre-line text-sm sm:text-base text-slate-300 leading-relaxed">
              {maintenanceMessage}
            </p>
            <p className="text-xs text-slate-400">
              سوف ترجع الخدمة للعمل في أقرب وقت ممكن فور انتهاء أعمال الصيانة والتحديث.
            </p>
          </div>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-300 transition"
            >
              <RefreshCw className="h-4 w-4 shrink-0" />
              <span>تحديث والتحقق من عودة الخدمة</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-24 md:space-y-6 md:pb-0">
      {maintenanceMode && data.isAdmin && (
        <div className="flex items-center gap-2.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs font-semibold text-amber-200">
          <Wrench className="h-4 w-4 shrink-0 text-amber-300" />
          <span>
            وضع الصيانة مفعّل حالياً للعملاء: أنت تشاهد المتجر الآن بصلاحية الإدارة فقط بينما يرى العملاء إشعار الصيانة.
          </span>
        </div>
      )}
      {/* Welcome & Wallet Banner */}
      <div className="rounded-2xl border border-slate-800 bg-gradient-to-l from-slate-900 via-slate-900 to-sky-950/50 p-4 sm:p-5 shadow-lg">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-sky-400">
              <span>معرّف الحساب:</span>
              <span className="font-mono text-sky-300" dir="ltr">
                #{data.currentUser.account_id}
              </span>
              {data.currentUser.is_banned && (
                <>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span className="font-bold text-rose-400">حساب محظور</span>
                </>
              )}
            </div>
            <h2 className="text-lg sm:text-xl font-bold text-white">
              أهلاً بك يا {data.currentUser.first_name}
            </h2>
            <p className="max-w-2xl whitespace-pre-line text-xs sm:text-sm text-slate-300 leading-relaxed">
              {welcomePreview}
            </p>
          </div>
          <div className="flex flex-col gap-2.5 shrink-0 sm:flex-row sm:items-center">
            <div className="flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-slate-950/90 px-3 py-2">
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
                className="w-full bg-transparent text-xs font-bold text-slate-100 focus:outline-none disabled:opacity-50"
              >
                {activeCurrencies.map((c) => (
                  <option key={c.code} value={c.code} className="bg-slate-900 text-white">
                    {c.buttonLabel}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 sm:px-5 sm:py-3.5">
              <Wallet className="h-6 w-6 sm:h-7 sm:w-7 text-emerald-400 shrink-0" />
              <div>
                <div className="text-xs text-emerald-300">الرصيد المتاح ({activeCurrency.name})</div>
                <div
                  data-testid="storefront-wallet-balance"
                  className="font-mono text-xl sm:text-2xl font-bold tabular-nums text-white"
                >
                  {fmtMoney(data.currentUser.balance)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Sub-navigation: single-row horizontal swipe rail on mobile, wrap on desktop */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1.5 md:flex-wrap md:overflow-visible md:pb-0">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-xs sm:text-sm font-semibold transition ${
                active
                  ? 'bg-sky-500 text-slate-950 shadow-md shadow-sky-500/20'
                  : 'border border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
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
                const safeHref = sanitizeExternalHref(btn.target_value);
                if (!safeHref) {
                  return (
                    <span
                      key={btn.id}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-400"
                    >
                      {btn.label}
                    </span>
                  );
                }
                return (
                  <a
                    key={btn.id}
                    href={safeHref}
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
                      } else if (btn.target_value === 'stars_menu') {
                        const starsCat = data.categories.find((c) =>
                          c.name.toLowerCase().includes('stars') || c.name.includes('نجوم')
                        );
                        setSection('catalog');
                        if (starsCat) {
                          setSelectedCategoryId(starsCat.id);
                        } else {
                          setSelectedCategoryId('all');
                          setCatalogQuery('نجوم');
                        }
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
            <div className="flex items-center gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible md:pb-0">
              <button
                type="button"
                onClick={() => setSelectedCategoryId('all')}
                className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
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
                  className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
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
                        textCls: 'text-emerald-400',
                      }
                    : svc.api_type === 'smm'
                      ? {
                          label: providerLabel ? `${providerLabel} • SMM` : 'JAP SMM تلقائي',
                          textCls: 'text-sky-400',
                        }
                      : {
                          label: providerLabel || 'تنفيذ مباشر',
                          textCls: 'text-amber-300',
                        };

                return (
                  <div
                    key={svc.id}
                    className="storefront-service-card group flex flex-col justify-between rounded-2xl p-5 transition-all duration-300 hover:-translate-y-1.5 hover:border-sky-500/50 hover:shadow-2xl hover:shadow-sky-500/15"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-slate-400 group-hover:text-sky-300 transition-colors">
                          <span className="inline-block shrink-0 transition-transform duration-300 group-hover:scale-125 group-hover:rotate-6">
                            {svc.category_icon || '🏷️'}
                          </span>
                          <span className="truncate">
                            {data.isAdmin ? `${svc.category_name}` : 'خدمة فورية'}
                          </span>
                        </span>
                        <span className={`shrink-0 text-[11px] font-bold ${badge.textCls}`}>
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
                          الحد: <span className="font-mono tabular-nums text-slate-200">{svc.min_amount}</span> —{' '}
                          <span className="font-mono tabular-nums text-slate-200">{svc.max_amount}</span>
                        </span>
                        <span className="font-mono text-lg font-bold tabular-nums text-emerald-400 group-hover:scale-105 transition-transform">
                          {fmtMoney(svc.price)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openOrderModal(svc)}
                        disabled={data.currentUser.is_banned}
                        className="min-h-[44px] w-full rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-md shadow-sky-500/20 transition-all duration-300 hover:bg-sky-400 hover:shadow-lg hover:shadow-sky-500/40 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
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

            <form onSubmit={handleSubmitDeposit} noValidate className="space-y-3 pt-2">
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
                  className={`w-full rounded-xl border bg-slate-950 px-3.5 py-2.5 font-mono text-sm text-white focus:outline-none ${
                    depositTouched && depositValidation.amountError
                      ? 'border-rose-500/80 focus:border-rose-400'
                      : 'border-slate-700 focus:border-sky-500'
                  }`}
                />
                {depositTouched && depositValidation.amountError && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-xs text-rose-400">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{depositValidation.amountError}</span>
                  </p>
                )}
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
                  className={`w-full rounded-xl border bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:outline-none ${
                    depositTouched && depositValidation.noteError
                      ? 'border-rose-500/80 focus:border-rose-400'
                      : 'border-slate-700 focus:border-sky-500'
                  }`}
                />
                {depositTouched && depositValidation.noteError && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-xs text-rose-400">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{depositValidation.noteError}</span>
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
              >
                {submitting && <span className="btn-spinner" aria-hidden="true" />}
                <span>{submitting ? 'جاري إرسال الطلب...' : 'إرسال طلب تأكيد الإيداع'}</span>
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
      {section === 'orders' && (() => {
        const counts = {
          all: data.userOrders.length,
          processing: data.userOrders.filter((o) => o.status === 'processing' || o.status === 'pending').length,
          completed: data.userOrders.filter((o) => o.status === 'completed').length,
          cancelled: data.userOrders.filter((o) => o.status === 'cancelled').length,
        };
        const visibleOrders = data.userOrders.filter((o) => {
          if (ordersStatusFilter === 'all') return true;
          if (ordersStatusFilter === 'processing') return o.status === 'processing' || o.status === 'pending';
          return o.status === ordersStatusFilter;
        });

        return (
        <div className="page-transition space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-bold text-white">سجل طلباتي ({data.userOrders.length})</h3>
              <p className="text-xs text-slate-400">
                متابعة فورية لأكواد التفعيل وطلبات الخدمات وحالات الاسترداد
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'all', label: `الكل (${counts.all})` },
                  { id: 'processing', label: `نشط (${counts.processing})` },
                  { id: 'completed', label: `مكتمل (${counts.completed})` },
                  { id: 'cancelled', label: `ملغي (${counts.cancelled})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setOrdersStatusFilter(tab.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    ordersStatusFilter === tab.id
                      ? 'bg-sky-500 text-slate-950'
                      : 'border border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {waitingSmsOrders.length > 0 && (
            <div className="rounded-xl border border-sky-500/35 bg-gradient-to-l from-sky-500/10 via-slate-950/80 to-emerald-500/10 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="relative flex h-3 w-3">
                    <span
                      className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${
                        autoPollSms ? 'animate-ping bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                    <span
                      className={`relative inline-flex h-3 w-3 rounded-full ${
                        autoPollSms ? 'bg-emerald-400' : 'bg-amber-400'
                      }`}
                    />
                  </span>
                  <div className="space-y-0.5">
                    <div className="text-sm font-bold text-white">
                      {waitingSmsOrders.length === 1
                        ? 'يوجد رقم نشط بانتظار وصول كود التفعيل (OTP)'
                        : `يوجد ${waitingSmsOrders.length} أرقام نشطة بانتظار وصول الكود (OTP)`}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-slate-300">
                      <Clock className="h-3.5 w-3.5 text-sky-400" />
                      {autoPollSms ? (
                        <span>
                          {isAutoPollingNow
                            ? 'جاري فحص وصول الأكواد الآن...'
                            : `فحص تلقائي خلال ${pollCountdown} ثوانٍ`}
                        </span>
                      ) : (
                        <span>الفحص التلقائي متوقف مؤقتاً</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAutoPollSms((v) => !v)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
                  >
                    {autoPollSms ? (
                      <>
                        <Pause className="h-3.5 w-3.5 text-amber-400" /> إيقاف التلقائي
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5 text-emerald-400" /> تشغيل التلقائي
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={isAutoPollingNow}
                    onClick={() => void pollWaitingSmsOrders(false)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                  >
                    {isAutoPollingNow ? (
                      <span className="btn-spinner" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>{isAutoPollingNow ? 'جاري الفحص...' : 'فحص جميع الأرقام الآن'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {visibleOrders.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
              {data.userOrders.length === 0
                ? 'ليس لديك أي طلبات بعد. تصفح الأقسام واطلب خدمتك الأولى الآن.'
                : 'لا توجد طلبات مطابقة للتصفية الحالية.'}
            </p>
          ) : (
            <div className="space-y-3">
              {visibleOrders.map((order) => (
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
                      <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Smartphone className="h-4 w-4 text-sky-400" />
                            <span className="text-xs font-bold text-sky-200">الرقم المخصص لاستقبال الكود:</span>
                            <span className="font-mono text-base font-extrabold tracking-wide text-white" dir="ltr">
                              {order.phone_number || order.target_link}
                            </span>
                          </div>
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/35 bg-slate-950/80 px-2.5 py-1 text-[11px] font-bold text-sky-300">
                            {checkingSmsOrderId === order.id ? (
                              <span className="btn-spinner" aria-hidden="true" />
                            ) : (
                              <Clock className="h-3.5 w-3.5 text-emerald-400 animate-pulse" />
                            )}
                            <span>
                              {checkingSmsOrderId === order.id ? 'جاري التحقق...' : 'بانتظار وصول رسالة OTP'}
                            </span>
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                          <span>استخدم الرقم في التطبيق المطلوب، وسيتم التقاط الكود تلقائياً أو عند الضغط على «استلام الكود».</span>
                          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-200">
                            التغييرات: {order.replace_count ?? 0}{' '}
                            {data.replacementPolicy?.unlimitedReplacements !== false
                              ? '(غير محدود ∞)'
                              : `/ ${data.replacementPolicy?.maxFreeReplacements ?? 5}`}
                          </span>
                        </div>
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

                      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" data-testid={`sms-actions-${order.id}`}>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id || checkingSmsOrderId === order.id}
                          onClick={() => handleCheckSms(order.id)}
                          className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
                        >
                          {checkingSmsOrderId === order.id ? (
                            <span className="btn-spinner" aria-hidden="true" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          <span>{checkingSmsOrderId === order.id ? 'جاري فحص الكود...' : 'استلام الكود'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id || checkingSmsOrderId === order.id}
                          onClick={() => handleReplaceSms(order.id, 'manual')}
                          className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/20 px-3.5 py-2 text-xs font-bold text-amber-300 transition hover:bg-amber-500/30 disabled:opacity-50"
                        >
                          {busySmsOrderId === order.id ? (
                            <span className="btn-spinner" aria-hidden="true" />
                          ) : (
                            <Repeat className="h-3.5 w-3.5" />
                          )}
                          <span>{busySmsOrderId === order.id ? 'جاري التغيير...' : 'تغيير الرقم'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id || checkingSmsOrderId === order.id}
                          onClick={() => handleCancelSms(order.id)}
                          className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-50"
                        >
                          {busySmsOrderId === order.id ? (
                            <span className="btn-spinner" aria-hidden="true" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5" />
                          )}
                          <span>الغاء شراء الرقم</span>
                        </button>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id}
                          onClick={() => copyText(order.phone_number || order.target_link || '')}
                          className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          <Copy className="h-3.5 w-3.5" /> نسخ الرقم
                        </button>
                        <button
                          type="button"
                          disabled={busySmsOrderId === order.id}
                          onClick={() => setSection('catalog')}
                          className="col-span-2 flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50 sm:col-span-1"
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
        );
      })()}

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
              {data.requiredChannels.map((ch) => {
                const safeHref = sanitizeExternalHref(ch.invite_link);
                if (!safeHref) {
                  return (
                    <div
                      key={ch.id}
                      className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-sm text-slate-400"
                    >
                      <span className="font-semibold">{ch.title}</span>
                    </div>
                  );
                }
                return (
                  <a
                    key={ch.id}
                    href={safeHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-sm text-sky-300 hover:border-sky-500/50"
                  >
                    <span className="font-semibold">{ch.title}</span>
                    <ExternalLink className="h-4 w-4" />
                  </a>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ORDER BOTTOM SHEET (MOBILE) / MODAL (DESKTOP) */}
      {activeService && (() => {
        const isInsufficient = data.currentUser.balance < estimatedCost;
        const remainingAfterOrder = Math.max(0, roundUsdPrecision(data.currentUser.balance - estimatedCost));
        const quickPresetQuantities =
          activeService.max_amount > activeService.min_amount
            ? Array.from(
                new Set([
                  activeService.min_amount,
                  Math.min(activeService.max_amount, activeService.min_amount * 2),
                  Math.min(activeService.max_amount, activeService.min_amount * 5),
                  Math.min(activeService.max_amount, activeService.min_amount * 10),
                ])
              ).filter((q) => q >= activeService.min_amount && q <= activeService.max_amount)
            : [];

        return (
          <div
            className="backdrop-fade-in fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget && !submitting) {
                setActiveService(null);
              }
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="checkout-modal-title"
              className="page-transition flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border-t border-slate-700 bg-slate-900 shadow-2xl sm:rounded-2xl sm:border"
            >
              <div className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-slate-700 sm:hidden" />

              <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 pt-4 pb-3 sm:px-6 sm:pt-5">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold text-sky-400">تأكيد طلب الخدمة</span>
                    <span aria-hidden="true" className="text-slate-600">·</span>
                    <span className="text-[11px] font-semibold text-slate-300">
                      {activeService.api_type === 'sms'
                        ? 'رقم تفعيل فوري (OTP)'
                        : activeService.api_type === 'smm'
                          ? 'خدمة سوشيال تلقائية (SMM)'
                          : 'تنفيذ مباشر'}
                    </span>
                  </div>
                  <h3 id="checkout-modal-title" className="text-base sm:text-lg font-bold text-white leading-snug">
                    {activeService.name}
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  aria-label="إغلاق نافذة الطلب"
                  onClick={() => setActiveService(null)}
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-50"
                >
                  <XCircle className="h-5 w-5" />
                </button>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
                {activeService.description && (
                  <p className="rounded-xl border border-slate-800/80 bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-300 leading-relaxed">
                    {activeService.description}
                  </p>
                )}

                {activeService.api_type === 'sms' ? (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200 flex items-start gap-2.5">
                    <Smartphone className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
                    <span>
                      سيتم حجز رقم افتراضي فوري مع تشغيل المتابعة التلقائية لاستلام كود التفعيل (OTP). يمكنك تبديل الرقم أو إلغاؤه واسترداد الرصيد بالكامل قبل وصول الكود.
                    </span>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-300">
                        الرابط أو المعرف المستهدف (Link / Username / ID)
                      </label>
                      <input
                        type="text"
                        placeholder="https://... أو @username أو معرّف الحساب"
                        value={targetLink}
                        onChange={(e) => setTargetLink(e.target.value)}
                        className={`min-h-[44px] w-full rounded-xl border bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:outline-none ${
                          orderTouched && orderValidation.linkError
                            ? 'border-rose-500/80 focus:border-rose-400'
                            : 'border-slate-700 focus:border-sky-500'
                        }`}
                      />
                      {orderTouched && orderValidation.linkError && (
                        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-rose-400">
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                          <span>{orderValidation.linkError}</span>
                        </p>
                      )}
                    </div>
                    {activeService.max_amount > activeService.min_amount && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <label className="font-semibold text-slate-300">
                            الكمية ({activeService.min_amount.toLocaleString('en-US')} —{' '}
                            {activeService.max_amount.toLocaleString('en-US')})
                          </label>
                          <span className="font-mono text-[11px] text-slate-400">
                            السعر لكل {activeService.min_amount.toLocaleString('en-US')}: {fmtMoney(activeService.price)}
                          </span>
                        </div>
                        <input
                          type="number"
                          step={1}
                          min={activeService.min_amount}
                          max={activeService.max_amount}
                          value={quantityInput}
                          onChange={(e) => {
                            setQuantityInput(e.target.value);
                            const parsed = Number.parseInt(e.target.value, 10);
                            if (Number.isInteger(parsed) && parsed > 0) {
                              setQuantity(parsed);
                            }
                          }}
                          className={`min-h-[44px] w-full rounded-xl border bg-slate-950 px-3.5 py-2.5 font-mono text-sm text-white focus:outline-none ${
                            orderTouched && orderValidation.qtyError
                              ? 'border-rose-500/80 focus:border-rose-400'
                              : 'border-slate-700 focus:border-sky-500'
                          }`}
                        />
                        {quickPresetQuantities.length > 1 && (
                          <div className="flex flex-wrap gap-1.5">
                            {quickPresetQuantities.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => {
                                  setQuantityInput(String(preset));
                                  setQuantity(preset);
                                }}
                                className={`min-h-[38px] rounded-lg border px-3 py-1 font-mono text-xs transition ${
                                  quantityInput === String(preset)
                                    ? 'border-sky-500 bg-sky-500/20 text-sky-200 font-bold'
                                    : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                                }`}
                              >
                                {preset.toLocaleString('en-US')}
                              </button>
                            ))}
                          </div>
                        )}
                        {orderTouched && orderValidation.qtyError && (
                          <p className="flex items-center gap-1.5 text-xs text-rose-400">
                            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                            <span>{orderValidation.qtyError}</span>
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {checkoutError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-3.5 space-y-2 text-xs text-amber-100"
                  >
                    <div className="flex items-start gap-2 font-semibold text-amber-300">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{checkoutError}</span>
                    </div>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleOrderSubmit()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1.5 font-bold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>إعادة المحاولة الآن</span>
                    </button>
                  </div>
                )}

                {/* Wallet & Cost Summary Card */}
                <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between text-slate-400">
                    <span>رصيد محفظتك الحالي:</span>
                    <span className="font-mono font-semibold tabular-nums text-slate-200">
                      {fmtMoney(data.currentUser.balance)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-sm border-t border-slate-800/80 pt-2">
                    <span className="font-semibold text-slate-300">التكلفة الإجمالية:</span>
                    <span className="font-mono text-lg font-bold tabular-nums text-emerald-400">
                      {fmtMoney(estimatedCost)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-400 border-t border-slate-800/80 pt-2">
                    <span>الرصيد المتبقي بعد الطلب:</span>
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        isInsufficient ? 'text-rose-400' : 'text-sky-300'
                      }`}
                    >
                      {isInsufficient
                        ? `ينقصك ${fmtMoney(roundUsdPrecision(estimatedCost - data.currentUser.balance))}`
                        : fmtMoney(remainingAfterOrder)}
                    </span>
                  </div>
                </div>

                {isInsufficient && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                    <span>رصيدك الحالي أقل من تكلفة هذا الطلب.</span>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveService(null);
                        setSection('deposit');
                      }}
                      className="min-h-[44px] rounded-lg bg-emerald-500 px-3.5 py-2 font-bold text-slate-950 hover:bg-emerald-400 transition"
                    >
                      شحن الرصيد الآن
                    </button>
                  </div>
                )}
              </div>

              <div className="flex gap-2 border-t border-slate-800 bg-slate-900/95 px-5 py-3.5 sm:px-6">
                <button
                  type="button"
                  onClick={handleOrderSubmit}
                  disabled={submitting || isInsufficient}
                  className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
                >
                  {submitting && <span className="btn-spinner" aria-hidden="true" />}
                  <span>{submitting ? 'جاري تأكيد الطلب...' : 'تأكيد وتنفيذ الطلب'}</span>
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setActiveService(null)}
                  className="min-h-[44px] rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  إلغاء
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MOBILE "MORE" BOTTOM SHEET */}
      {mobileMoreOpen && (
        <div
          className="backdrop-fade-in fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 backdrop-blur-sm md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileMoreOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="المزيد من الأقسام والمزودين"
            className="page-transition flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-3xl border-t border-slate-700 bg-slate-900 shadow-2xl"
          >
            <div className="mx-auto mt-2.5 h-1.5 w-10 shrink-0 rounded-full bg-slate-700" />
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
              <span className="text-sm font-bold text-white">المزيد والأقسام المتاحة</span>
              <button
                type="button"
                aria-label="إغلاق القائمة"
                onClick={() => setMobileMoreOpen(false)}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="space-y-2">
                <div className="text-[11px] font-bold text-slate-400">حسابي والدعم</div>
                <div className="grid grid-cols-1 gap-2">
                  {(
                    [
                      { id: 'profile', label: 'حسابي ومحفظتي', icon: User },
                      { id: 'referral', label: 'الإحالة والأرباح', icon: Users },
                      { id: 'support', label: 'الدعم والقنوات', icon: Headphones },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const active = section === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSection(item.id);
                          setMobileMoreOpen(false);
                        }}
                        className={`flex min-h-[44px] w-full items-center justify-between rounded-xl border px-4 py-2.5 text-sm font-semibold ${
                          active
                            ? 'border-sky-500 bg-sky-500/15 text-white'
                            : 'border-slate-800 bg-slate-950 text-slate-200'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <Icon className="h-4 w-4 text-sky-400" />
                          <span>{item.label}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-bold text-slate-400">كتالوجات المزودين المنفصلة</div>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'grizzlysms' as const, label: 'Grizzly SMS', icon: Smartphone },
                    { id: 'smspool' as const, label: 'SMSPool', icon: Shield },
                    { id: 'smmkings' as const, label: 'SMMKings', icon: Crown },
                    { id: 'api_catalog' as const, label: 'جميع المزودين', icon: Layers },
                    ...(showHeroSection
                      ? [
                          {
                            id: 'herosms' as const,
                            label: data.settings.herosms_section_label || 'Hero-SMS',
                            icon: Smartphone,
                          },
                        ]
                      : []),
                    ...(showJapSection
                      ? [
                          {
                            id: 'jap' as const,
                            label: data.settings.jap_section_label || 'JustAnotherPanel',
                            icon: Globe,
                          },
                        ]
                      : []),
                  ].map((prov) => {
                    const Icon = prov.icon;
                    const active = section === prov.id;
                    return (
                      <button
                        key={prov.id}
                        type="button"
                        onClick={() => {
                          setSection(prov.id);
                          setMobileMoreOpen(false);
                        }}
                        className={`flex min-h-[44px] items-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold ${
                          active
                            ? 'border-sky-500 bg-sky-500/15 text-white'
                            : 'border-slate-800 bg-slate-950 text-slate-300'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0 text-sky-400" />
                        <span className="truncate">{prov.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MOBILE FIXED THUMB-ZONE NAVIGATION BAR */}
      <nav
        aria-label="التنقل السريع على الجوال"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-800/90 bg-slate-950/95 px-2 py-1.5 backdrop-blur-md md:hidden"
      >
        <div className="mx-auto grid max-w-md grid-cols-4 gap-1">
          {[
            { id: 'catalog' as const, label: 'الخدمات', icon: ShoppingBag, active: section === 'catalog' },
            {
              id: 'orders' as const,
              label: `طلباتي`,
              badge: waitingSmsOrders.length > 0 ? waitingSmsOrders.length : undefined,
              icon: Package,
              active: section === 'orders',
            },
            { id: 'deposit' as const, label: 'الشحن', icon: CreditCard, active: section === 'deposit' },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setMobileMoreOpen(false);
                  setSection(tab.id);
                }}
                className={`relative flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-bold transition ${
                  tab.active ? 'bg-sky-500/15 text-sky-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="whitespace-nowrap">{tab.label}</span>
                {tab.badge !== undefined && (
                  <span className="absolute top-1 left-2 font-mono text-[10px] font-extrabold text-emerald-400 tabular-nums">
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMoreOpen(true)}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-bold transition ${
              mobileMoreOpen ||
              section === 'profile' ||
              section === 'referral' ||
              section === 'support' ||
              section === 'grizzlysms' ||
              section === 'smspool' ||
              section === 'smmkings' ||
              section === 'herosms' ||
              section === 'jap' ||
              section === 'api_catalog'
                ? 'bg-sky-500/15 text-sky-400'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <MoreHorizontal className="h-4 w-4" />
            <span className="whitespace-nowrap">المزيد</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
