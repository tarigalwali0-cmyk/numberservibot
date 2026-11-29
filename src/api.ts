import type { AdminOverviewData, BootstrapData, OrderRecord, ServiceApiType, UserRecord } from './types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers ?? {}) },
    ...options,
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'حدث خطأ أثناء الاتصال بالسيرفر.');
  }
  return data;
}

export const api = {
  getBootstrap: (userId?: number) =>
    request<BootstrapData>(userId ? `/api/bootstrap?userId=${userId}` : '/api/bootstrap'),

  registerUser: (payload: { firstName: string; username?: string; referrerId?: number }) =>
    request<{ user: UserRecord }>('/api/users/register', {
      method: 'POST',
      body: JSON.stringify(payload),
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

  checkSmsCode: (orderId: number) =>
    request<{ status: string; code?: string; simulated?: boolean; message?: string; order: OrderRecord }>(
      `/api/orders/${orderId}/check-sms`,
      { method: 'POST' }
    ),

  cancelSmsOrder: (orderId: number) =>
    request<{ order: OrderRecord; refundedAmount: number; newBalance: number }>(
      `/api/orders/${orderId}/cancel-sms`,
      { method: 'POST' }
    ),

  createDeposit: (payload: {
    userId: number;
    methodKey: string;
    amount: number;
    receiptNote: string;
  }) =>
    request<{ deposit: { id: number } }>('/api/deposits', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Admin APIs
  getAdminOverview: () => request<AdminOverviewData>('/api/admin/overview'),

  approveDeposit: (id: number) =>
    request<{ deposit: unknown }>(`/api/admin/deposits/${id}/approve`, { method: 'POST' }),

  rejectDeposit: (id: number) =>
    request<{ deposit: unknown }>(`/api/admin/deposits/${id}/reject`, { method: 'POST' }),

  addCategory: (name: string, icon: string) =>
    request('/api/admin/categories', {
      method: 'POST',
      body: JSON.stringify({ name, icon }),
    }),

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
  }) =>
    request('/api/admin/services', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateServicePrice: (id: number, price: number) =>
    request(`/api/admin/services/${id}/price`, {
      method: 'PATCH',
      body: JSON.stringify({ price }),
    }),

  deleteService: (id: number) =>
    request(`/api/admin/services/${id}`, { method: 'DELETE' }),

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

  checkHeroSmsBalance: () =>
    request<{ ok: boolean; balance?: number; error?: string }>('/api/admin/providers/herosms/balance', {
      method: 'POST',
    }),

  checkJapBalance: () =>
    request<{ ok: boolean; balance?: number; error?: string }>('/api/admin/providers/jap/balance', {
      method: 'POST',
    }),
};
