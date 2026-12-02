import type { ReactNode } from 'react';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

export type ToastPosition =
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right'
  | 'top-center'
  | 'bottom-center';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  title?: string;
  /** Auto-dismiss duration in milliseconds. Set to 0 to persist until manually dismissed. */
  duration?: number;
  dismissible?: boolean;
  /** Custom icon node to override the default semantic icon. */
  icon?: ReactNode;
  /** Optional interactive action button rendered inside the toast. */
  action?: ToastAction;
}

export interface ToastItem {
  id: string;
  message: string;
  type: ToastType;
  title: string;
  duration: number;
  dismissible: boolean;
  icon?: ReactNode;
  action?: ToastAction;
  createdAt: number;
}

export type NotifyFn = (
  message: string,
  typeOrOptions?: ToastType | (ToastOptions & { type?: ToastType }),
  options?: ToastOptions
) => string;

export const MAX_VISIBLE_TOASTS = 5;

const DEFAULT_TITLES: Record<ToastType, string> = {
  success: 'تمت العملية بنجاح',
  error: 'حدث خطأ',
  info: 'معلومة',
  warning: 'تنبيه هام',
};

const DEFAULT_DURATIONS: Record<ToastType, number> = {
  success: 4000,
  info: 4500,
  warning: 5500,
  error: 6000,
};

export function getDefaultToastTitle(type: ToastType): string {
  return DEFAULT_TITLES[type];
}

export function getDefaultToastDuration(type: ToastType): number {
  return DEFAULT_DURATIONS[type];
}

export function createToastItem(
  id: string,
  message: string,
  typeOrOptions?: ToastType | (ToastOptions & { type?: ToastType }),
  options?: ToastOptions,
  now = Date.now()
): ToastItem {
  let type: ToastType = 'success';
  let resolvedOptions: ToastOptions = {};

  if (typeof typeOrOptions === 'string') {
    type = typeOrOptions;
    resolvedOptions = options ?? {};
  } else if (typeOrOptions && typeof typeOrOptions === 'object') {
    type = typeOrOptions.type ?? 'info';
    resolvedOptions = typeOrOptions;
  }

  const trimmedTitle = resolvedOptions.title?.trim();
  const duration =
    typeof resolvedOptions.duration === 'number' && Number.isFinite(resolvedOptions.duration) && resolvedOptions.duration >= 0
      ? resolvedOptions.duration
      : getDefaultToastDuration(type);

  return {
    id,
    message: message.trim(),
    type,
    title: trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : getDefaultToastTitle(type),
    duration,
    dismissible: resolvedOptions.dismissible ?? true,
    icon: resolvedOptions.icon,
    action: resolvedOptions.action,
    createdAt: now,
  };
}

/**
 * Adds a toast to the queue. Replaces any existing active toast with the exact same
 * type + message to avoid spam stacks, and caps total visible toasts at `maxVisible`.
 */
export function enqueueToast(
  queue: ToastItem[],
  item: ToastItem,
  maxVisible = MAX_VISIBLE_TOASTS
): ToastItem[] {
  const deduped = queue.filter((t) => !(t.type === item.type && t.message === item.message));
  const next = [...deduped, item];
  if (next.length <= maxVisible) return next;
  return next.slice(next.length - maxVisible);
}

export function dismissToast(queue: ToastItem[], id: string): ToastItem[] {
  return queue.filter((t) => t.id !== id);
}
