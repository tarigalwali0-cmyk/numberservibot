import assert from 'node:assert/strict';
import test from 'node:test';
import { Telegraf } from 'telegraf';
import {
  setAllSmsEndpointMappingsActive,
  SmsProviderService,
  validateAllowlistedSmsEndpoint,
  validateSmsParameterId,
  type ISmsProviderClient,
  type SmsEndpointMapping,
} from '../services/smsProviderAbstraction.ts';
import { buildTelegrafKeyboardRows } from './baseController.ts';
import { SmsServiceBotController } from './telegrafBot.ts';

const testMappings: SmsEndpointMapping[] = [
  {
    id: 'map_1',
    buttonLabel: '🇸🇦 WhatsApp KSA',
    providerId: 'grizzlysms',
    providerName: 'GrizzlySMS',
    endpointUrl: 'https://api.grizzlysms.com/stubs/handler_api.php',
    protocol: 'sms-activate-compat',
    country_id: '53',
    countryName: 'Saudi Arabia',
    service_id: 'wa',
    serviceName: 'WhatsApp',
    priceUsd: 1.5,
    rowWidth: 'full',
    commandCallback: 'buy_sms:grizzlysms:wa:53',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'map_2',
    buttonLabel: '🇺🇸 Telegram US',
    providerId: 'smspool',
    providerName: 'SMSPool',
    endpointUrl: 'https://api.smspool.net',
    protocol: 'smspool-rest',
    country_id: '187',
    countryName: 'USA',
    service_id: 'tg',
    serviceName: 'Telegram',
    priceUsd: 0.9,
    rowWidth: 'half',
    commandCallback: 'buy_sms:smspool:tg:187',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'map_3',
    buttonLabel: '🇬🇧 WhatsApp UK',
    providerId: 'herosms',
    providerName: 'Hero-SMS',
    endpointUrl: 'https://hero-sms.com/stubs/handler_api.php',
    protocol: 'sms-activate-compat',
    country_id: '16',
    countryName: 'UK',
    service_id: 'wa',
    serviceName: 'WhatsApp',
    priceUsd: 0.75,
    rowWidth: 'half',
    commandCallback: 'buy_sms:herosms:wa:16',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

test('validateAllowlistedSmsEndpoint accepts allowlisted HTTPS hosts and blocks SSRF/private URLs', () => {
  const valid = validateAllowlistedSmsEndpoint(
    'https://api.grizzlysms.com/stubs/handler_api.php',
    'grizzlysms'
  );
  assert.equal(valid.provider.id, 'grizzlysms');

  assert.throws(() => validateAllowlistedSmsEndpoint('http://api.grizzlysms.com/stubs/handler_api.php', 'grizzlysms'));
  assert.throws(() => validateAllowlistedSmsEndpoint('https://127.0.0.1/admin', 'grizzlysms'));
  assert.throws(() => validateAllowlistedSmsEndpoint('https://169.254.169.254/latest/meta-data/', 'grizzlysms'));
  assert.throws(() => validateAllowlistedSmsEndpoint('https://evil.example.com/api', 'grizzlysms'));
});

test('validateSmsParameterId validates strict alphanumeric country_id and service_id', () => {
  assert.equal(validateSmsParameterId('53', 'country_id'), '53');
  assert.equal(validateSmsParameterId('wa_vip-1', 'service_id'), 'wa_vip-1');
  assert.throws(() => validateSmsParameterId('../etc', 'service_id'));
  assert.throws(() => validateSmsParameterId('53&action=bad', 'country_id'));
});

test('SmsProviderService builds parameterized purchase requests across SMS protocols', () => {
  const svc = new SmsProviderService();

  const grizzly = svc.buildPurchaseRequestPreview({
    providerId: 'grizzlysms',
    country_id: '53',
    service_id: 'wa',
  });
  assert.equal(grizzly.method, 'GET');
  assert.equal(grizzly.queryParams.service, 'wa');
  assert.equal(grizzly.queryParams.country, '53');
  assert.equal(grizzly.queryParams.action, 'getNumber');

  const smspool = svc.buildPurchaseRequestPreview({
    providerId: 'smspool',
    country_id: '187',
    service_id: 'tg',
  });
  assert.equal(smspool.method, 'POST');
  assert.equal(smspool.bodyParams.service, 'tg');
  assert.equal(smspool.bodyParams.country, '187');

  const fivesim = svc.buildPurchaseRequestPreview({
    providerId: 'fivesim',
    country_id: 'usa',
    service_id: 'whatsapp',
  });
  assert.ok(fivesim.endpointUrl.endsWith('/user/buy/activation/usa/any/whatsapp'));
});

test('Telegraf BaseBotController handles /start, /buy <service_id> <country_id>, and callback actions', async () => {
  const purchaseCalls: Array<{ providerId: string; country_id: string; service_id: string }> = [];
  const mockSmsClient: ISmsProviderClient = {
    async purchaseNumber(params) {
      purchaseCalls.push({
        providerId: params.providerId,
        country_id: params.country_id,
        service_id: params.service_id,
      });
      return {
        ok: true,
        providerLive: true,
        providerId: params.providerId,
        providerName: 'GrizzlySMS',
        activationId: 'ACT-9901',
        phoneNumber: '966501234567',
      };
    },
    async getSmsCode() {
      return { ok: true, status: 'received', code: '482910' };
    },
    async cancelActivation() {
      return { ok: true };
    },
    buildPurchaseRequestPreview(params) {
      return new SmsProviderService().buildPurchaseRequestPreview(params);
    },
  };

  const bot = new Telegraf('123456:TEST_TOKEN');
  bot.botInfo = {
    id: 1,
    is_bot: true,
    first_name: 'TestSmsBot',
    username: 'test_sms_bot',
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  };

  const sentMessages: Array<{ text: string; extra?: unknown }> = [];
  const cbAnswers: string[] = [];

  // Register spy middleware before controller routes to capture replies offline
  bot.use(async (ctx, next) => {
    const ctxAny = ctx as unknown as {
      reply: (text: string, extra?: unknown) => Promise<unknown>;
      answerCbQuery: (text?: string) => Promise<boolean>;
    };
    ctxAny.reply = async (text, extra) => {
      sentMessages.push({ text, extra });
      return { message_id: sentMessages.length, chat: { id: 1001 }, text };
    };
    ctxAny.answerCbQuery = async (text) => {
      if (text) cbAnswers.push(text);
      return true;
    };
    await next();
  });

  const controller = new SmsServiceBotController(bot, {
    smsClient: mockSmsClient,
    getMappings: () => testMappings,
  });
  controller.register();

  // 1. Test keyboard row packing (1 full row + 1 row of 2 half buttons)
  const packed = buildTelegrafKeyboardRows(testMappings);
  assert.equal(packed.length, 2);
  assert.equal(packed[0].length, 1);
  assert.equal(packed[1].length, 2);

  // 2. Dispatch /start update into Telegraf
  await bot.handleUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      date: 1700000000,
      chat: { id: 1001, type: 'private', first_name: 'Tester' },
      from: { id: 1001, is_bot: false, first_name: 'Tester' },
      text: '/start',
      entities: [{ offset: 0, length: 6, type: 'bot_command' }],
    },
  });
  assert.ok(sentMessages.some((m) => m.text.includes('Telegraf Controller')));

  // 3. Dispatch /buy wa 53 grizzlysms update into Telegraf
  await bot.handleUpdate({
    update_id: 2,
    message: {
      message_id: 2,
      date: 1700000001,
      chat: { id: 1001, type: 'private', first_name: 'Tester' },
      from: { id: 1001, is_bot: false, first_name: 'Tester' },
      text: '/buy wa 53 grizzlysms',
      entities: [{ offset: 0, length: 4, type: 'bot_command' }],
    },
  });

  assert.equal(purchaseCalls.length, 1);
  assert.deepEqual(purchaseCalls[0], {
    providerId: 'grizzlysms',
    country_id: '53',
    service_id: 'wa',
  });
  const buyReply = sentMessages.find((m) => m.text.includes('ACT-9901'));
  assert.ok(buyReply);
  const inlineRows = (
    buyReply.extra as {
      reply_markup?: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
    }
  )?.reply_markup?.inline_keyboard;
  assert.ok(inlineRows);
  const actionLabels = inlineRows.flat().map((b) => b.text);
  assert.equal(actionLabels.length, 5);
  assert.ok(actionLabels[0].includes('استلام الكود'));
  assert.ok(actionLabels[1].includes('تغيير الرقم'));
  assert.ok(actionLabels[2].includes('الغاء شراء الرقم'));
  assert.ok(actionLabels[3].includes('نسخ الرقم'));
  assert.ok(actionLabels[4].includes('رجوع'));

  // 4. Dispatch copy_sms & back_sms callbacks
  await bot.handleUpdate({
    update_id: 20,
    callback_query: {
      id: 'cb-copy',
      from: { id: 1001, is_bot: false, first_name: 'Tester' },
      chat_instance: 'ci-1',
      data: 'copy_sms:grizzlysms:ACT-9901',
      message: {
        message_id: 2,
        date: 1700000001,
        chat: { id: 1001, type: 'private', first_name: 'Tester' },
        text: 'purchased',
      },
    },
  });
  assert.ok(sentMessages.some((m) => m.text.includes('+966501234567')));

  await bot.handleUpdate({
    update_id: 21,
    callback_query: {
      id: 'cb-back',
      from: { id: 1001, is_bot: false, first_name: 'Tester' },
      chat_instance: 'ci-1',
      data: 'back_sms',
      message: {
        message_id: 2,
        date: 1700000001,
        chat: { id: 1001, type: 'private', first_name: 'Tester' },
        text: 'purchased',
      },
    },
  });

  // 5. Dispatch parameterized inline button callback buy_sms:smspool:tg:187
  await bot.handleUpdate({
    update_id: 3,
    callback_query: {
      id: 'cb-1',
      from: { id: 1001, is_bot: false, first_name: 'Tester' },
      chat_instance: 'ci-1',
      data: 'buy_sms:smspool:tg:187',
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 1001, type: 'private', first_name: 'Tester' },
        text: 'menu',
      },
    },
  });
  assert.equal(purchaseCalls.length, 2);
  assert.deepEqual(purchaseCalls[1], {
    providerId: 'smspool',
    country_id: '187',
    service_id: 'tg',
  });
  assert.ok(cbAnswers.length >= 3);

  // 6. Test controller dry-run command verification
  const dryRun = await controller.testParameterizedCommand({
    providerId: 'grizzlysms',
    country_id: '53',
    service_id: 'wa',
    liveExecute: false,
  });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.requestPreview?.queryParams.country, '53');
  assert.equal(dryRun.requestPreview?.queryParams.service, 'wa');
});

test('setAllSmsEndpointMappingsActive bulk toggles all SMS endpoint mappings active/inactive', () => {
  const deactivated = setAllSmsEndpointMappingsActive(false);
  assert.ok(deactivated.length > 0);
  assert.ok(deactivated.every((m) => m.isActive === false));

  const reactivated = setAllSmsEndpointMappingsActive(true);
  assert.equal(reactivated.length, deactivated.length);
  assert.ok(reactivated.every((m) => m.isActive === true));
});
