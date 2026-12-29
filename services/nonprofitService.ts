
import { apiClient } from './apiClient';
import type { StripeReadiness } from './merchantService';
import { Nonprofit, Order, CommunityInitiative } from '../types';

export const nonprofitService = {
  getStats: async () => {
    return apiClient.get('/nonprofit/stats');
  },

  getTransactions: async (page = 1, limit = 10) => {
    return apiClient.get(`/nonprofit/transactions?page=${page}&limit=${limit}`);
  },

  getAnalytics: async () => {
    return apiClient.get('/nonprofit/analytics');
  },

  getReferralInfo: async () => {
    return apiClient.get('/nonprofit/referral-info');
  },

  getInitiatives: async () => {
    return apiClient.get('/nonprofit/initiatives');
  },

  createInitiative: async (data: Partial<CommunityInitiative>) => {
    return apiClient.post('/nonprofit/initiatives', data);
  },

  updateProfile: async (data: Partial<Nonprofit>) => {
    return apiClient.put('/nonprofit/profile', data);
  },

  getPayouts: async () => {
    return apiClient.get('/nonprofit/payouts');
  },

  getStripeStatus: async (): Promise<StripeReadiness> => {
    return apiClient.get<StripeReadiness>('/nonprofit/stripe-status');
  },

  /** See merchantService.reconnectStripe. */
  reconnectStripe: async (): Promise<{ cleared: boolean; readyToConnect: boolean; reason?: string }> => {
    return apiClient.post('/nonprofit/stripe-reconnect', {});
  },

  setupStripe: async (): Promise<{ url: string; accountId: string }> => {
    // Creates the Connect account on the first call, then returns a fresh
    // onboarding link for that same account on every later call -- which is
    // what a nonprofit needs after abandoning the form, or when Stripe asks
    // for more documents later.
    return apiClient.post<{ url: string; accountId: string }>('/nonprofit/stripe-setup', {});
  }
};
