import type {
  AdminAuthStatus,
  AdminCatalogTestResult,
  AdminOverviewData,
  AdminProviderLogsResponse,
  BootstrapData,
  BotButtonRowWidth,
  BotButtonStyle,
  BotButtonTargetType,
  BotCommandActionType,
  BotCommandRecord,
  BotCommandScope,
  BotFlowTestResult,
  BotMenuButtonRecord,
  CategoryRecord,
  CurrencyConfig,
  DefaultSystemButtonsConfig,
  DeferredCancelRecord,
  DepositRecord,
  OrderRecord,
  ProviderCatalogSummaryItem,
  ProviderDirectoryItem,
  ServiceApiType,
  ServiceRecord,
  SmsConfigDashboardResponse,
  SmsEndpointMappingRecord,
  SmsPurchaseTestResult,
  SmsReplacementPolicy,
  TelegrafStatusInfo,
  UserRecord,
  WalletTransactionRecord,
  WebhookAuditRecord,
} from './types';

// Stored strictly in memory for the current session (never localStorage/sessionStorage).
let adminBearerToken: string | null = null;
let onAdminAuthRequired: (() => void) | null = null;

export function setAdminSessionToken(token: string | null): void {
  adminBearerToken = token && token.trim() ? token.trim() : null;
}

export function getAdminSessionToken(): string | null {
  return adminBearerToken;
}

export function setAdminAuthRequiredHandler(handler: (() => void) | null): void {
  onAdminAuthRequired = handler;
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (adminBearerToken && !headers.Authorization) {
    headers.Authorization = `Bearer ${adminBearerToken}`;
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    requiresAdminAuth?: boolean;
  };
  if (!res.ok) {
    if (res.status === 401 && data.requiresAdminAuth) {
      adminBearerToken = null;
      onAdminAuthRequired?.();
    }
    throw new Error(data.error || 'حدث خطأ أثناء الاتصال بالسيرفر.');
  }
  return data;
}

export const api = {
  getAdminAuthStatus: () => request<AdminAuthStatus>('/api/admin/auth/status'),

  claimAdminPasscode: (passcode: string) =>
    request<{
      ok: boolean;
      token: string;
      expiresAt: string;
      authenticated: boolean;
      adminClaimed: boolean;
    }>('/api/admin/auth/claim', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    }),

  loginAdmin: (passcode: string) =>
    request<{
      ok: boolean;
      token: string;
      expiresAt: string;
      authenticated: boolean;
      adminClaimed: boolean;
    }>('/api/admin/auth/login', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    }),

  logoutAdmin: () =>
    request<{ ok: boolean; authenticated: boolean }>('/api/admin/auth/logout', {
      method: 'POST',
    }),

  changeAdminPasscode: async (newPasscode: string, currentPasscode?: string) => {
    const res = await request<{ ok: boolean; token?: string; expiresAt?: string }>(
      '/api/admin/auth/change-passcode',
      {
        method: 'POST',
        body: JSON.stringify({ newPasscode, currentPasscode }),
      }
    );
    if (res.token) {
      setAdminSessionToken(res.token);
    }
    return res;
  },

  exportBackup: async () => {
    const headers: Record<string, string> = {};
    if (adminBearerToken) {
      headers.Authorization = `Bearer ${adminBearerToken}`;
    }
    const res = await fetch('/api/admin/backup/export', { headers });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'فشل تصدير النسخة الاحتياطية.');
    }
    return await res.json();
  },

  importBackup: (backupData: any) =>
    request<{ ok: boolean; message: string; summary: any }>('/api/admin/backup/import', {
      method: 'POST',
      body: JSON.stringify(backupData),
    }),

  getBootstrap: (userId?: number) =>
    request<BootstrapData>(userId ? `/api/bootstrap?userId=${userId}` : '/api/bootstrap'),

  registerUser: (payload: { firstName: string; username?: string; referrerId?: number }) =>
    request<{ user: UserRecord }>('/api/users/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  setUserCurrency: (userId: number, currencyCode: string) =>
    request<{ ok: boolean; user: UserRecord; currency: CurrencyConfig }>('/api/users/currency', {
      method: 'POST',
      body: JSON.stringify({ userId, currencyCode }),
    }),

  createOrder: (payload: {
    userId: number;
    serviceId: number;
    targetLink?: string;
    quantity?: number;
  }) =>
    request<{ order: OrderRecord; providerLive?: boolean; remainingBalance: number }>('/api/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  checkSmsCode: (orderId: number, userId?: number) =>
    request<{ status: string; code?: string; simulated?: boolean; message?: string; order: OrderRecord }>(
      `/api/orders/${orderId}/check-sms`,
      {
        method: 'POST',
        ...(userId !== undefined ? { body: JSON.stringify({ userId }) } : {}),
      }
    ),

  cancelSmsOrder: (orderId: number, userId?: number) =>
    request<{
      status?: 'cancelled' | 'code_already_arrived';
      code?: string;
      order: OrderRecord;
      refundedAmount: number;
      newBalance: number;
      providerCancelQueued?: boolean;
      deferredCancelJobId?: number;
    }>(`/api/orders/${orderId}/cancel-sms`, {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }),

  replaceSmsOrder: (
    orderId: number,
    opts?: { reason?: 'banned' | 'no_code' | 'manual'; queueIfEarlyCancel?: boolean; userId?: number }
  ) =>
    request<{
      status:
        | 'replaced'
        | 'queued_for_auto_replace'
        | 'code_already_arrived'
        | 'cancelled_and_refunded';
      order?: OrderRecord;
      providerName?: string;
      oldPhone?: string | null;
      newPhone?: string;
      newActivationId?: string;
      code?: string;
      refundedAmount?: number;
      newBalance?: number;
      retryAfterSeconds?: number;
      replaceCount?: number;
      maxFreeReplacements?: number;
      unlimitedReplacements?: boolean;
      backgroundCancelQueued?: boolean;
      deferredCancelJobId?: number;
      stackedLimitReached?: boolean;
      pendingBackgroundCount?: number;
      maxStackedSwaps?: number;
      error?: string;
    }>(`/api/orders/${orderId}/replace-sms`, {
      method: 'POST',
      body: JSON.stringify({
        reason: opts?.reason ?? 'banned',
        queueIfEarlyCancel: opts?.queueIfEarlyCancel !== false,
        userId: opts?.userId,
      }),
    }),

  createDeposit: (payload: {
    userId: number;
    methodKey: string;
    amount: number;
    receiptNote: string;
    currencyCode?: string;
  }) =>
    request<{ deposit: { id: number; amount: number; currency_code?: string; original_amount?: number; currency_symbol?: string } }>('/api/deposits', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Admin APIs
  getAdminOverview: () => request<AdminOverviewData>('/api/admin/overview'),

  getWebhookAuditLogs: () =>
    request<{
      ok: boolean;
      webhookLogs: WebhookAuditRecord[];
      secretConfigured: boolean;
      configuredSecretMasked: string;
    }>('/api/admin/webhook-logs'),

  clearWebhookAuditLogs: () =>
    request<{ ok: boolean }>('/api/admin/webhook-logs/clear', { method: 'POST' }),

  getProviderLogs: (params?: {
    providerId?: string;
    status?: 'all' | 'error' | 'success';
    action?: string;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.providerId) qs.set('providerId', params.providerId);
    if (params?.status) qs.set('status', params.status);
    if (params?.action) qs.set('action', params.action);
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<AdminProviderLogsResponse>(`/api/admin/provider-logs${suffix}`);
  },

  clearProviderLogs: (providerId?: string) =>
    request<{ ok: boolean; removed: number }>('/api/admin/provider-logs/clear', {
      method: 'POST',
      body: JSON.stringify({ providerId: providerId ?? 'all' }),
    }),

  getFinancialLedger: () =>
    request<{
      ok: boolean;
      transactions: WalletTransactionRecord[];
      deposits: DepositRecord[];
      stats: {
        total_users: number;
        total_orders: number;
        orders_volume: number;
        approved_deposits: number;
        pending_deposits: number;
        deposits_volume: number;
      };
    }>('/api/admin/financial-ledger'),

  approveDeposit: (id: number) =>
    request<{ deposit: DepositRecord }>(`/api/admin/deposits/${id}/approve`, { method: 'POST' }),

  rejectDeposit: (id: number, reason?: string) =>
    request<{ deposit: DepositRecord }>(`/api/admin/deposits/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason?.trim() || undefined }),
    }),

  fetchDepositReceiptBlobUrl: async (id: number): Promise<string> => {
    const headers: Record<string, string> = {};
    if (adminBearerToken) {
      headers.Authorization = `Bearer ${adminBearerToken}`;
    }
    const res = await fetch(`/api/admin/deposits/${id}/receipt`, {
      headers,
      credentials: 'include',
    });
    if (!res.ok) {
      let msg = 'تعذر تحميل صورة الإيصال.';
      try {
        const err = (await res.json()) as { error?: string };
        if (err?.error) msg = err.error;
      } catch {
        // Keep default Arabic error
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },

  addCategory: (name: string, icon: string, description?: string) =>
    request('/api/admin/categories', {
      method: 'POST',
      body: JSON.stringify({ name, icon, description }),
    }),

  updateCategory: (
    id: number,
    payload: { name?: string; icon?: string; description?: string; is_active?: boolean }
  ) =>
    request(`/api/admin/categories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  toggleCategoryVisibility: (id: number) =>
    request(`/api/admin/categories/${id}/toggle`, { method: 'POST' }),

  deleteCategory: (id: number) =>
    request(`/api/admin/categories/${id}`, { method: 'DELETE' }),

  addService: (payload: {
    categoryId: number;
    name: string;
    description: string;
    price: number;
    minAmount: number;
    maxAmount: number;
    apiType: ServiceApiType;
    providerName?: string | null;
    apiServiceId?: string | null;
    reply_message?: string | null;
  }) =>
    request<{ service: ServiceRecord }>('/api/admin/services', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateService: (
    id: number,
    payload: {
      category_id?: number;
      name?: string;
      description?: string;
      price?: number;
      is_active?: boolean;
      api_type?: ServiceApiType;
      provider_name?: string | null;
      api_service_id?: string | null;
      reply_message?: string | null;
    }
  ) =>
    request(`/api/admin/services/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  toggleServiceVisibility: (id: number) =>
    request(`/api/admin/services/${id}/toggle`, { method: 'POST' }),

  updateServicePrice: (id: number, price: number) =>
    request(`/api/admin/services/${id}/price`, {
      method: 'PATCH',
      body: JSON.stringify({ price }),
    }),

  deleteService: (id: number) =>
    request(`/api/admin/services/${id}`, { method: 'DELETE' }),

  createBotButton: (payload: {
    label: string;
    target_type: BotButtonTargetType;
    target_value: string;
    reply_message?: string | null;
    parent_button_id?: number | null;
    row_width: BotButtonRowWidth;
    button_style?: BotButtonStyle;
    is_active?: boolean;
  }) =>
    request<{ button: BotMenuButtonRecord; botButtons: BotMenuButtonRecord[] }>(
      '/api/admin/bot-buttons',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  createBotButtonsBatch: (
    buttons: Array<{
      label: string;
      target_type: BotButtonTargetType;
      target_value: string;
      reply_message?: string | null;
      parent_button_id?: number | null;
      row_width: BotButtonRowWidth;
      button_style?: BotButtonStyle;
      is_active?: boolean;
    }>,
    parentButtonId?: number | null
  ) =>
    request<{
      ok: boolean;
      addedCount: number;
      skippedCount: number;
      botButtons: BotMenuButtonRecord[];
    }>('/api/admin/bot-buttons/batch', {
      method: 'POST',
      body: JSON.stringify({
        buttons,
        ...(parentButtonId !== undefined ? { parent_button_id: parentButtonId } : {}),
      }),
    }),

  updateBotButton: (
    id: number,
    payload: {
      label?: string;
      target_type?: BotButtonTargetType;
      target_value?: string;
      reply_message?: string | null;
      parent_button_id?: number | null;
      row_width?: BotButtonRowWidth;
      button_style?: BotButtonStyle;
      is_active?: boolean;
    }
  ) =>
    request<{ button: BotMenuButtonRecord; botButtons: BotMenuButtonRecord[] }>(
      `/api/admin/bot-buttons/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  toggleBotButtonVisibility: (id: number) =>
    request<{ button: BotMenuButtonRecord; botButtons: BotMenuButtonRecord[] }>(
      `/api/admin/bot-buttons/${id}/toggle`,
      { method: 'POST' }
    ),

  moveBotButton: (id: number, direction: 'up' | 'down') =>
    request<{ botButtons: BotMenuButtonRecord[] }>(
      `/api/admin/bot-buttons/${id}/move`,
      {
        method: 'POST',
        body: JSON.stringify({ direction }),
      }
    ),

  deleteBotButton: (id: number) =>
    request<{ ok: boolean; botButtons: BotMenuButtonRecord[] }>(
      `/api/admin/bot-buttons/${id}`,
      { method: 'DELETE' }
    ),

  clearAllBotButtons: () =>
    request<{ ok: boolean; deletedCount: number; botButtons: BotMenuButtonRecord[] }>(
      '/api/admin/bot-buttons/clear-all',
      { method: 'POST' }
    ),

  resetDefaultBotButtons: () =>
    request<{ ok: boolean; botButtons: BotMenuButtonRecord[]; settings?: Record<string, string> }>(
      '/api/admin/bot-buttons/reset-defaults',
      { method: 'POST' }
    ),

  bulkToggleDefaultMainButtons: (is_active: boolean) =>
    request<{ ok: boolean; botButtons: BotMenuButtonRecord[]; settings: Record<string, string> }>(
      '/api/admin/bot-buttons/bulk-default',
      {
        method: 'POST',
        body: JSON.stringify({ is_active }),
      }
    ),

  bulkToggleAllBotButtons: (is_active: boolean) =>
    request<{ ok: boolean; botButtons: BotMenuButtonRecord[]; settings: Record<string, string> }>(
      '/api/admin/bot-buttons/bulk-toggle',
      {
        method: 'POST',
        body: JSON.stringify({ is_active }),
      }
    ),

  updateDefaultSystemButton: (payload: {
    group: 'sms_order' | 'nav';
    key: string;
    label?: string;
    is_active?: boolean;
    button_style?: BotButtonStyle;
  }) =>
    request<{ ok: boolean; defaultSystemButtons: DefaultSystemButtonsConfig }>(
      '/api/admin/default-buttons/system',
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  resetAllDefaultButtons: () =>
    request<{
      ok: boolean;
      botButtons: BotMenuButtonRecord[];
      defaultSystemButtons: DefaultSystemButtonsConfig;
      settings: Record<string, string>;
    }>('/api/admin/default-buttons/reset-all', { method: 'POST' }),

  cleanupBotButtons: () =>
    request<{
      ok: boolean;
      removedDuplicates: number;
      removedOrphans: number;
      botButtons: BotMenuButtonRecord[];
    }>('/api/admin/bot-buttons/cleanup', { method: 'POST' }),

  linkServicesToSubmenu: (
    parentButtonId: number,
    payload: {
      serviceIds: number[];
      rowWidth?: BotButtonRowWidth;
      activateHiddenTargets?: boolean;
      replyMessage?: string | null;
    }
  ) =>
    request<{
      ok: boolean;
      addedButtons: BotMenuButtonRecord[];
      addedCount: number;
      skippedServiceIds: number[];
      activatedServiceIds: number[];
      botButtons: BotMenuButtonRecord[];
      services: ServiceRecord[];
      categories: CategoryRecord[];
    }>(`/api/admin/bot-buttons/${parentButtonId}/link-services`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveDatabaseState: () =>
    request<{
      ok: boolean;
      savedAt: string;
      persistent: boolean;
      counts: {
        categories: number;
        services: number;
        activeServices: number;
        botButtons: number;
        rootButtons: number;
        submenus: number;
        childButtons: number;
        linkedServiceButtons: number;
        botCommands: number;
        users: number;
        orders: number;
      };
    }>('/api/admin/database/save', { method: 'POST' }),

  // Core & Custom Telegram Bot Slash Commands
  getBotCommands: () =>
    request<{ botCommands: BotCommandRecord[] }>('/api/admin/bot-commands'),

  createBotCommand: (payload: {
    command: string;
    description: string;
    action_type: BotCommandActionType;
    action_value: string;
    reply_message?: string | null;
    scope?: BotCommandScope;
    is_active?: boolean;
  }) =>
    request<{ command: BotCommandRecord; botCommands: BotCommandRecord[] }>(
      '/api/admin/bot-commands',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  updateBotCommand: (
    id: number,
    payload: Partial<{
      command: string;
      description: string;
      action_type: BotCommandActionType;
      action_value: string;
      reply_message: string | null;
      scope: BotCommandScope;
      is_active: boolean;
    }>
  ) =>
    request<{ command: BotCommandRecord; botCommands: BotCommandRecord[] }>(
      `/api/admin/bot-commands/${id}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  toggleBotCommandActive: (id: number) =>
    request<{ command: BotCommandRecord; botCommands: BotCommandRecord[] }>(
      `/api/admin/bot-commands/${id}/toggle`,
      { method: 'POST' }
    ),

  moveBotCommand: (id: number, direction: 'up' | 'down') =>
    request<{ botCommands: BotCommandRecord[] }>(`/api/admin/bot-commands/${id}/move`, {
      method: 'POST',
      body: JSON.stringify({ direction }),
    }),

  deleteBotCommand: (id: number) =>
    request<{ ok: boolean; botCommands: BotCommandRecord[] }>(
      `/api/admin/bot-commands/${id}`,
      { method: 'DELETE' }
    ),

  syncBotCommandsWithTelegram: () =>
    request<{
      ok: boolean;
      syncedToTelegram: boolean;
      payload: { commands: Array<{ command: string; description: string }> };
      error?: string;
    }>('/api/admin/bot-commands/sync-telegram', { method: 'POST' }),

  resetDefaultBotCommands: () =>
    request<{ ok: boolean; botCommands: BotCommandRecord[] }>(
      '/api/admin/bot-commands/reset-defaults',
      { method: 'POST' }
    ),

  createWizardSectionButton: (payload: {
    label: string;
    icon?: string;
    description?: string;
    rowWidth?: BotButtonRowWidth;
    replyMessage?: string | null;
    existingCategoryId?: number;
  }) =>
    request<{
      ok: boolean;
      category: CategoryRecord;
      button: BotMenuButtonRecord;
      categories: CategoryRecord[];
      botButtons: BotMenuButtonRecord[];
    }>('/api/admin/wizard/create-section-button', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testWizardBotFlow: (payload: {
    categoryId?: number;
    serviceId?: number;
    commandText?: string;
  }) =>
    request<BotFlowTestResult>('/api/admin/wizard/test-bot-flow', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePaymentMethod: (key: string, details: string, title?: string) =>
    request(`/api/admin/payment-methods/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ details, title }),
    }),

  updateSettings: (updates: Record<string, string>) =>
    request('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(updates),
    }),

  getStarsDiagnostics: () =>
    request<{
      activeSupplier: 'krab' | 'gramix' | 'manual';
      preferredSupplier: 'auto' | 'krab' | 'gramix' | 'manual';
      bot: { tokenConfigured: boolean; adminIdConfigured: boolean };
      krab: {
        configured: boolean;
        testMode: boolean;
        keyValid?: boolean;
        autoFulfill: boolean;
        balance: { balance: number; currency: string } | null;
        quote50?: { price: number; currency: string } | null;
        error: string | null;
      };
      gramix: {
        configured: boolean;
        autoFulfill: boolean;
        paymentCurrency: string;
        balance: { usdt: string; gram: string } | null;
        error: string | null;
      };
      xtrTopup: {
        enabled: boolean;
        usdPerStar: number;
        preview100: number;
        preview1000: number;
      };
      packages: Array<{
        id: number;
        name: string;
        stars: number | null;
        priceUsd: number;
        isActive: boolean;
      }>;
      recentOrders: Array<{
        id: number;
        targetLink: string;
        serviceName: string;
        cost: number;
        status: string;
        providerId: string | null;
        providerName: string | null;
        externalOrderId: string | null;
        createdAt: string;
      }>;
    }>('/api/admin/stars/diagnostics'),

  checkStarsRecipient: (payload: { username: string; stars?: number }) =>
    request<{
      ok: boolean;
      syntaxValid?: boolean;
      normalizedUsername?: string;
      display?: string;
      liveChecked?: boolean;
      accountValid?: boolean | null;
      accountName?: string | null;
      wholesalePrice?: number | null;
      wholesaleCurrency?: string | null;
      storePrice?: number | null;
      estimatedProfit?: number | null;
      note?: string;
      error?: string | null;
    }>('/api/admin/stars/check-recipient', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runStarsTestOrder: (payload: {
    username: string;
    stars: number;
    supplier: 'krab' | 'gramix';
    confirmLiveSpend?: boolean;
  }) =>
    request<{
      ok: boolean;
      supplier?: 'krab' | 'gramix';
      testMode?: boolean;
      latencyMs?: number;
      orderId?: string;
      status?: 'completed' | 'processing' | 'failed';
      rawStatus?: string;
      price?: number | string | null;
      requiresConfirmation?: boolean;
      error?: string;
    }>('/api/admin/stars/test-order', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  checkStarsExternalOrderStatus: (payload: { orderId: string; supplier: 'krab' | 'gramix' }) =>
    request<{
      ok: boolean;
      orderId?: string;
      status?: 'completed' | 'processing' | 'failed';
      rawStatus?: string;
      error?: string;
    }>('/api/admin/stars/check-order-status', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  previewStarsBotResponses: (payload: {
    scenario: 'stars_menu' | 'stars_confirm' | 'stars_delivered' | 'stars_failed' | 'xtr_invoice' | 'xtr_paid';
    username?: string;
    stars?: number;
    sendToAdminTelegram?: boolean;
  }) =>
    request<{
      ok: boolean;
      scenario: string;
      customer: {
        text: string;
        buttons: Array<Array<{ text: string; style: 'primary' | 'success' | 'danger' }>>;
      };
      admin: {
        text: string;
        buttons: Array<Array<{ text: string; style: 'primary' | 'success' | 'danger' }>>;
      };
      sentToTelegram: boolean;
      sendError: string | null;
    }>('/api/admin/stars/preview-bot-responses', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getCurrencies: () =>
    request<{ ok: boolean; currencies: CurrencyConfig[]; defaultCurrency: CurrencyConfig }>(
      '/api/admin/currencies'
    ),

  upsertCurrency: (payload: Partial<CurrencyConfig> & { code: string; name: string; symbol: string; ratePerUsd: number }) =>
    request<{
      ok: boolean;
      currency: CurrencyConfig;
      currencies: CurrencyConfig[];
      defaultCurrency: CurrencyConfig;
    }>('/api/admin/currencies', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCurrency: (code: string, payload: Partial<CurrencyConfig>) =>
    request<{
      ok: boolean;
      currency: CurrencyConfig;
      currencies: CurrencyConfig[];
      defaultCurrency: CurrencyConfig;
    }>(`/api/admin/currencies/${encodeURIComponent(code)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteCurrency: (code: string) =>
    request<{
      ok: boolean;
      currencies: CurrencyConfig[];
      defaultCurrency: CurrencyConfig;
    }>(`/api/admin/currencies/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    }),

  resetCurrencies: () =>
    request<{
      ok: boolean;
      currencies: CurrencyConfig[];
      defaultCurrency: CurrencyConfig;
    }>('/api/admin/currencies/reset', {
      method: 'POST',
    }),

  updateUserBalance: (identifier: number, amount: number) =>
    request<{ user: UserRecord }>(`/api/admin/users/${identifier}/balance`, {
      method: 'POST',
      body: JSON.stringify({ amount }),
    }),

  toggleUserBan: (identifier: number) =>
    request<{ user: UserRecord }>(`/api/admin/users/${identifier}/toggle-ban`, {
      method: 'POST',
    }),

  addChannel: (channelId: string, title: string, inviteLink: string) =>
    request('/api/admin/channels', {
      method: 'POST',
      body: JSON.stringify({ channelId, title, inviteLink }),
    }),

  deleteChannel: (id: number) =>
    request(`/api/admin/channels/${id}`, { method: 'DELETE' }),

  sendBroadcast: (message: string) =>
    request<{ delivery: { sent: number; failed: number } }>('/api/admin/broadcast', {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),

  sendTestChannelTemplate: (payload: {
    channelId?: string;
    template?: string;
    orderButtonEnabled?: boolean;
    orderButtonLabel?: string;
    botButtonEnabled?: boolean;
    botButtonLabel?: string;
    buttonLayout?: 'row' | 'stacked';
    serviceId?: number;
    serviceName?: string;
    priceUsd?: number;
    quantity?: number;
    status?: 'pending' | 'processing' | 'completed' | 'cancelled';
  }) =>
    request<{
      sent: boolean;
      channelId: string;
      message: string;
      keyboard: Array<Array<{ text: string; url?: string }>>;
      error?: string;
    }>('/api/admin/channel-template/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  checkHeroSmsBalance: () =>
    request<{ ok: boolean; balance?: number; error?: string }>('/api/admin/providers/herosms/balance', {
      method: 'POST',
    }),

  checkJapBalance: () =>
    request<{ ok: boolean; balance?: number; error?: string }>('/api/admin/providers/jap/balance', {
      method: 'POST',
    }),

  getHeroSmsApps: (q = '', refresh = false) => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (refresh) params.set('refresh', '1');
    const qs = params.toString();
    return request<{
      ok: boolean;
      configured: boolean;
      total: number;
      filteredTotal: number;
      countriesCount: number;
      marginPercent: number;
      apps: Array<{ code: string; name: string; arabicName: string }>;
      error?: string;
    }>(`/api/providers/herosms/apps${qs ? `?${qs}` : ''}`);
  },

  getHeroSmsCountries: (serviceCode: string, refresh = false) => {
    const params = new URLSearchParams({ service: serviceCode });
    if (refresh) params.set('refresh', '1');
    return request<{
      ok: boolean;
      serviceCode: string;
      marginPercent: number;
      countries: Array<{
        countryId: string;
        countryName: string;
        arabicCountryName: string;
        cost: number;
        sellPrice: number;
        count: number;
      }>;
      error?: string;
    }>(`/api/providers/herosms/countries?${params.toString()}`);
  },

  createHeroSmsDirectOrder: (payload: {
    userId: number;
    serviceCode: string;
    serviceName: string;
    countryId: string;
    countryName: string;
    expectedPrice: number;
  }) =>
    request<{ order: OrderRecord; providerLive: boolean; remainingBalance: number }>(
      '/api/providers/herosms/order',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getJapServices: (opts: { category?: string; q?: string; page?: number; limit?: number; refresh?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (opts.category && opts.category !== 'all') params.set('category', opts.category);
    if (opts.q?.trim()) params.set('q', opts.q.trim());
    if (opts.page) params.set('page', String(opts.page));
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.refresh) params.set('refresh', '1');
    const qs = params.toString();
    return request<{
      ok: boolean;
      configured: boolean;
      total: number;
      filteredTotal: number;
      page: number;
      limit: number;
      totalPages: number;
      categories: string[];
      marginPercent: number;
      services: Array<{
        service: string;
        name: string;
        type: string;
        category: string;
        rate: number;
        sellRate: number;
        min: number;
        max: number;
        refill: boolean;
        cancel: boolean;
      }>;
      error?: string;
    }>(`/api/providers/jap/services${qs ? `?${qs}` : ''}`);
  },

  createJapDirectOrder: (payload: {
    userId: number;
    serviceId: string;
    targetLink: string;
    quantity: number;
  }) =>
    request<{ order: OrderRecord; externalOrderId: string; remainingBalance: number }>(
      '/api/providers/jap/order',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  checkSmmOrderStatus: (orderId: number, userId?: number) =>
    request<{
      ok: boolean;
      status?: string;
      charge?: string;
      startCount?: string;
      remains?: string;
      delivered?: number | null;
      remainsCount?: number | null;
      progressPct?: number;
      currentCount?: number | null;
      statusLabelAr?: string;
      order: OrderRecord;
    }>(`/api/orders/${orderId}/check-smm`, {
      method: 'POST',
      ...(userId !== undefined ? { body: JSON.stringify({ userId }) } : {}),
    }),

  checkActiveSmmOrders: () =>
    request<{
      ok: boolean;
      checkedCount: number;
      updatedCount: number;
      failedCount: number;
    }>('/api/admin/orders/check-smm-active', { method: 'POST' }),

  syncProviders: (profitMargin?: number) =>
    request<{
      ok: boolean;
      profitMargin: number;
      heroSms: { ok: boolean; appsCount: number; countriesCount: number; error?: string };
      jap: { ok: boolean; servicesCount: number; categoriesCount: number; error?: string };
    }>('/api/admin/providers/sync', {
      method: 'POST',
      body: JSON.stringify(profitMargin !== undefined ? { profitMargin } : {}),
    }),

  checkProviderBalance: (providerId: string) =>
    request<{
      ok: boolean;
      providerId: string;
      providerName?: string;
      balance?: number;
      currency?: string;
      error?: string;
    }>(`/api/admin/providers/${encodeURIComponent(providerId)}/balance`, {
      method: 'POST',
    }),

  activatePrimaryProvider: (providerId: string) =>
    request<{
      ok: boolean;
      provider: ProviderDirectoryItem;
      providerDirectory: ProviderDirectoryItem[];
    }>(`/api/admin/providers/${encodeURIComponent(providerId)}/activate`, {
      method: 'POST',
    }),

  toggleProviderEnabled: (providerId: string) =>
    request<{
      ok: boolean;
      provider: ProviderDirectoryItem;
      providerDirectory: ProviderDirectoryItem[];
    }>(`/api/admin/providers/${encodeURIComponent(providerId)}/toggle`, {
      method: 'POST',
    }),

  getProvidersCatalogSummary: (refresh = false) =>
    request<{
      ok: boolean;
      totalLiveServices: number;
      providers: ProviderCatalogSummaryItem[];
    }>(`/api/providers/catalog-summary${refresh ? '?refresh=1' : ''}`),

  getAllProvidersCatalog: (
    opts: {
      providerId?: string;
      type?: 'all' | 'sms' | 'smm';
      imported?: 'all' | 'imported' | 'not_imported';
      category?: string;
      q?: string;
      page?: number;
      limit?: number;
      refresh?: boolean;
    } = {}
  ) => {
    const params = new URLSearchParams();
    if (opts.providerId && opts.providerId !== 'all') params.set('provider', opts.providerId);
    if (opts.type && opts.type !== 'all') params.set('type', opts.type);
    if (opts.imported && opts.imported !== 'all') params.set('imported', opts.imported);
    if (opts.category && opts.category !== 'all') params.set('category', opts.category);
    if (opts.q?.trim()) params.set('q', opts.q.trim());
    if (opts.page) params.set('page', String(opts.page));
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.refresh) params.set('refresh', '1');
    const qs = params.toString();
    return request<{
      ok: boolean;
      items: Array<{
        id: string;
        providerId: string;
        providerName: string;
        categoryType: 'sms' | 'smm';
        name: string;
        englishName?: string;
        category: string;
        basePrice: number;
        sellPrice: number;
        currency: string;
        quantityAvailable?: number;
        min?: number;
        max?: number;
        refill?: boolean;
        cancel?: boolean;
        imported?: boolean;
        liveApi?: boolean;
        isFallbackPreview?: boolean;
      }>;
      categories: string[];
      total: number;
      filteredTotal: number;
      importedTotal: number;
      smsTotal: number;
      smmTotal: number;
      page: number;
      limit: number;
      totalPages: number;
      providers: ProviderCatalogSummaryItem[];
    }>(`/api/providers/catalog-all${qs ? `?${qs}` : ''}`);
  },

  getProviderCatalog: (
    providerId: string,
    opts: { category?: string; q?: string; page?: number; limit?: number; refresh?: boolean } = {}
  ) => {
    const params = new URLSearchParams();
    if (opts.category && opts.category !== 'all') params.set('category', opts.category);
    if (opts.q?.trim()) params.set('q', opts.q.trim());
    if (opts.page) params.set('page', String(opts.page));
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.refresh) params.set('refresh', '1');
    const qs = params.toString();
    return request<{
      ok: boolean;
      providerId: string;
      providerName: string;
      categoryType: 'sms' | 'smm';
      configured: boolean;
      publicCatalogAvailable: boolean;
      liveApi?: boolean;
      isFallbackPreview?: boolean;
      envVar: string;
      marginPercent: number;
      error?: string;
      items: Array<{
        id: string;
        providerId: string;
        providerName: string;
        categoryType: 'sms' | 'smm';
        name: string;
        englishName?: string;
        category: string;
        basePrice: number;
        sellPrice: number;
        currency: string;
        quantityAvailable?: number;
        min?: number;
        max?: number;
        refill?: boolean;
        cancel?: boolean;
        imported?: boolean;
        liveApi?: boolean;
        isFallbackPreview?: boolean;
      }>;
      categories: string[];
      total: number;
      filteredTotal: number;
      page: number;
      limit: number;
      totalPages: number;
    }>(`/api/providers/catalog/${encodeURIComponent(providerId)}${qs ? `?${qs}` : ''}`);
  },

  getProviderCatalogCountries: (
    providerId: string,
    serviceId: string,
    refresh = false,
    includeHidden = false
  ) => {
    const params = new URLSearchParams({ service: serviceId });
    if (refresh) params.set('refresh', '1');
    if (includeHidden) params.set('includeHidden', '1');
    return request<{
      ok: boolean;
      providerId: string;
      serviceId: string;
      isFallbackPreview?: boolean;
      totalUnfilteredCount?: number;
      countryRule?: {
        mode: 'exclude' | 'only_allowed';
        allowedIds: string[];
        blockedIds: string[];
      };
      countries: Array<{
        countryId: string;
        countryName: string;
        operator?: string;
        cost: number;
        sellPrice: number;
        count: number;
        currency: string;
        importedServiceId?: number | null;
        hiddenForUsers?: boolean;
        inAllowedList?: boolean;
        inBlockedList?: boolean;
      }>;
      error?: string;
    }>(`/api/providers/catalog/${encodeURIComponent(providerId)}/countries?${params.toString()}`);
  },

  updateProviderCountryRule: (
    providerId: string,
    payload: {
      serviceId: string;
      action: 'set_mode' | 'allow' | 'allow_only_this' | 'remove' | 'restore' | 'reset';
      countryId?: string;
      mode?: 'exclude' | 'only_allowed';
    }
  ) =>
    request<{
      ok: boolean;
      providerId: string;
      serviceId: string;
      countryRule: {
        mode: 'exclude' | 'only_allowed';
        allowedIds: string[];
        blockedIds: string[];
      };
    }>(`/api/admin/providers/catalog/${encodeURIComponent(providerId)}/country-rules`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  importProviderCountryService: (
    providerId: string,
    payload: {
      serviceId: string;
      serviceName: string;
      countryId: string;
      countryName: string;
      price: number;
      customName?: string;
      categoryId?: number;
      replyMessage?: string | null;
      addToMainMenu?: boolean;
      buttonLabel?: string;
      buttonRowWidth?: BotButtonRowWidth;
    }
  ) =>
    request<{
      ok: boolean;
      serviceId?: number;
      categoryId?: number;
      botButtonId?: number;
      alreadyExists?: boolean;
      botButtons?: BotMenuButtonRecord[];
    }>(`/api/admin/providers/catalog/${encodeURIComponent(providerId)}/import-country`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  removeProviderCountryService: (providerId: string, serviceId: string, countryId: string) => {
    const params = new URLSearchParams({ serviceId, countryId });
    return request<{ ok: boolean; removedServiceId?: number }>(
      `/api/admin/providers/catalog/${encodeURIComponent(providerId)}/import-country?${params.toString()}`,
      { method: 'DELETE' }
    );
  },

  createProviderCatalogOrder: (
    providerId: string,
    payload: {
      userId: number;
      serviceId: string;
      serviceName: string;
      countryId?: string;
      countryName?: string;
      targetLink?: string;
      quantity?: number;
      unitPrice: number;
    }
  ) =>
    request<{ order: OrderRecord; externalOrderId?: string | null; remainingBalance: number }>(
      `/api/providers/catalog/${encodeURIComponent(providerId)}/order`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  importProviderCatalogServices: (
    providerId: string,
    payload: {
      items?: Array<{
        id: string;
        name: string;
        category?: string;
        price: number;
        min?: number;
        max?: number;
        replyMessage?: string | null;
      }>;
      importTopCount?: number;
      categoryId?: number;
      customName?: string;
      replyMessage?: string | null;
      addToMainMenu?: boolean;
      buttonLabel?: string;
      buttonRowWidth?: BotButtonRowWidth;
    }
  ) =>
    request<{
      ok: boolean;
      addedCount: number;
      skippedCount: number;
      categoryId?: number;
      addedServiceIds?: number[];
      addedButtons?: number;
      botButtons?: BotMenuButtonRecord[];
    }>(`/api/admin/providers/catalog/${encodeURIComponent(providerId)}/import`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runAdminCatalogTestService: (payload: {
    providerId: string;
    serviceId: string;
    serviceName: string;
    categoryType: 'sms' | 'smm';
    countryId?: string;
    countryName?: string;
    targetLink?: string;
    quantity?: number;
    unitPrice?: number;
    sandboxMode?: boolean;
  }) =>
    request<AdminCatalogTestResult>('/api/admin/catalog/test-service', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runAdminCatalogTestAction: (
    orderId: number,
    action: 'check' | 'swap' | 'cancel' | 'check_smm'
  ) =>
    request<{
      ok: boolean;
      status?: string;
      code?: string;
      simulated?: boolean;
      oldPhone?: string | null;
      newPhone?: string;
      newActivationId?: string;
      refundedAmount?: number;
      newBalance?: number;
      remains?: string;
      startCount?: string;
      order?: OrderRecord;
      error?: string;
    }>(`/api/admin/catalog/test-service/${orderId}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  // Telegraf & SMS Endpoint Mapping Configuration APIs
  getSmsConfigDashboard: () => request<SmsConfigDashboardResponse>('/api/sms-config/mappings'),

  createSmsEndpointMapping: (payload: {
    buttonLabel: string;
    providerId: string;
    endpointUrl?: string;
    country_id: string;
    countryName?: string;
    service_id: string;
    serviceName?: string;
    priceUsd: number;
    rowWidth: BotButtonRowWidth;
    syncToBotCatalog?: boolean;
  }) =>
    request<{
      ok: boolean;
      mapping: SmsEndpointMappingRecord;
      syncedServiceId: number | null;
      mappings: SmsEndpointMappingRecord[];
      telegraf: TelegrafStatusInfo;
    }>('/api/sms-config/mappings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSmsEndpointMapping: (
    id: string,
    payload: Partial<{
      buttonLabel: string;
      providerId: string;
      endpointUrl: string;
      country_id: string;
      countryName: string;
      service_id: string;
      serviceName: string;
      priceUsd: number;
      rowWidth: BotButtonRowWidth;
      isActive: boolean;
    }>
  ) =>
    request<{
      ok: boolean;
      mapping: SmsEndpointMappingRecord;
      mappings: SmsEndpointMappingRecord[];
      telegraf: TelegrafStatusInfo;
    }>(`/api/sms-config/mappings/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  setAllSmsEndpointMappingsActive: (isActive: boolean) =>
    request<{
      ok: boolean;
      isActive: boolean;
      updatedCount: number;
      mappings: SmsEndpointMappingRecord[];
      telegraf: TelegrafStatusInfo;
    }>('/api/sms-config/mappings/bulk-active', {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    }),

  deleteSmsEndpointMapping: (id: string) =>
    request<{
      ok: boolean;
      mappings: SmsEndpointMappingRecord[];
      telegraf: TelegrafStatusInfo;
    }>(`/api/sms-config/mappings/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testSmsPurchaseCommand: (payload: {
    providerId: string;
    country_id: string;
    service_id: string;
    endpointUrl?: string;
    liveExecute?: boolean;
  }) =>
    request<SmsPurchaseTestResult>('/api/sms-config/test-purchase', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSmsReplacementPolicy: (payload: Partial<SmsReplacementPolicy>) =>
    request<{ ok: boolean; policy: SmsReplacementPolicy }>('/api/sms-config/replacement-policy', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getDeferredCancels: () =>
    request<{ ok: boolean; pendingCount: number; jobs: DeferredCancelRecord[] }>(
      '/api/sms-config/deferred-cancels'
    ),

  runDeferredCancelsNow: () =>
    request<{
      ok: boolean;
      summary: {
        checked: number;
        cancelled: number;
        expired: number;
        retried: number;
      };
      pendingCount: number;
      jobs: DeferredCancelRecord[];
    }>('/api/sms-config/deferred-cancels/run', {
      method: 'POST',
    }),
};
