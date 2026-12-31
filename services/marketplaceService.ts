
import { apiClient } from './apiClient';
import { Product, CartItem, Order } from '../types';

export interface MarketplaceSearchParams {
  q?: string;
  type?: 'PRODUCT' | 'SERVICE';
  category?: string;
  price_min?: number;
  price_max?: number;
  page?: number;
  limit?: number;
}

export interface MarketplaceResponse {
  listings: Product[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

/**
 * Result of POST /marketplace/checkout.
 *
 * A CARD order is NOT paid when this returns. It comes back with
 * awaitingPayment: true and a checkoutUrl, and the neighbor must be sent to
 * that URL; the Stripe webhook settles the order from there. Treating this
 * response as a completed sale is the bug that let card orders through
 * unpaid -- so do not show a success state while awaitingPayment is true.
 */
export interface MarketplaceCheckoutResult {
  message: string;
  orders: Order[];
  /** True when at least one order is PENDING and needs payment. */
  awaitingPayment?: boolean;
  /** Stripe Checkout URL to redirect to. Present only for a deferred card sale. */
  checkoutUrl?: string;
}

/**
 * A real, verified merchant as shown to neighbors.
 *
 * Only facts: no quotes, no stories, no photographs. `contributedToNonprofits`
 * is summed from SETTLED transactions only, so it cannot overstate impact.
 */
export interface FeaturedMerchant {
  id: string;
  businessName: string;
  businessType: string;
  city: string | null;
  state: string | null;
  joinedAt: string;
  listingCount: number;
  contributedToNonprofits: number;
}

/** What happened to one payment, as told to the buyer who made it. */
export interface CheckoutStatus {
  status: 'PENDING' | 'COMPLETED' | 'ABANDONED' | 'FAILED' | 'REFUNDED';
  productServiceId: string;
  productName: string;
  merchantName: string;
  nonprofitName: string;
  amountCharged: number;
  nonprofitShare: number;
}

export const marketplaceService = {
  /** The shopper backed out of the payment page: put anything held for them back. */
  async releaseCheckout(orderId: string): Promise<{ result: string }> {
    return apiClient.post(`/marketplace/checkout/${encodeURIComponent(orderId)}/release`, {});
  },
  async checkoutStatus(sessionId: string): Promise<CheckoutStatus> {
    return apiClient.get<CheckoutStatus>('/marketplace/checkout/status', { session_id: sessionId });
  },

  async search(params: MarketplaceSearchParams = {}): Promise<MarketplaceResponse> {
    return apiClient.get<MarketplaceResponse>('/marketplace/search', params);
  },

  async getCategories(): Promise<string[]> {
    return apiClient.get<string[]>('/marketplace/categories');
  },

  async getListingDetail(id: string): Promise<Product> {
    return apiClient.get<Product>(`/marketplace/listings/${id}`);
  },

  async getFeaturedMerchants(limit = 6): Promise<{ merchants: FeaturedMerchant[]; total: number }> {
    return apiClient.get<{ merchants: FeaturedMerchant[]; total: number }>(
      '/marketplace/merchants',
      { limit }
    );
  },

  async getAvailability(id: string, date: string): Promise<{ date: string; slots: string[] }> {
    return apiClient.get<{ date: string; slots: string[] }>(`/marketplace/listings/${id}/availability`, { date });
  },

  async checkout(payload: {
    items: { merchantId: string; productServiceId: string; nonprofitId?: string }[];
    paymentMethod: 'CARD' | 'BALANCE' | 'CASH';
    discountWaived?: boolean;
    waivedToInitiativeId?: string;
    creditsToApply?: number;
  }): Promise<MarketplaceCheckoutResult> {
    return apiClient.post<MarketplaceCheckoutResult>('/marketplace/checkout', payload);
  },

  async listOrders(page: number = 1, limit: number = 20): Promise<{ orders: Order[]; total: number }> {
    return apiClient.get<{ orders: Order[]; total: number }>('/marketplace/orders', { page, limit });
  },
};
