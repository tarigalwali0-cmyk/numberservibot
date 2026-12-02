import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterAndPaginateCatalog,
  parseFiveSimProductPrices,
  parseFiveSimProducts,
  parseSmmV2Catalog,
  parseSmsPoolServices,
  parseSmsPoolSuggestedCountries,
} from './multiProviderCatalog.ts';

test('parseFiveSimProducts parses live 5sim dictionary and prioritizes popular apps', () => {
  const raw = {
    randomapp: { Category: 'activation', Qty: 500000, Price: 0.15 },
    whatsapp: { Category: 'activation', Qty: 10000, Price: 0.5 },
    telegram: { Category: 'activation', Qty: 20000, Price: 0.25 },
  };
  const parsed = parseFiveSimProducts(raw, 20);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].id, 'whatsapp');
  assert.equal(parsed[0].sellPrice, 0.6);
  assert.equal(parsed[1].id, 'telegram');
  assert.equal(parsed[1].sellPrice, 0.3);
  assert.equal(parsed[2].id, 'randomapp');
});

test('parseFiveSimProductPrices aggregates stock and picks lowest available operator price per country', () => {
  const raw = {
    whatsapp: {
      usa: {
        virtual21: { cost: 1.0, count: 50 },
        virtual34: { cost: 0.8, count: 120 },
      },
      emptycountry: {
        virtual1: { cost: 0.2, count: 0 },
      },
    },
  };
  const countries = parseFiveSimProductPrices(raw, 'whatsapp', 25);
  assert.equal(countries.length, 1);
  assert.equal(countries[0].countryId, 'usa');
  assert.equal(countries[0].operator, 'virtual34');
  assert.equal(countries[0].count, 170);
  assert.equal(countries[0].sellPrice, 1.0);
});

test('parseSmsPoolServices and parseSmsPoolSuggestedCountries parse live SMSPool API payloads', () => {
  const services = parseSmsPoolServices([
    { ID: 1, name: '1688', favourite: 0 },
    { ID: 1012, name: 'WhatsApp', favourite: 1 },
    { ID: 900, name: 'OpenAI / ChatGPT', favourite: 0 },
  ]);
  assert.equal(services.length, 3);
  assert.equal(services[0].name, 'WhatsApp');
  assert.equal(services[1].name, 'OpenAI / ChatGPT');

  const countries = parseSmsPoolSuggestedCountries(
    [
      { pool: 7, country_id: 1, name: 'United States', short_name: 'US', price: '1.50' },
      { pool: 3, country_id: 1, name: 'United States', short_name: 'US', price: '1.20' },
      { pool: 7, country_id: 2, name: 'United Kingdom', short_name: 'GB', price: '0.80' },
    ],
    20
  );
  assert.equal(countries.length, 2);
  assert.equal(countries[0].countryName, 'United Kingdom');
  assert.equal(countries[0].sellPrice, 0.96);
  assert.equal(countries[1].countryName, 'United States');
  assert.equal(countries[1].cost, 1.2);
  assert.equal(countries[1].operator, 'Pool #3');
});

test('parseSmmV2Catalog and filterAndPaginateCatalog handle SMM providers and search/pagination', () => {
  const items = parseSmmV2Catalog(
    [
      { service: 101, name: 'YouTube Views HQ', type: 'Default', category: 'YouTube', rate: '1.00', min: '100', max: '50000', refill: true },
      { service: 102, name: 'X Followers Fast', type: 'Default', category: 'Twitter / X', rate: '2.00', min: '50', max: '10000', refill: false },
    ],
    'peakerr',
    'Peakerr',
    20
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].providerName, 'Peakerr');
  assert.equal(items[0].sellPrice, 1.2);

  const pageRes = filterAndPaginateCatalog(items, { q: 'youtube', page: 1, limit: 10 });
  assert.equal(pageRes.filteredTotal, 1);
  assert.equal(pageRes.items[0].id, '101');
});
