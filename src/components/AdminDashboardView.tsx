import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  Coins,
  CreditCard,
  Database,
  Eye,
  EyeOff,
  FolderPlus,
  History,
  Layers,
  LayoutDashboard,
  Megaphone,
  Menu,
  MessageSquareText,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  Rocket,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Terminal,
  Trash2,
  Users,
  Wallet,
  Wand2,
  Wrench,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { AdminOverviewData, ServiceApiType, WebhookAuditRecord } from '../types';
import { REPLY_TEMPLATE_VARIABLES } from '../utils/botStructureStudio';
import type { NotifyFn } from '../utils/toastQueue';
import AdminAnalyticsChart from './AdminAnalyticsChart';
import BotBuilderStudio from './BotBuilderStudio';
import { BotButtonsManager } from './BotButtonsManager';
import BotCommandsManager from './BotCommandsManager';
import BotStepByStepBuilder from './BotStepByStepBuilder';
import ChannelTemplateEditor from './ChannelTemplateEditor';
import CurrencyManager from './CurrencyManager';
import DefaultBotButtonsManager from './DefaultBotButtonsManager';
import MultiProviderCatalogView from './MultiProviderCatalogView';
import ProviderHubSection from './ProviderHubSection';
import ProviderLogsSection from './ProviderLogsSection';
import TransactionHistoryTable from './TransactionHistoryTable';
import FinancialWalletTrackingSection from './FinancialWalletTrackingSection';
import BackupManagerSection from './BackupManagerSection';
import TelegramStarsLabSection from './TelegramStarsLabSection';
import ConfirmModal from './ConfirmModal';
import DashboardSkeleton, { type DashboardSkeletonVariant } from './DashboardSkeleton';

export type AdminTab =
  | 'overview'
  | 'catalog_explorer'
  | 'wizard'
  | 'commands'
  | 'default_buttons'
  | 'buttons'
  | 'catalog'
  | 'studio'
  | 'transactions'
  | 'financial_ledger'
  | 'deposits'
  | 'users'
  | 'texts'
  | 'currencies'
  | 'channel_template'
  | 'channels'
  | 'providers'
  | 'telegram_stars'
  | 'provider_logs'
  | 'webhook_logs'
  | 'backup';

interface Props {
  onRefreshParent: () => Promise<void>;
  onNotify: NotifyFn;
  initialTab?: AdminTab;
}

const TAB_META: Record<AdminTab, { title: string; subtitle: string }> = {
  overview: {
    title: 'نظرة عامة والتحليلات',
    subtitle: 'ملخص الأداء، حجم المبيعات، والوصول السريع لهيكلة البوت والعمليات.',
  },
  catalog_explorer: {
    title: 'تصفح وتجربة جميع الخدمات والبرمجيات',
    subtitle: 'استعرض جميع خدمات وبرمجيات المواقع الـ 9 في مكان واحد، جرب أي خدمة مجاناً أو حياً، وأضف ما يعجبك للبوت للعملاء فوراً.',
  },
  wizard: {
    title: 'إعداد واجهة البوت والخدمات خطوة بخطوة',
    subtitle: 'حفظ الأوامر، استعراض خدمات Hero-SMS، تأسيس الأزرار مثل شراء أرقام واتساب، وربط كل خدمة بالموقع المناسب مع اختبار فوري.',
  },
  commands: {
    title: 'أوامر البوت الأساسية والمخصصة',
    subtitle: 'حفظ وتعديل جميع أوامر التحكم في بوت تليجرام (/start، /services، /buy، /orders...) ومزامنتها.',
  },
  default_buttons: {
    title: 'الأزرار الافتراضية للبوت',
    subtitle: 'التحكم الكامل في أزرار القائمة الرئيسية الافتراضية، أزرار طلبات الأرقام الـ 5، وأزرار التنقل والإدارة.',
  },
  buttons: {
    title: 'هيكلة أزرار البوت والردود المخصصة',
    subtitle: 'تنظيم القائمة الرئيسية والأزرار الفرعية بدقة: ربط كل زر بخدمته مباشرة بدون أقسام وتخصيص رسالة الرد التلقائي.',
  },
  catalog: {
    title: 'مختبر الأقسام والخدمات ورسائل الرد',
    subtitle: 'الأقسام متاحة هنا في صفحة الإدارة للاختبار وتجربة الخدمات فقط (مخفية عن عملاء بوت تيليجرام)، مع إدارة تسعير الخدمات المستقلة ورسائل ردها.',
  },
  studio: {
    title: 'المحاكي وتصدير إعدادات البوت',
    subtitle: 'اختبار مسارات البوت، توليد إعدادات أزرار تليجرام JSON، وإدارة دليل الدول.',
  },
  transactions: {
    title: 'سجل العمليات والطلبات',
    subtitle: 'متابعة طلبات الأرقام الافتراضية وخدمات السوشيال ميديا وإشعارات القناة العامة.',
  },
  financial_ledger: {
    title: 'تتبع العمليات المالية وشحن المحفظة',
    subtitle: 'مراجعة شاملة لجميع حركات المحفظة (الشحن، خصومات الطلبات، الاستردادات، التعديلات اليدوية) مع التصفية بالحالة والتاريخ.',
  },
  deposits: {
    title: 'طلبات شحن المحفظة',
    subtitle: 'مراجعة واعتماد أو رفض إيداعات العملاء وإضافتها تلقائياً للمحفظة مع التصفية حسب الحالة والتاريخ.',
  },
  users: {
    title: 'المستخدمون والأرصدة',
    subtitle: 'البحث في حسابات العملاء، تعديل الأرصدة يدوياً، وإدارة الحظر.',
  },
  texts: {
    title: 'الرسائل العامة وطرق الدفع',
    subtitle: 'تعديل الرسالة الترحيبية ونصوص البوت العامة وتفاصيل وسائل الشحن.',
  },
  currencies: {
    title: 'العملات وأسعار الصرف',
    subtitle: 'إضافة وتعديل عملات البوت (دولار، سعودي، يمني شمال/جنوب...) وأسعار الصرف للعملاء.',
  },
  channel_template: {
    title: 'قالب إشعارات القناة التلقائية',
    subtitle: 'تخصيص رسالة النشر التلقائي لقناة تيليجرام بالمتغيرات الحية {{service_name}} و {{price}} و {{button_link}} مع معاينة الموبايل وسطح المكتب.',
  },
  channels: {
    title: 'القنوات الإجبارية والإذاعة',
    subtitle: 'إدارة قنوات الاشتراك الإجباري وإرسال رسائل إذاعية جماعية لجميع المستخدمين.',
  },
  providers: {
    title: 'إدارة مزودي الـ API',
    subtitle: 'فحص أرصدة المزودين، استيراد الخدمات والدول، وضبط هامش الربح التلقائي.',
  },
  telegram_stars: {
    title: 'دليل واختبار نجوم تيليجرام',
    subtitle: 'دليل خطوة بخطوة للتحقق من وصول النجوم بشكل حقيقي، تنفيذ طلبات اختبارية، ومعاينة الردود الفورية للبوت.',
  },
  provider_logs: {
    title: 'سجلات طلبات وأخطاء المزودين (الصيانة)',
    subtitle: 'مراجعة استدعاءات وأخطاء 5sim و Hero-SMS و GrizzlySMS و SMSPool و Vak-SMS و Peakerr و SMMKings و BulkFollows و JustAnotherPanel.',
  },
  webhook_logs: {
    title: 'سجل ومراقبة الويب هوك (Webhooks)',
    subtitle: 'مراقبة فورية للطلبات الواردة من تيليجرام، عناوين IP، أوقات الطلب، وحالة التحقق من TELEGRAM_WEBHOOK_SECRET.',
  },
  backup: {
    title: 'النسخ الاحتياطي والاستعادة',
    subtitle: 'تصدير واستعادة إعدادات البوت والخدمات والأزرار كملف JSON آمن لضمان حماية بياناتك.',
  },
};

export default function AdminDashboardView({ onRefreshParent, onNotify, initialTab }: Props) {
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [tab, setTab] = useState<AdminTab>(initialTab ?? 'overview');
  const [logsInitialProvider, setLogsInitialProvider] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [togglingMaintenance, setTogglingMaintenance] = useState(false);
  const [tabSwitching, setTabSwitching] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('admin_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => Promise<void>;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: async () => {},
  });

  const selectTab = (nextTab: AdminTab) => {
    setMobileDrawerOpen(false);
    if (nextTab === tab) return;
    setTab(nextTab);
    setTabSwitching(true);
  };

  useEffect(() => {
    if (!tabSwitching) return;
    const timer = window.setTimeout(() => setTabSwitching(false), 180);
    return () => window.clearTimeout(timer);
  }, [tabSwitching]);

  useEffect(() => {
    try {
      window.localStorage.setItem('admin_sidebar_collapsed', sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileDrawerOpen]);

  useEffect(() => {
    if (initialTab && initialTab !== tab) {
      setTab(initialTab);
      setTabSwitching(true);
    }
  }, [initialTab]);

  // Category & Service form states
  const [catName, setCatName] = useState('');
  const [catIcon, setCatIcon] = useState('💎');
  const [catDesc, setCatDesc] = useState('');
  const [editingCatId, setEditingCatId] = useState<number | null>(null);
  const [editCatDraft, setEditCatDraft] = useState<{
    icon: string;
    name: string;
    description: string;
  }>({
    icon: '',
    name: '',
    description: '',
  });
  const [editingSvcId, setEditingSvcId] = useState<number | null>(null);
  const [editSvcDraft, setEditSvcDraft] = useState<{
    name: string;
    description: string;
    provider_name: string;
    api_service_id: string;
    reply_message: string;
  }>({
    name: '',
    description: '',
    provider_name: '',
    api_service_id: '',
    reply_message: '',
  });
  const [svcCatId, setSvcCatId] = useState<string>('0');
  const [svcName, setSvcName] = useState('');
  const [svcDesc, setSvcDesc] = useState('');
  const [svcReplyMsg, setSvcReplyMsg] = useState('');
  const [svcPrice, setSvcPrice] = useState('1.00');
  const [svcMin, setSvcMin] = useState('1');
  const [svcMax, setSvcMax] = useState('1');
  const [svcType, setSvcType] = useState<ServiceApiType>('manual');
  const [svcProviderName, setSvcProviderName] = useState('تنفيذ مباشر');
  const [svcApiId, setSvcApiId] = useState('');
  const [priceDrafts, setPriceDrafts] = useState<Record<number, string>>({});

  // Services filter state inside Catalog tab
  const [catalogCategoryFilter, setCatalogCategoryFilter] = useState<string>('all');
  const [catalogSearch, setCatalogSearch] = useState('');

  // Users balance/search states
  const [userSearch, setUserSearch] = useState('');
  const [balTargetId, setBalTargetId] = useState('');
  const [balDelta, setBalDelta] = useState('5');

  // Texts & Payments drafts
  const [settingsDraft, setSettingsDraft] = useState<Record<string, string>>({});
  const [paymentDrafts, setPaymentDrafts] = useState<Record<string, string>>({});

  // Channels & Broadcast
  const [chanId, setChanId] = useState('');
  const [chanTitle, setChanTitle] = useState('');
  const [chanLink, setChanLink] = useState('https://t.me/');
  const [broadcastMsg, setBroadcastMsg] = useState('');

  // Provider hub profit margin
  const [profitMarginDraft, setProfitMarginDraft] = useState('20');

  const loadOverview = async () => {
    setLoading(true);
    try {
      const data = await api.getAdminOverview();
      setOverview(data);
      setSettingsDraft(data.settings);
      setProfitMarginDraft(data.settings.provider_profit_margin || '20');
      const pmMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(data.paymentMethods)) {
        pmMap[k] = v.details;
      }
      setPaymentDrafts(pmMap);
      const pDrafts: Record<number, string> = {};
      for (const s of data.services) {
        pDrafts[s.id] = s.price.toFixed(2);
      }
      setPriceDrafts(pDrafts);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تحميل لوحة الإدارة.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const syncAll = async (showTabSkeleton = false) => {
    if (showTabSkeleton) setRefreshing(true);
    try {
      await Promise.all([loadOverview(), onRefreshParent()]);
    } finally {
      if (showTabSkeleton) setRefreshing(false);
    }
  };

  const maintenanceEnabled = (overview?.settings.maintenance_mode ?? '0') === '1';

  const handleToggleMaintenance = async () => {
    if (togglingMaintenance || !overview) return;
    const nextVal = maintenanceEnabled ? '0' : '1';
    setTogglingMaintenance(true);
    try {
      await api.updateSettings({ maintenance_mode: nextVal });
      await syncAll(false);
      onNotify(
        nextVal === '1'
          ? 'تم تفعيل وضع الصيانة — يظهر للعملاء إشعار الصيانة حالياً.'
          : 'تم إيقاف وضع الصيانة وعاد البوت والمتجر للعمل بشكل طبيعي.'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'تعذر تحديث حالة الصيانة.', 'error');
    } finally {
      setTogglingMaintenance(false);
    }
  };

  const getTabSkeletonVariant = (activeTab: AdminTab): DashboardSkeletonVariant => {
    if (activeTab === 'overview') return 'overview';
    if (
      activeTab === 'transactions' ||
      activeTab === 'financial_ledger' ||
      activeTab === 'deposits' ||
      activeTab === 'users' ||
      activeTab === 'provider_logs' ||
      activeTab === 'webhook_logs'
    ) {
      return 'table';
    }
    if (
      activeTab === 'catalog_explorer' ||
      activeTab === 'providers' ||
      activeTab === 'currencies'
    ) {
      return 'cards';
    }
    return 'panel';
  };

  const filteredCatalogServices = useMemo(() => {
    if (!overview) return [];
    const q = catalogSearch.trim().toLowerCase();
    return overview.services.filter((s) => {
      if (catalogCategoryFilter !== 'all' && String(s.category_id) !== catalogCategoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.provider_name || '').toLowerCase().includes(q) ||
        (s.api_service_id || '').toLowerCase().includes(q) ||
        (s.description || '').toLowerCase().includes(q)
      );
    });
  }, [overview, catalogCategoryFilter, catalogSearch]);

  if (loading && !overview) {
    return <DashboardSkeleton variant="full" />;
  }

  if (!overview) return null;

  const filteredUsers = overview.users.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      String(u.account_id).includes(q) ||
      String(u.telegram_id).includes(q) ||
      u.first_name.toLowerCase().includes(q) ||
      u.username.toLowerCase().includes(q)
    );
  });

  const navGroups: Array<{
    title: string;
    items: Array<{
      id: AdminTab;
      label: string;
      icon: typeof CreditCard;
      badge?: number;
      highlightBadge?: boolean;
    }>;
  }> = [
    {
      title: 'العمليات والإحصائيات',
      items: [
        { id: 'overview', label: 'نظرة عامة والتحليلات', icon: LayoutDashboard },
        {
          id: 'transactions',
          label: 'سجل العمليات',
          icon: History,
          badge: overview.orders.length,
        },
        {
          id: 'financial_ledger',
          label: 'المالية وشحن المحفظة',
          icon: Wallet,
          badge: (overview.walletTransactions ?? []).length,
          highlightBadge: overview.stats.pending_deposits > 0,
        },
        {
          id: 'deposits',
          label: 'طلبات الشحن',
          icon: CreditCard,
          badge: overview.stats.pending_deposits,
          highlightBadge: overview.stats.pending_deposits > 0,
        },
      ],
    },
    {
      title: 'هيكلة البوت والخدمات',
      items: [
        {
          id: 'catalog_explorer',
          label: 'تصفح وتجربة جميع الخدمات',
          icon: Layers,
          badge: (overview.providerDirectory ?? []).length,
        },
        {
          id: 'wizard',
          label: 'إعداد البوت خطوة بخطوة',
          icon: Rocket,
        },
        {
          id: 'commands',
          label: 'أوامر البوت الأساسية',
          icon: Terminal,
          badge: overview.botCommands?.length ?? 0,
        },
        {
          id: 'default_buttons',
          label: 'الأزرار الافتراضية للبوت',
          icon: ShieldCheck,
          badge: (overview.botButtons ?? []).filter((b) => b.is_system).length,
        },
        {
          id: 'buttons',
          label: 'هيكلة الأزرار والردود',
          icon: SlidersHorizontal,
          badge: overview.botButtons?.length ?? 0,
        },
        {
          id: 'catalog',
          label: 'مختبر الأقسام والخدمات',
          icon: FolderPlus,
          badge: overview.services.length,
        },
        { id: 'studio', label: 'المحاكي والتصدير', icon: Wand2 },
      ],
    },
    {
      title: 'الإدارة والمزودون',
      items: [
        { id: 'users', label: 'المستخدمون والأرصدة', icon: Users, badge: overview.users.length },
        { id: 'texts', label: 'الرسائل وطرق الدفع', icon: MessageSquareText },
        {
          id: 'currencies',
          label: 'العملات وأسعار الصرف',
          icon: Coins,
          badge: (overview.currencies ?? []).filter((c) => c.isActive).length,
        },
        { id: 'channel_template', label: 'قالب إشعارات القناة', icon: Radio },
        { id: 'channels', label: 'القنوات والإذاعة', icon: Megaphone },
        { id: 'providers', label: 'مزودو الـ API', icon: Plug },
        { id: 'telegram_stars', label: 'دليل واختبار النجوم', icon: Star },
        {
          id: 'provider_logs',
          label: 'سجلات وأخطاء المزودين',
          icon: AlertTriangle,
          badge: overview.providerErrorCount ?? 0,
          highlightBadge: (overview.providerErrorCount ?? 0) > 0,
        },
        { id: 'webhook_logs', label: 'مراقبة الويب هوك', icon: ShieldCheck },
        { id: 'backup', label: 'النسخ الاحتياطي والاستعادة', icon: Database },
      ],
    },
  ];

  const activeMeta = TAB_META[tab];
  const activeNavIcon =
    navGroups.flatMap((g) => g.items).find((item) => item.id === tab)?.icon ?? LayoutDashboard;
  const ActiveNavIcon = activeNavIcon;
  const showSkeleton = tabSwitching || refreshing;

  const renderNavContent = (collapsed: boolean) => (
    <div className="space-y-4">
      {navGroups.map((group) => (
        <div key={group.title} className="space-y-1">
          {!collapsed && (
            <div className="px-2.5 pb-1 text-[11px] font-bold tracking-wide text-slate-500">
              {group.title}
            </div>
          )}
          <div className="space-y-1">
            {group.items.map((item) => {
              const Icon = item.icon;
              const isActive = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={collapsed ? item.label : undefined}
                  aria-label={item.label}
                  onClick={() => selectTab(item.id)}
                  className={`relative ripple-btn flex w-full items-center rounded-xl text-xs font-semibold transition ${
                    collapsed ? 'justify-center p-2.5' : 'justify-between gap-2 px-3 py-2'
                  } ${
                    isActive
                      ? 'bg-amber-400 text-slate-950 font-bold'
                      : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon className="h-4 w-4 shrink-0" />
                    {!collapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {collapsed && item.highlightBadge && (item.badge ?? 0) > 0 && (
                    <span className="absolute top-1.5 left-1.5 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-slate-900" />
                  )}
                  {!collapsed && item.badge !== undefined && (
                    <span
                      className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                        isActive
                          ? 'bg-slate-950/20 text-slate-950'
                          : item.highlightBadge
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
      {/* Mobile Slide-Over Navigation Drawer */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="قائمة لوحة التحكم"
        >
          <div
            className="fixed inset-0 bg-slate-950/75 backdrop-blur-sm backdrop-fade-in"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-l border-slate-800 bg-slate-900 p-3 shadow-2xl drawer-slide-rtl">
            <div className="mb-3 flex items-center justify-between border-b border-slate-800 px-2 pb-3">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <LayoutDashboard className="h-4 w-4 text-amber-400" />
                <span>أقسام لوحة التحكم</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                aria-label="إغلاق القائمة"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto pl-1">{renderNavContent(false)}</div>
          </aside>
        </div>
      )}

      {/* Desktop Collapsible RTL Sidebar Navigation */}
      <aside
        className={`hidden shrink-0 transition-[width] duration-200 ease-out lg:block lg:sticky lg:top-20 ${
          sidebarCollapsed ? 'lg:w-[74px]' : 'lg:w-64'
        }`}
      >
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-3 space-y-3">
          <div
            className={`flex items-center border-b border-slate-800 pb-2.5 ${
              sidebarCollapsed ? 'justify-center' : 'justify-between px-1'
            }`}
          >
            {!sidebarCollapsed && (
              <span className="text-[11px] font-bold tracking-wide text-slate-400">
                أقسام الإدارة
              </span>
            )}
            <button
              type="button"
              onClick={() => setSidebarCollapsed((prev) => !prev)}
              title={sidebarCollapsed ? 'توسيع القائمة الجانبية' : 'طي القائمة الجانبية'}
              aria-label={sidebarCollapsed ? 'توسيع القائمة الجانبية' : 'طي القائمة الجانبية'}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              {sidebarCollapsed ? (
                <PanelRightOpen className="h-4 w-4" />
              ) : (
                <PanelRightClose className="h-4 w-4" />
              )}
            </button>
          </div>
          {renderNavContent(sidebarCollapsed)}
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="min-w-0 flex-1 space-y-5">
        {/* Workspace Context Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="فتح قائمة التنقل"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800 transition lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-400/20 bg-amber-400/10 text-amber-300 sm:inline-flex">
              <ActiveNavIcon className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-extrabold text-white sm:text-lg">
                {activeMeta.title}
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">{activeMeta.subtitle}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="admin-maintenance-toggle-btn"
              disabled={loading || togglingMaintenance}
              onClick={() => void handleToggleMaintenance()}
              aria-pressed={maintenanceEnabled}
              className={`ripple-btn inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border px-4 py-2 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-60 ${
                maintenanceEnabled
                  ? 'border-rose-500/60 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
              }`}
            >
              {togglingMaintenance ? (
                <span className="btn-spinner h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Wrench className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {maintenanceEnabled ? 'إيقاف الصيانة (البوت متوقف)' : 'تفعيل وضع الصيانة'}
              </span>
            </button>
            <button
              type="button"
              disabled={loading || refreshing}
              onClick={() => void syncAll(true)}
              className="ripple-btn inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading || refreshing ? (
                <span className="btn-spinner h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{loading || refreshing ? 'جاري التحديث...' : 'تحديث البيانات'}</span>
            </button>
          </div>
        </div>

        {maintenanceEnabled && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-100">
            <div className="flex items-center gap-2.5 min-w-0">
              <Wrench className="h-4 w-4 shrink-0 text-rose-300" />
              <span className="leading-relaxed">
                وضع الصيانة مفعّل حالياً: يظهر للعملاء في البوت والمتجر أن الخدمة في صيانة وستعود بأقرب وقت، مع إيقاف الطلبات الجديدة مؤقتاً.
              </span>
            </div>
            <button
              type="button"
              disabled={togglingMaintenance}
              onClick={() => void handleToggleMaintenance()}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-60"
            >
              <span>تشغيل البوت الآن</span>
            </button>
          </div>
        )}

        {/* Active Tab Workspace with Skeleton Placeholder & Smooth Transition */}
        {showSkeleton ? (
          <DashboardSkeleton variant={getTabSkeletonVariant(tab)} />
        ) : (
          <div key={tab} className="page-transition space-y-5">
        {/* TAB: OVERVIEW & ANALYTICS */}
        {tab === 'overview' && (
          <div className="space-y-5">
            {/* Primary KPI Grid */}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
                <div className="text-xs text-slate-400">إجمالي المستخدمين</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-white">
                  {overview.stats.total_users}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">حسابات مسجّلة بالبوت</div>
              </div>
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
                <div className="text-xs text-slate-400">حجم المبيعات</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-emerald-400">
                  ${overview.stats.orders_volume.toFixed(2)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  من إجمالي {overview.stats.total_orders} طلب
                </div>
              </div>
              <button
                type="button"
                onClick={() => selectTab('financial_ledger')}
                className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-right transition hover:border-sky-500/50"
              >
                <div className="text-xs text-slate-400">الإيداعات المقبولة</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-sky-400">
                  ${overview.stats.deposits_volume.toFixed(2)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  شحنات قيد المراجعة: {overview.stats.pending_deposits} · عرض السجل المالي
                </div>
              </button>
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
                <div className="text-xs text-slate-400">هيكلة البوت النشطة</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-amber-400">
                  {(overview.botButtons ?? []).filter((b) => b.is_active).length} زر
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {overview.categories.filter((c) => c.is_active).length} قسم •{' '}
                  {overview.services.filter((s) => s.is_active).length} خدمة ظاهرة
                </div>
              </div>
            </div>

            {/* Quick Navigation Actions */}
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <button
                type="button"
                onClick={() => selectTab('catalog_explorer')}
                className="flex items-start justify-between gap-3 rounded-2xl border border-sky-500/40 bg-slate-900 p-4 text-right hover:border-sky-400 transition"
              >
                <div className="space-y-1">
                  <div className="text-sm font-bold text-white">تصفح وتجربة جميع الخدمات</div>
                  <p className="text-xs text-slate-400">
                    استعرض خدمات المواقع الـ 9، جربها بنفسك، وأضف ما يعجبك للبوت للعملاء.
                  </p>
                </div>
                <Layers className="h-5 w-5 shrink-0 text-sky-400" />
              </button>

              <button
                type="button"
                onClick={() => selectTab('wizard')}
                className="flex items-start justify-between gap-3 rounded-2xl border border-amber-500/35 bg-slate-900 p-4 text-right hover:border-amber-400 transition"
              >
                <div className="space-y-1">
                  <div className="text-sm font-bold text-white">إعداد البوت خطوة بخطوة</div>
                  <p className="text-xs text-slate-400">
                    تأسيس الأزرار الرئيسية، استعراض خدمات Hero-SMS، وربط كل خدمة بموقع التزويد.
                  </p>
                </div>
                <Rocket className="h-5 w-5 shrink-0 text-amber-400" />
              </button>

              <button
                type="button"
                onClick={() => selectTab('commands')}
                className="flex items-start justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 text-right hover:border-sky-500/40 transition"
              >
                <div className="space-y-1">
                  <div className="text-sm font-bold text-white">أوامر البوت الأساسية</div>
                  <p className="text-xs text-slate-400">
                    إدارة وحفظ {(overview.botCommands ?? []).length} أمر تليجرام ومزامنتها مباشرة.
                  </p>
                </div>
                <Terminal className="h-5 w-5 shrink-0 text-sky-400" />
              </button>

              <button
                type="button"
                onClick={() => selectTab('default_buttons')}
                className="flex items-start justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 text-right hover:border-emerald-500/40 transition"
              >
                <div className="space-y-1">
                  <div className="text-sm font-bold text-white">الأزرار الافتراضية للبوت</div>
                  <p className="text-xs text-slate-400">
                    تعديل مسميات وظهور الأزرار الافتراضية في القائمة الرئيسية وأزرار الأرقام الـ 5.
                  </p>
                </div>
                <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-400" />
              </button>
            </div>

            {/* 30-Day Orders & Revenue Performance Chart */}
            <AdminAnalyticsChart dailyMetrics={overview.dailyMetrics} />
          </div>
        )}

        {/* TAB: UNIFIED ALL-SITES CATALOG EXPLORER & INTERACTIVE TESTER */}
        {tab === 'catalog_explorer' && (
          <MultiProviderCatalogView
            userId={overview.users[0]?.telegram_id ?? 1}
            userBalance={overview.users[0]?.balance ?? 0}
            isAdmin={true}
            initialProviderId="all"
            botCategories={overview.categories}
            onOrderSuccess={syncAll}
            onCatalogUpdated={syncAll}
            onNotify={onNotify}
          />
        )}

        {/* TAB: STEP-BY-STEP BOT BUILDER */}
        {tab === 'wizard' && (
          <BotStepByStepBuilder
            adminUserId={overview.users[0]?.telegram_id ?? 1}
            adminBalance={overview.users[0]?.balance ?? 0}
            commands={overview.botCommands ?? []}
            botButtons={overview.botButtons ?? []}
            categories={overview.categories}
            services={overview.services}
            providers={overview.providerDirectory ?? []}
            onRefresh={syncAll}
            onNotify={onNotify}
          />
        )}

        {/* TAB: CORE TELEGRAM BOT COMMANDS */}
        {tab === 'commands' && (
          <BotCommandsManager
            commands={overview.botCommands ?? []}
            categories={overview.categories}
            services={overview.services}
            providers={overview.providerDirectory ?? []}
            onRefresh={syncAll}
            onNotify={onNotify}
          />
        )}

        {/* TAB: DEFAULT SYSTEM BOT BUTTONS */}
        {tab === 'default_buttons' && (
          <DefaultBotButtonsManager
            botButtons={overview.botButtons ?? []}
            defaultSystemButtons={overview.defaultSystemButtons}
            onRefresh={syncAll}
            onNotify={onNotify}
          />
        )}

        {/* TAB: BOT MENU BUTTONS MANAGER */}
        {tab === 'buttons' && (
          <BotButtonsManager
            buttons={overview.botButtons ?? []}
            services={overview.services}
            categories={overview.categories}
            providers={overview.providerDirectory ?? []}
            onRefresh={syncAll}
            onNotify={onNotify}
          />
        )}

        {/* TAB: WEB CONTROL PANEL STUDIO */}
        {tab === 'studio' && (
          <BotBuilderStudio
            categories={overview.categories}
            services={overview.services}
            botButtons={overview.botButtons ?? []}
            providers={overview.providerDirectory ?? []}
            settings={overview.settings}
            botUsername={overview.bot?.username || 'numberservicbot'}
            onRefresh={syncAll}
            onNotify={onNotify}
          />
        )}

        {/* TAB: TRANSACTION HISTORY */}
        {tab === 'transactions' && (
          <TransactionHistoryTable
            orders={overview.orders}
            publicChannelId={overview.publicChannelId}
            onRefresh={syncAll}
            onNotify={onNotify}
            onOpenChannelTemplate={() => selectTab('channel_template')}
            onCheckSmmOrder={async (orderId) => {
              try {
                const res = await api.checkSmmOrderStatus(orderId);
                await syncAll();
                const deliveredTxt =
                  res.delivered !== null && res.delivered !== undefined
                    ? ` · الوصول: ${res.delivered.toLocaleString('en-US')}`
                    : '';
                const remainsTxt =
                  res.remains !== undefined ? ` · المتبقي: ${res.remains}` : '';
                onNotify(
                  `طلب #${orderId}: ${res.statusLabelAr || res.status || 'محدث'}${deliveredTxt}${remainsTxt}`
                );
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'تعذر فحص حالة طلب SMM.', 'error');
              }
            }}
            onCheckActiveSmmOrders={async () => {
              try {
                const res = await api.checkActiveSmmOrders();
                await syncAll();
                onNotify(
                  `تم فحص ${res.checkedCount} طلب SMM نشط وتحديث ${res.updatedCount} منها${
                    res.failedCount > 0 ? ` (تعذر ${res.failedCount})` : ''
                  }.`
                );
              } catch (err) {
                onNotify(
                  err instanceof Error ? err.message : 'تعذر فحص طلبات SMM النشطة.',
                  'error'
                );
              }
            }}
            onSavePublicChannelId={async (channelId) => {
              await api.updateSettings({ public_channel_id: channelId });
              await syncAll();
              onNotify(`تم تحديث القناة العامة لإشعارات الشراء إلى ${channelId}.`);
            }}
          />
        )}

        {/* TAB: COMPREHENSIVE FINANCIAL & WALLET TRACKING */}
        {tab === 'financial_ledger' && (
          <FinancialWalletTrackingSection
            key="financial-ledger-view"
            initialView="ledger"
            transactions={overview.walletTransactions ?? []}
            deposits={overview.deposits}
            users={overview.users}
            onRefresh={syncAll}
            onNotify={onNotify}
            onApproveDeposit={async (depositId) => {
              try {
                await api.approveDeposit(depositId);
                await syncAll();
                onNotify(`تم قبول طلب الشحن #${depositId} وإضافة الرصيد للمحفظة.`);
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'فشل القبول.', 'error');
              }
            }}
            onRejectDeposit={async (depositId, reason) => {
              try {
                await api.rejectDeposit(depositId, reason);
                await syncAll();
                onNotify(
                  reason
                    ? `تم رفض طلب الشحن #${depositId} (${reason}).`
                    : `تم رفض طلب الشحن #${depositId}.`,
                  'warning',
                  { title: 'تم رفض الطلب' }
                );
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'فشل الرفض.', 'error');
              }
            }}
          />
        )}

        {/* TAB: DEPOSITS (TOP-UP REQUESTS WITH STATUS & DATE FILTERING) */}
        {tab === 'deposits' && (
          <FinancialWalletTrackingSection
            key="financial-deposits-view"
            initialView="deposits"
            transactions={overview.walletTransactions ?? []}
            deposits={overview.deposits}
            users={overview.users}
            onRefresh={syncAll}
            onNotify={onNotify}
            onApproveDeposit={async (depositId) => {
              try {
                await api.approveDeposit(depositId);
                await syncAll();
                onNotify(`تم قبول طلب الشحن #${depositId} وإضافة الرصيد للمحفظة.`);
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'فشل القبول.', 'error');
              }
            }}
            onRejectDeposit={async (depositId, reason) => {
              try {
                await api.rejectDeposit(depositId, reason);
                await syncAll();
                onNotify(
                  reason
                    ? `تم رفض طلب الشحن #${depositId} (${reason}).`
                    : `تم رفض طلب الشحن #${depositId}.`,
                  'warning',
                  { title: 'تم رفض الطلب' }
                );
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'فشل الرفض.', 'error');
              }
            }}
          />
        )}

        {/* TAB: CATALOG (CATEGORIES, SERVICES & PER-SERVICE REPLY MESSAGES) */}
        {tab === 'catalog' && (
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Live Provider Sections Control (Hero-SMS & JustAnotherPanel) */}
            <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <div>
                <h3 className="text-base font-bold text-white">
                  التحكم بأقسام المزودين المباشرين ونص كل قسم
                </h3>
                <p className="text-xs text-slate-400">
                  إظهار أو إخفاء وتعديل النصوص المكتوبة في كل قسم (متزامن تلقائياً مع أوامر البوت /admin)
                </p>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                {(
                  [
                    {
                      key: 'herosms',
                      title: 'قسم برمجيات Hero-SMS المباشر',
                      showKey: 'show_herosms_section',
                      labelKey: 'herosms_section_label',
                      textKey: 'herosms_section_text',
                    },
                    {
                      key: 'jap',
                      title: 'قسم خدمات JustAnotherPanel المباشر',
                      showKey: 'show_jap_section',
                      labelKey: 'jap_section_label',
                      textKey: 'jap_section_text',
                    },
                  ] as const
                ).map((sec) => {
                  const isVisible =
                    (settingsDraft[sec.showKey] ?? overview.settings[sec.showKey] ?? '1') !== '0';
                  return (
                    <div
                      key={sec.key}
                      className={`rounded-xl border p-4 space-y-3 ${
                        isVisible
                          ? 'border-slate-800 bg-slate-950'
                          : 'border-rose-500/30 bg-rose-950/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-white">{sec.title}</span>
                        <button
                          type="button"
                          onClick={async () => {
                            const nextVal = isVisible ? '0' : '1';
                            await api.updateSettings({ [sec.showKey]: nextVal });
                            await syncAll();
                            onNotify(
                              nextVal === '1'
                                ? 'تم إظهار القسم للمستخدمين.'
                                : 'تم إخفاء القسم عن المستخدمين.'
                            );
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold transition whitespace-nowrap ${
                            isVisible
                              ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                              : 'bg-rose-500/15 text-rose-300 hover:bg-rose-500/25'
                          }`}
                        >
                          {isVisible ? (
                            <Eye className="h-3.5 w-3.5" />
                          ) : (
                            <EyeOff className="h-3.5 w-3.5" />
                          )}
                          <span>{isVisible ? 'ظاهر' : 'مخفي'}</span>
                        </button>
                      </div>
                      <input
                        type="text"
                        value={settingsDraft[sec.labelKey] ?? ''}
                        onChange={(e) =>
                          setSettingsDraft((prev) => ({
                            ...prev,
                            [sec.labelKey]: e.target.value,
                          }))
                        }
                        placeholder="اسم الزر في البوت والموقع..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                      />
                      <textarea
                        rows={2}
                        value={settingsDraft[sec.textKey] ?? ''}
                        onChange={(e) =>
                          setSettingsDraft((prev) => ({ ...prev, [sec.textKey]: e.target.value }))
                        }
                        placeholder="النص الترحيبي المكتوب داخل هذا القسم..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          await api.updateSettings({
                            [sec.labelKey]: settingsDraft[sec.labelKey] ?? '',
                            [sec.textKey]: settingsDraft[sec.textKey] ?? '',
                          });
                          await syncAll();
                          onNotify('تم حفظ اسم ونص القسم بنجاح.');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400"
                      >
                        <Save className="h-3.5 w-3.5" /> حفظ نص القسم
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Categories Management (Admin Testing & Staging Only) */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <div className="space-y-2">
                <h3 className="text-base font-bold text-white">
                  أقسام الاختبار والتجربة ({overview.categories.length})
                </h3>
                <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                  🧪 <strong className="font-bold">خاص بصفحة الإدارة فقط:</strong> الأقسام لا تظهر إطلاقاً لعملاء بوت تيليجرام أو المتجر، وتُستخدم هنا لتنظيم وتجربة الخدمات قبل ربطها كأزرار في البوت.
                </div>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!catName.trim()) return;
                  try {
                    await api.addCategory(catName, catIcon, catDesc);
                    setCatName('');
                    setCatDesc('');
                    await syncAll();
                    onNotify('تمت إضافة القسم بنجاح.');
                  } catch (err) {
                    onNotify(err instanceof Error ? err.message : 'تعذر الإضافة.', 'error');
                  }
                }}
                className="space-y-2"
              >
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={catIcon}
                    onChange={(e) => setCatIcon(e.target.value)}
                    className="w-16 rounded-xl border border-slate-700 bg-slate-950 px-2 py-2 text-center text-sm text-white"
                    placeholder="📁"
                  />
                  <input
                    type="text"
                    required
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    placeholder="اسم القسم الجديد..."
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                  <button
                    type="submit"
                    className="flex items-center gap-1 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 whitespace-nowrap"
                  >
                    <Plus className="h-4 w-4" /> إضافة
                  </button>
                </div>
                <input
                  type="text"
                  value={catDesc}
                  onChange={(e) => setCatDesc(e.target.value)}
                  placeholder="الرسالة الترحيبية داخل القسم عند فتحه بالبوت (اختياري)..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200"
                />
              </form>

              <div className="space-y-2.5">
                {overview.categories.map((c) => {
                  const isEditing = editingCatId === c.id;
                  const servicesInCat = overview.services.filter((s) => s.category_id === c.id).length;
                  return (
                    <div
                      key={c.id}
                      className={`rounded-xl border px-3.5 py-3 text-sm space-y-2 ${
                        c.is_active
                          ? 'border-slate-800 bg-slate-950'
                          : 'border-rose-500/30 bg-rose-950/10 opacity-85'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span>
                            {c.icon} <strong className="text-white">{c.name}</strong>{' '}
                            <span className="font-mono text-xs text-slate-500">
                              ({servicesInCat} خدمة)
                            </span>
                          </span>
                          <span
                            className={`text-[11px] font-bold ${
                              c.is_active ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            • {c.is_active ? 'ظاهر' : 'مخفي'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              await api.toggleCategoryVisibility(c.id);
                              await syncAll();
                              onNotify(
                                c.is_active
                                  ? 'تم إخفاء القسم عن المستخدمين.'
                                  : 'تم إظهار القسم للمستخدمين.',
                                c.is_active ? 'info' : 'success'
                              );
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold ${
                              c.is_active
                                ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                                : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                            }`}
                          >
                            {c.is_active ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                            <span>{c.is_active ? 'إخفاء' : 'إظهار'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingCatId(null);
                              } else {
                                setEditingCatId(c.id);
                                setEditCatDraft({
                                  icon: c.icon,
                                  name: c.name,
                                  description: c.description || '',
                                });
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-semibold text-sky-300 hover:bg-slate-700"
                          >
                            <Pencil className="h-3.5 w-3.5" /> تعديل
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteCategory(c.id);
                              await syncAll();
                              onNotify('تم حذف القسم وتنظيف الأزرار المرتبطة به.');
                            }}
                            className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                            title="حذف نهائي"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      {!isEditing && c.description && (
                        <p className="text-xs text-slate-400 leading-relaxed">{c.description}</p>
                      )}

                      {isEditing && (
                        <div className="space-y-2 border-t border-slate-800 pt-2.5">
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={editCatDraft.icon}
                              onChange={(e) =>
                                setEditCatDraft((p) => ({ ...p, icon: e.target.value }))
                              }
                              className="w-14 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-center text-xs text-white"
                            />
                            <input
                              type="text"
                              value={editCatDraft.name}
                              onChange={(e) =>
                                setEditCatDraft((p) => ({ ...p, name: e.target.value }))
                              }
                              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                            />
                          </div>
                          <textarea
                            rows={2}
                            value={editCatDraft.description}
                            onChange={(e) =>
                              setEditCatDraft((p) => ({ ...p, description: e.target.value }))
                            }
                            placeholder="رسالة القسم عند فتحه في البوت..."
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={async () => {
                                await api.updateCategory(c.id, editCatDraft);
                                setEditingCatId(null);
                                await syncAll();
                                onNotify('تم تحديث بيانات ونص القسم بنجاح.');
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                            >
                              <Save className="h-3.5 w-3.5" /> حفظ
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingCatId(null)}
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

            {/* Add Service Form (with Custom Reply Message) */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <h3 className="text-base font-bold text-white">إضافة خدمة جديدة ورسالة ردها</h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await api.addService({
                      categoryId: Number.parseInt(svcCatId, 10),
                      name: svcName,
                      description: svcDesc,
                      price: Number.parseFloat(svcPrice),
                      minAmount: Number.parseInt(svcMin, 10) || 1,
                      maxAmount: Number.parseInt(svcMax, 10) || 1,
                      apiType: svcType,
                      providerName: svcProviderName,
                      apiServiceId: svcType === 'manual' ? null : svcApiId.trim() || null,
                      reply_message: svcReplyMsg.trim() || null,
                    });
                    setSvcName('');
                    setSvcDesc('');
                    setSvcReplyMsg('');
                    setSvcApiId('');
                    await syncAll();
                    onNotify('تمت إضافة الخدمة الجديدة مع رسالة الرد المخصصة بنجاح.');
                  } catch (err) {
                    onNotify(err instanceof Error ? err.message : 'تعذر إضافة الخدمة.', 'error');
                  }
                }}
                className="space-y-3"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <select
                    aria-label="التصنيف أو قسم الاختبار"
                    value={svcCatId}
                    onChange={(e) => setSvcCatId(e.target.value)}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="0">🏷️ بدون قسم (خدمة مستقلة مربوطة بالبوت)</option>
                    {overview.categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.icon} {c.name} (للاختبار فقط)
                      </option>
                    ))}
                  </select>
                  <select
                    value={svcType}
                    onChange={(e) => {
                      const nextType = e.target.value as ServiceApiType;
                      setSvcType(nextType);
                      if (nextType === 'sms') setSvcProviderName('Hero-SMS');
                      else if (nextType === 'smm') setSvcProviderName('JustAnotherPanel');
                      else setSvcProviderName('تنفيذ مباشر');
                    }}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  >
                    <option value="manual">تنفيذ يدوي/مباشر (manual)</option>
                    <option value="sms">رقم افتراضي API (sms)</option>
                    <option value="smm">سوشيال ميديا API (smm)</option>
                  </select>
                </div>
                {svcType !== 'manual' && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <select
                      aria-label="المزود المرتبط بالخدمة"
                      value={svcProviderName}
                      onChange={(e) => setSvcProviderName(e.target.value)}
                      className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    >
                      {svcType === 'sms' ? (
                        <>
                          <option value="Hero-SMS">Hero-SMS (API)</option>
                          <option value="GrizzlySMS">GrizzlySMS (API)</option>
                          <option value="5sim">5sim (API)</option>
                          <option value="SMSPool">SMSPool (API)</option>
                          <option value="Vak-SMS">Vak-SMS (API)</option>
                        </>
                      ) : (
                        <>
                          <option value="JustAnotherPanel">JustAnotherPanel (API v2)</option>
                          <option value="SMMKings">SMMKings (API v2)</option>
                          <option value="BulkFollows">BulkFollows (API v2)</option>
                          <option value="Peakerr">Peakerr (API v2)</option>
                        </>
                      )}
                    </select>
                    <input
                      type="text"
                      dir="ltr"
                      placeholder={
                        svcType === 'sms'
                          ? 'كود API (مثل: wa:53 أو go:43)'
                          : 'رقم خدمة API (مثل: 7677)'
                      }
                      value={svcApiId}
                      onChange={(e) => setSvcApiId(e.target.value)}
                      className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500"
                    />
                  </div>
                )}
                <input
                  type="text"
                  required
                  placeholder="اسم الخدمة"
                  value={svcName}
                  onChange={(e) => setSvcName(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <input
                  type="text"
                  placeholder="وصف مختصر للخدمة"
                  value={svcDesc}
                  onChange={(e) => setSvcDesc(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-amber-300">
                    رسالة الرد التلقائي في البوت لهذه الخدمة (اختياري)
                  </label>
                  <textarea
                    rows={2}
                    maxLength={1500}
                    placeholder="مثال: أهلاً {user_name}! خدمة {service_name} بسعر ${price} عبر {provider}..."
                    value={svcReplyMsg}
                    onChange={(e) => setSvcReplyMsg(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 p-2.5 text-xs text-white placeholder:text-slate-500"
                  />
                  <div className="flex flex-wrap gap-1">
                    {REPLY_TEMPLATE_VARIABLES.map((v) => (
                      <button
                        key={v.token}
                        type="button"
                        onClick={() =>
                          setSvcReplyMsg((prev) => (prev ? `${prev} ${v.token}` : v.token))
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
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    step="0.01"
                    required
                    placeholder="السعر $"
                    value={svcPrice}
                    onChange={(e) => setSvcPrice(e.target.value)}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                  />
                  <input
                    type="number"
                    min="1"
                    placeholder="أقل كمية"
                    value={svcMin}
                    onChange={(e) => setSvcMin(e.target.value)}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                  />
                  <input
                    type="number"
                    min="1"
                    placeholder="أقصى كمية"
                    value={svcMax}
                    onChange={(e) => setSvcMax(e.target.value)}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-emerald-400"
                >
                  حفظ الخدمة الجديدة
                </button>
              </form>
            </div>

            {/* Services Pricing, Visibility & Custom Reply Table */}
            <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h3 className="text-base font-bold text-white">
                  قائمة الخدمات ورسائل الرد ({filteredCatalogServices.length} / {overview.services.length})
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={catalogCategoryFilter}
                    onChange={(e) => setCatalogCategoryFilter(e.target.value)}
                    className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                  >
                    <option value="all">كل الخدمات (مستقلة + أقسام)</option>
                    <option value="0">🏷️ خدمات مستقلة بدون قسم</option>
                    {overview.categories.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.icon} {c.name}
                      </option>
                    ))}
                  </select>
                  <div className="relative">
                    <Search className="pointer-events-none absolute right-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                    <input
                      type="text"
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      placeholder="ابحث بالاسم أو المزود..."
                      className="rounded-xl border border-slate-700 bg-slate-950 py-1.5 pr-8 pl-3 text-xs text-white placeholder:text-slate-500"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {filteredCatalogServices.map((s) => {
                  const isEditingSvc = editingSvcId === s.id;
                  const matchedProv =
                    s.api_type !== 'manual'
                      ? overview.providerDirectory.find(
                          (p) =>
                            p.name.toLowerCase().includes((s.provider_name || '').toLowerCase()) ||
                            (s.provider_name || '').toLowerCase().includes(p.id)
                        )
                      : undefined;
                  return (
                    <div
                      key={s.id}
                      className={`rounded-xl border px-4 py-3 space-y-2.5 ${
                        s.is_active
                          ? 'border-slate-800 bg-slate-950'
                          : 'border-rose-500/30 bg-rose-950/10 opacity-85'
                      }`}
                    >
                      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
                            <span>
                              {s.category_id > 0 ? s.category_icon || '📁' : '🏷️'} {s.name}
                            </span>
                            <span
                              className={`text-[11px] font-bold ${
                                s.is_active ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              • {s.is_active ? 'ظاهرة' : 'مخفية'}
                            </span>
                            {s.reply_message && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                                <MessageSquareText className="h-3 w-3" />
                                رد مخصص
                              </span>
                            )}
                            {matchedProv && (
                              <span
                                className={`text-[11px] font-semibold ${
                                  matchedProv.configured ? 'text-sky-400' : 'text-amber-400'
                                }`}
                              >
                                • {matchedProv.configured ? 'API متصل' : `بانتظار ${matchedProv.envVar}`}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-400">
                            {s.category_id > 0
                              ? `${s.category_name || 'قسم اختباري'} (إدارة فقط)`
                              : '🏷️ خدمة مستقلة بدون قسم'}{' '}
                            • النوع:{' '}
                            <span className="font-mono text-sky-400">{s.api_type}</span>
                            {s.provider_name ? (
                              <>
                                {' '}
                                • المزود:{' '}
                                <span className="font-semibold text-emerald-300">
                                  {s.provider_name}
                                </span>
                              </>
                            ) : null}
                            {s.api_service_id ? (
                              <>
                                {' '}
                                • كود API:{' '}
                                <span className="font-mono text-slate-300" dir="ltr">
                                  {s.api_service_id}
                                </span>
                              </>
                            ) : null}
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              await api.toggleServiceVisibility(s.id);
                              await syncAll();
                              onNotify(s.is_active ? 'تم إخفاء الخدمة.' : 'تم إظهار الخدمة.');
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold whitespace-nowrap ${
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
                            <span>{s.is_active ? 'إخفاء' : 'إظهار'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditingSvc) {
                                setEditingSvcId(null);
                              } else {
                                setEditingSvcId(s.id);
                                setEditSvcDraft({
                                  name: s.name,
                                  description: s.description || '',
                                  provider_name: s.provider_name || '',
                                  api_service_id: s.api_service_id || '',
                                  reply_message: s.reply_message || '',
                                });
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-sky-300 hover:bg-slate-700 whitespace-nowrap"
                          >
                            <Pencil className="h-3.5 w-3.5" /> تعديل والرد
                          </button>
                          <input
                            type="number"
                            step="0.01"
                            value={priceDrafts[s.id] ?? s.price.toFixed(2)}
                            onChange={(e) =>
                              setPriceDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))
                            }
                            className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs tabular-nums text-white"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              const val = Number.parseFloat(priceDrafts[s.id] ?? String(s.price));
                              await api.updateServicePrice(s.id, val);
                              await syncAll();
                              onNotify(`تم تحديث سعر الخدمة إلى $${val.toFixed(2)}.`);
                            }}
                            className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 whitespace-nowrap"
                          >
                            تحديث السعر
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteService(s.id);
                              await syncAll();
                              onNotify('تم حذف الخدمة وتنظيف الأزرار المرتبطة بها.');
                            }}
                            className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      {isEditingSvc && (
                        <div className="space-y-2.5 border-t border-slate-800 pt-2.5">
                          <input
                            type="text"
                            value={editSvcDraft.name}
                            onChange={(e) =>
                              setEditSvcDraft((p) => ({ ...p, name: e.target.value }))
                            }
                            placeholder="اسم الخدمة"
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                          />
                          <textarea
                            rows={2}
                            value={editSvcDraft.description}
                            onChange={(e) =>
                              setEditSvcDraft((p) => ({ ...p, description: e.target.value }))
                            }
                            placeholder="وصف الخدمة..."
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                          />
                          <div className="space-y-1">
                            <label className="block text-[11px] font-semibold text-amber-300">
                              رسالة الرد التلقائي لهذه الخدمة داخل البوت (اختياري):
                            </label>
                            <textarea
                              rows={2}
                              maxLength={1500}
                              value={editSvcDraft.reply_message}
                              onChange={(e) =>
                                setEditSvcDraft((p) => ({
                                  ...p,
                                  reply_message: e.target.value,
                                }))
                              }
                              placeholder="مثال: أهلاً {user_name}! خدمة {service_name} بسعر ${price} عبر {provider}..."
                              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white placeholder:text-slate-500"
                            />
                            <div className="flex flex-wrap gap-1">
                              {REPLY_TEMPLATE_VARIABLES.map((v) => (
                                <button
                                  key={v.token}
                                  type="button"
                                  onClick={() =>
                                    setEditSvcDraft((p) => ({
                                      ...p,
                                      reply_message: p.reply_message
                                        ? `${p.reply_message} ${v.token}`
                                        : v.token,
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
                          </div>
                          {s.api_type !== 'manual' && (
                            <div className="grid gap-2 sm:grid-cols-2">
                              <select
                                value={editSvcDraft.provider_name}
                                onChange={(e) =>
                                  setEditSvcDraft((p) => ({
                                    ...p,
                                    provider_name: e.target.value,
                                  }))
                                }
                                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
                              >
                                {s.api_type === 'sms' ? (
                                  <>
                                    <option value="Hero-SMS">Hero-SMS</option>
                                    <option value="GrizzlySMS">GrizzlySMS</option>
                                    <option value="5sim">5sim</option>
                                    <option value="SMSPool">SMSPool</option>
                                    <option value="Vak-SMS">Vak-SMS</option>
                                  </>
                                ) : (
                                  <>
                                    <option value="JustAnotherPanel">JustAnotherPanel</option>
                                    <option value="SMMKings">SMMKings</option>
                                    <option value="BulkFollows">BulkFollows</option>
                                    <option value="Peakerr">Peakerr</option>
                                  </>
                                )}
                              </select>
                              <input
                                type="text"
                                dir="ltr"
                                value={editSvcDraft.api_service_id}
                                onChange={(e) =>
                                  setEditSvcDraft((p) => ({
                                    ...p,
                                    api_service_id: e.target.value,
                                  }))
                                }
                                placeholder="كود API (مثل: wa:53 أو 7677)"
                                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-white"
                              />
                            </div>
                          )}
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={async () => {
                                await api.updateService(s.id, {
                                  ...editSvcDraft,
                                  reply_message: editSvcDraft.reply_message.trim() || null,
                                });
                                setEditingSvcId(null);
                                await syncAll();
                                onNotify('تم تحديث بيانات الخدمة ورسالة الرد بنجاح.');
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                            >
                              <Save className="h-3.5 w-3.5" /> حفظ
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingSvcId(null)}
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
        )}

        {/* TAB: USERS */}
        {tab === 'users' && (
          <div className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
                <h3 className="text-base font-bold text-white">تعديل رصيد مستخدم يدوياً</h3>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      const res = await api.updateUserBalance(
                        Number.parseInt(balTargetId, 10),
                        Number.parseFloat(balDelta)
                      );
                      await syncAll();
                      onNotify(
                        `تم تحديث رصيد ${res.user.first_name} (#${res.user.account_id}) إلى $${res.user.balance.toFixed(2)}.`
                      );
                    } catch (err) {
                      onNotify(err instanceof Error ? err.message : 'تعذر تعديل الرصيد.', 'error');
                    }
                  }}
                  className="flex flex-wrap gap-2"
                >
                  <input
                    type="number"
                    required
                    placeholder="Account ID (مثلاً 1001) أو TG ID"
                    value={balTargetId}
                    onChange={(e) => setBalTargetId(e.target.value)}
                    className="flex-1 min-w-[180px] rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                  />
                  <input
                    type="number"
                    step="0.01"
                    required
                    placeholder="المبلغ (+ أو -)"
                    value={balDelta}
                    onChange={(e) => setBalDelta(e.target.value)}
                    className="w-32 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-emerald-400"
                  >
                    تطبيق
                  </button>
                </form>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
                <h3 className="text-base font-bold text-white">بحث واستعلام عن مستخدم</h3>
                <div className="relative">
                  <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    placeholder="ابحث بـ Account ID أو Telegram ID أو الاسم..."
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-sm text-white"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-2">
              {filteredUsers.map((u) => (
                <div
                  key={u.telegram_id}
                  className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 text-sm font-bold text-white">
                      <span>{u.first_name}</span>
                      <span className="font-mono text-xs text-sky-400">#{u.account_id}</span>
                      <span className="font-mono text-xs text-slate-500">TG: {u.telegram_id}</span>
                    </div>
                    <div className="text-xs text-slate-400">
                      @{u.username} • الرصيد:{' '}
                      <span className="font-mono font-bold tabular-nums text-emerald-400">
                        ${u.balance.toFixed(2)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setBalTargetId(String(u.account_id))}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                    >
                      تعديل الرصيد
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.toggleUserBan(u.telegram_id);
                        await syncAll();
                        onNotify(
                          u.is_banned ? 'تم فك حظر المستخدم.' : 'تم حظر المستخدم.',
                          u.is_banned ? 'success' : 'warning'
                        );
                      }}
                      className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                        u.is_banned
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {u.is_banned ? (
                        <ShieldCheck className="h-3.5 w-3.5" />
                      ) : (
                        <Ban className="h-3.5 w-3.5" />
                      )}
                      {u.is_banned ? 'فك الحظر' : 'حظر'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB: TEXTS & PAYMENT METHODS */}
        {tab === 'texts' && (
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <h3 className="text-base font-bold text-white">تخصيص نصوص ورسائل البوت</h3>
              {[
                {
                  key: 'welcome_text',
                  label: 'الرسالة الترحيبية (/start)',
                  tokens: [
                    { token: '{user_name}', label: 'اسم العميل' },
                    { token: '{account_id}', label: 'معرف الحساب' },
                    { token: '{balance}', label: 'الرصيد' },
                    { token: '{currency}', label: 'العملة' },
                    { token: '{currency_name}', label: 'اسم العملة' },
                  ],
                },
                {
                  key: 'categories_menu_text',
                  label: 'نص قائمة الأقسام والخدمات',
                  tokens: [
                    { token: '{user_name}', label: 'اسم العميل' },
                    { token: '{balance}', label: 'الرصيد' },
                    { token: '{currency}', label: 'العملة' },
                  ],
                },
                {
                  key: 'channel_sub_text',
                  label: 'رسالة الاشتراك الإجباري',
                  tokens: [],
                },
                {
                  key: 'deposit_text',
                  label: 'رسالة شحن الرصيد',
                  tokens: [
                    { token: '{user_name}', label: 'اسم العميل' },
                    { token: '{account_id}', label: 'معرف الحساب' },
                    { token: '{balance}', label: 'الرصيد' },
                    { token: '{currency}', label: 'العملة' },
                  ],
                },
                {
                  key: 'support_text',
                  label: 'رسالة الدعم الفني',
                  tokens: [
                    { token: '{user_name}', label: 'اسم العميل' },
                    { token: '{account_id}', label: 'معرف الحساب' },
                    { token: '{admin_id}', label: 'معرف الأدمن' },
                  ],
                },
                {
                  key: 'referral_text',
                  label: 'رسالة الإحالة',
                  tokens: [
                    { token: '{user_name}', label: 'اسم العميل' },
                    { token: '{reward}', label: 'مكافأة الإحالة' },
                    { token: '{earnings}', label: 'الأرباح' },
                    { token: '{count}', label: 'عدد المدعوين' },
                    { token: '{link}', label: 'رابط الدعوة' },
                    { token: '{currency}', label: 'العملة' },
                  ],
                },
                {
                  key: 'maintenance_text',
                  label: 'رسالة وضع الصيانة للعملاء',
                  tokens: [],
                },
              ].map((field) => (
                <div key={field.key} className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-300">
                    {field.label}
                  </label>
                  <textarea
                    rows={3}
                    value={settingsDraft[field.key] ?? ''}
                    onChange={(e) =>
                      setSettingsDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs text-white"
                  />
                  {field.tokens.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {field.tokens.map((item) => (
                        <button
                          key={item.token}
                          type="button"
                          onClick={() =>
                            setSettingsDraft((prev) => ({
                              ...prev,
                              [field.key]: prev[field.key]
                                ? `${prev[field.key]} ${item.token}`
                                : item.token,
                            }))
                          }
                          className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500"
                        >
                          <span className="font-mono text-sky-300" dir="ltr">
                            {item.token}
                          </span>{' '}
                          <span className="text-slate-400">({item.label})</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  قيمة مكافأة الإحالة ($)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={settingsDraft.referral_reward ?? '0.05'}
                  onChange={(e) =>
                    setSettingsDraft((prev) => ({ ...prev, referral_reward: e.target.value }))
                  }
                  className="w-40 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                />
              </div>
              <button
                type="button"
                onClick={async () => {
                  await api.updateSettings(settingsDraft);
                  await syncAll();
                  onNotify('تم حفظ جميع نصوص البوت ومكافأة الإحالة بنجاح.');
                }}
                className="w-full rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-sky-400"
              >
                حفظ كافة النصوص
              </button>
            </div>

            <div className="rounded-2xl border border-amber-500/30 bg-slate-900 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-white">⭐ الدفع عبر نجوم تيليجرام (XTR)</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    يسمح للعملاء بشحن رصيد المحفظة تلقائياً وفورياً باستخدام نجوم تيليجرام الرسمية داخل البوت.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-200">
                  <input
                    type="checkbox"
                    checked={(settingsDraft.stars_topup_enabled ?? '1') !== '0'}
                    onChange={(e) =>
                      setSettingsDraft((prev) => ({
                        ...prev,
                        stars_topup_enabled: e.target.checked ? '1' : '0',
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-600 bg-slate-950 accent-amber-400"
                  />
                  <span>{(settingsDraft.stars_topup_enabled ?? '1') !== '0' ? 'مفعّل' : 'معطّل'}</span>
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-300">
                    قيمة النجمة الواحدة بالدولار (USD)
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    max="0.5"
                    value={settingsDraft.stars_topup_usd_per_star ?? '0.013'}
                    onChange={(e) =>
                      setSettingsDraft((prev) => ({
                        ...prev,
                        stars_topup_usd_per_star: e.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-300 flex flex-col justify-center">
                  {(() => {
                    const r = Number.parseFloat(settingsDraft.stars_topup_usd_per_star ?? '0.013');
                    const safeRate = Number.isFinite(r) && r > 0 ? Math.min(0.5, Math.max(0.001, r)) : 0.013;
                    return (
                      <>
                        <div>معاينة: <strong className="text-amber-300">100 ⭐ = ${(100 * safeRate).toFixed(2)}</strong></div>
                        <div>معاينة: <strong className="text-amber-300">1,000 ⭐ = ${(1000 * safeRate).toFixed(2)}</strong></div>
                      </>
                    );
                  })()}
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  await api.updateSettings({
                    stars_topup_enabled: (settingsDraft.stars_topup_enabled ?? '1') !== '0' ? '1' : '0',
                    stars_topup_usd_per_star: settingsDraft.stars_topup_usd_per_star ?? '0.013',
                  });
                  await syncAll();
                  onNotify('تم حفظ إعدادات الدفع بنجوم تيليجرام بنجاح.');
                }}
                className="rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-300"
              >
                حفظ إعدادات النجوم (XTR)
              </button>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <h3 className="text-base font-bold text-white">إدارة بيانات طرق الدفع</h3>
              {Object.entries(overview.paymentMethods).map(([key, pm]) => (
                <div
                  key={key}
                  className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-4"
                >
                  <div className="text-sm font-bold text-white">{pm.title}</div>
                  <textarea
                    rows={3}
                    value={paymentDrafts[key] ?? pm.details}
                    onChange={(e) =>
                      setPaymentDrafts((prev) => ({ ...prev, [key]: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      await api.updatePaymentMethod(key, paymentDrafts[key] ?? pm.details);
                      await syncAll();
                      onNotify(`تم تحديث بيانات ${pm.title}.`);
                    }}
                    className="rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                  >
                    حفظ التعديل
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB: CURRENCIES */}
        {tab === 'currencies' && (
          <CurrencyManager
            currencies={overview.currencies ?? []}
            botButtons={overview.botButtons ?? []}
            onRefresh={syncAll}
            onNotify={onNotify}
          />
        )}

        {/* TAB: CHANNEL BROADCAST TEMPLATE EDITOR & LIVE PREVIEW */}
        {tab === 'channel_template' && (
          <ChannelTemplateEditor
            settings={overview.settings}
            publicChannelId={overview.publicChannelId}
            botUsername={overview.bot?.username || 'numberservicbot'}
            services={overview.services}
            onRefresh={syncAll}
            onNotify={onNotify}
          />
        )}

        {/* TAB: CHANNELS & BROADCAST */}
        {tab === 'channels' && (
          <div className="space-y-5">
            {(() => {
              const hvEnabled =
                (settingsDraft.human_verification_enabled ??
                  overview.settings.human_verification_enabled ??
                  '1') !== '0';
              const verifiedCount = overview.users.filter(
                (u) => u.is_human_verified !== false
              ).length;
              const pendingCount = overview.users.filter(
                (u) => u.is_human_verified === false
              ).length;
              return (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900 px-5 py-4">
                  <div className="flex items-start gap-3">
                    <div
                      className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                        hvEnabled
                          ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                          : 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      <ShieldCheck className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-bold text-white">
                          التحقق أنك لست روبوت (حماية المستخدمين الجدد)
                        </h3>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                            hvEnabled
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {hvEnabled ? 'مفعّل' : 'معطّل'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">
                        يتحقق البوت من المستخدم الجديد قبل شاشة الاشتراك الإجباري وعرض الخدمات.
                        الموثقون: <span className="font-bold text-slate-200">{verifiedCount}</span> |
                        بانتظار التحقق: <span className="font-bold text-amber-300">{pendingCount}</span>
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const nextVal = hvEnabled ? '0' : '1';
                      await api.updateSettings({ human_verification_enabled: nextVal });
                      await syncAll();
                      onNotify(
                        nextVal === '1'
                          ? 'تم تفعيل التحقق أنك لست روبوت للمستخدمين الجدد.'
                          : 'تم إيقاف التحقق أنك لست روبوت مؤقتاً.'
                      );
                    }}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl px-4 py-2 text-xs font-extrabold transition ${
                      hvEnabled
                        ? 'bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 border border-rose-500/30'
                        : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    }`}
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{hvEnabled ? 'إيقاف التحقق مؤقتاً' : 'تفعيل التحقق الآن'}</span>
                  </button>
                </div>
              );
            })()}

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 px-5 py-4">
              <div>
                <h3 className="text-sm font-bold text-white">
                  تخصيص رسالة النشر التلقائي للقناة والأزرار المضمنة
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  عدّل نص رسالة القناة التلقائية بالمتغيرات الحية مثل {'{{service_name}}'} و{' '}
                  {'{{price}}'} و {'{{button_link}}'} مع معاينة الموبايل وسطح المكتب.
                </p>
              </div>
              <button
                type="button"
                onClick={() => selectTab('channel_template')}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl bg-amber-400 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-amber-300"
              >
                <Radio className="h-3.5 w-3.5" />
                <span>فتح محرر قالب القناة</span>
              </button>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
                <h3 className="text-base font-bold text-white">قنوات ومجموعات الاشتراك الإجباري</h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await api.addChannel(chanId, chanTitle, chanLink);
                    setChanId('');
                    setChanTitle('');
                    setChanLink('https://t.me/');
                    await syncAll();
                    onNotify('تمت إضافة القناة لقائمة الاشتراك الإجباري.');
                  } catch (err) {
                    onNotify(err instanceof Error ? err.message : 'تعذر إضافة القناة.', 'error');
                  }
                }}
                className="space-y-2.5"
              >
                <input
                  type="text"
                  required
                  placeholder="معرف القناة (مثال: -1006030566028 أو @channel)"
                  value={chanId}
                  onChange={(e) => setChanId(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <input
                  type="text"
                  required
                  placeholder="اسم القناة للعرض"
                  value={chanTitle}
                  onChange={(e) => setChanTitle(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <input
                  type="url"
                  required
                  placeholder="https://t.me/..."
                  value={chanLink}
                  onChange={(e) => setChanLink(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
                  dir="ltr"
                />
                <button
                  type="submit"
                  className="w-full rounded-xl bg-sky-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-sky-400"
                >
                  إضافة قناة اشتراك إجباري
                </button>
              </form>

              <div className="space-y-2 pt-2">
                {overview.channels.map((ch) => (
                  <div
                    key={ch.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5"
                  >
                    <div>
                      <div className="text-sm font-bold text-white">{ch.title}</div>
                      <div className="font-mono text-xs text-slate-400">
                        {ch.channel_id} — {ch.invite_link}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteChannel(ch.id);
                        await syncAll();
                        onNotify('تمت إزالة القناة.');
                      }}
                      className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
              <h3 className="text-base font-bold text-white">
                إذاعة جماعية لجميع المستخدمين (Broadcast)
              </h3>
              <textarea
                rows={4}
                placeholder="اكتب نص الإذاعة المراد إرساله لجميع المشتركين..."
                value={broadcastMsg}
                onChange={(e) => setBroadcastMsg(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-sm text-white"
              />
              <button
                type="button"
                onClick={async () => {
                  if (!broadcastMsg.trim()) return;
                  try {
                    const res = await api.sendBroadcast(broadcastMsg);
                    setBroadcastMsg('');
                    await syncAll();
                    onNotify(`تم إرسال الإذاعة بنجاح إلى ${res.delivery.sent} مستخدم.`);
                  } catch (err) {
                    onNotify(err instanceof Error ? err.message : 'فشل إرسال الإذاعة.', 'error');
                  }
                }}
                className="w-full rounded-xl bg-amber-400 px-4 py-2.5 text-sm font-bold text-slate-950 hover:bg-amber-300"
              >
                إرسال الإذاعة الآن
              </button>

              {overview.broadcastLogs.length > 0 && (
                <div className="space-y-2 border-t border-slate-800 pt-3">
                  <div className="text-xs font-semibold text-slate-400">سجل الإذاعات السابقة:</div>
                  {overview.broadcastLogs.map((b) => (
                    <div
                      key={b.id}
                      className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs"
                    >
                      <div className="text-slate-200">{b.message}</div>
                      <div className="mt-1 text-slate-500">المستلمون: {b.recipients_count}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            </div>
          </div>
        )}

        {/* TAB: PROVIDERS */}
        {tab === 'providers' && (
          <ProviderHubSection
            providers={overview.providerDirectory ?? []}
            botCategories={overview.categories}
            adminUserId={overview.users[0]?.telegram_id ?? 1}
            adminBalance={overview.users[0]?.balance ?? 0}
            profitMarginDraft={profitMarginDraft}
            onProfitMarginChange={setProfitMarginDraft}
            onSyncComplete={syncAll}
            onOpenLogs={(providerId) => {
              setLogsInitialProvider(providerId || 'all');
              selectTab('provider_logs');
            }}
            onNotify={onNotify}
          />
        )}

        {/* TAB: TELEGRAM STARS LAB */}
        {tab === 'telegram_stars' && (
          <TelegramStarsLabSection onNotify={onNotify} onRefreshOverview={syncAll} />
        )}

        {/* TAB: PROVIDER MAINTENANCE LOGS */}
        {tab === 'provider_logs' && (
          <ProviderLogsSection
            initialProviderId={logsInitialProvider}
            onNotify={onNotify}
            onRefreshParent={syncAll}
          />
        )}

        {/* TAB: WEBHOOK LOGS */}
        {tab === 'webhook_logs' && <WebhookAuditSection onNotify={onNotify} />}

        {/* TAB: BACKUP */}
        {tab === 'backup' && <BackupManagerSection onRefreshParent={syncAll} onNotify={onNotify} />}
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={async () => {
          const fn = confirmModal.onConfirm;
          setConfirmModal({ isOpen: false, title: '', message: '', onConfirm: async () => {} });
          await fn();
        }}
        onCancel={() => setConfirmModal({ isOpen: false, title: '', message: '', onConfirm: async () => {} })}
      />
    </div>
  );
}

function WebhookAuditSection({ onNotify }: { onNotify: NotifyFn }) {
  const [logs, setLogs] = useState<WebhookAuditRecord[]>([]);
  const [secretConfigured, setSecretConfigured] = useState(false);
  const [maskedSecret, setMaskedSecret] = useState('');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | 'valid' | 'invalid'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const loadLogs = async () => {
    setLoading(true);
    try {
      const res = await api.getWebhookAuditLogs();
      setLogs(res.webhookLogs || []);
      setSecretConfigured(res.secretConfigured);
      setMaskedSecret(res.configuredSecretMasked);
    } catch (err) {
      onNotify('فشل تحميل سجلات الويب هوك', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLogs();
    const timer = setInterval(() => {
      void loadLogs();
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  const handleClear = () => {
    setConfirmClearOpen(true);
  };

  const confirmClearLogs = async () => {
    setConfirmClearOpen(false);
    try {
      await api.clearWebhookAuditLogs();
      setLogs([]);
      onNotify('تم مسح سجلات الويب هوك بنجاح', 'success');
    } catch (err) {
      onNotify('فشل مسح السجلات', 'error');
    }
  };

  const filteredLogs = useMemo(() => {
    return logs.filter((l) => {
      if (filter === 'valid' && !l.secret_valid) return false;
      if (filter === 'invalid' && l.secret_valid) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const ipMatch = l.ip.toLowerCase().includes(q);
        const updateMatch = l.update_id ? String(l.update_id).includes(q) : false;
        const errMatch = l.error ? l.error.toLowerCase().includes(q) : false;
        if (!ipMatch && !updateMatch && !errMatch) return false;
      }
      return true;
    });
  }, [logs, filter, searchQuery]);

  const validCount = logs.filter((l) => l.secret_valid).length;
  const invalidCount = logs.filter((l) => !l.secret_valid).length;

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-indigo-500/30 bg-indigo-950/20 p-5 space-y-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white">مراقبة نقطة نهاية الويب هوك وحمايتها (TELEGRAM_WEBHOOK_SECRET)</h3>
            <p className="text-xs text-indigo-200/80">
              يقوم تيليجرام بإرسال الترويسة <code className="rounded bg-indigo-900/60 px-1 py-0.5 font-mono text-indigo-300">X-Telegram-Bot-Api-Secret-Token</code> مع كل حدث ويب هوك موثق. يتيح لك هذا السجل مراقبة الطلبات الواردة وعناوين IP بدقة لحماية البوت من الهجمات.
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 text-xs">
          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <span className="text-slate-400">حالة المفتاح الأمني (Secret):</span>
            <div className="mt-1 font-semibold text-white flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${secretConfigured ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
              <span className="font-mono">{maskedSecret}</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3">
            <span className="text-slate-400">التأثير على سلاسة البوت والطلبات:</span>
            <div className="mt-1 font-medium text-slate-300">
              لا يوجد أي تأثير؛ يتم التحقق ببيانات ثابتة (<code className="font-mono text-indigo-300">timingSafeEqual</code>) دون إبطاء العمليات المرتفعة لطلبات SMM و SMS.
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs font-semibold text-slate-400">إجمالي الطلبات المسجلة</div>
          <div className="mt-2 text-2xl font-black font-mono text-white">{logs.length}</div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs font-semibold text-slate-400">طلبات موثقة وصالحة</div>
          <div className="mt-2 text-2xl font-black font-mono text-emerald-400">{validCount}</div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs font-semibold text-slate-400">طلبات مرفوضة / مجهولة</div>
          <div className="mt-2 text-2xl font-black font-mono text-rose-400">{invalidCount}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute right-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              placeholder="بحث برقم IP أو Update ID..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 pr-9 py-2 text-xs text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <div className="flex rounded-xl border border-slate-800 bg-slate-950 p-1">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${filter === 'all' ? 'bg-amber-400 text-slate-950' : 'text-slate-400 hover:text-white'}`}
            >
              الكل ({logs.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('valid')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${filter === 'valid' ? 'bg-emerald-500 text-white' : 'text-slate-400 hover:text-white'}`}
            >
              الصالحة ({validCount})
            </button>
            <button
              type="button"
              onClick={() => setFilter('invalid')}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${filter === 'invalid' ? 'bg-rose-500 text-white' : 'text-slate-400 hover:text-white'}`}
            >
              المرفوضة ({invalidCount})
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 transition"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            تحديث
          </button>
          <button
            type="button"
            onClick={() => void handleClear()}
            className="flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 transition"
          >
            <Trash2 className="h-3.5 w-3.5" />
            مسح السجل
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900 overflow-hidden">
        {filteredLogs.length === 0 ? (
          <div className="py-16 text-center text-slate-500 text-xs">
            لا توجد سجلات ويب هوك مطابقة للبحث أو لم يتم استلام طلبات بعد.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400 font-semibold">
                <tr>
                  <th className="p-3">الوقت</th>
                  <th className="p-3">عنوان IP</th>
                  <th className="p-3">رقم التحديث (Update ID)</th>
                  <th className="p-3">حالة التحقق الأمني</th>
                  <th className="p-3">كود الاستجابة</th>
                  <th className="p-3">ملاحظات / أخطاء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredLogs.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-800/40 transition">
                    <td className="p-3 font-mono text-slate-300 whitespace-nowrap">
                      {new Date(l.timestamp).toLocaleString('ar-SA')}
                    </td>
                    <td className="p-3 font-mono text-amber-300 whitespace-nowrap">{l.ip}</td>
                    <td className="p-3 font-mono text-slate-200">
                      {l.update_id ? `#${l.update_id}` : '—'}
                    </td>
                    <td className="p-3">
                      {l.secret_valid ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-1 text-[11px] font-bold text-emerald-400 border border-emerald-500/20">
                          <Check className="h-3 w-3" /> صالح (مفتاح مطابق)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/10 px-2 py-1 text-[11px] font-bold text-rose-400 border border-rose-500/20">
                          <X className="h-3 w-3" /> مرفوض (خطأ بالسيرفر/السر)
                        </span>
                      )}
                    </td>
                    <td className="p-3">
                      <span className={`font-mono font-bold px-2 py-0.5 rounded text-[11px] ${l.status_code === 200 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'}`}>
                        {l.status_code}
                      </span>
                    </td>
                    <td className="p-3 text-slate-400 max-w-xs truncate">
                      {l.error || 'تم المعالجة بنجاح'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={confirmClearOpen}
        title="مسح سجلات الويب هوك"
        message="هل أنت متأكد من مسح جميع سجلات الويب هوك؟"
        confirmText="تأكيد المسح"
        cancelText="إلغاء"
        isDangerous
        onConfirm={confirmClearLogs}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}
