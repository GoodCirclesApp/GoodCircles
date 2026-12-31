
import { apiClient } from './apiClient';

export const adminService = {
  getStats: () => apiClient.get<any>('/admin/stats'),
  getUsers: () => apiClient.get<any[]>('/admin/users'),
  getUserDetail: (userId: string) => apiClient.get<any>(`/admin/users/${userId}`),
  updateUserStatus: (userId: string, isActive: boolean) =>
    apiClient.put<any>(`/admin/users/${userId}/status`, { isActive }),
  editUser: (userId: string, data: { firstName?: string; lastName?: string; role?: string }) =>
    apiClient.put<any>(`/admin/users/${userId}`, data),
  resetUserPassword: (userId: string, newPassword: string) =>
    apiClient.post<any>(`/admin/users/${userId}/reset-password`, { newPassword }),
  // Right-to-erasure actioned on a member's behalf. `reason` records where the
  // request came from and is required by the server, not just the UI.
  anonymizeUser: (userId: string, reason: string) =>
    apiClient.post<any>(`/admin/users/${userId}/anonymize`, { confirm: true, reason }),
  issueCredits: (userId: string, amount: number, reason: string) =>
    apiClient.post<any>(`/admin/users/${userId}/credits`, { amount, reason }),
  // adjustWalletBalance was removed with the custodial wallet on 22 December
  // 2026; POST /admin/users/:id/balance no longer exists.
  _removedAdjustWalletBalance: (userId: string, amount: number, type: 'CREDIT' | 'DEBIT', reason: string) =>
    // The controller's zod schema requires `entryType`, not `type` -- sending
    // the wrong key made every balance correction fail validation with a 400.
    apiClient.post<any>(`/admin/users/${userId}/balance`, { amount, entryType: type, reason }),
  getTransactions: () => apiClient.get<any[]>('/admin/transactions'),
  refundTransaction: (txId: string) =>
    apiClient.post<any>(`/admin/transactions/${txId}/refund`, {}),
  getFinancials: () => apiClient.get<any>('/admin/financials'),
  getCooperatives: () => apiClient.get<any[]>('/admin/cooperatives'),
  getCommunityFund: () => apiClient.get<any>('/admin/community-fund'),
  getMunicipalPartners: () => apiClient.get<any[]>('/admin/municipal-partners'),
  getDataCoop: () => apiClient.get<any>('/admin/data-coop'),
  getSystemHealth: () => apiClient.get<any>('/admin/system-health'),
  getSentinelFlags: () => apiClient.get<any[]>('/admin/sentinel-flags'),
  resolveSentinelFlag: (flagId: string, approve: boolean) =>
    apiClient.post<any>(`/admin/sentinel-flags/${flagId}/resolve`, { approve }),
  getDiskUsage: () => apiClient.get<any>('/admin/disk-usage'),
  clearIrsData: () => apiClient.post<any>('/admin/irs/clear', {}),
  // Email deliverability. These were API-only, which is no use to an operator
  // who does not run commands — the suppression list is invisible and permanent
  // without them, and a backfill is the only way to recover a webhook outage.
  getSuppressions: () => apiClient.get<any>('/admin/email/suppressions'),
  getDeliverability: (address: string) =>
    apiClient.get<any>(`/admin/email/deliverability?address=${encodeURIComponent(address)}`),
  clearSuppression: (address: string) =>
    apiClient.delete<any>(`/admin/email/suppressions/${encodeURIComponent(address)}`),
  listEmailWebhooks: () => apiClient.get<any>('/admin/email/webhooks'),
  backfillInbound: (since: string, confirm: boolean) =>
    apiClient.post<any>('/admin/email/backfill-inbound', { since, confirm }),

  // Merchant review. An unapproved merchant is invisible in the marketplace and
  // cannot take payment, so this queue is the only route to trading.
  getPendingNonprofits: () => apiClient.get<any>('/admin/nonprofits/pending'),
  approveNonprofit: (nonprofitId: string) => apiClient.post<any>(`/admin/nonprofits/${nonprofitId}/verify`, {}),
  getPendingMerchants: () => apiClient.get<any>('/admin/merchants/pending'),
  approveMerchant: (merchantId: string, note?: string) =>
    apiClient.post<any>(`/admin/merchants/${merchantId}/approve`, note ? { note } : {}),
  declineMerchant: (merchantId: string, note: string) =>
    apiClient.post<any>(`/admin/merchants/${merchantId}/decline`, { note }),

  getCdfiApplicants: () => apiClient.get<any[]>('/admin/cdfi'),
  activateCdfi: (cdfiId: string) => apiClient.post<any>(`/admin/cdfi/${cdfiId}/activate`, {}),
  deactivateCdfi: (cdfiId: string) => apiClient.post<any>(`/admin/cdfi/${cdfiId}/deactivate`, {}),
  changeAdminPassword: (currentPassword: string, newPassword: string) =>
    apiClient.post<any>('/admin/change-password', { currentPassword, newPassword }),
  // Two-factor, for the signed-in admin's OWN account only. There is no route
  // for changing anyone else's, deliberately.
  getTotpStatus: () => apiClient.get<any>('/admin/totp/status'),
  beginTotpEnrolment: () => apiClient.post<any>('/admin/totp/begin', {}),
  confirmTotpEnrolment: (code: string) => apiClient.post<any>('/admin/totp/confirm', { code }),
  disableTotp: (code: string) => apiClient.post<any>('/admin/totp/disable', { code }),

  getFeatureFlags: () => apiClient.get<any>('/admin/flags'),
  updateFeatureFlag: (key: string, value: boolean) =>
    // Backend expects { flag, value } (adminController.updateFeatureFlag); sending
    // `key` made `flag` undefined → 400 "flag (string) and value (boolean) required".
    apiClient.post<any>('/admin/flags', { flag: key, value }),
  getAuditLog: () => apiClient.get<any[]>('/admin/audit-log'),
  getErrorLogs: (params?: { page?: number; resolved?: boolean; level?: string }) => {
    const q = new URLSearchParams();
    if (params?.page) q.set('page', String(params.page));
    if (typeof params?.resolved === 'boolean') q.set('resolved', String(params.resolved));
    if (params?.level) q.set('level', params.level);
    const qs = q.toString();
    return apiClient.get<any>(`/admin/error-logs${qs ? `?${qs}` : ''}`);
  },
  resolveErrorLog: (id: string, resolved = true) =>
    apiClient.post<any>(`/admin/error-logs/${id}/resolve`, { resolved }),
  clearErrorLogs: (all = false) => apiClient.post<any>('/admin/error-logs/clear', { all }),
  getLocalDollarGraph: (period?: string) =>
    apiClient.get<any>(`/admin/local-dollar-graph${period ? `?period=${encodeURIComponent(period)}` : ''}`),
  reconcileLocalDollarGraph: () => apiClient.post<any>('/admin/local-dollar-graph/reconcile', {}),
  resetDemo: () => apiClient.post<any>('/admin/demo/reset', {}),
};
