import { Telegraf, type Context } from 'telegraf';
import { BOT_TOKEN, isPlaceholderValue } from '../config.ts';
import {
  findSmsMappingByParams,
  listSmsEndpointMappings,
  smsProviderService,
  type SmsEndpointMapping,
} from '../services/smsProviderAbstraction.ts';
import {
  BaseBotController,
  buildTelegrafKeyboardRows,
  type BaseControllerDependencies,
} from './baseController.ts';

/**
 * Concrete SMS service controller extending BaseBotController.
 * Adds quick shorthand detection (e.g., "wa 53") and keyword lookup against
 * configured SMS endpoint mappings.
 */
export class SmsServiceBotController extends BaseBotController {
  protected override async onTextMessage(ctx: Context, text: string): Promise<void> {
    const clean = text.trim();
    // Detect quick shorthand like "wa 53" or "tg 187"
    const shorthand = /^([a-zA-Z0-9_-]{2,16})\s+([a-zA-Z0-9_-]{1,16})$/.exec(clean);
    if (shorthand) {
      const [, service_id, country_id] = shorthand;
      const mapped = findSmsMappingByParams(service_id, country_id);
      if (mapped) {
        await this.executePurchaseAndReply(ctx, {
          providerId: mapped.providerId,
          service_id: mapped.service_id,
          country_id: mapped.country_id,
          endpointUrl: mapped.endpointUrl,
        });
        return;
      }
      await ctx.reply(
        `Quick syntax detected. Run /buy ${service_id} ${country_id} <provider_id> to purchase directly.`
      );
      return;
    }

    // Search active mappings by service or country keyword
    const q = clean.toLowerCase();
    const matches = this.getMappings().filter(
      (m) =>
        m.isActive &&
        (m.buttonLabel.toLowerCase().includes(q) ||
          m.countryName.toLowerCase().includes(q) ||
          m.serviceName.toLowerCase().includes(q) ||
          m.service_id.toLowerCase() === q)
    );

    if (matches.length > 0) {
      await ctx.reply(
        `🔎 Found ${matches.length} matching SMS service(s):`,
        {
          reply_markup: {
            inline_keyboard: buildTelegrafKeyboardRows(matches),
          },
        }
      );
      return;
    }

    await super.onTextMessage(ctx, text);
  }
}

export interface TelegrafBotBundle {
  bot: Telegraf<Context>;
  controller: SmsServiceBotController;
}

/**
 * Factory creating a configured Telegraf bot instance wired with SmsServiceBotController.
 * Accepts an explicit token (or safe placeholder for offline/controller testing).
 */
export function createTelegrafBot(
  token: string,
  deps: BaseControllerDependencies = {}
): TelegrafBotBundle {
  const safeToken = token.trim() || '000000:OFFLINE_CONTROLLER_PLACEHOLDER';
  const bot = new Telegraf(safeToken);
  const controller = new SmsServiceBotController(bot, {
    smsClient: deps.smsClient ?? smsProviderService,
    getMappings: deps.getMappings ?? listSmsEndpointMappings,
  });
  controller.register();
  return { bot, controller };
}

class TelegrafRuntimeFacade {
  private bundle: TelegrafBotBundle | null = null;

  public getBundle(): TelegrafBotBundle {
    if (!this.bundle) {
      const token = BOT_TOKEN && !isPlaceholderValue(BOT_TOKEN) ? BOT_TOKEN : '';
      this.bundle = createTelegrafBot(token);
    }
    return this.bundle;
  }

  public getStatus(): {
    framework: 'telegraf';
    controllerClass: string;
    tokenConfigured: boolean;
    registeredCommands: readonly string[];
    activeMappedButtons: number;
    inlineKeyboardPreview: Array<Array<{ text: string; callback_data: string }>>;
  } {
    const mappings: SmsEndpointMapping[] = listSmsEndpointMappings();
    const rows = buildTelegrafKeyboardRows(mappings);
    return {
      framework: 'telegraf',
      controllerClass: 'SmsServiceBotController extends BaseBotController',
      tokenConfigured: Boolean(BOT_TOKEN && !isPlaceholderValue(BOT_TOKEN)),
      registeredCommands: BaseBotController.REGISTERED_COMMANDS,
      activeMappedButtons: mappings.filter((m) => m.isActive).length,
      inlineKeyboardPreview: rows.map((r) =>
        r.map((b) => ({ text: b.text, callback_data: b.callback_data }))
      ),
    };
  }
}

export const telegrafServiceManager = new TelegrafRuntimeFacade();
