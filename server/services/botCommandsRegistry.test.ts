import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BOT_COMMANDS,
  normalizeCommandName,
  validateBotCommandInput,
  buildTelegramSetMyCommandsPayload,
  resolveIncomingBotCommand,
} from './botCommandsRegistry';
import { db } from '../db';

test('normalizeCommandName strips leading slashes, @botname, whitespace and invalid characters', () => {
  assert.equal(normalizeCommandName('/Start@MyBot extra'), 'start');
  assert.equal(normalizeCommandName('///whatsapp_vip!@#'), 'whatsapp_vip');
  assert.equal(normalizeCommandName('   /Orders   '), 'orders');
  assert.equal(normalizeCommandName(''), '');
});

test('validateBotCommandInput validates command syntax, descriptions, and action targets', () => {
  const badName = validateBotCommandInput({
    command: '123invalid',
    description: 'وصف صالح للأمر',
    action_type: 'text',
    reply_message: 'أهلاً',
  });
  assert.equal(badName.ok, false);

  const missingText = validateBotCommandInput({
    command: 'promo',
    description: 'عروض اليوم',
    action_type: 'text',
    reply_message: '   ',
  });
  assert.equal(missingText.ok, false);

  const valid = validateBotCommandInput({
    command: '/WhatsApp_VIP',
    description: 'فتح قسم أرقام واتساب المميزة',
    action_type: 'category',
    action_value: '2',
    scope: 'public',
    is_active: true,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.normalized?.command, 'whatsapp_vip');
  assert.equal(valid.normalized?.action_type, 'category');
  assert.equal(valid.normalized?.action_value, '2');
});

test('buildTelegramSetMyCommandsPayload includes only active public commands sorted by sort_order', () => {
  const seeded = db.resetDefaultBotCommands();
  assert.equal(seeded.length, DEFAULT_BOT_COMMANDS.length);

  const payload = buildTelegramSetMyCommandsPayload(seeded);
  const names = payload.commands.map((c) => c.command);
  assert.ok(names.includes('start'));
  assert.ok(names.includes('services'));
  assert.ok(names.includes('buy'));
  assert.ok(names.includes('orders'));
  assert.ok(names.includes('wallet'));
  // admin command is scope: 'admin', so it must not leak into public Telegram menu
  assert.equal(names.includes('admin'), false);
});

test('resolveIncomingBotCommand identifies slash commands, args, active state, and disabled state', () => {
  const cmds = db.resetDefaultBotCommands();

  const buyRes = resolveIncomingBotCommand('/buy@NumberServiBot wa 53 herosms', cmds);
  assert.equal(buyRes.isSlashCommand, true);
  assert.equal(buyRes.commandName, 'buy');
  assert.equal(buyRes.argsText, 'wa 53 herosms');
  assert.equal(buyRes.matched?.action_value, 'quick_buy');
  assert.equal(buyRes.isDisabled, false);

  const helpCmd = db.getBotCommandByName('help')!;
  db.toggleBotCommandActive(helpCmd.id);
  const disabledRes = resolveIncomingBotCommand('/help', db.getBotCommands(true));
  assert.equal(disabledRes.isSlashCommand, true);
  assert.equal(disabledRes.isDisabled, true);

  const nonSlash = resolveIncomingBotCommand('مرحبا بالبوت', cmds);
  assert.equal(nonSlash.isSlashCommand, false);

  db.resetDefaultBotCommands();
});

test('db botCommands CRUD supports adding, updating, reordering, toggling, deleting and resetting', () => {
  db.resetDefaultBotCommands();
  const created = db.addBotCommand({
    command: 'vip_wa',
    description: 'قسم واتساب VIP',
    action_type: 'text',
    action_value: 'cmd_vip_wa',
    reply_message: 'أهلاً بك في قسم VIP',
    scope: 'public',
    is_active: true,
  });
  assert.equal(created.command, 'vip_wa');
  assert.equal(created.is_system, false);

  const updated = db.updateBotCommand(created.id, {
    description: 'قسم واتساب المحدث',
    reply_message: 'رسالة محدثة',
  });
  assert.equal(updated?.description, 'قسم واتساب المحدث');

  const reordered = db.moveBotCommand(created.id, 'up');
  assert.ok(reordered.length >= DEFAULT_BOT_COMMANDS.length + 1);

  const deleted = db.deleteBotCommand(created.id);
  assert.equal(deleted, true);
  assert.equal(db.getBotCommandById(created.id), null);

  db.resetDefaultBotCommands();
});
