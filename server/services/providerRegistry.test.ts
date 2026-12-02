import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkProviderBalance,
  getActivePrimaryProvider,
  listProviderDirectory,
  PROVIDER_REGISTRY,
  setActivePrimaryProvider,
  toggleProviderEnabled,
} from './providerRegistry';

test('PROVIDER_REGISTRY contains verified HTTPS-only SMS and SMM providers without exposing secrets', () => {
  assert.equal(PROVIDER_REGISTRY.length, 9);
  const smsProviders = PROVIDER_REGISTRY.filter((p) => p.category === 'sms');
  const smmProviders = PROVIDER_REGISTRY.filter((p) => p.category === 'smm');
  assert.equal(smsProviders.length, 5);
  assert.equal(smmProviders.length, 4);

  for (const p of PROVIDER_REGISTRY) {
    assert.ok(p.endpointUrl.startsWith('https://'), `${p.id} endpoint must use HTTPS`);
    assert.ok(p.envVar.endsWith('_API_KEY'), `${p.id} envVar should follow *_API_KEY naming`);
  }

  const directory = listProviderDirectory();
  assert.equal(directory.length, 9);
  for (const item of directory) {
    assert.equal('endpointUrl' in item, false, 'Directory payload should expose host only');
    assert.equal('apiKey' in item, false, 'Directory payload must never expose API keys');
  }
});

test('setActivePrimaryProvider enforces allowlist, drop-in compatibility, and server env configuration', () => {
  const unknown = setActivePrimaryProvider('malicious-provider');
  assert.equal(unknown.ok, false);

  // 5sim is balance-check only (not drop-in catalog switchable)
  const nonDropIn = setActivePrimaryProvider('fivesim');
  assert.equal(nonDropIn.ok, false);

  // Peakerr without env var should be rejected cleanly
  const prevPeakerr = process.env.PEAKERR_API_KEY;
  delete process.env.PEAKERR_API_KEY;
  const unconfigured = setActivePrimaryProvider('peakerr');
  assert.equal(unconfigured.ok, false);

  // When PEAKERR_API_KEY is set on server, switching succeeds and updates active primary SMM provider
  try {
    process.env.PEAKERR_API_KEY = 'test-peakerr-key-123';
    const activated = setActivePrimaryProvider('peakerr');
    assert.equal(activated.ok, true);
    assert.equal(getActivePrimaryProvider('smm').id, 'peakerr');

    // Toggle enabled off and back on
    const toggledOff = toggleProviderEnabled('peakerr');
    assert.equal(toggledOff?.enabled, false);
    const toggledOn = toggleProviderEnabled('peakerr');
    assert.equal(toggledOn?.enabled, true);
  } finally {
    if (prevPeakerr === undefined) delete process.env.PEAKERR_API_KEY;
    else process.env.PEAKERR_API_KEY = prevPeakerr;
    // Restore default JAP primary
    process.env.JAP_API_KEY = process.env.JAP_API_KEY || 'restored-jap-key';
    setActivePrimaryProvider('jap');
  }
});

test('checkProviderBalance handles all 5 provider API protocols cleanly with mocked fetch', async () => {
  const prevKeys = {
    GRIZZLY_SMS_API_KEY: process.env.GRIZZLY_SMS_API_KEY,
    PEAKERR_API_KEY: process.env.PEAKERR_API_KEY,
    FIVESIM_API_KEY: process.env.FIVESIM_API_KEY,
    SMSPOOL_API_KEY: process.env.SMSPOOL_API_KEY,
    VAKSMS_API_KEY: process.env.VAKSMS_API_KEY,
  };

  try {
    process.env.GRIZZLY_SMS_API_KEY = 'g-key';
    process.env.PEAKERR_API_KEY = 'p-key';
    process.env.FIVESIM_API_KEY = '5-key';
    process.env.SMSPOOL_API_KEY = 'sp-key';
    process.env.VAKSMS_API_KEY = 'vak-key';

    // 1. GrizzlySMS (SMS-Activate standard)
    const grizzlyRes = await checkProviderBalance('grizzlysms', (async () =>
      new Response('ACCESS_BALANCE:18.45', { status: 200 })) as unknown as typeof fetch);
    assert.equal(grizzlyRes.ok, true);
    assert.equal(grizzlyRes.balance, 18.45);

    // 2. Peakerr (SMM v2)
    const peakerrRes = await checkProviderBalance('peakerr', (async () =>
      new Response(JSON.stringify({ balance: '42.90', currency: 'USD' }), { status: 200 })) as unknown as typeof fetch);
    assert.equal(peakerrRes.ok, true);
    assert.equal(peakerrRes.balance, 42.9);

    // 3. 5sim (Bearer REST)
    const fiveSimRes = await checkProviderBalance('fivesim', (async (_url: unknown, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers.Authorization, 'Bearer 5-key');
      return new Response(JSON.stringify({ balance: 350.5 }), { status: 200 });
    }) as unknown as typeof fetch);
    assert.equal(fiveSimRes.ok, true);
    assert.equal(fiveSimRes.balance, 350.5);

    // 4. SMSPool (POST REST)
    const smsPoolRes = await checkProviderBalance('smspool', (async () =>
      new Response(JSON.stringify({ balance: '11.20' }), { status: 200 })) as unknown as typeof fetch);
    assert.equal(smsPoolRes.ok, true);
    assert.equal(smsPoolRes.balance, 11.2);

    // 5. Vak-SMS (GET REST)
    const vakRes = await checkProviderBalance('vaksms', (async () =>
      new Response(JSON.stringify({ balance: 99.0 }), { status: 200 })) as unknown as typeof fetch);
    assert.equal(vakRes.ok, true);
    assert.equal(vakRes.balance, 99.0);
  } finally {
    for (const [k, v] of Object.entries(prevKeys)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
