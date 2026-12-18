import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyProfitMargin,
  calculateSmmTotalCost,
  filterHeroApps,
  filterJapServices,
  parseHeroCountries,
  parseHeroServiceCountries,
  parseHeroServicesList,
  parseJapServices,
  translateHeroSmsError,
  translateJapError,
} from './providerCatalog';

test('applyProfitMargin and calculateSmmTotalCost apply profit margin accurately', () => {
  assert.equal(applyProfitMargin(1.0, 20), 1.2);
  assert.equal(applyProfitMargin(0.45, 25), 0.5625);
  assert.equal(applyProfitMargin(0.001, 11), 0.00111);
  assert.equal(calculateSmmTotalCost(2.0, 500, 20), 1.2);
  assert.equal(calculateSmmTotalCost(0.05, 100, 10), 0.0055);
  assert.equal(calculateSmmTotalCost(0.00111, 1000, 0), 0.00111);
});

test('parseHeroServicesList prioritizes popular apps and attaches Arabic labels', () => {
  const raw = {
    status: 'success',
    services: [
      { code: 'zz', name: 'Zeta App' },
      { code: 'wa', name: 'Whatsapp' },
      { code: 'tg', name: 'Telegram' },
      { code: 'dr', name: 'OpenAI' },
      { code: 'wa', name: 'Whatsapp Duplicate' },
    ],
  };
  const apps = parseHeroServicesList(raw);
  assert.equal(apps.length, 4);
  assert.equal(apps[0].code, 'wa');
  assert.match(apps[0].arabicName, /واتساب/);
  assert.equal(apps[1].code, 'tg');
  assert.equal(apps[2].code, 'dr');
  assert.equal(apps[3].code, 'zz');

  const searched = filterHeroApps(apps, 'تليجرام');
  assert.equal(searched.length, 1);
  assert.equal(searched[0].code, 'tg');
});

test('parseHeroCountries and parseHeroServiceCountries parse both top-countries and getPrices formats', () => {
  const countries = parseHeroCountries({
    '16': { id: 16, eng: 'United Kingdom', visible: 1 },
    '187': { id: 187, eng: 'USA', visible: 1 },
  });

  const fromTop = parseHeroServiceCountries(
    {
      '0': { country: 187, count: 120, price: 0.5 },
      '1': { country: 16, count: 0, price: 0.3 },
    },
    'wa',
    countries,
    20
  );

  assert.equal(fromTop.length, 2);
  // In-stock country sorted first
  assert.equal(fromTop[0].countryId, '187');
  assert.equal(fromTop[0].sellPrice, 0.6);
  assert.match(fromTop[0].arabicCountryName, /الولايات المتحدة/);
  assert.equal(fromTop[1].countryId, '16');

  const fromPrices = parseHeroServiceCountries(
    {
      '16': { wa: { cost: 0.4, count: 55 } },
      '187': { wa: { cost: 0.6, count: 90 } },
    },
    'wa',
    countries,
    25
  );
  assert.equal(fromPrices.length, 2);
  assert.equal(fromPrices[0].countryId, '16');
  assert.equal(fromPrices[0].sellPrice, 0.5);
});

test('parseJapServices and filterJapServices parse JAP v2 payload and filter cleanly', () => {
  const raw = [
    {
      service: '101',
      name: 'Instagram Followers [Real]',
      type: 'Default',
      category: 'Instagram Followers',
      rate: '1.50',
      min: '100',
      max: '50000',
      refill: true,
      cancel: false,
    },
    {
      service: '202',
      name: 'TikTok Views Instant',
      type: 'Default',
      category: 'TikTok Views',
      rate: '0.20',
      min: '1000',
      max: '1000000',
      refill: false,
      cancel: true,
    },
  ];

  const services = parseJapServices(raw, 20);
  assert.equal(services.length, 2);
  assert.equal(services[0].sellRate, 1.8);
  assert.equal(services[0].refill, true);

  assert.equal(filterJapServices(services, 'TikTok Views', '').length, 1);
  assert.equal(filterJapServices(services, 'all', '101').length, 1);
  assert.equal(filterJapServices(services, 'all', 'followers').length, 1);
});

test('provider error translators map NO_BALANCE and JAP funds errors into clear Arabic without provider names', () => {
  assert.match(translateHeroSmsError('NO_BALANCE'), /NO_BALANCE/);
  assert.doesNotMatch(translateHeroSmsError('NO_BALANCE'), /Hero-SMS|مزود/i);
  assert.match(translateHeroSmsError('NO_NUMBERS'), /لا تتوفر أرقام/);
  assert.match(translateJapError('Not enough funds on balance'), /الرصيد التشغيلي/);
  assert.doesNotMatch(translateJapError('Not enough funds on balance'), /JustAnotherPanel|JAP|مزود/i);
});
