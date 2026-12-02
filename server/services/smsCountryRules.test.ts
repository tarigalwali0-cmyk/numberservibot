import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db.ts';
import {
  applySmsCountryRule,
  getSmsCountryRule,
  isCountryVisibleToCustomers,
  mutateSmsCountryRule,
  saveSmsCountryRule,
} from './smsCountryRules.ts';
import {
  fetchProviderServiceCountries,
  importSmsCountryServiceToBot,
  removeSmsCountryServiceFromBot,
} from './multiProviderCatalogService.ts';
import { parseSmsApiServiceId } from './providerOrderRouter.ts';

const SAMPLE_COUNTRIES = [
  { countryId: '53', countryName: 'السعودية (Saudi Arabia)', cost: 0.9, sellPrice: 1.08, count: 500, currency: 'USD' },
  { countryId: '95', countryName: 'الإمارات (UAE)', cost: 1.1, sellPrice: 1.32, count: 300, currency: 'USD' },
  { countryId: '21', countryName: 'مصر (Egypt)', cost: 0.4, sellPrice: 0.48, count: 900, currency: 'USD' },
  { countryId: '187', countryName: 'الولايات المتحدة (USA)', cost: 0.6, sellPrice: 0.72, count: 1200, currency: 'USD' },
];

test('mutateSmsCountryRule and applySmsCountryRule support allow_only_this (Saudi Arabia only) and exclude/remove/restore', () => {
  // 1. Default exclude mode shows all 4
  const initial = { mode: 'exclude' as const, allowedIds: [], blockedIds: [] };
  assert.equal(applySmsCountryRule(SAMPLE_COUNTRIES, initial, false).length, 4);

  // 2. One-click "allow_only_this" for Saudi Arabia (53)
  const saOnly = mutateSmsCountryRule(initial, { action: 'allow_only_this', countryId: '53' });
  assert.equal(saOnly.mode, 'only_allowed');
  assert.deepEqual(saOnly.allowedIds, ['53']);

  const customerList = applySmsCountryRule(SAMPLE_COUNTRIES, saOnly, false);
  assert.equal(customerList.length, 1);
  assert.equal(customerList[0].countryId, '53');
  assert.equal(isCountryVisibleToCustomers('53', saOnly), true);
  assert.equal(isCountryVisibleToCustomers('187', saOnly), false);

  // Admin still sees all 4 countries with accurate visibility flags
  const adminList = applySmsCountryRule(SAMPLE_COUNTRIES, saOnly, true);
  assert.equal(adminList.length, 4);
  assert.equal(adminList.find((c) => c.countryId === '53')?.hiddenForUsers, false);
  assert.equal(adminList.find((c) => c.countryId === '187')?.hiddenForUsers, true);

  // 3. Add UAE (95) to allowed list, then remove Saudi Arabia (53)
  const saAndUae = mutateSmsCountryRule(saOnly, { action: 'allow', countryId: '95' });
  assert.equal(applySmsCountryRule(SAMPLE_COUNTRIES, saAndUae, false).length, 2);

  const uaeOnly = mutateSmsCountryRule(saAndUae, { action: 'remove', countryId: '53' });
  const customerAfterRemove = applySmsCountryRule(SAMPLE_COUNTRIES, uaeOnly, false);
  assert.equal(customerAfterRemove.length, 1);
  assert.equal(customerAfterRemove[0].countryId, '95');

  // 4. Exclude mode: remove Egypt (21), verify 3 remain, then restore Egypt
  const excludedEgypt = mutateSmsCountryRule(initial, { action: 'remove', countryId: '21' });
  assert.equal(applySmsCountryRule(SAMPLE_COUNTRIES, excludedEgypt, false).length, 3);
  assert.equal(isCountryVisibleToCustomers('21', excludedEgypt), false);

  const restored = mutateSmsCountryRule(excludedEgypt, { action: 'restore', countryId: '21' });
  assert.equal(applySmsCountryRule(SAMPLE_COUNTRIES, restored, false).length, 4);
});

test('importSmsCountryServiceToBot & removeSmsCountryServiceFromBot add/remove exact GrizzlySMS WhatsApp Saudi Arabia (wa:53) and enforce country rules', async () => {
  const prevKey = process.env.GRIZZLY_SMS_API_KEY;
  process.env.GRIZZLY_SMS_API_KEY = 'test-grizzly-key';
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('action=getPrices')) {
      return new Response(
        JSON.stringify({
          '53': { wa: { count: 420, cost: 1.0 } },
          '187': { wa: { count: 900, cost: 0.6 } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('BAD_ACTION', { status: 200 });
  };

  try {
    // Import ONLY GrizzlySMS WhatsApp Saudi Arabia (wa:53)
    const added = importSmsCountryServiceToBot('grizzlysms', {
      serviceId: 'wa',
      serviceName: 'واتساب (WhatsApp)',
      countryId: '53',
      countryName: 'السعودية (Saudi Arabia)',
      price: 1.4,
    });
    assert.equal(added.ok, true);
    assert.equal(added.alreadyExists, false);
    assert.ok(added.serviceId);

    const svc = db.getServiceById(added.serviceId!);
    assert.ok(svc);
    assert.equal(svc.provider_name, 'GrizzlySMS');
    assert.equal(svc.api_type, 'sms');
    assert.equal(svc.api_service_id, 'wa:53');
    assert.equal(svc.price, 1.4);

    // Structured api_service_id parses cleanly for direct GrizzlySMS execution
    const parsed = parseSmsApiServiceId(svc.api_service_id, 'wa', '187');
    assert.deepEqual(parsed, { serviceCode: 'wa', countryId: '53' });

    // Duplicate import is safely skipped
    const dup = importSmsCountryServiceToBot('grizzlysms', {
      serviceId: 'wa',
      serviceName: 'واتساب (WhatsApp)',
      countryId: '53',
      countryName: 'السعودية (Saudi Arabia)',
      price: 1.4,
    });
    assert.equal(dup.ok, true);
    assert.equal(dup.alreadyExists, true);
    assert.equal(dup.serviceId, added.serviceId);

    // Restrict GrizzlySMS wa to Saudi Arabia (53) ONLY
    saveSmsCountryRule('grizzlysms', 'wa', { mode: 'only_allowed', allowedIds: ['53'], blockedIds: [] });
    assert.equal(getSmsCountryRule('grizzlysms', 'wa').mode, 'only_allowed');

    // Customer view sees ONLY Saudi Arabia (53) and gets importedServiceId annotated
    const custRes = await fetchProviderServiceCountries('grizzlysms', 'wa', true, mockFetch, false);
    assert.equal(custRes.ok, true);
    assert.equal(custRes.countries.length, 1);
    assert.equal(custRes.countries[0].countryId, '53');
    assert.equal(custRes.countries[0].importedServiceId, added.serviceId);

    // Admin view sees BOTH countries with hiddenForUsers flag
    const adminRes = await fetchProviderServiceCountries('grizzlysms', 'wa', false, mockFetch, true);
    assert.equal(adminRes.ok, true);
    assert.equal(adminRes.countries.length, 2);
    assert.equal(adminRes.countries.find((c) => c.countryId === '187')?.hiddenForUsers, true);

    // Remove the exact country service cleanly
    const removed = removeSmsCountryServiceFromBot('grizzlysms', 'wa', '53');
    assert.equal(removed.ok, true);
    assert.equal(removed.removedServiceId, added.serviceId);
    assert.equal(db.getServiceById(added.serviceId!), null);
  } finally {
    saveSmsCountryRule('grizzlysms', 'wa', { mode: 'exclude', allowedIds: [], blockedIds: [] });
    if (prevKey === undefined) delete process.env.GRIZZLY_SMS_API_KEY;
    else process.env.GRIZZLY_SMS_API_KEY = prevKey;
  }
});
