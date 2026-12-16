import { Markup, Telegraf, type Context } from 'telegraf';
import type { InlineKeyboardButton } from 'telegraf/types';
import { formatUsdPrice } from '../../shared/currencies.ts';
import {
  findSmsMappingByParams,
  listSmsEndpointMappings,
  smsProviderService,
  validateSmsParameterId,
  type ISmsProviderClient,
  type ParameterizedRequestPreview,
  type SmsEndpointMapping,
} from '../services/smsProviderAbstraction.ts';

export interface BaseControllerDependencies {
  smsClient?: ISmsProviderClient;
  getMappings?: () => SmsEndpointMapping[];
}

export interface CommandExecutionSummary {
  ok: boolean;
  command: string;
  providerId: string;
  country_id: string;
  service_id: string;
  replyText: string;
  requestPreview?: ParameterizedRequestPreview;
  activationId?: string;
  phoneNumber?: string;
  error?: string;
}

/**
 * Packs active SMS endpoint mappings into Telegram InlineKeyboard rows
 * respecting each button's configured rowWidth ('full' | 'half').
 */
export function buildTelegrafKeyboardRows(
  mappings: ReadonlyArray<SmsEndpointMapping>
): InlineKeyboardButton.CallbackButton[][] {
  const active = mappings.filter((m) => m.isActive);
  const rows: InlineKeyboardButton.CallbackButton[][] = [];
  let pendingHalf: InlineKeyboardButton.CallbackButton | null = null;

  for (const mapping of active) {
    const btn = Markup.button.callback(mapping.buttonLabel, mapping.commandCallback);
    if (mapping.rowWidth === 'full') {
      if (pendingHalf) {
        rows.push([pendingHalf]);
        pendingHalf = null;
      }
      rows.push([btn]);
    } else {
      if (pendingHalf) {
        rows.push([pendingHalf, btn]);
        pendingHalf = null;
      } else {
        pendingHalf = btn;
      }
    }
  }

  if (pendingHalf) {
    rows.push([pendingHalf]);
  }
  return rows;
}

/**
 * Base controller for Telegraf Telegram bot integration.
 * Registers core middleware, command handlers, callback routing, and incoming
 * text message hooks so domain controllers can extend service interactions cleanly.
 */
export class BaseBotController {
  protected readonly bot: Telegraf<Context>;
  protected readonly smsClient: ISmsProviderClient;
  protected readonly getMappings: () => SmsEndpointMapping[];
  private readonly activationPhones = new Map<string, string>();
  private initialized = false;

  public static readonly REGISTERED_COMMANDS = [
    '/start',
    '/help',
    '/services',
    '/buy <service_id> <country_id> [provider_id]',
    '/status <provider_id> <activation_id>',
    '/cancel <provider_id> <activation_id>',
  ] as const;

  constructor(bot: Telegraf<Context>, deps: BaseControllerDependencies = {}) {
    this.bot = bot;
    this.smsClient = deps.smsClient ?? smsProviderService;
    this.getMappings = deps.getMappings ?? listSmsEndpointMappings;
  }

  public register(): void {
    if (this.initialized) return;
    this.initialized = true;

    // Global error handler
    this.bot.catch((err, ctx) => {
      console.error(`[Telegraf BaseBotController] Update ${ctx.update.update_id} failed:`, err);
    });

    // Core commands
    this.bot.start((ctx) => this.handleStart(ctx));
    this.bot.help((ctx) => this.handleHelp(ctx));
    this.bot.command('services', (ctx) => this.handleServicesList(ctx));
    this.bot.command('buy', (ctx) => this.handleBuyCommand(ctx));
    this.bot.command('status', (ctx) => this.handleStatusCommand(ctx));
    this.bot.command('cancel', (ctx) => this.handleCancelCommand(ctx));

    // Parameterized inline button callback: buy_sms:<providerId>:<service_id>:<country_id>
    this.bot.action(
      /^buy_sms:([a-z0-9_-]+):([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+)$/,
      async (ctx) => {
        const match = ctx.match;
        const providerId = match[1];
        const service_id = match[2];
        const country_id = match[3];
        await ctx.answerCbQuery(`Requesting ${service_id} (country ${country_id})...`);
        await this.executePurchaseAndReply(ctx, { providerId, service_id, country_id });
      }
    );

    // Inline status check callback: status_sms:<providerId>:<activation_id>
    this.bot.action(/^status_sms:([a-z0-9_-]+):([a-zA-Z0-9_-]+)$/, async (ctx) => {
      const providerId = ctx.match[1];
      const activation_id = ctx.match[2];
      await ctx.answerCbQuery('Checking SMS code...');
      const res = await this.smsClient.getSmsCode({ providerId, activation_id });
      if (res.status === 'received' && res.code) {
        await ctx.reply(`✅ SMS Code Received (${activation_id}): ${res.code}`);
      } else if (res.status === 'waiting') {
        await ctx.reply(
          `⏳ Still waiting for SMS on activation ${activation_id}. Tap «تغيير الرقم» if you want a replacement.`
        );
      } else {
        await ctx.reply(`⚠️ Status check: ${res.error || res.status}`);
      }
    });

    // Zero-fee inline replacement callback: replace_sms:<providerId>:<service_id>:<country_id>:<activation_id>
    this.bot.action(
      /^replace_sms:([a-z0-9_-]+):([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+)$/,
      async (ctx) => {
        const [, providerId, service_id, country_id, activation_id] = ctx.match;
        await ctx.answerCbQuery('Cancelling old number ($0 fee) & requesting a fresh number...');
        if (!this.smsClient.replaceNumber) {
          await ctx.reply('⚠️ Replacement handler is not available on this SMS client.');
          return;
        }
        const res = await this.smsClient.replaceNumber({
          providerId,
          activation_id,
          country_id,
          service_id,
        });
        if (res.status === 'code_already_arrived' && res.code) {
          await ctx.reply(`✅ SMS Code already arrived before replacement: ${res.code}`);
          return;
        }
        if (res.ok && res.status === 'replaced' && res.phoneNumber && res.activationId) {
          const cleanPhone = `+${res.phoneNumber.replace(/^\+/, '')}`;
          this.activationPhones.set(`${providerId}:${res.activationId}`, cleanPhone);
          await ctx.reply(
            [
              `🔄 تم تغيير الرقم مجاناً (${res.providerName || providerId})`,
              `📞 الرقم الجديد: ${cleanPhone}`,
              `🆔 Activation ID: ${res.activationId}`,
              `💰 رسوم التغيير: $0.00`,
            ].join('\n'),
            this.buildActivationActionsKeyboard(providerId, service_id, country_id, res.activationId)
          );
          return;
        }
        await ctx.reply(
          res.status === 'early_cancel_denied'
            ? `⏳ ${res.error || 'Provider requires the minimum cooldown before free status=8 cancel. Please retry shortly (no extra fee charged).'}`
            : `⚠️ ${res.error || 'Could not replace number right now.'}`
        );
      }
    );

    // Zero-fee inline cancel callback: cancel_sms:<providerId>:<activation_id>
    this.bot.action(/^cancel_sms:([a-z0-9_-]+):([a-zA-Z0-9_-]+)$/, async (ctx) => {
      const providerId = ctx.match[1];
      const activation_id = ctx.match[2];
      await ctx.answerCbQuery('جاري إلغاء شراء الرقم واسترداد الرصيد...');
      const res = await this.smsClient.cancelActivation({ providerId, activation_id });
      await ctx.reply(
        res.ok
          ? `✅ تم إلغاء شراء الرقم (${activation_id}) واسترداد المبلغ للمحفظة بدون أي رسوم.`
          : `✅ تم إلغاء الطلب محلياً وإرسال طلب الإلغاء التلقائي للمزود (${activation_id}): ${res.error || 'قيد المعالجة الخلفية'}`
      );
    });

    // Copy phone number callback: copy_sms:<providerId>:<activation_id>
    this.bot.action(/^copy_sms:([a-z0-9_-]+):([a-zA-Z0-9_-]+)$/, async (ctx) => {
      const providerId = ctx.match[1];
      const activation_id = ctx.match[2];
      const phone = this.activationPhones.get(`${providerId}:${activation_id}`);
      if (!phone) {
        await ctx.answerCbQuery('⚠️ لا يوجد رقم محفوظ للنسخ.');
        return;
      }
      await ctx.answerCbQuery(`📋 انسخ الرقم: ${phone}`);
      await ctx.reply(`📋 اضغط على الرقم لنسخه:\n\`${phone}\``, { parse_mode: 'Markdown' });
    });

    // Back to services menu callback
    this.bot.action('back_sms', async (ctx) => {
      await ctx.answerCbQuery('رجوع...');
      await this.handleStart(ctx);
    });

    // Incoming text message handler foundation
    this.bot.on('text', async (ctx) => {
      const text = ctx.message.text.trim();
      if (text.startsWith('/')) {
        await ctx.reply(
          'Unknown command. Use /services to browse mapped SMS services or /help for usage.'
        );
        return;
      }
      await this.onTextMessage(ctx, text);
    });
  }

  protected async handleStart(ctx: Context): Promise<void> {
    const mappings = this.getMappings();
    const rows = buildTelegrafKeyboardRows(mappings);
    const intro = [
      '👋 Welcome to the SMS Verification Bot (Telegraf Controller).',
      'Select a configured service button below or run:',
      '/buy <service_id> <country_id> [provider_id]',
    ].join('\n');

    if (rows.length > 0) {
      await ctx.reply(intro, Markup.inlineKeyboard(rows));
    } else {
      await ctx.reply(`${intro}\n\nNo active SMS endpoint buttons are configured yet.`);
    }
  }

  protected async handleHelp(ctx: Context): Promise<void> {
    const lines = [
      '📘 Available Bot Commands:',
      ...BaseBotController.REGISTERED_COMMANDS.map((cmd) => `• ${cmd}`),
      '',
      'Example: /buy wa 53 grizzlysms',
    ];
    await ctx.reply(lines.join('\n'));
  }

  protected async handleServicesList(ctx: Context): Promise<void> {
    const active = this.getMappings().filter((m) => m.isActive);
    if (active.length === 0) {
      await ctx.reply('No active SMS service mappings configured.');
      return;
    }
    const lines = active.map(
      (m) =>
        `• ${m.buttonLabel} — $${formatUsdPrice(m.priceUsd)} | /buy ${m.service_id} ${m.country_id} ${m.providerId}`
    );
    await ctx.reply(
      `📋 Active Mapped SMS Services (${active.length}):\n${lines.join('\n')}`,
      Markup.inlineKeyboard(buildTelegrafKeyboardRows(active))
    );
  }

  protected async handleBuyCommand(ctx: Context): Promise<void> {
    const rawText = ctx.message && 'text' in ctx.message ? ctx.message.text : '';
    const parts = rawText.trim().split(/\s+/);
    const serviceArg = parts[1];
    const countryArg = parts[2];
    const providerArg = parts[3];

    if (!serviceArg || !countryArg) {
      await ctx.reply(
        'Usage: /buy <service_id> <country_id> [provider_id]\nExample: /buy wa 53 grizzlysms'
      );
      return;
    }

    let service_id: string;
    let country_id: string;
    try {
      service_id = validateSmsParameterId(serviceArg, 'service_id');
      country_id = validateSmsParameterId(countryArg, 'country_id');
    } catch (err) {
      await ctx.reply(`⚠️ ${err instanceof Error ? err.message : 'Invalid parameters.'}`);
      return;
    }

    const mapped = findSmsMappingByParams(service_id, country_id, providerArg);
    const providerId = providerArg?.trim().toLowerCase() || mapped?.providerId || 'herosms';
    await this.executePurchaseAndReply(ctx, {
      providerId,
      service_id,
      country_id,
      endpointUrl: mapped?.endpointUrl,
    });
  }

  protected async handleStatusCommand(ctx: Context): Promise<void> {
    const rawText = ctx.message && 'text' in ctx.message ? ctx.message.text : '';
    const [, providerId, activationId] = rawText.trim().split(/\s+/);
    if (!providerId || !activationId) {
      await ctx.reply('Usage: /status <provider_id> <activation_id>');
      return;
    }
    const res = await this.smsClient.getSmsCode({
      providerId: providerId.toLowerCase(),
      activation_id: activationId,
    });
    if (res.status === 'received' && res.code) {
      await ctx.reply(`✅ SMS Code Received (${activationId}): ${res.code}`);
      return;
    }
    if (res.status === 'waiting') {
      await ctx.reply(`⏳ Activation ${activationId} is still waiting for SMS...`);
      return;
    }
    await ctx.reply(`⚠️ Status check: ${res.error || res.status}`);
  }

  protected async handleCancelCommand(ctx: Context): Promise<void> {
    const rawText = ctx.message && 'text' in ctx.message ? ctx.message.text : '';
    const [, providerId, activationId] = rawText.trim().split(/\s+/);
    if (!providerId || !activationId) {
      await ctx.reply('Usage: /cancel <provider_id> <activation_id>');
      return;
    }
    const res = await this.smsClient.cancelActivation({
      providerId: providerId.toLowerCase(),
      activation_id: activationId,
    });
    await ctx.reply(
      res.ok
        ? `✅ Activation ${activationId} cancelled successfully.`
        : `⚠️ Cancel failed: ${res.error || 'Unknown error'}`
    );
  }

  protected buildActivationActionsKeyboard(
    providerId: string,
    service_id: string,
    country_id: string,
    activationId: string
  ) {
    const statusCb = `status_sms:${providerId}:${activationId}`;
    const replaceCb = `replace_sms:${providerId}:${service_id}:${country_id}:${activationId}`;
    const cancelCb = `cancel_sms:${providerId}:${activationId}`;
    const copyCb = `copy_sms:${providerId}:${activationId}`;
    const rows: InlineKeyboardButton.CallbackButton[][] = [];
    if (new TextEncoder().encode(statusCb).length <= 64) {
      rows.push([Markup.button.callback('📩 استلام الكود', statusCb)]);
    }
    if (new TextEncoder().encode(replaceCb).length <= 64) {
      rows.push([Markup.button.callback('🔄 تغيير الرقم', replaceCb)]);
    }
    if (new TextEncoder().encode(cancelCb).length <= 64) {
      rows.push([Markup.button.callback('❌ الغاء شراء الرقم', cancelCb)]);
    }
    if (new TextEncoder().encode(copyCb).length <= 64) {
      rows.push([Markup.button.callback('📋 نسخ الرقم', copyCb)]);
    }
    rows.push([Markup.button.callback('🔙 رجوع', 'back_sms')]);
    return rows.length > 0 ? Markup.inlineKeyboard(rows) : undefined;
  }

  protected async executePurchaseAndReply(
    ctx: Context,
    params: {
      providerId: string;
      service_id: string;
      country_id: string;
      endpointUrl?: string;
    }
  ): Promise<void> {
    const result = await this.smsClient.purchaseNumber({
      providerId: params.providerId,
      country_id: params.country_id,
      service_id: params.service_id,
      endpointUrl: params.endpointUrl,
    });

    if (result.ok && result.phoneNumber && result.activationId) {
      const cleanPhone = `+${result.phoneNumber.replace(/^\+/, '')}`;
      this.activationPhones.set(`${result.providerId}:${result.activationId}`, cleanPhone);
      const keyboard = this.buildActivationActionsKeyboard(
        result.providerId,
        params.service_id,
        params.country_id,
        result.activationId
      );
      await ctx.reply(
        [
          `✅ Number Purchased via ${result.providerName}`,
          `📞 Number: ${cleanPhone}`,
          `🆔 Activation ID: ${result.activationId}`,
          `🔑 service_id=${params.service_id} | country_id=${params.country_id}`,
          `💡 التغيير يتم فقط عند اختيارك عبر زر «تغيير الرقم».`,
        ].join('\n'),
        keyboard
      );
      return;
    }

    await ctx.reply(
      `⚠️ Purchase failed on ${result.providerName} (service_id=${params.service_id}, country_id=${params.country_id}): ${
        result.error || 'Provider rejected request'
      }`
    );
  }

  /**
   * Extension hook for subclasses to handle free-form incoming user messages.
   */
  protected async onTextMessage(ctx: Context, text: string): Promise<void> {
    await ctx.reply(
      `Received: "${text.slice(0, 80)}". Use /services to pick a service button or /buy <service_id> <country_id>.`
    );
  }

  /**
   * Executes a parameterized purchase check or live request outside of live polling
   * (used by the React Configuration Dashboard to test Telegraf commands safely).
   */
  public async testParameterizedCommand(params: {
    providerId: string;
    country_id: string;
    service_id: string;
    endpointUrl?: string;
    liveExecute?: boolean;
  }): Promise<CommandExecutionSummary> {
    const command = `/buy ${params.service_id} ${params.country_id} ${params.providerId}`;
    try {
      const preview = this.smsClient.buildPurchaseRequestPreview({
        providerId: params.providerId,
        country_id: params.country_id,
        service_id: params.service_id,
        endpointUrl: params.endpointUrl,
      });

      if (!params.liveExecute) {
        return {
          ok: true,
          command,
          providerId: preview.providerId,
          country_id: preview.country_id,
          service_id: preview.service_id,
          requestPreview: preview,
          replyText: [
            `🤖 Telegraf BaseController resolved command: ${command}`,
            `🌐 Target Endpoint: ${preview.method} ${preview.endpointUrl}`,
            `📦 Parameters: service_id=${preview.service_id}, country_id=${preview.country_id}`,
            preview.apiKeyConfigured
              ? `🔐 Server Secret (${preview.envVar}): Configured`
              : `⚠️ Server Secret (${preview.envVar}): Not set (dry-run validated)`,
          ].join('\n'),
        };
      }

      const liveRes = await this.smsClient.purchaseNumber({
        providerId: preview.providerId,
        country_id: preview.country_id,
        service_id: preview.service_id,
        endpointUrl: params.endpointUrl,
      });

      return {
        ok: liveRes.ok,
        command,
        providerId: preview.providerId,
        country_id: preview.country_id,
        service_id: preview.service_id,
        requestPreview: preview,
        activationId: liveRes.activationId,
        phoneNumber: liveRes.phoneNumber,
        error: liveRes.error,
        replyText: liveRes.ok
          ? `✅ Live number allocated: ${liveRes.phoneNumber} (ID: ${liveRes.activationId})`
          : `⚠️ Provider response: ${liveRes.error || 'Request rejected'}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Validation failed.';
      return {
        ok: false,
        command,
        providerId: params.providerId,
        country_id: params.country_id,
        service_id: params.service_id,
        error: msg,
        replyText: `❌ Command validation failed: ${msg}`,
      };
    }
  }
}
