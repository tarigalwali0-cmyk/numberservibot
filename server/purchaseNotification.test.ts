import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPublicChannelPurchaseMessage,
  getOrderStatusLabel,
  getServiceTypeLabel,
} from './purchaseNotification';

test('getOrderStatusLabel maps all order statuses to Arabic labels', () => {
  assert.equal(getOrderStatusLabel('pending'), '⏳ قيد الانتظار');
  assert.equal(getOrderStatusLabel('processing'), '⚙️ قيد التنفيذ');
  assert.equal(getOrderStatusLabel('completed'), '✅ مكتمل');
  assert.equal(getOrderStatusLabel('cancelled'), '❌ ملغي ومسترد');
});

test('getServiceTypeLabel maps api types accurately', () => {
  assert.equal(getServiceTypeLabel('sms'), 'أرقام افتراضية (SMS)');
  assert.equal(getServiceTypeLabel('smm'), 'خدمات سوشيال ميديا (SMM)');
  assert.equal(getServiceTypeLabel('manual'), 'تنفيذ مباشر');
});

test('formatPublicChannelPurchaseMessage includes service type, price, quantity, and status', () => {
  const msg = formatPublicChannelPurchaseMessage({
    orderId: 42,
    serviceName: 'متابعين إنستغرام مكس [ضمان 30 يوم]',
    apiType: 'smm',
    cost: 4,
    quantity: 500,
    status: 'processing',
  });

  assert.match(msg, /#42/);
  assert.match(msg, /نوع الخدمة: متابعين إنستغرام مكس \[ضمان 30 يوم\] \(خدمات سوشيال ميديا \(SMM\)\)/);
  assert.match(msg, /السعر: \$4\.00/);
  assert.match(msg, /الكمية: 500/);
  assert.match(msg, /الحالة: ⚙️ قيد التنفيذ/);
});

test('formatPublicChannelPurchaseMessage formats SMS virtual number purchase cleanly', () => {
  const msg = formatPublicChannelPurchaseMessage({
    orderId: 7,
    serviceName: 'رقم واتساب أمريكي (+1)',
    apiType: 'sms',
    cost: 0.5,
    quantity: 1,
    status: 'completed',
  });

  assert.match(msg, /أرقام افتراضية \(SMS\)/);
  assert.match(msg, /\$0\.50/);
  assert.match(msg, /الكمية: 1/);
  assert.match(msg, /✅ مكتمل/);
});
