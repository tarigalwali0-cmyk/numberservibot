import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db.ts';
import { inferSmsCoordsFromName } from './smsOrderActions.ts';
import { importProviderServicesToBot } from './multiProviderCatalogService.ts';

test('preserves original 6 categories and 11 services IDs while adding new multi-provider categories and services', () => {
  const categories = db.getCategories();
  assert.ok(categories.length >= 10, `expected at least 10 categories, got ${categories.length}`);
  assert.equal(categories[0].id, 1);
  assert.equal(categories[0].name, 'أرقام واتساب وتفعيل SMS');

  const svc1 = db.getServiceById(1);
  assert.ok(svc1);
  assert.equal(svc1.name, 'رقم واتساب أمريكي (+1) مع كود تفعيل فوري');
  assert.equal(svc1.provider_name, 'Hero-SMS');

  const svc5 = db.getServiceById(5);
  assert.ok(svc5);
  assert.equal(svc5.name, 'متابعين إنستغرام مكس [ضمان 30 يوم]');
  assert.equal(svc5.price, 0.8);
  assert.equal(svc5.min_amount, 100);

  const activeServices = db.getActiveServices();
  assert.ok(activeServices.length >= 27, `expected at least 27 active services, got ${activeServices.length}`);
});

test('every newly integrated SMS and SMM provider has active catalog services', () => {
  const activeServices = db.getActiveServices();
  const providersPresent = new Set(activeServices.map((s) => s.provider_name).filter(Boolean));

  const expectedProviders = [
    'Hero-SMS',
    'SMSPool',
    'GrizzlySMS',
    '5sim',
    'Vak-SMS',
    'JustAnotherPanel',
    'Peakerr',
    'SMMKings',
    'BulkFollows',
  ];

  for (const prov of expectedProviders) {
    assert.ok(providersPresent.has(prov), `expected catalog to contain services from provider ${prov}`);
  }
});

test('inferSmsCoordsFromName maps all new SMS services and countries accurately', () => {
  assert.deepEqual(inferSmsCoordsFromName('رقم أمريكي Non-VoIP لتفعيل ChatGPT / OpenAI'), {
    smsCode: 'dr',
    countryId: '187',
    dialPrefix: '1',
  });
  assert.deepEqual(inferSmsCoordsFromName('رقم أمريكي Non-VoIP لتفعيل PayPal والبنوك'), {
    smsCode: 'ts',
    countryId: '187',
    dialPrefix: '1',
  });
  assert.deepEqual(inferSmsCoordsFromName('رقم ألماني (+49) لتفعيل Google / Gmail'), {
    smsCode: 'go',
    countryId: '43',
    dialPrefix: '49',
  });
  assert.deepEqual(inferSmsCoordsFromName('رقم بريطاني (+44) لتفعيل Discord ومنصة X'), {
    smsCode: 'ds',
    countryId: '16',
    dialPrefix: '44',
  });
  assert.deepEqual(inferSmsCoordsFromName('رقم كندي (+1) لتفعيل واتساب وتليجرام'), {
    smsCode: 'tg',
    countryId: '36',
    dialPrefix: '1',
  });
  assert.deepEqual(inferSmsCoordsFromName('رقم هولندي (+31) لتفعيل سناب شات وإنستغرام'), {
    smsCode: 'fu',
    countryId: '48',
    dialPrefix: '31',
  });
  assert.deepEqual(inferSmsCoordsFromName('رقم اقتصادي لتفعيل تيك توك وفيسبوك'), {
    smsCode: 'lf',
    countryId: '0',
    dialPrefix: '7',
  });
  assert.deepEqual(inferSmsCoordsFromName('رقم إندونيسي (+62) اقتصادي لتفعيل واتساب'), {
    smsCode: 'wa',
    countryId: '6',
    dialPrefix: '62',
  });
});

test('importProviderServicesToBot imports live API services and prevents duplicates', () => {
  const first = importProviderServicesToBot('fivesim', [
    { id: 'whatsapp_test_import', name: 'WhatsApp Live', price: 0.45 },
    { id: 'telegram_test_import', name: 'Telegram Live', price: 0.35 },
  ]);
  assert.equal(first.ok, true);
  assert.equal(first.addedCount, 2);
  assert.equal(first.skippedCount, 0);

  const second = importProviderServicesToBot('fivesim', [
    { id: 'whatsapp_test_import', name: 'WhatsApp Live', price: 0.45 },
  ]);
  assert.equal(second.ok, true);
  assert.equal(second.addedCount, 0);
  assert.equal(second.skippedCount, 1);
});
