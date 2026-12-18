import type { Express } from 'express';
import { db } from '../db.ts';
import { requireAdminAuth } from '../security/auth.ts';
import { validateBotCommandInput } from '../services/botCommandsRegistry.ts';
import { validateBotButtonInput } from '../services/botMenuBuilder.ts';
import { validateDefaultSystemButtonPatch } from '../services/defaultBotButtonsConfig.ts';
import { getProviderDefinition } from '../services/providerRegistry.ts';
import { telegramBot } from '../telegramBot.ts';
import {
  parsePositiveInt,
  resolveValidParentButton,
  validateAndActivateButtonTarget,
} from './sharedHelpers.ts';

function validateBotCommandTarget(norm: { action_type: string; action_value: string }): string | null {
  if (norm.action_type === 'category' && !db.getCategoryById(Number(norm.action_value))) {
    return 'القسم المحدد غير موجود.';
  }
  if (norm.action_type === 'service' && !db.getServiceById(Number(norm.action_value))) {
    return 'الخدمة المحددة غير موجودة.';
  }
  if (norm.action_type === 'provider' && !getProviderDefinition(norm.action_value)) {
    return 'المزود المحدد غير معروف.';
  }
  return null;
}

export function registerAdminBotRoutes(app: Express): void {
  // ---- Bot Menu Buttons Management ----
  app.get('/api/admin/bot-buttons', requireAdminAuth, (_req, res) => {
    res.json({ botButtons: db.getBotButtons(true) });
  });

  app.post('/api/admin/bot-buttons', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const checked = validateBotButtonInput(body);
    if (!checked.ok || !checked.normalized) {
      res.status(400).json({ error: checked.error || 'بيانات الزر غير صالحة.' });
      return;
    }
    const norm = checked.normalized;
    const parentCheck = resolveValidParentButton(norm.parent_button_id);
    if (!parentCheck.ok) {
      res.status(400).json({ error: parentCheck.error });
      return;
    }
    const targetCheck = validateAndActivateButtonTarget(norm);
    if (!targetCheck.ok) {
      res.status(400).json({ error: targetCheck.error });
      return;
    }

    const created = db.addBotButton(norm);
    res.status(201).json({
      button: created,
      botButtons: db.getBotButtons(true),
      services: db.getAllServicesAdmin(true),
      categories: db.getAllCategoriesAdmin(),
    });
  });

  app.post('/api/admin/bot-buttons/:id/link-services', requireAdminAuth, (req, res) => {
    const parentId = parsePositiveInt(req.params.id);
    if (parentId === null) {
      res.status(400).json({ error: 'معرف الزر الفرعي غير صالح.' });
      return;
    }
    const body = (req.body ?? {}) as {
      serviceIds?: unknown;
      rowWidth?: string;
      activateHiddenTargets?: boolean;
      replyMessage?: string | null;
    };
    const serviceIds = Array.isArray(body.serviceIds)
      ? body.serviceIds.map((v) => parsePositiveInt(v)).filter((n): n is number => n !== null)
      : [];
    if (serviceIds.length === 0) {
      res.status(400).json({ error: 'يرجى تحديد خدمة واحدة على الأقل للربط.' });
      return;
    }
    if (serviceIds.length > 50) {
      res.status(400).json({ error: 'الحد الأقصى لربط الخدمات في الدفعة الواحدة هو 50 خدمة.' });
      return;
    }

    const result = db.linkServicesToSubmenuButton(parentId, serviceIds, {
      rowWidth: body.rowWidth === 'half' ? 'half' : 'full',
      activateHiddenTargets: body.activateHiddenTargets !== false,
      replyMessage: body.replyMessage ?? null,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error || 'تعذر ربط الخدمات بالزر الفرعي.' });
      return;
    }

    res.status(201).json({
      ok: true,
      addedButtons: result.addedButtons,
      addedCount: result.addedButtons.length,
      skippedServiceIds: result.skippedServiceIds,
      activatedServiceIds: result.activatedServiceIds,
      botButtons: db.getBotButtons(true),
      services: db.getAllServicesAdmin(true),
      categories: db.getAllCategoriesAdmin(),
    });
  });

  app.post('/api/admin/bot-buttons/batch', requireAdminAuth, (req, res) => {
    const { buttons, parent_button_id: defaultParentButtonId } = (req.body ?? {}) as {
      parent_button_id?: number | null;
      buttons?: Array<Record<string, unknown>>;
    };
    if (!Array.isArray(buttons) || buttons.length === 0) {
      res.status(400).json({ error: 'يرجى تحديد زر واحد على الأقل للتطبيق.' });
      return;
    }
    if (buttons.length > 40) {
      res.status(400).json({ error: 'الحد الأقصى للدفعة الواحدة هو 40 زراً.' });
      return;
    }

    const makeScopedKey = (b: {
      parent_button_id?: number | null;
      target_type: string;
      target_value: string;
      label: string;
    }) => {
      const scope = b.parent_button_id ?? 0;
      if (b.target_type === 'submenu') {
        return `parent:${scope}:submenu:${b.label.trim().toLowerCase()}`;
      }
      return `parent:${scope}:${b.target_type}:${b.target_value.trim().toLowerCase()}`;
    };

    const existing = db.getBotButtons(true);
    const existingKeys = new Set(existing.map(makeScopedKey));
    let addedCount = 0;
    let skippedCount = 0;

    for (const item of buttons) {
      const checked = validateBotButtonInput({
        ...item,
        parent_button_id:
          item.parent_button_id !== undefined ? item.parent_button_id : defaultParentButtonId,
      });
      if (!checked.ok || !checked.normalized) {
        skippedCount += 1;
        continue;
      }
      const norm = checked.normalized;
      if (!resolveValidParentButton(norm.parent_button_id).ok) {
        skippedCount += 1;
        continue;
      }
      const key = makeScopedKey(norm);
      if (existingKeys.has(key)) {
        skippedCount += 1;
        continue;
      }
      if (!validateAndActivateButtonTarget(norm).ok) {
        skippedCount += 1;
        continue;
      }
      db.addBotButton(norm);
      existingKeys.add(key);
      addedCount += 1;
    }

    res.status(201).json({
      ok: true,
      addedCount,
      skippedCount,
      botButtons: db.getBotButtons(true),
    });
  });

  app.post('/api/admin/bot-buttons/cleanup', requireAdminAuth, (_req, res) => {
    res.json({ ok: true, ...db.cleanupDuplicateAndOrphanBotButtons() });
  });

  app.patch('/api/admin/bot-buttons/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const existing = id !== null ? db.getBotButtonById(id) : null;
    if (!existing || id === null) {
      res.status(404).json({ error: 'الزر غير موجود.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const merged = {
      label: body.label ?? existing.label,
      target_type: body.target_type ?? existing.target_type,
      target_value: body.target_value ?? existing.target_value,
      reply_message:
        body.reply_message !== undefined ? body.reply_message : existing.reply_message ?? null,
      parent_button_id:
        body.parent_button_id !== undefined
          ? body.parent_button_id
          : existing.parent_button_id ?? null,
      row_width: body.row_width ?? existing.row_width,
      button_style:
        body.button_style !== undefined ? body.button_style : existing.button_style,
      is_active: body.is_active ?? existing.is_active,
    };
    const checked = validateBotButtonInput(merged);
    if (!checked.ok || !checked.normalized) {
      res.status(400).json({ error: checked.error || 'بيانات تحديث الزر غير صالحة.' });
      return;
    }
    const norm = checked.normalized;
    const parentCheck = resolveValidParentButton(norm.parent_button_id, id);
    if (!parentCheck.ok) {
      res.status(400).json({ error: parentCheck.error });
      return;
    }
    const targetCheck = validateAndActivateButtonTarget(norm);
    if (!targetCheck.ok) {
      res.status(400).json({ error: targetCheck.error });
      return;
    }

    const updated = db.updateBotButton(id, norm);
    res.json({ button: updated, botButtons: db.getBotButtons(true) });
  });

  app.post('/api/admin/bot-buttons/:id/toggle', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const updated = id !== null ? db.toggleBotButtonVisibility(id) : null;
    if (!updated) {
      res.status(404).json({ error: 'الزر غير موجود.' });
      return;
    }
    res.json({ button: updated, botButtons: db.getBotButtons(true) });
  });

  app.post('/api/admin/bot-buttons/:id/move', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const { direction } = (req.body ?? {}) as { direction?: string };
    if (direction !== 'up' && direction !== 'down') {
      res.status(400).json({ error: 'اتجاه التحريك غير صالح (up أو down).' });
      return;
    }
    if (id === null || !db.getBotButtonById(id)) {
      res.status(404).json({ error: 'الزر غير موجود.' });
      return;
    }
    res.json({ botButtons: db.moveBotButton(id, direction) });
  });

  app.delete('/api/admin/bot-buttons/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (id === null || !db.deleteBotButton(id)) {
      res.status(404).json({ error: 'الزر غير موجود.' });
      return;
    }
    res.json({ ok: true, botButtons: db.getBotButtons(true) });
  });

  app.post('/api/admin/bot-buttons/clear-all', requireAdminAuth, (_req, res) => {
    res.json({ ok: true, ...db.clearAllBotButtons() });
  });

  app.delete('/api/admin/bot-buttons', requireAdminAuth, (_req, res) => {
    res.json({ ok: true, ...db.clearAllBotButtons() });
  });

  app.post('/api/admin/bot-buttons/reset-defaults', requireAdminAuth, (_req, res) => {
    const botButtons = db.resetDefaultBotButtons();
    res.json({ ok: true, botButtons, settings: db.getAllSettings() });
  });

  // ---- Default System Buttons ----
  app.get('/api/admin/default-buttons', requireAdminAuth, (_req, res) => {
    const botButtons = db.getBotButtons(true);
    res.json({
      defaultSystemButtons: db.getDefaultSystemButtonsConfig(),
      defaultMainButtons: botButtons.filter((b) => b.is_system),
    });
  });

  app.post('/api/admin/bot-buttons/bulk-default', requireAdminAuth, (req, res) => {
    const { is_active } = (req.body ?? {}) as { is_active?: unknown };
    const botButtons = db.bulkToggleDefaultMainButtons(Boolean(is_active));
    res.json({
      ok: true,
      botButtons,
      settings: db.getAllSettings(),
    });
  });

  app.post('/api/admin/bot-buttons/bulk-toggle', requireAdminAuth, (req, res) => {
    const { is_active } = (req.body ?? {}) as { is_active?: unknown };
    const botButtons = db.bulkToggleAllBotButtons(Boolean(is_active));
    res.json({
      ok: true,
      botButtons,
      settings: db.getAllSettings(),
    });
  });

  app.patch('/api/admin/default-buttons/system', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as {
      group?: unknown;
      key?: unknown;
      label?: unknown;
      is_active?: unknown;
      button_style?: unknown;
    };
    const group = body.group === 'sms_order' || body.group === 'nav' ? body.group : null;
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!group || !key) {
      res.status(400).json({ error: 'يرجى تحديد المجموعة ومفتاح الزر الافتراضي.' });
      return;
    }
    const checked = validateDefaultSystemButtonPatch({
      label: body.label,
      is_active: body.is_active,
      button_style: body.button_style,
    });
    if (!checked.ok) {
      res.status(400).json({ error: checked.error || 'بيانات التعديل غير صالحة.' });
      return;
    }
    const updated = db.updateDefaultSystemButton(group, key, {
      label: checked.label,
      is_active: checked.is_active,
      button_style: checked.button_style,
    });
    if (!updated) {
      res.status(404).json({ error: 'الزر الافتراضي المطلوب غير موجود.' });
      return;
    }
    res.json({ ok: true, defaultSystemButtons: updated });
  });

  app.post('/api/admin/default-buttons/reset-all', requireAdminAuth, (_req, res) => {
    const botButtons = db.resetDefaultBotButtons();
    const defaultSystemButtons = db.resetDefaultSystemButtonsConfig();
    res.json({
      ok: true,
      botButtons,
      defaultSystemButtons,
      settings: db.getAllSettings(),
    });
  });

  // ---- Bot Slash Commands ----
  app.get('/api/admin/bot-commands', requireAdminAuth, (_req, res) => {
    res.json({ botCommands: db.getBotCommands(true) });
  });

  app.post('/api/admin/bot-commands', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const checked = validateBotCommandInput(body);
    if (!checked.ok || !checked.normalized) {
      res.status(400).json({ error: checked.error || 'بيانات الأمر غير صالحة.' });
      return;
    }
    const targetError = validateBotCommandTarget(checked.normalized);
    if (targetError) {
      res.status(400).json({ error: targetError });
      return;
    }
    const command = db.addBotCommand(checked.normalized);
    res.status(201).json({ command, botCommands: db.getBotCommands(true) });
  });

  app.patch('/api/admin/bot-commands/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const existing = id !== null ? db.getBotCommandById(id) : null;
    if (!existing || id === null) {
      res.status(404).json({ error: 'الأمر غير موجود.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const merged = {
      command: body.command ?? existing.command,
      description: body.description ?? existing.description,
      action_type: body.action_type ?? existing.action_type,
      action_value: body.action_value ?? existing.action_value,
      reply_message:
        body.reply_message !== undefined ? body.reply_message : existing.reply_message ?? null,
      scope: body.scope ?? existing.scope,
      is_active: body.is_active ?? existing.is_active,
    };
    const checked = validateBotCommandInput(merged);
    if (!checked.ok || !checked.normalized) {
      res.status(400).json({ error: checked.error || 'بيانات التحديث غير صالحة.' });
      return;
    }
    const targetError = validateBotCommandTarget(checked.normalized);
    if (targetError) {
      res.status(400).json({ error: targetError });
      return;
    }
    const updated = db.updateBotCommand(id, checked.normalized);
    res.json({ command: updated, botCommands: db.getBotCommands(true) });
  });

  app.post('/api/admin/bot-commands/:id/toggle', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const updated = id !== null ? db.toggleBotCommandActive(id) : null;
    if (!updated) {
      res.status(404).json({ error: 'الأمر غير موجود.' });
      return;
    }
    res.json({ command: updated, botCommands: db.getBotCommands(true) });
  });

  app.post('/api/admin/bot-commands/:id/move', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    const { direction } = (req.body ?? {}) as { direction?: string };
    if (direction !== 'up' && direction !== 'down') {
      res.status(400).json({ error: 'اتجاه التحريك غير صالح.' });
      return;
    }
    if (id === null || !db.getBotCommandById(id)) {
      res.status(404).json({ error: 'الأمر غير موجود.' });
      return;
    }
    res.json({ botCommands: db.moveBotCommand(id, direction) });
  });

  app.delete('/api/admin/bot-commands/:id', requireAdminAuth, (req, res) => {
    const id = parsePositiveInt(req.params.id);
    if (id === null || !db.deleteBotCommand(id)) {
      res.status(404).json({ error: 'الأمر غير موجود.' });
      return;
    }
    res.json({ ok: true, botCommands: db.getBotCommands(true) });
  });

  app.post('/api/admin/bot-commands/sync-telegram', requireAdminAuth, async (_req, res) => {
    res.json(await telegramBot.syncCommandsWithTelegram());
  });

  app.post('/api/admin/bot-commands/reset-defaults', requireAdminAuth, (_req, res) => {
    res.json({ ok: true, botCommands: db.resetDefaultBotCommands() });
  });

  // ---- Step-by-Step Telegram Bot UI Builder Wizard ----
  app.post('/api/admin/wizard/create-section-button', requireAdminAuth, (req, res) => {
    const body = (req.body ?? {}) as {
      label?: string;
      icon?: string;
      description?: string;
      rowWidth?: string;
      replyMessage?: string | null;
      existingCategoryId?: number;
    };
    const label = String(body.label ?? '').trim().slice(0, 64);
    const icon = String(body.icon ?? '📱').trim().slice(0, 12) || '📱';
    const description =
      String(body.description ?? '').trim().slice(0, 500) ||
      `خدمات ${label || 'القسم المخصص'} المربوطة مباشرة عبر لوحة التحكم.`;
    const rowWidth = body.rowWidth === 'half' ? 'half' : 'full';
    const replyMessage = body.replyMessage
      ? String(body.replyMessage).trim().slice(0, 1500)
      : null;

    const existingCatId = parsePositiveInt(body.existingCategoryId);
    let category = existingCatId !== null ? db.getCategoryById(existingCatId) : null;

    if (!category) {
      if (!label) {
        res.status(400).json({ error: 'يرجى إدخال اسم الزر الرئيسي (مثل: شراء أرقام واتساب).' });
        return;
      }
      const newCatId = db.addCategory(label, icon, description);
      category = db.getCategoryById(newCatId);
    }

    if (!category) {
      res.status(400).json({ error: 'تعذر إنشاء القسم المرتبط بالزر.' });
      return;
    }

    const buttonLabel = label || `${category.icon} ${category.name}`;
    const existingBtn = db
      .getBotButtons(true)
      .find((b) => b.target_type === 'category' && b.target_value.trim() === String(category!.id));

    const button = existingBtn
      ? db.updateBotButton(existingBtn.id, {
          label: buttonLabel,
          row_width: rowWidth,
          reply_message: replyMessage,
          is_active: true,
        })
      : db.addBotButton({
          label: buttonLabel,
          target_type: 'category',
          target_value: String(category.id),
          reply_message: replyMessage,
          row_width: rowWidth,
          is_active: true,
        });

    res.status(201).json({
      ok: true,
      category,
      button,
      categories: db.getAllCategoriesAdmin(),
      botButtons: db.getBotButtons(true),
    });
  });

  app.post('/api/admin/wizard/test-bot-flow', requireAdminAuth, async (req, res) => {
    const body = (req.body ?? {}) as {
      categoryId?: number;
      serviceId?: number;
      commandText?: string;
    };
    const result = await telegramBot.testBotButtonAndServicesFlow({
      categoryId: parsePositiveInt(body.categoryId) ?? undefined,
      serviceId: parsePositiveInt(body.serviceId) ?? undefined,
      commandText: body.commandText ? String(body.commandText).slice(0, 64) : undefined,
    });
    res.json(result);
  });
}
