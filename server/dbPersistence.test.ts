import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

test('SQLite uses single-file atomic mode (no WAL lag) and workspace snapshot restores buttons if .db is wiped', () => {
  const tmp = makeTempDbPath('snapshot-recovery');
  const backupFile = path.join(tmp.dir, 'bot-workspace-snapshot.json');
  try {
    const db1 = createDatabaseInstance(tmp.file, backupFile);

    // 1. Add sensitive keys (must NOT leak to workspace JSON) and custom bot layout
    db1.setSetting('admin_passcode_hash', 'scrypt$salt$secret_hash_value');
    db1.setSetting('herosms_api_key', 'hero_secret_123');
    db1.setSetting('jap_api_key', 'jap_secret_456');
    db1.setSetting('welcome_text', 'رسالة ترحيب محفوظة دائماً');

    const rootMenu = db1.addBotButton({
      label: '🛒 قائمة الخدمات السريعة',
      target_type: 'submenu',
      target_value: 'اختر الخدمة المطلوبة:',
      reply_message: 'اختر الخدمة المطلوبة:',
      row_width: 'full',
      is_active: true,
    });

    const standaloneId = db1.addService(
      0,
      'خدمة VIP مستقلة دائمة',
      'وصف خدمة VIP',
      3.75,
      1,
      100,
      'smm',
      '7771',
      'Peakerr'
    );

    const childBtn = db1.addBotButton({
      label: '⭐ طلب خدمة VIP',
      target_type: 'service',
      target_value: String(standaloneId),
      reply_message: 'تفاصيل {service_name}: ${price}',
      parent_button_id: rootMenu.id,
      row_width: 'half',
      is_active: true,
    });

    const summary = db1.getDatabaseSummary();
    assert.equal(summary.workspaceBackupPath, backupFile);
    assert.equal(fs.existsSync(`${tmp.file}-wal`), false, 'Single-file DELETE mode must not leave a -wal file');
    assert.equal(fs.existsSync(backupFile), true, 'Workspace JSON snapshot must exist');

    const rawBackup = fs.readFileSync(backupFile, 'utf8');
    assert.equal(rawBackup.includes('secret_hash_value'), false);
    assert.equal(rawBackup.includes('hero_secret_123'), false);
    assert.equal(rawBackup.includes('jap_secret_456'), false);
    assert.equal(rawBackup.includes('رسالة ترحيب محفوظة دائماً'), true);

    db1.closePersistence();

    // 2. Simulate complete .db deletion (container reset / wiped gitignored DB)
    fs.rmSync(tmp.file, { force: true });
    assert.equal(fs.existsSync(tmp.file), false);

    // 3. Boot fresh instance — must auto-restore buttons, services, and non-secret settings from workspace snapshot
    const db2 = createDatabaseInstance(tmp.file, backupFile);
    try {
      const restoredButtons = db2.getBotButtons(true);
      assert.equal(restoredButtons.length, 2);
      assert.equal(db2.getBotButtonById(rootMenu.id)?.label, '🛒 قائمة الخدمات السريعة');
      assert.equal(db2.getBotButtonById(childBtn.id)?.target_value, String(standaloneId));
      assert.equal(db2.getServiceById(standaloneId)?.name, 'خدمة VIP مستقلة دائمة');
      assert.equal(db2.getSetting('welcome_text'), 'رسالة ترحيب محفوظة دائماً');
      // Sensitive keys were not in workspace snapshot
      assert.equal(db2.getSetting('admin_passcode_hash', ''), '');

      // Adding a new button after recovery must receive a non-colliding ID
      const nextBtn = db2.addBotButton({
        label: '🆕 زر بعد الاستعادة',
        target_type: 'text',
        target_value: 'تم الحفظ بنجاح',
        row_width: 'full',
        is_active: true,
      });
      assert.ok(nextBtn.id > childBtn.id);
      assert.equal(db2.getBotButtons(true).length, 3);
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('Workspace snapshot remembers intentional clearAllBotButtons across full .db wipe', () => {
  const tmp = makeTempDbPath('snapshot-clear-all');
  const backupFile = path.join(tmp.dir, 'bot-workspace-snapshot.json');
  try {
    const db1 = createDatabaseInstance(tmp.file, backupFile);
    db1.resetDefaultBotButtons();
    assert.ok(db1.getBotButtons(true).length > 0);
    db1.clearAllBotButtons();
    assert.equal(db1.getBotButtons(true).length, 0);
    db1.closePersistence();

    fs.rmSync(tmp.file, { force: true });

    const db2 = createDatabaseInstance(tmp.file, backupFile);
    try {
      assert.equal(db2.getBotButtons(true).length, 0);
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('Real Express API + Telegram /start preserves newly added bot buttons across full server process restarts and .db wipe', () => {
  const tmp = makeTempDbPath('process-restart');
  const backupFile = path.join(tmp.dir, 'bot-workspace-snapshot.json');
  const childEnv = {
    ...process.env,
    BOT_DB_PATH: tmp.file,
    BOT_WORKSPACE_BACKUP_PATH: backupFile,
    ADMIN_PASSCODE: 'RestartTestPass123!',
  };

  const localTsx = path.join(process.cwd(), 'node_modules', '.bin', 'tsx');
  const runTsxScript = (imports: string, body: string): string => {
    const script = `${imports}\n(async () => {\n${body}\n})().catch((err) => { console.error(err); process.exit(1); });`;
    return fs.existsSync(localTsx)
      ? execFileSync(localTsx, ['-e', script], {
          cwd: process.cwd(),
          env: childEnv,
          encoding: 'utf8',
          timeout: 20_000,
        })
      : execFileSync('npx', ['--yes', 'tsx', '-e', script], {
          cwd: process.cwd(),
          env: childEnv,
          encoding: 'utf8',
          timeout: 20_000,
        });
  };

  try {
    // Process 1: Boot Express app, sign in as admin, add a new submenu button + service button via HTTP API, then shut down
    const phase1Out = runTsxScript(
      `
      import { app } from './server/app.ts';
      import { db } from './server/db.ts';
      `,
      `
      const srv = app.listen(0, '127.0.0.1');
      await new Promise((r) => srv.once('listening', r));
      const { port } = srv.address();
      const base = 'http://127.0.0.1:' + port;
      const loginRes = await fetch(base + '/api/admin/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passcode: process.env.ADMIN_PASSCODE }),
      });
      const loginData = await loginRes.json();
      const headers = {
        'content-type': 'application/json',
        authorization: 'Bearer ' + loginData.token,
      };
      const createMenu = await fetch(base + '/api/admin/bot-buttons', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          label: '🚀 زر حقيقي بعد إعادة التشغيل',
          target_type: 'submenu',
          target_value: 'اختر الخدمة:',
          reply_message: 'اختر الخدمة:',
          row_width: 'full',
          is_active: true,
        }),
      });
      const menuJson = await createMenu.json();
      const createSvcBtn = await fetch(base + '/api/admin/bot-buttons', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          label: '💎 خدمة مربوطة دائمة',
          target_type: 'service',
          target_value: '1',
          parent_button_id: menuJson.button.id,
          row_width: 'half',
          button_style: 'primary',
          is_active: true,
        }),
      });
      const svcBtnJson = await createSvcBtn.json();
      console.log(JSON.stringify({ menuId: menuJson.button.id, svcBtnId: svcBtnJson.button.id }));
      await new Promise((r) => srv.close(r));
      db.closePersistence();
    `
    );

    const created = JSON.parse(phase1Out.trim()) as { menuId: number; svcBtnId: number };
    assert.ok(created.menuId > 0);
    assert.ok(created.svcBtnId > created.menuId);

    // Process 2: Normal server restart against the saved SQLite DB — verify API and Telegram /start both show the new button
    const phase2Out = runTsxScript(
      `
      import { app } from './server/app.ts';
      import { db } from './server/db.ts';
      import { telegramBot } from './server/telegramBot.ts';
      `,
      `
      const sent = [];
      telegramBot.setApiTransport(async (method, payload) => {
        if (method === 'sendMessage') sent.push(payload);
        return { ok: true, result: { message_id: sent.length } };
      });
      const srv = app.listen(0, '127.0.0.1');
      await new Promise((r) => srv.once('listening', r));
      const { port } = srv.address();
      const base = 'http://127.0.0.1:' + port;
      const loginRes = await fetch(base + '/api/admin/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ passcode: process.env.ADMIN_PASSCODE }),
      });
      const { token } = await loginRes.json();
      const listRes = await fetch(base + '/api/admin/bot-buttons', {
        headers: { authorization: 'Bearer ' + token },
      });
      const listJson = await listRes.json();
      await telegramBot.handleUpdate({
        update_id: 1,
        message: {
          message_id: 10,
          date: Math.floor(Date.now() / 1000),
          chat: { id: 1790537848, type: 'private' },
          from: { id: 1790537848, is_bot: false, first_name: 'Admin' },
          text: '/start',
        },
      });
      console.log(JSON.stringify({ botButtons: listJson.botButtons, telegramSent: sent }));
      await new Promise((r) => srv.close(r));
      db.closePersistence();
    `
    );

    const phase2 = JSON.parse(phase2Out.trim()) as {
      botButtons: Array<{ id: number; label: string; button_style?: string }>;
      telegramSent: Array<{ reply_markup?: { inline_keyboard?: Array<Array<{ text: string; callback_data?: string; style?: string }>> } }>;
    };
    assert.equal(phase2.botButtons.length, 2);
    assert.equal(phase2.botButtons[0].label, '🚀 زر حقيقي بعد إعادة التشغيل');
    assert.equal(phase2.botButtons[1].button_style, 'primary');
    const tgButtons2 = phase2.telegramSent[0]?.reply_markup?.inline_keyboard?.flat() ?? [];
    assert.ok(tgButtons2.some((b) => b.text === '🚀 زر حقيقي بعد إعادة التشغيل' && b.style === 'success'));

    // Process 3: Wipe SQLite .db completely and boot fresh process — verify workspace snapshot auto-recovers buttons!
    fs.rmSync(tmp.file, { force: true });
    const phase3Out = runTsxScript(
      `
      import { db } from './server/db.ts';
      import { telegramBot } from './server/telegramBot.ts';
      `,
      `
      const sent = [];
      telegramBot.setApiTransport(async (method, payload) => {
        if (method === 'sendMessage') sent.push(payload);
        return { ok: true, result: { message_id: sent.length } };
      });
      await telegramBot.handleUpdate({
        update_id: 2,
        message: {
          message_id: 11,
          date: Math.floor(Date.now() / 1000),
          chat: { id: 1790537848, type: 'private' },
          from: { id: 1790537848, is_bot: false, first_name: 'Admin' },
          text: '/start',
        },
      });
      console.log(JSON.stringify({ botButtons: db.getBotButtons(true), telegramSent: sent }));
      db.closePersistence();
    `
    );
    const phase3 = JSON.parse(phase3Out.trim()) as typeof phase2;
    assert.equal(phase3.botButtons.length, 2);
    assert.equal(phase3.botButtons[1].button_style, 'primary');
    const tgButtons3 = phase3.telegramSent[0]?.reply_markup?.inline_keyboard?.flat() ?? [];
    assert.ok(tgButtons3.some((b) => b.text === '🚀 زر حقيقي بعد إعادة التشغيل' && b.style === 'success'));
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('SQLite persistence preserves new user human verification state and delayed referral award across restarts', () => {
  const tmp = makeTempDbPath('human-verification');
  try {
    const db1 = createDatabaseInstance(tmp.file);
    const unverifiedUser = db1.getOrCreateUser(123450001, 'unverified_u', 'غير موثق');
    assert.equal(unverifiedUser.is_human_verified, false);

    const verifiedUser = db1.getOrCreateUser(123450002, 'verified_u', 'موثق');
    db1.setUserHumanVerified(verifiedUser.telegram_id, true);
    db1.closePersistence();

    const db2 = createDatabaseInstance(tmp.file);
    try {
      assert.equal(db2.getUser(123450001)?.is_human_verified, false);
      assert.equal(db2.getUser(123450002)?.is_human_verified, true);
      assert.equal(db2.getSetting('human_verification_enabled', '1'), '1');
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('SQLite schema includes indexes and in-memory dual-layer optimizes high-frequency order lookups', () => {
  const tmp = makeTempDbPath('order-indexing');
  try {
    const db1 = createDatabaseInstance(tmp.file);

    // 1. Create test user and verify account_id indexing
    const testUser = db1.getOrCreateUser(778899001, 'speed_user', 'مستخدم الفحص');
    assert.ok(testUser);
    const byAccount = db1.findUserByIdOrAccount(testUser.account_id);
    assert.equal(byAccount?.telegram_id, testUser.telegram_id);

    // Give balance for orders
    db1.updateBalance(testUser.telegram_id, 100);

    // 2. Create SMM orders
    const smmOrder1 = db1.createOrder({
      userId: testUser.telegram_id,
      serviceId: 5,
      targetLink: 'https://instagram.com/test1',
      quantity: 1000,
      cost: 0.8,
      externalOrderId: 'JAP_EXT_9991',
      apiTypeOverride: 'smm',
      serviceNameOverride: 'متابعين إنستقرام',
    });
    assert.ok(smmOrder1);

    const smmOrder2 = db1.createOrder({
      userId: testUser.telegram_id,
      serviceId: 5,
      targetLink: 'https://instagram.com/test2',
      quantity: 500,
      cost: 0.4,
      externalOrderId: 'JAP_EXT_9992',
      apiTypeOverride: 'smm',
      serviceNameOverride: 'متابعين إنستقرام',
    });
    assert.ok(smmOrder2);

    // 3. Create SMS order
    const smsOrder = db1.createOrder({
      userId: testUser.telegram_id,
      serviceId: 1,
      targetLink: '+12025550199 (Act: ACT_HERO_771)',
      quantity: 1,
      cost: 0.5,
      activationId: 'ACT_HERO_771',
      phoneNumber: '+12025550199',
      apiTypeOverride: 'sms',
      serviceNameOverride: 'رقم واتساب أمريكي',
    });
    assert.ok(smsOrder);

    // Test fast lookups
    assert.equal(db1.getOrderByExternalId('JAP_EXT_9991')?.id, smmOrder1.id);
    assert.equal(db1.getOrderByExternalId('JAP_EXT_9992')?.id, smmOrder2.id);
    assert.equal(db1.getOrderByActivationId('ACT_HERO_771')?.id, smsOrder.id);

    // Test active processing queries
    const activeSms = db1.getActiveProcessingSmsOrders();
    assert.equal(activeSms.some((o) => o.id === smsOrder.id), true);

    const activeSmm = db1.getActiveProcessingSmmOrders(10);
    assert.equal(activeSmm.some((o) => o.id === smmOrder1.id), true);
    assert.equal(activeSmm.some((o) => o.id === smmOrder2.id), true);

    // Test user orders (newest first)
    const userOrders = db1.getUserOrders(testUser.telegram_id, 10);
    assert.equal(userOrders.length, 3);
    assert.equal(userOrders[0].id, smsOrder.id); // smsOrder was created last

    // Test phone avoidance cache
    const avoidPhones = db1.getAllAvoidPhones();
    assert.equal(avoidPhones.has('12025550199'), true);

    // 4. Update SMS order with phone replacement and check avoidance
    db1.replaceSmsOrderNumber(smsOrder.id, 'ACT_HERO_772', '+12025550200', 'banned');
    const updatedAvoidPhones = db1.getAllAvoidPhones();
    assert.equal(updatedAvoidPhones.has('12025550199'), true);
    assert.equal(updatedAvoidPhones.has('12025550200'), true);
    assert.equal(db1.getOrderByActivationId('ACT_HERO_772')?.id, smsOrder.id);

    // Complete SMS order and verify it leaves active processing list
    db1.completeSmsOrder(smsOrder.id, '889922');
    assert.equal(db1.getActiveProcessingSmsOrders().some((o) => o.id === smsOrder.id), false);

    // Complete SMM order 1 and verify it leaves active processing list
    db1.updateOrderSmmTracking(smmOrder1.id, {
      mappedStatus: 'completed',
      remains: '0',
      delivered: 1000,
      progressPct: 100,
    });
    assert.equal(db1.getActiveProcessingSmmOrders(10).some((o) => o.id === smmOrder1.id), false);
    assert.equal(db1.getActiveProcessingSmmOrders(10).some((o) => o.id === smmOrder2.id), true);

    // Save and close
    db1.saveAllToDatabase();
    db1.closePersistence();

    // 5. Reopen fresh instance and check SQLite indexes directly and hydration
    const db2 = createDatabaseInstance(tmp.file);
    try {
      const reloadedSmm2 = db2.getOrderByExternalId('JAP_EXT_9992');
      assert.ok(reloadedSmm2);
      assert.equal(reloadedSmm2.id, smmOrder2.id);

      const reloadedSms = db2.getOrderByActivationId('ACT_HERO_772');
      assert.ok(reloadedSms);
      assert.equal(reloadedSms.id, smsOrder.id);
      assert.equal(reloadedSms.status, 'completed');

      const reloadedUserOrders = db2.getUserOrders(testUser.telegram_id, 10);
      assert.equal(reloadedUserOrders.length, 3);
      assert.equal(reloadedUserOrders[0].id, smsOrder.id);

      // Verify SQLite table schema directly
      const sqliteConn = (db2 as any).persistence?.sqlite;
      if (sqliteConn) {
        const pragmaTable = sqliteConn.prepare(`PRAGMA table_info('orders')`).all() as Array<{ name: string }>;
        const colNames = pragmaTable.map((c) => c.name);
        assert.ok(colNames.includes('user_id'), 'orders table must have user_id');
        assert.ok(colNames.includes('status'), 'orders table must have status');
        assert.ok(colNames.includes('api_type'), 'orders table must have api_type');
        assert.ok(colNames.includes('external_order_id'), 'orders table must have external_order_id');
        assert.ok(colNames.includes('activation_id'), 'orders table must have activation_id');

        const pragmaIndexes = sqliteConn.prepare(`PRAGMA index_list('orders')`).all() as Array<{ name: string }>;
        const indexNames = pragmaIndexes.map((i) => i.name);
        assert.ok(indexNames.includes('idx_orders_user_id'), 'idx_orders_user_id index exists');
        assert.ok(indexNames.includes('idx_orders_status_api'), 'idx_orders_status_api index exists');
        assert.ok(indexNames.includes('idx_orders_external_id'), 'idx_orders_external_id index exists');
      }
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('Startup automatically refreshes stale workspace JSON backup when SQLite snapshot is newer', () => {
  const tmp = makeTempDbPath('sync-stale-backup');
  const backupFile = path.join(tmp.dir, 'bot-workspace-snapshot.json');
  try {
    const db1 = createDatabaseInstance(tmp.file, backupFile);
    const added = db1.addBotButton({
      label: '🆕 زر محفوظ في قاعدة البيانات',
      target_type: 'text',
      target_value: 'محتوى محفوظ',
      row_width: 'full',
      is_active: true,
    });
    db1.closePersistence();

    // Simulate stale workspace backup from an older timestamp without the newly added button
    const staleBackup = JSON.parse(fs.readFileSync(backupFile, 'utf8')) as {
      updatedAt: string;
      botButtons: unknown[];
    };
    staleBackup.updatedAt = '2020-01-01T00:00:00.000Z';
    staleBackup.botButtons = [];
    fs.writeFileSync(backupFile, JSON.stringify(staleBackup, null, 2), 'utf8');

    const db2 = createDatabaseInstance(tmp.file, backupFile);
    try {
      assert.equal(db2.getBotButtonById(added.id)?.label, '🆕 زر محفوظ في قاعدة البيانات');
      const refreshedBackup = JSON.parse(fs.readFileSync(backupFile, 'utf8')) as {
        updatedAt: string;
        botButtons: Array<{ id: number; label: string }>;
      };
      assert.ok(refreshedBackup.updatedAt > '2020-01-01T00:00:00.000Z');
      assert.ok(refreshedBackup.botButtons.some((b) => b.id === added.id));
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('Startup upgrades stale SQLite container DB when workspace JSON backup is newer and recovers if DB is wiped', () => {
  const tmp = makeTempDbPath('upgrade-from-newer-backup');
  const backupFile = path.join(tmp.dir, 'bot-workspace-snapshot.json');
  try {
    // 1. Initialize old container DB state with a user, an old button, and one service
    const dbOld = createDatabaseInstance(tmp.file, backupFile);
    dbOld.getOrCreateUser(99887766, 'upgrade_tester', 'Tester');
    const oldButton = dbOld.addBotButton({
      label: 'زر قديم من حاوية سابقة',
      target_type: 'text',
      target_value: 'قديم',
      row_width: 'full',
      is_active: true,
    });
    const oldBackupSnapshot = JSON.parse(fs.readFileSync(backupFile, 'utf8')) as {
      updatedAt: string;
      botButtons: Array<{ id: number; label: string }>;
      services: unknown[];
      counters: { nextBotButtonId: number; nextServiceId: number };
    };
    dbOld.closePersistence();

    // 2. Make SQLite look older (T1) while workspace snapshot has newer updates (T2 > T1)
    const newerBackup = structuredClone(oldBackupSnapshot);
    newerBackup.updatedAt = '2099-01-01T00:00:00.000Z';
    const maxBtnId = Math.max(oldButton.id + 5, 50);
    newerBackup.botButtons.push({
      id: maxBtnId,
      label: '🆕 زر حديث محفوظ في اللقطة',
      target_type: 'text',
      target_value: 'محدث',
      reply_message: 'رد محدث',
      parent_button_id: null,
      row_width: 'full',
      sort_order: 99,
      is_active: true,
      is_system: false,
      created_at: '2099-01-01T00:00:00.000Z',
    } as never);
    newerBackup.counters.nextBotButtonId = maxBtnId + 1;
    fs.writeFileSync(backupFile, JSON.stringify(newerBackup, null, 2), 'utf8');

    // 3. Reopen: stale SQLite must upgrade from newer workspace snapshot AND keep SQLite users
    const dbUpgraded = createDatabaseInstance(tmp.file, backupFile);
    try {
      assert.equal(dbUpgraded.getBotButtonById(maxBtnId)?.label, '🆕 زر حديث محفوظ في اللقطة');
      assert.ok(dbUpgraded.getUser(99887766), 'Existing SQLite users must be preserved on upgrade');
    } finally {
      dbUpgraded.closePersistence();
    }

    // 4. Simulate container rebuild wiping only the .db file while workspace snapshot remains
    fs.rmSync(tmp.file, { force: true });
    const dbRebuilt = createDatabaseInstance(tmp.file, backupFile);
    try {
      assert.equal(dbRebuilt.getBotButtonById(maxBtnId)?.label, '🆕 زر حديث محفوظ في اللقطة');
      assert.ok(fs.existsSync(tmp.file), 'SQLite DB must be recreated cleanly from workspace snapshot');
    } finally {
      dbRebuilt.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('SQLite persistence preserves provider_logs with redacted secrets across restarts and supports provider filtering', () => {
  const tmp = makeTempDbPath('provider-logs');
  try {
    const db1 = createDatabaseInstance(tmp.file);
    db1.recordProviderOrderLog({
      providerId: 'fivesim',
      providerName: '5sim',
      category: 'sms',
      action: 'sms_buy',
      status: 'error',
      serviceCode: 'whatsapp',
      countryId: 'usa',
      httpStatus: 401,
      latencyMs: 145,
      errorCode: 'HTTP_401',
      errorMessage: 'Unauthorized Bearer my_super_secret_5sim_key',
      rawResponse: 'Authorization: Bearer my_super_secret_5sim_key',
    });
    db1.recordProviderOrderLog({
      providerId: 'grizzlysms',
      providerName: 'GrizzlySMS',
      category: 'sms',
      action: 'sms_buy',
      status: 'success',
      externalId: 'GRZ100',
      phoneNumber: '+12025550111',
      httpStatus: 200,
      latencyMs: 88,
    });
    db1.closePersistence();

    const db2 = createDatabaseInstance(tmp.file);
    try {
      const fiveErrors = db2.getProviderOrderLogs({ providerId: 'fivesim', status: 'error' });
      assert.equal(fiveErrors.length, 1);
      assert.equal(fiveErrors[0].http_status, 401);
      assert.equal(fiveErrors[0].error_message?.includes('my_super_secret_5sim_key'), false);
      assert.equal(fiveErrors[0].raw_response?.includes('my_super_secret_5sim_key'), false);

      const grizzlySuccess = db2.getProviderOrderLogs({ providerId: 'grizzlysms', status: 'success' });
      assert.equal(grizzlySuccess.length, 1);
      assert.equal(grizzlySuccess[0].external_id, 'GRZ100');

      const removed = db2.clearProviderOrderLogs('fivesim');
      assert.equal(removed, 1);
      assert.equal(db2.getProviderOrderLogs().length, 1);
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('SQLite persists financial and wallet top-up ledger entries across deposits, orders, refunds, and manual adjustments', () => {
  const tmp = makeTempDbPath('wallet-ledger');
  try {
    const db1 = createDatabaseInstance(tmp.file);
    const user = db1.getOrCreateUser(910055, 'wallet_tester', 'عميل المحفظة');

    const dep1 = db1.createDeposit(user.telegram_id, 'بنك الكريمي', 25, 'إيصال #101');
    const dep2 = db1.createDeposit(user.telegram_id, 'USDT', 10, 'إيصال #102');
    assert.ok(db1.approveDeposit(dep1.id));
    assert.ok(db1.rejectDeposit(dep2.id));
    assert.ok(db1.updateBalance(user.telegram_id, 5, 'مكافأة دعم فني'));

    const svc = db1.getActiveServices()[0];
    assert.ok(svc);
    const order = db1.createOrder({
      userId: user.telegram_id,
      serviceId: svc.id,
      targetLink: 'https://example.com',
      quantity: 1,
      cost: 2,
    });
    assert.ok(order);
    assert.ok(db1.cancelAndRefundOrder(order.id));
    db1.closePersistence();

    const db2 = createDatabaseInstance(tmp.file);
    try {
      const ledger = db2.getWalletTransactions(user.telegram_id);
      assert.equal(ledger.length, 5);

      const dep1Tx = ledger.find((t) => t.reference_type === 'deposit' && t.reference_id === dep1.id);
      const dep2Tx = ledger.find((t) => t.reference_type === 'deposit' && t.reference_id === dep2.id);
      const adjTx = ledger.find((t) => t.type === 'admin_adjustment');
      const debitTx = ledger.find((t) => t.type === 'order_debit' && t.reference_id === order.id);
      const refundTx = ledger.find((t) => t.type === 'order_refund' && t.reference_id === order.id);

      assert.equal(dep1Tx?.status, 'approved');
      assert.equal(dep1Tx?.amount, 25);
      assert.equal(dep2Tx?.status, 'rejected');
      assert.equal(adjTx?.direction, 'credit');
      assert.equal(adjTx?.amount, 5);
      assert.equal(adjTx?.note, 'مكافأة دعم فني');
      assert.equal(debitTx?.direction, 'debit');
      assert.equal(debitTx?.amount, 2);
      assert.equal(refundTx?.direction, 'credit');
      assert.equal(refundTx?.amount, 2);
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('SQLite persists Telegram callback rate-limit cooldowns and escalating violations across restarts', () => {
  const tmp = makeTempDbPath('callback-rate-limits');
  try {
    const db1 = createDatabaseInstance(tmp.file);
    const baseNow = Date.now();
    const userId = 88001122;

    for (let i = 0; i < 8; i++) {
      const res = db1.checkAndRecordTelegramCallbackRateLimit(userId, 'main_menu', {
        nowMs: baseNow + i * 100,
      });
      assert.equal(res.allowed, true, `Request #${i + 1} should be allowed`);
    }

    const spamBlocked = db1.checkAndRecordTelegramCallbackRateLimit(userId, 'main_menu', {
      nowMs: baseNow + 900,
    });
    assert.equal(spamBlocked.allowed, false);
    assert.equal(spamBlocked.reason, 'repeat_spam');
    assert.ok(spamBlocked.retryAfterSec >= 1);
    db1.closePersistence();

    // Restart DB instance and confirm block persists on disk
    const db2 = createDatabaseInstance(tmp.file);
    try {
      const persistedBlock = db2.checkAndRecordTelegramCallbackRateLimit(userId, 'main_menu', {
        nowMs: baseNow + 2000,
      });
      assert.equal(persistedBlock.allowed, false);
      assert.equal(persistedBlock.reason, 'blocked');
      assert.ok(persistedBlock.retryAfterSec >= 1);

      const snapshot = db2.getCallbackRateLimitSnapshot();
      assert.ok(snapshot.some((entry) => entry.rate_key === `act:${userId}:main_menu` && entry.violations >= 1));

      // Unblocked after cooldown expires
      const afterCooldown = db2.checkAndRecordTelegramCallbackRateLimit(userId, 'main_menu', {
        nowMs: baseNow + 60_000,
      });
      assert.equal(afterCooldown.allowed, true);
    } finally {
      db2.closePersistence();
    }
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

