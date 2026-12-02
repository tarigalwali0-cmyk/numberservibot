import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import type { ToastItem, ToastPosition, ToastType } from '../utils/toastQueue';

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  position?: ToastPosition;
  showProgress?: boolean;
  className?: string;
}

const POSITION_CLASSES: Record<ToastPosition, string> = {
  'bottom-left': 'bottom-5 left-5 items-start',
  'bottom-right': 'bottom-5 right-5 items-end',
  'top-left': 'top-20 left-5 items-start',
  'top-right': 'top-20 right-5 items-end',
  'top-center': 'top-20 left-1/2 -translate-x-1/2 items-center',
  'bottom-center': 'bottom-5 left-1/2 -translate-x-1/2 items-center',
};

const VARIANT_STYLES: Record<
  ToastType,
  {
    surface: string;
    iconBox: string;
    title: string;
    progressBar: string;
    actionBtn: string;
    Icon: typeof CheckCircle2;
  }
> = {
  success: {
    surface: 'border-emerald-500/35 bg-slate-900/95 text-slate-100',
    iconBox: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-400',
    title: 'text-emerald-300',
    progressBar: 'bg-emerald-400/80',
    actionBtn: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25',
    Icon: CheckCircle2,
  },
  error: {
    surface: 'border-rose-500/40 bg-slate-900/95 text-slate-100',
    iconBox: 'border-rose-500/30 bg-rose-500/15 text-rose-400',
    title: 'text-rose-300',
    progressBar: 'bg-rose-400/85',
    actionBtn: 'border-rose-500/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25',
    Icon: XCircle,
  },
  info: {
    surface: 'border-sky-500/35 bg-slate-900/95 text-slate-100',
    iconBox: 'border-sky-500/30 bg-sky-500/15 text-sky-400',
    title: 'text-sky-300',
    progressBar: 'bg-sky-400/80',
    actionBtn: 'border-sky-500/35 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25',
    Icon: Info,
  },
  warning: {
    surface: 'border-amber-500/40 bg-slate-900/95 text-slate-100',
    iconBox: 'border-amber-500/30 bg-amber-500/15 text-amber-400',
    title: 'text-amber-300',
    progressBar: 'bg-amber-400/85',
    actionBtn: 'border-amber-500/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25',
    Icon: AlertTriangle,
  },
};

function ToastCard({
  toast,
  onDismiss,
  showProgress,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
  showProgress: boolean;
}) {
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef<number>(toast.duration);
  const startedAtRef = useRef<number>(Date.now());

  useEffect(() => {
    remainingRef.current = toast.duration;
  }, [toast.id, toast.duration]);

  useEffect(() => {
    if (toast.duration <= 0 || paused) return;

    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, Math.max(0, remainingRef.current));

    return () => {
      window.clearTimeout(timer);
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    };
  }, [toast.id, toast.duration, paused, onDismiss]);

  const variant = VARIANT_STYLES[toast.type];
  const SemanticIcon = variant.Icon;
  const isAlert = toast.type === 'error' || toast.type === 'warning';

  return (
    <div
      role={isAlert ? 'alert' : 'status'}
      aria-live={isAlert ? 'assertive' : 'polite'}
      data-toast-type={toast.type}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={`toast-enter pointer-events-auto relative w-full overflow-hidden rounded-xl border p-4 shadow-2xl backdrop-blur-md transition-colors ${variant.surface}`}
    >
      <div className="flex items-start gap-3">
        {/* Expressive Semantic Icon */}
        <div
          aria-hidden="true"
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${variant.iconBox}`}
        >
          {toast.icon ?? <SemanticIcon className="h-5 w-5" />}
        </div>

        {/* Title, Message & Optional Action */}
        <div className="min-w-0 flex-1 space-y-1">
          <div className={`text-xs font-bold leading-snug ${variant.title}`}>{toast.title}</div>
          <p className="text-sm font-medium leading-relaxed text-slate-200 break-words">
            {toast.message}
          </p>

          {toast.action && (
            <div className="pt-1.5">
              <button
                type="button"
                onClick={() => {
                  toast.action?.onClick();
                  onDismiss(toast.id);
                }}
                className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${variant.actionBtn}`}
              >
                {toast.action.label}
              </button>
            </div>
          )}
        </div>

        {/* Dismiss Button */}
        {toast.dismissible && (
          <button
            type="button"
            aria-label="إغلاق التنبيه"
            onClick={() => onDismiss(toast.id)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Subtle Pauseable Auto-Dismiss Progress Line (compositor-only scaleX) */}
      {showProgress && toast.duration > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-slate-800/80">
          <div
            className={`toast-progress h-full w-full origin-right ${variant.progressBar} ${
              toast.duration <= 3000
                ? 'toast-duration-short'
                : toast.duration <= 4200
                  ? 'toast-duration-normal'
                  : toast.duration <= 5000
                    ? 'toast-duration-medium'
                    : 'toast-duration-long'
            } ${paused ? 'toast-paused' : ''}`}
          />
        </div>
      )}
    </div>
  );
}

export default function ToastContainer({
  toasts,
  onDismiss,
  position = 'bottom-left',
  showProgress = true,
  className = '',
}: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      dir="rtl"
      aria-label="إشعارات النظام"
      className={`pointer-events-none fixed z-50 flex w-[calc(100vw-2.5rem)] max-w-sm flex-col gap-2.5 ${POSITION_CLASSES[position]} ${className}`}
    >
      {toasts.map((toast) => (
        <ToastCard
          key={toast.id}
          toast={toast}
          onDismiss={onDismiss}
          showProgress={showProgress}
        />
      ))}
    </div>
  );
}
