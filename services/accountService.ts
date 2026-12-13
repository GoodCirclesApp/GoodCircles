import { apiClient } from './apiClient';

export const accountService = {
  /**
   * Change your own password. Requires the current one.
   *
   * Sessions already open elsewhere can survive up to seven days, because
   * refresh tokens are stateless and nothing revokes them yet. The server says
   * so in its response rather than implying the account is sealed.
   */
  changePassword: (currentPassword: string, newPassword: string) =>
    apiClient.post<{ success: boolean; note?: string }>('/account/change-password', {
      currentPassword,
      newPassword,
    }),

  exportMyData: () => apiClient.get<any>('/account/export'),
};
