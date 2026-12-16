import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_CURRENCIES,
  convertUsdToCurrency,
  formatCurrencyAmount,
  formatCurrencyNumericValue,
  parseCurrenciesJson,
  resolveCurrencyFromList,
  validateCurrencyInput,
} from './currencies.ts';
import { renderReplyTemplate } from './botMenuTemplates.ts';
import { createDatabaseInstance } from '../server/db.ts';

test('DEFAULT_CURRENCIES includes USD, SAR, YER_N, and YER_S with expected defaults', () => {
  const codes = DEFAULT_CURRENCIES.map((c) => c.code);
  assert.deepEqual(codes, ['USD', 'SAR', 'YER_N', 'YER_S']);
  assert.equal(DEFAULT_CURRENCIES[0].isDefault, true);
  assert.equal(DEFAULT_CURRENCIES[0].ratePerUsd, 1);
});

test('convertUsdToCurrency and formatCurrencyAmount format USD, SAR, and YER cleanly', () => {
  const usd = DEFAULT_CURRENCIES[0];
  const yerN = DEFAULT_CURRENCIES[2];
  const yerS = DEFAULT_CURRENCIES[3];

  assert.equal(formatCurrencyAmount(1.5, usd), '$1.50');
  assert.equal(formatCurrencyNumericValue(0.7, yerN), '374.50');
  assert.equal(formatCurrencyAmount(0.7, yerN), '374.50 ريال 🇾🇪');
  assert.equal(convertUsdToCurrency(2, yerS), 3240);
  assert.equal(formatCurrencyAmount(2, yerS), '3240.00 ريال.ج');
});

test('renderReplyTemplate converts {price}, ${price}, {balance}, and {currency} dynamically', () => {
  const yerN = DEFAULT_CURRENCIES[2];
  const usd = DEFAULT_CURRENCIES[0];
  const template =
    'الخدمة: {service_name}\n💲 السعر: ${price}\n💳 رصيدك: ${balance}\nالعملة: {currency}';

  const yerOutput = renderReplyTemplate(template, {
    serviceName: 'واتساب أمريكي',
    price: 0.7,
    balance: 0.015,
    currency: yerN,
  });
  assert.ok(yerOutput?.includes('💲 السعر: 374.50 ريال 🇾🇪'));
  assert.ok(yerOutput?.includes('💳 رصيدك: 8.03 ريال 🇾🇪'));
  assert.ok(yerOutput?.includes('العملة: ريال 🇾🇪'));

  const usdOutput = renderReplyTemplate(template, {
    serviceName: 'واتساب أمريكي',
    price: 0.7,
    balance: 1.5,
    currency: usd,
  });
  assert.ok(usdOutput?.includes('💲 السعر: $0.70'));
  assert.ok(usdOutput?.includes('💳 رصيدك: $1.50'));
  assert.ok(usdOutput?.includes('العملة: $'));
});

test('validateCurrencyInput and parseCurrenciesJson enforce invariants', () => {
  const invalidRate = validateCurrencyInput({
    code: 'EGP',
    name: 'جنيه مصري',
    symbol: 'ج.م',
    ratePerUsd: -5,
  });
  assert.equal(invalidRate.ok, false);

  const valid = validateCurrencyInput({
    code: 'egp',
    name: 'جنيه مصري 🇪🇬',
    symbol: 'ج.م',
    ratePerUsd: 49.5,
    decimals: 2,
    symbolPosition: 'suffix',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.normalized.code, 'EGP');
    assert.equal(valid.normalized.ratePerUsd, 49.5);
  }

  const parsed = parseCurrenciesJson(
    JSON.stringify([{ code: 'SAR', name: 'ريال', symbol: 'ر.س', ratePerUsd: 3.75 }])
  );
  // USD is always guaranteed to exist and single default currency is enforced
  assert.ok(parsed.some((c) => c.code === 'USD'));
  assert.equal(parsed.filter((c) => c.isDefault).length, 1);

  const resolvedInactive = resolveCurrencyFromList(
    [
      { ...DEFAULT_CURRENCIES[0], isDefault: true },
      { ...DEFAULT_CURRENCIES[1], isActive: false },
    ],
    'SAR'
  );
  assert.equal(resolvedInactive.code, 'USD');
});

test('Database persists custom currencies and user preferred_currency across restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'currency-persist-'));
  const dbPath = path.join(tmpDir, 'bot.db');
  const backupPath = path.join(tmpDir, 'backup.json');

  const db1 = createDatabaseInstance(dbPath, backupPath);
  const upserted = db1.upsertCurrency({
    code: 'EGP',
    name: 'جنيه مصري 🇪🇬',
    symbol: 'ج.م',
    buttonLabel: 'جنيه مصري 🇪🇬 (ج.م)',
    ratePerUsd: 50,
    decimals: 2,
    symbolPosition: 'suffix',
    isActive: true,
    isDefault: false,
  });
  assert.equal(upserted.ok, true);

  const prefRes = db1.setUserPreferredCurrency(500100200, 'YER_N');
  assert.ok(prefRes);
  assert.equal(prefRes?.currency.code, 'YER_N');
  db1.closePersistence();

  const db2 = createDatabaseInstance(dbPath, backupPath);
  const loadedCurrencies = db2.getCurrencies(true);
  assert.ok(loadedCurrencies.some((c) => c.code === 'EGP' && c.ratePerUsd === 50));
  assert.equal(db2.getUserCurrency(500100200).code, 'YER_N');
  assert.equal(db2.getUser(500100200)?.preferred_currency, 'YER_N');
  db2.closePersistence();

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

import {
  formatUsdPrice,
  parseLocalizedNumber,
  roundUsdPrecision,
} from './currencies.ts';

test('roundUsdPrecision, formatUsdPrice, and parseLocalizedNumber support 5-decimal pricing accurately', () => {
  assert.equal(roundUsdPrecision(0.00111), 0.00111);
  assert.equal(roundUsdPrecision(0.001114), 0.00111);
  assert.equal(roundUsdPrecision(0.001116), 0.00112);
  assert.equal(formatUsdPrice(0.00111), '0.00111');
  assert.equal(formatUsdPrice(0.00001), '0.00001');
  assert.equal(formatUsdPrice(1.5), '1.50');
  assert.equal(formatUsdPrice(0), '0.00');

  assert.equal(parseLocalizedNumber('0.00111'), 0.00111);
  assert.equal(parseLocalizedNumber('٠٫٠٠١١١'), 0.00111);
  assert.equal(parseLocalizedNumber('٥٬٣٥٠'), 5350);

  const cur5 = validateCurrencyInput({
    code: 'MICRO',
    name: 'دولار دقيق',
    symbol: '$',
    ratePerUsd: 1,
    decimals: 5,
    symbolPosition: 'prefix',
  });
  assert.equal(cur5.ok, true);
  if (cur5.ok) {
    assert.equal(cur5.normalized.decimals, 5);
    assert.equal(formatCurrencyAmount(0.00111, cur5.normalized), '$0.00111');
  }
});

