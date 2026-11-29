import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Eye, Radio, RefreshCw, Search, X } from 'lucide-react';
import type { OrderRecord, ServiceApiType } from '../types';

interface Props {
  orders: OrderRecord[];
  publicChannelId: string;
  onRefresh: () => Promise<void>;
  onSavePublicChannelId: (channelId: string) => Promise<void>;
}

const STATUS_META: Record<
  OrderRecord['status'],
  { label: string; badgeClass: string }
> = {
  pending: {
    label: 'قيد الانتظار',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  processing: {
    label: 'قيد التنفيذ',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  completed: {
    label: 'مكتمل',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  cancelled: {
    label: 'ملغي ومسترد',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  },
};

const SERVICE_TYPE_META: Record<
  ServiceApiType,
  { label: string; badgeClass: string }
> = {
  sms: {
    label: 'SMS أرقام',
    badgeClass: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
  },
  smm: {
    label: 'SMM سوشيال',
    badgeClass: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
  },
  manual: {
    label: 'تنفيذ مباشر',
    badgeClass: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  },
};

export default function TransactionHistoryTable({
  orders,
  publicChannelId,
  onRefresh,
  onSavePublicChannelId,
}: Props) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | OrderRecord['status']>('all');
  const [channelInput, setChannelInput] = useState(publicChannelId);
  const [savingChannel, setSavingChannel] = useState(false);
  const [previewOrder, setPreviewOrder] = useState<OrderRecord | null>(null);

  useEffect(() => {
    setChannelInput(publicChannelId);
  }, [publicChannelId]);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((order) => {
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (!q) return true;
      return (
        String(order.id).includes(q) ||
        (order.user_name ?? '').toLowerCase().includes(q) ||
        String(order.user_account_id ?? order.user_id).includes(q) ||
        (order.service_name ?? '').toLowerCase().includes(q)
      );
    });
  }, [orders, search, statusFilter]);

  const handleSaveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!channelInput.trim()) return;
    setSavingChannel(true);
    try {
      await onSavePublicChannelId(channelInput.trim());
    } finally {
      setSavingChannel(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Public Channel Forwarding Configuration Bar */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <form
          onSubmit={handleSaveChannel}
          className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <Radio className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <div>
              <div className="text-sm font-bold text-white">
                تحويل إشعارات الشراء التلقائي إلى القناة العامة للبوت
              </div>
              <p className="text-xs text-slate-400">
                عند تنفيذ أي عملية شراء يتم إرسال رسالة تلقائياً للقناة تتضمن: نوع الخدمة، السعر، الكمية، والحالة.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="public-channel-id" className="sr-only">
              معرّف القناة العامة
            </label>
            <input
              id="public-channel-id"
              type="text"
              dir="ltr"
              value={channelInput}
              onChange={(e) => setChannelInput(e.target.value)}
              placeholder="-1006030566028 أو @channel"
              className="w-52 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingChannel}
              className="rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              {savingChannel ? 'جاري الحفظ...' : 'حفظ القناة'}
            </button>
          </div>
        </form>
      </div>

      {/* Transaction History Table Card */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h3 className="text-lg font-bold text-white">
              سجل العمليات الأخيرة (Transaction History)
            </h3>
            <p className="text-xs text-slate-400">
              عرض جميع عمليات الشراء لجميع المستخدمين ({filteredOrders.length} عملية)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                aria-label="بحث في سجل العمليات"
                placeholder="بحث بالاسم أو الخدمة أو رقم الطلب..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-56 rounded-xl border border-slate-700 bg-slate-950 py-2 pr-9 pl-3 text-xs text-white focus:border-sky-500 focus:outline-none"
              />
            </div>

            <select
              aria-label="تصفية حسب الحالة"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | OrderRecord['status'])}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
            >
              <option value="all">جميع الحالات</option>
              <option value="processing">قيد التنفيذ</option>
              <option value="completed">مكتمل</option>
              <option value="pending">قيد الانتظار</option>
              <option value="cancelled">ملغي ومسترد</option>
            </select>

            <button
              type="button"
              onClick={() => void onRefresh()}
              className="flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" /> تحديث
            </button>
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
            لا توجد عمليات مطابقة لمعايير البحث الحالية.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full min-w-[760px] text-right text-sm">
              <thead className="bg-slate-950/90 text-xs font-bold text-slate-300 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">#</th>
                  <th className="px-4 py-3">اسم المستخدم</th>
                  <th className="px-4 py-3">نوع الخدمة</th>
                  <th className="px-4 py-3">الكمية</th>
                  <th className="px-4 py-3">التكلفة</th>
                  <th className="px-4 py-3">الحالة</th>
                  <th className="px-4 py-3">إشعار القناة العامة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 bg-slate-900/40">
                {filteredOrders.map((order) => {
                  const statusMeta = STATUS_META[order.status] ?? STATUS_META.processing;
                  const typeMeta = SERVICE_TYPE_META[order.api_type ?? 'manual'];

                  return (
                    <tr key={order.id} className="transition hover:bg-slate-800/35">
                      <td className="px-4 py-3 font-mono text-xs text-slate-400">#{order.id}</td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">
                          {order.user_name || `مستخدم #${order.user_id}`}
                        </div>
                        <div className="font-mono text-[11px] text-slate-400">
                          ID: #{order.user_account_id ?? order.user_id}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-100">{order.service_name}</div>
                        <span
                          className={`mt-1 inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${typeMeta.badgeClass}`}
                        >
                          {typeMeta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-200">{order.quantity}</td>
                      <td className="px-4 py-3 font-mono font-bold text-emerald-400">
                        ${order.cost.toFixed(2)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center rounded-md border px-2.5 py-1 text-xs font-semibold ${statusMeta.badgeClass}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 text-xs font-semibold ${
                              order.channel_notified ? 'text-emerald-400' : 'text-amber-300'
                            }`}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {order.channel_notified ? 'تم التحويل' : 'مسجّل'}
                          </span>
                          {order.channel_message && (
                            <button
                              type="button"
                              onClick={() => setPreviewOrder(order)}
                              aria-label={`معاينة رسالة القناة للطلب ${order.id}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                            >
                              <Eye className="h-3 w-3" /> الرسالة
                            </button>
                          )}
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

      {/* Public Channel Message Preview Modal */}
      {previewOrder && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="معاينة رسالة القناة العامة"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-white">
                رسالة القناة العامة — طلب #{previewOrder.id}
              </h4>
              <button
                type="button"
                aria-label="إغلاق المعاينة"
                onClick={() => setPreviewOrder(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <pre className="whitespace-pre-wrap rounded-xl border border-slate-800 bg-slate-950 p-4 font-sans text-sm text-slate-100 leading-relaxed">
              {previewOrder.channel_message}
            </pre>
            {previewOrder.channel_notification_error && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                ملاحظة الإرسال: {previewOrder.channel_notification_error}
              </div>
            )}
            <button
              type="button"
              onClick={() => setPreviewOrder(null)}
              className="w-full rounded-xl bg-sky-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-sky-400"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
