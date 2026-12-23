import type { CurrencyConfig } from '../shared/currencies';

export type { CurrencyConfig };

export type ServiceApiType = 'sms' | 'smm' | 'manual';

export interface UserRecord {
  telegram_id: number;
  account_id: number;
  username: string;
  first_name: string;
  balance: number;
  preferred_currency?: string | null;
  referred_by: number | null;
  is_banned: boolean;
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

export interface ServiceRecord {
  id: number;
  category_id: number;
  category_name?: string;
  category_icon?: string;
  category_is_active?: boolean;
  name: string;
  description: string;
  price: number;
  min_amount: number;
  max_amount: number;
  api_type: ServiceApiType;
  api_service_id: string | null;
  provider_name?: string | null;
  reply_message?: string | null;
  is_active: boolean;
}

export interface PaymentMethod {
  title: string;
  details: string;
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
  provider_cost?: number | null;
  activation_expires_at?: string | null;
  can_get_another_sms?: boolean | null;
  created_at: string;
}

export interface SmsReplacementPolicy {
  autoReplaceEnabled: boolean;
  autoReplaceTimeoutSec: number;
  maxFreeReplacements: number;
  unlimitedReplacements?: boolean;
  avoidDuplicateNumbers: boolean;
  queueEarlyCancelAutoRetry: boolean;
  instantSwapWithBackgroundCancel: boolean;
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

export type BotButtonTargetType =
  | 'submenu'
  | 'builtin'
  | 'service'
  | 'category'
  | 'provider'
  | 'url'
  | 'text';

export type BotButtonRowWidth = 'full' | 'half';
export type TelegramButtonStyle = 'success' | 'primary' | 'danger';
export type BotButtonStyle = 'default' | TelegramButtonStyle;

export type BotCommandActionType = 'builtin' | 'category' | 'service' | 'provider' | 'text';
export type BotCommandScope = 'public' | 'admin';

export interface BotCommandRecord {
  id: number;
  command: string;
  description: string;
  action_type: BotCommandActionType;
  action_value: string;
  reply_message?: string | null;
  scope: BotCommandScope;
  sort_order: number;
  is_active: boolean;
  is_system: boolean;
  created_at: string;
}

export interface BotFlowTestResult {
  ok: boolean;
  summary: string;
  checks: {
    startMenuHasButton: boolean;
    buttonOpensCategory: boolean;
    servicesFoundInButton: number;
    serviceOpensWithProvider: boolean;
    commandExecuted: boolean;
  };
  steps: Array<{
    stepName: string;
    ok: boolean;
    screenText: string;
    buttons: Array<Array<{ text: string; callback_data?: string; url?: string; style?: TelegramButtonStyle }>>;
  }>;
}

export interface BotMenuButtonRecord {
  id: number;
  label: string;
  target_type: BotButtonTargetType;
  target_value: string;
  reply_message?: string | null;
  parent_button_id?: number | null;
  row_width: BotButtonRowWidth;
  button_style?: BotButtonStyle;
  sort_order: number;
  is_active: boolean;
  is_system: boolean;
  created_at: string;
}

export type SmsOrderDefaultButtonKey =
  | 'check_code'
  | 'swap_number'
  | 'cancel_order'
  | 'copy_number'
  | 'back_home';

export type NavDefaultButtonKey = 'back_main' | 'back_categories' | 'admin_panel';

export interface DefaultSystemButtonItem<K extends string = string> {
  key: K;
  label: string;
  defaultLabel: string;
  description: string;
  is_active: boolean;
  button_style?: BotButtonStyle;
}

export interface DefaultSystemButtonsConfig {
  smsOrderButtons: DefaultSystemButtonItem<SmsOrderDefaultButtonKey>[];
  navButtons: DefaultSystemButtonItem<NavDefaultButtonKey>[];
}

export interface AdminAuthStatus {
  authenticated: boolean;
  adminClaimed: boolean;
  envPasscodeConfigured: boolean;
}

export interface BootstrapData {
  adminId: number;
  currentUser: UserRecord;
  isAdmin: boolean;
  adminAuth?: AdminAuthStatus;
  referralStats: { count: number; earnings: number };
  referralReward: number;
  users: UserRecord[];
  categories: CategoryRecord[];
  services: ServiceRecord[];
  paymentMethods: Record<string, PaymentMethod>;
  requiredChannels: RequiredChannelRecord[];
  settings: Record<string, string>;
  botButtons: BotMenuButtonRecord[];
  userOrders: OrderRecord[];
  userDeposits: DepositRecord[];
  userWalletTransactions?: WalletTransactionRecord[];
  currencies?: CurrencyConfig[];
  defaultCurrency?: CurrencyConfig;
  replacementPolicy?: SmsReplacementPolicy;
  bot: { configured: boolean; running: boolean; username: string };
  providers: { heroSmsConfigured: boolean; japConfigured: boolean };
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

export interface EnrichedProviderOrderRecord extends OrderRecord {
  resolved_provider_id: string;
  resolved_provider_name: string;
}

export interface DeferredCancelAuditRecord {
  id: number;
  order_id: number;
  user_id: number;
  provider_id: string;
  provider_name: string;
  activation_id: string;
  phone_number: string;
  reason: 'banned' | 'no_code' | 'manual';
  status: 'pending' | 'cancelled' | 'expired' | 'failed';
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  created_at: string;
}

export interface ProviderMaintenanceSummary {
  id: string;
  name: string;
  category: 'sms' | 'smm';
  configured: boolean;
  enabled: boolean;
  isPrimary: boolean;
  envVar: string;
  endpointHost: string;
  totalLogs: number;
  errorLogs: number;
  totalOrders: number;
  cancelledOrders: number;
  lastErrorAt: string | null;
  lastErrorMessage: string | null;
}

export interface AdminProviderLogsResponse {
  ok: boolean;
  logs: ProviderOrderLogRecord[];
  providerOrders: EnrichedProviderOrderRecord[];
  deferredCancels: DeferredCancelAuditRecord[];
  providerSummaries: ProviderMaintenanceSummary[];
}

export interface DailyPerformancePoint {
  date: string;
  label: string;
  fullDate: string;
  orders: number;
  revenue: number;
  cancelledOrders: number;
}

export interface ProviderDirectoryItem {
  id: string;
  name: string;
  category: 'sms' | 'smm';
  protocol: 'sms-activate-compat' | '5sim-rest' | 'smspool-rest' | 'vaksms-rest' | 'smm-v2';
  protocolLabel: string;
  endpointHost: string;
  website: string;
  envVar: string;
  supportsCatalogSwitch: boolean;
  summary: string;
  bestFor: string;
  highlights: string[];
  configured: boolean;
  enabled: boolean;
  isPrimary: boolean;
}

export interface AdminOverviewData {
  stats: {
    total_users: number;
    total_orders: number;
    orders_volume: number;
    approved_deposits: number;
    pending_deposits: number;
    deposits_volume: number;
  };
  dailyMetrics: DailyPerformancePoint[];
  deposits: DepositRecord[];
  orders: OrderRecord[];
  users: UserRecord[];
  categories: CategoryRecord[];
  services: ServiceRecord[];
  paymentMethods: Record<string, PaymentMethod>;
  channels: RequiredChannelRecord[];
  publicChannelId: string;
  settings: Record<string, string>;
  botButtons: BotMenuButtonRecord[];
  defaultSystemButtons?: DefaultSystemButtonsConfig;
  botCommands?: BotCommandRecord[];
  currencies?: CurrencyConfig[];
  defaultCurrency?: CurrencyConfig;
  broadcastLogs: BroadcastLogRecord[];
  bot: { configured: boolean; running: boolean; username: string };
  providers: { heroSmsConfigured: boolean; japConfigured: boolean };
  providerDirectory: ProviderDirectoryItem[];
  providerErrorCount?: number;
  walletTransactions?: WalletTransactionRecord[];
}

export interface AllowlistedSmsProvider {
  id: string;
  name: string;
  protocol: string;
  protocolLabel: string;
  endpointUrl: string;
  envVar: string;
  configured: boolean;
}

export interface SmsEndpointMappingRecord {
  id: string;
  buttonLabel: string;
  providerId: string;
  providerName: string;
  endpointUrl: string;
  protocol: string;
  country_id: string;
  countryName: string;
  service_id: string;
  serviceName: string;
  priceUsd: number;
  rowWidth: BotButtonRowWidth;
  commandCallback: string;
  isActive: boolean;
  createdAt: string;
}

export interface TelegrafStatusInfo {
  framework: 'telegraf';
  controllerClass: string;
  tokenConfigured: boolean;
  registeredCommands: string[];
  activeMappedButtons: number;
  inlineKeyboardPreview: Array<Array<{ text: string; callback_data: string }>>;
}

export interface SmsConfigDashboardResponse {
  ok: boolean;
  providers: AllowlistedSmsProvider[];
  mappings: SmsEndpointMappingRecord[];
  telegraf: TelegrafStatusInfo;
  replacementPolicy?: SmsReplacementPolicy;
  deferredCancels?: DeferredCancelRecord[];
}

export interface SmsPurchaseTestResult {
  ok: boolean;
  command: string;
  providerId: string;
  country_id: string;
  service_id: string;
  replyText: string;
  requestPreview?: {
    providerId: string;
    providerName: string;
    protocol: string;
    method: 'GET' | 'POST';
    endpointUrl: string;
    queryParams: Record<string, string>;
    bodyParams: Record<string, string>;
    country_id: string;
    service_id: string;
    apiKeyConfigured: boolean;
    envVar: string;
  };
  activationId?: string;
  phoneNumber?: string;
  error?: string;
}

export interface ProviderCatalogSummaryItem {
  providerId: string;
  providerName: string;
  category: 'sms' | 'smm';
  configured: boolean;
  publicCatalogAvailable: boolean;
  liveApi?: boolean;
  isFallbackPreview?: boolean;
  totalServices: number;
  ok: boolean;
  envVar: string;
  error?: string;
}

export interface AdminCatalogTestResult {
  ok: boolean;
  sandboxMode: boolean;
  providerLive: boolean;
  order?: OrderRecord;
  activationId?: string;
  phoneNumber?: string;
  externalOrderId?: string | null;
  estimatedCustomerCost?: number;
  message?: string;
  adminBalance: number;
}

