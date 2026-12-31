
import React, { useState } from 'react';
import { generateQRSvg } from '../utils/qrCode';
import { CASH_PAYMENTS_LOCKED, CASH_LOCKED_MESSAGE } from '../constants';
import { CartItem, Order, Nonprofit, User, FiscalPolicy, CommunityProject } from '../types';
import { calculateOrderTotals } from '../utils/financeEngine';
import { BrandSubmark } from './BrandAssets';
import { ImagePlaceholder } from './ImagePlaceholder';
import { apiClient } from '../services/apiClient';
import { authService } from '../services/authService';

interface Props {
  isOpen: boolean; onClose: () => void;
  cart: CartItem[]; setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  updateQuantity: (productId: string, quantity: number) => void;
  removeFromCart: (productId: string) => void;
  paymentMethod: 'CASH' | 'CARD'; setPaymentMethod: (method: 'CASH' | 'CARD') => void;
  selectedNonprofit: Nonprofit | null; onCheckout: (order: Order) => Promise<'redirecting' | 'complete'>;
  currentUser: User | null;
  policy: FiscalPolicy;
  projects: CommunityProject[];
}

export const CartDrawer: React.FC<Props> = ({ 
  isOpen, onClose, cart, setCart, updateQuantity, removeFromCart, paymentMethod, setPaymentMethod, selectedNonprofit, onCheckout, currentUser, policy, projects
}) => {
  const [isProcessing, setIsProcessing] = useState(false);
  const [handshakeToken, setHandshakeToken] = useState<string | null>(null);
  /**
   * The cash handshake used to fail into a fake token. A missing token became
   * the literal string 'ERROR' (data.token ?? 'ERROR') and a network failure
   * became 'ERR' — and both were then rendered by the success panel: a
   * scannable QR encoding the word ERROR, under a large code reading ERROR,
   * styled exactly like a working handshake. Worse, the ?? 'ERROR' path still
   * called onCheckout, so a real cash order was created carrying that token.
   *
   * A handshake we could not mint is a failure, not a handshake. No order is
   * placed and the buyer is told plainly.
   */
  const [handshakeError, setHandshakeError] = useState<string | null>(null);
  const [isDiscountWaived, setIsDiscountWaived] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [appliedCredits, setAppliedCredits] = useState(0);

  const [noCauseError, setNoCauseError] = useState<string | null>(null);

  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  // Set when the only thing in the way is an unconfirmed email address.
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [linkNote, setLinkNote] = useState<string | null>(null);
  const sendNewLink = async () => {
    try { setLinkNote((await authService.resendVerification()).message); }
    catch (err: any) { setLinkNote(err?.message || 'We could not send the link just now. Please try again.'); }
  };

  // One item is paid for at a time. With several in the basket the shopper picks
  // which, and every figure below is for that item alone, so the total on screen
  // is the total on the card.
  const [payingForId, setPayingForId] = useState<string | null>(null);
  const payingFor = cart.find(i => i.product.id === payingForId) ?? cart[0] ?? null;
  const payItems = payingFor ? [payingFor] : [];
  const severalItems = cart.length > 1;

  const totals = calculateOrderTotals(
    payItems, 
    paymentMethod, 
    policy, 
    isDiscountWaived, 
    currentUser?.discountMode || 'PRICE_REDUCTION',
    appliedCredits
  );

  const handleCheckoutClick = () => {
    setCheckoutError(null);
    setNeedsConfirmation(false);
    setLinkNote(null);
    // Every purchase directs a share to a nonprofit, so there is nothing
    // sensible to submit without one. Refuse clearly instead of dereferencing
    // null, which is what this did before and why no order could be placed.
    if (!selectedNonprofit) {
      // Says what to DO, not what failed. The old wording blamed a load error
      // and told the shopper to reload, which fixes nothing when the real state
      // is simply that no cause has been chosen yet -- a dead end they could
      // not escape by following the instruction.
      setNoCauseError('Choose the cause this purchase will support before checking out \u2014 every purchase sends a share to a local nonprofit. If no causes are listed, reload the page and they will load again.');
      return;
    }
    setNoCauseError(null);
    const orderData: any = {
      id: `ord-${Date.now()}`, date: new Date().toISOString(), items: payItems,
      ...totals, 
      selectedNonprofitId: selectedNonprofit.id, 
      neighborId: currentUser?.id || 'c1', 
      neighborName: currentUser?.name || 'Neighbor', 
      communityId: currentUser?.communityId || 'msa-la',
      isDiscountWaived,
      targetProjectId: isDiscountWaived ? selectedProjectId : undefined,
      appliedCredits,
      discountMode: currentUser?.discountMode || 'PRICE_REDUCTION'
    };

    if (paymentMethod === 'CASH' && CASH_PAYMENTS_LOCKED) {
      setHandshakeError(CASH_LOCKED_MESSAGE);
      return;
    }
    if (paymentMethod === 'CASH') {
      // Generate HMAC-signed token from server; display as QR code
      setIsProcessing(true);
      // Was POST /api/wallet/qr-token, which 404'd: the handler lives on the
      // neighbour router, and the wallet router no longer exists at all.
      //
      // Through apiClient now. It read the token straight from localStorage, so
      // a member who browsed for more than fifteen minutes and then chose to
      // pay cash was told "The handshake service answered 401" at the counter.
      // apiClient refreshes and retries instead.
      apiClient.post<{ token?: string }>('/neighbor/qr-token', {})
        .then(data => {
          const tok = typeof data?.token === 'string' ? data.token.trim() : '';
          if (!tok) throw new Error('The handshake service returned no code.');
          setHandshakeError(null);
          setHandshakeToken(tok);
          return onCheckout({ ...orderData, paymentMethod: 'CASH', handshakeStatus: 'PENDING', impactToken: tok });
        })
        .catch((err: any) => {
          // No token means no handshake. Do NOT place the order and do NOT put a
          // placeholder on screen that a merchant could try to scan.
          setHandshakeToken(null);
          setHandshakeError(err?.message ?? 'The cash handshake code could not be created.');
        })
        .finally(() => setIsProcessing(false));
    } else {
      setIsProcessing(true);
      // onCheckout is typed `(order: Order) => void` but App.handleCheckout is
      // async, so it returns at its first await. Clearing the cart and closing
      // the drawer on a 1.5s timer therefore happened regardless of the result
      // -- including when handleCheckout landed in its catch, leaving the member
      // with an empty cart and a red toast. App.tsx says in as many words that
      // the cart is deliberately NOT cleared on an abandoned payment; this is
      // the line that broke that promise.
      Promise.resolve(onCheckout({ ...orderData, paymentMethod }))
        .then(result => {
          // 'redirecting' means Stripe's page is loading and nothing is paid yet.
          // The basket is kept so that backing out finds it where it was; the
          // paid item is removed by CheckoutReturn once the sale is confirmed.
          if (result === 'complete') onClose();
        })
        .catch((err: any) => {
          setNeedsConfirmation(err?.details?.reason === 'EMAIL_NOT_CONFIRMED');
          setCheckoutError(err?.message || 'We could not start the payment. You have not been charged. Please try again.');
        })
        .finally(() => setIsProcessing(false));
    }
  };

  if (!isOpen) return null;

    // There is no custodial balance to be insufficient any more.

    return (
      <div className="fixed inset-0 z-[110] flex justify-end">
        <div className="absolute inset-0 bg-black/60 backdrop-blur-md" onClick={onClose} />
        <div className="relative w-full sm:max-w-lg bg-white shadow-2xl flex flex-col animate-in slide-in-from-right duration-500 border-l border-[#CA9CE1]/30">
          <div className="px-5 py-5 sm:px-10 sm:py-8 border-b border-[#CA9CE1]/20 flex items-center justify-between">
            <h2 className="text-xl sm:text-3xl font-black text-black tracking-tighter italic uppercase">Checkout.</h2>
            <button aria-label="Close basket" onClick={onClose} className="p-4 text-slate-300 hover:text-black rounded-2xl transition-colors">
              <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
          
          <div className="flex-1 overflow-y-auto px-5 py-4 sm:px-10 sm:py-8 space-y-8">
            {handshakeError ? (
              <div className="h-full flex flex-col items-center justify-center text-center space-y-6 px-4">
                <h3 className="text-3xl font-black italic tracking-tighter uppercase text-rose-600">Handshake Failed</h3>
                <p className="text-sm text-slate-600 max-w-sm">{handshakeError}</p>
                <p className="text-sm text-slate-600 max-w-sm">
                  <strong>Your order was not placed and you have not been charged.</strong> Nothing was sent to the
                  merchant, so please try again rather than showing them anything from this screen.
                </p>
                <button
                  onClick={() => setHandshakeError(null)}
                  className="bg-black text-white px-10 py-4 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all"
                >
                  Back to cart
                </button>
              </div>
            ) : handshakeToken ? (
              <div className="h-full flex flex-col items-center justify-center text-center space-y-10 animate-in zoom-in">
                 <h3 className="text-4xl font-black italic tracking-tighter uppercase">Cash Handshake</h3>
                 {/* A real, scannable QR of the handshake token. This previously rendered
                     36 Math.random() squares: it looked like a QR, changed on every render
                     and encoded nothing, on the screen a neighbour holds up at the counter. */}
                 <div className="p-8 bg-white border-4 border-black rounded-[4rem] shadow-2xl">
                    <div
                       className="w-40 h-40"
                       dangerouslySetInnerHTML={{ __html: generateQRSvg(handshakeToken, 160) }}
                    />
                 </div>
                 <div className="bg-slate-50 px-5 py-4 sm:px-10 sm:py-6 rounded-[2.5rem] border border-slate-100">
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 font-accent">Show this to merchant</p>
                    <p className="text-4xl font-black tracking-[0.2em] text-[#7851A9] italic">{handshakeToken}</p>
                 </div>
                 {/* Nonprofit on Receipt */}
                 {selectedNonprofit && (
                   <div className="w-full bg-[#7851A9]/5 px-5 py-4 rounded-2xl border border-[#7851A9]/10">
                     <p className="text-[10px] font-black text-[#7851A9] uppercase tracking-widest mb-1">Your purchase supports</p>
                     <p className="text-sm font-black text-black">{selectedNonprofit.name}</p>
                     <p className="text-[10px] text-slate-500 italic mt-1">10% of merchant net profit goes to this cause</p>
                   </div>
                 )}

                 <button onClick={() => { setHandshakeToken(null); setCart([]); onClose(); }} className="w-full bg-black text-white py-6 rounded-3xl text-[10px] font-black uppercase tracking-widest shadow-xl">Done</button>
              </div>
            ) : (
              <>
                <div className="space-y-4">
                  {severalItems && (
                    <p className="text-sm text-slate-600 bg-[#7851A9]/5 border border-[#7851A9]/10 rounded-2xl px-5 py-4">
                      <strong>Items are paid for one at a time for now.</strong> Choose the one to pay for first. The rest stay in your basket.
                    </p>
                  )}
                  {cart.map(item => (
                    <div key={item.product.id} className={`flex gap-4 items-center p-4 bg-slate-50 rounded-2xl border ${severalItems && item === payingFor ? 'border-[#7851A9] ring-2 ring-[#7851A9]/20' : 'border-slate-100'}`}>
                      {severalItems && (
                        <input
                          type="radio"
                          name="pay-for-item"
                          aria-label={`Pay for ${item.product.name}`}
                          checked={item === payingFor}
                          onChange={() => { setPayingForId(item.product.id); setCheckoutError(null); setAppliedCredits(0); }}
                          className="w-5 h-5 accent-[#7851A9] flex-shrink-0"
                        />
                      )}
                      {item.product.imageUrl
                        ? <img src={item.product.imageUrl} alt={item.product.name} className="w-16 h-16 rounded-xl object-cover" />
                        : <ImagePlaceholder label={item.product.name} className="w-16 h-16 rounded-xl" compact />}
                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between items-start">
                          <h4 className="font-black text-xs uppercase truncate">{item.product.name}</h4>
                          <button 
                            onClick={() => removeFromCart(item.product.id)}
                            className="text-slate-300 hover:text-red-500 transition-colors"
                          >
                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M6 18L18 6M6 6l12 12" /></svg>
                          </button>
                        </div>
                        <div className="flex items-center justify-between mt-2">
                          <p className="text-lg font-black italic tracking-tighter">${(item.product.price * (1 - policy.discountRate) * item.quantity).toFixed(2)}</p>
                          <div className="flex items-center bg-white border border-slate-200 rounded-xl overflow-hidden">
                            <button 
                              onClick={() => updateQuantity(item.product.id, item.quantity - 1)}
                              className="px-3 py-1 hover:bg-slate-50 text-slate-400 font-black"
                            >
                              -
                            </button>
                            <input aria-label="Quantity" 
                              type="number"
                              min="0"
                              value={item.quantity}
                              onChange={(e) => {
                                const val = parseInt(e.target.value);
                                if (!isNaN(val)) updateQuantity(item.product.id, val);
                              }}
                              className="w-10 py-1 text-[10px] font-black border-x border-slate-200 text-center outline-none focus:bg-slate-50 transition-colors [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                            <button 
                              onClick={() => updateQuantity(item.product.id, item.quantity + 1)}
                              className="px-3 py-1 hover:bg-slate-50 text-slate-400 font-black"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Nonprofit Disclosure (CCV Statutory Language) */}
                {selectedNonprofit && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-4 p-5 bg-[#7851A9]/5 rounded-[2rem] border border-[#7851A9]/10">
                      <div className="w-10 h-10 bg-[#7851A9] rounded-full flex items-center justify-center flex-shrink-0">
                        <svg className="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" /></svg>
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[10px] font-black text-[#7851A9] uppercase tracking-widest">Directed to</p>
                        <p className="text-sm font-black text-black truncate">{selectedNonprofit.name}</p>
                        <p className="text-[10px] font-black text-[#C2A76F]">
                          ${totals.accounting?.donationAmount ? totals.accounting.donationAmount.toFixed(2) : '0.00'} directed from this purchase
                        </p>
                      </div>
                    </div>
                    <p className="text-[9px] text-slate-400 leading-relaxed px-2">
                      By completing this purchase, you are directing ${totals.accounting?.donationAmount ? totals.accounting.donationAmount.toFixed(2) : '0.00'} to {selectedNonprofit.name} via Good Circles L3C. No portion of the purchase price is tax-deductible for the consumer. Good Circles L3C is a commercial co-venturer and not a charitable organization.
                    </p>
                  </div>
                )}

                <div className="space-y-6 bg-[#7851A9]/5 p-6 rounded-[2.5rem] border border-[#7851A9]/10">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-black uppercase tracking-tight text-[#7851A9]">Waive 10% Discount?</h4>
                      <p className="text-[10px] font-medium text-slate-500 italic">Contribute your savings to a community project.</p>
                    </div>
                    {/* Announced as an unnamed "button" before this. It decides
                        whether the member's 10% goes to a community project, so
                        it is one of the more consequential controls in checkout
                        to be operating blind. */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isDiscountWaived}
                      aria-label="Waive my 10% discount and contribute it to a community project"
                      onClick={() => setIsDiscountWaived(!isDiscountWaived)}
                      className={`w-14 h-8 rounded-full transition-all relative ${isDiscountWaived ? 'bg-[#7851A9]' : 'bg-slate-200'}`}
                    >
                      <div className={`absolute top-1 w-6 h-6 bg-white rounded-full transition-all ${isDiscountWaived ? 'left-7' : 'left-1'}`} />
                    </button>
                  </div>

                  {isDiscountWaived && (
                    <div className="space-y-3 animate-in fade-in slide-in-from-top-2 duration-300">
                      <label htmlFor="cartdrawer-select-community-initiative" className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Select Community Initiative</label>
                      <select id="cartdrawer-select-community-initiative" 
                        value={selectedProjectId}
                        onChange={(e) => setSelectedProjectId(e.target.value)}
                        className="w-full bg-white border border-[#CA9CE1]/30 rounded-xl px-4 py-3 text-xs font-bold outline-none focus:ring-2 focus:ring-[#7851A9]/20"
                      >
                        <option value="">General Community Fund</option>
                        {projects.map(p => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {currentUser && (currentUser.platformCredits || 0) > 0 && (
                  <div className="space-y-4 bg-black text-white p-6 rounded-[2.5rem] shadow-xl">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <BrandSubmark size={20} variant="WHITE" showCrown={false} />
                        <h4 className="text-sm font-black uppercase tracking-tight">Redeem Credits</h4>
                      </div>
                      <span className="text-[10px] font-black text-white/40 uppercase tracking-widest">${Number(currentUser.platformCredits ?? 0).toFixed(2)} Available</span>
                    </div>
                    
                    <div className="space-y-2">
                      <div className="flex justify-between text-[10px] font-black uppercase tracking-widest text-white/60">
                        <span>Amount to apply</span>
                        <span className="text-[#CA9CE1]">${appliedCredits.toFixed(2)}</span>
                      </div>
                      <input aria-label="Credits to apply to this order" 
                        type="range"
                        min="0"
                        max={Math.min(currentUser.platformCredits || 0, totals.totalMsrp + totals.tax)}
                        step="0.01"
                        value={appliedCredits}
                        onChange={(e) => setAppliedCredits(parseFloat(e.target.value))}
                        className="w-full h-1 bg-white/10 rounded-lg appearance-none cursor-pointer accent-[#CA9CE1]"
                      />
                    </div>
                    
                    <p className="text-[10px] font-medium text-white/40 italic">
                      Credits are applied to the subtotal before fees.
                    </p>
                  </div>
                )}

                <div className="space-y-6">
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest border-b pb-4">Payment Method</p>
                  <div className="grid grid-cols-1 gap-4">
                    {/* "Cash In-Person" was offered here and could not complete. It
                        issued the shopper a single-use QR code for a merchant to scan,
                        and the scan settled from the neighbour's custodial balance --
                        removed on 22 December as a money-transmitter trigger. Nothing
                        replaced it, so the merchant's end refused the scan and the
                        shopper was left holding a code nobody could take. Offering a
                        tender that cannot settle is worse than offering one fewer.

                        It comes back when in-person settles through Stripe Connect.
                        The default is already CARD (useCartStore), so removing the
                        card leaves the cart on the one method that works. */}
                    <PaymentCard 
                      active={paymentMethod === 'CARD'} 
                      onClick={() => setPaymentMethod('CARD')}
                      label="Debit/Credit Card" 
                      desc="Card processing is already included in the total below."
                    />
                    {CASH_PAYMENTS_LOCKED && (
                      <p className="text-xs text-slate-500 leading-relaxed px-2">{CASH_LOCKED_MESSAGE}</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
  
          {!handshakeToken && !handshakeError && cart.length > 0 && (
            <div className="p-5 sm:p-10 bg-slate-50 border-t border-slate-100 space-y-4 sm:space-y-6 sticky bottom-0">
              <div className="space-y-2">
                 <div className="flex justify-between text-xs font-bold text-slate-400 uppercase">
                    <span>Community Impact</span>
                    <span className="text-[#7851A9]">+${totals.accounting.donationAmount.toFixed(2)}</span>
                 </div>
                 {/*
                   * Dual pricing, not a surcharge. Card network rules tell the two
                   * apart by which price is posted: posting the cash price and
                   * adding a fee for card is a surcharge -- capped at 3% in the US,
                   * never allowed on debit cards, and refundable in full. Posting
                   * the card price and showing cash as a saving is neither.
                   *
                   * So the card figure is never rendered as "+$x". Paying cash is
                   * shown as money off, which is also what it is.
                   */}
                 {!CASH_PAYMENTS_LOCKED && paymentMethod === 'CARD' && totals.cardFee > 0 && (
                   <div className="flex justify-between text-xs font-bold text-slate-400 uppercase">
                      <span>Pay cash in person and save</span>
                      <span className="text-[#047857]">−${totals.cardFee.toFixed(2)}</span>
                   </div>
                 )}
                 {paymentMethod === 'CASH' && totals.accounting.feesSaved > 0 && (
                   <div className="flex justify-between text-xs font-bold text-slate-400 uppercase">
                      <span>Cash saving applied</span>
                      <span className="text-[#047857]">−${totals.accounting.feesSaved.toFixed(2)}</span>
                   </div>
                 )}
                 {appliedCredits > 0 && (
                   <div className="flex justify-between text-xs font-bold text-[#CA9CE1] uppercase">
                      <span>Credits Applied</span>
                      <span>-${appliedCredits.toFixed(2)}</span>
                   </div>
                 )}
                 {/*
                   * Sales tax, shown as its own line because it is the state's
                   * money and not Good Circles'. The cart used to compute this
                   * at 8.25% — not a Mississippi rate — against a total the
                   * server never charged. It is now the real figure: 7% in the
                   * Meridian corridor, 5% on food for human consumption.
                   */}
                 {totals.tax > 0 && (
                   <div className="flex justify-between text-xs font-bold text-slate-400 uppercase">
                      <span>Mississippi Sales Tax</span>
                      <span>+${totals.tax.toFixed(2)}</span>
                   </div>
                 )}
              </div>
              {/*
                * The refund basis, before payment rather than after.
                *
                * Stripe's dispute guidance asks for the refund policy AS IT
                * APPEARED AT CHECKOUT as evidence. A refund that returns less
                * than was paid is only defensible if the buyer was told here;
                * the same shortfall discovered later is what a cardholder
                * disputes, and a dispute costs the full order plus a $15 fee
                * whichever way it goes.
                */}
              {totals.accounting.donationAmount > 0 && (
                <p className="text-[11px] font-bold text-slate-500 leading-snug border-t border-slate-200 pt-4">
                  <span className="uppercase tracking-widest text-slate-400">If you return this</span><br />
                  We refund the price before card processing, less your community contribution of{' '}
                  ${totals.accounting.donationAmount.toFixed(2)}, which has already gone to{' '}
                  {selectedNonprofit?.name ?? 'your elected nonprofit'} and is not returned.
                  {paymentMethod === 'CARD' && totals.cardFee > 0 && (
                    <> The ${totals.cardFee.toFixed(2)} card cost is not returned either{CASH_PAYMENTS_LOCKED ? '.' : ' — paying cash in person avoids it.'}</>
                  )}
                </p>
              )}
              {(noCauseError || checkoutError) && (
                <p role="alert" className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
                  {noCauseError || (needsConfirmation
                    ? 'Please confirm your email address before you buy. Open the link we sent you, then come back and press Place Order. Your basket is saved.'
                    : checkoutError)}
                </p>
              )}
              {needsConfirmation && (
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" onClick={sendNewLink} className="border border-slate-300 text-slate-700 px-5 py-3 rounded-xl text-xs font-bold hover:border-black">Send me a new link</button>
                  {linkNote && <p role="status" className="text-sm text-slate-600 flex-1">{linkNote}</p>}
                </div>
              )}
              <div className="flex justify-between items-end">
                 <div>
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{severalItems ? `Total for ${payingFor?.product.name}` : 'Total to Pay'}</p>
                    <p className="text-4xl font-black italic tracking-tighter">${totals.totalPaid.toFixed(2)}</p>
                    {paymentMethod === 'CARD' && totals.cardFee > 0 && (
                      <p className="text-xs font-bold text-slate-500 mt-1">Includes ${totals.cardFee.toFixed(2)} card processing</p>
                    )}
                 </div>
                 <button 
                   onClick={handleCheckoutClick}
                   disabled={isProcessing}
                   className="bg-black text-white px-6 py-4 sm:px-10 sm:py-5 rounded-3xl text-[10px] font-black uppercase tracking-widest shadow-xl hover:bg-[#7851A9] transition-all disabled:opacity-30"
                 >
                   {isProcessing ? 'Processing...' : 'Place Order'}
                 </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
};

const PaymentCard = ({ active, onClick, label, desc, tag, tagColor }: any) => (
  <button 
    onClick={onClick}
    className={`p-6 rounded-3xl border-2 text-left transition-all relative overflow-hidden group ${active ? 'bg-white border-black shadow-xl ring-4 ring-black/5' : 'bg-slate-50 border-slate-100 hover:border-slate-200'}`}
  >
     <div className="flex justify-between items-start mb-2">
        <h4 className="font-black text-sm uppercase tracking-tight">{label}</h4>
        {tag && <span className={`px-2 py-1 rounded text-[10px] font-black text-white uppercase ${tagColor}`}>{tag}</span>}
     </div>
     <p className="text-xs text-slate-500 font-medium leading-relaxed italic">{desc}</p>
     {active && <div className="absolute -bottom-2 -right-2 w-8 h-8 bg-black rotate-45"></div>}
  </button>
);
