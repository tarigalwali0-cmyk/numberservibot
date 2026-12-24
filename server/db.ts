import {
  ADMIN_ID,
  CHANNEL_ID,
  CHANNEL_INVITE_LINK,
  CHANNEL_USERNAME,
  DEFAULT_PAYMENT_METHODS,
  REFERRAL_REWARD,
  type PaymentMethod,
} from './config.ts';
import { formatPublicChannelPurchaseMessage } from './purchaseNotification.ts';
import {
  CHANNEL_TEMPLATE_SETTING_KEYS,
  DEFAULT_CHANNEL_BOT_BUTTON_LABEL,
  DEFAULT_CHANNEL_BROADCAST_TEMPLATE,
  DEFAULT_CHANNEL_ORDER_BUTTON_LABEL,
} from '../shared/channelBroadcastTemplate.ts';
import {
  DEFAULT_STARS_TOPUP_USD_PER_STAR,
  DEFAULT_TELEGRAM_STARS_PACKAGES,
  TELEGRAM_STARS_BUILTIN_ACTION,
  TELEGRAM_STARS_CATEGORY_ICON,
  TELEGRAM_STARS_CATEGORY_NAME,
  TELEGRAM_STARS_PROVIDER_NAME,
  TELEGRAM_STARS_TOPUP_ENABLED_KEY,
  TELEGRAM_STARS_TOPUP_RATE_KEY,
  parseStarsCountFromApiServiceId,
} from '../shared/telegramStars.ts';
import {
  buildDailyPerformanceSeries,
  type DailyPerformancePoint,
} from '../src/utils/dailyMetrics.ts';
import {
  SqliteDatabasePersistence,
  isSensitiveSettingKey,
  type CallbackRateLimitEntry,
  type PersistedDatabaseSnapshot,
  type WorkspaceConfigBackup,
} from './dbPersistence.ts';
import {
  DEFAULT_BOT_MENU_BUTTONS,
  findDuplicateAndOrphanBotButtons,
  type BotButtonRowWidth,
  type BotButtonStyle,
  type BotButtonTargetType,
  type BotMenuButtonRecord,
  type TelegramButtonStyle,
} from './services/botMenuBuilder.ts';
import {
  DEFAULT_BOT_COMMANDS,
  normalizeCommandName,
  type BotCommandActionType,
  type BotCommandRecord,
  type BotCommandScope,
} from './services/botCommandsRegistry.ts';
import {
  createDefaultSystemButtonsConfig,
  normalizeDefaultSystemButtonsConfig,
  type DefaultSystemButtonsConfig,
  type NavDefaultButtonKey,
  type SmsOrderDefaultButtonKey,
} from './services/defaultBotButtonsConfig.ts';
import {
  cloneDefaultCurrencies,
  ensureSingleDefaultCurrency,
  getDefaultCurrencyFromList,
  normalizeCurrencyCode,
  parseCurrenciesJson,
  resolveCurrencyFromList,
  roundUsdPrecision,
  validateCurrencyInput,
  type CurrencyConfig,
} from '../shared/currencies.ts';

export type {
  BotButtonRowWidth,
  BotButtonStyle,
  BotButtonTargetType,
  BotMenuButtonRecord,
  TelegramButtonStyle,
  BotCommandActionType,
  BotCommandRecord,
  BotCommandScope,
  DefaultSystemButtonsConfig,
  NavDefaultButtonKey,
  SmsOrderDefaultButtonKey,
};

export interface UserRecord {
  telegram_id: number;
  account_id: number;
  username: string;
  first_name: string;
  balance: number;
  referred_by: number | null;
  is_banned: boolean;
  preferred_currency?: string | null;
  is_human_verified?: boolean;
  referral_rewarded?: boolean;
  created_at: string;
}

export interface CategoryRecord {
  id: number;
  name: string;
  icon: string;
  description: string;
  is_active: boolean;
}

export const DEFAULT_MAINTENANCE_TEXT =
  '🛠️ البوت والمتجر حالياً في حالة صيانة مؤقتة لتطوير الخدمات وتحسين الأداء.\n⏳ سوف تعود الخدمة للعمل في أقرب وقت ممكن، شكراً لتفهمكم وصبركم!';

export type ServiceApiType = 'sms' | 'smm' | 'manual';

export interface ServiceRecord {
  id: number;
  category_id: number;
  name: string;
  description: string;
  reply_message?: string | null;
  price: number;
  min_amount: number;
  max_amount: number;
  api_type: ServiceApiType;
  api_service_id: string | null;
  provider_name?: string | null;
  is_active: boolean;
}

export interface DepositRecord {
  id: number;
  user_id: number;
  user_name?: string;
  account_id?: number;
  method: string;
  amount: number;
  currency_code?: string;
  currency_name?: string;
  currency_symbol?: string;
  original_amount?: number;
  exchange_rate?: number;
  receipt_note: string;
  receipt_file_id: string;
  status: 'pending' | 'approved' | 'rejected';
  rejection_reason?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface OrderRecord {
  id: number;
  user_id: number;
  user_name?: string;
  user_account_id?: number;
  service_id: number;
  service_name?: string;
  api_type?: ServiceApiType;
  target_link: string;
  quantity: number;
  cost: number;
  status: 'pending' | 'processing' | 'completed' | 'cancelled';
  activation_id?: string | null;
  phone_number?: string | null;
  sms_code?: string | null;
  sms_service_code?: string | null;
  sms_country_id?: string | null;
  external_order_id?: string | null;
  provider_id?: string | null;
  provider_name?: string | null;
  channel_notified?: boolean;
  channel_notification_error?: string | null;
  channel_message?: string | null;
  replace_count?: number;
  replaced_phones?: string[];
  last_number_assigned_at?: string | null;
  pending_auto_replace?: boolean;
  auto_replace_reason?: 'banned' | 'no_code' | 'manual' | null;
  smm_start_count?: string | null;
  smm_remains?: string | null;
  smm_delivered?: number | null;
  smm_progress_pct?: number | null;
  smm_provider_status?: string | null;
  smm_last_checked_at?: string | null;
  last_notified_status?: string | null;
  last_notified_at?: string | null;
  provider_cost?: number | null;
  activation_expires_at?: string | null;
  can_get_another_sms?: boolean | null;
  created_at: string;
}

export interface ProviderItemOverride {
  provider: 'herosms' | 'jap';
  itemId: string;
  customName?: string;
  customPrice?: number;
  isDisabled?: boolean;
}

export interface RequiredChannelRecord {
  id: number;
  channel_id: string;
  title: string;
  invite_link: string;
  is_active: boolean;
}

export interface BroadcastLogRecord {
  id: number;
  message: string;
  recipients_count: number;
  created_at: string;
}

export interface WebhookAuditRecord {
  id: number;
  timestamp: string;
  ip: string;
  method: string;
  path: string;
  secret_valid: boolean;
  secret_configured: boolean;
  update_id?: number | null;
  status_code: number;
  error?: string | null;
}

export type ProviderLogStatus = 'success' | 'error';

export type ProviderLogAction =
  | 'sms_buy'
  | 'sms_check'
  | 'sms_cancel'
  | 'sms_replace'
  | 'smm_order'
  | 'smm_status'
  | 'balance_check'
  | 'catalog_sync';

export interface ProviderOrderLogRecord {
  id: number;
  timestamp: string;
  provider_id: string;
  provider_name: string;
  category: 'sms' | 'smm';
  action: ProviderLogAction;
  status: ProviderLogStatus;
  order_id?: number | null;
  external_id?: string | null;
  service_code?: string | null;
  country_id?: string | null;
  phone_number?: string | null;
  http_status?: number | null;
  latency_ms?: number | null;
  raw_response?: string | null;
  error_code?: string | null;
  error_message?: string | null;
}

export type DeferredCancelStatus = 'pending' | 'cancelled' | 'expired' | 'failed';

export interface DeferredCancelRecord {
  id: number;
  order_id: number;
  user_id: number;
  provider_id: string;
  provider_name: string;
  activation_id: string;
  phone_number: string;
  reason: 'banned' | 'no_code' | 'manual';
  status: DeferredCancelStatus;
  attempts: number;
  max_attempts: number;
  assigned_at: string;
  unlock_at: string;
  expires_at: string;
  last_attempt_at: string | null;
  completed_at: string | null;
  last_error: string | null;
  created_at: string;
}

export type WalletTransactionType =
  | 'deposit'
  | 'order_debit'
  | 'order_refund'
  | 'admin_adjustment'
  | 'referral_bonus';

export type WalletTransactionStatus = 'pending' | 'approved' | 'rejected' | 'completed';

export interface WalletTransactionRecord {
  id: number;
  user_id: number;
  user_name?: string;
  account_id?: number;
  type: WalletTransactionType;
  direction: 'credit' | 'debit';
  amount: number;
  balance_after?: number | null;
  status: WalletTransactionStatus;
  method_or_source: string;
  reference_type: 'deposit' | 'order' | 'adjustment' | 'referral';
  reference_id?: number | null;
  note?: string;
  currency_code?: string;
  currency_symbol?: string;
  original_amount?: number;
  exchange_rate?: number;
  created_at: string;
}

class InMemoryDatabase {
  private users = new Map<number, UserRecord>();
  private categories = new Map<number, CategoryRecord>();
  private services = new Map<number, ServiceRecord>();
  private deposits = new Map<number, DepositRecord>();
  private orders = new Map<number, OrderRecord>();
  private settings = new Map<string, string>();
  private requiredChannels = new Map<number, RequiredChannelRecord>();
  private broadcastLogs: BroadcastLogRecord[] = [];
  private paymentMethods: Record<string, PaymentMethod> = {};
  private providerOverrides = new Map<string, ProviderItemOverride>();
  private botButtons = new Map<number, BotMenuButtonRecord>();
  private botCommands = new Map<number, BotCommandRecord>();
  private defaultSystemButtons: DefaultSystemButtonsConfig = createDefaultSystemButtonsConfig();
  private deferredCancels = new Map<number, DeferredCancelRecord>();
  private rejectedPhones = new Set<string>();
  private walletTransactions: WalletTransactionRecord[] = [];
  private callbackRateLimits = new Map<string, CallbackRateLimitEntry>();
  private botButtonsClearedIntentionally = false;

  private nextAccountId = 1001;
  private nextCategoryId = 1;
  private nextServiceId = 1;
  private nextDepositId = 1;
  private nextOrderId = 1;
  private nextChannelId = 1;
  private nextBroadcastId = 1;
  private nextBotButtonId = 1;
  private nextBotCommandId = 1;
  private nextDeferredCancelId = 1;
  private nextWalletTxId = 1;

  // High-performance secondary in-memory indexes for fast order/SMS/SMM/user lookups
  private userOrderIndex = new Map<number, number[]>(); // user_id -> order_id[] sorted descending (newest first)
  private activeProcessingSmsOrders = new Set<number>(); // order_id set of active SMS orders
  private activeProcessingSmmOrders = new Set<number>(); // order_id set of active SMM orders
  private ordersByExternalId = new Map<string, number>(); // external_order_id (trimmed) -> order_id
  private ordersByActivationId = new Map<string, number>(); // activation_id (trimmed) -> order_id
  private avoidPhonesCache = new Set<string>(); // normalized phone digits
  private usersByAccountId = new Map<number, number>(); // account_id -> telegram_id

  private persistence: SqliteDatabasePersistence;
  private persistSuspended = false;

  constructor(dbFilePath?: string | null, workspaceBackupPath?: string | null) {
    this.persistence = new SqliteDatabasePersistence(dbFilePath, workspaceBackupPath);
    const snapshot = this.persistence.loadSnapshot();
    const workspaceBackup = this.persistence.loadWorkspaceBackup();
    if (snapshot) {
      this.hydrateFromSnapshot(snapshot);
      const parseIsoMs = (iso?: string | null): number => {
        if (!iso) return 0;
        const ms = Date.parse(iso);
        return Number.isFinite(ms) ? ms : 0;
      };
      const snapshotMs = parseIsoMs(snapshot.lastSavedAt);
      const backupMs = parseIsoMs(workspaceBackup?.updatedAt);
      const backupIsNewerThanDb = Boolean(
        workspaceBackup &&
          (backupMs > 0 && snapshotMs > 0
            ? backupMs > snapshotMs
            : workspaceBackup.updatedAt > snapshot.lastSavedAt)
      );
      const dbIsNewerThanBackup = Boolean(
        !workspaceBackup ||
          (snapshotMs > 0 && backupMs > 0
            ? snapshotMs > backupMs
            : snapshot.lastSavedAt > workspaceBackup.updatedAt)
      );

      if (
        workspaceBackup &&
        (workspaceBackup.botButtons.length > 0 || workspaceBackup.botButtonsClearedIntentionally) &&
        ((this.botButtons.size === 0 && !this.botButtonsClearedIntentionally) ||
          backupIsNewerThanDb)
      ) {
        this.applyWorkspaceBackup(workspaceBackup);
        this.persist();
      } else if (dbIsNewerThanBackup) {
        this.persistence.saveWorkspaceBackup(this.buildSnapshot(), snapshot.lastSavedAt);
      }
    } else {
      this.persistSuspended = true;
      try {
        this.seedDefaults();
        if (workspaceBackup) {
          this.applyWorkspaceBackup(workspaceBackup);
        }
      } finally {
        this.persistSuspended = false;
      }
      this.persist();
    }
    if (this.ensureTelegramStarsCatalog()) {
      this.persist();
    }
    for (const rl of this.persistence.loadCallbackRateLimits()) {
      this.callbackRateLimits.set(rl.rate_key, rl);
    }
  }

  /**
   * Idempotently ensures the Telegram Stars category, default packages, and main-menu
   * button exist without overwriting any custom prices, names, or visibility changes
   * already made by the store admin.
   */
  ensureTelegramStarsCatalog(): boolean {
    let changed = false;
    const prevSuspend = this.persistSuspended;
    this.persistSuspended = true;
    try {
      const hasAnyStarsService = Array.from(this.services.values()).some(
        (s) => parseStarsCountFromApiServiceId(s.api_service_id) !== null
      );
      if (!hasAnyStarsService) {
        let cat = Array.from(this.categories.values()).find(
          (c) => c.name.trim() === TELEGRAM_STARS_CATEGORY_NAME
        );
        const catId = cat
          ? cat.id
          : this.addCategory(
              TELEGRAM_STARS_CATEGORY_NAME,
              TELEGRAM_STARS_CATEGORY_ICON,
              'شحن نجوم تيليجرام الرسمية مباشرة عبر معرف الحساب @username بدون كلمة مرور.'
            );
        for (const pkg of DEFAULT_TELEGRAM_STARS_PACKAGES) {
          this.addService(
            catId,
            pkg.name,
            pkg.description,
            pkg.priceUsd,
            1,
            1,
            'manual',
            pkg.apiServiceId,
            TELEGRAM_STARS_PROVIDER_NAME
          );
        }
        changed = true;
      }

      if (this.settings.get('telegram_stars_menu_seeded') !== '1') {
        const allButtons = Array.from(this.botButtons.values());
        if (allButtons.length > 0 && !this.botButtonsClearedIntentionally) {
          const hasStarsButton = allButtons.some(
            (b) => b.target_type === 'builtin' && b.target_value === TELEGRAM_STARS_BUILTIN_ACTION
          );
          if (!hasStarsButton) {
            const created = this.addBotButton({
              label: '⭐ نجوم تيليجرام',
              target_type: 'builtin',
              target_value: TELEGRAM_STARS_BUILTIN_ACTION,
              parent_button_id: null,
              row_width: 'full',
              button_style: 'primary',
              is_active: true,
            });
            created.sort_order = 45;
            created.is_system = true;
          }
        }
        this.settings.set('telegram_stars_menu_seeded', '1');
        changed = true;
      }
    } finally {
      this.persistSuspended = prevSuspend;
    }
    if (changed && !prevSuspend) {
      this.persist();
    }
    return changed;
  }

  private buildSnapshot(): Omit<PersistedDatabaseSnapshot, 'lastSavedAt'> {
    return {
      users: Array.from(this.users.values()),
      categories: Array.from(this.categories.values()),
      services: Array.from(this.services.values()),
      deposits: Array.from(this.deposits.values()),
      orders: Array.from(this.orders.values()),
      settings: Array.from(this.settings.entries()),
      paymentMethods: structuredClone(this.paymentMethods),
      requiredChannels: Array.from(this.requiredChannels.values()),
      broadcastLogs: [...this.broadcastLogs],
      providerOverrides: Array.from(this.providerOverrides.values()),
      botButtons: Array.from(this.botButtons.values()),
      botCommands: Array.from(this.botCommands.values()),
      defaultSystemButtons: structuredClone(this.defaultSystemButtons),
      deferredCancels: Array.from(this.deferredCancels.values()),
      rejectedPhones: Array.from(this.rejectedPhones.values()),
      providerLogs: [...this.providerOrderLogs],
      walletTransactions: [...this.walletTransactions],
      botButtonsClearedIntentionally:
        this.botButtons.size > 0 ? false : this.botButtonsClearedIntentionally,
      counters: {
        nextAccountId: this.nextAccountId,
        nextCategoryId: this.nextCategoryId,
        nextServiceId: this.nextServiceId,
        nextDepositId: this.nextDepositId,
        nextOrderId: this.nextOrderId,
        nextChannelId: this.nextChannelId,
        nextBroadcastId: this.nextBroadcastId,
        nextBotButtonId: this.nextBotButtonId,
        nextBotCommandId: this.nextBotCommandId,
        nextDeferredCancelId: this.nextDeferredCancelId,
      },
    };
  }

  exportWorkspaceConfig(): WorkspaceConfigBackup {
    const snap = this.buildSnapshot();
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      botButtonsClearedIntentionally: Boolean(snap.botButtonsClearedIntentionally),
      botButtons: snap.botButtons,
      categories: snap.categories,
      services: snap.services,
      botCommands: snap.botCommands,
      defaultSystemButtons: snap.defaultSystemButtons,
      providerOverrides: snap.providerOverrides,
      requiredChannels: snap.requiredChannels,
      paymentMethods: snap.paymentMethods,
      settings: snap.settings.filter(([key]) => !isSensitiveSettingKey(key)),
      counters: {
        nextCategoryId: snap.counters.nextCategoryId,
        nextServiceId: snap.counters.nextServiceId,
        nextBotButtonId: snap.counters.nextBotButtonId,
        nextBotCommandId: snap.counters.nextBotCommandId,
        nextChannelId: snap.counters.nextChannelId,
      },
    };
  }

  importWorkspaceConfig(backup: WorkspaceConfigBackup): void {
    this.persistSuspended = true;
    try {
      this.applyWorkspaceBackup(backup);
    } finally {
      this.persistSuspended = false;
    }
    this.persist();
  }

  private applyWorkspaceBackup(backup: WorkspaceConfigBackup): void {
    const isSafeUrl = (raw: unknown): boolean => {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (!str || str.length > 500) return false;
      try {
        const parsed = new URL(str);
        return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
      } catch {
        return false;
      }
    };
    const cleanText = (raw: unknown, maxLen: number, fallback = ''): string =>
      String(raw ?? fallback)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .trim()
        .slice(0, maxLen);

    const rawCategories = Array.isArray(backup.categories) ? backup.categories : [];
    const categories: CategoryRecord[] = [];
    for (const c of rawCategories) {
      if (!c || typeof c !== 'object') continue;
      const id = Number((c as any).id);
      const name = cleanText((c as any).name, 80);
      if (!Number.isInteger(id) || id <= 0 || !name) continue;
      categories.push({
        id,
        name,
        icon: cleanText((c as any).icon, 16, '📁') || '📁',
        description: cleanText((c as any).description, 500),
        is_active: Boolean((c as any).is_active),
      });
    }

    const rawServices = Array.isArray(backup.services) ? backup.services : [];
    const services: ServiceRecord[] = [];
    for (const s of rawServices) {
      if (!s || typeof s !== 'object') continue;
      const id = Number((s as any).id);
      const category_id = Number((s as any).category_id ?? 0);
      const name = cleanText((s as any).name, 140);
      const price = Number((s as any).price);
      const min_amount = Math.max(1, Math.trunc(Number((s as any).min_amount ?? 1)) || 1);
      const max_amount = Math.max(min_amount, Math.trunc(Number((s as any).max_amount ?? min_amount)) || min_amount);
      const api_type: ServiceApiType =
        (s as any).api_type === 'sms' || (s as any).api_type === 'smm' || (s as any).api_type === 'manual'
          ? (s as any).api_type
          : 'manual';
      if (
        !Number.isInteger(id) ||
        id <= 0 ||
        !Number.isInteger(category_id) ||
        category_id < 0 ||
        !name ||
        !Number.isFinite(price) ||
        price < 0 ||
        price > 100_000
      ) {
        continue;
      }
      services.push({
        id,
        category_id,
        name,
        description: cleanText((s as any).description, 600),
        reply_message:
          (s as any).reply_message != null ? cleanText((s as any).reply_message, 1500) || null : null,
        price,
        min_amount,
        max_amount,
        api_type,
        api_service_id:
          (s as any).api_service_id != null ? cleanText((s as any).api_service_id, 80) || null : null,
        provider_name:
          (s as any).provider_name != null ? cleanText((s as any).provider_name, 64) || null : null,
        is_active: Boolean((s as any).is_active),
      });
    }

    const rawButtons = Array.isArray(backup.botButtons) ? backup.botButtons : [];
    const allowedBtnTypes = new Set(['category', 'service', 'provider', 'submenu', 'text', 'url', 'builtin']);
    const allowedBtnStyles = new Set(['success', 'primary', 'danger', 'default']);
    const botButtons: BotMenuButtonRecord[] = [];
    for (const b of rawButtons) {
      if (!b || typeof b !== 'object') continue;
      const id = Number((b as any).id);
      const label = cleanText((b as any).label, 64);
      const target_type = String((b as any).target_type ?? '');
      const target_value = cleanText((b as any).target_value, 1500);
      if (!Number.isInteger(id) || id <= 0 || !label || !allowedBtnTypes.has(target_type) || !target_value) {
        continue;
      }
      if (target_type === 'url' && !isSafeUrl(target_value)) {
        continue;
      }
      const rawStyle = (b as any).button_style;
      const rawParent = (b as any).parent_button_id;
      const parent_button_id =
        rawParent === null || rawParent === undefined
          ? null
          : Number.isInteger(Number(rawParent)) && Number(rawParent) > 0
            ? Number(rawParent)
            : null;
      botButtons.push({
        id,
        label,
        target_type: target_type as BotButtonTargetType,
        target_value,
        reply_message:
          (b as any).reply_message != null ? cleanText((b as any).reply_message, 1500) || null : null,
        parent_button_id,
        row_width: (b as any).row_width === 'half' ? 'half' : 'full',
        ...(typeof rawStyle === 'string' && allowedBtnStyles.has(rawStyle)
          ? { button_style: rawStyle as BotButtonStyle }
          : {}),
        sort_order: Number.isFinite(Number((b as any).sort_order)) ? Number((b as any).sort_order) : 10,
        is_active: Boolean((b as any).is_active),
        is_system: Boolean((b as any).is_system),
        created_at: cleanText((b as any).created_at, 40) || new Date().toISOString(),
      });
    }

    const rawCommands = Array.isArray(backup.botCommands) ? backup.botCommands : [];
    const allowedCmdTypes = new Set(['builtin', 'category', 'service', 'provider', 'text']);
    const botCommands: BotCommandRecord[] = [];
    for (const c of rawCommands) {
      if (!c || typeof c !== 'object') continue;
      const id = Number((c as any).id);
      const command = cleanText((c as any).command, 32).replace(/^\//, '').toLowerCase();
      const description = cleanText((c as any).description, 256);
      const action_type = String((c as any).action_type ?? '');
      const action_value = cleanText((c as any).action_value, 200);
      if (
        !Number.isInteger(id) ||
        id <= 0 ||
        !/^[a-z0-9_]{1,32}$/.test(command) ||
        !description ||
        !allowedCmdTypes.has(action_type) ||
        !action_value
      ) {
        continue;
      }
      botCommands.push({
        id,
        command,
        description,
        action_type: action_type as BotCommandActionType,
        action_value,
        reply_message:
          (c as any).reply_message != null ? cleanText((c as any).reply_message, 1500) || null : null,
        scope: (c as any).scope === 'admin' ? 'admin' : 'public',
        sort_order: Number.isFinite(Number((c as any).sort_order)) ? Number((c as any).sort_order) : 10,
        is_active: Boolean((c as any).is_active),
        is_system: Boolean((c as any).is_system),
        created_at: cleanText((c as any).created_at, 40) || new Date().toISOString(),
      });
    }

    const rawOverrides = Array.isArray(backup.providerOverrides) ? backup.providerOverrides : [];
    const providerOverrides: ProviderItemOverride[] = [];
    for (const ov of rawOverrides) {
      if (!ov || typeof ov !== 'object') continue;
      const provider = (ov as any).provider === 'jap' ? 'jap' : (ov as any).provider === 'herosms' ? 'herosms' : null;
      const itemId = cleanText((ov as any).itemId, 80);
      if (!provider || !itemId) continue;
      const customPrice = Number((ov as any).customPrice);
      providerOverrides.push({
        provider,
        itemId,
        ...((ov as any).customName ? { customName: cleanText((ov as any).customName, 140) } : {}),
        ...(Number.isFinite(customPrice) && customPrice >= 0 && customPrice <= 100_000
          ? { customPrice }
          : {}),
        ...((ov as any).isDisabled ? { isDisabled: true } : {}),
      });
    }

    const rawChannels = Array.isArray(backup.requiredChannels) ? backup.requiredChannels : [];
    const requiredChannels: RequiredChannelRecord[] = [];
    for (const ch of rawChannels) {
      if (!ch || typeof ch !== 'object') continue;
      const id = Number((ch as any).id);
      const channel_id = cleanText((ch as any).channel_id, 100);
      const title = cleanText((ch as any).title, 120);
      const invite_link = cleanText((ch as any).invite_link, 500);
      if (!Number.isInteger(id) || id <= 0 || !channel_id || !title || !isSafeUrl(invite_link)) {
        continue;
      }
      requiredChannels.push({
        id,
        channel_id,
        title,
        invite_link,
        is_active: Boolean((ch as any).is_active),
      });
    }

    const settings = Array.isArray(backup.settings) ? backup.settings : [];

    if (categories.length > 0) {
      this.categories = new Map(categories.map((c) => [c.id, c]));
    }
    if (services.length > 0) {
      this.services = new Map(services.map((s) => [s.id, s]));
    }
    this.botButtons = new Map(botButtons.map((b) => [b.id, b]));
    this.botButtonsClearedIntentionally =
      this.botButtons.size > 0 ? false : Boolean(backup.botButtonsClearedIntentionally);

    if (botCommands.length > 0) {
      this.botCommands = new Map(botCommands.map((c) => [c.id, c]));
    }
    if (backup.defaultSystemButtons && typeof backup.defaultSystemButtons === 'object') {
      this.defaultSystemButtons = normalizeDefaultSystemButtonsConfig(backup.defaultSystemButtons);
    }
    this.providerOverrides = new Map(
      providerOverrides.map((ov) => [this.providerOverrideKey(ov.provider, ov.itemId), ov])
    );
    if (requiredChannels.length > 0) {
      this.requiredChannels = new Map(requiredChannels.map((ch) => [ch.id, ch]));
    }
    if (backup.paymentMethods && typeof backup.paymentMethods === 'object') {
      const sanitizedMethods: Record<string, PaymentMethod> = {};
      for (const [pmKey, pmVal] of Object.entries(backup.paymentMethods)) {
        const cleanKey = cleanText(pmKey, 48).toLowerCase();
        if (!cleanKey || !/^[a-z0-9_-]+$/.test(cleanKey) || !pmVal || typeof pmVal !== 'object') continue;
        const title = cleanText((pmVal as any).title, 120);
        const details = String((pmVal as any).details ?? '')
          .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
          .trim()
          .slice(0, 1500);
        if (title && details) {
          sanitizedMethods[cleanKey] = { title, details };
        }
      }
      if (Object.keys(sanitizedMethods).length > 0) {
        this.paymentMethods = sanitizedMethods;
      }
    }
    for (const entry of settings) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const [rawK, rawV] = entry;
      if (typeof rawK !== 'string' || typeof rawV !== 'string') continue;
      const k = cleanText(rawK, 80);
      if (!k || isSensitiveSettingKey(k)) continue;
      const v = rawV
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .slice(0, 50_000);
      this.settings.set(k, v);
    }

    const maxCatId = Array.from(this.categories.keys()).reduce((m, id) => Math.max(m, id), 0);
    const maxSvcId = Array.from(this.services.keys()).reduce((m, id) => Math.max(m, id), 0);
    const maxBtnId = Array.from(this.botButtons.keys()).reduce((m, id) => Math.max(m, id), 0);
    const maxCmdId = Array.from(this.botCommands.keys()).reduce((m, id) => Math.max(m, id), 0);
    const maxChanId = Array.from(this.requiredChannels.keys()).reduce((m, id) => Math.max(m, id), 0);

    const counters = backup.counters ?? {
      nextCategoryId: 1,
      nextServiceId: 1,
      nextBotButtonId: 1,
      nextBotCommandId: 1,
      nextChannelId: 1,
    };

    this.nextCategoryId = Math.max(
      this.nextCategoryId,
      Number(counters.nextCategoryId) || 1,
      maxCatId + 1
    );
    this.nextServiceId = Math.max(
      this.nextServiceId,
      Number(counters.nextServiceId) || 1,
      maxSvcId + 1
    );
    this.nextBotButtonId = Math.max(
      this.nextBotButtonId,
      Number(counters.nextBotButtonId) || 1,
      maxBtnId + 1
    );
    this.nextBotCommandId = Math.max(
      this.nextBotCommandId,
      Number(counters.nextBotCommandId) || 1,
      maxCmdId + 1
    );
    this.nextChannelId = Math.max(
      this.nextChannelId,
      Number(counters.nextChannelId) || 1,
      maxChanId + 1
    );
  }

  private hydrateFromSnapshot(snapshot: PersistedDatabaseSnapshot): void {
    this.users = new Map(snapshot.users.map((u) => [u.telegram_id, u]));
    this.categories = new Map(snapshot.categories.map((c) => [c.id, c]));
    this.services = new Map(snapshot.services.map((s) => [s.id, s]));
    this.deposits = new Map(snapshot.deposits.map((d) => [d.id, d]));
    this.orders = new Map(snapshot.orders.map((o) => [o.id, o]));
    this.settings = new Map(snapshot.settings);
    this.paymentMethods =
      Object.keys(snapshot.paymentMethods).length > 0
        ? snapshot.paymentMethods
        : structuredClone(DEFAULT_PAYMENT_METHODS);
    this.requiredChannels = new Map(snapshot.requiredChannels.map((ch) => [ch.id, ch]));
    this.broadcastLogs = [...snapshot.broadcastLogs];
    this.providerOverrides = new Map(
      snapshot.providerOverrides.map((ov) => [
        this.providerOverrideKey(ov.provider, ov.itemId),
        ov,
      ])
    );
    this.botButtons = new Map(snapshot.botButtons.map((b) => [b.id, b]));
    this.botCommands = new Map(snapshot.botCommands.map((c) => [c.id, c]));
    this.defaultSystemButtons = snapshot.defaultSystemButtons;
    this.deferredCancels = new Map(snapshot.deferredCancels.map((dc) => [dc.id, dc]));
    this.rejectedPhones = new Set(snapshot.rejectedPhones);
    this.providerOrderLogs = Array.isArray(snapshot.providerLogs) ? [...snapshot.providerLogs] : [];
    const maxLogId = this.providerOrderLogs.reduce((m, l) => Math.max(m, l.id), 0);
    this.nextProviderLogId = Math.max(this.nextProviderLogId, maxLogId + 1);
    this.walletTransactions = Array.isArray(snapshot.walletTransactions)
      ? [...snapshot.walletTransactions]
      : [];
    const maxWalletTxId = this.walletTransactions.reduce((m, tx) => Math.max(m, tx.id), 0);
    this.nextWalletTxId = Math.max(this.nextWalletTxId, maxWalletTxId + 1);
    this.botButtonsClearedIntentionally =
      this.botButtons.size > 0 ? false : Boolean(snapshot.botButtonsClearedIntentionally);

    this.nextAccountId = snapshot.counters.nextAccountId;
    this.nextCategoryId = snapshot.counters.nextCategoryId;
    this.nextServiceId = snapshot.counters.nextServiceId;
    this.nextDepositId = snapshot.counters.nextDepositId;
    this.nextOrderId = snapshot.counters.nextOrderId;
    this.nextChannelId = snapshot.counters.nextChannelId;
    this.nextBroadcastId = snapshot.counters.nextBroadcastId;
    this.nextBotButtonId = snapshot.counters.nextBotButtonId;
    this.nextBotCommandId = snapshot.counters.nextBotCommandId;
    this.nextDeferredCancelId = snapshot.counters.nextDeferredCancelId;
    this.rebuildIndexes();
    this.syncMissingWalletTransactions();
  }

  private rebuildIndexes(): void {
    this.userOrderIndex.clear();
    this.activeProcessingSmsOrders.clear();
    this.activeProcessingSmmOrders.clear();
    this.ordersByExternalId.clear();
    this.ordersByActivationId.clear();
    this.avoidPhonesCache.clear();
    this.usersByAccountId.clear();

    for (const u of this.users.values()) {
      this.usersByAccountId.set(u.account_id, u.telegram_id);
    }

    for (const phone of this.rejectedPhones) {
      const d = this.normalizeDigits(phone);
      if (d.length >= 6) this.avoidPhonesCache.add(d);
    }

    const sortedOrders = Array.from(this.orders.values()).sort((a, b) => b.id - a.id);
    for (const order of sortedOrders) {
      this.indexOrder(order, false);
    }
  }

  private indexOrder(order: OrderRecord, prependToUserList = false): void {
    let userList = this.userOrderIndex.get(order.user_id);
    if (!userList) {
      userList = [];
      this.userOrderIndex.set(order.user_id, userList);
    }
    if (prependToUserList) {
      const existingIdx = userList.indexOf(order.id);
      if (existingIdx !== -1) {
        userList.splice(existingIdx, 1);
      }
      userList.unshift(order.id);
    } else {
      if (!userList.includes(order.id)) {
        userList.push(order.id);
      }
    }

    if (order.api_type === 'sms' && order.status === 'processing' && Boolean(order.activation_id)) {
      this.activeProcessingSmsOrders.add(order.id);
    } else {
      this.activeProcessingSmsOrders.delete(order.id);
    }

    if (
      order.provider_id !== 'gramix' &&
      order.provider_id !== 'krab' &&
      (order.api_type === 'smm' || Boolean(order.external_order_id)) &&
      Boolean(order.external_order_id) &&
      (order.status === 'pending' || order.status === 'processing')
    ) {
      this.activeProcessingSmmOrders.add(order.id);
    } else {
      this.activeProcessingSmmOrders.delete(order.id);
    }

    if (order.external_order_id) {
      const extKey = order.external_order_id.trim();
      if (extKey) {
        this.ordersByExternalId.set(extKey, order.id);
      }
    }

    if (order.activation_id) {
      const actKey = order.activation_id.trim();
      if (actKey) {
        this.ordersByActivationId.set(actKey, order.id);
      }
    }

    if (order.phone_number) {
      const d = this.normalizeDigits(order.phone_number);
      if (d.length >= 6) this.avoidPhonesCache.add(d);
    }
    if (Array.isArray(order.replaced_phones)) {
      for (const p of order.replaced_phones) {
        const d = this.normalizeDigits(p);
        if (d.length >= 6) this.avoidPhonesCache.add(d);
      }
    }
  }

  private persist(): string {
    if (this.persistSuspended) return new Date().toISOString();
    return this.persistence.saveSnapshot(this.buildSnapshot());
  }

  getDatabaseSummary() {
    const allButtons = Array.from(this.botButtons.values());
    const rootButtons = allButtons.filter((b) => (b.parent_button_id ?? null) === null).length;
    const childButtons = allButtons.filter((b) => (b.parent_button_id ?? null) !== null).length;
    const submenus = allButtons.filter((b) => b.target_type === 'submenu').length;
    const linkedServiceButtons = allButtons.filter((b) => b.target_type === 'service').length;
    const activeServices = this.getActiveServices().length;

    return {
      persistent: this.persistence.isPersistent(),
      dbPath: this.persistence.getDbPath(),
      workspaceBackupPath: this.persistence.getWorkspaceBackupPath(),
      lastSavedAt: this.persistence.getLastSavedAt(),
      counts: {
        categories: this.categories.size,
        services: this.services.size,
        activeServices,
        botButtons: allButtons.length,
        rootButtons,
        submenus,
        childButtons,
        linkedServiceButtons,
        botCommands: this.botCommands.size,
        users: this.users.size,
        orders: this.orders.size,
      },
    };
  }

  saveAllToDatabase() {
    // Ensure active service-linked buttons keep their target service active without force-activating hidden/staging categories
    for (const btn of this.botButtons.values()) {
      if (!btn.is_active || btn.target_type !== 'service') continue;
      const svcId = Number.parseInt(btn.target_value, 10);
      if (!Number.isFinite(svcId)) continue;
      const svc = this.services.get(svcId);
      if (svc && !svc.is_active) {
        svc.is_active = true;
      }
    }
    const savedAt = this.persistence.saveSnapshot(this.buildSnapshot());
    return {
      ok: true,
      savedAt,
      ...this.getDatabaseSummary(),
    };
  }

  closePersistence(): void {
    this.persistence.close();
  }

  private seedDefaults() {
    this.paymentMethods = structuredClone(DEFAULT_PAYMENT_METHODS);
    this.seedDefaultBotCommands();
    this.defaultSystemButtons = createDefaultSystemButtonsConfig();

    // Seed default text settings matching original Python defaults
    this.settings.set(
      'welcome_text',
      '👋 أهلاً بك يا {name} في بوت خدمات نمبر برو! 🌟\n\n🆔 معرّف حسابك الخاص (ID): {id}\n💰 رصيدك المتوفر: ${balance}\n\nالمنصة الأولى المتكاملة لشراء وتفعيل الأرقام الافتراضية وخدمات السوشيال ميديا وشحن الألعاب.'
    );
    this.settings.set(
      'channel_sub_text',
      '⚠️ عذراً، يجب عليك الانضمام إلى القنوات والمجموعات التالية أولاً لاستخدام البوت!\n\n👇 يرجى الانضمام إلى الروابط أدناه ثم الضغط على زر «تحقق من الاشتراك»:'
    );
    this.settings.set(
      'deposit_text',
      '💳 بوابة شحن الرصيد:\nاختر طريقة الدفع المناسبة لك لإظهار بيانات التحويل، ثم أرسل بيانات/إشعار التحويل لتأكيد الإيداع في محفظتك فوراً.'
    );
    this.settings.set(
      'support_text',
      '💬 الدعم الفني وخدمة العملاء:\nإذا واجهتك أي مشكلة في شحن الرصيد أو تنفيذ الطلبات، فريق الدعم متواجد لخدمتك على مدار الساعة.\nمعرف الأدمن: {admin_id}'
    );
    this.settings.set(
      'referral_text',
      '👥 نظام الإحالة ومكافآت الأصدقاء:\nاحصل على ${reward} رصيد مجاني يُضاف لمحفظتك تلقائياً عن كل صديق ينضم عبر رابطك الخاص!\n\n🔗 رابط الدعوة: {link}'
    );
    this.settings.set('referral_reward', String(REFERRAL_REWARD));
    this.settings.set(TELEGRAM_STARS_TOPUP_ENABLED_KEY, '1');
    this.settings.set(TELEGRAM_STARS_TOPUP_RATE_KEY, String(DEFAULT_STARS_TOPUP_USD_PER_STAR));
    this.settings.set('public_channel_id', CHANNEL_ID);
    this.settings.set(CHANNEL_TEMPLATE_SETTING_KEYS.enabled, '1');
    this.settings.set(
      CHANNEL_TEMPLATE_SETTING_KEYS.template,
      DEFAULT_CHANNEL_BROADCAST_TEMPLATE
    );
    this.settings.set(CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonEnabled, '1');
    this.settings.set(
      CHANNEL_TEMPLATE_SETTING_KEYS.orderButtonLabel,
      DEFAULT_CHANNEL_ORDER_BUTTON_LABEL
    );
    this.settings.set(CHANNEL_TEMPLATE_SETTING_KEYS.botButtonEnabled, '1');
    this.settings.set(
      CHANNEL_TEMPLATE_SETTING_KEYS.botButtonLabel,
      DEFAULT_CHANNEL_BOT_BUTTON_LABEL
    );
    this.settings.set(CHANNEL_TEMPLATE_SETTING_KEYS.buttonLayout, 'row');
    this.settings.set('provider_profit_margin', '20');
    this.settings.set(
      'categories_menu_text',
      '🛍️ *الأقسام والخدمات المتوفرة:*\n━━━━━━━━━━━━━━━━━━\nاختر القسم أو المزود المباشر أدناه لاستعراض الخدمات والأسعار:'
    );
    this.settings.set('show_herosms_section', '1');
    this.settings.set('herosms_section_label', '📱 جميع برمجيات Hero-SMS');
    this.settings.set(
      'herosms_section_text',
      '📱 *جميع برمجيات Hero-SMS المتوفرة*\nاختر البرنامج لعرض الدول والأسعار الفورية:'
    );
    this.settings.set('show_jap_section', '1');
    this.settings.set('jap_section_label', '🚀 جميع خدمات JAP');
    this.settings.set(
      'jap_section_text',
      '🚀 *جميع خدمات JustAnotherPanel المباشرة*\nاختر القسم لعرض الخدمات المتاحة:'
    );
    this.settings.set('currencies_json', JSON.stringify(cloneDefaultCurrencies()));
    this.settings.set('human_verification_enabled', '1');
    this.settings.set('maintenance_mode', '0');
    this.settings.set('maintenance_text', DEFAULT_MAINTENANCE_TEXT);

    // Seed default required channel
    this.addRequiredChannel(
      CHANNEL_ID,
      `قناة @${CHANNEL_USERNAME} الرسمية`,
      CHANNEL_INVITE_LINK
    );

    // Seed default admin and demo customer accounts
    this.createSeedUser({
      telegram_id: ADMIN_ID,
      username: 'admin_owner',
      first_name: 'المشرف العام',
      balance: 25.0,
      referred_by: null,
    });
    this.createSeedUser({
      telegram_id: 500100200,
      username: 'ahmed_user',
      first_name: 'أحمد محمد',
      balance: 8.5,
      referred_by: ADMIN_ID,
    });

    // Seed exact 6 original categories (IDs 1..6) followed by 4 new multi-provider categories (IDs 7..10)
    const catDefs: Array<[string, string, string]> = [
      [
        'أرقام واتساب وتفعيل SMS',
        '📱',
        'أرقام افتراضية فورية لاستقبال أكواد التفعيل لواتساب وتليجرام ومختلف التطبيقات.',
      ],
      [
        'حسابات تليجرام جاهزة (Session/Tdata)',
        '✈️',
        'حسابات تليجرام جاهزة ونظيفة مفعّلة بأرقام دولية مع تسليم سريع.',
      ],
      [
        'خدمات إنستغرام (متابعين ولايكات)',
        '📷',
        'زيادة متابعين ولايكات ومشاهدات إنستغرام بجودة عالية وتنفيذ تلقائي سريع.',
      ],
      [
        'خدمات تيك توك (مشاهدات ومتابعين)',
        '🎵',
        'تعزيز حسابات ومقاطع تيك توك بمتابعين ومشاهدات فائقة السرعة.',
      ],
      [
        'خدمات تيليجرام (أعضاء ومشاهدات)',
        '📢',
        'تزويد القنوات والمجموعات بأعضاء ومشاهدات ثابتة وبأفضل الأسعار.',
      ],
      [
        'شحن ألعاب (شدات ببجي وفري فاير)',
        '🎮',
        'شحن شدات ببجي موبايل وجواهر الألعاب بشكل رسمي وفوري عبر الـ ID.',
      ],
      [
        'أرقام Non-VoIP وحسابات عالمية',
        '🛡️',
        'أرقام شرائح حقيقية عالية القبول لتفعيل ChatGPT، PayPal، Google، و Discord عبر SMSPool و GrizzlySMS.',
      ],
      [
        'أرقام اقتصادية وتفعيل سريع',
        '⚡',
        'أرقام افتراضية بأسعار اقتصادية وتوفر فوري عبر 5sim و Vak-SMS لمختلف التطبيقات العالمية.',
      ],
      [
        'خدمات يوتيوب ومنصة X (تويتر)',
        '🎬',
        'مشاهدات ومشتركين يوتيوب ومتابعين وتفاعل منصة X بجودة وكالات وثبات عالٍ عبر Peakerr و SMMKings.',
      ],
      [
        'خدمات فيسبوك وسناب شات والجملة',
        '🌐',
        'باقات جملة اقتصادية لمتابعين ولايكات فيسبوك ومشاهدات سناب شات وريلز إنستغرام عبر BulkFollows و Peakerr.',
      ],
    ];
    const catMap = new Map<string, number>();
    for (const [name, icon, description] of catDefs) {
      const id = this.addCategory(name, icon, description);
      catMap.set(name, id);
    }

    // Seed exact 11 original services (IDs 1..11) followed by 16 new multi-provider services (IDs 12..27)
    // Every API service is bound directly to its own provider name & API service ID
    const svcDefs: Array<
      [string, string, string, number, number, number, ServiceApiType, string | null, string | null]
    > = [
      // Original 11 services (IDs 1..11 preserved)
      ['أرقام واتساب وتفعيل SMS', 'رقم واتساب أمريكي (+1) مع كود تفعيل فوري', 'رقم مؤقت لاستلام كود واتساب لمرة واحدة', 0.5, 1, 1, 'sms', 'wa:187', 'Hero-SMS'],
      ['أرقام واتساب وتفعيل SMS', 'رقم تليجرام بريطاني (+44) كود فوري', 'رقم مؤقت لاستلام كود تليجرام لمرة واحدة', 0.75, 1, 1, 'sms', 'tg:16', 'Hero-SMS'],
      ['أرقام واتساب وتفعيل SMS', 'رقم واتساب روسي (+7) جاهز', 'رقم وهمي مخصص لواتساب', 0.6, 1, 1, 'sms', 'wa:0', 'Hero-SMS'],
      ['حسابات تليجرام جاهزة (Session/Tdata)', 'حساب تليجرام عمر شهر مع ملف Session', 'حساب جاهز ونظيف مفعل برقم دولي', 1.2, 1, 10, 'manual', null, 'تنفيذ مباشر'],
      ['خدمات إنستغرام (متابعين ولايكات)', 'متابعين إنستغرام مكس [ضمان 30 يوم]', 'سرعة 10K باليوم - حقيقي مكس', 0.8, 100, 50000, 'smm', 'auto:instagram followers', 'JustAnotherPanel'],
      ['خدمات إنستغرام (متابعين ولايكات)', 'لايكات إنستغرام فورية [سريعة جداً]', 'تبدأ فوراً بدون كلمة سر', 0.2, 50, 20000, 'smm', 'auto:instagram likes', 'JustAnotherPanel'],
      ['خدمات تيك توك (مشاهدات ومتابعين)', 'مشاهدات تيك توك فائقة السرعة [مليون مشاهدة]', 'السرعة: مليون خلال ساعة', 0.05, 1000, 1000000, 'smm', 'auto:tiktok views', 'JustAnotherPanel'],
      ['خدمات تيك توك (مشاهدات ومتابعين)', 'متابعين تيك توك حقيقيين', 'متابعين بجودة عالية مع ضمان', 1.5, 100, 20000, 'smm', 'auto:tiktok followers', 'JustAnotherPanel'],
      ['خدمات تيليجرام (أعضاء ومشاهدات)', 'أعضاء قنوات ومجموعات تليجرام [ثابتين]', 'إضافة سريعة وأعضاء حسابات حقيقية', 0.9, 100, 25000, 'smm', 'auto:telegram members', 'JustAnotherPanel'],
      ['شحن ألعاب (شدات ببجي وفري فاير)', 'شحن 60 شدة ببجي موبايل (UC)', 'الشحن فوري عبر الـ ID الرسمي', 0.95, 1, 1, 'manual', null, 'تنفيذ مباشر'],
      ['شحن ألعاب (شدات ببجي وفري فاير)', 'شحن 325 شدة ببجي موبايل (UC)', 'الشحن فوري عبر الـ ID الرسمي', 4.8, 1, 1, 'manual', null, 'تنفيذ مباشر'],

      // New SMS Services — SMSPool & GrizzlySMS (Non-VoIP & High-Acceptance)
      ['أرقام Non-VoIP وحسابات عالمية', 'رقم أمريكي Non-VoIP لتفعيل ChatGPT / OpenAI', 'شريحة أمريكية حقيقية (SMSPool) بنسبة نجاح عالية لتفعيل OpenAI', 1.45, 1, 1, 'sms', 'openai:1', 'SMSPool'],
      ['أرقام Non-VoIP وحسابات عالمية', 'رقم أمريكي Non-VoIP لتفعيل PayPal والبنوك', 'رقم شريحة أمريكية موثوقة (SMSPool) مخصص للخدمات المالية وPayPal', 2.1, 1, 1, 'sms', 'paypal:1', 'SMSPool'],
      ['أرقام Non-VoIP وحسابات عالمية', 'رقم ألماني (+49) لتفعيل Google / Gmail', 'تفعيل فوري لحسابات جوجل ويوتيوب (GrizzlySMS) مع استبدال سريع', 0.95, 1, 1, 'sms', 'go:43', 'GrizzlySMS'],
      ['أرقام Non-VoIP وحسابات عالمية', 'رقم بريطاني (+44) لتفعيل Discord ومنصة X', 'رقم بريطاني مستقر (GrizzlySMS) لاستقبال أكواد Discord وX فوراً', 0.85, 1, 1, 'sms', 'ds:16', 'GrizzlySMS'],

      // New SMS Services — 5sim & Vak-SMS (Budget & Fast OTP)
      ['أرقام اقتصادية وتفعيل سريع', 'رقم كندي (+1) لتفعيل واتساب وتليجرام', 'توفر كبير ووصول سريع للكود عبر مزود 5sim لأكثر من 180 دولة', 0.65, 1, 1, 'sms', 'whatsapp:canada', '5sim'],
      ['أرقام اقتصادية وتفعيل سريع', 'رقم هولندي (+31) لتفعيل سناب شات وإنستغرام', 'رقم أوروبي نظيف وسريع عبر 5sim لتفعيل سناب شات وإنستغرام', 0.55, 1, 1, 'sms', 'snapchat:netherlands', '5sim'],
      ['أرقام اقتصادية وتفعيل سريع', 'رقم اقتصادي لتفعيل تيك توك وفيسبوك', 'خيار اقتصادي فوري عبر Vak-SMS لإنشاء وتفعيل حسابات تيك توك وفيسبوك', 0.35, 1, 1, 'sms', 'tk:ru', 'Vak-SMS'],
      ['أرقام اقتصادية وتفعيل سريع', 'رقم إندونيسي (+62) اقتصادي لتفعيل واتساب', 'أرخص رقم متاح لتفعيل واتساب فوراً عبر Vak-SMS مع استرداد تلقائي', 0.3, 1, 1, 'sms', 'wa:id', 'Vak-SMS'],

      // New SMM Services — Peakerr & SMMKings (YouTube & X / Twitter)
      ['خدمات يوتيوب ومنصة X (تويتر)', 'مشاهدات يوتيوب حقيقية سريعة [ضمان عدم نقص]', 'مشاهدات عالية الاحتفاظ مع تعويض تلقائي لمدة 30 يوماً عبر Peakerr', 1.35, 100, 100000, 'smm', 'auto:youtube views', 'Peakerr'],
      ['خدمات يوتيوب ومنصة X (تويتر)', 'مشتركين قناة يوتيوب ثابتين [جودة وكالات]', 'مشتركين حقيقيين بثبات مرتفع ومناسب لتفعيل الربح عبر SMMKings', 6.5, 50, 10000, 'smm', 'auto:youtube subscribers', 'SMMKings'],
      ['خدمات يوتيوب ومنصة X (تويتر)', 'متابعين منصة X (تويتر) حقيقيين مكس', 'زيادة متابعين منصة X بتسليم تدريجي آمن عبر Peakerr', 2.4, 100, 50000, 'smm', 'auto:twitter followers', 'Peakerr'],
      ['خدمات يوتيوب ومنصة X (تويتر)', 'لايكات وإعادة تغريد X فورية', 'تعزيز تفاعل التغريدات فوراً وبجودة عالية عبر SMMKings', 0.9, 50, 25000, 'smm', 'auto:twitter likes', 'SMMKings'],

      // New SMM Services — BulkFollows & Peakerr (Facebook, Snapchat & Wholesale Bundles)
      ['خدمات فيسبوك وسناب شات والجملة', 'متابعين صفحات فيسبوك [جملة اقتصادية]', 'أسعار جملة منافسة لمتابعين صفحات وحسابات فيسبوك عبر BulkFollows', 1.1, 100, 100000, 'smm', 'auto:facebook followers', 'BulkFollows'],
      ['خدمات فيسبوك وسناب شات والجملة', 'لايكات وتفاعل منشورات فيسبوك سريع', 'تفاعل فوري على منشورات وصور فيسبوك بأسعار جملة عبر BulkFollows', 0.45, 100, 50000, 'smm', 'auto:facebook likes', 'BulkFollows'],
      ['خدمات فيسبوك وسناب شات والجملة', 'مشاهدات قصص وأضواء سناب شات فورية', 'رفع مشاهدات سناب شات سبوتلايت والقصص بسرعة عالية عبر Peakerr', 1.2, 500, 100000, 'smm', 'auto:snapchat', 'Peakerr'],
      ['خدمات فيسبوك وسناب شات والجملة', 'باقة مشاهدات ولايكات ريلز إنستغرام [جملة]', 'باقة اقتصادية لتصدر الإكسبلور ورفع مشاهدات الريلز عبر BulkFollows', 0.35, 500, 250000, 'smm', 'auto:instagram reels views', 'BulkFollows'],
    ];

    for (const [catName, name, desc, price, minAmount, maxAmount, apiType, apiServiceId, providerName] of svcDefs) {
      const catId = catMap.get(catName);
      if (catId !== undefined) {
        this.addService(catId, name, desc, price, minAmount, maxAmount, apiType, apiServiceId, providerName);
      }
    }

    // Seed deterministic 30-day order history (oldest -> newest) for analytics & transaction table
    const nowMs = Date.now();
    const demoOrders: Array<{
      daysAgo: number;
      userId: number;
      serviceId: number;
      targetLink: string;
      quantity: number;
      cost: number;
      status: OrderRecord['status'];
      smsCode?: string;
      channelNotified: boolean;
    }> = [
      { daysAgo: 29, userId: 500100200, serviceId: 1, targetLink: '+14155550111 (Act: SIM701011)', quantity: 1, cost: 0.5, status: 'completed', smsCode: '310482', channelNotified: true },
      { daysAgo: 28, userId: ADMIN_ID, serviceId: 5, targetLink: 'https://instagram.com/store_ye', quantity: 250, cost: 2.0, status: 'completed', channelNotified: true },
      { daysAgo: 26, userId: 500100200, serviceId: 10, targetLink: 'PUBG-519044210', quantity: 1, cost: 0.95, status: 'completed', channelNotified: true },
      { daysAgo: 25, userId: 500100200, serviceId: 4, targetLink: '@ready_tg_01', quantity: 2, cost: 2.4, status: 'completed', channelNotified: true },
      { daysAgo: 24, userId: ADMIN_ID, serviceId: 8, targetLink: 'https://tiktok.com/@arab_tech', quantity: 200, cost: 3.0, status: 'completed', channelNotified: true },
      { daysAgo: 22, userId: 500100200, serviceId: 2, targetLink: '+447700900124 (Act: SIM712400)', quantity: 1, cost: 0.75, status: 'completed', smsCode: '904112', channelNotified: true },
      { daysAgo: 22, userId: ADMIN_ID, serviceId: 9, targetLink: 'https://t.me/numberservicbot', quantity: 300, cost: 2.7, status: 'completed', channelNotified: true },
      { daysAgo: 20, userId: 500100200, serviceId: 11, targetLink: 'PUBG-519044210', quantity: 1, cost: 4.8, status: 'completed', channelNotified: true },
      { daysAgo: 19, userId: 500100200, serviceId: 1, targetLink: '+14155550134 (Act: SIM719882)', quantity: 1, cost: 0.5, status: 'cancelled', channelNotified: false },
      { daysAgo: 18, userId: ADMIN_ID, serviceId: 5, targetLink: 'https://instagram.com/digital_hub', quantity: 400, cost: 3.2, status: 'completed', channelNotified: true },
      { daysAgo: 17, userId: 500100200, serviceId: 3, targetLink: '+79165550199 (Act: SIM724109)', quantity: 1, cost: 0.6, status: 'completed', smsCode: '558291', channelNotified: true },
      { daysAgo: 17, userId: ADMIN_ID, serviceId: 6, targetLink: 'https://instagram.com/p/C9xDemo1', quantity: 500, cost: 2.0, status: 'completed', channelNotified: true },
      { daysAgo: 15, userId: 500100200, serviceId: 4, targetLink: '@session_pack_02', quantity: 3, cost: 3.6, status: 'completed', channelNotified: true },
      { daysAgo: 14, userId: ADMIN_ID, serviceId: 8, targetLink: 'https://tiktok.com/@shop_pro', quantity: 300, cost: 4.5, status: 'completed', channelNotified: true },
      { daysAgo: 13, userId: 500100200, serviceId: 1, targetLink: '+14155550155 (Act: SIM735611)', quantity: 1, cost: 0.5, status: 'completed', smsCode: '771904', channelNotified: true },
      { daysAgo: 12, userId: 500100200, serviceId: 11, targetLink: 'PUBG-599812340', quantity: 1, cost: 4.8, status: 'completed', channelNotified: true },
      { daysAgo: 12, userId: ADMIN_ID, serviceId: 2, targetLink: '+447700900311 (Act: SIM741222)', quantity: 1, cost: 0.75, status: 'completed', smsCode: '112840', channelNotified: true },
      { daysAgo: 10, userId: ADMIN_ID, serviceId: 9, targetLink: 'https://t.me/numberservicbot', quantity: 500, cost: 4.5, status: 'completed', channelNotified: true },
      { daysAgo: 9, userId: 500100200, serviceId: 5, targetLink: 'https://instagram.com/yemen_market', quantity: 350, cost: 2.8, status: 'completed', channelNotified: true },
      { daysAgo: 8, userId: 500100200, serviceId: 4, targetLink: '@tg_aged_04', quantity: 2, cost: 2.4, status: 'completed', channelNotified: true },
      { daysAgo: 8, userId: ADMIN_ID, serviceId: 10, targetLink: 'PUBG-519044210', quantity: 1, cost: 0.95, status: 'completed', channelNotified: true },
      { daysAgo: 6, userId: ADMIN_ID, serviceId: 8, targetLink: 'https://tiktok.com/@numberservi', quantity: 400, cost: 6.0, status: 'completed', channelNotified: true },
      { daysAgo: 6, userId: 500100200, serviceId: 1, targetLink: '+14155550178 (Act: SIM761900)', quantity: 1, cost: 0.5, status: 'completed', smsCode: '642310', channelNotified: true },
      { daysAgo: 5, userId: 500100200, serviceId: 9, targetLink: 'https://t.me/vip_offers_ar', quantity: 400, cost: 3.6, status: 'completed', channelNotified: true },
      { daysAgo: 4, userId: ADMIN_ID, serviceId: 11, targetLink: 'PUBG-544091122', quantity: 1, cost: 4.8, status: 'completed', channelNotified: true },
      { daysAgo: 4, userId: 500100200, serviceId: 2, targetLink: '+447700900518 (Act: SIM774210)', quantity: 1, cost: 0.75, status: 'completed', smsCode: '839120', channelNotified: true },
      { daysAgo: 3, userId: ADMIN_ID, serviceId: 5, targetLink: 'https://instagram.com/tech_arabia', quantity: 600, cost: 4.8, status: 'completed', channelNotified: true },
      { daysAgo: 2, userId: 500100200, serviceId: 4, targetLink: '@tdata_bundle_09', quantity: 3, cost: 3.6, status: 'completed', channelNotified: true },
      { daysAgo: 2, userId: ADMIN_ID, serviceId: 1, targetLink: '+14155550188 (Act: SIM790451)', quantity: 1, cost: 0.5, status: 'completed', smsCode: '412098', channelNotified: true },
      { daysAgo: 1, userId: ADMIN_ID, serviceId: 8, targetLink: 'https://tiktok.com/@vip_creator', quantity: 500, cost: 7.5, status: 'completed', channelNotified: true },
      { daysAgo: 1, userId: 500100200, serviceId: 10, targetLink: 'PUBG-581209341', quantity: 1, cost: 0.95, status: 'completed', channelNotified: true },
      { daysAgo: 0, userId: 500100200, serviceId: 1, targetLink: '+14155550192 (Act: SIM810244)', quantity: 1, cost: 0.5, status: 'completed', smsCode: '482910', channelNotified: true },
      { daysAgo: 0, userId: ADMIN_ID, serviceId: 5, targetLink: 'https://instagram.com/numberservi', quantity: 500, cost: 4.0, status: 'processing', channelNotified: true },
    ];

    for (const sample of demoOrders) {
      const user = this.users.get(sample.userId);
      const svc = this.services.get(sample.serviceId);
      if (!user || !svc) continue;
      const id = this.nextOrderId++;
      const orderDate = new Date(nowMs - sample.daysAgo * 86_400_000);
      this.orders.set(id, {
        id,
        user_id: user.telegram_id,
        user_name: user.first_name,
        user_account_id: user.account_id,
        service_id: svc.id,
        service_name: svc.name,
        api_type: svc.api_type,
        provider_name: svc.provider_name ?? null,
        target_link: sample.targetLink,
        quantity: sample.quantity,
        cost: sample.cost,
        status: sample.status,
        sms_code: sample.smsCode ?? null,
        channel_notified: sample.channelNotified,
        channel_notification_error: null,
        channel_message: formatPublicChannelPurchaseMessage({
          orderId: id,
          serviceName: svc.name,
          apiType: svc.api_type,
          cost: sample.cost,
          quantity: sample.quantity,
          status: sample.status,
        }),
        created_at: orderDate.toISOString(),
      });
    }
    this.rebuildIndexes();
  }

  private createSeedUser(data: {
    telegram_id: number;
    username: string;
    first_name: string;
    balance: number;
    referred_by: number | null;
  }) {
    const account_id = this.nextAccountId++;
    this.users.set(data.telegram_id, {
      telegram_id: data.telegram_id,
      account_id,
      username: data.username,
      first_name: data.first_name,
      balance: data.balance,
      referred_by: data.referred_by,
      is_banned: false,
      preferred_currency: null,
      is_human_verified: true,
      referral_rewarded: true,
      created_at: new Date().toISOString(),
    });
  }

  // ---- Users ----
  getOrCreateUser(
    telegramId: number,
    username: string,
    firstName: string,
    referrerId: number | null = null
  ): UserRecord {
    const existing = this.users.get(telegramId);
    if (existing) {
      let changed = false;
      if (username && existing.username !== username) {
        existing.username = username;
        changed = true;
      }
      if (firstName && existing.first_name !== firstName) {
        existing.first_name = firstName;
        changed = true;
      }
      if (changed) this.persist();
      return existing;
    }

    let validReferrer: number | null = null;
    if (referrerId && referrerId !== telegramId && this.users.has(referrerId)) {
      validReferrer = referrerId;
    }

    const requiresHumanVerification =
      telegramId !== ADMIN_ID && this.getSetting('human_verification_enabled', '1') === '1';

    const user: UserRecord = {
      telegram_id: telegramId,
      account_id: this.nextAccountId++,
      username: username || `user_${telegramId}`,
      first_name: firstName || 'مستخدم جديد',
      balance: 0,
      referred_by: validReferrer,
      is_banned: false,
      preferred_currency: null,
      is_human_verified: telegramId === ADMIN_ID,
      referral_rewarded: !requiresHumanVerification,
      created_at: new Date().toISOString(),
    };
    this.users.set(telegramId, user);
    this.usersByAccountId.set(user.account_id, user.telegram_id);

    if (validReferrer !== null && !requiresHumanVerification) {
      const reward = this.getReferralReward();
      const refUser = this.users.get(validReferrer);
      if (refUser) {
        refUser.balance = roundUsdPrecision(refUser.balance + reward);
        this.recordWalletTransaction({
          userId: refUser.telegram_id,
          type: 'referral_bonus',
          direction: 'credit',
          amount: reward,
          balanceAfter: refUser.balance,
          status: 'completed',
          methodOrSource: 'مكافأة إحالة مستخدم',
          referenceType: 'referral',
          referenceId: user.account_id,
          note: `دعوة المستخدم ${user.first_name} (#${user.account_id})`,
        });
      }
      user.referral_rewarded = true;
    }

    this.persist();
    return user;
  }

  setUserHumanVerified(telegramId: number, verified: boolean): UserRecord | null {
    const user = this.users.get(telegramId);
    if (!user) return null;
    user.is_human_verified = Boolean(verified);
    if (verified && user.referred_by !== null && user.referral_rewarded === false) {
      const reward = this.getReferralReward();
      const refUser = this.users.get(user.referred_by);
      if (refUser) {
        refUser.balance = roundUsdPrecision(refUser.balance + reward);
        this.recordWalletTransaction({
          userId: refUser.telegram_id,
          type: 'referral_bonus',
          direction: 'credit',
          amount: reward,
          balanceAfter: refUser.balance,
          status: 'completed',
          methodOrSource: 'مكافأة إحالة مستخدم',
          referenceType: 'referral',
          referenceId: user.account_id,
          note: `دعوة المستخدم ${user.first_name} (#${user.account_id})`,
        });
      }
      user.referral_rewarded = true;
    }
    this.persist();
    return user;
  }

  getUser(telegramId: number): UserRecord | null {
    return this.users.get(telegramId) ?? null;
  }

  findUserByIdOrAccount(identifier: number): UserRecord | null {
    const direct = this.users.get(identifier);
    if (direct) return direct;
    const tgId = this.usersByAccountId.get(identifier);
    if (tgId !== undefined) {
      const user = this.users.get(tgId);
      if (user) return user;
    }
    return null;
  }

  getAllUsers(): UserRecord[] {
    return Array.from(this.users.values()).sort((a, b) => a.account_id - b.account_id);
  }

  updateBalance(identifier: number, delta: number, note?: string): UserRecord | null {
    const user = this.findUserByIdOrAccount(identifier);
    if (!user) return null;
    const nextBalance = roundUsdPrecision(user.balance + delta);
    if (nextBalance < 0) return null;
    user.balance = nextBalance;
    if (Math.abs(delta) > 0) {
      this.recordWalletTransaction({
        userId: user.telegram_id,
        type: 'admin_adjustment',
        direction: delta >= 0 ? 'credit' : 'debit',
        amount: roundUsdPrecision(Math.abs(delta)),
        balanceAfter: nextBalance,
        status: 'completed',
        methodOrSource: delta >= 0 ? 'إضافة رصيد من الإدارة' : 'خصم رصيد من الإدارة',
        referenceType: 'adjustment',
        referenceId: user.account_id,
        note: note?.trim() || (delta >= 0 ? 'تعديل رصيد بالزيادة' : 'تعديل رصيد بالخصم'),
      });
    }
    this.persist();
    return user;
  }

  toggleUserBan(identifier: number): UserRecord | null {
    const user = this.findUserByIdOrAccount(identifier);
    if (!user) return null;
    user.is_banned = !user.is_banned;
    this.persist();
    return user;
  }

  getReferralReward(): number {
    const raw = Number.parseFloat(this.getSetting('referral_reward', String(REFERRAL_REWARD)));
    return Number.isFinite(raw) && raw >= 0 ? raw : REFERRAL_REWARD;
  }

  getReferralStats(telegramId: number): { count: number; earnings: number } {
    let count = 0;
    for (const user of this.users.values()) {
      if (user.referred_by === telegramId) count += 1;
    }
    const earnings = roundUsdPrecision(count * this.getReferralReward());
    return { count, earnings };
  }

  // ---- Categories ----
  getCategories(): CategoryRecord[] {
    return Array.from(this.categories.values())
      .filter((c) => c.is_active)
      .sort((a, b) => a.id - b.id);
  }

  getAllCategoriesAdmin(): CategoryRecord[] {
    return Array.from(this.categories.values()).sort((a, b) => a.id - b.id);
  }

  getCategoryById(id: number): CategoryRecord | null {
    return this.categories.get(id) ?? null;
  }

  addCategory(name: string, icon = '📁', description = ''): number {
    const id = this.nextCategoryId++;
    this.categories.set(id, {
      id,
      name: name.trim(),
      icon: icon.trim() || '📁',
      description:
        description.trim() || 'اختر الخدمة المطلوبة لعرض التفاصيل وتأكيد الطلب:',
      is_active: true,
    });
    this.persist();
    return id;
  }

  updateCategory(
    id: number,
    updates: { name?: string; icon?: string; description?: string; is_active?: boolean }
  ): CategoryRecord | null {
    const cat = this.categories.get(id);
    if (!cat) return null;
    if (updates.name !== undefined && updates.name.trim()) {
      cat.name = updates.name.trim();
    }
    if (updates.icon !== undefined && updates.icon.trim()) {
      cat.icon = updates.icon.trim();
    }
    if (updates.description !== undefined) {
      cat.description = updates.description.trim();
    }
    if (updates.is_active !== undefined) {
      cat.is_active = Boolean(updates.is_active);
    }
    this.persist();
    return cat;
  }

  toggleCategoryVisibility(id: number): CategoryRecord | null {
    const cat = this.categories.get(id);
    if (!cat) return null;
    cat.is_active = !cat.is_active;
    this.persist();
    return cat;
  }

  deleteCategory(id: number): boolean {
    if (!this.categories.has(id)) return false;
    this.categories.delete(id);
    const removedServiceIds = new Set<string>();
    for (const [svcId, svc] of this.services.entries()) {
      if (svc.category_id === id) {
        this.services.delete(svcId);
        removedServiceIds.add(String(svcId));
      }
    }
    // Keep bot menu clean: remove dangling buttons pointing to the deleted category or its services
    for (const [btnId, btn] of this.botButtons.entries()) {
      if (btn.target_type === 'category' && btn.target_value === String(id)) {
        this.botButtons.delete(btnId);
      } else if (btn.target_type === 'service' && removedServiceIds.has(btn.target_value)) {
        this.botButtons.delete(btnId);
      }
    }
    this.persist();
    return true;
  }

  // ---- Services ----
  getServicesByCategory(categoryId: number): ServiceRecord[] {
    const cat = this.categories.get(categoryId);
    if (!cat || !cat.is_active) return [];
    return Array.from(this.services.values())
      .filter((s) => s.category_id === categoryId && s.is_active)
      .sort((a, b) => a.id - b.id);
  }

  getAllServicesByCategoryAdmin(categoryId: number): ServiceRecord[] {
    return Array.from(this.services.values())
      .filter((s) => s.category_id === categoryId)
      .sort((a, b) => a.id - b.id);
  }

  getServiceById(id: number): ServiceRecord | null {
    return this.services.get(id) ?? null;
  }

  getActiveServices(): Array<
    ServiceRecord & { category_name: string; category_icon: string; category_is_active: boolean }
  > {
    const linkedServiceIds = new Set<string>();
    for (const btn of this.botButtons.values()) {
      if (btn.is_active && btn.target_type === 'service') {
        linkedServiceIds.add(btn.target_value.trim());
      }
    }
    const result: Array<
      ServiceRecord & { category_name: string; category_icon: string; category_is_active: boolean }
    > = [];
    for (const svc of this.services.values()) {
      if (!svc.is_active) continue;
      const cat = svc.category_id > 0 ? this.categories.get(svc.category_id) : undefined;
      const isStandaloneOrLinked =
        svc.category_id <= 0 || !cat || cat.is_active || linkedServiceIds.has(String(svc.id));
      if (!isStandaloneOrLinked) continue;
      result.push({
        ...svc,
        category_name: cat ? cat.name : 'بدون قسم (مربوطة مباشرة بالبوت)',
        category_icon: cat ? cat.icon : '🏷️',
        category_is_active: cat ? cat.is_active : true,
      });
    }
    return result.sort((a, b) => a.category_id - b.category_id || a.id - b.id);
  }

  getAllServicesAdmin(
    includeHidden = true
  ): Array<
    ServiceRecord & { category_name: string; category_icon: string; category_is_active: boolean }
  > {
    const result: Array<
      ServiceRecord & { category_name: string; category_icon: string; category_is_active: boolean }
    > = [];
    for (const svc of this.services.values()) {
      const cat = svc.category_id > 0 ? this.categories.get(svc.category_id) : undefined;
      if (!includeHidden && (!svc.is_active || (cat && !cat.is_active))) continue;
      result.push({
        ...svc,
        category_name: cat ? cat.name : 'بدون قسم (خدمة مستقلة)',
        category_icon: cat ? cat.icon : '🏷️',
        category_is_active: cat ? cat.is_active : true,
      });
    }
    return result.sort((a, b) => a.category_id - b.category_id || a.id - b.id);
  }

  addService(
    categoryId: number,
    name: string,
    description: string,
    price: number,
    minAmount = 1,
    maxAmount = 100000,
    apiType: ServiceApiType = 'manual',
    apiServiceId: string | null = null,
    providerName: string | null = null,
    replyMessage: string | null = null
  ): number {
    const id = this.nextServiceId++;
    this.services.set(id, {
      id,
      category_id: categoryId,
      name: name.trim(),
      description: description.trim() || 'تنفيذ تلقائي وسريع',
      reply_message: replyMessage?.trim() || null,
      price: roundUsdPrecision(price),
      min_amount: minAmount,
      max_amount: maxAmount,
      api_type: apiType,
      api_service_id: apiServiceId,
      provider_name: providerName,
      is_active: true,
    });
    this.persist();
    return id;
  }

  updateServicePrice(serviceId: number, newPrice: number): ServiceRecord | null {
    const svc = this.services.get(serviceId);
    if (!svc) return null;
    svc.price = roundUsdPrecision(newPrice);
    this.persist();
    return svc;
  }

  updateService(
    serviceId: number,
    updates: {
      category_id?: number;
      name?: string;
      description?: string;
      reply_message?: string | null;
      price?: number;
      is_active?: boolean;
      api_type?: ServiceApiType;
      provider_name?: string | null;
      api_service_id?: string | null;
    }
  ): ServiceRecord | null {
    const svc = this.services.get(serviceId);
    if (!svc) return null;
    if (
      updates.category_id !== undefined &&
      (updates.category_id === 0 || this.categories.has(updates.category_id))
    ) {
      svc.category_id = updates.category_id;
    }
    if (updates.name !== undefined && updates.name.trim()) {
      svc.name = updates.name.trim();
    }
    if (updates.description !== undefined) {
      svc.description = updates.description.trim();
    }
    if (updates.reply_message !== undefined) {
      svc.reply_message = updates.reply_message?.trim() || null;
    }
    if (updates.price !== undefined && Number.isFinite(updates.price) && updates.price >= 0) {
      svc.price = roundUsdPrecision(updates.price);
    }
    if (updates.is_active !== undefined) {
      svc.is_active = Boolean(updates.is_active);
    }
    if (
      updates.api_type === 'sms' ||
      updates.api_type === 'smm' ||
      updates.api_type === 'manual'
    ) {
      svc.api_type = updates.api_type;
    }
    if (updates.provider_name !== undefined) {
      svc.provider_name = updates.provider_name?.trim() || null;
    }
    if (updates.api_service_id !== undefined) {
      svc.api_service_id = updates.api_service_id?.trim() || null;
    }
    this.persist();
    return svc;
  }

  toggleServiceVisibility(serviceId: number): ServiceRecord | null {
    const svc = this.services.get(serviceId);
    if (!svc) return null;
    svc.is_active = !svc.is_active;
    this.persist();
    return svc;
  }

  deleteService(serviceId: number): boolean {
    const deleted = this.services.delete(serviceId);
    if (deleted) {
      for (const [btnId, btn] of this.botButtons.entries()) {
        if (btn.target_type === 'service' && btn.target_value === String(serviceId)) {
          this.botButtons.delete(btnId);
        }
      }
      this.persist();
    }
    return deleted;
  }

  // ---- Deposits ----
  createDeposit(
    userId: number,
    method: string,
    amount: number,
    receiptNote: string,
    receiptFileId = 'web-receipt',
    currencyMeta?: {
      currencyCode?: string;
      currencyName?: string;
      currencySymbol?: string;
      originalAmount?: number;
      exchangeRate?: number;
    }
  ): DepositRecord {
    const id = this.nextDepositId++;
    const user = this.users.get(userId);
    const deposit: DepositRecord = {
      id,
      user_id: userId,
      user_name: user?.first_name ?? `User ${userId}`,
      account_id: user?.account_id ?? userId,
      method,
      amount: roundUsdPrecision(amount),
      ...(currencyMeta?.currencyCode ? { currency_code: currencyMeta.currencyCode } : {}),
      ...(currencyMeta?.currencyName ? { currency_name: currencyMeta.currencyName } : {}),
      ...(currencyMeta?.currencySymbol ? { currency_symbol: currencyMeta.currencySymbol } : {}),
      ...(currencyMeta?.originalAmount !== undefined && Number.isFinite(currencyMeta.originalAmount)
        ? { original_amount: roundUsdPrecision(currencyMeta.originalAmount) }
        : {}),
      ...(currencyMeta?.exchangeRate !== undefined && Number.isFinite(currencyMeta.exchangeRate)
        ? { exchange_rate: currencyMeta.exchangeRate }
        : {}),
      receipt_note: receiptNote.trim(),
      receipt_file_id: receiptFileId,
      status: 'pending',
      created_at: new Date().toISOString(),
    };
    this.deposits.set(id, deposit);
    this.recordWalletTransaction({
      userId,
      type: 'deposit',
      direction: 'credit',
      amount: deposit.amount,
      balanceAfter: user?.balance ?? null,
      status: 'pending',
      methodOrSource: method,
      referenceType: 'deposit',
      referenceId: deposit.id,
      note: deposit.receipt_note,
      currencyCode: deposit.currency_code,
      currencySymbol: deposit.currency_symbol,
      originalAmount: deposit.original_amount,
      exchangeRate: deposit.exchange_rate,
      createdAt: deposit.created_at,
    });
    this.persist();
    return deposit;
  }

  /**
   * Atomically and idempotently records an approved Telegram Stars (XTR) wallet top-up.
   * Deduplicates strictly on `telegram_payment_charge_id` so retried updates can never
   * double-credit a customer's wallet.
   */
  recordApprovedStarsTopup(params: {
    userId: number;
    stars: number;
    amountUsd: number;
    chargeId: string;
    invoicePayload: string;
    username?: string;
    firstName?: string;
  }): { deposit: DepositRecord; user: UserRecord; alreadyProcessed: boolean } {
    const cleanChargeId = params.chargeId.trim();
    const receiptKey = `xtr:${cleanChargeId}`;
    const existing = Array.from(this.deposits.values()).find(
      (d) =>
        d.receipt_file_id === receiptKey ||
        (cleanChargeId.length >= 6 &&
          d.currency_code === 'XTR' &&
          d.receipt_note.includes(cleanChargeId))
    );
    const user = this.getOrCreateUser(
      params.userId,
      params.username || '',
      params.firstName || 'مستخدم'
    );
    if (existing) {
      return { deposit: existing, user, alreadyProcessed: true };
    }

    const creditUsd = roundUsdPrecision(Math.max(0.01, params.amountUsd));
    const starsCount = Math.max(1, Math.trunc(params.stars));
    const now = new Date().toISOString();
    const id = this.nextDepositId++;
    const deposit: DepositRecord = {
      id,
      user_id: user.telegram_id,
      user_name: user.first_name || `User ${user.telegram_id}`,
      account_id: user.account_id,
      method: '⭐ نجوم تيليجرام (XTR)',
      amount: creditUsd,
      currency_code: 'XTR',
      currency_name: 'نجوم تيليجرام',
      currency_symbol: '⭐',
      original_amount: starsCount,
      exchange_rate: Math.round((starsCount / creditUsd) * 100) / 100,
      receipt_note: `شحن فوري تلقائي عبر نجوم تيليجرام (${starsCount} ⭐) — Charge: ${cleanChargeId}`,
      receipt_file_id: receiptKey,
      status: 'approved',
      created_at: now,
      reviewed_at: now,
      rejection_reason: null,
    };
    this.deposits.set(id, deposit);
    user.balance = roundUsdPrecision(user.balance + creditUsd);
    this.recordWalletTransaction({
      userId: user.telegram_id,
      type: 'deposit',
      direction: 'credit',
      amount: creditUsd,
      balanceAfter: user.balance,
      status: 'approved',
      methodOrSource: deposit.method,
      referenceType: 'deposit',
      referenceId: deposit.id,
      note: deposit.receipt_note,
      currencyCode: 'XTR',
      currencySymbol: '⭐',
      originalAmount: starsCount,
      exchangeRate: deposit.exchange_rate,
      createdAt: now,
    });
    this.persist();
    return { deposit, user, alreadyProcessed: false };
  }

  getDeposit(id: number): DepositRecord | null {
    return this.deposits.get(id) ?? null;
  }

  getDeposits(userId?: number): DepositRecord[] {
    const list = Array.from(this.deposits.values());
    const filtered = userId !== undefined ? list.filter((d) => d.user_id === userId) : list;
    return filtered.sort((a, b) => b.id - a.id);
  }

  approveDeposit(depositId: number): DepositRecord | null {
    const dep = this.deposits.get(depositId);
    if (!dep || dep.status !== 'pending') return null;
    dep.status = 'approved';
    dep.reviewed_at = new Date().toISOString();
    dep.rejection_reason = null;
    const user = this.users.get(dep.user_id);
    if (user) {
      user.balance = roundUsdPrecision(user.balance + dep.amount);
    }
    const existingTx = this.walletTransactions.find(
      (tx) => tx.reference_type === 'deposit' && tx.reference_id === dep.id
    );
    if (existingTx) {
      existingTx.status = 'approved';
      existingTx.balance_after = user?.balance ?? existingTx.balance_after ?? null;
    } else {
      this.recordWalletTransaction({
        userId: dep.user_id,
        type: 'deposit',
        direction: 'credit',
        amount: dep.amount,
        balanceAfter: user?.balance ?? null,
        status: 'approved',
        methodOrSource: dep.method,
        referenceType: 'deposit',
        referenceId: dep.id,
        note: dep.receipt_note,
        currencyCode: dep.currency_code,
        currencySymbol: dep.currency_symbol,
        originalAmount: dep.original_amount,
        exchangeRate: dep.exchange_rate,
        createdAt: dep.created_at,
      });
    }
    this.persist();
    return dep;
  }

  rejectDeposit(depositId: number, rejectionReason?: string | null): DepositRecord | null {
    const dep = this.deposits.get(depositId);
    if (!dep || dep.status !== 'pending') return null;
    const cleanReason = rejectionReason ? String(rejectionReason).trim().slice(0, 300) : '';
    dep.status = 'rejected';
    dep.rejection_reason = cleanReason || null;
    dep.reviewed_at = new Date().toISOString();
    const existingTx = this.walletTransactions.find(
      (tx) => tx.reference_type === 'deposit' && tx.reference_id === dep.id
    );
    if (existingTx) {
      existingTx.status = 'rejected';
      if (cleanReason) {
        existingTx.note = existingTx.note
          ? `${existingTx.note} — سبب الرفض: ${cleanReason}`
          : `سبب الرفض: ${cleanReason}`;
      }
    } else {
      this.recordWalletTransaction({
        userId: dep.user_id,
        type: 'deposit',
        direction: 'credit',
        amount: dep.amount,
        balanceAfter: this.users.get(dep.user_id)?.balance ?? null,
        status: 'rejected',
        methodOrSource: dep.method,
        referenceType: 'deposit',
        referenceId: dep.id,
        note: cleanReason
          ? dep.receipt_note
            ? `${dep.receipt_note} — سبب الرفض: ${cleanReason}`
            : `سبب الرفض: ${cleanReason}`
          : dep.receipt_note,
        currencyCode: dep.currency_code,
        currencySymbol: dep.currency_symbol,
        originalAmount: dep.original_amount,
        exchangeRate: dep.exchange_rate,
        createdAt: dep.created_at,
      });
    }
    this.persist();
    return dep;
  }

  // ---- Provider Item Overrides (Hero-SMS & JAP individual service control) ----
  private providerOverrideKey(provider: 'herosms' | 'jap', itemId: string): string {
    return `${provider}:${itemId.trim().toLowerCase()}`;
  }

  getProviderOverride(
    provider: 'herosms' | 'jap',
    itemId: string
  ): ProviderItemOverride | null {
    return this.providerOverrides.get(this.providerOverrideKey(provider, itemId)) ?? null;
  }

  setProviderOverride(
    provider: 'herosms' | 'jap',
    itemId: string,
    patch: { customName?: string | null; customPrice?: number | null; isDisabled?: boolean }
  ): ProviderItemOverride {
    const key = this.providerOverrideKey(provider, itemId);
    const existing: ProviderItemOverride = this.providerOverrides.get(key) ?? {
      provider,
      itemId: itemId.trim(),
    };

    if (patch.customName !== undefined) {
      if (patch.customName === null || !patch.customName.trim()) {
        delete existing.customName;
      } else {
        existing.customName = patch.customName.trim();
      }
    }
    if (patch.customPrice !== undefined) {
      if (patch.customPrice === null || !Number.isFinite(patch.customPrice) || patch.customPrice < 0) {
        delete existing.customPrice;
      } else {
        existing.customPrice = Number(patch.customPrice.toFixed(4));
      }
    }
    if (patch.isDisabled !== undefined) {
      existing.isDisabled = Boolean(patch.isDisabled);
    }

    this.providerOverrides.set(key, existing);
    this.persist();
    return existing;
  }

  getAllProviderOverrides(provider?: 'herosms' | 'jap'): ProviderItemOverride[] {
    const all = Array.from(this.providerOverrides.values());
    return provider ? all.filter((item) => item.provider === provider) : all;
  }

  // ---- Orders ----
  createOrder(params: {
    userId: number;
    serviceId: number;
    targetLink: string;
    quantity: number;
    cost: number;
    activationId?: string | null;
    phoneNumber?: string | null;
    smsServiceCode?: string | null;
    smsCountryId?: string | null;
    externalOrderId?: string | null;
    providerId?: string | null;
    providerName?: string | null;
    serviceNameOverride?: string;
    apiTypeOverride?: ServiceApiType;
    providerCost?: number | null;
    activationExpiresAt?: string | null;
    canGetAnotherSms?: boolean | null;
  }): OrderRecord | null {
    const user = this.users.get(params.userId);
    const svc = params.serviceId > 0 ? this.services.get(params.serviceId) : undefined;
    const resolvedName = params.serviceNameOverride?.trim() || svc?.name;
    const resolvedApiType = params.apiTypeOverride ?? svc?.api_type;

    if (!user || !resolvedName || !resolvedApiType || user.is_banned || user.balance < params.cost) {
      return null;
    }

    user.balance = roundUsdPrecision(user.balance - params.cost);
    const id = this.nextOrderId++;
    const order: OrderRecord = {
      id,
      user_id: params.userId,
      user_name: user.first_name,
      user_account_id: user.account_id,
      service_id: params.serviceId,
      service_name: resolvedName,
      api_type: resolvedApiType,
      target_link: params.targetLink,
      quantity: params.quantity,
      cost: roundUsdPrecision(params.cost),
      status: 'processing',
      activation_id: params.activationId ?? null,
      phone_number: params.phoneNumber ?? null,
      sms_code: null,
      sms_service_code: params.smsServiceCode ?? null,
      sms_country_id: params.smsCountryId ?? null,
      external_order_id: params.externalOrderId ?? null,
      provider_id: params.providerId ?? null,
      provider_name: params.providerName ?? svc?.provider_name ?? null,
      channel_notified: false,
      channel_notification_error: null,
      channel_message: null,
      replace_count: 0,
      replaced_phones: [],
      last_number_assigned_at: resolvedApiType === 'sms' ? new Date().toISOString() : null,
      pending_auto_replace: false,
      auto_replace_reason: null,
      provider_cost:
        typeof params.providerCost === 'number' && Number.isFinite(params.providerCost)
          ? roundUsdPrecision(params.providerCost)
          : null,
      activation_expires_at: params.activationExpiresAt ?? null,
      can_get_another_sms:
        typeof params.canGetAnotherSms === 'boolean' ? params.canGetAnotherSms : null,
      created_at: new Date().toISOString(),
    };
    this.orders.set(id, order);
    this.indexOrder(order, true);
    if (order.phone_number) {
      this.recordRejectedPhone(order.phone_number);
    }
    if (order.cost > 0) {
      this.recordWalletTransaction({
        userId: user.telegram_id,
        type: 'order_debit',
        direction: 'debit',
        amount: order.cost,
        balanceAfter: user.balance,
        status: 'completed',
        methodOrSource: resolvedName,
        referenceType: 'order',
        referenceId: order.id,
        note: order.phone_number || order.target_link || `طلب #${order.id}`,
        createdAt: order.created_at,
      });
    }
    this.persist();
    return order;
  }

  private normalizeDigits(phone: string | null | undefined): string {
    return String(phone ?? '').replace(/[^0-9]/g, '');
  }

  recordRejectedPhone(phone: string | null | undefined): void {
    const digits = this.normalizeDigits(phone);
    if (digits.length >= 6) {
      this.avoidPhonesCache.add(digits);
      if (!this.rejectedPhones.has(digits)) {
        this.rejectedPhones.add(digits);
        this.persist();
      }
    }
  }

  getAllAvoidPhones(extraPhones: ReadonlyArray<string | null | undefined> = []): Set<string> {
    const set = new Set<string>(this.avoidPhonesCache);
    for (const p of extraPhones) {
      const d = this.normalizeDigits(p);
      if (d.length >= 6) set.add(d);
    }
    return set;
  }

  replaceSmsOrderNumber(
    orderId: number,
    newActivationId: string,
    newPhoneNumber: string,
    reason?: 'banned' | 'no_code' | 'manual',
    meta?: {
      providerCost?: number | null;
      activationExpiresAt?: string | null;
      canGetAnotherSms?: boolean | null;
    }
  ): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order || order.status === 'cancelled' || order.status === 'completed') return null;
    const normalizedPhone = newPhoneNumber.startsWith('+') ? newPhoneNumber : `+${newPhoneNumber}`;
    const prevPhone = order.phone_number?.trim();
    if (prevPhone) {
      this.recordRejectedPhone(prevPhone);
    }
    this.recordRejectedPhone(normalizedPhone);
    const history = Array.isArray(order.replaced_phones) ? [...order.replaced_phones] : [];
    if (prevPhone && !history.includes(prevPhone)) {
      history.push(prevPhone);
    }
    order.replaced_phones = history;
    order.replace_count = (order.replace_count ?? 0) + 1;
    order.activation_id = newActivationId;
    order.phone_number = normalizedPhone;
    order.target_link = `${normalizedPhone} (Act: ${newActivationId})`;
    order.sms_code = null;
    order.status = 'processing';
    order.last_number_assigned_at = new Date().toISOString();
    order.pending_auto_replace = false;
    order.auto_replace_reason = reason ?? null;
    if (meta) {
      if (meta.providerCost !== undefined) {
        order.provider_cost =
          typeof meta.providerCost === 'number' && Number.isFinite(meta.providerCost)
            ? roundUsdPrecision(meta.providerCost)
            : null;
      }
      if (meta.activationExpiresAt !== undefined) {
        order.activation_expires_at = meta.activationExpiresAt ?? null;
      }
      if (meta.canGetAnotherSms !== undefined) {
        order.can_get_another_sms =
          typeof meta.canGetAnotherSms === 'boolean' ? meta.canGetAnotherSms : null;
      }
    }
    this.indexOrder(order, true);
    this.persist();
    return order;
  }

  markOrderPendingAutoReplace(
    orderId: number,
    pending: boolean,
    reason?: 'banned' | 'no_code' | 'manual'
  ): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order || order.status !== 'processing') return null;
    order.pending_auto_replace = pending;
    order.auto_replace_reason = pending ? (reason ?? 'banned') : null;
    this.indexOrder(order, true);
    this.persist();
    return order;
  }

  getActiveProcessingSmsOrders(): OrderRecord[] {
    const results: OrderRecord[] = [];
    for (const id of this.activeProcessingSmsOrders) {
      const o = this.orders.get(id);
      if (o && o.api_type === 'sms' && o.status === 'processing' && Boolean(o.activation_id)) {
        results.push(o);
      }
    }
    return results;
  }

  getActiveProcessingSmmOrders(limit = 50): OrderRecord[] {
    const results: OrderRecord[] = [];
    for (const id of this.activeProcessingSmmOrders) {
      const o = this.orders.get(id);
      if (
        o &&
        o.provider_id !== 'gramix' &&
        o.provider_id !== 'krab' &&
        (o.api_type === 'smm' || Boolean(o.external_order_id)) &&
        Boolean(o.external_order_id) &&
        (o.status === 'pending' || o.status === 'processing')
      ) {
        results.push(o);
        if (results.length >= limit) break;
      }
    }
    return results;
  }

  setOrderExternalRef(
    orderId: number,
    ref: { externalOrderId: string; providerId: string; providerName: string }
  ): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order) return null;
    order.external_order_id = ref.externalOrderId;
    order.provider_id = ref.providerId;
    order.provider_name = ref.providerName;
    this.indexOrder(order, true);
    this.persist();
    return order;
  }

  updateOrderStatus(orderId: number, status: OrderRecord['status']): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order) return null;
    order.status = status;
    this.indexOrder(order, true);
    this.persist();
    return order;
  }

  markOrderStatusNotified(orderId: number, statusKey: string): boolean {
    const order = this.orders.get(orderId);
    if (!order) return false;
    const cleanKey = String(statusKey ?? '').trim();
    if (!cleanKey || order.last_notified_status === cleanKey) {
      return false;
    }
    order.last_notified_status = cleanKey;
    order.last_notified_at = new Date().toISOString();
    this.persist();
    return true;
  }

  updateOrderSmmTracking(
    orderId: number,
    tracking: {
      startCount?: string | null;
      remains?: string | null;
      delivered?: number | null;
      progressPct?: number | null;
      providerStatus?: string | null;
      mappedStatus?: OrderRecord['status'];
    }
  ): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order) return null;
    if (tracking.startCount !== undefined) order.smm_start_count = tracking.startCount;
    if (tracking.remains !== undefined) order.smm_remains = tracking.remains;
    if (tracking.delivered !== undefined) order.smm_delivered = tracking.delivered;
    if (tracking.progressPct !== undefined) order.smm_progress_pct = tracking.progressPct;
    if (tracking.providerStatus !== undefined) order.smm_provider_status = tracking.providerStatus;
    if (tracking.mappedStatus !== undefined) order.status = tracking.mappedStatus;
    order.smm_last_checked_at = new Date().toISOString();
    this.indexOrder(order, true);
    this.persist();
    return order;
  }

  setOrderChannelNotification(
    orderId: number,
    notified: boolean,
    message: string,
    error: string | null = null
  ): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order) return null;
    order.channel_notified = notified;
    order.channel_message = message;
    order.channel_notification_error = error;
    this.persist();
    return order;
  }

  getOrderById(id: number): OrderRecord | null {
    return this.orders.get(id) ?? null;
  }

  getOrderByExternalId(externalOrderId: string | null | undefined): OrderRecord | null {
    if (!externalOrderId) return null;
    const key = externalOrderId.trim();
    if (!key) return null;
    const id = this.ordersByExternalId.get(key);
    if (id !== undefined) {
      const ord = this.orders.get(id);
      if (ord) return ord;
    }
    return null;
  }

  getOrderByActivationId(activationId: string | null | undefined): OrderRecord | null {
    if (!activationId) return null;
    const key = activationId.trim();
    if (!key) return null;
    const id = this.ordersByActivationId.get(key);
    if (id !== undefined) {
      const ord = this.orders.get(id);
      if (ord) return ord;
    }
    return null;
  }

  getUserOrders(userId: number, limit = 25): OrderRecord[] {
    const list = this.userOrderIndex.get(userId);
    if (!list || list.length === 0) return [];
    const results: OrderRecord[] = [];
    for (let i = 0; i < list.length && results.length < limit; i++) {
      const ord = this.orders.get(list[i]);
      if (ord) {
        results.push(ord);
      }
    }
    return results;
  }

  getAllOrders(limit = 50): OrderRecord[] {
    return Array.from(this.orders.values())
      .map((o) => {
        const user = this.users.get(o.user_id);
        return {
          ...o,
          user_name: o.user_name ?? user?.first_name ?? `مستخدم #${o.user_id}`,
          user_account_id: o.user_account_id ?? user?.account_id ?? o.user_id,
        };
      })
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  completeSmsOrder(orderId: number, code: string): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order) return null;
    order.sms_code = code;
    order.status = 'completed';
    this.indexOrder(order, true);
    this.persist();
    return order;
  }

  completeManualOrder(orderId: number): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order || order.status === 'cancelled' || order.status === 'completed') return null;
    order.status = 'completed';
    this.indexOrder(order, true);
    this.persist();
    return order;
  }

  cancelAndRefundOrder(orderId: number): OrderRecord | null {
    const order = this.orders.get(orderId);
    if (!order || order.status === 'cancelled' || order.status === 'completed') return null;
    order.status = 'cancelled';
    order.pending_auto_replace = false;
    order.auto_replace_reason = null;
    if (order.phone_number) {
      this.recordRejectedPhone(order.phone_number);
    }
    const user = this.users.get(order.user_id);
    if (user) {
      user.balance = roundUsdPrecision(user.balance + order.cost);
      if (order.cost > 0) {
        this.recordWalletTransaction({
          userId: user.telegram_id,
          type: 'order_refund',
          direction: 'credit',
          amount: order.cost,
          balanceAfter: user.balance,
          status: 'completed',
          methodOrSource: `استرداد تلقائي: ${order.service_name || `طلب #${order.id}`}`,
          referenceType: 'order',
          referenceId: order.id,
          note: order.phone_number || order.target_link || `إلغاء طلب #${order.id}`,
        });
      }
    }
    this.indexOrder(order, true);
    this.persist();
    return order;
  }

  // ---- Stats ----
  getTotalStats() {
    let ordersVolume = 0;
    for (const o of this.orders.values()) {
      if (o.status !== 'cancelled') {
        ordersVolume += o.cost;
      }
    }
    let approvedDeposits = 0;
    let pendingDeposits = 0;
    let depositsVolume = 0;
    for (const d of this.deposits.values()) {
      if (d.status === 'approved') {
        approvedDeposits += 1;
        depositsVolume += d.amount;
      } else if (d.status === 'pending') {
        pendingDeposits += 1;
      }
    }
    return {
      total_users: this.users.size,
      total_orders: this.orders.size,
      orders_volume: Number(ordersVolume.toFixed(2)),
      approved_deposits: approvedDeposits,
      pending_deposits: pendingDeposits,
      deposits_volume: Number(depositsVolume.toFixed(2)),
    };
  }

  getDailyPerformance(days = 30): DailyPerformancePoint[] {
    return buildDailyPerformanceSeries(Array.from(this.orders.values()), days);
  }

  // ---- Settings & Payment Methods ----
  getSetting(key: string, fallback = ''): string {
    return this.settings.get(key) ?? fallback;
  }

  setSetting(key: string, value: string): void {
    this.settings.set(key, value);
    this.persist();
  }

  isMaintenanceModeEnabled(): boolean {
    return this.getSetting('maintenance_mode', '0') === '1';
  }

  getMaintenanceMessage(): string {
    const custom = this.getSetting('maintenance_text', DEFAULT_MAINTENANCE_TEXT).trim();
    return custom || DEFAULT_MAINTENANCE_TEXT;
  }

  getAllSettings(includeSensitive = false): Record<string, string> {
    if (includeSensitive) {
      return Object.fromEntries(this.settings.entries());
    }
    const safeEntries: Array<[string, string]> = [];
    for (const [k, v] of this.settings.entries()) {
      if (!isSensitiveSettingKey(k)) {
        safeEntries.push([k, v]);
      }
    }
    return Object.fromEntries(safeEntries);
  }

  // ---- Multi-Currency & Exchange Rates ----
  getCurrencies(includeInactive = false): CurrencyConfig[] {
    const all = parseCurrenciesJson(this.settings.get('currencies_json'));
    return includeInactive ? all : all.filter((c) => c.isActive);
  }

  getDefaultCurrency(): CurrencyConfig {
    return getDefaultCurrencyFromList(this.getCurrencies(true));
  }

  getCurrencyByCode(code: string): CurrencyConfig | null {
    const normalized = normalizeCurrencyCode(code);
    if (!normalized) return null;
    return this.getCurrencies(true).find((c) => c.code === normalized) ?? null;
  }

  getUserCurrency(telegramId: number): CurrencyConfig {
    const user = this.users.get(telegramId);
    const list = this.getCurrencies(true);
    return resolveCurrencyFromList(list, user?.preferred_currency ?? null);
  }

  setUserPreferredCurrency(
    identifier: number,
    code: string
  ): { user: UserRecord; currency: CurrencyConfig } | null {
    const user = this.findUserByIdOrAccount(identifier);
    if (!user) return null;
    const activeList = this.getCurrencies(false);
    const normalized = normalizeCurrencyCode(code);
    const match = activeList.find((c) => c.code === normalized);
    if (!match) return null;
    user.preferred_currency = match.code;
    this.persist();
    return { user, currency: match };
  }

  upsertCurrency(
    input: Partial<CurrencyConfig> & { code: string }
  ): { ok: true; currency: CurrencyConfig; currencies: CurrencyConfig[] } | { ok: false; error: string } {
    const validated = validateCurrencyInput(input);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }
    const nextItem = validated.normalized;
    const list = this.getCurrencies(true).map((c) => ({ ...c }));
    const existingIdx = list.findIndex((c) => c.code === nextItem.code);
    if (existingIdx >= 0) {
      list[existingIdx] = nextItem;
    } else {
      list.push(nextItem);
    }
    if (nextItem.isDefault) {
      for (const item of list) {
        item.isDefault = item.code === nextItem.code;
        if (item.code === nextItem.code) item.isActive = true;
      }
    }
    ensureSingleDefaultCurrency(list);
    this.settings.set('currencies_json', JSON.stringify(list));
    this.persist();
    return {
      ok: true,
      currency: list.find((c) => c.code === nextItem.code) ?? nextItem,
      currencies: list,
    };
  }

  deleteCurrency(
    code: string
  ): { ok: true; currencies: CurrencyConfig[] } | { ok: false; error: string } {
    const normalized = normalizeCurrencyCode(code);
    if (!normalized || normalized === 'USD') {
      return { ok: false, error: 'لا يمكن حذف الدولار الأمريكي ($) لأنه العملة المرجعية الأساسية للنظام.' };
    }
    const list = this.getCurrencies(true).map((c) => ({ ...c }));
    const filtered = list.filter((c) => c.code !== normalized);
    if (filtered.length === list.length) {
      return { ok: false, error: 'العملة غير موجودة.' };
    }
    ensureSingleDefaultCurrency(filtered);
    this.settings.set('currencies_json', JSON.stringify(filtered));
    for (const user of this.users.values()) {
      if (user.preferred_currency === normalized) {
        user.preferred_currency = null;
      }
    }
    this.persist();
    return { ok: true, currencies: filtered };
  }

  resetDefaultCurrencies(): CurrencyConfig[] {
    const defaults = cloneDefaultCurrencies();
    this.settings.set('currencies_json', JSON.stringify(defaults));
    this.persist();
    return defaults;
  }

  getPaymentMethods(): Record<string, PaymentMethod> {
    return structuredClone(this.paymentMethods);
  }

  updatePaymentMethod(key: string, details: string, title?: string): PaymentMethod | null {
    const existing = this.paymentMethods[key];
    if (!existing) return null;
    existing.details = details.trim();
    if (title && title.trim()) {
      existing.title = title.trim();
    }
    this.persist();
    return existing;
  }

  // ---- Required Channels ----
  getRequiredChannels(): RequiredChannelRecord[] {
    return Array.from(this.requiredChannels.values()).filter((c) => c.is_active);
  }

  addRequiredChannel(channelId: string, title: string, inviteLink: string): RequiredChannelRecord {
    const id = this.nextChannelId++;
    const record: RequiredChannelRecord = {
      id,
      channel_id: channelId.trim(),
      title: title.trim(),
      invite_link: inviteLink.trim(),
      is_active: true,
    };
    this.requiredChannels.set(id, record);
    this.persist();
    return record;
  }

  deleteRequiredChannel(id: number): boolean {
    const chan = this.requiredChannels.get(id);
    if (!chan || !chan.is_active) return false;
    chan.is_active = false;
    this.persist();
    return true;
  }

  // ---- Broadcast ----
  addBroadcastLog(message: string): BroadcastLogRecord {
    const activeUsers = Array.from(this.users.values()).filter((u) => !u.is_banned);
    const log: BroadcastLogRecord = {
      id: this.nextBroadcastId++,
      message: message.trim(),
      recipients_count: activeUsers.length,
      created_at: new Date().toISOString(),
    };
    this.broadcastLogs.unshift(log);
    this.persist();
    return log;
  }

  getBroadcastLogs(): BroadcastLogRecord[] {
    return this.broadcastLogs.slice(0, 20);
  }

  // ---- Webhook Audit Logs ----
  private webhookAuditLogs: WebhookAuditRecord[] = [];

  recordWebhookAudit(params: {
    ip: string;
    method: string;
    path: string;
    secretValid: boolean;
    secretConfigured: boolean;
    updateId?: number | null;
    statusCode: number;
    error?: string | null;
  }): WebhookAuditRecord {
    const record: WebhookAuditRecord = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      timestamp: new Date().toISOString(),
      ip: params.ip || 'unknown',
      method: params.method || 'POST',
      path: params.path || '/api/telegram/webhook',
      secret_valid: Boolean(params.secretValid),
      secret_configured: Boolean(params.secretConfigured),
      update_id: params.updateId ?? null,
      status_code: params.statusCode,
      error: params.error ?? null,
    };
    this.webhookAuditLogs.unshift(record);
    if (this.webhookAuditLogs.length > 250) {
      this.webhookAuditLogs = this.webhookAuditLogs.slice(0, 250);
    }
    return record;
  }

  getWebhookLogs(): WebhookAuditRecord[] {
    return [...this.webhookAuditLogs];
  }

  clearWebhookLogs(): void {
    this.webhookAuditLogs = [];
  }

  // ---- Provider Order & Error Logs ----
  private providerOrderLogs: ProviderOrderLogRecord[] = [];
  private nextProviderLogId = 1;

  redactProviderSensitiveText(text?: string | null): string | null {
    if (!text) return null;
    let cleaned = String(text)
      .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]')
      .replace(/ApiKey\s+[A-Za-z0-9._\-+/=]+/gi, 'ApiKey [REDACTED]')
      .replace(/\/bot\d{6,12}:[A-Za-z0-9_-]{20,}/g, '/bot[REDACTED]')
      .replace(/((?:api_?key|apiKey|key|token|secret)=)([^&\s"']+)/gi, '$1[REDACTED]')
      .replace(
        /("(?:api_?key|apiKey|authorization|bot_?token|access_?token|webhook_?secret|passcode)"\s*:\s*")([^"]+)(")/gi,
        '$1[REDACTED]$3'
      );

    const envSecretNames = [
      'FIVESIM_API_KEY',
      'HERO_SMS_API_KEY',
      'GRIZZLY_SMS_API_KEY',
      'SMSPOOL_API_KEY',
      'VAKSMS_API_KEY',
      'JAP_API_KEY',
      'PEAKERR_API_KEY',
      'SMMKINGS_API_KEY',
      'BULKFOLLOWS_API_KEY',
      'GRAMIX_API_KEY',
      'KRAB_API_KEY',
      'BOT_TOKEN',
      'TELEGRAM_BOT_TOKEN',
      'TELEGRAM_WEBHOOK_SECRET',
      'ADMIN_PASSCODE',
      'ADMIN_SESSION_SECRET',
    ];
    for (const envName of envSecretNames) {
      const val = (process.env[envName] ?? '').trim();
      if (val && val.length >= 4 && cleaned.includes(val)) {
        cleaned = cleaned.split(val).join('[REDACTED]');
      }
    }

    for (const [k, v] of this.settings.entries()) {
      if (isSensitiveSettingKey(k) && v && v.length >= 4 && cleaned.includes(v)) {
        cleaned = cleaned.split(v).join('[REDACTED]');
      }
    }

    cleaned = cleaned.trim();
    return cleaned ? cleaned.slice(0, 500) : null;
  }

  recordProviderOrderLog(params: {
    providerId: string;
    providerName: string;
    category: 'sms' | 'smm';
    action: ProviderLogAction;
    status: ProviderLogStatus;
    orderId?: number | null;
    externalId?: string | null;
    serviceCode?: string | null;
    countryId?: string | null;
    phoneNumber?: string | null;
    httpStatus?: number | null;
    latencyMs?: number | null;
    rawResponse?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    persist?: boolean;
  }): ProviderOrderLogRecord {
    const redactedErrorCode = this.redactProviderSensitiveText(params.errorCode);
    const record: ProviderOrderLogRecord = {
      id: this.nextProviderLogId++,
      timestamp: new Date().toISOString(),
      provider_id: params.providerId.trim().toLowerCase(),
      provider_name: params.providerName.trim() || params.providerId,
      category: params.category,
      action: params.action,
      status: params.status,
      order_id: params.orderId ?? null,
      external_id: params.externalId ?? null,
      service_code: params.serviceCode ?? null,
      country_id: params.countryId ?? null,
      phone_number: params.phoneNumber ?? null,
      http_status: params.httpStatus ?? null,
      latency_ms: params.latencyMs ?? null,
      raw_response: this.redactProviderSensitiveText(params.rawResponse),
      error_code: redactedErrorCode ? redactedErrorCode.slice(0, 100) : null,
      error_message: this.redactProviderSensitiveText(params.errorMessage),
    };
    this.providerOrderLogs.unshift(record);
    if (this.providerOrderLogs.length > 500) {
      this.providerOrderLogs = this.providerOrderLogs.slice(0, 500);
    }
    if (params.persist !== false) {
      this.persist();
    }
    return record;
  }

  getProviderOrderLogs(filter?: {
    providerId?: string;
    status?: ProviderLogStatus | 'all';
    action?: ProviderLogAction | 'all';
    search?: string;
  }): ProviderOrderLogRecord[] {
    const provider = (filter?.providerId ?? 'all').trim().toLowerCase();
    const status = filter?.status ?? 'all';
    const action = filter?.action ?? 'all';
    const q = (filter?.search ?? '').trim().toLowerCase();

    return this.providerOrderLogs.filter((log) => {
      if (provider !== 'all' && log.provider_id !== provider) return false;
      if (status !== 'all' && log.status !== status) return false;
      if (action !== 'all' && log.action !== action) return false;
      if (!q) return true;
      return (
        log.provider_id.includes(q) ||
        log.provider_name.toLowerCase().includes(q) ||
        (log.external_id ?? '').toLowerCase().includes(q) ||
        (log.service_code ?? '').toLowerCase().includes(q) ||
        (log.country_id ?? '').toLowerCase().includes(q) ||
        (log.phone_number ?? '').toLowerCase().includes(q) ||
        (log.error_code ?? '').toLowerCase().includes(q) ||
        (log.error_message ?? '').toLowerCase().includes(q) ||
        (log.raw_response ?? '').toLowerCase().includes(q)
      );
    });
  }

  clearProviderOrderLogs(providerId?: string): number {
    const cleanProvider = (providerId ?? '').trim().toLowerCase();
    const before = this.providerOrderLogs.length;
    if (!cleanProvider || cleanProvider === 'all') {
      this.providerOrderLogs = [];
    } else {
      this.providerOrderLogs = this.providerOrderLogs.filter((l) => l.provider_id !== cleanProvider);
    }
    const removed = before - this.providerOrderLogs.length;
    if (removed > 0) {
      this.persist();
    }
    return removed;
  }

  getAllDeferredCancels(): DeferredCancelRecord[] {
    return Array.from(this.deferredCancels.values()).sort((a, b) => b.id - a.id);
  }

  // ---- Custom & System Bot Menu Buttons ----
  private seedDefaultBotButtons(): void {
    this.botButtons.clear();
    const now = new Date().toISOString();
    for (const def of DEFAULT_BOT_MENU_BUTTONS) {
      const id = this.nextBotButtonId++;
      this.botButtons.set(id, {
        id,
        ...def,
        created_at: now,
      });
    }
  }

  getBotButtons(includeInactive = false): BotMenuButtonRecord[] {
    const all = Array.from(this.botButtons.values());
    const list = includeInactive ? all : all.filter((b) => b.is_active);
    return list.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  }

  getBotButtonsByParent(parentId: number | null, includeInactive = false): BotMenuButtonRecord[] {
    const targetParent = parentId ?? null;
    return this.getBotButtons(includeInactive).filter(
      (b) => (b.parent_button_id ?? null) === targetParent
    );
  }

  hasParentButtonCycle(buttonId: number, candidateParentId: number | null): boolean {
    let curr = candidateParentId ?? null;
    const visited = new Set<number>([buttonId]);
    while (curr !== null) {
      if (visited.has(curr)) return true;
      visited.add(curr);
      const parent = this.botButtons.get(curr);
      curr = parent?.parent_button_id ?? null;
    }
    return false;
  }

  getBotButtonById(id: number): BotMenuButtonRecord | null {
    return this.botButtons.get(id) ?? null;
  }

  addBotButton(params: {
    label: string;
    target_type: BotButtonTargetType;
    target_value: string;
    reply_message?: string | null;
    parent_button_id?: number | null;
    row_width?: BotButtonRowWidth;
    button_style?: BotButtonStyle;
    is_active?: boolean;
  }): BotMenuButtonRecord {
    const all = this.getBotButtons(true);
    const maxSort = all.reduce((acc, b) => Math.max(acc, b.sort_order), 0);
    const id = this.nextBotButtonId++;
    const record: BotMenuButtonRecord = {
      id,
      label: params.label.trim(),
      target_type: params.target_type,
      target_value: params.target_value.trim(),
      reply_message: params.reply_message?.trim() || null,
      parent_button_id: params.parent_button_id ?? null,
      row_width: params.row_width === 'half' ? 'half' : 'full',
      ...(params.button_style ? { button_style: params.button_style } : {}),
      sort_order: maxSort + 10,
      is_active: params.is_active ?? true,
      is_system: false,
      created_at: new Date().toISOString(),
    };
    this.botButtons.set(id, record);
    this.botButtonsClearedIntentionally = false;
    this.persist();
    return record;
  }

  private syncBotButtonToSectionSettings(btn: BotMenuButtonRecord): void {
    if (!btn.is_system || btn.target_type !== 'builtin') return;
    if (btn.target_value === 'herosms_apps_p_0') {
      this.settings.set('herosms_section_label', btn.label);
      this.settings.set('show_herosms_section', btn.is_active ? '1' : '0');
    } else if (btn.target_value === 'jap_cats_p_0') {
      this.settings.set('jap_section_label', btn.label);
      this.settings.set('show_jap_section', btn.is_active ? '1' : '0');
    }
  }

  syncSystemSectionSettingToBotButton(key: string, value: string): void {
    for (const btn of this.botButtons.values()) {
      if (!btn.is_system || btn.target_type !== 'builtin') continue;
      if (key === 'herosms_section_label' && btn.target_value === 'herosms_apps_p_0' && value.trim()) {
        btn.label = value.trim();
      } else if (key === 'jap_section_label' && btn.target_value === 'jap_cats_p_0' && value.trim()) {
        btn.label = value.trim();
      } else if (key === 'show_herosms_section' && btn.target_value === 'herosms_apps_p_0') {
        btn.is_active = value !== '0';
      } else if (key === 'show_jap_section' && btn.target_value === 'jap_cats_p_0') {
        btn.is_active = value !== '0';
      }
    }
    this.persist();
  }

  updateBotButton(
    id: number,
    updates: Partial<
      Pick<
        BotMenuButtonRecord,
        | 'label'
        | 'target_type'
        | 'target_value'
        | 'reply_message'
        | 'parent_button_id'
        | 'row_width'
        | 'button_style'
        | 'is_active'
        | 'sort_order'
      >
    >
  ): BotMenuButtonRecord | null {
    const btn = this.botButtons.get(id);
    if (!btn) return null;
    if (updates.label !== undefined && updates.label.trim()) {
      btn.label = updates.label.trim();
    }
    if (updates.target_type !== undefined) {
      btn.target_type = updates.target_type;
    }
    if (updates.target_value !== undefined && updates.target_value.trim()) {
      btn.target_value = updates.target_value.trim();
    }
    if (updates.reply_message !== undefined) {
      btn.reply_message = updates.reply_message?.trim() || null;
    }
    if (updates.parent_button_id !== undefined) {
      btn.parent_button_id = updates.parent_button_id ?? null;
    }
    if (updates.row_width === 'full' || updates.row_width === 'half') {
      btn.row_width = updates.row_width;
    }
    if (updates.button_style !== undefined) {
      btn.button_style = updates.button_style;
    }
    if (updates.is_active !== undefined) {
      btn.is_active = Boolean(updates.is_active);
    }
    if (updates.sort_order !== undefined && Number.isFinite(updates.sort_order)) {
      btn.sort_order = updates.sort_order;
    }
    this.syncBotButtonToSectionSettings(btn);
    this.persist();
    return btn;
  }

  toggleBotButtonVisibility(id: number): BotMenuButtonRecord | null {
    const btn = this.botButtons.get(id);
    if (!btn) return null;
    btn.is_active = !btn.is_active;
    this.syncBotButtonToSectionSettings(btn);
    this.persist();
    return btn;
  }

  bulkToggleDefaultMainButtons(isActive: boolean): BotMenuButtonRecord[] {
    for (const btn of this.botButtons.values()) {
      if (btn.is_system) {
        btn.is_active = isActive;
        this.syncBotButtonToSectionSettings(btn);
      }
    }
    this.persist();
    return this.getBotButtons(true);
  }

  bulkToggleAllBotButtons(isActive: boolean): BotMenuButtonRecord[] {
    for (const btn of this.botButtons.values()) {
      btn.is_active = isActive;
      this.syncBotButtonToSectionSettings(btn);
    }
    this.persist();
    return this.getBotButtons(true);
  }

  moveBotButton(id: number, direction: 'up' | 'down'): BotMenuButtonRecord[] {
    const target = this.botButtons.get(id);
    if (!target) return this.getBotButtons(true);
    const parentScope = target.parent_button_id ?? null;
    const siblings = this.getBotButtonsByParent(parentScope, true);
    const idx = siblings.findIndex((b) => b.id === id);
    if (idx === -1) return this.getBotButtons(true);
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= siblings.length) return this.getBotButtons(true);

    const current = siblings[idx];
    const neighbor = siblings[swapIdx];
    const tempSort = current.sort_order;
    current.sort_order = neighbor.sort_order;
    neighbor.sort_order = tempSort;

    // Normalize unique sort_order increments per sibling level so swaps never stall or collide
    const reorderedSiblings = this.getBotButtonsByParent(parentScope, true);
    const sortSlots = reorderedSiblings.map((b) => b.sort_order).sort((a, b) => a - b);
    reorderedSiblings.forEach((b, i) => {
      const slot = sortSlots[i] ?? (i + 1) * 10;
      const prevSlot = i > 0 ? reorderedSiblings[i - 1].sort_order : -Infinity;
      b.sort_order = slot <= prevSlot ? prevSlot + 10 : slot;
    });
    this.persist();
    return this.getBotButtons(true);
  }

  deleteBotButton(id: number): boolean {
    if (!this.botButtons.has(id)) return false;
    const toDelete = new Set<number>([id]);
    let added = true;
    while (added) {
      added = false;
      for (const btn of this.botButtons.values()) {
        if (btn.parent_button_id != null && toDelete.has(btn.parent_button_id) && !toDelete.has(btn.id)) {
          toDelete.add(btn.id);
          added = true;
        }
      }
    }
    for (const delId of toDelete) {
      this.botButtons.delete(delId);
    }
    if (this.botButtons.size === 0) {
      this.botButtonsClearedIntentionally = true;
    }
    this.persist();
    return true;
  }

  linkServicesToSubmenuButton(
    parentButtonId: number,
    serviceIds: number[],
    opts?: {
      rowWidth?: BotButtonRowWidth;
      activateHiddenTargets?: boolean;
      replyMessage?: string | null;
    }
  ): {
    ok: boolean;
    addedButtons: BotMenuButtonRecord[];
    skippedServiceIds: number[];
    activatedServiceIds: number[];
    error?: string;
  } {
    const parent = this.botButtons.get(parentButtonId);
    if (!parent) {
      return {
        ok: false,
        addedButtons: [],
        skippedServiceIds: [],
        activatedServiceIds: [],
        error: 'الزر الفرعي أو الأب المحدد غير موجود.',
      };
    }
    if (parent.is_system || parent.target_type === 'url' || parent.target_type === 'builtin') {
      return {
        ok: false,
        addedButtons: [],
        skippedServiceIds: [],
        activatedServiceIds: [],
        error: 'لا يمكن ربط خدمات داخل هذا النوع من الأزرار.',
      };
    }

    const rowWidth: BotButtonRowWidth = opts?.rowWidth === 'half' ? 'half' : 'full';
    const activateHidden = opts?.activateHiddenTargets !== false;

    this.persistSuspended = true;
    const addedButtons: BotMenuButtonRecord[] = [];
    const skippedServiceIds: number[] = [];
    const activatedServiceIds: number[] = [];

    try {
      if (parent.target_type !== 'submenu') {
        const prompt =
          parent.reply_message?.trim() ||
          (parent.target_type === 'text' ? parent.target_value.trim() : '') ||
          'اختر الخدمة المطلوبة من الأسفل:';
        parent.target_type = 'submenu';
        parent.target_value = prompt;
        parent.reply_message = prompt;
      }

      const existingLinkedIds = new Set(
        this.getBotButtonsByParent(parentButtonId, true)
          .filter((b) => b.target_type === 'service')
          .map((b) => b.target_value.trim())
      );

      for (const rawId of serviceIds) {
        const svcId = Number(rawId);
        if (!Number.isFinite(svcId) || svcId <= 0) continue;
        const svc = this.services.get(svcId);
        if (!svc) {
          skippedServiceIds.push(svcId);
          continue;
        }
        if (activateHidden) {
          if (!svc.is_active) {
            svc.is_active = true;
            activatedServiceIds.push(svc.id);
          }
        }
        if (existingLinkedIds.has(String(svc.id))) {
          skippedServiceIds.push(svc.id);
          continue;
        }
        const btnLabel = `🏷️ ${svc.name}`.trim().slice(0, 64);
        const created = this.addBotButton({
          label: btnLabel,
          target_type: 'service',
          target_value: String(svc.id),
          reply_message: opts?.replyMessage?.trim() || svc.reply_message || null,
          parent_button_id: parentButtonId,
          row_width: rowWidth,
          is_active: true,
        });
        existingLinkedIds.add(String(svc.id));
        addedButtons.push(created);
      }
    } finally {
      this.persistSuspended = false;
    }

    this.persist();
    return {
      ok: true,
      addedButtons,
      skippedServiceIds,
      activatedServiceIds,
    };
  }

  cleanupDuplicateAndOrphanBotButtons(): {
    removedDuplicates: number;
    removedOrphans: number;
    botButtons: BotMenuButtonRecord[];
  } {
    const plan = findDuplicateAndOrphanBotButtons(
      this.getBotButtons(true),
      new Set(this.services.keys()),
      new Set(this.categories.keys())
    );
    for (const id of plan.duplicateIds) {
      this.botButtons.delete(id);
    }
    for (const id of plan.orphanIds) {
      this.botButtons.delete(id);
    }
    const normalized = this.getBotButtons(true);
    normalized.forEach((b, i) => {
      b.sort_order = (i + 1) * 10;
    });
    this.persist();
    return {
      removedDuplicates: plan.duplicateIds.length,
      removedOrphans: plan.orphanIds.length,
      botButtons: normalized,
    };
  }

  clearAllBotButtons(): { deletedCount: number; botButtons: BotMenuButtonRecord[] } {
    const deletedCount = this.botButtons.size;
    this.botButtons.clear();
    this.botButtonsClearedIntentionally = true;
    this.persist();
    return {
      deletedCount,
      botButtons: [],
    };
  }

  resetDefaultBotButtons(): BotMenuButtonRecord[] {
    this.seedDefaultBotButtons();
    this.botButtonsClearedIntentionally = false;
    this.settings.set('show_herosms_section', '1');
    this.settings.set('show_jap_section', '1');
    this.settings.set('herosms_section_label', '📱 جميع برمجيات الأرقام الفورية');
    this.settings.set('jap_section_label', '🚀 جميع خدمات السوشيال ميديا');
    this.persist();
    return this.getBotButtons(true);
  }

  // ---- Default System & SMS Order Action Buttons ----
  getDefaultSystemButtonsConfig(): DefaultSystemButtonsConfig {
    return structuredClone(this.defaultSystemButtons);
  }

  getDefaultNavButton(
    key: NavDefaultButtonKey
  ): { label: string; is_active: boolean; style?: TelegramButtonStyle } {
    const fallbackStyle: TelegramButtonStyle =
      key === 'admin_panel' ? 'primary' : 'danger';
    const found = this.defaultSystemButtons.navButtons.find((b) => b.key === key);
    if (!found) {
      return {
        label: '🔙 العودة للقائمة الرئيسية',
        is_active: true,
        style: fallbackStyle,
      };
    }
    const style =
      found.button_style === 'default'
        ? undefined
        : found.button_style ?? fallbackStyle;
    return {
      label: found.label,
      is_active: found.is_active,
      ...(style ? { style } : {}),
    };
  }

  updateDefaultSystemButton(
    group: 'sms_order' | 'nav',
    key: string,
    patch: { label?: string; is_active?: boolean; button_style?: BotButtonStyle }
  ): DefaultSystemButtonsConfig | null {
    const list =
      group === 'sms_order'
        ? this.defaultSystemButtons.smsOrderButtons
        : this.defaultSystemButtons.navButtons;
    const item = list.find((b) => b.key === key);
    if (!item) return null;
    if (patch.label !== undefined && patch.label.trim()) {
      item.label = patch.label.trim();
    }
    if (patch.is_active !== undefined) {
      item.is_active = Boolean(patch.is_active);
    }
    if (patch.button_style !== undefined) {
      item.button_style = patch.button_style;
    }
    this.persist();
    return this.getDefaultSystemButtonsConfig();
  }

  resetDefaultSystemButtonsConfig(): DefaultSystemButtonsConfig {
    this.defaultSystemButtons = createDefaultSystemButtonsConfig();
    this.persist();
    return this.getDefaultSystemButtonsConfig();
  }

  // ---- Background Deferred Cancellation Queue (Zero-Delay Number Swap) ----
  enqueueDeferredCancel(params: {
    orderId: number;
    userId: number;
    providerId: string;
    providerName: string;
    activationId: string;
    phoneNumber: string;
    reason: 'banned' | 'no_code' | 'manual';
    assignedAtIso?: string | null;
    unlockAfterSec?: number;
    ttlMinutes?: number;
    maxAttempts?: number;
  }): DeferredCancelRecord {
    const existing = Array.from(this.deferredCancels.values()).find(
      (j) =>
        j.status === 'pending' &&
        j.provider_id === params.providerId &&
        j.activation_id === params.activationId
    );
    if (existing) return existing;

    const nowMs = Date.now();
    const assignedMs = params.assignedAtIso ? Date.parse(params.assignedAtIso) : nowMs;
    const baseMs = Number.isFinite(assignedMs) ? assignedMs : nowMs;
    const rawUnlock = params.unlockAfterSec ?? 120;
    const unlockSec = Math.max(0, rawUnlock);
    const unlockMs =
      unlockSec <= 2
        ? nowMs + Math.max(500, unlockSec * 1000)
        : Math.max(nowMs + 5_000, baseMs + unlockSec * 1000);
    const expiresMs = nowMs + Math.max(5, params.ttlMinutes ?? 25) * 60 * 1000;

    const id = this.nextDeferredCancelId++;
    const record: DeferredCancelRecord = {
      id,
      order_id: params.orderId,
      user_id: params.userId,
      provider_id: params.providerId,
      provider_name: params.providerName,
      activation_id: params.activationId,
      phone_number: params.phoneNumber.startsWith('+') ? params.phoneNumber : `+${params.phoneNumber}`,
      reason: params.reason,
      status: 'pending',
      attempts: 0,
      max_attempts: Math.max(5, params.maxAttempts ?? 25),
      assigned_at: new Date(baseMs).toISOString(),
      unlock_at: new Date(unlockMs).toISOString(),
      expires_at: new Date(expiresMs).toISOString(),
      last_attempt_at: null,
      completed_at: null,
      last_error: null,
      created_at: new Date(nowMs).toISOString(),
    };
    this.deferredCancels.set(id, record);

    if (this.deferredCancels.size > 200) {
      const finished = Array.from(this.deferredCancels.values())
        .filter((j) => j.status !== 'pending')
        .sort((a, b) => a.id - b.id);
      for (const old of finished.slice(0, this.deferredCancels.size - 200)) {
        this.deferredCancels.delete(old.id);
      }
    }
    this.persist();
    return record;
  }

  listDeferredCancels(limit = 50): DeferredCancelRecord[] {
    return Array.from(this.deferredCancels.values())
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  getPendingDeferredCancels(): DeferredCancelRecord[] {
    return Array.from(this.deferredCancels.values())
      .filter((j) => j.status === 'pending')
      .sort((a, b) => a.id - b.id);
  }

  countPendingDeferredCancelsForOrder(orderId: number): number {
    let count = 0;
    for (const j of this.deferredCancels.values()) {
      if (j.order_id === orderId && j.status === 'pending') count += 1;
    }
    return count;
  }

  updateDeferredCancel(
    id: number,
    patch: Partial<
      Pick<
        DeferredCancelRecord,
        'status' | 'attempts' | 'last_attempt_at' | 'completed_at' | 'last_error' | 'unlock_at'
      >
    >
  ): DeferredCancelRecord | null {
    const job = this.deferredCancels.get(id);
    if (!job) return null;
    Object.assign(job, patch);
    this.persist();
    return job;
  }

  // ---- Core & Custom Telegram Slash Commands ----
  private seedDefaultBotCommands(): void {
    this.botCommands.clear();
    const now = new Date().toISOString();
    for (const def of DEFAULT_BOT_COMMANDS) {
      const id = this.nextBotCommandId++;
      this.botCommands.set(id, {
        id,
        ...def,
        created_at: now,
      });
    }
  }

  getBotCommands(includeInactive = false): BotCommandRecord[] {
    const all = Array.from(this.botCommands.values());
    const list = includeInactive ? all : all.filter((c) => c.is_active);
    return list.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  }

  getBotCommandById(id: number): BotCommandRecord | null {
    return this.botCommands.get(id) ?? null;
  }

  getBotCommandByName(command: string): BotCommandRecord | null {
    const target = normalizeCommandName(command);
    if (!target) return null;
    for (const cmd of this.botCommands.values()) {
      if (normalizeCommandName(cmd.command) === target) return cmd;
    }
    return null;
  }

  addBotCommand(params: {
    command: string;
    description: string;
    action_type: BotCommandActionType;
    action_value: string;
    reply_message?: string | null;
    scope?: BotCommandScope;
    is_active?: boolean;
  }): BotCommandRecord {
    const cleanCmd = normalizeCommandName(params.command);
    const existing = this.getBotCommandByName(cleanCmd);
    if (existing) {
      existing.description = params.description.trim();
      existing.action_type = params.action_type;
      existing.action_value = params.action_value.trim();
      existing.reply_message = params.reply_message?.trim() || null;
      if (params.scope) existing.scope = params.scope;
      if (params.is_active !== undefined) existing.is_active = Boolean(params.is_active);
      this.persist();
      return existing;
    }

    const all = this.getBotCommands(true);
    const maxSort = all.reduce((acc, c) => Math.max(acc, c.sort_order), 0);
    const id = this.nextBotCommandId++;
    const record: BotCommandRecord = {
      id,
      command: cleanCmd,
      description: params.description.trim(),
      action_type: params.action_type,
      action_value: params.action_value.trim(),
      reply_message: params.reply_message?.trim() || null,
      scope: params.scope === 'admin' ? 'admin' : 'public',
      sort_order: maxSort + 10,
      is_active: params.is_active ?? true,
      is_system: false,
      created_at: new Date().toISOString(),
    };
    this.botCommands.set(id, record);
    this.persist();
    return record;
  }

  updateBotCommand(
    id: number,
    updates: Partial<
      Pick<
        BotCommandRecord,
        | 'command'
        | 'description'
        | 'action_type'
        | 'action_value'
        | 'reply_message'
        | 'scope'
        | 'is_active'
        | 'sort_order'
      >
    >
  ): BotCommandRecord | null {
    const cmd = this.botCommands.get(id);
    if (!cmd) return null;
    if (updates.command !== undefined) {
      const normalized = normalizeCommandName(updates.command);
      if (normalized) cmd.command = normalized;
    }
    if (updates.description !== undefined && updates.description.trim()) {
      cmd.description = updates.description.trim();
    }
    if (updates.action_type !== undefined) {
      cmd.action_type = updates.action_type;
    }
    if (updates.action_value !== undefined && updates.action_value.trim()) {
      cmd.action_value = updates.action_value.trim();
    }
    if (updates.reply_message !== undefined) {
      cmd.reply_message = updates.reply_message?.trim() || null;
    }
    if (updates.scope === 'public' || updates.scope === 'admin') {
      cmd.scope = updates.scope;
    }
    if (updates.is_active !== undefined) {
      cmd.is_active = Boolean(updates.is_active);
    }
    if (updates.sort_order !== undefined && Number.isFinite(updates.sort_order)) {
      cmd.sort_order = updates.sort_order;
    }
    this.persist();
    return cmd;
  }

  toggleBotCommandActive(id: number): BotCommandRecord | null {
    const cmd = this.botCommands.get(id);
    if (!cmd) return null;
    cmd.is_active = !cmd.is_active;
    this.persist();
    return cmd;
  }

  moveBotCommand(id: number, direction: 'up' | 'down'): BotCommandRecord[] {
    const ordered = this.getBotCommands(true);
    const idx = ordered.findIndex((c) => c.id === id);
    if (idx === -1) return ordered;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= ordered.length) return ordered;

    const current = ordered[idx];
    const neighbor = ordered[swapIdx];
    const tempSort = current.sort_order;
    current.sort_order = neighbor.sort_order;
    neighbor.sort_order = tempSort;

    const reordered = this.getBotCommands(true);
    reordered.forEach((c, i) => {
      c.sort_order = (i + 1) * 10;
    });
    this.persist();
    return reordered;
  }

  deleteBotCommand(id: number): boolean {
    const deleted = this.botCommands.delete(id);
    if (deleted) this.persist();
    return deleted;
  }

  resetDefaultBotCommands(): BotCommandRecord[] {
    this.seedDefaultBotCommands();
    this.persist();
    return this.getBotCommands(true);
  }

  // ---- Financial & Wallet Transactions Ledger ----
  private recordWalletTransaction(params: {
    userId: number;
    type: WalletTransactionType;
    direction: 'credit' | 'debit';
    amount: number;
    balanceAfter?: number | null;
    status: WalletTransactionStatus;
    methodOrSource: string;
    referenceType: 'deposit' | 'order' | 'adjustment' | 'referral';
    referenceId?: number | null;
    note?: string;
    currencyCode?: string;
    currencySymbol?: string;
    originalAmount?: number;
    exchangeRate?: number;
    createdAt?: string;
  }): WalletTransactionRecord {
    const user = this.users.get(params.userId);
    const tx: WalletTransactionRecord = {
      id: this.nextWalletTxId++,
      user_id: params.userId,
      user_name: user?.first_name ?? `مستخدم #${params.userId}`,
      account_id: user?.account_id ?? params.userId,
      type: params.type,
      direction: params.direction,
      amount: roundUsdPrecision(Math.max(0, params.amount)),
      ...(params.balanceAfter !== undefined ? { balance_after: params.balanceAfter } : {}),
      status: params.status,
      method_or_source: params.methodOrSource.trim(),
      reference_type: params.referenceType,
      ...(params.referenceId !== undefined ? { reference_id: params.referenceId } : {}),
      ...(params.note ? { note: params.note.trim() } : {}),
      ...(params.currencyCode ? { currency_code: params.currencyCode } : {}),
      ...(params.currencySymbol ? { currency_symbol: params.currencySymbol } : {}),
      ...(params.originalAmount !== undefined ? { original_amount: params.originalAmount } : {}),
      ...(params.exchangeRate !== undefined ? { exchange_rate: params.exchangeRate } : {}),
      created_at: params.createdAt ?? new Date().toISOString(),
    };
    this.walletTransactions.unshift(tx);
    if (this.walletTransactions.length > 2000) {
      this.walletTransactions = this.walletTransactions.slice(0, 2000);
    }
    return tx;
  }

  private syncMissingWalletTransactions(): void {
    const existingDeposits = new Set<number>();
    const existingOrderDebits = new Set<number>();
    const existingOrderRefunds = new Set<number>();

    for (const tx of this.walletTransactions) {
      if (tx.reference_type === 'deposit' && tx.reference_id != null) {
        existingDeposits.add(tx.reference_id);
        const dep = this.deposits.get(tx.reference_id);
        if (dep && tx.status !== dep.status) {
          tx.status = dep.status;
        }
      } else if (tx.reference_type === 'order' && tx.reference_id != null) {
        if (tx.type === 'order_debit') existingOrderDebits.add(tx.reference_id);
        if (tx.type === 'order_refund') existingOrderRefunds.add(tx.reference_id);
      }
    }

    for (const dep of this.deposits.values()) {
      if (existingDeposits.has(dep.id)) continue;
      this.recordWalletTransaction({
        userId: dep.user_id,
        type: 'deposit',
        direction: 'credit',
        amount: dep.amount,
        balanceAfter: null,
        status: dep.status,
        methodOrSource: dep.method,
        referenceType: 'deposit',
        referenceId: dep.id,
        note: dep.receipt_note,
        currencyCode: dep.currency_code,
        currencySymbol: dep.currency_symbol,
        originalAmount: dep.original_amount,
        exchangeRate: dep.exchange_rate,
        createdAt: dep.created_at,
      });
    }

    for (const order of this.orders.values()) {
      if (order.cost <= 0) continue;
      if (!existingOrderDebits.has(order.id)) {
        this.recordWalletTransaction({
          userId: order.user_id,
          type: 'order_debit',
          direction: 'debit',
          amount: order.cost,
          balanceAfter: null,
          status: 'completed',
          methodOrSource: order.service_name || `طلب #${order.id}`,
          referenceType: 'order',
          referenceId: order.id,
          note: order.phone_number || order.target_link || `طلب #${order.id}`,
          createdAt: order.created_at,
        });
      }
      if (order.status === 'cancelled' && !existingOrderRefunds.has(order.id)) {
        this.recordWalletTransaction({
          userId: order.user_id,
          type: 'order_refund',
          direction: 'credit',
          amount: order.cost,
          balanceAfter: null,
          status: 'completed',
          methodOrSource: `استرداد تلقائي: ${order.service_name || `طلب #${order.id}`}`,
          referenceType: 'order',
          referenceId: order.id,
          note: order.phone_number || order.target_link || `إلغاء طلب #${order.id}`,
          createdAt: order.created_at,
        });
      }
    }
  }

  getWalletTransactions(userId?: number): WalletTransactionRecord[] {
    this.syncMissingWalletTransactions();
    const list =
      userId !== undefined
        ? this.walletTransactions.filter((tx) => tx.user_id === userId)
        : this.walletTransactions;
    return [...list].sort((a, b) => {
      const timeDiff = Date.parse(b.created_at) - Date.parse(a.created_at);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return b.id - a.id;
    });
  }

  checkAndRecordTelegramCallbackRateLimit(
    userId: number,
    callbackData: string,
    options?: {
      windowMs?: number;
      maxBurstRequests?: number;
      actionWindowMs?: number;
      maxSameActionRequests?: number;
      blockDurationMs?: number;
      nowMs?: number;
    }
  ): { allowed: boolean; reason?: 'blocked' | 'burst' | 'repeat_spam'; retryAfterSec: number } {
    if (userId === ADMIN_ID) {
      return { allowed: true, retryAfterSec: 0 };
    }

    const nowMs = options?.nowMs ?? Date.now();
    const windowMs = Math.max(1000, options?.windowMs ?? 10_000);
    const maxBurst = Math.max(2, options?.maxBurstRequests ?? 22);
    const actionWindowMs = Math.max(1000, options?.actionWindowMs ?? 5_000);
    const maxSameAction = Math.max(2, options?.maxSameActionRequests ?? 8);
    const blockDurationMs = Math.max(2000, options?.blockDurationMs ?? 15_000);

    const userKey = `user:${userId}`;
    const existingUser = this.callbackRateLimits.get(userKey);
    if (existingUser && existingUser.blocked_until > nowMs) {
      return {
        allowed: false,
        reason: 'blocked',
        retryAfterSec: Math.max(1, Math.ceil((existingUser.blocked_until - nowMs) / 1000)),
      };
    }

    const nextUser: CallbackRateLimitEntry =
      !existingUser || existingUser.window_reset_at <= nowMs
        ? {
            rate_key: userKey,
            count: 1,
            window_reset_at: nowMs + windowMs,
            blocked_until: 0,
            violations: existingUser?.violations ?? 0,
          }
        : {
            ...existingUser,
            count: existingUser.count + 1,
          };

    if (nextUser.count > maxBurst) {
      const violations = nextUser.violations + 1;
      const escalationMs = Math.min(120_000, blockDurationMs * Math.min(4, violations));
      nextUser.violations = violations;
      nextUser.blocked_until = nowMs + escalationMs;
      this.callbackRateLimits.set(userKey, nextUser);
      this.persistence.upsertCallbackRateLimit(nextUser);
      return {
        allowed: false,
        reason: 'burst',
        retryAfterSec: Math.max(1, Math.ceil(escalationMs / 1000)),
      };
    }

    this.callbackRateLimits.set(userKey, nextUser);
    this.persistence.upsertCallbackRateLimit(nextUser);

    const cleanAction = (callbackData || 'empty').trim().slice(0, 64);
    const actionKey = `act:${userId}:${cleanAction}`;
    const existingAction = this.callbackRateLimits.get(actionKey);
    if (existingAction && existingAction.blocked_until > nowMs) {
      return {
        allowed: false,
        reason: 'blocked',
        retryAfterSec: Math.max(1, Math.ceil((existingAction.blocked_until - nowMs) / 1000)),
      };
    }

    const nextAction: CallbackRateLimitEntry =
      !existingAction || existingAction.window_reset_at <= nowMs
        ? {
            rate_key: actionKey,
            count: 1,
            window_reset_at: nowMs + actionWindowMs,
            blocked_until: 0,
            violations: existingAction?.violations ?? 0,
          }
        : {
            ...existingAction,
            count: existingAction.count + 1,
          };

    if (nextAction.count > maxSameAction) {
      const violations = nextAction.violations + 1;
      const cooldownMs = Math.min(60_000, Math.round(blockDurationMs * 0.7) * Math.min(4, violations));
      nextAction.violations = violations;
      nextAction.blocked_until = nowMs + cooldownMs;
      this.callbackRateLimits.set(actionKey, nextAction);
      this.persistence.upsertCallbackRateLimit(nextAction);
      return {
        allowed: false,
        reason: 'repeat_spam',
        retryAfterSec: Math.max(1, Math.ceil(cooldownMs / 1000)),
      };
    }

    this.callbackRateLimits.set(actionKey, nextAction);
    this.persistence.upsertCallbackRateLimit(nextAction);

    if (this.callbackRateLimits.size > 500) {
      for (const [k, entry] of this.callbackRateLimits.entries()) {
        if (entry.window_reset_at <= nowMs && entry.blocked_until <= nowMs) {
          this.callbackRateLimits.delete(k);
        }
      }
    }

    return { allowed: true, retryAfterSec: 0 };
  }

  getCallbackRateLimitSnapshot(): CallbackRateLimitEntry[] {
    return Array.from(this.callbackRateLimits.values());
  }

  clearTelegramCallbackRateLimits(userId?: number): void {
    if (userId === undefined) {
      this.callbackRateLimits.clear();
      this.persistence.clearAllCallbackRateLimits();
      return;
    }
    const userPrefix = `user:${userId}`;
    const actPrefix = `act:${userId}:`;
    for (const key of this.callbackRateLimits.keys()) {
      if (key === userPrefix || key.startsWith(actPrefix)) {
        this.callbackRateLimits.delete(key);
      }
    }
    this.persistence.deleteCallbackRateLimitsByPrefix(userPrefix);
    this.persistence.deleteCallbackRateLimitsByPrefix(actPrefix);
  }
}

export function createDatabaseInstance(
  dbFilePath?: string | null,
  workspaceBackupPath?: string | null
): InMemoryDatabase {
  return new InMemoryDatabase(dbFilePath, workspaceBackupPath);
}

export const db = new InMemoryDatabase();
