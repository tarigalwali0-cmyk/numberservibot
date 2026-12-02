import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createToastItem,
  dismissToast,
  enqueueToast,
  getDefaultToastDuration,
  getDefaultToastTitle,
  MAX_VISIBLE_TOASTS,
} from './toastQueue';

test('createToastItem applies semantic default titles and durations per toast type', () => {
  const successToast = createToastItem('t1', 'تم حفظ الإعدادات', 'success', undefined, 1000);
  assert.equal(successToast.type, 'success');
  assert.equal(successToast.title, getDefaultToastTitle('success'));
  assert.equal(successToast.duration, getDefaultToastDuration('success'));
  assert.equal(successToast.dismissible, true);

  const errorToast = createToastItem('t2', 'رصيدك غير كافٍ', 'error', undefined, 1001);
  assert.equal(errorToast.type, 'error');
  assert.equal(errorToast.title, 'حدث خطأ');
  assert.equal(errorToast.duration, 6000);

  const infoToast = createToastItem('t3', 'تم النسخ إلى الحافظة', 'info', { title: 'تم النسخ', duration: 2500 }, 1002);
  assert.equal(infoToast.type, 'info');
  assert.equal(infoToast.title, 'تم النسخ');
  assert.equal(infoToast.duration, 2500);
});

test('createToastItem supports object-only options signature and persistent duration (0)', () => {
  const custom = createToastItem(
    't4',
    'تحقق من رصيد المزود',
    { type: 'warning', title: 'تحذير الرصيد', duration: 0, dismissible: false },
    undefined,
    2000
  );
  assert.equal(custom.type, 'warning');
  assert.equal(custom.title, 'تحذير الرصيد');
  assert.equal(custom.duration, 0);
  assert.equal(custom.dismissible, false);
});

test('enqueueToast deduplicates identical active messages and enforces max visible limit', () => {
  let queue = [
    createToastItem('1', 'رسالة 1', 'info'),
    createToastItem('2', 'رسالة 2', 'success'),
  ];

  // Duplicate type + message replaces older entry and moves to latest
  queue = enqueueToast(queue, createToastItem('3', 'رسالة 1', 'info'), MAX_VISIBLE_TOASTS);
  assert.equal(queue.length, 2);
  assert.equal(queue[1].id, '3');

  // Exceeding maxVisible trims oldest entries
  for (let i = 4; i <= 10; i++) {
    queue = enqueueToast(queue, createToastItem(String(i), `رسالة ${i}`, 'success'), 3);
  }
  assert.equal(queue.length, 3);
  assert.deepEqual(
    queue.map((t) => t.id),
    ['8', '9', '10']
  );

  // Dismiss removes specific toast
  queue = dismissToast(queue, '9');
  assert.deepEqual(
    queue.map((t) => t.id),
    ['8', '10']
  );
});
