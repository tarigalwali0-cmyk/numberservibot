import { useCallback, useEffect, useState } from 'react';
import { Bot, Shield, ShoppingBag, UserCircle2 } from 'lucide-react';
import { api } from './api';
import AdminDashboardView from './components/AdminDashboardView';
import StorefrontView from './components/StorefrontView';
import type { BootstrapData } from './types';

export default function App() {
  const [activeUserId, setActiveUserId] = useState<number | undefined>(undefined);
  const [data, setData] = useState<BootstrapData | null>(null);
  const [mode, setMode] = useState<'storefront' | 'admin'>('storefront');
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

  const notify = useCallback((msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const loadBootstrap = useCallback(async (uid?: number) => {
    try {
      const res = await api.getBootstrap(uid);
      setData(res);
      if (!res.isAdmin) {
        setMode('storefront');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'تعذر الاتصال بالسيرفر.', 'error');
    }
  }, [notify]);

  useEffect(() => {
    void loadBootstrap(activeUserId);
  }, [activeUserId, loadBootstrap]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100" dir="rtl">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-40 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-extrabold tracking-tight text-white">Number Servi Bot</h1>
              <p className="text-xs text-slate-400">خدمات الأرقام الافتراضية والسوشيال ميديا</p>
            </div>
          </div>

          {data && (
            <div className="flex flex-wrap items-center gap-2">
              {/* Role / Account Switcher */}
              <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-2.5 py-1.5">
                <UserCircle2 className="h-4 w-4 text-slate-400" />
                <select
                  aria-label="تبديل الحساب النشط"
                  value={data.currentUser.telegram_id}
                  onChange={(e) => setActiveUserId(Number.parseInt(e.target.value, 10))}
                  className="bg-transparent text-xs font-semibold text-slate-200 focus:outline-none"
                >
                  {data.users.map((u) => (
                    <option key={u.telegram_id} value={u.telegram_id} className="bg-slate-900">
                      {u.first_name} (#{u.account_id}) — ${u.balance.toFixed(2)}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => setMode('storefront')}
                className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                  mode === 'storefront'
                    ? 'bg-sky-500 text-slate-950'
                    : 'border border-slate-800 bg-slate-900 text-slate-300 hover:text-white'
                }`}
              >
                <ShoppingBag className="h-4 w-4" /> بوابة الخدمات
              </button>

              {data.isAdmin && (
                <button
                  type="button"
                  onClick={() => setMode('admin')}
                  className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                    mode === 'admin'
                      ? 'bg-amber-400 text-slate-950'
                      : 'border border-slate-800 bg-slate-900 text-slate-300 hover:text-white'
                  }`}
                >
                  <Shield className="h-4 w-4" /> لوحة الإدارة
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-6xl px-4 py-6">
        {!data ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-12 text-center text-sm text-slate-400">
            جاري تحميل منصة Number Servi Bot...
          </div>
        ) : mode === 'admin' && data.isAdmin ? (
          <AdminDashboardView
            onRefreshParent={() => loadBootstrap(activeUserId)}
            onNotify={notify}
          />
        ) : (
          <StorefrontView
            data={data}
            onRefresh={() => loadBootstrap(activeUserId)}
            onSwitchUser={(tid) => setActiveUserId(tid)}
            onNotify={notify}
          />
        )}
      </main>

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 left-5 z-50 max-w-sm">
          <div
            className={`rounded-xl border px-4 py-3 text-sm font-semibold shadow-2xl ${
              toast.type === 'error'
                ? 'border-rose-500/40 bg-rose-950/95 text-rose-200'
                : 'border-emerald-500/40 bg-emerald-950/95 text-emerald-200'
            }`}
          >
            {toast.msg}
          </div>
        </div>
      )}
    </div>
  );
}
