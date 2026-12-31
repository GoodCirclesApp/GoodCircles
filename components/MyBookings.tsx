import React from 'react';
import { Booking } from '../types';
import { apiClient } from '../services/apiClient';
import { showToast } from '../hooks/toast';
import { formatBookingDay, formatSlot } from '../utils/bookingDate';

/**
 * A shopper's service bookings: what was asked for, what was agreed, and what is
 * ready to pay.
 *
 * This list used to live only on a view that no menu, link or footer led to, so
 * a booking could be made and then never seen again by the person who made it.
 */
export const MyBookings: React.FC = () => {
  const [bookings, setBookings] = React.useState<Booking[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const load = React.useCallback(() => {
    apiClient.get<Booking[]>('/bookings').then(b => { setBookings(b); setFailed(false); }).catch(() => setFailed(true));
  }, []);
  React.useEffect(() => { load(); }, [load]);

  const cancel = async (id: string) => {
    try { await apiClient.put(`/bookings/${id}/cancel`, { reason: 'Cancelled by the shopper' }); showToast('Cancelled. We have let the merchant know.', 'success'); }
    catch (err: any) { showToast(err?.message || 'That did not save. Please try again.', 'error'); }
    load();
  };

  // The merchant has finished; the shopper pays from here, on their own device.
  const [paying, setPaying] = React.useState<string | null>(null);
  const payFor = async (id: string) => {
    setPaying(id);
    try {
      const { checkoutUrl } = await apiClient.post<{ checkoutUrl: string }>(`/bookings/${id}/pay`, {});
      window.location.href = checkoutUrl;
    } catch (err: any) {
      showToast(err?.message || 'We could not open the payment page. You have not been charged.', 'error');
      setPaying(null);
    }
  };

  if (failed) return <p role="alert" className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-2xl p-5">Your bookings could not be loaded. This does not mean you have none. Please reload the page.</p>;
  // Someone who has never booked a service does not need an empty box about it.
  if (!bookings || bookings.length === 0) return null;

  return (
    <section className="space-y-8">
      <h3 className="text-3xl font-black italic uppercase tracking-tighter border-b border-slate-100 pb-6">My Bookings</h3>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {bookings.map(booking => (
              <div key={booking.id} className="p-10 bg-white rounded-[3.5rem] border border-[#CA9CE1]/20 shadow-xl group hover:shadow-2xl transition-all relative overflow-hidden">
                <div className="flex justify-between items-start mb-6">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-widest ${
                        booking.status === 'CONFIRMED' ? 'bg-emerald-100 text-emerald-700' :
                        booking.status === 'PENDING' ? 'bg-amber-100 text-amber-700' :
                        booking.status === 'PAYMENT_PENDING' ? 'bg-purple-100 text-purple-700' :
                        booking.status === 'COMPLETED' ? 'bg-blue-100 text-blue-700' :
                        'bg-slate-100 text-slate-700'
                      }`}>
                        {booking.status === 'PAYMENT_PENDING' ? 'Ready to pay' : booking.status === 'PENDING' ? 'Waiting for the merchant' : booking.status}
                      </span>
                      <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                        {formatBookingDay(booking.scheduledDate)} at {formatSlot(booking.scheduledTime)}
                      </span>
                    </div>
                    <h4 className="text-2xl font-black italic tracking-tighter uppercase">{booking.listingName}</h4>
                  </div>
                  {['PENDING', 'CONFIRMED'].includes(booking.status) && (
                    <button
                      onClick={() => {
                        if (confirm('Cancel this booking? The merchant will be told, and you will not be charged.')) {
                          cancel(booking.id);
                        }
                      }}
                      className="px-5 py-3 border border-red-100 text-[#A20021] text-xs font-bold rounded-2xl hover:bg-red-50 transition-all"
                    >
                      Cancel
                    </button>
                  )}
                  {booking.status === 'PAYMENT_PENDING' && (
                    <button
                      onClick={() => payFor(booking.id)}
                      disabled={paying === booking.id}
                      className="px-6 py-4 bg-black text-white text-sm font-bold rounded-2xl hover:bg-[#7851A9] transition-all disabled:opacity-50"
                    >
                      {paying === booking.id ? 'Opening…' : 'Pay now'}
                    </button>
                  )}
                </div>
                {booking.merchantName && <p className="text-sm text-slate-500">with {booking.merchantName}</p>}
                {booking.status === 'COMPLETED' && booking.transactionId && (
                  <div className="pt-6 border-t border-slate-50 flex items-center justify-between">
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Service Completed</p>
                    <span className="text-[10px] font-black text-[#7851A9] uppercase tracking-widest">Transaction: {booking.transactionId.slice(-8)}</span>
                  </div>
                )}
              </div>
            ))}
      </div>
    </section>
  );
};
