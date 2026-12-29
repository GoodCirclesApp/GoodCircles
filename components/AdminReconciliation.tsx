import React, { useEffect, useState } from 'react';
import { apiClient } from '../services/apiClient';

/**
 * Reconciliation: deciding which part of the Stripe balance belongs to whom.
 *
 * The platform balance is not Good Circles' money. Under separate charges and
 * transfers the whole of every card sale lands there, and only a sliver is
 * revenue. The rest is owed — to Mississippi, to merchants waiting out their
 * return window, and back to Stripe for the cost of taking the card.
 *
 * This screen exists so that "how much of this is actually mine" has an answer
 * before money is moved, rather than after.
 */

type Bucket = {
  key: string;
  label: string;
  amount: string;
  meaning: string;
  status: 'MOVE_TO_RELAY' | 'STAYS_IN_STRIPE' | 'ALREADY_GONE';
  destination: string | null;
};

type Pending = {
  periodStart: string | null;
  periodEnd: string;
  transactionCount: number;
  grossCollected: string;
  buckets: Bucket[];
  unallocated: string;
  mustStayInStripe: string;
  movableToRelay: string;
  refundWindowDays: number;
  refundableTransactionCount: number;
  merchantPaid: string;
  nonprofitPaid: string;
  stripeAvailable: string | null;
  stripePending: string | null;
  stripeSurplus: string | null;
  stripeError: string | null;
  lastClosedAt: string | null;
};

type Period = {
  id: string;
  periodStart: string | null;
  periodEnd: string;
  transactionCount: number;
  grossCollected: string;
  platformFee: string;
  salesTax: string;
  merchantHeld: string;
  relayTransfersDone: boolean;
  relayNote: string | null;
  closedAt: string;
};

const money = (v: string | null | undefined) =>
  v == null ? '—' : `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const when = (v: string | null) =>
  v ? new Date(v).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

/**
 * Goes through the shared apiClient rather than a hand-rolled fetch.
 *
 * Doing it by hand here read the token from the wrong localStorage key and the
 * screen answered "Access token required" on every load. The shared client also
 * refreshes an expired token and retries, which matters for a page somebody
 * leaves open while they work through transfers in another tab.
 */
const api = {
  get: <T,>(path: string) => apiClient.get<T>(`/admin${path}`),
  post: <T,>(path: string, body: any = {}) => apiClient.post<T>(`/admin${path}`, body),
};

/**
 * The column says what may be DONE with an amount, not merely whose it is.
 * Three plain states, because "Move to" on every row told you to pay out money
 * that had already gone to Stripe or had to stay to fund its own transfer.
 */
const STATUS: Record<string, { text: string; className: string }> = {
  MOVE_TO_RELAY:   { text: 'Move to Relay',   className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  STAYS_IN_STRIPE: { text: 'Stays in Stripe', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  ALREADY_GONE:    { text: 'Already gone',    className: 'bg-slate-100 text-slate-500 border-slate-200' },
};

export function AdminReconciliation() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [history, setHistory] = useState<Period[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [relayDone, setRelayDone] = useState(false);
  const [note, setNote] = useState('');

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, h] = await Promise.all([
        api.get<Pending>('/reconciliation/pending'),
        api.get<Period[]>('/reconciliation/history'),
      ]);
      setPending(p);
      setHistory(h);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const close = async () => {
    if (!pending) return;
    const ok = window.confirm(
      `Close the period up to ${when(pending.periodEnd)}?\n\n` +
      `${pending.transactionCount} sales, ${money(pending.grossCollected)} collected.\n\n` +
      `This cannot be undone. The next reconcile will start from here.`,
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/reconciliation/close', {
        relayTransfersDone: relayDone,
        relayNote: note || undefined,
      });
      setRelayDone(false);
      setNote('');
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const markDone = async (id: string) => {
    setBusy(true);
    try {
      await api.post(`/reconciliation/${id}/relay-done`, {});
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="p-8 text-slate-400">Working out what is unreconciled…</div>;

  const surplus = pending?.stripeSurplus != null ? Number(pending.stripeSurplus) : null;
  const unallocated = pending ? Number(pending.unallocated) : 0;

  return (
    <div className="p-6 max-w-5xl">
      <h2 className="text-2xl font-black uppercase tracking-tight">Reconciliation</h2>
      <p className="mt-1 text-sm text-slate-500">
        Your Stripe balance is not all yours. This splits it by whose money it is,
        so you can move it into the right Relay accounts before spending any.
      </p>

      {error && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* ── The one number that matters most ───────────────────────────── */}
      {pending?.stripeError ? (
        <div className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <strong>Stripe balance unknown.</strong> {pending.stripeError}
          <div className="mt-1">
            The split below is still correct — it comes from your own sales records —
            but it has not been checked against what Stripe is actually holding.
          </div>
        </div>
      ) : surplus != null && (
        <div
          className={`mt-6 rounded-lg border p-4 ${
            surplus < 0
              ? 'border-red-300 bg-red-50'
              : 'border-emerald-200 bg-emerald-50'
          }`}
        >
          <div className="text-[11px] font-black uppercase tracking-wide text-slate-500">
            Stripe balance vs what is owed out of it
          </div>
          <div className={`mt-1 text-3xl font-black ${surplus < 0 ? 'text-red-700' : 'text-emerald-800'}`}>
            {money(String(surplus))}
          </div>
          <div className="mt-1 text-sm text-slate-600">
            {surplus < 0 ? (
              <>
                <strong>The balance cannot cover what has to stay in it.</strong>
                Merchant funds, failed nonprofit transfers and still-refundable tax
                and fees exceed what Stripe is holding. Do not move anything out
                until this is understood.
              </>
            ) : (
              <>
                Available {money(pending?.stripeAvailable)} · pending{' '}
                {money(pending?.stripePending)}. What remains once{' '}
                {money(pending?.mustStayInStripe)} that has to stay in Stripe is set
                aside. Of that remainder, <strong>{money(pending?.movableToRelay)}</strong>{' '}
                is settled and payable out to Relay now.
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Unreconciled period ────────────────────────────────────────── */}
      <div className="mt-6 rounded-xl border border-slate-200 p-5">
        <div className="flex items-baseline justify-between">
          <h3 className="font-black uppercase text-sm tracking-wide">Unreconciled</h3>
          <div className="text-xs text-slate-500">
            {pending?.periodStart ? `since ${when(pending.periodStart)}` : 'from the beginning'}
            {' · '}{pending?.transactionCount ?? 0} card sales
          </div>
        </div>

        <div className="mt-1 text-2xl font-black">{money(pending?.grossCollected)}</div>
        <div className="text-xs text-slate-500">collected from buyers</div>

        <table className="mt-4 w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
              <th className="pb-2">Purpose</th>
              <th className="pb-2">What it is</th>
              <th className="pb-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {pending?.buckets.map((b) => (
              <tr key={b.key} className="border-t border-slate-100 align-top">
                <td className="py-2 pr-3">
                  <div className="font-semibold">{b.label}</div>
                  <div className="text-xs text-slate-500">{b.meaning}</div>
                </td>
                <td className="py-2 pr-3 whitespace-nowrap">
                  <span className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-semibold ${STATUS[b.status]?.className ?? ''}`}>
                    {STATUS[b.status]?.text ?? b.status}
                  </span>
                  {b.destination && (
                    <div className="mt-1 text-xs text-slate-500">&rarr; {b.destination}</div>
                  )}
                </td>
                <td className="py-2 text-right font-mono">{money(b.amount)}</td>
              </tr>
            ))}
            <tr className="border-t border-slate-200">
              <td className="py-2 text-slate-500" colSpan={2}>
                Already transferred out (merchants and nonprofits)
              </td>
              <td className="py-2 text-right font-mono text-slate-500">
                {money(String(Number(pending?.merchantPaid ?? 0) + Number(pending?.nonprofitPaid ?? 0)))}
              </td>
            </tr>
          </tbody>
        </table>

        {(pending?.refundableTransactionCount ?? 0) > 0 && (
          <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
            <strong>{pending?.refundableTransactionCount} sale
            {pending?.refundableTransactionCount === 1 ? ' is' : 's are'} still inside the{' '}
            {pending?.refundWindowDays}-day refund window.</strong> A refund returns the
            buyer their tax and the platform fee as well as the merchant's share, so
            those amounts are held here rather than offered as payable. They become
            payable on their own once the window closes.
          </div>
        )}

        {Math.abs(unallocated) >= 0.01 && (
          <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            <strong>{money(pending?.unallocated)} unaccounted for.</strong> Every dollar
            collected should land in one of the rows above. A difference means a sale is
            recorded in a shape this split does not expect — worth finding before you
            move money.
          </div>
        )}
      </div>

      {/* ── Close ──────────────────────────────────────────────────────── */}
      <div className="mt-6 rounded-xl border border-slate-200 p-5">
        <h3 className="font-black uppercase text-sm tracking-wide">Close this period</h3>
        <p className="mt-1 text-sm text-slate-600">
          Pay out and split only the rows marked <strong>Move to Relay</strong>, then
          close. The rest either has to stay in Stripe or has already left it. Closing
          records these figures and starts the next period here, so nothing is counted
          twice.
        </p>

        <label className="mt-3 flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={relayDone}
            onChange={(e) => setRelayDone(e.target.checked)}
            className="mt-1"
          />
          <span>I have made these transfers in Relay</span>
        </label>

        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional note — reference numbers, anything you adjusted by hand"
          className="mt-3 w-full rounded border border-slate-200 p-2 text-sm"
          rows={2}
        />

        <button
          onClick={close}
          disabled={busy || !pending || pending.transactionCount === 0}
          className="mt-3 rounded-lg bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
        >
          {busy ? 'Closing…' : 'Close period'}
        </button>
        {pending?.transactionCount === 0 && (
          <span className="ml-3 text-sm text-slate-500">Nothing new to reconcile.</span>
        )}
      </div>

      {/* ── History ────────────────────────────────────────────────────── */}
      <div className="mt-6 rounded-xl border border-slate-200 p-5">
        <h3 className="font-black uppercase text-sm tracking-wide">Closed periods</h3>
        {history.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">None yet.</p>
        ) : (
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                <th className="pb-2">Closed</th>
                <th className="pb-2 text-right">Sales</th>
                <th className="pb-2 text-right">Collected</th>
                <th className="pb-2 text-right">Tax</th>
                <th className="pb-2 text-right">Yours</th>
                <th className="pb-2">Relay</th>
              </tr>
            </thead>
            <tbody>
              {history.map((p) => (
                <tr key={p.id} className="border-t border-slate-100">
                  <td className="py-2">{when(p.closedAt)}</td>
                  <td className="py-2 text-right">{p.transactionCount}</td>
                  <td className="py-2 text-right font-mono">{money(p.grossCollected)}</td>
                  <td className="py-2 text-right font-mono">{money(p.salesTax)}</td>
                  <td className="py-2 text-right font-mono">{money(p.platformFee)}</td>
                  <td className="py-2">
                    {p.relayTransfersDone ? (
                      <span className="text-emerald-700">done</span>
                    ) : (
                      <button
                        onClick={() => markDone(p.id)}
                        disabled={busy}
                        className="text-xs underline text-slate-600 disabled:opacity-40"
                      >
                        mark done
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export default AdminReconciliation;
