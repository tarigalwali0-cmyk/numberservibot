import { useEffect, useState } from 'react';
import {
  Ban,
  Check,
  CreditCard,
  FolderPlus,
  History,
  Megaphone,
  MessageSquareText,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { AdminOverviewData, ServiceApiType } from '../types';
import TransactionHistoryTable from './TransactionHistoryTable';

type AdminTab = 'transactions' | 'deposits' | 'catalog' | 'users' | 'texts' | 'channels' | 'providers';

interface Props {
  onRefreshParent: () => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export default function AdminDashboardView({ onRefreshParent, onNotify }: Props) {
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [tab, setTab] = useState<AdminTab>('transactions');
  const [loading, setLoading] = useState(true);

  // Category & Service form states
  const [catName, setCatName] = useState('');
  const [catIcon, setCatIcon] = useState('💎');
  const [svcCatId, setSvcCatId] = useState<string>('');
  const [svcName, setSvcName] = useState('');
  const [svcDesc, setSvcDesc] = useState('');
  const [svcPrice, setSvcPrice] = useState('1.00');
  const [svcMin, setSvcMin] = useState('1');
  const [svcMax, setSvcMax] = useState('1');
  const [svcType, setSvcType] = useState<ServiceApiType>('manual');
  const [priceDrafts, setPriceDrafts] = useState<Record<number, string>>({});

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

  // Provider balance results
  const [heroSmsResult, setHeroSmsResult] = useState<string | null>(null);
  const [japResult, setJapResult] = useState<string | null>(null);

  const loadOverview = async () => {
    setLoading(true);
    try {
      const data = await api.getAdminOverview();
      setOverview(data);
      setSettingsDraft(data.settings);
      const pmMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(data.paymentMethods)) {
        pmMap[k] = v.details;
      }
      setPaymentDrafts(pmMap);
      if (!svcCatId && data.categories[0]) {
        setSvcCatId(String(data.categories[0].id));
      }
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

  const syncAll = async () => {
    await Promise.all([loadOverview(), onRefreshParent()]);
  };

  if (loading && !overview) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-10 text-center text-sm text-slate-400">
        جاري تحميل بيانات لوحة تحكم الإدارة...
      </div>
    );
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

  const tabs: Array<{ id: AdminTab; label: string; icon: typeof CreditCard }> = [
    { id: 'transactions', label: `سجل العمليات (${overview.orders.length})`, icon: History },
    { id: 'deposits', label: `الإيداعات (${overview.stats.pending_deposits})`, icon: CreditCard },
    { id: 'catalog', label: 'الأقسام والخدمات', icon: FolderPlus },
    { id: 'users', label: 'المستخدمون والأرصدة', icon: Users },
    { id: 'texts', label: 'النصوص وطرق الدفع', icon: MessageSquareText },
    { id: 'channels', label: 'القنوات والإذاعة', icon: Megaphone },
    { id: 'providers', label: 'مزودو الـ API', icon: Plug },
  ];

  return (
    <div className="space-y-6">
      {/* KPI Grid */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">إجمالي المستخدمين</div>
          <div className="mt-1 font-mono text-2xl font-bold text-white">{overview.stats.total_users}</div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">إجمالي الطلبات</div>
          <div className="mt-1 font-mono text-2xl font-bold text-sky-400">{overview.stats.total_orders}</div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">حجم المبيعات</div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-400">
            ${overview.stats.orders_volume.toFixed(2)}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">شحنات قيد المراجعة</div>
          <div className="mt-1 font-mono text-2xl font-bold text-amber-400">
            {overview.stats.pending_deposits}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="text-xs text-slate-400">إجمالي الإيداعات المقبولة</div>
          <div className="mt-1 font-mono text-2xl font-bold text-emerald-400">
            ${overview.stats.deposits_volume.toFixed(2)}
          </div>
        </div>
      </div>

      {/* Admin Sub-tabs */}
      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                tab === t.id
                  ? 'bg-amber-400 text-slate-950 shadow-md shadow-amber-500/15'
                  : 'border border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB: TRANSACTION HISTORY */}
      {tab === 'transactions' && (
        <TransactionHistoryTable
          orders={overview.orders}
          publicChannelId={overview.publicChannelId}
          onRefresh={syncAll}
          onSavePublicChannelId={async (channelId) => {
            await api.updateSettings({ public_channel_id: channelId });
            await syncAll();
            onNotify(`تم تحديث القناة العامة لإشعارات الشراء إلى ${channelId}.`);
          }}
        />
      )}

      {/* TAB: DEPOSITS */}
      {tab === 'deposits' && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-bold text-white">طلبات شحن الرصيد</h3>
            <button
              type="button"
              onClick={() => void syncAll()}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" /> تحديث
            </button>
          </div>
          {overview.deposits.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
              لا توجد طلبات شحن حالياً. أرسل طلب شحن من واجهة المستخدم لاختبار القبول والرفض الفوري.
            </p>
          ) : (
            <div className="space-y-3">
              {overview.deposits.map((dep) => (
                <div
                  key={dep.id}
                  className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-950 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-mono text-xs text-slate-400">#{dep.id}</span>
                      <span className="font-bold text-white">
                        {dep.user_name} (ID: #{dep.account_id})
                      </span>
                      <span className="font-mono font-bold text-emerald-400">${dep.amount.toFixed(2)}</span>
                    </div>
                    <div className="text-xs text-slate-300">
                      {dep.method} — {dep.receipt_note}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {dep.status === 'pending' ? (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.approveDeposit(dep.id);
                              await syncAll();
                              onNotify(`تم قبول طلب الشحن #${dep.id} وإيداع $${dep.amount.toFixed(2)}.`);
                            } catch (err) {
                              onNotify(err instanceof Error ? err.message : 'فشل القبول.', 'error');
                            }
                          }}
                          className="flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                        >
                          <Check className="h-3.5 w-3.5" /> موافقة وإيداع
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.rejectDeposit(dep.id);
                              await syncAll();
                              onNotify(`تم رفض طلب الشحن #${dep.id}.`);
                            } catch (err) {
                              onNotify(err instanceof Error ? err.message : 'فشل الرفض.', 'error');
                            }
                          }}
                          className="flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20"
                        >
                          <X className="h-3.5 w-3.5" /> رفض
                        </button>
                      </>
                    ) : (
                      <span
                        className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                          dep.status === 'approved'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {dep.status === 'approved' ? 'مقبول' : 'مرفوض'}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: CATALOG */}
      {tab === 'catalog' && (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Categories Management */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <h3 className="text-base font-bold text-white">إدارة الأقسام ({overview.categories.length})</h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!catName.trim()) return;
                try {
                  await api.addCategory(catName, catIcon);
                  setCatName('');
                  await syncAll();
                  onNotify('تمت إضافة القسم بنجاح.');
                } catch (err) {
                  onNotify(err instanceof Error ? err.message : 'تعذر الإضافة.', 'error');
                }
              }}
              className="flex gap-2"
            >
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
                className="flex items-center gap-1 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400"
              >
                <Plus className="h-4 w-4" /> إضافة
              </button>
            </form>

            <div className="space-y-2">
              {overview.categories.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm"
                >
                  <span>
                    {c.icon} <strong className="text-white">{c.name}</strong>{' '}
                    <span className="font-mono text-xs text-slate-500">(#{c.id})</span>
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteCategory(c.id);
                      await syncAll();
                      onNotify('تم حذف القسم.');
                    }}
                    className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Add Service Form */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <h3 className="text-base font-bold text-white">إضافة خدمة جديدة</h3>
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
                  });
                  setSvcName('');
                  setSvcDesc('');
                  await syncAll();
                  onNotify('تمت إضافة الخدمة الجديدة.');
                } catch (err) {
                  onNotify(err instanceof Error ? err.message : 'تعذر إضافة الخدمة.', 'error');
                }
              }}
              className="space-y-3"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <select
                  value={svcCatId}
                  onChange={(e) => setSvcCatId(e.target.value)}
                  className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  {overview.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.icon} {c.name}
                    </option>
                  ))}
                </select>
                <select
                  value={svcType}
                  onChange={(e) => setSvcType(e.target.value as ServiceApiType)}
                  className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                >
                  <option value="manual">تنفيذ يدوي/مباشر (manual)</option>
                  <option value="sms">رقم افتراضي Hero-SMS (sms)</option>
                  <option value="smm">سوشيال JAP (smm)</option>
                </select>
              </div>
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
                placeholder="وصف الخدمة"
                value={svcDesc}
                onChange={(e) => setSvcDesc(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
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

          {/* Services Pricing Table */}
          <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3">
            <h3 className="text-base font-bold text-white">إدارة الخدمات وتعديل الأسعار ({overview.services.length})</h3>
            <div className="space-y-2">
              {overview.services.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="text-sm font-bold text-white">
                      {s.category_icon} {s.name}
                    </div>
                    <div className="text-xs text-slate-400">
                      {s.category_name} • النوع: <span className="font-mono text-sky-400">{s.api_type}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="0.01"
                      value={priceDrafts[s.id] ?? s.price.toFixed(2)}
                      onChange={(e) => setPriceDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))}
                      className="w-24 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const val = Number.parseFloat(priceDrafts[s.id] ?? String(s.price));
                        await api.updateServicePrice(s.id, val);
                        await syncAll();
                        onNotify(`تم تحديث سعر الخدمة إلى $${val.toFixed(2)}.`);
                      }}
                      className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400"
                    >
                      تحديث السعر
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteService(s.id);
                        await syncAll();
                        onNotify('تم حذف الخدمة.');
                      }}
                      className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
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
                    <span className="font-mono font-bold text-emerald-400">${u.balance.toFixed(2)}</span>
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
                      onNotify(u.is_banned ? 'تم فك حظر المستخدم.' : 'تم حظر المستخدم.');
                    }}
                    className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      u.is_banned
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {u.is_banned ? <ShieldCheck className="h-3.5 w-3.5" /> : <Ban className="h-3.5 w-3.5" />}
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
              { key: 'welcome_text', label: 'الرسالة الترحيبية (/start)' },
              { key: 'channel_sub_text', label: 'رسالة الاشتراك الإجباري' },
              { key: 'deposit_text', label: 'رسالة شحن الرصيد' },
              { key: 'support_text', label: 'رسالة الدعم الفني' },
              { key: 'referral_text', label: 'رسالة الإحالة' },
            ].map((field) => (
              <div key={field.key}>
                <label className="mb-1 block text-xs font-semibold text-slate-300">{field.label}</label>
                <textarea
                  rows={3}
                  value={settingsDraft[field.key] ?? ''}
                  onChange={(e) => setSettingsDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs text-white"
                />
              </div>
            ))}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-300">قيمة مكافأة الإحالة ($)</label>
              <input
                type="number"
                step="0.01"
                value={settingsDraft.referral_reward ?? '0.05'}
                onChange={(e) => setSettingsDraft((prev) => ({ ...prev, referral_reward: e.target.value }))}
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

          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <h3 className="text-base font-bold text-white">إدارة بيانات طرق الدفع</h3>
            {Object.entries(overview.paymentMethods).map(([key, pm]) => (
              <div key={key} className="space-y-2 rounded-xl border border-slate-800 bg-slate-950 p-4">
                <div className="text-sm font-bold text-white">{pm.title}</div>
                <textarea
                  rows={3}
                  value={paymentDrafts[key] ?? pm.details}
                  onChange={(e) => setPaymentDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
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

      {/* TAB: CHANNELS & BROADCAST */}
      {tab === 'channels' && (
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
            <h3 className="text-base font-bold text-white">إذاعة جماعية لجميع المستخدمين (Broadcast)</h3>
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
                  <div key={b.id} className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs">
                    <div className="text-slate-200">{b.message}</div>
                    <div className="mt-1 text-slate-500">المستلمون: {b.recipients_count}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB: PROVIDERS */}
      {tab === 'providers' && (
        <div className="grid gap-6 md:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Hero-SMS (أرقام افتراضية)</h3>
              <span
                className={`rounded-md px-2.5 py-0.5 text-xs font-semibold ${
                  overview.providers.heroSmsConfigured
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {overview.providers.heroSmsConfigured ? 'مفعّل عبر السيرفر' : 'وضع المعاينة'}
              </span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              يقرأ السيرفر المتغير <code className="font-mono text-sky-300">HERO_SMS_API_KEY</code> من إعدادات البيئة
              بأمان لتنفيذ طلبات <code className="font-mono">hero-sms.com/stubs/handler_api.php</code>.
            </p>
            <button
              type="button"
              onClick={async () => {
                const res = await api.checkHeroSmsBalance();
                setHeroSmsResult(
                  res.ok ? `الرصيد المتاح: $${res.balance?.toFixed(2)}` : res.error || 'تعذر الفحص'
                );
              }}
              className="rounded-xl bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400"
            >
              فحص رصيد Hero-SMS
            </button>
            {heroSmsResult && (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-200">
                {heroSmsResult}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">JustAnotherPanel (SMM API v2)</h3>
              <span
                className={`rounded-md px-2.5 py-0.5 text-xs font-semibold ${
                  overview.providers.japConfigured
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {overview.providers.japConfigured ? 'مفعّل عبر السيرفر' : 'وضع المعاينة'}
              </span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              يقرأ السيرفر المتغير <code className="font-mono text-sky-300">JAP_API_KEY</code> من إعدادات البيئة لتنفيذ
              طلبات السوشيال ميديا تلقائياً عبر <code className="font-mono">justanotherpanel.com/api/v2</code>.
            </p>
            <button
              type="button"
              onClick={async () => {
                const res = await api.checkJapBalance();
                setJapResult(res.ok ? `الرصيد المتاح: $${res.balance?.toFixed(2)}` : res.error || 'تعذر الفحص');
              }}
              className="rounded-xl bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400"
            >
              فحص رصيد JustAnotherPanel
            </button>
            {japResult && (
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-200">
                {japResult}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
