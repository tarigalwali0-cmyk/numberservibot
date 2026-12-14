export interface SmmTrackingInput {
  quantity: number;
  startCount?: string | number | null;
  remains?: string | number | null;
  providerStatus?: string | null;
  fallbackOrderStatus?: 'pending' | 'processing' | 'completed' | 'cancelled';
}

export interface SmmTrackingSummary {
  quantity: number;
  startCountNum: number | null;
  startCountText: string;
  remainsCount: number | null;
  remainsText: string;
  deliveredCount: number | null;
  currentCount: number | null;
  progressPct: number;
  providerStatusRaw: string;
  statusLabelAr: string;
  mappedOrderStatus?: 'pending' | 'processing' | 'completed' | 'cancelled';
}

function parseNonNegativeInt(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).replace(/,/g, '').trim();
  if (!cleaned) return null;
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed);
}

export function mapProviderStatusToArabic(
  providerStatus?: string | null,
  fallbackOrderStatus?: 'pending' | 'processing' | 'completed' | 'cancelled'
): {
  statusLabelAr: string;
  mappedOrderStatus?: 'pending' | 'processing' | 'completed' | 'cancelled';
} {
  const normalized = String(providerStatus ?? '').trim().toLowerCase();
  if (normalized.includes('complete')) {
    return { statusLabelAr: 'مكتمل بالكامل', mappedOrderStatus: 'completed' };
  }
  if (normalized.includes('partial')) {
    return { statusLabelAr: 'مكتمل جزئياً', mappedOrderStatus: 'completed' };
  }
  if (normalized.includes('cancel') || normalized.includes('refund') || normalized.includes('fail')) {
    return { statusLabelAr: 'ملغي ومسترد', mappedOrderStatus: 'cancelled' };
  }
  if (normalized.includes('progress') || normalized.includes('processing')) {
    return { statusLabelAr: 'جاري التنفيذ', mappedOrderStatus: 'processing' };
  }
  if (normalized.includes('pending') || normalized.includes('queue')) {
    return { statusLabelAr: 'قيد الانتظار', mappedOrderStatus: 'pending' };
  }

  switch (fallbackOrderStatus) {
    case 'completed':
      return { statusLabelAr: 'مكتمل', mappedOrderStatus: 'completed' };
    case 'cancelled':
      return { statusLabelAr: 'ملغي ومسترد', mappedOrderStatus: 'cancelled' };
    case 'pending':
      return { statusLabelAr: 'قيد الانتظار', mappedOrderStatus: 'pending' };
    default:
      return { statusLabelAr: 'قيد التنفيذ', mappedOrderStatus: 'processing' };
  }
}

export function computeSmmTrackingSummary(input: SmmTrackingInput): SmmTrackingSummary {
  const quantity = Math.max(0, Math.round(Number(input.quantity) || 0));
  const startCountNum = parseNonNegativeInt(input.startCount);
  const parsedRemains = parseNonNegativeInt(input.remains);
  const providerStatusRaw = String(input.providerStatus ?? '').trim();
  const { statusLabelAr, mappedOrderStatus } = mapProviderStatusToArabic(
    providerStatusRaw,
    input.fallbackOrderStatus
  );

  let remainsCount: number | null = parsedRemains;
  if (
    remainsCount === null &&
    (providerStatusRaw.toLowerCase().includes('complete') ||
      (providerStatusRaw === '' && input.fallbackOrderStatus === 'completed'))
  ) {
    remainsCount = 0;
  }

  let deliveredCount: number | null = null;
  let progressPct = 0;

  if (remainsCount !== null && quantity > 0) {
    const boundedRemains = Math.max(0, Math.min(quantity, remainsCount));
    remainsCount = boundedRemains;
    deliveredCount = Math.max(0, quantity - boundedRemains);
    progressPct = Math.min(100, Math.max(0, Math.round((deliveredCount / quantity) * 100)));
  } else if (mappedOrderStatus === 'completed' && quantity > 0) {
    remainsCount = 0;
    deliveredCount = quantity;
    progressPct = 100;
  }

  const currentCount =
    startCountNum !== null && deliveredCount !== null ? startCountNum + deliveredCount : null;

  return {
    quantity,
    startCountNum,
    startCountText: startCountNum !== null ? startCountNum.toLocaleString('en-US') : '-',
    remainsCount,
    remainsText: remainsCount !== null ? remainsCount.toLocaleString('en-US') : '-',
    deliveredCount,
    currentCount,
    progressPct,
    providerStatusRaw: providerStatusRaw || statusLabelAr,
    statusLabelAr,
    mappedOrderStatus,
  };
}

export function buildTelegramProgressBar(progressPct: number, segments = 10): string {
  const clamped = Math.min(100, Math.max(0, Math.round(progressPct)));
  const filled = Math.round((clamped / 100) * segments);
  const empty = Math.max(0, segments - filled);
  return `${'🟩'.repeat(filled)}${'⬜'.repeat(empty)} ${clamped}%`;
}
