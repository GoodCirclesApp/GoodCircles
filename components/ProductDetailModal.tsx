
import React, { useMemo, useState, useEffect } from 'react';
import { ImagePlaceholder } from './ImagePlaceholder';
import { Product, Review, Order } from '../types';
import { ProductReviews } from './ProductReviews';
import { GC_DISCOUNT_RATE } from '../constants';
import { isFeatureOpen } from '../featureAvailability';
import { BrandSubmark } from './BrandAssets';
import { format, addDays } from 'date-fns';
import { apiClient } from '../services/apiClient';

interface Props {
  product: Product | null;
  onClose: () => void;
  onAddToCart: (product: Product, quantity?: number) => void;
  onAddToWishlist: (productId: string) => void;
  reviews: Review[];
  onAddReview: (review: Review) => void;
  orders: Order[];
  onToast?: (message: string, type?: 'success' | 'error') => void;
  selectedNonprofitName?: string;
  /** The signed-in member's id. The purchase gate below used to ask about
   *  'neighbor-1', a seed-data user who is nobody, so it answered the same for
   *  every real member regardless of what they had bought. */
  currentUserId?: string;
}

export const ProductDetailModal: React.FC<Props> = ({
  product,
  onClose,
  onAddToCart,
  onAddToWishlist,
  reviews,
  onAddReview,
  orders,
  onToast,
  selectedNonprofitName,
  currentUserId,
}) => {
  const [quantity, setQuantity] = useState(1);
  const maxQuantity = product?.stock?.left || 999;
  useEffect(() => { setQuantity(1); }, [product?.id]);
  const [selectedDate, setSelectedDate] = useState(format(addDays(new Date(), 1), 'yyyy-MM-dd'));
  const [availableSlots, setAvailableSlots] = useState<string[]>([]);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [isBooking, setIsBooking] = useState(false);

  useEffect(() => {
    if (product?.type === 'SERVICE' && selectedDate) {
      fetch(`/api/marketplace/listings/${product.id}/availability?date=${selectedDate}`)
        .then(res => res.json())
        .then(data => {
          // The route answers `{ date, slots }` (marketplaceController.ts:301),
          // and services/marketplaceService types it that way too. Reading
          // `availableSlots` always yielded undefined, so every date showed
          // "No slots available" and Request Booking stayed disabled forever.
          setAvailableSlots(data.slots || []);
          setSelectedSlot(null);
        })
        .catch(err => console.error('Failed to fetch availability:', err));
    }
  }, [product?.id, product?.type, selectedDate]);

  const handleBook = async () => {
    if (!product || !selectedSlot) return;
    setIsBooking(true);
    try {
      // Was raw fetch with only a Content-Type header. /api/bookings sits behind
      // authenticateToken, so every attempt to book a service answered 401 and
      // the shopper was shown "Booking failed: Access token required".
      await apiClient.post('/bookings', {
        listingId: product.id,
        scheduledDate: selectedDate,
        scheduledTime: selectedSlot,
        durationMinutes: 60, // Default duration
      });
      onToast?.('Request sent. The merchant will confirm it, and you can follow it under Orders & Bookings.', 'success');
      onClose();
    } catch (error: any) {
      console.error('Booking error:', error);
      onToast?.(error?.message || 'An error occurred while booking.', 'error');
    } finally {
      setIsBooking(false);
    }
  };

  // Safeguard #5: Verified Purchase Enforcement -- only somebody who bought
  // this product may review it.
  const hasPurchased = useMemo(() => {
    if (!product || !currentUserId) return false;
    return orders.some(order =>
      order.neighborId === currentUserId &&
      order.items.some(item => item.product.id === product.id)
    );
  }, [orders, product?.id, currentUserId]);

  if (!product) return null;

  const discountedPrice = product.price * (1 - GC_DISCOUNT_RATE);
  const discountAmt = product.price * GC_DISCOUNT_RATE;
  // The 10/10/1 split is taken on net profit, so every figure below depends on
  // the merchant's cost. It used to be computed here from `product.cogs`, which
  // is why the cost was sent to every shopper. The server computes the split
  // and sends the three figures; the cost itself stays with its merchant.
  const nonprofitAmt = product.splitPreview?.toYourNonprofit
    ?? product.projectedSavings?.nonprofitContribution
    ?? 0;
  const platformAmt = product.splitPreview?.platformFee ?? 0;
  const merchantAmt = product.splitPreview?.toMerchant ?? Math.max(0, discountedPrice - nonprofitAmt - platformAmt);

  return (
    <div className="fixed inset-0 z-[105] flex items-center justify-center p-0 sm:p-6">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-md" onClick={onClose} />
      <div className="relative bg-white w-full max-w-5xl h-full sm:h-[90vh] rounded-none sm:rounded-[4rem] flex flex-col lg:flex-row overflow-hidden shadow-2xl animate-in zoom-in duration-300">
        
        {/* Visual Gallery */}
        <div className="lg:w-1/2 bg-slate-100 relative">
          {product.imageUrl ? (
            <img src={product.imageUrl} className="w-full h-full object-cover" alt={product.name} />
          ) : (
            <ImagePlaceholder label={product.name} className="w-full h-full" />
          )}
          <button aria-label="Close product details" 
            onClick={onClose} 
            className="absolute top-8 left-8 p-4 bg-white/20 hover:bg-white/40 backdrop-blur-md rounded-2xl text-white transition-all border border-white/20"
          >
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M15 19l-7-7 7-7" /></svg>
          </button>
        </div>

        {/* Info & Reviews */}
        <div className="lg:w-1/2 flex flex-col h-full bg-white">
          <div className="p-5 sm:p-12 overflow-y-auto flex-1 space-y-6 sm:space-y-10 custom-scrollbar">
            <header>
              <div className="flex items-center gap-3 mb-4">
                <span className="px-4 py-1.5 bg-[#CA9CE1]/10 text-[#7851A9] text-[10px] font-black uppercase tracking-widest rounded-full">{product.category}</span>
                <span className="px-4 py-1.5 bg-slate-100 text-slate-400 text-[10px] font-black uppercase tracking-widest rounded-full">Merchant: {product.merchantName}</span>
                <span className="px-4 py-1.5 bg-black text-white text-[10px] font-black uppercase tracking-widest rounded-full">{product.type}</span>
              </div>
              <h2 className="text-5xl font-black text-black tracking-tighter leading-tight italic uppercase mb-6">{product.name}</h2>
              <div className="flex items-baseline gap-6 mb-8">
                <span className="text-5xl font-black text-black tracking-tighter">${discountedPrice.toFixed(2)}</span>
                <span className="text-xl text-slate-300 line-through font-bold">${product.price.toFixed(2)}</span>
                <span className="text-[10px] font-black text-[#7851A9] uppercase tracking-widest bg-[#7851A9]/5 px-3 py-1 rounded-lg">-10% Circle Reward</span>
              </div>
              <p className="text-slate-500 text-lg leading-relaxed font-medium">{product.description}</p>
            </header>

            {/* Glass-Box Pricing Breakdown */}
            <div className="p-5 sm:p-8 bg-slate-50 rounded-[2rem] border border-slate-100 space-y-4">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Where Every Dollar Goes</p>
              <div className="flex h-3 rounded-full overflow-hidden w-full">
                <div className="bg-slate-800 transition-all duration-700" style={{ width: `${(merchantAmt / product.price) * 100}%` }} title="Merchant" />
                <div className="bg-[#C2A76F]" style={{ width: `${(nonprofitAmt / product.price) * 100}%` }} title="Nonprofit" />
                <div className="bg-[#7851A9]" style={{ width: `${(discountAmt / product.price) * 100}%` }} title="Your Savings" />
                <div className="bg-slate-200 flex-1" title="Platform" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded-full bg-slate-800 shrink-0" />
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">Merchant Net</p>
                    <p className="text-sm font-black text-black">${merchantAmt.toFixed(2)}</p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded-full bg-[#C2A76F] shrink-0" />
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-[#C2A76F]">{selectedNonprofitName ?? 'Nonprofit'}</p>
                    <p className="text-sm font-black text-black">${nonprofitAmt.toFixed(2)}</p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded-full bg-[#7851A9] shrink-0" />
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-[#7851A9]">Your Savings</p>
                    <p className="text-sm font-black text-black">${discountAmt.toFixed(2)}</p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded-full bg-slate-200 shrink-0" />
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Platform Fee</p>
                    <p className="text-sm font-black text-black">${platformAmt.toFixed(2)}</p>
                  </div>
                </div>
              </div>
            </div>

            {product.type === 'PRODUCT' && product.stock?.soldOut && (
              <p className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-2xl px-5 py-4">Sold out for now. Please check back.</p>
            )}
            {product.type === 'PRODUCT' && !product.stock?.soldOut && product.stock?.left != null && (
              <p className="text-sm font-bold text-[#7a5d20] bg-[#C2A76F]/10 border border-[#C2A76F]/30 rounded-2xl px-5 py-4">Only {product.stock.left} left.</p>
            )}
            {product.type === 'PRODUCT' ? (
              <div className="flex items-center gap-4 sm:gap-6 p-4 sm:p-6 bg-slate-50 rounded-3xl border border-slate-100">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Select Quantity</p>
                <div className="flex items-center bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
                  <button 
                    onClick={() => setQuantity(Math.max(1, quantity - 1))}
                    className="px-6 py-3 hover:bg-slate-50 text-slate-400 font-black text-xl transition-colors"
                  >
                    -
                  </button>
                  <input aria-label="Quantity" 
                    type="number"
                    min="1"
                    value={quantity}
                    onChange={(e) => {
                      const val = parseInt(e.target.value);
                      if (!isNaN(val)) setQuantity(Math.min(maxQuantity, Math.max(1, val)));
                    }}
                    className="w-20 py-3 text-lg font-black border-x border-slate-200 text-center outline-none focus:bg-slate-50 transition-colors [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  <button 
                    onClick={() => setQuantity(Math.min(maxQuantity, quantity + 1))}
                    className="px-6 py-3 hover:bg-slate-50 text-slate-400 font-black text-xl transition-colors"
                  >
                    +
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-6 p-5 sm:p-8 bg-slate-50 rounded-[2.5rem] border border-slate-100">
                <div className="flex flex-col gap-2">
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Select Date</p>
                  <input aria-label="Booking date" 
                    type="date" 
                    min={format(new Date(), 'yyyy-MM-dd')}
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="w-full bg-white border border-slate-200 rounded-2xl px-6 py-4 text-sm font-bold shadow-sm"
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Available Slots</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {availableSlots.length > 0 ? (
                      availableSlots.map(slot => (
                        <button 
                          key={slot}
                          onClick={() => setSelectedSlot(slot)}
                          className={`py-3 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all ${selectedSlot === slot ? 'bg-[#7851A9] text-white shadow-lg' : 'bg-white border border-slate-200 text-slate-400 hover:border-[#7851A9]'}`}
                        >
                          {slot}
                        </button>
                      ))
                    ) : (
                      <p className="col-span-3 text-[10px] text-slate-400 font-bold italic py-4 text-center">No slots available for this date.</p>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 sm:gap-4 sticky bottom-0 bg-white pt-4 sm:pt-0 border-t border-slate-100 sm:border-0 -mx-5 px-5 sm:mx-0 sm:px-0 pb-4 sm:pb-0">
              {product.type === 'PRODUCT' ? (
                <button 
                  onClick={() => { onAddToCart(product, quantity); onClose(); }}
                  disabled={product.stock?.soldOut}
                  className="disabled:opacity-40 disabled:cursor-not-allowed bg-black text-white font-black py-4 sm:py-5 rounded-2xl sm:rounded-3xl text-[10px] uppercase tracking-widest hover:bg-[#7851A9] transition-all shadow-xl"
                >
                  {product.stock?.soldOut ? 'Sold out' : `Add ${quantity} to Basket`}
                </button>
              ) : (
                <button 
                  onClick={handleBook}
                  disabled={!selectedSlot || isBooking}
                  className="bg-black text-white font-black py-4 sm:py-5 rounded-2xl sm:rounded-3xl text-[10px] uppercase tracking-widest hover:bg-[#7851A9] transition-all shadow-xl disabled:opacity-50"
                >
                  {isBooking ? 'Booking...' : 'Request Booking'}
                </button>
              )}
              <button 
                onClick={() => onAddToWishlist(product.id)}
                className="bg-white border-2 border-slate-200 text-slate-400 font-black py-5 rounded-3xl text-[10px] uppercase tracking-widest hover:border-[#7851A9] hover:text-[#7851A9] transition-all"
              >
                Save to Wishlist
              </button>
            </div>

            {/* Reviews are not built: there is no Review model and no server route,
                so a posted review lived in its author's tab until they refreshed —
                and none could be posted anyway, because moderation runs through the
                browser AI client and returns approved:false whenever it cannot reach
                a model, which is always. Hidden until it is real. */}
            {isFeatureOpen('PRODUCT_REVIEWS') && (
              <ProductReviews product={product} reviews={reviews} onAddReview={onAddReview} canReview={hasPurchased} authorId={currentUserId} />
            )}
          </div>

          <footer className="p-10 border-t border-[#CA9CE1]/20 bg-slate-50 flex items-center justify-between">
             <div className="flex items-center gap-4">
               <BrandSubmark size={40} color="#7851A9" />
               <div>
                 <p className="text-[10px] font-black text-[#7851A9] uppercase tracking-widest">Nonprofit Share On Every Sale</p>
                 <p className="text-[10px] font-black text-black">10% Profit Disbursed to Community</p>
               </div>
             </div>
             <button onClick={onClose} className="text-slate-400 font-black text-[10px] uppercase tracking-widest hover:text-black">Close Details</button>
          </footer>
        </div>
      </div>
    </div>
  );
};
