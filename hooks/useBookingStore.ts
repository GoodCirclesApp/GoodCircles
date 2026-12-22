
import { useState, useCallback, useEffect } from 'react';
import { Booking, MerchantAvailability, User } from '../types';
import { apiClient } from '../services/apiClient';

/**
 * Every call here used raw fetch, which sends no Authorization header, while
 * bookingRoutes and the merchant routes are all behind authenticateToken. So
 * every one of them answered 401 — and each result was read through
 * `if (response.ok)`, which quietly did nothing on failure.
 *
 * Service booking was therefore entirely non-functional: a shopper pressing
 * Book got 401, a merchant's schedule and availability never loaded, and
 * confirm, complete and cancel all silently did nothing. Goods and services are
 * meant to be equal halves of the marketplace.
 *
 * Routing through apiClient attaches the token, and reuses its refresh-and-retry
 * so an expired access token recovers instead of failing.
 */

export function useBookingStore(currentUser: User | null) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [availability, setAvailability] = useState<MerchantAvailability[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  // A read that failed is not the same as a merchant with no bookings. Without
  // this an empty schedule and a broken schedule look identical on screen.
  const [loadFailed, setLoadFailed] = useState(false);

  const fetchMerchantSchedule = useCallback(async () => {
    if (!currentUser || currentUser.role !== 'MERCHANT') return;
    setIsLoading(true);
    try {
      setBookings(await apiClient.get<Booking[]>('/merchant/schedule'));
      setLoadFailed(false);
    } catch (error) {
      console.error('Failed to fetch merchant schedule:', error);
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, [currentUser?.id, currentUser?.role]);

  const fetchConsumerBookings = useCallback(async () => {
    if (!currentUser || currentUser.role !== 'NEIGHBOR') return;
    setIsLoading(true);
    try {
      setBookings(await apiClient.get<Booking[]>('/bookings'));
      setLoadFailed(false);
    } catch (error) {
      console.error('Failed to fetch consumer bookings:', error);
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, [currentUser?.id, currentUser?.role]);

  const fetchAvailability = useCallback(async () => {
    if (!currentUser || currentUser.role !== 'MERCHANT') return;
    try {
      setAvailability(await apiClient.get<MerchantAvailability[]>('/merchant/availability'));
      setLoadFailed(false);
    } catch (error) {
      console.error('Failed to fetch availability:', error);
      setLoadFailed(true);
    }
  }, [currentUser?.id, currentUser?.role]);

  const updateAvailability = useCallback(async (newAvailability: Partial<MerchantAvailability>[]) => {
    try {
      // The controller parses req.body as a BARE array. Wrapping it in an
      // object meant zod saw { availability: [...] } and refused, so the
      // Schedule view could never save. merchantService.ts:99 already sent it
      // correctly -- two client paths, and this was the broken one.
      await apiClient.put('/merchant/availability', newAvailability as any);
      await fetchAvailability();
    } catch (error) {
      console.error('Failed to update availability:', error);
      throw error;
    }
  }, [fetchAvailability]);

  const confirmBooking = useCallback(async (bookingId: string) => {
    try {
      await apiClient.put(`/bookings/${bookingId}/confirm`, {});
      await fetchMerchantSchedule();
    } catch (error) {
      console.error('Failed to confirm booking:', error);
      throw error;
    }
  }, [fetchMerchantSchedule]);

  const completeBooking = useCallback(async (bookingId: string, paymentMethod: string = 'CARD') => {
    try {
      const data = await apiClient.post<{ stripeUrl?: string }>(
        `/bookings/${bookingId}/complete`,
        { paymentMethod },
      );
      await fetchMerchantSchedule();
      return data.stripeUrl;
    } catch (error) {
      // Rethrown rather than swallowed: this one takes payment, and a caller
      // that believes it succeeded would tell the merchant they had been paid.
      console.error('Failed to complete booking:', error);
      throw error;
    }
  }, [fetchMerchantSchedule]);

  const cancelBooking = useCallback(async (bookingId: string, reason: string, paymentMethod: string = 'CARD') => {
    try {
      await apiClient.put(`/bookings/${bookingId}/cancel`, { reason, paymentMethod });
      if (currentUser?.role === 'MERCHANT') {
        await fetchMerchantSchedule();
      } else {
        await fetchConsumerBookings();
      }
    } catch (error) {
      console.error('Failed to cancel booking:', error);
      throw error;
    }
  }, [currentUser?.role, fetchMerchantSchedule, fetchConsumerBookings]);

  useEffect(() => {
    if (currentUser?.role === 'MERCHANT') {
      fetchMerchantSchedule();
      fetchAvailability();
    } else if (currentUser?.role === 'NEIGHBOR') {
      fetchConsumerBookings();
    }
  }, [currentUser?.id, currentUser?.role, fetchMerchantSchedule, fetchAvailability, fetchConsumerBookings]);

  return {
    bookings,
    bookingsLoadFailed: loadFailed,
    availability,
    isLoading,
    updateAvailability,
    confirmBooking,
    completeBooking,
    cancelBooking,
    refreshSchedule: currentUser?.role === 'MERCHANT' ? fetchMerchantSchedule : fetchConsumerBookings,
  };
}
