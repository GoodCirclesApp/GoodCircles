import React, { useEffect, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { showToast } from '../hooks/toast';

interface Preview {
  item: string; quantity: number; buyer: string; merchant: string; nonprofit: string;
  paid: number; toBuyer: number; salesTax: number; nonprofitKeeps: number; cardCostKept: number;
  fromMerchant: number; fromPlatform: number; merchantAlreadyPaid: boolean; canRestock: boolean;
  closesAt: string; allowed: boolean; why: string | null;
}

const money = (n: number) => `$${Number(n ?? 0).toFixed(2)}`;
const REASONS = ['Item returned', 'Item damaged or not as described', 'Could not fulfil the order', 'Service cancelled', 'Charged by mistake'];

/**
 * The one refund screen, used by merchants and by Good Circles.
 *
 * Every figure comes from the server, which also decides whether the refund is
 * allowed. Nothing here works out money for itself.
 */
export const RefundDialog: React.FC<{
  transactionId: string;
  as: 'MERCHANT' | 'PLATFORM';
  onClose: () => void;
  onRefunded: () => void;
}> = ({ transactionId, as, onClose, onRefunded }) => {
  const [p, setP] = useState<Preview | null>(null);
  const [reason, setReason] = useState('');
  const [other, setOther] = useState('');
  const [restock, setRestock] = useState(false);
  const [shortfall, setShortfall] = useState<string | null>(null);
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let gone = false;
    apiClient.get<Preview>(`/transactions/${transactionId}/refund-preview`)
      .then(r => { if (!gone) setP(r); })
      .catch(e => { if (!gone) setError(e?.message || 'This sale could not be loaded.'); });
    return () => { gone = true; };
  }, [transactionId]);

  // Keyboard: start inside the window, stay inside it, Escape closes, focus goes back.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyRef.current) close.current();
      if (e.key !== 'Tab' || !box.current) return;
      const f = [...box.current.querySelectorAll<HTMLElement>('button, input, select')].filter(x => !(x as HTMLButtonElement).disabled);
      if (!f.length) return;
      const at = document.activeElement;
      if (e.shiftKey && (at === f[0] || at === box.current)) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && at === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); before?.focus?.(); };
  }, []);

  const why = reason === 'OTHER' ? other.trim() : reason;
  const ready = !!p?.allowed && why.length >= 3 && !busy && (!shortfall || accept);

  const submit = async () => {
    if (!ready) return;
    setBusy(true); setError(null);
    try {
      const r = await apiClient.post<any>(`/transactions/${transactionId}/refund`, { reason: why, restock, acknowledgeShortfall: accept || undefined });
      const parts = [`${money(r.refunded)} is on its way back to ${p!.buyer}. They have been emailed.`];
      if (r.restocked) parts.push(`${r.restocked} back in stock.`);
      if (r.restockError) parts.push('The stock count was not updated. Do that under Inventory.');
      if (r.merchantReversalFailed) parts.push(`${p!.fromMerchant ? money(p!.fromMerchant) : 'The merchant share'} could not be taken back from the merchant yet. It is recorded as owed and comes out of their next payouts.`);
      showToast(parts.join(' '), r.merchantReversalFailed || r.restockError ? 'error' : 'success');
      onRefunded();
    } catch (e: any) {
      const message = e?.message || 'The refund did not go through.';
      if (as === 'PLATFORM' && /cannot be fully recovered/i.test(message)) setShortfall(message);
      else setError(message);
    } finally { setBusy(false); }
  };

  const Row = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
    <div className={`flex justify-between gap-6 ${strong ? 'text-base font-black text-black' : 'text-sm text-slate-600'}`}>
      <span>{label}</span><span className="shrink-0 tabular-nums">{value}</span>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[200] bg-black/50 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="refund-title" className="bg-white rounded-3xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-6 sm:p-8 space-y-6 text-left outline-none shadow-2xl">
        <div>
          <h2 id="refund-title" className="text-2xl font-black italic uppercase tracking-tighter">Refund a sale</h2>
          {p && <p className="text-sm text-slate-600 mt-1">{p.item}{p.quantity > 1 ? ` × ${p.quantity}` : ''}, bought by {p.buyer}{as === 'PLATFORM' ? ` from ${p.merchant}` : ''}</p>}
        </div>

        {!p && !error && <p className="text-sm text-slate-500">Loading this sale…</p>}
        {p && !p.allowed && <p role="alert" className="text-sm font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-2xl p-4">{p.why}</p>}

        {p?.allowed && (
          <>
            <div className="space-y-2 bg-slate-50 rounded-2xl p-5">
              <Row label="They paid" value={money(p.paid)} />
              <Row label={`Stays with ${p.nonprofit}`} value={`−${money(p.nonprofitKeeps)}`} />
              {p.cardCostKept > 0 && <Row label="Card processing, not returned" value={`−${money(p.cardCostKept)}`} />}
              <div className="border-t border-slate-200 pt-2"><Row strong label="Goes back to their card" value={money(p.toBuyer)} /></div>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">
              {as === 'MERCHANT' ? 'Your share of this sale was' : `${p.merchant}'s share of this sale was`} {money(p.fromMerchant)}.{' '}
              {p.merchantAlreadyPaid
                ? 'It has already been paid out, so it will be taken back.'
                : 'It has not been paid out yet, so it simply will not be sent.'}
              {as === 'PLATFORM' && ` Good Circles gives back its ${money(p.fromPlatform)} fee. The merchant will be emailed.`}
            </p>

            <div className="space-y-2">
              <label htmlFor="refund-reason" className="block text-sm font-bold">Why are you refunding this?</label>
              <select id="refund-reason" value={reason} onChange={e => setReason(e.target.value)} className="w-full border border-slate-300 rounded-xl px-4 py-3 text-base bg-white">
                <option value="">Choose a reason</option>
                {REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                <option value="OTHER">Something else</option>
              </select>
              {reason === 'OTHER' && (
                <input value={other} onChange={e => setOther(e.target.value)} maxLength={300} aria-label="Your reason" placeholder="Say what happened" className="w-full border border-slate-300 rounded-xl px-4 py-3 text-base" />
              )}
            </div>

            {p.canRestock && (
              <label className="flex items-start gap-3 text-sm text-slate-700">
                <input type="checkbox" checked={restock} onChange={e => setRestock(e.target.checked)} className="mt-0.5 w-5 h-5 accent-[#7851A9]" />
                <span>I have the item back and it can be sold again. Return it to my stock count.</span>
              </label>
            )}

            {shortfall && (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-3 text-sm text-amber-900">
                <p>{shortfall}</p>
                <label className="flex items-start gap-3 font-bold">
                  <input type="checkbox" checked={accept} onChange={e => setAccept(e.target.checked)} className="mt-0.5 w-5 h-5" />
                  <span>Refund the customer anyway. Good Circles covers the difference.</span>
                </label>
              </div>
            )}
          </>
        )}

        {error && <p role="alert" className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-2xl p-4">{error}</p>}

        <div className="flex gap-3">
          <button type="button" onClick={onClose} disabled={busy} className="flex-1 border border-slate-300 rounded-xl py-3 text-sm font-bold disabled:opacity-50">{p?.allowed ? 'Cancel' : 'Close'}</button>
          {p?.allowed && (
            <button type="button" onClick={submit} disabled={!ready} className="flex-[2] bg-[#7851A9] text-white rounded-xl py-3 text-sm font-bold disabled:opacity-40">
              {busy ? 'Refunding…' : `Refund ${money(p.toBuyer)}`}
            </button>
          )}
        </div>
        {p?.allowed && <p className="text-xs text-slate-500">This covers the whole order and cannot be undone.</p>}
      </div>
    </div>
  );
};
