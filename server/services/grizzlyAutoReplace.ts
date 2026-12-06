import { db, type DeferredCancelRecord, type OrderRecord } from '../db.ts';

export type SmsReplaceReason = 'banned' | 'no_code' | 'manual';

export interface SmsReplacementPolicy {
  autoReplaceEnabled: boolean;
  autoReplaceTimeoutSec: number;
  maxFreeReplacements: number;
  unlimitedReplacements: boolean;
  avoidDuplicateNumbers: boolean;
  queueEarlyCancelAutoRetry: boolean;
  instantSwapWithBackgroundCancel: boolean;
}

export const DEFAULT_SMS_REPLACEMENT_POLICY: SmsReplacementPolicy = {
  autoReplaceEnabled: false,
  autoReplaceTimeoutSec: 120,
  maxFreeReplacements: 5,
  unlimitedReplacements: true,
  avoidDuplicateNumbers: true,
  queueEarlyCancelAutoRetry: false,
  instantSwapWithBackgroundCancel: true,
};

const POLICY_SETTING_KEYS = {
  enabled: 'grizzly_auto_replace_enabled',
  timeoutSec: 'grizzly_auto_replace_timeout_sec',
  maxFree: 'grizzly_max_free_replacements',
  unlimited: 'grizzly_unlimited_replacements',
  avoidDup: 'grizzly_avoid_same_number',
  queueEarly: 'grizzly_queue_early_cancel',
  instantBgCancel: 'grizzly_instant_bg_cancel',
} as const;

export const GRIZZLY_MIN_CANCEL_WINDOW_SEC = 120;

export function normalizeReplacementPolicy(
  raw?: Partial<SmsReplacementPolicy>
): SmsReplacementPolicy {
  const timeoutRaw = Number(raw?.autoReplaceTimeoutSec ?? DEFAULT_SMS_REPLACEMENT_POLICY.autoReplaceTimeoutSec);
  const maxRaw = Number(raw?.maxFreeReplacements ?? DEFAULT_SMS_REPLACEMENT_POLICY.maxFreeReplacements);

  return {
    autoReplaceEnabled:
      raw?.autoReplaceEnabled !== undefined
        ? Boolean(raw.autoReplaceEnabled)
        : DEFAULT_SMS_REPLACEMENT_POLICY.autoReplaceEnabled,
    autoReplaceTimeoutSec: Number.isFinite(timeoutRaw)
      ? Math.min(600, Math.max(30, Math.round(timeoutRaw)))
      : DEFAULT_SMS_REPLACEMENT_POLICY.autoReplaceTimeoutSec,
    maxFreeReplacements: Number.isFinite(maxRaw)
      ? Math.min(10, Math.max(1, Math.round(maxRaw)))
      : DEFAULT_SMS_REPLACEMENT_POLICY.maxFreeReplacements,
    unlimitedReplacements:
      raw?.unlimitedReplacements !== undefined
        ? Boolean(raw.unlimitedReplacements)
        : DEFAULT_SMS_REPLACEMENT_POLICY.unlimitedReplacements,
    avoidDuplicateNumbers:
      raw?.avoidDuplicateNumbers !== undefined
        ? Boolean(raw.avoidDuplicateNumbers)
        : DEFAULT_SMS_REPLACEMENT_POLICY.avoidDuplicateNumbers,
    queueEarlyCancelAutoRetry:
      raw?.queueEarlyCancelAutoRetry !== undefined
        ? Boolean(raw.queueEarlyCancelAutoRetry)
        : DEFAULT_SMS_REPLACEMENT_POLICY.queueEarlyCancelAutoRetry,
    instantSwapWithBackgroundCancel:
      raw?.instantSwapWithBackgroundCancel !== undefined
        ? Boolean(raw.instantSwapWithBackgroundCancel)
        : DEFAULT_SMS_REPLACEMENT_POLICY.instantSwapWithBackgroundCancel,
  };
}

export function getSmsReplacementPolicy(): SmsReplacementPolicy {
  return normalizeReplacementPolicy({
    autoReplaceEnabled: db.getSetting(POLICY_SETTING_KEYS.enabled, '0') === '1',
    autoReplaceTimeoutSec: Number.parseInt(
      db.getSetting(POLICY_SETTING_KEYS.timeoutSec, String(DEFAULT_SMS_REPLACEMENT_POLICY.autoReplaceTimeoutSec)),
      10
    ),
    maxFreeReplacements: Number.parseInt(
      db.getSetting(POLICY_SETTING_KEYS.maxFree, String(DEFAULT_SMS_REPLACEMENT_POLICY.maxFreeReplacements)),
      10
    ),
    unlimitedReplacements: db.getSetting(POLICY_SETTING_KEYS.unlimited, '1') !== '0',
    avoidDuplicateNumbers: db.getSetting(POLICY_SETTING_KEYS.avoidDup, '1') !== '0',
    queueEarlyCancelAutoRetry: db.getSetting(POLICY_SETTING_KEYS.queueEarly, '0') === '1',
    instantSwapWithBackgroundCancel: db.getSetting(POLICY_SETTING_KEYS.instantBgCancel, '1') !== '0',
  });
}

export function updateSmsReplacementPolicy(
  patch: Partial<SmsReplacementPolicy>
): SmsReplacementPolicy {
  const current = getSmsReplacementPolicy();
  const next = normalizeReplacementPolicy({ ...current, ...patch });
  db.setSetting(POLICY_SETTING_KEYS.enabled, next.autoReplaceEnabled ? '1' : '0');
  db.setSetting(POLICY_SETTING_KEYS.timeoutSec, String(next.autoReplaceTimeoutSec));
  db.setSetting(POLICY_SETTING_KEYS.maxFree, String(next.maxFreeReplacements));
  db.setSetting(POLICY_SETTING_KEYS.unlimited, next.unlimitedReplacements ? '1' : '0');
  db.setSetting(POLICY_SETTING_KEYS.avoidDup, next.avoidDuplicateNumbers ? '1' : '0');
  db.setSetting(POLICY_SETTING_KEYS.queueEarly, next.queueEarlyCancelAutoRetry ? '1' : '0');
  db.setSetting(
    POLICY_SETTING_KEYS.instantBgCancel,
    next.instantSwapWithBackgroundCancel ? '1' : '0'
  );
  return next;
}

export function normalizePhoneForComparison(phone: string | null | undefined): string {
  return String(phone ?? '').replace(/[^0-9]/g, '');
}

/**
 * Validates that a booked phone number looks like a real routable E.164 mobile number
 * (8-15 digits, not empty, not repeated identical digits or obvious sequential dummy pattern).
 */
export function isValidCleanSmsPhone(phone: string | null | undefined): boolean {
  const digits = normalizePhoneForComparison(phone);
  if (digits.length < 8 || digits.length > 15) return false;
  // Reject all-identical digits (e.g. 0000000000, 1111111111) or obvious 1234567890 dummy string
  if (/^(\d)\1+$/.test(digits)) return false;
  if (digits === '123456789' || digits === '1234567890') return false;
  return true;
}

export function isPreviouslyRejectedPhone(
  candidatePhone: string,
  previousPhones: ReadonlyArray<string | null | undefined>
): boolean {
  const normalizedCandidate = normalizePhoneForComparison(candidatePhone);
  if (!normalizedCandidate) return false;
  return previousPhones.some((p) => normalizePhoneForComparison(p) === normalizedCandidate);
}

/**
 * Computes remaining seconds until a minimum cooldown (e.g., GrizzlySMS 120s free-cancel window) elapses.
 */
export function computeCooldownRemainingSeconds(
  assignedAtIso: string | null | undefined,
  cooldownSeconds: number,
  nowMs: number = Date.now()
): number {
  if (!assignedAtIso) return 0;
  const assignedMs = Date.parse(assignedAtIso);
  if (!Number.isFinite(assignedMs)) return 0;
  const elapsedSec = Math.max(0, Math.floor((nowMs - assignedMs) / 1000));
  return Math.max(0, cooldownSeconds - elapsedSec);
}

export interface AutoReplaceTriggerDecision {
  shouldRun: boolean;
  reason: 'banned' | 'no_code' | null;
  remainingSeconds: number;
  limitReached: boolean;
}

/**
 * Pure decision function determining whether an active SMS order should automatically
 * be swapped at $0 cost (either because a banned-number swap was queued during early cancel
 * or because no OTP arrived within autoReplaceTimeoutSec).
 */
export function evaluateAutoReplaceTrigger(
  order: Pick<
    OrderRecord,
    | 'api_type'
    | 'status'
    | 'sms_code'
    | 'activation_id'
    | 'replace_count'
    | 'last_number_assigned_at'
    | 'created_at'
    | 'pending_auto_replace'
    | 'auto_replace_reason'
  >,
  policy: SmsReplacementPolicy,
  nowMs: number = Date.now()
): AutoReplaceTriggerDecision {
  if (
    order.api_type !== 'sms' ||
    order.status !== 'processing' ||
    order.sms_code ||
    !order.activation_id
  ) {
    return { shouldRun: false, reason: null, remainingSeconds: 0, limitReached: false };
  }

  const usedCount = order.replace_count ?? 0;
  if (policy.unlimitedReplacements === false && usedCount >= policy.maxFreeReplacements) {
    return { shouldRun: false, reason: null, remainingSeconds: 0, limitReached: true };
  }

  const assignedIso = order.last_number_assigned_at || order.created_at;

  // Priority 1: User already clicked "Banned / Replace" during early-cancel window
  if (order.pending_auto_replace) {
    const remaining = computeCooldownRemainingSeconds(assignedIso, GRIZZLY_MIN_CANCEL_WINDOW_SEC, nowMs);
    return {
      shouldRun: remaining === 0,
      reason: order.auto_replace_reason === 'no_code' ? 'no_code' : 'banned',
      remainingSeconds: remaining,
      limitReached: false,
    };
  }

  // Priority 2: Automatic replacement when no code arrives within configured timeout
  if (!policy.autoReplaceEnabled) {
    return { shouldRun: false, reason: null, remainingSeconds: 0, limitReached: false };
  }

  const remaining = computeCooldownRemainingSeconds(assignedIso, policy.autoReplaceTimeoutSec, nowMs);
  return {
    shouldRun: remaining === 0,
    reason: remaining === 0 ? 'no_code' : null,
    remainingSeconds: remaining,
    limitReached: false,
  };
}

/**
 * Safely parses Telegram SMS callback suffixes supporting both formats:
 * - Single-segment: "chk_sms_123" / "cncl_sms_123" -> { orderId: 123 }
 * - Two-segment: "chk_sms_ACT99_123" / "cncl_sms_ACT99_123" -> { orderId: 123, activationHint: "ACT99" }
 */
export function parseSmsCallbackOrderId(rawSuffix: string): {
  orderId: number;
  activationHint?: string;
} {
  const clean = String(rawSuffix ?? '').trim();
  if (!clean) return { orderId: 0 };
  const parts = clean.split('_').filter(Boolean);
  if (parts.length === 1) {
    const id = Number.parseInt(parts[0], 10);
    return { orderId: Number.isFinite(id) ? id : 0 };
  }
  const lastPart = parts[parts.length - 1];
  const parsedLast = Number.parseInt(lastPart, 10);
  if (Number.isFinite(parsedLast) && parsedLast > 0) {
    return {
      orderId: parsedLast,
      activationHint: parts.slice(0, -1).join('_') || undefined,
    };
  }
  const firstId = Number.parseInt(parts[0], 10);
  return { orderId: Number.isFinite(firstId) ? firstId : 0 };
}

export type DeferredCancelAction = 'wait' | 'execute_cancel' | 'expire';

/**
 * Pure state-machine evaluator for a background deferred-cancel job.
 * Monitors each released number until the provider's minimum cooldown (unlock_at) elapses,
 * then triggers automatic background status=8 cancellation — or expires safely after TTL/max attempts.
 */
export function evaluateDeferredCancelJob(
  job: Pick<DeferredCancelRecord, 'status' | 'unlock_at' | 'expires_at' | 'attempts' | 'max_attempts'>,
  nowMs: number = Date.now()
): { action: DeferredCancelAction; remainingSeconds: number } {
  if (job.status !== 'pending') {
    return { action: 'wait', remainingSeconds: 0 };
  }
  const expiresMs = Date.parse(job.expires_at);
  if ((Number.isFinite(expiresMs) && nowMs >= expiresMs) || job.attempts >= job.max_attempts) {
    return { action: 'expire', remainingSeconds: 0 };
  }
  const unlockMs = Date.parse(job.unlock_at);
  if (Number.isFinite(unlockMs) && nowMs < unlockMs) {
    return {
      action: 'wait',
      remainingSeconds: Math.max(1, Math.ceil((unlockMs - nowMs) / 1000)),
    };
  }
  return { action: 'execute_cancel', remainingSeconds: 0 };
}
