import { apiClient } from './apiClient';

export interface CommunityFund {
  id: string;
  name: string;
  regionId: string;
  balance: number;
  totalContributions: number;
  totalDeployments: number;
}

/**
 * Every path here carried its own `/api` prefix, and apiClient adds one too, so
 * each call went to /api/api/community-fund and 404'd. Nothing imports this
 * file yet -- the community fund is behind a flag that is off -- so the bug has
 * never been seen. Corrected rather than deleted so it is right on the day the
 * feature is wired up.
 */
export const communityFundService = {
  getFunds: async (regionId?: string): Promise<{ funds: CommunityFund[], isPhaseB: boolean }> => {
    const url = regionId ? `/community-fund?regionId=${regionId}` : '/community-fund';
    return apiClient.get<{ funds: CommunityFund[], isPhaseB: boolean }>(url);
  },

  contribute: async (userId: string, fundId: string, amount: number, source: string): Promise<any> => {
    return apiClient.post('/community-fund/contribute', { userId, fundId, amount, source });
  },

  applyForLoan: async (merchantId: string, fundId: string, amount: number, termMonths: number): Promise<any> => {
    return apiClient.post('/community-fund/apply', { merchantId, fundId, amount, termMonths });
  },

  getPortfolio: async (userId: string): Promise<any> => {
    return apiClient.get<any>(`/community-fund/portfolio/${userId}`);
  },

  processRepayment: async (deploymentId: string, amount: number): Promise<any> => {
    return apiClient.post('/community-fund/repayment', { deploymentId, amount });
  }
};
