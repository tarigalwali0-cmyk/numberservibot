import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PaymentMethod } from './config.ts';
import type {
  BotCommandRecord,
  BotMenuButtonRecord,
  BroadcastLogRecord,
  CategoryRecord,
  DefaultSystemButtonsConfig,
  DeferredCancelRecord,
  DepositRecord,
  OrderRecord,
  ProviderItemOverride,
  ProviderOrderLogRecord,
  RequiredChannelRecord,
  ServiceRecord,
  UserRecord,
  WalletTransactionRecord,
} from './db.ts';

export interface PersistedDatabaseSnapshot {
  users: UserRecord[];
  categories: CategoryRecord[];
  services: ServiceRecord[];
  deposits: DepositRecord[];
  orders: OrderRecord[];
  settings: Array<[string, string]>;
  paymentMethods: Record<string, PaymentMethod>;
  requiredChannels: RequiredChannelRecord[];
  broadcastLogs: BroadcastLogRecord[];
  providerOverrides: ProviderItemOverride[];
  botButtons: BotMenuButtonRecord[];
  botCommands: BotCommandRecord[];
  defaultSystemButtons: DefaultSystemButtonsConfig;
  deferredCancels: DeferredCancelRecord[];
  rejectedPhones: string[];
  providerLogs?: ProviderOrderLogRecord[];
  walletTransactions?: WalletTransactionRecord[];
  botButtonsClearedIntentionally?: boolean;
  counters: {
    nextAccountId: number;
    nextCategoryId: number;
    nextServiceId: number;
    nextDepositId: number;
    nextOrderId: number;
    nextChannelId: number;
    nextBroadcastId: number;
    nextBotButtonId: number;
    nextBotCommandId: number;
    nextDeferredCancelId: number;
  };
  lastSavedAt: string;
}

export interface CallbackRateLimitEntry {
  rate_key: string;
  count: number;
  window_reset_at: number;
  blocked_until: number;
  violations: number;
}

export interface WorkspaceConfigBackup {
  version: number;
  updatedAt: string;
  botButtonsClearedIntentionally: boolean;
  botButtons: BotMenuButtonRecord[];
  categories: CategoryRecord[];
  services: ServiceRecord[];
  botCommands: BotCommandRecord[];
  defaultSystemButtons: DefaultSystemButtonsConfig;
  providerOverrides: ProviderItemOverride[];
  requiredChannels: RequiredChannelRecord[];
  paymentMethods: Record<string, PaymentMethod>;
  settings: Array<[string, string]>;
  counters: {
    nextCategoryId: number;
    nextServiceId: number;
    nextBotButtonId: number;
    nextBotCommandId: number;
    nextChannelId: number;
  };
}

const SENSITIVE_SETTING_KEYS = new Set([
  'admin_passcode_hash',
  'admin_session_epoch',
  'herosms_api_key',
  'jap_api_key',
  'gramix_api_key',
  'krab_api_key',
]);

export function isSensitiveSettingKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  if (!normalized) return false;
  if (SENSITIVE_SETTING_KEYS.has(normalized)) return true;
  return /(_api_key|_secret|_token|_password|_hash|_epoch|^admin_passcode)$/i.test(normalized);
}

export function resolveDefaultDbPath(explicitPath?: string | null): string | null {
  if (explicitPath === null) return null;
  if (typeof explicitPath === 'string' && explicitPath.trim()) {
    return explicitPath.trim() === ':memory:' ? null : explicitPath.trim();
  }
  const envPath = (process.env.BOT_DB_PATH ?? '').trim();
  if (envPath) {
    return envPath === ':memory:' ? null : envPath;
  }
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) {
    return null;
  }
  return path.join(process.cwd(), 'data', 'number-servi-bot.db');
}

export function resolveWorkspaceBackupPath(
  requestedDbPath?: string | null,
  explicitBackupPath?: string | null
): string | null {
  if (explicitBackupPath === null) return null;
  if (typeof explicitBackupPath === 'string' && explicitBackupPath.trim()) {
    const clean = explicitBackupPath.trim();
    return clean === ':none:' || clean === 'none' ? null : clean;
  }
  // Keep explicit DB test instances isolated unless a workspaceBackupPath is also passed
  if (requestedDbPath !== undefined) {
    return null;
  }
  const envBackupPath = (process.env.BOT_WORKSPACE_BACKUP_PATH ?? '').trim();
  if (envBackupPath) {
    return envBackupPath === ':none:' || envBackupPath === 'none' ? null : envBackupPath;
  }
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) {
    return null;
  }
  return path.join(process.cwd(), 'data', 'bot-workspace-snapshot.json');
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class SqliteDatabasePersistence {
  private sqlite: DatabaseSync | null = null;
  private resolvedPath: string | null = null;
  private workspaceBackupPath: string | null = null;
  private lastSavedAt: string | null = null;

  constructor(requestedPath?: string | null, explicitWorkspaceBackupPath?: string | null) {
    this.workspaceBackupPath = resolveWorkspaceBackupPath(requestedPath, explicitWorkspaceBackupPath);
    const target = resolveDefaultDbPath(requestedPath);
    if (!target) return;
    this.openWithFallback(target);
  }

  private openWithFallback(primaryPath: string): void {
    const candidates = [primaryPath];
    const tmpFallback = path.join('/tmp', path.basename(primaryPath));
    if (primaryPath !== tmpFallback) {
      candidates.push(tmpFallback);
    }

    for (const candidate of candidates) {
      try {
        const dir = path.dirname(candidate);
        fs.mkdirSync(dir, { recursive: true });
        const dbConn = new DatabaseSync(candidate);
        dbConn.exec('PRAGMA busy_timeout = 5000;');
        // Switching to DELETE mode checkpoints any legacy WAL file directly into the main .db file
        dbConn.exec('PRAGMA journal_mode = DELETE;');
        dbConn.exec('PRAGMA synchronous = FULL;');
        this.initSchema(dbConn);
        this.sqlite = dbConn;
        this.resolvedPath = candidate;
        return;
      } catch (err) {
        console.warn(`[SQLite] Could not open ${candidate}:`, err instanceof Error ? err.message : err);
      }
    }
    this.sqlite = null;
    this.resolvedPath = null;
  }

  private initSchema(conn: DatabaseSync): void {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS meta_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        telegram_id INTEGER PRIMARY KEY,
        account_id INTEGER NOT NULL,
        username TEXT NOT NULL,
        first_name TEXT NOT NULL,
        balance REAL NOT NULL,
        referred_by INTEGER,
        is_banned INTEGER NOT NULL DEFAULT 0,
        preferred_currency TEXT,
        is_human_verified INTEGER NOT NULL DEFAULT 1,
        referral_rewarded INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        icon TEXT NOT NULL,
        description TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS services (
        id INTEGER PRIMARY KEY,
        category_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        reply_message TEXT,
        price REAL NOT NULL,
        min_amount INTEGER NOT NULL,
        max_amount INTEGER NOT NULL,
        api_type TEXT NOT NULL,
        api_service_id TEXT,
        provider_name TEXT,
        is_active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS deposits (
        id INTEGER PRIMARY KEY,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY,
        user_id INTEGER,
        status TEXT,
        api_type TEXT,
        external_order_id TEXT,
        activation_id TEXT,
        created_at TEXT,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS payment_methods (
        key TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        details TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS required_channels (
        id INTEGER PRIMARY KEY,
        channel_id TEXT NOT NULL,
        title TEXT NOT NULL,
        invite_link TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS broadcast_logs (
        id INTEGER PRIMARY KEY,
        message TEXT NOT NULL,
        recipients_count INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_overrides (
        override_key TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        item_id TEXT NOT NULL,
        custom_name TEXT,
        custom_price REAL,
        is_disabled INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS bot_buttons (
        id INTEGER PRIMARY KEY,
        label TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_value TEXT NOT NULL,
        reply_message TEXT,
        parent_button_id INTEGER,
        row_width TEXT NOT NULL,
        button_style TEXT,
        sort_order INTEGER NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_system INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bot_commands (
        id INTEGER PRIMARY KEY,
        command TEXT NOT NULL,
        description TEXT NOT NULL,
        action_type TEXT NOT NULL,
        action_value TEXT NOT NULL,
        reply_message TEXT,
        scope TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_system INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS deferred_cancels (
        id INTEGER PRIMARY KEY,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rejected_phones (
        phone TEXT PRIMARY KEY
      );

      CREATE TABLE IF NOT EXISTS provider_logs (
        id INTEGER PRIMARY KEY,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS wallet_transactions (
        id INTEGER PRIMARY KEY,
        payload_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS callback_rate_limits (
        rate_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        window_reset_at INTEGER NOT NULL,
        blocked_until INTEGER NOT NULL DEFAULT 0,
        violations INTEGER NOT NULL DEFAULT 0
      );
    `);
    try {
      conn.exec(`ALTER TABLE users ADD COLUMN preferred_currency TEXT;`);
    } catch {
      // Column already exists on initialized databases
    }
    try {
      conn.exec(`ALTER TABLE bot_buttons ADD COLUMN button_style TEXT;`);
    } catch {
      // Column already exists on initialized databases
    }
    try {
      conn.exec(`ALTER TABLE users ADD COLUMN is_human_verified INTEGER NOT NULL DEFAULT 1;`);
    } catch {
      // Column already exists on initialized databases
    }
    try {
      conn.exec(`ALTER TABLE users ADD COLUMN referral_rewarded INTEGER NOT NULL DEFAULT 1;`);
    } catch {
      // Column already exists on initialized databases
    }
    try {
      conn.exec(`ALTER TABLE orders ADD COLUMN user_id INTEGER;`);
    } catch {
      // Column already exists
    }
    try {
      conn.exec(`ALTER TABLE orders ADD COLUMN status TEXT;`);
    } catch {
      // Column already exists
    }
    try {
      conn.exec(`ALTER TABLE orders ADD COLUMN api_type TEXT;`);
    } catch {
      // Column already exists
    }
    try {
      conn.exec(`ALTER TABLE orders ADD COLUMN external_order_id TEXT;`);
    } catch {
      // Column already exists
    }
    try {
      conn.exec(`ALTER TABLE orders ADD COLUMN activation_id TEXT;`);
    } catch {
      // Column already exists
    }
    try {
      conn.exec(`ALTER TABLE orders ADD COLUMN created_at TEXT;`);
    } catch {
      // Column already exists
    }
    try {
      conn.exec(`
        CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders (user_id);
        CREATE INDEX IF NOT EXISTS idx_orders_status_api ON orders (status, api_type);
        CREATE INDEX IF NOT EXISTS idx_orders_external_id ON orders (external_order_id);
        CREATE INDEX IF NOT EXISTS idx_orders_activation_id ON orders (activation_id);
        CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders (created_at);
        CREATE INDEX IF NOT EXISTS idx_services_category_active ON services (category_id, is_active);
        CREATE INDEX IF NOT EXISTS idx_bot_buttons_parent_sort ON bot_buttons (parent_button_id, sort_order);
        CREATE INDEX IF NOT EXISTS idx_bot_commands_sort ON bot_commands (sort_order);
        CREATE INDEX IF NOT EXISTS idx_users_account_id ON users (account_id);
      `);
    } catch {
      // Indexes already initialized
    }
  }

  isPersistent(): boolean {
    return this.sqlite !== null || this.workspaceBackupPath !== null;
  }

  getDbPath(): string | null {
    return this.resolvedPath;
  }

  getWorkspaceBackupPath(): string | null {
    return this.workspaceBackupPath;
  }

  getLastSavedAt(): string | null {
    return this.lastSavedAt;
  }

  hasInitializedData(): boolean {
    if (!this.sqlite) return false;
    const row = this.sqlite
      .prepare(`SELECT value FROM meta_state WHERE key = 'schema_initialized'`)
      .get() as { value?: string } | undefined;
    return row?.value === '1';
  }

  loadSnapshot(): PersistedDatabaseSnapshot | null {
    if (!this.sqlite || !this.hasInitializedData()) return null;

    const metaRows = this.sqlite
      .prepare(`SELECT key, value FROM meta_state`)
      .all() as Array<{ key: string; value: string }>;
    const meta = new Map(metaRows.map((r) => [r.key, r.value]));

    const users = (
      this.sqlite
        .prepare(
          `SELECT telegram_id, account_id, username, first_name, balance, referred_by, is_banned, preferred_currency, is_human_verified, referral_rewarded, created_at FROM users`
        )
        .all() as Array<{
        telegram_id: number;
        account_id: number;
        username: string;
        first_name: string;
        balance: number;
        referred_by: number | null;
        is_banned: number;
        preferred_currency?: string | null;
        is_human_verified?: number | null;
        referral_rewarded?: number | null;
        created_at: string;
      }>
    ).map((u) => ({
      telegram_id: u.telegram_id,
      account_id: u.account_id,
      username: u.username,
      first_name: u.first_name,
      balance: u.balance,
      referred_by: u.referred_by ?? null,
      is_banned: Boolean(u.is_banned),
      preferred_currency: u.preferred_currency ?? null,
      is_human_verified:
        u.is_human_verified === undefined || u.is_human_verified === null
          ? true
          : Boolean(u.is_human_verified),
      referral_rewarded:
        u.referral_rewarded === undefined || u.referral_rewarded === null
          ? true
          : Boolean(u.referral_rewarded),
      created_at: u.created_at,
    }));

    const categories = (
      this.sqlite
        .prepare(`SELECT id, name, icon, description, is_active FROM categories`)
        .all() as Array<{
        id: number;
        name: string;
        icon: string;
        description: string;
        is_active: number;
      }>
    ).map((c) => ({
      id: c.id,
      name: c.name,
      icon: c.icon,
      description: c.description,
      is_active: Boolean(c.is_active),
    }));

    const services = (
      this.sqlite
        .prepare(
          `SELECT id, category_id, name, description, reply_message, price, min_amount, max_amount, api_type, api_service_id, provider_name, is_active FROM services`
        )
        .all() as Array<{
        id: number;
        category_id: number;
        name: string;
        description: string;
        reply_message: string | null;
        price: number;
        min_amount: number;
        max_amount: number;
        api_type: ServiceRecord['api_type'];
        api_service_id: string | null;
        provider_name: string | null;
        is_active: number;
      }>
    ).map((s) => ({
      id: s.id,
      category_id: s.category_id,
      name: s.name,
      description: s.description,
      reply_message: s.reply_message ?? null,
      price: s.price,
      min_amount: s.min_amount,
      max_amount: s.max_amount,
      api_type: s.api_type,
      api_service_id: s.api_service_id ?? null,
      provider_name: s.provider_name ?? null,
      is_active: Boolean(s.is_active),
    }));

    const deposits = (
      this.sqlite.prepare(`SELECT payload_json FROM deposits ORDER BY id DESC`).all() as Array<{
        payload_json: string;
      }>
    )
      .map((r) => safeJsonParse<DepositRecord | null>(r.payload_json, null))
      .filter((x): x is DepositRecord => x !== null);

    const orders = (
      this.sqlite.prepare(`SELECT payload_json FROM orders ORDER BY id ASC`).all() as Array<{
        payload_json: string;
      }>
    )
      .map((r) => safeJsonParse<OrderRecord | null>(r.payload_json, null))
      .filter((x): x is OrderRecord => x !== null);

    const settings = (
      this.sqlite.prepare(`SELECT key, value FROM settings`).all() as Array<{
        key: string;
        value: string;
      }>
    ).map((r): [string, string] => [r.key, r.value]);

    const paymentMethodRows = this.sqlite
      .prepare(`SELECT key, title, details FROM payment_methods`)
      .all() as Array<{ key: string; title: string; details: string }>;
    const paymentMethods: Record<string, PaymentMethod> = {};
    for (const pm of paymentMethodRows) {
      paymentMethods[pm.key] = { title: pm.title, details: pm.details };
    }

    const requiredChannels = (
      this.sqlite
        .prepare(`SELECT id, channel_id, title, invite_link, is_active FROM required_channels`)
        .all() as Array<{
        id: number;
        channel_id: string;
        title: string;
        invite_link: string;
        is_active: number;
      }>
    ).map((c) => ({
      id: c.id,
      channel_id: c.channel_id,
      title: c.title,
      invite_link: c.invite_link,
      is_active: Boolean(c.is_active),
    }));

    const broadcastLogs = this.sqlite
      .prepare(
        `SELECT id, message, recipients_count, created_at FROM broadcast_logs ORDER BY id DESC`
      )
      .all() as unknown as BroadcastLogRecord[];

    const providerOverrides: ProviderItemOverride[] = (
      this.sqlite
        .prepare(
          `SELECT provider, item_id, custom_name, custom_price, is_disabled FROM provider_overrides`
        )
        .all() as Array<{
        provider: 'herosms' | 'jap';
        item_id: string;
        custom_name: string | null;
        custom_price: number | null;
        is_disabled: number;
      }>
    ).map((o) => {
      const item: ProviderItemOverride = {
        provider: o.provider,
        itemId: o.item_id,
      };
      if (o.custom_name) item.customName = o.custom_name;
      if (o.custom_price !== null && Number.isFinite(o.custom_price)) item.customPrice = o.custom_price;
      if (o.is_disabled) item.isDisabled = true;
      return item;
    });

    const botButtons = (
      this.sqlite
        .prepare(
          `SELECT id, label, target_type, target_value, reply_message, parent_button_id, row_width, button_style, sort_order, is_active, is_system, created_at FROM bot_buttons ORDER BY sort_order ASC, id ASC`
        )
        .all() as Array<{
        id: number;
        label: string;
        target_type: BotMenuButtonRecord['target_type'];
        target_value: string;
        reply_message: string | null;
        parent_button_id: number | null;
        row_width: BotMenuButtonRecord['row_width'];
        button_style?: BotMenuButtonRecord['button_style'] | null;
        sort_order: number;
        is_active: number;
        is_system: number;
        created_at: string;
      }>
    ).map((b) => ({
      id: b.id,
      label: b.label,
      target_type: b.target_type,
      target_value: b.target_value,
      reply_message: b.reply_message ?? null,
      parent_button_id: b.parent_button_id ?? null,
      row_width: b.row_width === 'half' ? ('half' as const) : ('full' as const),
      ...(b.button_style ? { button_style: b.button_style } : {}),
      sort_order: b.sort_order,
      is_active: Boolean(b.is_active),
      is_system: Boolean(b.is_system),
      created_at: b.created_at,
    }));

    const botCommands = (
      this.sqlite
        .prepare(
          `SELECT id, command, description, action_type, action_value, reply_message, scope, sort_order, is_active, is_system, created_at FROM bot_commands ORDER BY sort_order ASC, id ASC`
        )
        .all() as Array<{
        id: number;
        command: string;
        description: string;
        action_type: BotCommandRecord['action_type'];
        action_value: string;
        reply_message: string | null;
        scope: BotCommandRecord['scope'];
        sort_order: number;
        is_active: number;
        is_system: number;
        created_at: string;
      }>
    ).map((c) => ({
      id: c.id,
      command: c.command,
      description: c.description,
      action_type: c.action_type,
      action_value: c.action_value,
      reply_message: c.reply_message ?? null,
      scope: c.scope === 'admin' ? ('admin' as const) : ('public' as const),
      sort_order: c.sort_order,
      is_active: Boolean(c.is_active),
      is_system: Boolean(c.is_system),
      created_at: c.created_at,
    }));

    const deferredCancels = (
      this.sqlite.prepare(`SELECT payload_json FROM deferred_cancels ORDER BY id ASC`).all() as Array<{
        payload_json: string;
      }>
    )
      .map((r) => safeJsonParse<DeferredCancelRecord | null>(r.payload_json, null))
      .filter((x): x is DeferredCancelRecord => x !== null);

    const rejectedPhones = (
      this.sqlite.prepare(`SELECT phone FROM rejected_phones`).all() as Array<{ phone: string }>
    ).map((r) => r.phone);

    let providerLogs: ProviderOrderLogRecord[] = [];
    try {
      providerLogs = (
        this.sqlite
          .prepare(`SELECT payload_json FROM provider_logs ORDER BY id DESC LIMIT 500`)
          .all() as Array<{ payload_json: string }>
      )
        .map((r) => safeJsonParse<ProviderOrderLogRecord | null>(r.payload_json, null))
        .filter((x): x is ProviderOrderLogRecord => x !== null);
    } catch {
      providerLogs = [];
    }

    let walletTransactions: WalletTransactionRecord[] = [];
    try {
      walletTransactions = (
        this.sqlite
          .prepare(`SELECT payload_json FROM wallet_transactions ORDER BY id DESC LIMIT 2000`)
          .all() as Array<{ payload_json: string }>
      )
        .map((r) => safeJsonParse<WalletTransactionRecord | null>(r.payload_json, null))
        .filter((x): x is WalletTransactionRecord => x !== null);
    } catch {
      walletTransactions = [];
    }

    const counters = safeJsonParse<PersistedDatabaseSnapshot['counters']>(
      meta.get('counters_json'),
      {
        nextAccountId: 1001,
        nextCategoryId: 1,
        nextServiceId: 1,
        nextDepositId: 1,
        nextOrderId: 1,
        nextChannelId: 1,
        nextBroadcastId: 1,
        nextBotButtonId: 1,
        nextBotCommandId: 1,
        nextDeferredCancelId: 1,
      }
    );

    const defaultSystemButtons = safeJsonParse<DefaultSystemButtonsConfig | null>(
      meta.get('default_system_buttons_json'),
      null
    );

    const lastSavedAt = meta.get('last_saved_at') || new Date().toISOString();
    const botButtonsClearedIntentionally = meta.get('bot_buttons_cleared_intentionally') === '1';
    this.lastSavedAt = lastSavedAt;

    if (!defaultSystemButtons) return null;

    return {
      users,
      categories,
      services,
      deposits,
      orders,
      settings,
      paymentMethods,
      requiredChannels,
      broadcastLogs,
      providerOverrides,
      botButtons,
      botCommands,
      defaultSystemButtons,
      deferredCancels,
      rejectedPhones,
      providerLogs,
      walletTransactions,
      botButtonsClearedIntentionally,
      counters,
      lastSavedAt,
    };
  }

  loadWorkspaceBackup(): WorkspaceConfigBackup | null {
    if (!this.workspaceBackupPath || !fs.existsSync(this.workspaceBackupPath)) return null;
    try {
      const raw = fs.readFileSync(this.workspaceBackupPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<WorkspaceConfigBackup> | null;
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.botButtons)) {
        return null;
      }
      return {
        version: typeof parsed.version === 'number' ? parsed.version : 1,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        botButtonsClearedIntentionally: Boolean(parsed.botButtonsClearedIntentionally),
        botButtons: Array.isArray(parsed.botButtons) ? parsed.botButtons : [],
        categories: Array.isArray(parsed.categories) ? parsed.categories : [],
        services: Array.isArray(parsed.services) ? parsed.services : [],
        botCommands: Array.isArray(parsed.botCommands) ? parsed.botCommands : [],
        defaultSystemButtons: parsed.defaultSystemButtons as DefaultSystemButtonsConfig,
        providerOverrides: Array.isArray(parsed.providerOverrides) ? parsed.providerOverrides : [],
        requiredChannels: Array.isArray(parsed.requiredChannels) ? parsed.requiredChannels : [],
        paymentMethods:
          parsed.paymentMethods && typeof parsed.paymentMethods === 'object'
            ? parsed.paymentMethods
            : {},
        settings: Array.isArray(parsed.settings)
          ? parsed.settings.filter(
              (entry): entry is [string, string] =>
                Array.isArray(entry) &&
                entry.length === 2 &&
                typeof entry[0] === 'string' &&
                typeof entry[1] === 'string' &&
                !isSensitiveSettingKey(entry[0])
            )
          : [],
        counters: {
          nextCategoryId: Number(parsed.counters?.nextCategoryId) || 1,
          nextServiceId: Number(parsed.counters?.nextServiceId) || 1,
          nextBotButtonId: Number(parsed.counters?.nextBotButtonId) || 1,
          nextBotCommandId: Number(parsed.counters?.nextBotCommandId) || 1,
          nextChannelId: Number(parsed.counters?.nextChannelId) || 1,
        },
      };
    } catch (err) {
      console.warn(
        `[WorkspaceSnapshot] Could not read ${this.workspaceBackupPath}:`,
        err instanceof Error ? err.message : err
      );
      return null;
    }
  }

  saveWorkspaceBackup(
    snapshot: Omit<PersistedDatabaseSnapshot, 'lastSavedAt'>,
    savedAt = new Date().toISOString()
  ): void {
    if (!this.workspaceBackupPath) return;
    const backup: WorkspaceConfigBackup = {
      version: 1,
      updatedAt: savedAt,
      botButtonsClearedIntentionally: Boolean(snapshot.botButtonsClearedIntentionally),
      botButtons: snapshot.botButtons,
      categories: snapshot.categories,
      services: snapshot.services,
      botCommands: snapshot.botCommands,
      defaultSystemButtons: snapshot.defaultSystemButtons,
      providerOverrides: snapshot.providerOverrides,
      requiredChannels: snapshot.requiredChannels,
      paymentMethods: snapshot.paymentMethods,
      settings: snapshot.settings.filter(([key]) => !isSensitiveSettingKey(key)),
      counters: {
        nextCategoryId: snapshot.counters.nextCategoryId,
        nextServiceId: snapshot.counters.nextServiceId,
        nextBotButtonId: snapshot.counters.nextBotButtonId,
        nextBotCommandId: snapshot.counters.nextBotCommandId,
        nextChannelId: snapshot.counters.nextChannelId,
      },
    };
    try {
      const dir = path.dirname(this.workspaceBackupPath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpFile = `${this.workspaceBackupPath}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(backup, null, 2), 'utf8');
      fs.renameSync(tmpFile, this.workspaceBackupPath);
    } catch (err) {
      console.warn(
        `[WorkspaceSnapshot] Could not save ${this.workspaceBackupPath}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  saveSnapshot(snapshot: Omit<PersistedDatabaseSnapshot, 'lastSavedAt'>): string {
    const savedAt = new Date().toISOString();
    this.lastSavedAt = savedAt;
    this.saveWorkspaceBackup(snapshot, savedAt);
    if (!this.sqlite) return savedAt;

    const conn = this.sqlite;
    conn.exec('BEGIN IMMEDIATE;');
    try {
      conn.exec(`
        DELETE FROM users;
        DELETE FROM categories;
        DELETE FROM services;
        DELETE FROM deposits;
        DELETE FROM orders;
        DELETE FROM settings;
        DELETE FROM payment_methods;
        DELETE FROM required_channels;
        DELETE FROM broadcast_logs;
        DELETE FROM provider_overrides;
        DELETE FROM bot_buttons;
        DELETE FROM bot_commands;
        DELETE FROM deferred_cancels;
        DELETE FROM rejected_phones;
        DELETE FROM provider_logs;
        DELETE FROM wallet_transactions;
      `);

      const insertUser = conn.prepare(
        `INSERT INTO users (telegram_id, account_id, username, first_name, balance, referred_by, is_banned, preferred_currency, is_human_verified, referral_rewarded, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const u of snapshot.users) {
        insertUser.run(
          u.telegram_id,
          u.account_id,
          u.username,
          u.first_name,
          u.balance,
          u.referred_by ?? null,
          u.is_banned ? 1 : 0,
          u.preferred_currency ?? null,
          u.is_human_verified !== false ? 1 : 0,
          u.referral_rewarded !== false ? 1 : 0,
          u.created_at
        );
      }

      const insertCat = conn.prepare(
        `INSERT INTO categories (id, name, icon, description, is_active) VALUES (?, ?, ?, ?, ?)`
      );
      for (const c of snapshot.categories) {
        insertCat.run(c.id, c.name, c.icon, c.description, c.is_active ? 1 : 0);
      }

      const insertSvc = conn.prepare(
        `INSERT INTO services (id, category_id, name, description, reply_message, price, min_amount, max_amount, api_type, api_service_id, provider_name, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const s of snapshot.services) {
        insertSvc.run(
          s.id,
          s.category_id,
          s.name,
          s.description,
          s.reply_message ?? null,
          s.price,
          s.min_amount,
          s.max_amount,
          s.api_type,
          s.api_service_id ?? null,
          s.provider_name ?? null,
          s.is_active ? 1 : 0
        );
      }

      const insertDeposit = conn.prepare(`INSERT INTO deposits (id, payload_json) VALUES (?, ?)`);
      for (const d of snapshot.deposits) {
        insertDeposit.run(d.id, JSON.stringify(d));
      }

      const insertOrder = conn.prepare(
        `INSERT INTO orders (id, user_id, status, api_type, external_order_id, activation_id, created_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const o of snapshot.orders) {
        insertOrder.run(
          o.id,
          o.user_id,
          o.status,
          o.api_type ?? null,
          o.external_order_id ?? null,
          o.activation_id ?? null,
          o.created_at,
          JSON.stringify(o)
        );
      }

      const insertSetting = conn.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)`);
      for (const [k, v] of snapshot.settings) {
        insertSetting.run(k, v);
      }

      const insertPm = conn.prepare(
        `INSERT INTO payment_methods (key, title, details) VALUES (?, ?, ?)`
      );
      for (const [key, pm] of Object.entries(snapshot.paymentMethods)) {
        insertPm.run(key, pm.title, pm.details);
      }

      const insertChan = conn.prepare(
        `INSERT INTO required_channels (id, channel_id, title, invite_link, is_active) VALUES (?, ?, ?, ?, ?)`
      );
      for (const ch of snapshot.requiredChannels) {
        insertChan.run(ch.id, ch.channel_id, ch.title, ch.invite_link, ch.is_active ? 1 : 0);
      }

      const insertBroadcast = conn.prepare(
        `INSERT INTO broadcast_logs (id, message, recipients_count, created_at) VALUES (?, ?, ?, ?)`
      );
      for (const b of snapshot.broadcastLogs) {
        insertBroadcast.run(b.id, b.message, b.recipients_count, b.created_at);
      }

      const insertOverride = conn.prepare(
        `INSERT INTO provider_overrides (override_key, provider, item_id, custom_name, custom_price, is_disabled) VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const ov of snapshot.providerOverrides) {
        const key = `${ov.provider}:${ov.itemId.trim().toLowerCase()}`;
        insertOverride.run(
          key,
          ov.provider,
          ov.itemId,
          ov.customName ?? null,
          ov.customPrice ?? null,
          ov.isDisabled ? 1 : 0
        );
      }

      const insertBtn = conn.prepare(
        `INSERT INTO bot_buttons (id, label, target_type, target_value, reply_message, parent_button_id, row_width, button_style, sort_order, is_active, is_system, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const btn of snapshot.botButtons) {
        insertBtn.run(
          btn.id,
          btn.label,
          btn.target_type,
          btn.target_value,
          btn.reply_message ?? null,
          btn.parent_button_id ?? null,
          btn.row_width,
          btn.button_style ?? null,
          btn.sort_order,
          btn.is_active ? 1 : 0,
          btn.is_system ? 1 : 0,
          btn.created_at
        );
      }

      const insertCmd = conn.prepare(
        `INSERT INTO bot_commands (id, command, description, action_type, action_value, reply_message, scope, sort_order, is_active, is_system, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const cmd of snapshot.botCommands) {
        insertCmd.run(
          cmd.id,
          cmd.command,
          cmd.description,
          cmd.action_type,
          cmd.action_value,
          cmd.reply_message ?? null,
          cmd.scope,
          cmd.sort_order,
          cmd.is_active ? 1 : 0,
          cmd.is_system ? 1 : 0,
          cmd.created_at
        );
      }

      const insertDefCancel = conn.prepare(
        `INSERT INTO deferred_cancels (id, payload_json) VALUES (?, ?)`
      );
      for (const dc of snapshot.deferredCancels) {
        insertDefCancel.run(dc.id, JSON.stringify(dc));
      }

      const insertPhone = conn.prepare(`INSERT INTO rejected_phones (phone) VALUES (?)`);
      for (const p of snapshot.rejectedPhones) {
        insertPhone.run(p);
      }

      const insertProviderLog = conn.prepare(
        `INSERT INTO provider_logs (id, payload_json) VALUES (?, ?)`
      );
      for (const log of snapshot.providerLogs ?? []) {
        insertProviderLog.run(log.id, JSON.stringify(log));
      }

      const insertWalletTx = conn.prepare(
        `INSERT INTO wallet_transactions (id, payload_json) VALUES (?, ?)`
      );
      for (const tx of snapshot.walletTransactions ?? []) {
        insertWalletTx.run(tx.id, JSON.stringify(tx));
      }

      const upsertMeta = conn.prepare(
        `INSERT INTO meta_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      );
      upsertMeta.run('schema_initialized', '1');
      upsertMeta.run('counters_json', JSON.stringify(snapshot.counters));
      upsertMeta.run('default_system_buttons_json', JSON.stringify(snapshot.defaultSystemButtons));
      upsertMeta.run(
        'bot_buttons_cleared_intentionally',
        snapshot.botButtonsClearedIntentionally ? '1' : '0'
      );
      upsertMeta.run('last_saved_at', savedAt);

      conn.exec('COMMIT;');
    } catch (err) {
      try {
        conn.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }

    return savedAt;
  }

  loadCallbackRateLimits(nowMs = Date.now()): CallbackRateLimitEntry[] {
    if (!this.sqlite) return [];
    try {
      this.sqlite
        .prepare(`DELETE FROM callback_rate_limits WHERE window_reset_at <= ? AND blocked_until <= ?`)
        .run(nowMs, nowMs);
      return this.sqlite
        .prepare(
          `SELECT rate_key, count, window_reset_at, blocked_until, violations FROM callback_rate_limits`
        )
        .all() as unknown as CallbackRateLimitEntry[];
    } catch {
      return [];
    }
  }

  upsertCallbackRateLimit(entry: CallbackRateLimitEntry): void {
    if (!this.sqlite) return;
    try {
      this.sqlite
        .prepare(
          `INSERT INTO callback_rate_limits (rate_key, count, window_reset_at, blocked_until, violations)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(rate_key) DO UPDATE SET
             count = excluded.count,
             window_reset_at = excluded.window_reset_at,
             blocked_until = excluded.blocked_until,
             violations = excluded.violations`
        )
        .run(
          entry.rate_key,
          entry.count,
          entry.window_reset_at,
          entry.blocked_until,
          entry.violations
        );
    } catch {
      // Ignore transient write lock
    }
  }

  deleteCallbackRateLimitsByPrefix(prefix: string): void {
    if (!this.sqlite) return;
    try {
      this.sqlite
        .prepare(`DELETE FROM callback_rate_limits WHERE rate_key LIKE ?`)
        .run(`${prefix}%`);
    } catch {
      // Ignore cleanup errors
    }
  }

  clearAllCallbackRateLimits(): void {
    if (!this.sqlite) return;
    try {
      this.sqlite.exec(`DELETE FROM callback_rate_limits;`);
    } catch {
      // Ignore cleanup errors
    }
  }

  close(): void {
    if (this.sqlite) {
      try {
        this.sqlite.close();
      } catch {
        // Ignore close errors
      }
      this.sqlite = null;
    }
  }
}
