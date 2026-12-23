export interface ProviderFetchOptions extends RequestInit {
  /** Total timeout in milliseconds for each attempt. Defaults to 15000ms. */
  timeoutMs?: number;
  /** Number of additional retries on transient failures. Set to 0 for non-idempotent purchases. */
  retries?: number;
  /** Base delay in ms for exponential backoff between attempts. Defaults to 250ms. */
  baseDelayMs?: number;
  /** Optional injected fetch implementation (useful for unit tests). */
  fetchImpl?: typeof fetch;
  /** Optional injected sleep implementation (useful for unit tests). */
  sleepImpl?: (ms: number) => Promise<void>;
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export function isTransientHttpStatus(status: number): boolean {
  return TRANSIENT_HTTP_STATUSES.has(status);
}

export function isTransientNetworkError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  const message = 'message' in err ? String((err as { message?: unknown }).message) : '';
  if (name === 'TimeoutError' || name === 'AbortError') return true;
  if (name === 'TypeError' && /fetch|network|socket|terminated|reset/i.test(message)) return true;
  return /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|network|socket hang up/i.test(
    message
  );
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number.parseFloat(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(5000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.min(5000, Math.max(0, dateMs - Date.now()));
  }
  return null;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Resilient fetch wrapper for external SMS/SMM providers.
 * Applies per-attempt timeouts and bounded exponential backoff retries ONLY
 * when `retries > 0` (use `retries: 0` for non-idempotent purchase calls).
 */
export async function providerFetch(
  input: string | URL,
  options: ProviderFetchOptions = {}
): Promise<Response> {
  const {
    timeoutMs = 15000,
    retries = 2,
    baseDelayMs = 250,
    fetchImpl = fetch,
    sleepImpl = defaultSleep,
    signal: callerSignal,
    ...requestInit
  } = options;

  const maxAttempts = Math.max(1, Math.floor(retries) + 1);
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const attemptSignal = callerSignal ?? AbortSignal.timeout(timeoutMs);
    try {
      const res = await fetchImpl(input, {
        ...requestInit,
        signal: attemptSignal,
      });

      if (attempt < maxAttempts - 1 && isTransientHttpStatus(res.status)) {
        const retryAfter = parseRetryAfterMs(res.headers.get('retry-after'));
        const expDelay = baseDelayMs * Math.pow(2, attempt);
        const delayMs = retryAfter !== null ? retryAfter : Math.min(3000, expDelay);
        // Cancel unread body to free connection sockets cleanly before retrying
        try {
          await res.body?.cancel();
        } catch {
          // ignore stream cancel errors
        }
        await sleepImpl(delayMs);
        continue;
      }

      return res;
    } catch (err) {
      lastError = err;
      const canRetry = attempt < maxAttempts - 1 && !callerSignal?.aborted && isTransientNetworkError(err);
      if (!canRetry) {
        throw err;
      }
      const delayMs = Math.min(3000, baseDelayMs * Math.pow(2, attempt));
      await sleepImpl(delayMs);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Provider network request failed.');
}
