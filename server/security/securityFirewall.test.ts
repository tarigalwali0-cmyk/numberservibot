import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../app.ts';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';
import { sanitizeExternalHref } from '../../src/utils/safeHref.ts';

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

test('Strict Input Validation: rejects invalid quantities, malformed links, invalid referrals, short/HTML deposit notes, and malformed provider/service codes', async () => {
  await withServer(async (baseUrl) => {
    const customer = db.getOrCreateUser(500100300, 'strict_val_user', 'مختبر التحقق');
    db.updateBalance(customer.telegram_id, 50);

    // 1. Invalid quantity on direct SMM catalog order must return 400 (never silently default to 100)
    for (const badQty of ['abc', -10, 0, 12.5]) {
      const qtyRes = await fetch(`${baseUrl}/api/providers/catalog/bulkfollows/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: customer.telegram_id,
          serviceId: 'bf_1',
          serviceName: 'Instagram Followers',
          targetLink: 'https://instagram.com/validuser',
          quantity: badQty,
          unitPrice: 1.0,
        }),
      });
      assert.equal(qtyRes.status, 400, `quantity=${String(badQty)} should be rejected with 400`);
    }

    // 2. Malformed URL / HTML tag / file: URI in targetLink must return 400
    for (const badLink of ['file:///etc/passwd', '<img src=x onerror=alert(1)>', 'https://bad url.com/test', 'a']) {
      const linkRes = await fetch(`${baseUrl}/api/providers/catalog/bulkfollows/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: customer.telegram_id,
          serviceId: 'bf_1',
          serviceName: 'Instagram Followers',
          targetLink: badLink,
          quantity: 100,
          unitPrice: 1.0,
        }),
      });
      assert.equal(linkRes.status, 400, `targetLink=${badLink} should be rejected with 400`);
    }

    // 3. Invalid referrerId format on /api/users/register returns 400
    const badRefRes = await fetch(`${baseUrl}/api/users/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'مستخدم صحيح', referrerId: 'invalid_ref_xyz' }),
    });
    assert.equal(badRefRes.status, 400);

    // 4. Short or HTML-injected receiptNote on /api/deposits returns 400; valid deposit succeeds
    const shortNoteRes = await fetch(`${baseUrl}/api/deposits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: customer.telegram_id,
        methodKey: 'kuraimi',
        amount: 10,
        currencyCode: 'USD',
        receiptNote: 'ab',
      }),
    });
    assert.equal(shortNoteRes.status, 400);

    const htmlNoteRes = await fetch(`${baseUrl}/api/deposits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: customer.telegram_id,
        methodKey: 'kuraimi',
        amount: 10,
        currencyCode: 'USD',
        receiptNote: '<script>alert(1)</script>',
      }),
    });
    assert.equal(htmlNoteRes.status, 400);

    const validDepositRes = await fetch(`${baseUrl}/api/deposits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: customer.telegram_id,
        methodKey: 'kuraimi',
        amount: 10,
        currencyCode: 'USD',
        receiptNote: 'رقم الإشعار 994411 - تم التحويل',
      }),
    });
    assert.equal(validDepositRes.status, 201);

    // 5. Malformed service code in /api/providers/catalog/:providerId/countries returns 400
    const badCodeRes = await fetch(
      `${baseUrl}/api/providers/catalog/grizzlysms/countries?service=${encodeURIComponent('<bad code>')}`
    );
    assert.equal(badCodeRes.status, 400);
  });
});

test('Audit Remediations: secret redaction, session epoch rotation, unlisted price spoofing, check-sms IDOR, backup sanitization, safe hrefs, and webhook replay dedup', async () => {
  await withServer(async (baseUrl) => {
    const prevEnvPass = process.env.ADMIN_PASSCODE;
    delete process.env.ADMIN_PASSCODE;
    db.setSetting('admin_passcode_hash', '');
    db.setSetting('herosms_api_key', 'hero_secret_test_key_123456');
    db.setSetting('jap_api_key', 'jap_secret_test_key_987654');
    const workspaceBefore = db.exportWorkspaceConfig();

    try {
      // 1. Sensitive settings must NEVER be exposed via GET /api/bootstrap or db.getAllSettings()
      const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
      assert.equal(bootRes.status, 200);
      const bootJson = (await bootRes.json()) as { settings: Record<string, string> };
      assert.equal(bootJson.settings.herosms_api_key, undefined);
      assert.equal(bootJson.settings.jap_api_key, undefined);
      assert.equal(bootJson.settings.admin_passcode_hash, undefined);
      assert.equal(bootJson.settings.admin_session_epoch, undefined);

      // 2. Changing admin passcode invalidates ALL previously issued tokens immediately
      const claimRes = await fetch(`${baseUrl}/api/admin/auth/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'FirstStrong#2026' }),
      });
      assert.equal(claimRes.status, 201);
      const { token: staleToken } = (await claimRes.json()) as { token: string };

      const secondLoginRes = await fetch(`${baseUrl}/api/admin/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'FirstStrong#2026' }),
      });
      assert.equal(secondLoginRes.status, 200);
      const { token: activeToken } = (await secondLoginRes.json()) as { token: string };

      const changeRes = await fetch(`${baseUrl}/api/admin/auth/change-passcode`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${activeToken}`,
        },
        body: JSON.stringify({
          currentPasscode: 'FirstStrong#2026',
          newPasscode: 'RotatedStrong#2027',
        }),
      });
      assert.equal(changeRes.status, 200);
      const { token: freshToken } = (await changeRes.json()) as { token: string };
      assert.ok(freshToken);

      // Both previous tokens must now fail with 401
      const staleCheck = await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${staleToken}` },
      });
      assert.equal(staleCheck.status, 401);

      const oldActiveCheck = await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${activeToken}` },
      });
      assert.equal(oldActiveCheck.status, 401);

      const freshCheck = await fetch(`${baseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${freshToken}` },
      });
      assert.equal(freshCheck.status, 200);

      // 3. Unlisted catalog service + spoofed low unitPrice is rejected with 404 (no balance deducted)
      const customerA = db.getOrCreateUser(500100401, 'audit_cust_a', 'عميل التدقيق أ');
      const customerB = db.getOrCreateUser(500100402, 'audit_cust_b', 'عميل التدقيق ب');
      db.updateBalance(customerA.telegram_id, 50);
      const balBeforeSpoof = db.getUser(customerA.telegram_id)!.balance;

      const spoofRes = await fetch(`${baseUrl}/api/providers/catalog/bulkfollows/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: customerA.telegram_id,
          serviceId: 'spoofed_999999',
          serviceName: 'Spoofed Service',
          targetLink: 'https://instagram.com/validprofile',
          quantity: 100,
          unitPrice: 0.00001,
        }),
      });
      assert.equal(spoofRes.status, 404);
      assert.equal(db.getUser(customerA.telegram_id)!.balance, balBeforeSpoof);

      // 4. IDOR on POST /api/orders/:id/check-sms requires matching userId for non-admin callers
      const smsOrderRes = await fetch(`${baseUrl}/api/providers/catalog/grizzlysms/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: customerA.telegram_id,
          serviceId: 'wa',
          serviceName: 'WhatsApp',
          countryId: '187',
          countryName: 'USA',
          unitPrice: 1,
        }),
      });
      assert.equal(smsOrderRes.status, 201);
      const { order: smsOrder } = (await smsOrderRes.json()) as { order: { id: number } };

      const missingUserCheck = await fetch(`${baseUrl}/api/orders/${smsOrder.id}/check-sms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(missingUserCheck.status, 403);

      const wrongUserCheck = await fetch(`${baseUrl}/api/orders/${smsOrder.id}/check-sms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: customerB.telegram_id }),
      });
      assert.equal(wrongUserCheck.status, 403);

      const ownerCheck = await fetch(`${baseUrl}/api/orders/${smsOrder.id}/check-sms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: customerA.telegram_id }),
      });
      assert.equal(ownerCheck.status, 200);

      // 5. Backup import strips dangerous javascript: URLs and refuses sensitive setting overrides
      const backupRes = await fetch(`${baseUrl}/api/admin/backup/import`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken}`,
        },
        body: JSON.stringify({
          categories: workspaceBefore.categories,
          services: workspaceBefore.services,
          botButtons: [
            {
              label: 'Evil JS Link',
              target_type: 'url',
              target_value: 'javascript:alert(document.domain)',
              row_width: 'full',
              is_active: true,
            },
            {
              label: 'Valid Link',
              target_type: 'url',
              target_value: 'https://t.me/example_support',
              row_width: 'full',
              is_active: true,
            },
          ],
          requiredChannels: [
            { channel_id: '@bad', title: 'Bad', invite_link: 'data:text/html,<script>1</script>' },
            { channel_id: '@good', title: 'Good', invite_link: 'https://t.me/good_channel' },
          ],
          settings: {
            herosms_api_key: 'overwritten_by_backup',
            admin_passcode_hash: 'overwritten_hash',
            welcome_text: 'أهلاً بكم',
          },
        }),
      });
      assert.equal(backupRes.status, 200);

      const importedButtons = db.getBotButtons(true);
      assert.ok(
        importedButtons.every((b) => b.target_value !== 'javascript:alert(document.domain)'),
        'javascript: URL button must be stripped during backup import'
      );
      assert.ok(
        db.getRequiredChannels().every((c) => !c.invite_link.startsWith('data:')),
        'data: invite link must be stripped during backup import'
      );
      assert.equal(db.getSetting('herosms_api_key'), 'hero_secret_test_key_123456');

      // SanitizeExternalHref direct verification
      assert.equal(sanitizeExternalHref('javascript:alert(1)'), null);
      assert.equal(sanitizeExternalHref('data:text/html,hi'), null);
      assert.equal(sanitizeExternalHref('https://t.me/channel'), 'https://t.me/channel');

      // 6. Telegram webhook rejects invalid payload structure (400) and deduplicates replayed update_id
      const prevWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
      process.env.TELEGRAM_WEBHOOK_SECRET = 'tg_audit_secret_789';
      try {
        const badShapeRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-telegram-bot-api-secret-token': 'tg_audit_secret_789',
          },
          body: JSON.stringify([{ update_id: 1 }]),
        });
        assert.equal(badShapeRes.status, 400);

        const firstUpdate = await fetch(`${baseUrl}/api/telegram/webhook`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-telegram-bot-api-secret-token': 'tg_audit_secret_789',
          },
          body: JSON.stringify({ update_id: 987654 }),
        });
        assert.equal(firstUpdate.status, 200);
        const firstBody = (await firstUpdate.json()) as { ok: boolean; deduplicated?: boolean };
        assert.equal(firstBody.ok, true);
        assert.equal(firstBody.deduplicated, undefined);

        const replayUpdate = await fetch(`${baseUrl}/api/telegram/webhook`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-telegram-bot-api-secret-token': 'tg_audit_secret_789',
          },
          body: JSON.stringify({ update_id: 987654 }),
        });
        assert.equal(replayUpdate.status, 200);
        const replayBody = (await replayUpdate.json()) as { ok: boolean; deduplicated?: boolean };
        assert.equal(replayBody.ok, true);
        assert.equal(replayBody.deduplicated, true);
      } finally {
        if (prevWebhookSecret !== undefined) process.env.TELEGRAM_WEBHOOK_SECRET = prevWebhookSecret;
        else delete process.env.TELEGRAM_WEBHOOK_SECRET;
      }
    } finally {
      db.importWorkspaceConfig(workspaceBefore);
      db.setSetting('herosms_api_key', '');
      db.setSetting('jap_api_key', '');
      db.setSetting('admin_passcode_hash', '');
      if (prevEnvPass !== undefined) process.env.ADMIN_PASSCODE = prevEnvPass;
      else delete process.env.ADMIN_PASSCODE;
    }
  });
});

test('Maintenance Mode API: admin toggles maintenance_mode via /api/admin/settings and non-admin purchases/deposits return 503 until disabled', async () => {
  await withServer(async (baseUrl) => {
    const prevEnvPass = process.env.ADMIN_PASSCODE;
    const prevMaintMode = db.getSetting('maintenance_mode', '0');
    const prevMaintText = db.getSetting('maintenance_text', '');
    process.env.ADMIN_PASSCODE = 'MaintAdmin#2026';

    try {
      const customer = db.getOrCreateUser(500100350, 'maint_api_user', 'عميل المتجر');
      db.updateBalance(customer.telegram_id, 25);

      const loginRes = await fetch(`${baseUrl}/api/admin/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: 'MaintAdmin#2026' }),
      });
      assert.equal(loginRes.status, 200);
      const { token } = (await loginRes.json()) as { token: string };

      const enableRes = await fetch(`${baseUrl}/api/admin/settings`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          maintenance_mode: '1',
          maintenance_text: 'نعمل على تحديث السيرفرات وسوف تعود الخدمة بأقرب وقت.',
        }),
      });
      assert.equal(enableRes.status, 200);
      const enableJson = (await enableRes.json()) as { settings: Record<string, string> };
      assert.equal(enableJson.settings.maintenance_mode, '1');

      const bootRes = await fetch(`${baseUrl}/api/bootstrap`);
      const bootJson = (await bootRes.json()) as { settings: Record<string, string> };
      assert.equal(bootJson.settings.maintenance_mode, '1');
      assert.equal(
        bootJson.settings.maintenance_text,
        'نعمل على تحديث السيرفرات وسوف تعود الخدمة بأقرب وقت.'
      );

      // Non-admin order & deposit requests must be blocked with 503 during maintenance
      const orderBlocked = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: customer.telegram_id,
          serviceId: 1,
          targetLink: 'https://instagram.com/maint_test',
          quantity: 100,
        }),
      });
      assert.equal(orderBlocked.status, 503);
      const orderBlockedJson = (await orderBlocked.json()) as { maintenanceMode?: boolean; error?: string };
      assert.equal(orderBlockedJson.maintenanceMode, true);
      assert.match(String(orderBlockedJson.error), /تعود الخدمة بأقرب وقت/);

      const depBlocked = await fetch(`${baseUrl}/api/deposits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: customer.telegram_id,
          methodKey: 'kuraimi',
          amount: 10,
          currencyCode: 'USD',
          receiptNote: 'حوالة اختبار الصيانة 112233',
        }),
      });
      assert.equal(depBlocked.status, 503);

      // Admin turns maintenance OFF
      const disableRes = await fetch(`${baseUrl}/api/admin/settings`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ maintenance_mode: '0' }),
      });
      assert.equal(disableRes.status, 200);

      const depAllowed = await fetch(`${baseUrl}/api/deposits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: customer.telegram_id,
          methodKey: 'kuraimi',
          amount: 10,
          currencyCode: 'USD',
          receiptNote: 'حوالة بعد انتهاء الصيانة 445566',
        }),
      });
      assert.equal(depAllowed.status, 201);
    } finally {
      db.setSetting('maintenance_mode', prevMaintMode);
      if (prevMaintText) db.setSetting('maintenance_text', prevMaintText);
      if (prevEnvPass !== undefined) process.env.ADMIN_PASSCODE = prevEnvPass;
      else delete process.env.ADMIN_PASSCODE;
    }
  });
});




