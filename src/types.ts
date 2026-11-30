export type ServiceApiType = 'sms' | 'smm' | 'manual';

export interface UserRecord {
  telegram_id: number;
  account_id: number;
  username: string;
  first_name: string;
  balance: number;
  referred_by: number | null;
  is_banned: boolean;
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
  receipt_note: string;
  receipt_file_id: string;
  status: 'pending' | 'approved' | 'rejected';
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
  channel_notified?: boolean;
  channel_notification_error?: string | null;
  channel_message?: string | null;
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

export interface BootstrapData {
  adminId: number;
  currentUser: UserRecord;
  isAdmin: boolean;
  referralStats: { count: number; earnings: number };
  referralReward: number;
  users: UserRecord[];
  categories: CategoryRecord[];
  services: ServiceRecord[];
  paymentMethods: Record<string, PaymentMethod>;
  requiredChannels: RequiredChannelRecord[];
  settings: Record<string, string>;
  userOrders: OrderRecord[];
  userDeposits: DepositRecord[];
  bot: { configured: boolean; running: boolean; username: string };
  providers: { heroSmsConfigured: boolean; japConfigured: boolean };
}

export interface DailyPerformancePoint {
  date: string;
  label: string;
  fullDate: string;
  orders: number;
  revenue: number;
  cancelledOrders: number;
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
  broadcastLogs: BroadcastLogRecord[];
  bot: { configured: boolean; running: boolean; username: string };
  providers: { heroSmsConfigured: boolean; japConfigured: boolean };
}
