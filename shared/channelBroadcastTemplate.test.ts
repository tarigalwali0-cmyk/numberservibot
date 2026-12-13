import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChannelBroadcastKeyboard,
  buildChannelBotLink,
  buildChannelServiceLink,
  DEFAULT_CHANNEL_BROADCAST_TEMPLATE,
  parseTelegramPreviewLine,
  renderChannelBroadcastMessage,
  resolveChannelBroadcastConfig,
} from './channelBroadcastTemplate';

test('resolveChannelBroadcastConfig returns clean defaults when settings are empty', () => {
  const cfg = resolveChannelBroadcastConfig({});
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.template, DEFAULT_CHANNEL_BROADCAST_TEMPLATE);
  assert.equal(cfg.orderButtonEnabled, true);
  assert.equal(cfg.botButtonEnabled, true);
  assert.equal(cfg.buttonLayout, 'row');
});

test('renderChannelBroadcastMessage substitutes {{service_name}}, {{price}}, {{button_link}}, and metadata tags', () => {
  const tpl = [
    '🔥 {{service_name}}',
    '💵 {{price}} | x{{quantity}} | #{{order_id}}',
    '🏭 {{provider}} · {{service_type}} · {{status}}',
    '👤 {{customer_name}}',
    '🔗 {{button_link}}',
    '🤖 {{bot_link}}',
  ].join('\n');

  const rendered = renderChannelBroadcastMessage(tpl, {
    orderId: 88,
    serviceId: 12,
    serviceName: 'رقم واتساب ألماني',
    apiType: 'sms',
    providerName: 'Hero-SMS',
    cost: 1.25,
    quantity: 1,
    status: 'completed',
    customerName: 'سالم',
    botUsername: '@my_custom_bot',
  });

  assert.match(rendered, /🔥 رقم واتساب ألماني/);
  assert.match(rendered, /💵 \$1\.25 \| x1 \| #88/);
  assert.match(rendered, /🏭 Hero-SMS · أرقام افتراضية \(SMS\) · ✅ مكتمل/);
  assert.match(rendered, /👤 سالم/);
  assert.match(rendered, /🔗 https:\/\/t\.me\/my_custom_bot\?start=svc_12/);
  assert.match(rendered, /🤖 https:\/\/t\.me\/my_custom_bot/);
});

test('buildChannelBroadcastKeyboard respects row vs stacked layout and button toggles', () => {
  const rowKb = buildChannelBroadcastKeyboard(
    {
      orderButtonEnabled: true,
      orderButtonLabel: '🛒 اطلب {{service_name}}',
      botButtonEnabled: true,
      botButtonLabel: '🤖 البوت',
      buttonLayout: 'row',
    },
    { botUsername: 'numberservicbot', serviceId: 5, serviceName: 'إنستغرام', priceUsd: 2.5 }
  );

  assert.equal(rowKb.length, 1);
  assert.equal(rowKb[0].length, 2);
  assert.equal(rowKb[0][0].text, '🛒 اطلب إنستغرام');
  assert.equal(rowKb[0][0].url, buildChannelServiceLink('numberservicbot', 5));
  assert.equal(rowKb[0][1].url, buildChannelBotLink('numberservicbot'));

  const stackedKb = buildChannelBroadcastKeyboard(
    {
      orderButtonEnabled: true,
      orderButtonLabel: '🛒 اطلب الآن',
      botButtonEnabled: true,
      botButtonLabel: '🤖 البوت',
      buttonLayout: 'stacked',
    },
    { botUsername: 'numberservicbot', serviceId: 5 }
  );
  assert.equal(stackedKb.length, 2);
  assert.equal(stackedKb[0].length, 1);
  assert.equal(stackedKb[1].length, 1);

  const disabledKb = buildChannelBroadcastKeyboard(
    {
      orderButtonEnabled: false,
      orderButtonLabel: '🛒 اطلب الآن',
      botButtonEnabled: false,
      botButtonLabel: '🤖 البوت',
      buttonLayout: 'row',
    },
    { botUsername: 'numberservicbot', serviceId: 5 }
  );
  assert.equal(disabledKb.length, 0);
});

test('parseTelegramPreviewLine splits bold, inline code, and links accurately', () => {
  const tokens = parseTelegramPreviewLine(
    'طلب *واتساب* بسعر `$0.50` عبر https://t.me/numberservicbot?start=svc_1 الآن'
  );
  assert.deepEqual(tokens, [
    { type: 'text', text: 'طلب ' },
    { type: 'bold', text: 'واتساب' },
    { type: 'text', text: ' بسعر ' },
    { type: 'code', text: '$0.50' },
    { type: 'text', text: ' عبر ' },
    {
      type: 'link',
      text: 'https://t.me/numberservicbot?start=svc_1',
      url: 'https://t.me/numberservicbot?start=svc_1',
    },
    { type: 'text', text: ' الآن' },
  ]);
});
