import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../app.ts';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('Security Firewall: unauthenticated callers are blocked from admin & SMS config routes and hidden from admin data', async () => {
  await withServer(async (baseUrl) => {
    for (const [method, endpoint] of [
      ['GET', '/api/admin/overview'],
      ['POST', '/api/admin/database/save'],
      ['POST', '/api/admin/users/500100200/balance'],
      ['GET', '/api/sms-config/mappings'],
    ] as const) {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify({ amount: 999 }) } : {}),
      });
      assert.equal(res.status, 401, `expected 401 on ${method} ${endpoint}`);
      const payload = (await res.json()) as { requiresAdminAuth?: boolean };
      assert.equal(payload.requiresAdminAuth, true);
    }

    // Public bootstrap never exposes ADMIN_ID in visible users or grants admin privileges
    const bootRes = await fetch(`${baseUrl}/api/bootstrap?userId=${ADMIN_ID}`);
    assert.equal(bootRes.status, 200);
    const bootData = (await bootRes.json()) as {
      isAdmin: boolean;
      currentUser: { telegram_id: number };
      users: Array<{ telegram_id: number }>;
    };
    assert.equal(bootData.isAdmin, false);
    assert.notEqual(bootData.currentUser.telegram_id, ADMIN_ID);
    assert.ok(bootData.users.every((u) => u.telegram_id !== ADMIN_ID));
  });
});

test('Admin Auth: atomic first-run passcode claim, login, logout revocation, and env override', async () => {
  await withServer(async (baseUrl) => {
    const prevEnvPass = process.env.ADMIN_PASSCODE;
    delete process.env.ADMIN_PASSCODE;
    db.setSetting('admin_passcode_hash', '');

    try {
      // Weak passcode rejected
      const weakRes = await fetch(`${baseUrl}/api/admin/auth/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: '123' }),
      });
      assert.equal(weakRes.status, 400);

      // First valid claim succeeds once
      const claimRes = await fetch(`${baseUrl}/api/admin/auth/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'VaultPass#2026' }),
      });
      assert.equal(claimRes.status, 201);
      const claimData = (await claimRes.json()) as { ok: boolean; token: string };
      assert.equal(claimData.ok, true);
      assert.ok(claimData.token.length > 20);

      // Second claim attempt is blocked atomically with 409
      const secondClaim = await fetch(`${baseUrl}/api/admin/auth/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'HijackAttempt#99' }),
      });
      assert.equal(secondClaim.status, 409);

      // Wrong login rejected
      const badLogin = await fetch(`${baseUrl}/api/admin/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'WrongPasscode' }),
      });
      assert.equal(badLogin.status, 401);

      // Valid login returns working Bearer token
      const loginRes = await fetch(`${baseUrl}/api/admin/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'VaultPass#2026' }),
      });
      assert.equal(loginRes.status, 200);
      const loginData = (await loginRes.json()) as { token: string };

      const adminRes = await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${loginData.token}` },
      });
      assert.equal(adminRes.status, 200);

      // Logout revokes token immediately
      const logoutRes = await fetch(`${baseUrl}/api/admin/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${loginData.token}` },
      });
      assert.equal(logoutRes.status, 200);

      const afterLogoutRes = await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${loginData.token}` },
      });
      assert.equal(afterLogoutRes.status, 401);

      // Env ADMIN_PASSCODE overrides claim & validates cleanly
      process.env.ADMIN_PASSCODE = 'EnvMasterSecret!42';
      const envClaimRes = await fetch(`${baseUrl}/api/admin/auth/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'AnotherPass' }),
      });
      assert.equal(envClaimRes.status, 409);

      const envLoginRes = await fetch(`${baseUrl}/api/admin/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'EnvMasterSecret!42' }),
      });
      assert.equal(envLoginRes.status, 200);
    } finally {
      if (prevEnvPass !== undefined) process.env.ADMIN_PASSCODE = prevEnvPass;
      else delete process.env.ADMIN_PASSCODE;
    }
  });
});

test('Security Firewall: headers, cross-origin guard, prototype-pollution sanitizer, null-byte block, and rate limiter', async () => {
  await withServer(async (baseUrl) => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((healthRes.headers.get('content-security-policy') || '').includes("object-src 'none'"));

    // Cross-origin mutating request rejected
    const corsBlockRes = await fetch(`${baseUrl}/api/users/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example',
      },
      body: JSON.stringify({ firstName: 'Attacker' }),
    });
    assert.equal(corsBlockRes.status, 403);

    // Null byte rejected with 400
    const nullByteRes = await fetch(`${baseUrl}/api/users/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Bad\u0000Name' }),
    });
    assert.equal(nullByteRes.status, 400);

    // Prototype pollution payload is stripped without polluting Object.prototype
    const protoPayload = '{"firstName":"CleanUser","__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}';
    const protoRes = await fetch(`${baseUrl}/api/users/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: protoPayload,
    });
    assert.equal(protoRes.status, 201);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    // Auth rate limiter returns 429 + Retry-After when burst exceeds 15 attempts
    let saw429 = false;
    for (let i = 0; i < 18; i++) {
      const attempt = await fetch(`${baseUrl}/api/admin/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-enforce-rate-limit': '1',
        },
        body: JSON.stringify({ passcode: `bad-${i}` }),
      });
      if (attempt.status === 429) {
        saw429 = true;
        assert.ok(attempt.headers.get('retry-after'));
        break;
      }
    }
    assert.equal(saw429, true, 'expected 429 rate-limit response on repeated login attempts');
  });
});

test('Anti-Tampering & IDOR: server-authoritative pricing, unsafe link rejection, order ownership, and Telegram webhook secret', async () => {
  await withServer(async (baseUrl) => {
    const customerA = db.getOrCreateUser(500100200, 'customer_a', 'العميل أ');
    const customerB = db.getOrCreateUser(500100201, 'customer_b', 'العميل ب');
    db.updateBalance(customerA.telegram_id, 50);
    const balBefore = db.getUser(customerA.telegram_id)!.balance;

    // 1. Price tampering on direct catalog order must be ignored by server
    const tamperRes = await fetch(`${baseUrl}/api/providers/catalog/grizzlysms/order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: customerA.telegram_id,
        serviceId: 'wa',
        serviceName: 'WhatsApp',
        countryId: '187',
        countryName: 'USA',
        unitPrice: 0.01, // Tampered low price
      }),
    });
    assert.equal(tamperRes.status, 201);
    const tamperData = (await tamperRes.json()) as {
      order: { id: number; cost: number };
      remainingBalance: number;
    };
    assert.ok(tamperData.order.cost > 0.05, `expected authoritative cost > 0.05, got ${tamperData.order.cost}`);
    assert.equal(
      Number((balBefore - tamperData.order.cost).toFixed(2)),
      Number(tamperData.remainingBalance.toFixed(2))
    );

    // 2. Customer B cannot access or cancel Customer A's order (IDOR blocked)
    const idorCancel = await fetch(`${baseUrl}/api/orders/${tamperData.order.id}/cancel-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: customerB.telegram_id }),
    });
    assert.equal(idorCancel.status, 403);

    // Unauthenticated customer cannot place an order charging ADMIN_ID
    const adminChargeRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: ADMIN_ID, serviceId: 1, quantity: 1 }),
    });
    assert.equal(adminChargeRes.status, 401);

    // 3. Unsafe javascript: link rejected in order targetLink (on SMM/manual order & direct SMM catalog order)
    const smmOrManualService = db
      .getActiveServices()
      .find((s) => s.api_type === 'smm' || s.api_type === 'manual');
    assert.ok(smmOrManualService, 'expected an active SMM or manual service');
    const xssOrderRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: customerA.telegram_id,
        serviceId: smmOrManualService.id,
        targetLink: 'javascript:alert(document.cookie)',
        quantity: smmOrManualService.min_amount,
      }),
    });
    assert.equal(xssOrderRes.status, 400);

    const xssCatalogRes = await fetch(`${baseUrl}/api/providers/catalog/bulkfollows/order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: customerA.telegram_id,
        serviceId: 'bf_1',
        serviceName: 'Instagram Followers',
        targetLink: 'javascript:alert(1)',
        quantity: 100,
        unitPrice: 1.0,
      }),
    });
    assert.equal(xssCatalogRes.status, 400);

    // 4. Telegram webhook secret verification
    const prevWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg_secret_token_xyz';
    try {
      const badWebhook = await fetch(`${baseUrl}/api/telegram/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-telegram-bot-api-secret-token': 'wrong-secret',
        },
        body: JSON.stringify({ update_id: 1 }),
      });
      assert.equal(badWebhook.status, 403);

      const goodWebhook = await fetch(`${baseUrl}/api/telegram/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-telegram-bot-api-secret-token': 'tg_secret_token_xyz',
        },
        body: JSON.stringify({ update_id: 1 }),
      });
      assert.equal(goodWebhook.status, 200);
    } finally {
      if (prevWebhookSecret !== undefined) process.env.TELEGRAM_WEBHOOK_SECRET = prevWebhookSecret;
      else delete process.env.TELEGRAM_WEBHOOK_SECRET;
    }
  });
});
