import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isTransientHttpStatus,
  isTransientNetworkError,
  providerFetch,
} from './providerFetch.ts';

test('isTransientHttpStatus identifies retryable statuses accurately', () => {
  assert.equal(isTransientHttpStatus(429), true);
  assert.equal(isTransientHttpStatus(500), true);
  assert.equal(isTransientHttpStatus(502), true);
  assert.equal(isTransientHttpStatus(503), true);
  assert.equal(isTransientHttpStatus(504), true);
  assert.equal(isTransientHttpStatus(408), true);

  assert.equal(isTransientHttpStatus(200), false);
  assert.equal(isTransientHttpStatus(400), false);
  assert.equal(isTransientHttpStatus(401), false);
  assert.equal(isTransientHttpStatus(403), false);
  assert.equal(isTransientHttpStatus(404), false);
});

test('isTransientNetworkError detects timeouts and connection resets', () => {
  const timeoutErr = new Error('The operation timed out');
  timeoutErr.name = 'TimeoutError';
  assert.equal(isTransientNetworkError(timeoutErr), true);

  assert.equal(isTransientNetworkError(new Error('socket hang up')), true);
  assert.equal(isTransientNetworkError(new Error('read ECONNRESET')), true);
  assert.equal(isTransientNetworkError(new TypeError('fetch failed')), true);
  assert.equal(isTransientNetworkError(new Error('Invalid API key')), false);
});

test('providerFetch retries on 503 and succeeds on subsequent attempt', async () => {
  let calls = 0;
  const delays: number[] = [];

  const res = await providerFetch('https://provider.example/api', {
    retries: 2,
    baseDelayMs: 100,
    sleepImpl: async (ms) => {
      delays.push(ms);
    },
    fetchImpl: async () => {
      calls += 1;
      if (calls < 3) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response('ACCESS_BALANCE:12.50', { status: 200 });
    },
  });

  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);
  assert.equal(await res.text(), 'ACCESS_BALANCE:12.50');
});

test('providerFetch honors Retry-After header on 429', async () => {
  let calls = 0;
  const delays: number[] = [];

  const res = await providerFetch('https://provider.example/api', {
    retries: 1,
    baseDelayMs: 100,
    sleepImpl: async (ms) => {
      delays.push(ms);
    },
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('Too Many Requests', {
          status: 429,
          headers: { 'Retry-After': '1' },
        });
      }
      return new Response('OK', { status: 200 });
    },
  });

  assert.equal(calls, 2);
  assert.deepEqual(delays, [1000]);
  assert.equal(res.status, 200);
});

test('providerFetch does not retry non-retryable 401 or when retries is 0', async () => {
  let authCalls = 0;
  const authRes = await providerFetch('https://provider.example/api', {
    retries: 2,
    sleepImpl: async () => {},
    fetchImpl: async () => {
      authCalls += 1;
      return new Response('Unauthorized', { status: 401 });
    },
  });
  assert.equal(authCalls, 1);
  assert.equal(authRes.status, 401);

  let purchaseCalls = 0;
  await assert.rejects(
    providerFetch('https://provider.example/buy', {
      retries: 0,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        purchaseCalls += 1;
        const err = new Error('timed out');
        err.name = 'TimeoutError';
        throw err;
      },
    })
  );
  assert.equal(purchaseCalls, 1);
});
