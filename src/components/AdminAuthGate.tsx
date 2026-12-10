import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { api, setAdminSessionToken } from '../api';
import type { AdminAuthStatus } from '../types';
import type { NotifyFn } from '../utils/toastQueue';

interface Props {
  adminAuth: AdminAuthStatus;
  targetTitle: string;
  onAuthenticated: () => Promise<void>;
  onCancel: () => void;
  onNotify: NotifyFn;
}

export default function AdminAuthGate({
  adminAuth,
  targetTitle,
  onAuthenticated,
  onCancel,
  onNotify,
}: Props) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isFirstRunSetup = !adminAuth.adminClaimed && !adminAuth.envPasscodeConfigured;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const trimmed = passcode.trim();
    if (trimmed.length < 6) {
      setErrorMsg('كلمة مرور الإدارة يجب أن تكون 6 أحرف على الأقل.');
      return;
    }

    if (isFirstRunSetup && trimmed !== confirmPasscode.trim()) {
      setErrorMsg('كلمتا المرور غير متطابقتين.');
      return;
    }

    setSubmitting(true);
    try {
      const res = isFirstRunSetup
        ? await api.claimAdminPasscode(trimmed)
        : await api.loginAdmin(trimmed);

      setAdminSessionToken(res.token);
      setPasscode('');
      setConfirmPasscode('');
      await onAuthenticated();
      onNotify(
        isFirstRunSetup
          ? 'تم تعيين كلمة مرور الإدارة وتأمين الجلسة بنجاح.'
          : 'تم تسجيل الدخول إلى لوحة الإدارة بنجاح.',
        'success'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر التحقق من كلمة المرور.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div dir="rtl" className="mx-auto max-w-md py-10">
      <div className="rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/15 text-amber-400">
            {isFirstRunSetup ? <KeyRound className="h-5 w-5" /> : <Lock className="h-5 w-5" />}
          </div>
          <div>
            <h2 className="text-base font-extrabold text-white">
              {isFirstRunSetup ? 'إعداد كلمة مرور الإدارة لأول مرة' : 'تسجيل دخول لوحة الإدارة'}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              {isFirstRunSetup
                ? `لفتح «${targetTitle}» وحماية إعدادات البوت والمزودين، قم بتعيين كلمة مرور خاصة بالإدارة الآن.`
                : `الوصول إلى «${targetTitle}» محمي بجدار الحماية. أدخل كلمة مرور الإدارة للمتابعة.`}
            </p>
          </div>
        </div>

        {adminAuth.envPasscodeConfigured && (
          <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200">
            كلمة المرور مضبوطة عبر متغير البيئة <code className="font-mono">ADMIN_PASSCODE</code> في الخادم.
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">
              {isFirstRunSetup ? 'كلمة مرور الإدارة الجديدة (6 أحرف فأكثر)' : 'كلمة مرور الإدارة'}
            </label>
            <div className="relative">
              <input
                type={showPasscode ? 'text' : 'password'}
                autoComplete={isFirstRunSetup ? 'new-password' : 'current-password'}
                required
                minLength={6}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pl-10 pr-3.5 text-sm text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPasscode((s) => !s)}
                aria-label={showPasscode ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                {showPasscode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {isFirstRunSetup && (
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                تأكيد كلمة مرور الإدارة
              </label>
              <input
                type={showPasscode ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={6}
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
              />
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs font-semibold text-rose-200">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={submitting}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
            >
              <ShieldCheck className="h-4 w-4" />
              {submitting
                ? 'جاري التحقق...'
                : isFirstRunSetup
                  ? 'حفظ كلمة المرور والدخول'
                  : 'فتح لوحة الإدارة'}
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-xs font-semibold text-slate-300 hover:bg-slate-800"
            >
              رجوع
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
