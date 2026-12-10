import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFallbackSmmCatalog,
  buildFallbackSmsAppsCatalog,
  buildFallbackSmsCountries,
  filterAndPaginateCatalog,
  mergeAndFilterAllProviderCatalogs,
  parseFiveSimProductPrices,
  parseFiveSimProducts,
  parseSmmV2Catalog,
  parseSmsPoolServices,
  parseSmsPoolSuggestedCountries,
  type ProviderCatalogServiceItem,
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

  const byProvider = filterAndPaginateCatalog(items, { q: 'peakerr', page: 1, limit: 10 });
  assert.equal(byProvider.filteredTotal, 2);
});

test('buildFallbackSmsAppsCatalog, buildFallbackSmsCountries, and buildFallbackSmmCatalog generate marked preview items', () => {
  const smsApps = buildFallbackSmsAppsCatalog('grizzlysms', 'GrizzlySMS', [
    { code: 'wa', name: 'WhatsApp', arabicName: 'واتساب' },
  ]);
  assert.equal(smsApps.length, 1);
  assert.equal(smsApps[0].liveApi, false);
  assert.equal(smsApps[0].isFallbackPreview, true);
  assert.equal(smsApps[0].categoryType, 'sms');

  const countries = buildFallbackSmsCountries('vaksms', 25);
  assert.ok(countries.length >= 10);
  assert.equal(countries[0].countryId, 'us');
  assert.ok(countries[0].sellPrice > countries[0].cost);

  const smm = buildFallbackSmmCatalog('bulkfollows', 'BulkFollows', 20);
  assert.ok(smm.length >= 10);
  assert.equal(smm[0].liveApi, false);
  assert.equal(smm[0].isFallbackPreview, true);
  assert.equal(smm[0].categoryType, 'smm');
  assert.ok(smm[0].sellPrice > smm[0].basePrice);
});

test('mergeAndFilterAllProviderCatalogs deduplicates and filters across all providers, types, and import status', () => {
  const items: ProviderCatalogServiceItem[] = [
    {
      id: 'wa',
      providerId: 'herosms',
      providerName: 'Hero-SMS',
      categoryType: 'sms',
      name: 'واتساب',
      englishName: 'WhatsApp',
      category: 'تفعيل SMS فوري',
      basePrice: 0,
      sellPrice: 0,
      currency: 'USD',
      imported: true,
    },
    // Duplicate same providerId + id (different case)
    {
      id: 'WA',
      providerId: 'herosms',
      providerName: 'Hero-SMS',
      categoryType: 'sms',
      name: 'واتساب مكرر',
      category: 'تفعيل SMS فوري',
      basePrice: 0,
      sellPrice: 0,
      currency: 'USD',
      imported: false,
    },
    {
      id: 'wa',
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
      categoryType: 'sms',
      name: 'واتساب',
      englishName: 'WhatsApp',
      category: 'تفعيل SMS فوري',
      basePrice: 0,
      sellPrice: 0,
      currency: 'USD',
      imported: false,
    },
    {
      id: '501',
      providerId: 'peakerr',
      providerName: 'Peakerr',
      categoryType: 'smm',
      name: 'Instagram Likes HQ',
      category: 'Instagram',
      basePrice: 0.4,
      sellPrice: 0.5,
      currency: 'USD',
      imported: false,
    },
  ];

  const all = mergeAndFilterAllProviderCatalogs(items, {});
  assert.equal(all.total, 3);
  assert.equal(all.importedTotal, 1);
  assert.equal(all.smsTotal, 2);
  assert.equal(all.smmTotal, 1);

  const onlySmm = mergeAndFilterAllProviderCatalogs(items, { serviceType: 'smm' });
  assert.equal(onlySmm.filteredTotal, 1);
  assert.equal(onlySmm.items[0].providerId, 'peakerr');

  const onlyNotImported = mergeAndFilterAllProviderCatalogs(items, {
    serviceType: 'sms',
    importedFilter: 'not_imported',
  });
  assert.equal(onlyNotImported.filteredTotal, 1);
  assert.equal(onlyNotImported.items[0].providerId, 'grizzlysms');

  const searchProvider = mergeAndFilterAllProviderCatalogs(items, { q: 'grizzly' });
  assert.equal(searchProvider.filteredTotal, 1);
  assert.equal(searchProvider.items[0].providerId, 'grizzlysms');
});
