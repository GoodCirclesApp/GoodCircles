import { apiClient } from './apiClient';

export interface MerchantProfile {
  id: string;
  businessName: string;
  description?: string;
  category?: string;
  creditAcceptance: 'NONE' | 'FULL' | 'PARTIAL';
  maxCreditPercentage: number;
  isCreditEligible: boolean;
}

export interface Listing {
  id: string;
  name: string;
  description?: string;
  price: number;
  cogs: number;
  type: 'PRODUCT' | 'SERVICE';
  category: string;
  isActive: boolean;
}

/**
 * Stripe Connect readiness for a payee.
 *
 * `isConnected` only means an account exists -- it is created the moment
 * onboarding STARTS. `isReady` is the one that decides whether this payee can
 * actually be paid, and `null` means Stripe could not be reached, which is
 * deliberately distinct from false.
 */
export interface StripeReadiness {
  isConnected: boolean;
  isReady: boolean | null;
  accountId: string | null;
  detailsSubmitted?: boolean;
  payoutsEnabled?: boolean;
  transfersCapability?: string | null;
  reason?: string | null;
  /** This payee's own outstanding Stripe requirements. Never show to shoppers. */
  currentlyDue?: string[];
  /**
   * The stored account can no longer be used by Good Circles -- it does not
   * exist under our current keys, or is not ours. Permanent, so the card offers
   * reconnecting rather than telling the payee to refresh.
   */
  canReconnect?: boolean;
}

export const merchantService = {
  getProfile: async (): Promise<MerchantProfile> => {
    return apiClient.get<MerchantProfile>('/merchant/profile');
  },

  updateProfile: async (data: Partial<MerchantProfile>): Promise<MerchantProfile> => {
    return apiClient.put<MerchantProfile>('/merchant/profile', data);
  },

  getListings: async (): Promise<Listing[]> => {
    return apiClient.get<Listing[]>('/merchant/listings');
  },

  createListing: async (data: any): Promise<Listing> => {
    return apiClient.post<Listing>('/merchant/listings', data);
  },

  updateListing: async (id: string, data: any): Promise<Listing> => {
    return apiClient.put<Listing>(`/merchant/listings/${id}`, data);
  },

  deleteListing: async (id: string): Promise<void> => {
    return apiClient.delete(`/merchant/listings/${id}`);
  },

  getTransactions: async (): Promise<any[]> => {
    return apiClient.get<any[]>('/merchant/transactions');
  },

  getImpact: async (): Promise<any> => {
    return apiClient.get<any>('/merchant/impact');
  },

  getDashboardMetrics: async (): Promise<any> => {
    return apiClient.get<any>('/merchant/dashboard/metrics');
  },

  getRevenueChartData: async (): Promise<any[]> => {
    return apiClient.get<any[]>('/merchant/dashboard/revenue-chart');
  },

  getFinancialReport: async (params: { startDate?: string; endDate?: string }): Promise<any[]> => {
    const query = new URLSearchParams(params).toString();
    return apiClient.get<any[]>(`/merchant/reports/financial?${query}`);
  },

  getBookings: async (): Promise<any[]> => {
    return apiClient.get<any[]>('/merchant/bookings');
  },

  getAvailability: async (): Promise<any[]> => {
    return apiClient.get<any[]>('/merchant/availability');
  },

  setAvailability: async (windows: { dayOfWeek: number; startTime: string; endTime: string }[]): Promise<any> => {
    return apiClient.put<any>('/merchant/availability', windows);
  },

  addBlock: async (startDate: string, endDate: string, reason?: string): Promise<any> => {
    return apiClient.post<any>('/merchant/availability/blocks', { startDate, endDate, reason });
  },

  downloadCalendarFeed: async (): Promise<void> => {
    // WAS localStorage.getItem('gc_token') -- a key nothing in the app has ever
    // written. The header went out as "Bearer " and the route answered 401,
    // and with no ok check the error body was saved to disk as the calendar.
    const token = localStorage.getItem('gc_auth_token') || '';
    const response = await fetch('/api/merchant/calendar/feed.ics', {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!response.ok) {
      throw new Error('Your calendar could not be downloaded. Please sign in again and retry.');
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'goodcircles-schedule.ics';
    a.click();
    URL.revokeObjectURL(url);
  },

  updateBookingStatus: async (id: string, status: string): Promise<any> => {
    return apiClient.put<any>(`/merchant/bookings/${id}/status`, { status });
  },

  /**
   * Upload a product photograph. Returns the app-relative URL to store on the
   * listing. The server decides the file type from the bytes themselves and
   * rejects anything that is not a real image, so a renamed file will not pass.
   */
  uploadProductImage: async (file: File): Promise<{ url: string; deduped: boolean }> => {
    return apiClient.postRaw<{ url: string; deduped: boolean }>('/images/products', file);
  },

  getCoopDeals: async (): Promise<any[]> => {
    return apiClient.get<any[]>('/merchant/coop/deals');
  },

  commitToCoopDeal: async (dealId: string, quantity: number): Promise<any> => {
    return apiClient.post<any>(`/merchant/coop/deals/${dealId}/commit`, { quantity });
  },

  getSupplyChainMatches: async (): Promise<any[]> => {
    return apiClient.get<any[]>('/merchant/supply-chain/matches');
  },

  getBenefitsPrograms: async (): Promise<any[]> => {
    return apiClient.get<any[]>('/merchant/benefits/programs');
  },

  enrollInBenefit: async (programId: string): Promise<any> => {
    return apiClient.post<any>(`/merchant/benefits/enroll`, { programId });
  },

  getBenefitInterest: async (): Promise<any> => {
    return apiClient.get<any>('/merchant/benefits/interest');
  },

  saveBenefitInterest: async (policyCount: number, categories: string[]): Promise<any> => {
    return apiClient.put<any>('/merchant/benefits/interest', { policyCount, categories });
  },

  getStripeStatus: async (): Promise<StripeReadiness> => {
    return apiClient.get<StripeReadiness>('/merchant/stripe-status');
  },

  /**
   * Disconnect a dead Stripe account so onboarding can run again. The server
   * asks Stripe first and refuses while the account still works, so this cannot
   * strand a live account or the money in it.
   */
  reconnectStripe: async (): Promise<{ cleared: boolean; readyToConnect: boolean; reason?: string }> => {
    return apiClient.post('/merchant/stripe-reconnect', {});
  },

  setupStripe: async (): Promise<{ url: string }> => {
    return apiClient.post<{ url: string }>('/merchant/stripe-setup', {});
  },

  processQrCheckout: async (qrToken: string, productServiceId: string): Promise<any> => {
    return apiClient.post<any>('/merchant/qr-checkout', { qrToken, productServiceId });
  },
  getMarginCopilot: async (): Promise<any> => {
    return apiClient.get<any>('/merchant/margin-copilot');
  }
};
