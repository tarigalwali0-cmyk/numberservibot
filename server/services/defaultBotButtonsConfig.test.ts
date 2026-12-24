import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSmsOrderActionRows,
  createDefaultSystemButtonsConfig,
  validateDefaultSystemButtonPatch,
} from './defaultBotButtonsConfig.ts';
import { db } from '../db.ts';

test('defaultBotButtonsConfig creates default 5 SMS order buttons and 3 nav buttons', () => {
  const cfg = createDefaultSystemButtonsConfig();
  assert.equal(cfg.smsOrderButtons.length, 5);
  assert.equal(cfg.navButtons.length, 3);
  assert.equal(cfg.smsOrderButtons[0].key, 'check_code');
  assert.equal(cfg.smsOrderButtons[0].label, '📩 استلام الكود');
  assert.equal(cfg.navButtons[2].key, 'admin_panel');
});

test('validateDefaultSystemButtonPatch rejects empty/invalid payloads and accepts valid updates', () => {
  const emptyRes = validateDefaultSystemButtonPatch({});
  assert.equal(emptyRes.ok, false);

  const blankLabel = validateDefaultSystemButtonPatch({ label: '   ' });
  assert.equal(blankLabel.ok, false);

  const valid = validateDefaultSystemButtonPatch({
    label: '  🔍 فحص الكود الآن  ',
    is_active: false,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.label, '🔍 فحص الكود الآن');
  assert.equal(valid.is_active, false);
});

test('buildSmsOrderActionRows applies custom labels and omits hidden buttons', () => {
  const cfg = createDefaultSystemButtonsConfig();
  cfg.smsOrderButtons[0].label = '✅ فحص وصول الكود';
  cfg.smsOrderButtons[3].is_active = false; // hide copy_number

  const rows = buildSmsOrderActionRows(42, cfg.smsOrderButtons);
  const flat = rows.flat();
  assert.equal(flat.length, 4);
  assert.equal(flat[0].text, '✅ فحص وصول الكود');
  assert.equal(flat[0].callback_data, 'chk_sms_42');
  assert.equal(
    flat.some((b) => b.callback_data === 'copy_sms_42'),
    false
  );
});

test('db syncs default main menu button updates with section settings and supports bulk toggle + reset', () => {
  try {
    db.resetDefaultBotButtons();
    db.resetDefaultSystemButtonsConfig();

    const heroBtn = db
      .getBotButtons(true)
      .find((b) => b.target_type === 'builtin' && b.target_value === 'herosms_apps_p_0')!;
    assert.ok(heroBtn);

    db.updateBotButton(heroBtn.id, { label: '📱 متجر Hero المخصص', is_active: false });
    assert.equal(db.getSetting('herosms_section_label'), '📱 متجر Hero المخصص');
    assert.equal(db.getSetting('show_herosms_section'), '0');

    db.syncSystemSectionSettingToBotButton('show_herosms_section', '1');
    const syncedHero = db.getBotButtonById(heroBtn.id)!;
    assert.equal(syncedHero.is_active, true);

    // Bulk hide all system main menu buttons
    db.bulkToggleDefaultMainButtons(false);
    const activeSystemBtns = db.getBotButtons(true).filter((b) => b.is_system && b.is_active);
    assert.equal(activeSystemBtns.length, 0);

    // Update SMS order & nav system buttons
    const afterSmsUpdate = db.updateDefaultSystemButton('sms_order', 'swap_number', {
      label: '🔁 رقم بديل مجاني',
      is_active: false,
    })!;
    assert.equal(afterSmsUpdate.smsOrderButtons[1].label, '🔁 رقم بديل مجاني');
    assert.equal(afterSmsUpdate.smsOrderButtons[1].is_active, false);

    // Reset all defaults restores everything cleanly
    db.resetDefaultBotButtons();
    db.resetDefaultSystemButtonsConfig();
    assert.equal(db.getSetting('show_herosms_section'), '1');
    assert.equal(
      db.getBotButtons(true).filter((b) => b.is_system && b.is_active).length,
      12
    );
    assert.equal(
      db
        .getBotButtons(true)
        .find((b) => b.target_type === 'builtin' && b.target_value === 'categories_menu')
        ?.is_active,
      false
    );
    assert.equal(
      db.getDefaultSystemButtonsConfig().smsOrderButtons[1].label,
      '🔄 تغيير الرقم'
    );
  } finally {
    db.resetDefaultBotButtons();
    db.resetDefaultSystemButtonsConfig();
  }
});
