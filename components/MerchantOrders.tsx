
import { RefundDialog } from './RefundDialog';
import { formatBookingDay, formatSlot } from '../utils/bookingDate';
import React, { useState, useMemo, useEffect } from 'react';
import { apiClient } from '../services/apiClient';
import { Package, Search, AlertCircle, Calendar } from 'lucide-react';
import { format } from 'date-fns';

/**
 * A merchant's completed sales.
 *
 * This screen used to read `orders` out of useLedgerStore, which is browser
 * storage that nothing ever writes to — so it showed zero orders however much a
 * merchant had sold, and would have gone on showing zero after the first real
 * sale on 1 January. Its status buttons wrote a new status into that merchant's
 * own browser and told nobody: not the customer, not the server, not even the
 * same merchant on another device.
 *
 * It now reads GET /api/merchant/transactions, which is real and scoped server-
 * side to the caller's own merchant row. Deliberately read-only: there is no
 * fulfilment status anywhere in the schema, so a control that appeared to set one
 * would be the same lie in a new place.
 */

interface MerchantTransaction {
  id: string;
  createdAt: string;
  quantity?: number;
  paymentMethod: string;
  grossAmount: number;
  merchantNet: number;
  nonprofitShare: number;
  neighborPays: number | null;
  amountCharged: number | null;
  productService?: { name: string; type?: string } | null;
  nonprofit?: { orgName: string } | null;
  neighbor?: { firstName: string | null; lastName: string | null } | null;
  refund?: { amount: number; reason: string | null; at: string; byYou: boolean } | null;
  refundableUntil: string;
  booking?: { id: string; scheduledDate: string; scheduledTime: string; status: string } | null;
}

const buyerName = (t: MerchantTransaction) => {
  const parts = [t.neighbor?.firstName, t.neighbor?.lastName].filter(Boolean);
  return parts.length ? parts.join(' ') : 'A neighbour';
};

const money = (n: number | null | undefined) => `$${Number(n ?? 0).toFixed(2)}`;

export const MerchantOrders: React.FC = () => {
  const [orders, setOrders] = useState<MerchantTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<'ALL' | 'GOODS' | 'SERVICE'>('ALL');

  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    apiClient
      .get<MerchantTransaction[]>('/merchant/transactions?refunds=1')
      .then(data => { if (!cancelled) { setOrders(Array.isArray(data) ? data : []); setLoading(false); } })
      .catch(err => {
        // Say the read failed. A failed read rendered as an empty list is the
        // exact shape this audit has spent a month clearing.
        if (!cancelled) { setError(err?.message || 'Could not load your orders.'); setLoading(false); }
      });
    return () => { cancelled = true; };
  }, [version]);

  // Returns come to the merchant directly, so they need a way to act on one.
  // The server decides whether it is allowed: their own sale, within 14 days.
  const [refunding, setRefunding] = useState<string | null>(null);

  const filtered = useMemo(() => orders.filter(o => {
    const haystack = `${o.id} gc-${o.id.slice(-6)} ${o.productService?.name ?? ''} ${buyerName(o)}`.toLowerCase();
    const matchesSearch = haystack.includes(search.toLowerCase());
    const isService = !!o.booking || o.productService?.type === 'SERVICE';
    const matchesKind = kind === 'ALL' || (kind === 'SERVICE' ? isService : !isService);
    return matchesSearch && matchesKind;
  }), [orders, search, kind]);

  const totalNet = useMemo(
    () => filtered.reduce((s, o) => s + (o.refund ? 0 : Number(o.merchantNet ?? 0)), 0),
    [filtered],
  );

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div>
          <h3 className="text-3xl font-black italic uppercase tracking-tighter">Order Fulfillment</h3>
          <p className="text-slate-400 text-xs font-medium mt-1">
            {loading ? 'Loading your sales…' : `${orders.filter(o => !o.refund).length} completed, ${orders.filter(o => o.refund).length} refunded.`}
          </p>
        </div>
        <div className="flex gap-4 w-full md:w-auto">
          <div className="relative flex-1 md:w-64">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search orders..."
              aria-label="Search your orders"
              className="w-full pl-12 pr-4 py-4 bg-white border border-slate-100 rounded-2xl text-sm font-bold outline-none focus:ring-4 focus:ring-[#7851A9]/10 transition-all"
            />
          </div>
          <select
            value={kind}
            onChange={e => setKind(e.target.value as 'ALL' | 'GOODS' | 'SERVICE')}
            aria-label="Filter by type"
            className="px-5 py-4 rounded-2xl border border-slate-100 bg-white text-[10px] font-black uppercase tracking-widest outline-none"
          >
            <option value="ALL">All</option>
            <option value="GOODS">Goods</option>
            <option value="SERVICE">Services</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-3 p-6 rounded-2xl bg-red-50 border border-red-100">
          <AlertCircle size={16} className="text-red-500 mt-0.5 shrink-0" />
          <div>
            <p className="text-xs font-black uppercase tracking-widest text-red-500">Could not load your orders</p>
            <p className="text-sm font-medium text-slate-600 mt-1">{error}</p>
            <p className="text-xs font-medium text-slate-400 mt-2">
              This is a failed read, not an empty order book. Reload the page to try again.
            </p>
          </div>
        </div>
      )}

      {!error && !loading && filtered.length === 0 && (
        <div className="py-20 text-center">
          <Package size={28} className="mx-auto text-slate-300" />
          <p className="mt-4 text-sm font-bold text-slate-400">
            {orders.length === 0 ? 'No completed sales yet.' : 'No orders match that search.'}
          </p>
        </div>
      )}

      {!error && filtered.length > 0 && (
        <>
          <div className="space-y-4">
            {filtered.map(o => {
              const isService = !!o.booking || o.productService?.type === 'SERVICE';
              return (
                <div key={o.id} className="p-8 rounded-[2rem] border border-slate-100 bg-white shadow-sm">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                      <p className="text-base font-black tracking-tight truncate">
                        {o.productService?.name ?? 'Item no longer listed'}{(o.quantity ?? 1) > 1 ? ` × ${o.quantity}` : ''}
                      </p>
                      <p className="text-xs font-bold text-slate-400">
                        GC-{o.id.slice(-6).toUpperCase()} · {buyerName(o)} · {format(new Date(o.createdAt), 'd MMM yyyy')} · {o.paymentMethod}
                      </p>
                      {isService && o.booking && (
                        <p className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-[#7851A9] mt-1">
                          <Calendar size={11} />
                          {formatBookingDay(o.booking.scheduledDate, 'MMM d')} at {formatSlot(o.booking.scheduledTime)}
                        </p>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <p className={`text-2xl font-black italic tracking-tighter ${o.refund ? 'line-through text-slate-400' : ''}`}>{money(o.merchantNet)}</p>
                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Your share</p>
                      <p className="text-[10px] font-bold text-[#7851A9] mt-1">
                        {money(o.nonprofitShare)} to {o.nonprofit?.orgName ?? 'their cause'}
                      </p>
                      {o.refund ? (
                        <p className="mt-3 text-xs font-bold text-slate-600 md:max-w-[14rem]">
                          Refunded {format(new Date(o.refund.at), 'd MMM')} by {o.refund.byYou ? 'you' : 'Good Circles'}: {money(o.refund.amount)} to the customer{o.refund.reason ? `. ${o.refund.reason}` : ''}
                        </p>
                      ) : new Date(o.refundableUntil) > new Date() ? (
                        <>
                          <button type="button" onClick={() => setRefunding(o.id)} className="mt-3 border border-slate-300 text-slate-700 px-4 py-2 rounded-xl text-xs font-bold hover:border-black">Refund</button>
                          <p className="text-xs text-slate-500 mt-1">Until {format(new Date(o.refundableUntil), 'd MMM')}</p>
                        </>
                      ) : <p className="mt-3 text-xs text-slate-500">Refund window closed</p>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-between items-center p-6 rounded-2xl bg-slate-50 border border-slate-100">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Your share, {filtered.length === orders.length ? 'all sales' : 'filtered'}
            </p>
            <p className="text-xl font-black italic tracking-tighter">{money(totalNet)}</p>
          </div>
        </>
      )}
      {refunding && <RefundDialog transactionId={refunding} as="MERCHANT" onClose={() => setRefunding(null)} onRefunded={() => { setRefunding(null); setVersion(v => v + 1); }} />}
    </div>
  );
};
