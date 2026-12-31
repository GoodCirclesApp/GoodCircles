
import React, { useState, useEffect } from 'react';
import { Order } from '../types';
import { marketplaceService } from '../services/marketplaceService';
import { format } from 'date-fns';
import { BrandSubmark } from '../components/BrandAssets';

export const OrderHistoryView: React.FC = () => {
  const [orders, setOrders] = useState<Order[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const fetchOrders = async () => {
      try {
        const data = await marketplaceService.listOrders();
        setOrders(data.orders);
      } catch (err) {
        console.error('Failed to fetch orders:', err);
        setFailed(true);
      } finally {
        setIsLoading(false);
      }
    };
    fetchOrders();
  }, []);

  return (
    <div className="max-w-6xl mx-auto space-y-12 animate-in fade-in duration-700">
      <header>
        <h2 className="text-7xl font-black text-black tracking-tighter italic uppercase leading-[0.9]">Order History.</h2>
        <p className="text-slate-500 text-2xl font-medium mt-6">Review your past transactions and their community impact.</p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-12">
        {/* Order List */}
        <div className="lg:col-span-2 space-y-6">
          {isLoading ? (
            Array(3).fill(0).map((_, i) => (
              <div key={i} className="h-32 bg-slate-100 animate-pulse rounded-[2.5rem]"></div>
            ))
          ) : failed ? (
            <p role="alert" className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-2xl p-5">Your orders could not be loaded. This does not mean you have none. Please reload the page.</p>
          ) : orders.length === 0 ? (
            <div className="py-24 text-center border-2 border-dashed border-slate-100 rounded-[4rem]">
              <p className="text-slate-400 font-bold italic">You haven't placed any orders yet.</p>
            </div>
          ) : (
            orders.map(order => (
              <button 
                key={order.id}
                onClick={() => setSelectedOrder(order)}
                className={`w-full p-8 rounded-[3rem] border text-left transition-all flex items-center justify-between group ${selectedOrder?.id === order.id ? 'bg-black text-white border-black shadow-2xl' : 'bg-white text-black border-[#CA9CE1]/20 hover:shadow-xl'}`}
              >
                <div className="flex items-center gap-6">
                  <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${selectedOrder?.id === order.id ? 'bg-white/10' : 'bg-slate-50'}`}>
                    <BrandSubmark size={32} variant={selectedOrder?.id === order.id ? 'WHITE' : 'BLACK'} />
                  </div>
                  <div>
                    <p className={`text-[10px] font-black uppercase tracking-widest mb-1 ${selectedOrder?.id === order.id ? 'text-[#C2A76F]' : 'text-[#7851A9]'}`}>GC-{order.id.slice(-6).toUpperCase()}</p>
                    <h3 className="text-xl font-black italic uppercase tracking-tighter">{(order as any).productService?.name ?? 'Order'}{((order as any).quantity ?? 1) > 1 ? ` × ${(order as any).quantity}` : ''}</h3>
                    <p className={`text-sm mt-1 ${selectedOrder?.id === order.id ? 'text-white/70' : 'text-slate-500'}`}>{(order as any).merchant?.businessName}, {format(new Date(order.createdAt), 'MMM d, yyyy')}</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-2xl font-black italic tracking-tighter">${Number((order as any).charged).toFixed(2)}</p>
                  <p className={`text-[10px] font-black uppercase tracking-widest ${selectedOrder?.id === order.id ? 'text-white/40' : 'text-slate-400'}`}>{order.status === 'REFUNDED' ? 'Refunded' : 'Paid'}</p>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Order Details Panel */}
        <div className="lg:sticky lg:top-24 h-fit">
          {selectedOrder ? (
            <div className="bg-white border border-[#CA9CE1]/20 p-10 rounded-[4rem] shadow-2xl space-y-8 animate-in slide-in-from-right-8 duration-500">
              <div className="flex justify-between items-start">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-widest text-[#7851A9] mb-1">Financial Breakdown</p>
                  <h4 className="text-3xl font-black italic uppercase tracking-tighter">Receipt.</h4>
                </div>
                <div className="px-4 py-2 bg-slate-100 rounded-full text-[10px] font-black uppercase tracking-widest">Paid via {selectedOrder.paymentMethod}</div>
              </div>

              <div className="space-y-4">
                <div className="flex justify-between text-sm font-medium">
                  <span className="text-slate-400">List price</span>
                  <span className="font-black">${Number(selectedOrder.grossAmount).toFixed(2)}</span>
                </div>
                {/* Was `grossAmount * 0.1` and `grossAmount * 0.9`, which is only
                    right in PRICE_REDUCTION mode with the discount not waived. The
                    server now sends what was actually paid and actually discounted,
                    derived through splitRates. */}
                {(selectedOrder as any).discountApplied > 0 && (
                  <div className="flex justify-between text-sm font-medium text-emerald-600">
                    <span>Neighbor Discount</span>
                    <span className="font-black">-${Number((selectedOrder as any).discountApplied).toFixed(2)}</span>
                  </div>
                )}
                {([['Mississippi sales tax', (selectedOrder as any).salesTax], ['Card processing', (selectedOrder as any).cardCost]] as [string, number][]).filter(([, v]) => v > 0).map(([label, v]) => (
                  <div key={label} className="flex justify-between text-sm font-medium">
                    <span className="text-slate-400">{label}</span>
                    <span className="font-black">${v.toFixed(2)}</span>
                  </div>
                ))}
                <div className="pt-4 border-t border-slate-50 flex justify-between">
                  <span className="text-lg font-black italic uppercase tracking-tighter">Total Paid</span>
                  <span className="text-lg font-black italic tracking-tighter">
                    ${Number((selectedOrder as any).charged).toFixed(2)}
                  </span>
                </div>
                {(selectedOrder as any).refunded !== null && (
                  <div className="flex justify-between text-sm font-medium text-emerald-700">
                    <span>Refunded to your card</span>
                    <span className="font-black">${Number((selectedOrder as any).refunded).toFixed(2)}</span>
                  </div>
                )}
                {(selectedOrder as any).refunded === null && (selectedOrder as any).refundableUntil && new Date((selectedOrder as any).refundableUntil) > new Date() && (
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Need a refund? Contact {(selectedOrder as any).merchant?.businessName || 'the merchant'}, or{' '}
                    <a className="font-bold text-[#7851A9] underline" href={`mailto:hello@goodcircles.org?subject=${encodeURIComponent(`Refund request: order GC-${selectedOrder.id.slice(-6).toUpperCase()}`)}`}>email us</a>{' '}
                    with order number GC-{selectedOrder.id.slice(-6).toUpperCase()}, by {new Date((selectedOrder as any).refundableUntil).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}.
                  </p>
                )}
              </div>

              <div className="pt-8 border-t border-slate-50 space-y-6">
                <h5 className="text-[10px] font-black uppercase tracking-widest text-slate-400">Impact Generated</h5>
                
                <div className="p-6 bg-slate-50 rounded-3xl space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-bold text-[#7851A9] uppercase tracking-wider">Nonprofit Share</span>
                    <span className="text-xl font-black italic tracking-tighter text-black">${Number(selectedOrder.nonprofitShare).toFixed(2)}</span>
                  </div>
                  <p className="text-[10px] text-slate-400 font-medium italic">Sent to: {selectedOrder.nonprofit?.orgName || 'Elected Nonprofit'}</p>
                </div>

                <div className="p-6 bg-[#7851A9]/5 rounded-3xl space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-bold text-[#7851A9] uppercase tracking-wider">Platform Fee</span>
                    <span className="text-xl font-black italic tracking-tighter text-black">${Number(selectedOrder.platformFee).toFixed(2)}</span>
                  </div>
                  <p className="text-[10px] text-slate-400 font-medium italic">Invested in Good Circles infrastructure.</p>
                </div>
              </div>

            </div>
          ) : (
            <div className="bg-slate-50 p-12 rounded-[4rem] text-center space-y-4">
              <div className="w-20 h-20 bg-white rounded-3xl flex items-center justify-center mx-auto shadow-sm">
                <BrandSubmark size={40} variant="BLACK" />
              </div>
              <p className="text-slate-400 font-bold italic">Select an order to view the full financial breakdown.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
