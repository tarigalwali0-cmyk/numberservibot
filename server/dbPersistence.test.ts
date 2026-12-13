import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabaseInstance } from './db.ts';
import { simulateTelegramBotStep } from '../src/utils/botStructureStudio.ts';

function makeTempDbPath(name: string): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bot-db-test-${name}-`));
  return { dir, file: path.join(dir, 'test.db') };
}

test('SQLite persistence preserves root submenus, nested child buttons, newly created services, and edits across restarts', () => {
  const tmp = makeTempDbPath('nested-buttons');
  try {
    const db1 = createDatabaseInstance(tmp.file);

    // 1. Add root submenu button
    const rootSubmenu = db1.addBotButton({
      label: '🚀 بدء طلبية رشق جديدة',
      target_type: 'submenu',
      target_value: 'اختر المنصة المطلوبة:',
      reply_message: 'اختر المنصة المطلوبة:',
      row_width: 'full',
      is_active: true,
    });

    // 2. Add nested submenu inside root
    const igSubmenu = db1.addBotButton({
      label: '📸 إنستقرام Instagram',
      target_type: 'submenu',
      target_value: 'اختر خدمة إنستقرام:',
      reply_message: 'اختر خدمة إنستقرام:',
      parent_button_id: rootSubmenu.id,
      row_width: 'full',
      is_active: true,
    });

    // 3. Create a brand new service and link a child button to it
    const catId = db1.addCategory('قسم اختبار الرشق', '🔥', 'خدمات رشق مخصصة');
    const newSvcId = db1.addService(
      catId,
      'متابعين إنستقرام ثابت [VIP]',
      'سرعة فائقة مع ضمان 30 يوم',
      1.85,
      100,
      50000,
      'smm',
      '9988',
      'Peakerr',
      'أهلاً {user_name}! خدمة {service_name} بسعر ${price}.'
    );

    const childSvcBtn = db1.addBotButton({
      label: '👤 متابعين ثابت VIP',
      target_type: 'service',
      target_value: String(newSvcId),
      reply_message: 'تفاصيل مخصصة: {service_name} — ${price}',
      parent_button_id: igSubmenu.id,
      row_width: 'half',
      is_active: true,
    });

    // 4. Create a hidden service in an inactive category and batch-link it to verify auto-activation & persistence
    const hiddenCatId = db1.addCategory('قسم مخفي مؤقتاً', '🔒', 'قسم مخفي');
    const hiddenSvcId = db1.addService(
      hiddenCatId,
      'خدمة لايكات تيك توك',
      'لايكات سريعة',
      0.4,
      50,
      10000,
      'smm',
      '4455',
      'BulkFollows'
    );
    db1.toggleServiceVisibility(hiddenSvcId);
    db1.toggleCategoryVisibility(hiddenCatId);

    const batchRes = db1.linkServicesToSubmenuButton(igSubmenu.id, [hiddenSvcId, newSvcId], {
      rowWidth: 'half',
      activateHiddenTargets: true,
    });
    assert.equal(batchRes.ok, true);
    assert.equal(batchRes.addedButtons.length, 1); // hiddenSvcId added, newSvcId skipped (already linked)
    assert.deepEqual(batchRes.activatedServiceIds, [hiddenSvcId]);

    db1.setSetting('welcome_text', 'أهلاً بك في بوت الاختبار المحفوظ!');
    db1.updateDefaultSystemButton('nav', 'back_main', { label: '🏠 الرئيسية' });
    const saveResult = db1.saveAllToDatabase();
    assert.equal(saveResult.ok, true);
    assert.equal(saveResult.persistent, true);
    assert.equal(saveResult.counts.botButtons, 4);
    assert.equal(saveResult.counts.childButtons, 3);
    assert.equal(saveResult.counts.linkedServiceButtons, 2);

    db1.closePersistence();

    // 5. Re-open fresh DB instance from exact same SQLite file (simulating full server restart)
    const db2 = createDatabaseInstance(tmp.file);
    try {
      const buttonsAfterRestart = db2.getBotButtons(true);
      assert.equal(buttonsAfterRestart.length, 4);

      const reloadedRoot = db2.getBotButtonById(rootSubmenu.id);
      const reloadedIg = db2.getBotButtonById(igSubmenu.id);
      const reloadedChild = db2.getBotButtonById(childSvcBtn.id);
      assert.ok(reloadedRoot);
      assert.equal(reloadedRoot.label, '🚀 بدء طلبية رشق جديدة');
      assert.equal(reloadedRoot.target_type, 'submenu');

      assert.ok(reloadedIg);
      assert.equal(reloadedIg.parent_button_id, rootSubmenu.id);

      assert.ok(reloadedChild);
      assert.equal(reloadedChild.parent_button_id, igSubmenu.id);
      assert.equal(reloadedChild.target_type, 'service');
      assert.equal(reloadedChild.target_value, String(newSvcId));
      assert.equal(reloadedChild.reply_message, 'تفاصيل مخصصة: {service_name} — ${price}');

      const reloadedHiddenSvc = db2.getServiceById(hiddenSvcId);
      const reloadedHiddenCat = db2.getCategoryById(hiddenCatId);
      assert.equal(reloadedHiddenSvc?.is_active, true);
      assert.equal(reloadedHiddenCat?.is_active, false);
      assert.equal(
        db2.getActiveServices().some((s) => s.id === hiddenSvcId),
        true,
        'Linked active service stays available even when its staging category is inactive'
      );

      assert.equal(db2.getSetting('welcome_text'), 'أهلاً بك في بوت الاختبار المحفوظ!');
      assert.equal(db2.getDefaultNavButton('back_main').label, '🏠 الرئيسية');

      // 6. Simulate interactive bot journey across persisted state
      const studioState = {
        buttons: buttonsAfterRestart,
        services: db2.getAllServicesAdmin(true),
        categories: db2.getAllCategoriesAdmin(),
        providers: [],
      };
      const mainScreen = simulateTelegramBotStep('main_menu', studioState);
      assert.equal(mainScreen.keyboard[0][0].callback_data, `submenu_btn_${rootSubmenu.id}`);

      const rootScreen = simulateTelegramBotStep(`submenu_btn_${rootSubmenu.id}`, studioState);
      assert.equal(rootScreen.keyboard[0][0].callback_data, `submenu_btn_${igSubmenu.id}`);

      const igScreen = simulateTelegramBotStep(`submenu_btn_${igSubmenu.id}`, studioState);
      assert.ok(
        igScreen.keyboard.flat().some((b) => b.callback_data === `svc_${newSvcId}`),
        'Linked child service button should open svc_<id>'
      );

      const svcScreen = simulateTelegramBotStep(`svc_${newSvcId}`, studioState);
      assert.equal(svcScreen.routeType, 'service');
      assert.ok(
        svcScreen.keyboard.flat().some((b) => b.callback_data === `submenu_btn_${igSubmenu.id}`),
        'Service view opened from submenu should include contextual back button to its parent submenu'
      );
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('SQLite persistence remembers intentionally cleared zero bot buttons without re-seeding defaults', () => {
  const tmp = makeTempDbPath('cleared-zero');
  try {
    const db1 = createDatabaseInstance(tmp.file);
    db1.resetDefaultBotButtons();
    assert.ok(db1.getBotButtons(true).length > 0);

    const cleared = db1.clearAllBotButtons();
    assert.equal(cleared.botButtons.length, 0);
    db1.closePersistence();

    const db2 = createDatabaseInstance(tmp.file);
    try {
      assert.equal(db2.getBotButtons(true).length, 0);
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('SQLite persistence supports standalone services (category_id = 0) linked directly to bot buttons without categories', () => {
  const tmp = makeTempDbPath('standalone-service');
  try {
    const db1 = createDatabaseInstance(tmp.file);
    const standaloneSvcId = db1.addService(
      0,
      'خدمة رشق مستقلة بدون قسم',
      'تفعيل مباشر بدون أي قسم',
      2.5,
      10,
      5000,
      'smm',
      '1234',
      'Peakerr'
    );
    const svcBtn = db1.addBotButton({
      label: '⚡ خدمة رشق مستقلة',
      target_type: 'service',
      target_value: String(standaloneSvcId),
      row_width: 'full',
      is_active: true,
    });
    assert.equal(db1.getServiceById(standaloneSvcId)?.category_id, 0);
    db1.saveAllToDatabase();
    db1.closePersistence();

    const db2 = createDatabaseInstance(tmp.file);
    try {
      const reloaded = db2.getServiceById(standaloneSvcId);
      assert.ok(reloaded);
      assert.equal(reloaded.category_id, 0);
      assert.ok(db2.getActiveServices().some((s) => s.id === standaloneSvcId));
      assert.ok(db2.getBotButtonById(svcBtn.id));

      const svcScreen = simulateTelegramBotStep(`svc_${standaloneSvcId}`, {
        buttons: db2.getBotButtons(true),
        services: db2.getAllServicesAdmin(true),
        categories: db2.getAllCategoriesAdmin(),
        providers: [],
        asAdmin: false,
      });
      assert.equal(svcScreen.routeType, 'service');
      assert.equal(
        svcScreen.keyboard.flat().some((b) => b.callback_data?.startsWith('cat_')),
        false,
        'Standalone service view must not show a category back button'
      );
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});
