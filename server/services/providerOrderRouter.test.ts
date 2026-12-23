import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db.ts';
import {
  cancelProviderSmsActivation,
  checkProviderSmmOrderStatus,
  checkProviderSmsCode,
  executeProviderSmmOrder,
  executeProviderSmsOrder,
  parseSmsApiServiceId,
  replaceHeroSmsActivationV1,
  resolveProviderForOrder,
  resolveProviderForService,
} from './providerOrderRouter.ts';
import { PROVIDER_REGISTRY } from './providerRegistry.ts';
import { importProviderServicesToBot } from './multiProviderCatalogService.ts';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockTextResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain' },
  });
}

test('Every non-manual seeded service in db is explicitly linked to a valid provider and api_service_id', () => {
  const allServices = db.getAllServicesAdmin(true);
  const apiServices = allServices.filter((s) => s.api_type !== 'manual');
  assert.ok(apiServices.length >= 24, `Expected at least 24 API services, got ${apiServices.length}`);

  const validProviderIds = new Set(PROVIDER_REGISTRY.map((p) => p.id));

  for (const svc of apiServices) {
    assert.ok(
      svc.provider_name && svc.provider_name.trim().length > 0,
      `Service #${svc.id} (${svc.name}) must have provider_name`
    );
    assert.ok(
      svc.api_service_id && svc.api_service_id.trim().length > 0,
      `Service #${svc.id} (${svc.name}) must have api_service_id`
    );
    const resolved = resolveProviderForService(svc);
    assert.ok(
      resolved && validProviderIds.has(resolved.id),
      `Service #${svc.id} (${svc.name}) failed to resolve provider "${svc.provider_name}"`
    );
    assert.equal(
      resolved.category,
      svc.api_type,
      `Service #${svc.id} api_type (${svc.api_type}) must match provider category (${resolved.category})`
    );
  }
});

test('parseSmsApiServiceId parses structured service:country codes and plain codes', () => {
  assert.deepEqual(parseSmsApiServiceId('wa:187', 'tg', '16'), {
    serviceCode: 'wa',
    countryId: '187',
  });
  assert.deepEqual(parseSmsApiServiceId('whatsapp:canada', 'wa', '187'), {
    serviceCode: 'whatsapp',
    countryId: 'canada',
  });
  assert.deepEqual(parseSmsApiServiceId('tk', 'wa', 'ru'), {
    serviceCode: 'tk',
    countryId: 'ru',
  });
  assert.deepEqual(parseSmsApiServiceId(null, 'tg', '187'), {
    serviceCode: 'tg',
    countryId: '187',
  });
});

test('executeProviderSmsOrder, checkProviderSmsCode, and cancelProviderSmsActivation route to GrizzlySMS (sms-activate-compat)', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-key';
  const requestedUrls: string[] = [];

  const mockFetch: typeof fetch = async (input) => {
    const urlStr = String(input);
    requestedUrls.push(urlStr);
    if (urlStr.includes('action=getNumber')) {
      return mockTextResponse('ACCESS_NUMBER:GRZ9911:491522334455');
    }
    if (urlStr.includes('action=getStatus')) {
      return mockTextResponse('STATUS_OK:774120');
    }
    if (urlStr.includes('action=setStatus') && urlStr.includes('status=8')) {
      return mockTextResponse('ACCESS_CANCEL');
    }
    return mockTextResponse('ACCESS_READY');
  };

  try {
    const buy = await executeProviderSmsOrder('grizzlysms', { serviceCode: 'go', countryId: '43' }, mockFetch);
    assert.equal(buy.ok, true);
    assert.equal(buy.providerId, 'grizzlysms');
    assert.equal(buy.activationId, 'GRZ9911');
    assert.equal(buy.phoneNumber, '491522334455');
    assert.ok(requestedUrls[0].startsWith('https://api.grizzlysms.com/stubs/handler_api.php'));

    const check = await checkProviderSmsCode('grizzlysms', 'GRZ9911', mockFetch);
    assert.equal(check.status, 'ok');
    assert.equal(check.code, '774120');

    const cancel = await cancelProviderSmsActivation('grizzlysms', 'GRZ9911', mockFetch);
    assert.equal(cancel.ok, true);
  } finally {
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});

test('5sim, SMSPool, and Vak-SMS protocols execute buy, OTP check, and cancel against allowlisted HTTPS endpoints', async () => {
  const prevFive = process.env.FIVESIM_API_KEY;
  const prevPool = process.env.SMSPOOL_API_KEY;
  const prevVak = process.env.VAKSMS_API_KEY;
  process.env.FIVESIM_API_KEY = 'test-5sim-key';
  process.env.SMSPOOL_API_KEY = 'test-smspool-key';
  process.env.VAKSMS_API_KEY = 'test-vaksms-key';

  const seenUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    seenUrls.push(url);

    // 5sim
    if (url.includes('5sim.net/v1/user/buy/activation/canada/any/whatsapp')) {
      return mockJsonResponse({ id: 55102, phone: '+14165550199' });
    }
    if (url.includes('5sim.net/v1/user/check/55102')) {
      return mockJsonResponse({ status: 'RECEIVED', sms: [{ code: '882103' }] });
    }
    if (url.includes('5sim.net/v1/user/finish/55102') || url.includes('5sim.net/v1/user/cancel/55102')) {
      return mockJsonResponse({ status: 'OK' });
    }

    // SMSPool
    if (url.includes('api.smspool.net/purchase/sms')) {
      return mockJsonResponse({ success: 1, order_id: 'SP7788', phonenumber: '12025550177' });
    }
    if (url.includes('api.smspool.net/sms/check')) {
      return mockJsonResponse({ status: 3, sms: '319044' });
    }
    if (url.includes('api.smspool.net/sms/cancel')) {
      return mockJsonResponse({ success: 1 });
    }

    // Vak-SMS
    if (url.includes('vak-sms.com/api/getNumber/')) {
      return mockJsonResponse({ idNum: 'VAK441', tel: 79991112233 });
    }
    if (url.includes('vak-sms.com/api/getSmsCode/')) {
      return mockJsonResponse({ smsCode: '501928' });
    }
    if (url.includes('vak-sms.com/api/setStatus/')) {
      return mockJsonResponse({ status: 'update' });
    }

    return mockJsonResponse({ error: 'unexpected_url', url }, 404);
  };

  try {
    // 5sim
    const fiveBuy = await executeProviderSmsOrder('fivesim', { serviceCode: 'whatsapp', countryId: 'canada' }, mockFetch);
    assert.equal(fiveBuy.ok, true);
    assert.equal(fiveBuy.activationId, '55102');
    assert.equal(fiveBuy.phoneNumber, '14165550199');
    const fiveCheck = await checkProviderSmsCode('fivesim', '55102', mockFetch);
    assert.equal(fiveCheck.status, 'ok');
    assert.equal(fiveCheck.code, '882103');
    const fiveCancel = await cancelProviderSmsActivation('fivesim', '55102', mockFetch);
    assert.equal(fiveCancel.ok, true);

    // SMSPool (numeric service ID)
    const poolBuy = await executeProviderSmsOrder('smspool', { serviceCode: '991', countryId: '1' }, mockFetch);
    assert.equal(poolBuy.ok, true);
    assert.equal(poolBuy.activationId, 'SP7788');
    const poolCheck = await checkProviderSmsCode('smspool', 'SP7788', mockFetch);
    assert.equal(poolCheck.status, 'ok');
    assert.equal(poolCheck.code, '319044');
    const poolCancel = await cancelProviderSmsActivation('smspool', 'SP7788', mockFetch);
    assert.equal(poolCancel.ok, true);

    // Vak-SMS
    const vakBuy = await executeProviderSmsOrder('vaksms', { serviceCode: 'tk', countryId: 'ru' }, mockFetch);
    assert.equal(vakBuy.ok, true);
    assert.equal(vakBuy.activationId, 'VAK441');
    assert.equal(vakBuy.phoneNumber, '79991112233');
    const vakCheck = await checkProviderSmsCode('vaksms', 'VAK441', mockFetch);
    assert.equal(vakCheck.status, 'ok');
    assert.equal(vakCheck.code, '501928');
    const vakCancel = await cancelProviderSmsActivation('vaksms', 'VAK441', mockFetch);
    assert.equal(vakCancel.ok, true);

    assert.ok(seenUrls.every((u) => u.startsWith('https://')));
  } finally {
    if (prevFive === undefined) delete process.env.FIVESIM_API_KEY;
    else process.env.FIVESIM_API_KEY = prevFive;
    if (prevPool === undefined) delete process.env.SMSPOOL_API_KEY;
    else process.env.SMSPOOL_API_KEY = prevPool;
    if (prevVak === undefined) delete process.env.VAKSMS_API_KEY;
    else process.env.VAKSMS_API_KEY = prevVak;
  }
});

test('executeProviderSmmOrder resolves auto:<keywords> on SMMKings & executes direct IDs and status checks on BulkFollows', async () => {
  const prevKings = process.env.SMMKINGS_API_KEY;
  const prevBulk = process.env.BULKFOLLOWS_API_KEY;
  process.env.SMMKINGS_API_KEY = 'test-smmkings-key';
  process.env.BULKFOLLOWS_API_KEY = 'test-bulk-key';

  const capturedBodies: Array<{ url: string; params: Record<string, string> }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const bodyStr = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? '');
    const params = Object.fromEntries(new URLSearchParams(bodyStr).entries());
    capturedBodies.push({ url, params });

    if (url.includes('smmkings.com') && params.action === 'services') {
      return mockJsonResponse([
        { service: '101', name: 'Instagram Likes', category: 'Instagram', rate: '0.50', min: '50', max: '5000' },
        { service: '202', name: 'YouTube Subscribers Real', category: 'YouTube', rate: '4.50', min: '100', max: '10000' },
      ]);
    }
    if (url.includes('smmkings.com') && params.action === 'add') {
      return mockJsonResponse({ order: 998877 });
    }
    if (url.includes('bulkfollows.com') && params.action === 'add') {
      return mockJsonResponse({ order: 554433 });
    }
    if (url.includes('bulkfollows.com') && params.action === 'status') {
      return mockJsonResponse({
        status: 'In progress',
        charge: '1.25',
        start_count: '1500',
        remains: '200',
        currency: 'USD',
      });
    }
    return mockJsonResponse({ error: 'unknown' }, 400);
  };

  try {
    const kingsOrder = await executeProviderSmmOrder(
      'smmkings',
      {
        apiServiceId: 'auto:youtube subscribers',
        serviceName: 'مشتركين يوتيوب حقيقيين',
        targetLink: 'https://youtube.com/@numberservi',
        quantity: 250,
      },
      mockFetch
    );
    assert.equal(kingsOrder.ok, true);
    assert.equal(kingsOrder.providerId, 'smmkings');
    assert.equal(kingsOrder.resolvedServiceId, '202');
    assert.equal(kingsOrder.externalOrderId, '998877');

    const bulkOrder = await executeProviderSmmOrder(
      'bulkfollows',
      {
        apiServiceId: '7677',
        serviceName: 'متابعين فيسبوك',
        targetLink: 'https://facebook.com/numberservi',
        quantity: 500,
      },
      mockFetch
    );
    assert.equal(bulkOrder.ok, true);
    assert.equal(bulkOrder.externalOrderId, '554433');

    const bulkStatus = await checkProviderSmmOrderStatus('bulkfollows', '554433', mockFetch);
    assert.equal(bulkStatus.ok, true);
    assert.equal(bulkStatus.status, 'In progress');
    assert.equal(bulkStatus.remains, '200');

    const addCall = capturedBodies.find((c) => c.url.includes('smmkings.com') && c.params.action === 'add');
    assert.equal(addCall?.params.service, '202');
    assert.equal(addCall?.params.quantity, '250');
  } finally {
    if (prevKings === undefined) delete process.env.SMMKINGS_API_KEY;
    else process.env.SMMKINGS_API_KEY = prevKings;
    if (prevBulk === undefined) delete process.env.BULKFOLLOWS_API_KEY;
    else process.env.BULKFOLLOWS_API_KEY = prevBulk;
  }
});

test('resolveProviderForOrder prioritizes persisted provider_id and provider_name over service fallback', () => {
  const order = {
    provider_id: 'vaksms',
    provider_name: 'Vak-SMS',
    service_id: 1,
    api_type: 'sms' as const,
    service_name: 'رقم تيك توك',
  };
  const resolved = resolveProviderForOrder(order);
  assert.equal(resolved?.id, 'vaksms');
});

test('importProviderServicesToBot scales per-1000 SMM price cleanly to min_amount so total cost matches per-1000 rate', () => {
  const result = importProviderServicesToBot('peakerr', [
    {
      id: '999888',
      name: 'Test Peakerr Views 1000',
      category: 'YouTube',
      price: 1.5,
      min: 100,
      max: 50000,
    },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.addedCount, 1);

  const created = db
    .getAllServicesAdmin(true)
    .find((s) => s.api_service_id === '999888' && s.provider_name === 'Peakerr');
  assert.ok(created, 'Imported Peakerr service should exist in db');
  // $1.50 per 1000 with min_amount 100 => $0.15 per 100 units
  assert.equal(created.min_amount, 100);
  assert.equal(created.price, 0.15);
  // Ordering 1000 units calculates (price / min_amount) * 1000 = $1.50
  const costFor1000 = Number(((created.price / created.min_amount) * 1000).toFixed(2));
  assert.equal(costFor1000, 1.5);

  // Clean up test service and category so db stays pristine
  db.deleteService(created.id);
  if (result.categoryId) {
    db.deleteCategory(result.categoryId);
  }
});

test('5sim picks highest-rate physical SIM operator and executeProviderSmsOrder retries on repeated avoidPhones', async () => {
  const prevFive = process.env.FIVESIM_API_KEY;
  process.env.FIVESIM_API_KEY = 'test-5sim-smart';

  const seenUrls: string[] = [];
  let buyAttempt = 0;
  const smartMockFetch: typeof fetch = async (input) => {
    const url = String(input);
    seenUrls.push(url);

    if (url.includes('5sim.net/v1/guest/prices')) {
      return mockJsonResponse({
        usa: {
          whatsapp: {
            virtual21: { cost: 0.4, count: 50, rate: 12.5 },
            virtual58: { cost: 0.5, count: 0, rate: 99.0 }, // zero stock -> skip
            physical_att: { cost: 0.9, count: 18, rate: 94.2 }, // physical + highest rate!
            tmobile: { cost: 0.85, count: 12, rate: 71.0 },
          },
        },
      });
    }
    if (url.includes('5sim.net/v1/user/buy/activation/usa/physical_att/whatsapp')) {
      buyAttempt += 1;
      if (buyAttempt === 1) {
        return mockJsonResponse({ id: 77001, phone: '+12025550101' }); // duplicate to avoid!
      }
      return mockJsonResponse({ id: 77002, phone: '+16467778899' });
    }
    if (url.includes('5sim.net/v1/user/ban/77001')) {
      return mockJsonResponse({ status: 'BANNED' });
    }
    return mockJsonResponse({ error: 'unexpected', url }, 404);
  };

  try {
    const res = await executeProviderSmsOrder(
      'fivesim',
      {
        serviceCode: 'whatsapp',
        countryId: 'usa',
        avoidPhones: new Set(['12025550101']),
        maxDuplicateRetries: 5,
      },
      smartMockFetch
    );
    assert.equal(res.ok, true);
    assert.equal(res.activationId, '77002');
    assert.equal(res.phoneNumber, '16467778899');
    assert.equal(buyAttempt, 2);
    assert.ok(
      seenUrls.some((u) => u.includes('/v1/user/buy/activation/usa/physical_att/whatsapp')),
      'Expected 5sim to pick physical_att highest-rate physical operator'
    );
    assert.ok(
      seenUrls.some((u) => u.includes('/v1/user/ban/77001')),
      'Expected duplicate activation 77001 to be banned automatically'
    );
  } finally {
    if (prevFive === undefined) delete process.env.FIVESIM_API_KEY;
    else process.env.FIVESIM_API_KEY = prevFive;
  }
});

test('Provider error and order logging records structured diagnostics for 5sim and all providers while redacting API secrets', async () => {
  const prevFive = process.env.FIVESIM_API_KEY;
  const prevHero = process.env.HERO_SMS_API_KEY;
  const prevPeak = process.env.PEAKERR_API_KEY;
  process.env.FIVESIM_API_KEY = 'secret-5sim-token-999';
  process.env.HERO_SMS_API_KEY = 'secret-hero-123';
  process.env.PEAKERR_API_KEY = 'secret-peak-456';

  db.clearProviderOrderLogs('all');

  const errorMockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('5sim.net/v1/guest/prices')) {
      return mockJsonResponse({});
    }
    if (url.includes('5sim.net/v1/user/buy/activation')) {
      return mockJsonResponse(
        { message: 'Unauthorized Bearer secret-5sim-token-999 for activation' },
        401
      );
    }
    if (url.includes('5sim.net/v1/user/cancel')) {
      return mockTextResponse('order not found or cancel forbidden', 400);
    }
    if (url.includes('hero-sms.com')) {
      return mockTextResponse('NO_BALANCE api_key=secret-hero-123');
    }
    if (url.includes('peakerr.com')) {
      return mockJsonResponse({ error: 'Incorrect request key=secret-peak-456' }, 400);
    }
    return mockJsonResponse({ error: 'unknown' }, 500);
  };

  try {
    const fiveBuyErr = await executeProviderSmsOrder(
      'fivesim',
      { serviceCode: 'whatsapp', countryId: 'usa' },
      errorMockFetch
    );
    assert.equal(fiveBuyErr.ok, false);

    const fiveCancelErr = await cancelProviderSmsActivation('fivesim', '9001', errorMockFetch);
    assert.equal(fiveCancelErr.ok, false);

    const heroBuyErr = await executeProviderSmsOrder(
      'herosms',
      { serviceCode: 'tg', countryId: '187' },
      errorMockFetch
    );
    assert.equal(heroBuyErr.ok, false);

    const peakErr = await executeProviderSmmOrder(
      'peakerr',
      {
        apiServiceId: '1122',
        serviceName: 'Peakerr Test',
        targetLink: 'https://example.com',
        quantity: 100,
      },
      errorMockFetch
    );
    assert.equal(peakErr.ok, false);

    const fivesimErrLogs = db.getProviderOrderLogs({ providerId: 'fivesim', status: 'error' });
    assert.ok(fivesimErrLogs.length >= 2, 'Expected 5sim buy + cancel errors to be logged');
    assert.equal(fivesimErrLogs[0].provider_id, 'fivesim');
    assert.equal(fivesimErrLogs[0].provider_name, '5sim');

    const serialized = JSON.stringify(db.getProviderOrderLogs());
    assert.equal(serialized.includes('secret-5sim-token-999'), false, '5sim key must be redacted');
    assert.equal(serialized.includes('secret-hero-123'), false, 'Hero-SMS key must be redacted');
    assert.equal(serialized.includes('secret-peak-456'), false, 'Peakerr key must be redacted');

    assert.ok(db.getProviderOrderLogs({ providerId: 'herosms', status: 'error' }).length >= 1);
    assert.ok(db.getProviderOrderLogs({ providerId: 'peakerr', status: 'error' }).length >= 1);
  } finally {
    db.clearProviderOrderLogs('all');
    if (prevFive === undefined) delete process.env.FIVESIM_API_KEY;
    else process.env.FIVESIM_API_KEY = prevFive;
    if (prevHero === undefined) delete process.env.HERO_SMS_API_KEY;
    else process.env.HERO_SMS_API_KEY = prevHero;
    if (prevPeak === undefined) delete process.env.PEAKERR_API_KEY;
    else process.env.PEAKERR_API_KEY = prevPeak;
  }
});

test('Step 2: cancelProviderSmsActivation routes banned swaps to 5sim /user/ban & Vak-SMS status=bad and flags SMSPool early-cancel locks', async () => {
  const prevFive = process.env.FIVESIM_API_KEY;
  const prevPool = process.env.SMSPOOL_API_KEY;
  const prevVak = process.env.VAKSMS_API_KEY;
  process.env.FIVESIM_API_KEY = 'test-5sim-ban-key';
  process.env.SMSPOOL_API_KEY = 'test-smspool-lock-key';
  process.env.VAKSMS_API_KEY = 'test-vaksms-ban-key';

  const seenUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    seenUrls.push(url);

    if (url.includes('5sim.net/v1/user/ban/55001')) {
      return mockJsonResponse({ status: 'BANNED' });
    }
    if (url.includes('5sim.net/v1/user/cancel/55002')) {
      return mockJsonResponse({ status: 'CANCELED' });
    }
    if (url.includes('vak-sms.com/api/setStatus/') && url.includes('status=bad')) {
      return mockJsonResponse({ status: 'update' });
    }
    if (url.includes('vak-sms.com/api/setStatus/') && url.includes('status=end')) {
      return mockJsonResponse({ status: 'wait' });
    }
    if (url.includes('api.smspool.net/sms/cancel')) {
      return mockJsonResponse({
        success: 0,
        message: 'Your order cannot be cancelled yet, please try again later.',
      });
    }
    return mockJsonResponse({ error: 'unexpected' }, 404);
  };

  try {
    const fiveBan = await cancelProviderSmsActivation('fivesim', '55001', {
      reason: 'banned',
      fetchImpl: mockFetch,
    });
    assert.equal(fiveBan.ok, true);
    assert.ok(seenUrls.some((u) => u.includes('/user/ban/55001')));

    const fiveCancel = await cancelProviderSmsActivation('fivesim', '55002', {
      reason: 'manual',
      fetchImpl: mockFetch,
    });
    assert.equal(fiveCancel.ok, true);
    assert.ok(seenUrls.some((u) => u.includes('/user/cancel/55002')));

    const vakBad = await cancelProviderSmsActivation('vaksms', 'VAK_BAD_1', {
      reason: 'banned',
      fetchImpl: mockFetch,
    });
    assert.equal(vakBad.ok, true);
    assert.ok(seenUrls.some((u) => u.includes('status=bad')));

    const vakWait = await cancelProviderSmsActivation('vaksms', 'VAK_WAIT_1', {
      reason: 'no_code',
      fetchImpl: mockFetch,
    });
    assert.equal(vakWait.ok, false);
    assert.equal(vakWait.earlyCancel, true);

    const poolEarly = await cancelProviderSmsActivation('smspool', 'SP_LOCK_1', {
      reason: 'banned',
      fetchImpl: mockFetch,
    });
    assert.equal(poolEarly.ok, false);
    assert.equal(poolEarly.earlyCancel, true);
  } finally {
    if (prevFive === undefined) delete process.env.FIVESIM_API_KEY;
    else process.env.FIVESIM_API_KEY = prevFive;
    if (prevPool === undefined) delete process.env.SMSPOOL_API_KEY;
    else process.env.SMSPOOL_API_KEY = prevPool;
    if (prevVak === undefined) delete process.env.VAKSMS_API_KEY;
    else process.env.VAKSMS_API_KEY = prevVak;
  }
});

test('Hero-SMS API v1 replaceHeroSmsActivationV1 sends POST with ApiKey header, parses flat & nested responses, flags early/unsupported errors, and redacts secrets', async () => {
  const prevHeroKey = process.env.HERO_SMS_API_KEY;
  process.env.HERO_SMS_API_KEY = 'secret-hero-v1-apikey-xyz';
  db.clearProviderOrderLogs('all');

  const seenCalls: Array<{ url: string; method: string; auth: string }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    seenCalls.push({
      url,
      method: String(init?.method ?? 'GET'),
      auth: headers.get('Authorization') ?? '',
    });

    if (url.includes('/activations/123456/replace')) {
      return mockJsonResponse({ id: 789012, phone: '+13055551234' });
    }
    if (url.includes('/activations/222222/replace')) {
      return mockJsonResponse({ activation: { activationId: '333333', phoneNumber: '447700900123' } });
    }
    if (url.includes('/activations/404404/replace')) {
      return mockJsonResponse({ message: 'Not Found' }, 404);
    }
    if (url.includes('/activations/409409/replace')) {
      return mockJsonResponse(
        { error: 'EARLY_CANCEL_DENIED: please wait before replacing ApiKey secret-hero-v1-apikey-xyz' },
        409
      );
    }
    return mockJsonResponse({ error: 'unexpected' }, 500);
  };

  try {
    const flatRes = await replaceHeroSmsActivationV1('123456', { fetchImpl: mockFetch });
    assert.equal(flatRes.ok, true);
    assert.equal(flatRes.activationId, '789012');
    assert.equal(flatRes.phoneNumber, '13055551234');
    assert.equal(seenCalls[0].url, 'https://hero-sms.com/api/v1/activations/123456/replace');
    assert.equal(seenCalls[0].method, 'POST');
    assert.equal(seenCalls[0].auth, 'ApiKey secret-hero-v1-apikey-xyz');

    const nestedRes = await replaceHeroSmsActivationV1('222222', { fetchImpl: mockFetch });
    assert.equal(nestedRes.ok, true);
    assert.equal(nestedRes.activationId, '333333');
    assert.equal(nestedRes.phoneNumber, '447700900123');

    const notFoundRes = await replaceHeroSmsActivationV1('404404', { fetchImpl: mockFetch });
    assert.equal(notFoundRes.ok, false);
    assert.equal(notFoundRes.unsupported, true);

    const earlyRes = await replaceHeroSmsActivationV1('409409', { fetchImpl: mockFetch });
    assert.equal(earlyRes.ok, false);
    assert.equal(earlyRes.earlyCancel, true);

    const logs = JSON.stringify(db.getProviderOrderLogs({ providerId: 'herosms' }));
    assert.equal(logs.includes('secret-hero-v1-apikey-xyz'), false, 'ApiKey must be redacted in logs');
    assert.ok(logs.includes('sms_replace'), 'sms_replace action must be logged');
  } finally {
    db.clearProviderOrderLogs('all');
    if (prevHeroKey === undefined) delete process.env.HERO_SMS_API_KEY;
    else process.env.HERO_SMS_API_KEY = prevHeroKey;
  }
});

