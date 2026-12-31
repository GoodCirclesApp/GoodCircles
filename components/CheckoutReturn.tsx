import React, { useEffect, useState } from 'react';
import { marketplaceService, CheckoutStatus } from '../services/marketplaceService';
import { CartItem } from '../types';

/**
 * Where a shopper lands after Stripe's payment page.
 *
 * Stripe sends them to /checkout/success or /checkout/cancel. Neither address
 * was handled, so someone who had just paid arrived on the ordinary home screen
 * with no confirmation of any kind, and someone who backed out was told nothing
 * either. This says plainly which of the two happened.
 *
 * The paid item leaves the basket only once the server confirms the sale.
 */
interface Props {
  setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  onOpenBasket: () => void;
}

const POLL_MS = 2000;
const MAX_POLLS = 10;

const readReturn = (): { kind: 'success' | 'cancel'; sessionId: string } | null => {
  if (typeof window === 'undefined') return null;
  const path = window.location.pathname.replace(/\/+$/, '');
  const sessionId = new URLSearchParams(window.location.search).get('session_id') ?? '';
  if (path === '/checkout/success') return { kind: 'success', sessionId };
  if (path === '/checkout/cancel') return { kind: 'cancel', sessionId };
  return null;
};

export const CheckoutReturn: React.FC<Props> = ({ setCart, onOpenBasket }) => {
  const [arrival] = useState(readReturn);
  const [open, setOpen] = useState(!!arrival);
  const [status, setStatus] = useState<CheckoutStatus | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const order = new URLSearchParams(window.location.search).get('order');
    if (arrival?.kind === 'cancel' && order) marketplaceService.releaseCheckout(order).catch(() => {});
    if (arrival?.kind !== 'success') return;
    let stopped = false;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      polls += 1;
      try {
        const s = await marketplaceService.checkoutStatus(arrival.sessionId);
        if (stopped) return;
        setStatus(s);
        if (s.status === 'COMPLETED') {
          setCart(prev => prev.filter(i => i.product.id !== s.productServiceId));
          return;
        }
      } catch {
        /* try again below; the message on screen stays "confirming" */
      }
      if (stopped) return;
      if (polls >= MAX_POLLS) setSlow(true);
      else timer = setTimeout(check, POLL_MS);
    };
    check();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
    // Runs once for the page the shopper arrived on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!open || !arrival) return null;

  const close = () => {
    setOpen(false);
    // Drop the address so a refresh does not show this again.
    try { window.history.replaceState({}, '', '/'); } catch { /* cosmetic only */ }
  };

  const paid = status?.status === 'COMPLETED';
  const heading = arrival.kind === 'cancel' ? 'Payment not completed' : paid ? 'Thank you' : 'Confirming your payment';

  return (
    <div className="fixed inset-0 z-[210] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md" role="dialog" aria-modal="true" aria-labelledby="checkout-return-title">
      <div className="bg-white w-full max-w-md rounded-[2.5rem] p-8 sm:p-10 shadow-2xl space-y-6" aria-live="polite">
        <h2 id="checkout-return-title" className="text-3xl font-black italic uppercase tracking-tighter">{heading}</h2>
        {arrival.kind === 'cancel' && (
          <p className="text-base text-slate-600">You have not been charged. Everything is still in your basket for when you are ready.</p>
        )}
        {arrival.kind === 'success' && paid && status && (
          <div className="space-y-3 text-base text-slate-600">
            <p>Your payment of <strong>${status.amountCharged.toFixed(2)}</strong> for {status.productName} from {status.merchantName} went through.</p>
            <p><strong>${status.nonprofitShare.toFixed(2)}</strong> of it goes to {status.nonprofitName}.</p>
            <p>A receipt is on its way to your email.</p>
          </div>
        )}
        {arrival.kind === 'success' && !paid && (
          <p className="text-base text-slate-600">
            {slow
              ? 'This is taking longer than usual. Please do not pay again. Your receipt will arrive by email as soon as the payment is confirmed, and the order will appear in your order history.'
              : 'One moment while we confirm this with the card processor.'}
          </p>
        )}
        <div className="flex flex-col sm:flex-row gap-3">
          {arrival.kind === 'cancel' && (
            <button onClick={() => { close(); onOpenBasket(); }} className="flex-1 bg-black text-white py-4 rounded-2xl text-xs font-black uppercase tracking-widest hover:bg-[#7851A9]">Back to basket</button>
          )}
          <button onClick={close} className="flex-1 border border-slate-200 text-slate-600 py-4 rounded-2xl text-xs font-black uppercase tracking-widest hover:border-black">
            {arrival.kind === 'cancel' ? 'Keep shopping' : 'Done'}
          </button>
        </div>
      </div>
    </div>
  );
};
