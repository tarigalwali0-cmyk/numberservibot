import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../app.ts';
import { ADMIN_ID } from '../config.ts';
import { db } from '../db.ts';
import { PROVIDER_REGISTRY } from './providerRegistry.ts';

async function withServer(
  fn: (baseUrl: string, adminHeaders: Record<string, string>) => Promise<void>
): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const statusRes = await fetch(`${baseUrl}/api/admin/auth/status`);
  const status = (await statusRes.json()) as { adminClaimed: boolean };
  const passcode = 'CatalogTestPass#2026';
  const authRes = await fetch(
    `${baseUrl}${status.adminClaimed ? '/api/admin/auth/login' : '/api/admin/auth/claim'}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    }
  );
  const authData = (await authRes.json()) as { ok: boolean; token?: string };
  assert.equal(authData.ok, true);
  assert.ok(authData.token);

  try {
    await fn(baseUrl, {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${authData.token}`,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('GET /api/providers/catalog-all merges all 9 providers with filters and fallback previews', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/providers/catalog-all?limit=50`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      ok: boolean;
      providers: Array<{ providerId: string; totalServices: number; ok: boolean }>;
      total: number;
      smsTotal: number;
      smmTotal: number;
      items: Array<{ providerId: string; categoryType: string }>;
    };
    assert.equal(data.ok, true);
    assert.equal(data.providers.length, PROVIDER_REGISTRY.length);
    assert.ok(data.total >= 50, `expected combined catalog total >= 50, got ${data.total}`);
    assert.ok(data.smsTotal > 0, 'expected SMS catalog items across SMS providers');
    assert.ok(data.smmTotal > 0, 'expected SMM catalog items across SMM providers');

    for (const p of data.providers) {
      assert.ok(p.totalServices > 0, `expected ${p.providerId} to provide browseable services`);
    }

    const smmFilteredRes = await fetch(`${baseUrl}/api/providers/catalog-all?provider=peakerr&type=smm&limit=20`);
    assert.equal(smmFilteredRes.status, 200);
    const smmFiltered = (await smmFilteredRes.json()) as {
      filteredTotal: number;
      items: Array<{ providerId: string; categoryType: string }>;
    };
    assert.ok(smmFiltered.filteredTotal > 0);
    assert.ok(smmFiltered.items.every((it) => it.providerId === 'peakerr' && it.categoryType === 'smm'));
  });
});

test('Admin catalog test-service supports SMS sandbox lifecycle (book -> swap -> check OTP -> cancel)', async () => {
  await withServer(async (baseUrl, adminHeaders) => {
    const balBefore = db.getUser(ADMIN_ID)!.balance;

    // 1. Sandbox SMS reservation ($0)
    const testRes = await fetch(`${baseUrl}/api/admin/catalog/test-service`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        providerId: 'grizzlysms',
        serviceId: 'wa',
        serviceName: 'واتساب',
        categoryType: 'sms',
        countryId: '187',
        countryName: 'الولايات المتحدة',
        unitPrice: 1.2,
        sandboxMode: true,
      }),
    });
    assert.equal(testRes.status, 201);
    const testData = (await testRes.json()) as {
      ok: boolean;
      sandboxMode: boolean;
      phoneNumber: string;
      order: { id: number; status: string };
    };
    assert.equal(testData.ok, true);
    assert.equal(testData.sandboxMode, true);
    assert.ok(testData.phoneNumber.startsWith('+'));
    assert.equal(db.getUser(ADMIN_ID)!.balance, balBefore);

    const orderId = testData.order.id;

    // 2. Swap number inside tester modal
    const swapRes = await fetch(`${baseUrl}/api/admin/catalog/test-service/${orderId}/action`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'swap' }),
    });
    assert.equal(swapRes.status, 200);
    const swapData = (await swapRes.json()) as {
      ok: boolean;
      newPhone?: string;
      order?: { phone_number: string };
    };
    assert.equal(swapData.ok, true);
    assert.ok(swapData.newPhone && swapData.newPhone !== testData.phoneNumber);

    // 3. Check OTP inside tester modal
    const checkRes = await fetch(`${baseUrl}/api/admin/catalog/test-service/${orderId}/action`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'check' }),
    });
    assert.equal(checkRes.status, 200);
    const checkData = (await checkRes.json()) as {
      ok: boolean;
      code?: string;
      order?: { status: string; sms_code: string };
    };
    assert.equal(checkData.ok, true);
    assert.ok(checkData.code && checkData.code.length >= 4);
    assert.equal(checkData.order?.status, 'completed');

    // 4. Book another sandbox SMS and cancel immediately
    const testRes2 = await fetch(`${baseUrl}/api/admin/catalog/test-service`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        providerId: 'vaksms',
        serviceId: 'tg',
        serviceName: 'تيليجرام',
        categoryType: 'sms',
        countryId: 'us',
        countryName: 'الولايات المتحدة',
        sandboxMode: true,
      }),
    });
    const testData2 = (await testRes2.json()) as { order: { id: number } };
    const cancelRes = await fetch(
      `${baseUrl}/api/admin/catalog/test-service/${testData2.order.id}/action`,
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'cancel' }),
      }
    );
    assert.equal(cancelRes.status, 200);
    const cancelData = (await cancelRes.json()) as { ok: boolean; status: string };
    assert.equal(cancelData.ok, true);
    assert.equal(cancelData.status, 'cancelled');
  });
});

test('Admin catalog test-service supports SMM sandbox + Check Status and 1-click publish to bot & main menu', async () => {
  await withServer(async (baseUrl, adminHeaders) => {
    const balBefore = db.getUser(ADMIN_ID)!.balance;

    // 1. Run SMM sandbox test order
    const smmTestRes = await fetch(`${baseUrl}/api/admin/catalog/test-service`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        providerId: 'bulkfollows',
        serviceId: 'bf_demo_991',
        serviceName: 'مشاهدات تيك توك تجريبية',
        categoryType: 'smm',
        targetLink: 'https://tiktok.com/@test_channel',
        quantity: 1000,
        unitPrice: 0.4,
        sandboxMode: true,
      }),
    });
    assert.equal(smmTestRes.status, 201);
    const smmTestData = (await smmTestRes.json()) as {
      ok: boolean;
      sandboxMode: boolean;
      externalOrderId: string;
      estimatedCustomerCost: number;
      order: { id: number };
    };
    assert.equal(smmTestData.ok, true);
    assert.equal(smmTestData.sandboxMode, true);
    assert.ok(smmTestData.externalOrderId.startsWith('SIM-SMM-'));
    assert.equal(smmTestData.estimatedCustomerCost, 0.4);
    assert.equal(db.getUser(ADMIN_ID)!.balance, balBefore);

    // 2. Check SMM sandbox status
    const statusRes = await fetch(
      `${baseUrl}/api/admin/catalog/test-service/${smmTestData.order.id}/action`,
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ action: 'check_smm' }),
      }
    );
    assert.equal(statusRes.status, 200);
    const statusData = (await statusRes.json()) as {
      ok: boolean;
      status: string;
      order: { status: string };
    };
    assert.equal(statusData.ok, true);
    assert.equal(statusData.order.status, 'completed');

    // 3. Publish liked SMM service with customName + replyMessage + main menu button
    const publishRes = await fetch(`${baseUrl}/api/admin/providers/catalog/bulkfollows/import`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        items: [
          {
            id: 'bf_demo_991',
            name: 'مشاهدات تيك توك تجريبية',
            category: 'TikTok Views',
            price: 0.4,
            min: 500,
            max: 100000,
          },
        ],
        customName: 'مشاهدات تيك توك المختبرة للعملاء',
        replyMessage: 'تم إرسال طلب المشاهدات التجريبية بنجاح!',
        addToMainMenu: true,
        buttonLabel: '🎵 مشاهدات تيك توك فورية',
        buttonRowWidth: 'full',
      }),
    });
    assert.equal(publishRes.status, 201);
    const publishData = (await publishRes.json()) as {
      ok: boolean;
      addedCount: number;
      addedServiceIds: number[];
      addedButtons: number;
      botButtons: Array<{ label: string; target_type: string; target_value: string }>;
    };
    assert.equal(publishData.ok, true);
    assert.equal(publishData.addedCount, 1);
    assert.equal(publishData.addedButtons, 1);

    const createdServiceId = publishData.addedServiceIds[0];
    const svc = db.getServiceById(createdServiceId);
    assert.ok(svc);
    assert.equal(svc.category_id, 0);
    assert.equal(svc.name, 'مشاهدات تيك توك المختبرة للعملاء');
    assert.equal(svc.reply_message, 'تم إرسال طلب المشاهدات التجريبية بنجاح!');

    const btn = publishData.botButtons.find(
      (b) => b.target_type === 'service' && b.target_value === String(createdServiceId)
    );
    assert.ok(btn, 'Published service should be added directly as a main menu bot button');
    assert.equal(btn.label, '🎵 مشاهدات تيك توك فورية');

    // 4. Publish an SMS country service with customName + addToMainMenu
    const importCountryRes = await fetch(
      `${baseUrl}/api/admin/providers/catalog/vaksms/import-country`,
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          serviceId: 'wa',
          serviceName: 'واتساب',
          countryId: 'us',
          countryName: 'الولايات المتحدة',
          price: 1.35,
          customName: 'رقم واتساب أمريكي Vak-SMS للعملاء',
          replyMessage: 'يرجى نسخ الرقم وتفعيله فوراً في واتساب.',
          addToMainMenu: true,
          buttonLabel: '📲 واتساب أمريكي مميز',
          buttonRowWidth: 'half',
        }),
      }
    );
    assert.equal(importCountryRes.status, 201);
    const countryData = (await importCountryRes.json()) as {
      ok: boolean;
      serviceId: number;
      botButtonId: number;
    };
    assert.equal(countryData.ok, true);
    const smsSvc = db.getServiceById(countryData.serviceId);
    assert.ok(smsSvc);
    assert.equal(smsSvc.category_id, 0);
    assert.equal(smsSvc.name, 'رقم واتساب أمريكي Vak-SMS للعملاء');
    assert.equal(smsSvc.api_service_id, 'wa:us');
    assert.equal(smsSvc.reply_message, 'يرجى نسخ الرقم وتفعيله فوراً في واتساب.');

    const vaksmsCatRes = await fetch(`${baseUrl}/api/providers/catalog-all?provider=vaksms&imported=imported&limit=20`);
    assert.equal(vaksmsCatRes.status, 200);
    const vaksmsCat = (await vaksmsCatRes.json()) as {
      items: Array<{ id: string; imported?: boolean }>;
    };
    assert.ok(
      vaksmsCat.items.some((it) => it.id === 'wa' && it.imported === true),
      'expected parent SMS app code "wa" to reflect imported: true after country-scoped import'
    );
  });
});
