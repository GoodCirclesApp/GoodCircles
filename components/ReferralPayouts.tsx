import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { apiClient } from '../services/apiClient';

/**
 * What Good Circles owes nonprofits for the merchants they recruited, and the
 * record of paying it.
 *
 * This screen does not move money and says so. Good Circles sends the payment
 * from its own bank account; an administrator then records here that it was
 * sent, with the bank's own confirmation number. The platform never holds or
 * routes anyone else's funds -- that is the distinction that keeps this out of
 * money-transmitter territory, and it is why the custodial wallet was removed.
 *
 * Payee bank details are deliberately absent. They live with the nonprofit's
 * onboarding paperwork; this system holds a name and a contact address only.
 */

interface Coverage {
  platformFeesEarned: string;
  bonusesAlreadyPaid: string;
  cumulativeAfterPaying: string;
  headroom: string;
  covered: boolean;
}

interface OwedPayout {
  id: string;
  amount: string;
  earnedAt: string;
  tierName: string;
  nonprofitFundingAtPayout: string;
  nonprofit: { id: string; orgName: string; contactEmail: string | null };
  referredMerchant: { id: string; businessName: string };
  coverage: Coverage;
}

const money = (v: string | number) =>
  `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const ReferralPayouts: React.FC = () => {
  const [owed, setOwed] = useState<OwedPayout[]>([]);
  const [totalOwed, setTotalOwed] = useState('0.00');
  const [basis, setBasis] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const [active, setActive] = useState<OwedPayout | null>(null);
  const [method, setMethod] = useState<'ACH' | 'CHECK' | 'WIRE' | 'OTHER'>('ACH');
  const [reference, setReference] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    apiClient
      .get<{ owed: OwedPayout[]; totalOwed: string; basis: string }>('/admin/referrals/payouts/owed')
      .then(d => {
        setOwed(d.owed ?? []);
        setTotalOwed(d.totalOwed ?? '0.00');
        setBasis(d.basis ?? '');
        setLoadFailed(false);
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const closeDialog = () => {
    setActive(null);
    setReference('');
    setOverrideReason('');
    setFormError(null);
    setConfirmed(false);
    setMethod('ACH');
  };

  const submit = async () => {
    if (!active) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await apiClient.post<{ amount: string; nonprofitOrgName: string }>(
        `/admin/referrals/payouts/${active.id}/mark-paid`,
        {
          method,
          reference: reference.trim(),
          expectedAmount: active.amount,
          ...(active.coverage.covered ? {} : { overrideReason: overrideReason.trim() }),
        },
      );
      setDone(`Recorded ${money(res.amount)} paid to ${res.nonprofitOrgName}.`);
      closeDialog();
      load();
    } catch (err: any) {
      // The server refuses on state, not on form shape: already settled, the
      // amount moved, or a shortfall with no reason given. Show what it said.
      setFormError(err?.message ?? 'That could not be recorded. Nothing was changed.');
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit =
    reference.trim().length >= 3 &&
    confirmed &&
    (active?.coverage.covered || overrideReason.trim().length >= 10);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-black uppercase tracking-widest">Referral bonuses owed</h3>
          <p className="text-[11px] font-medium text-slate-500 mt-1 max-w-2xl">{basis}</p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <div className="text-right">
            <div className="text-[9px] font-black uppercase tracking-widest text-slate-400">Total owed</div>
            <div className="text-lg font-black">{money(totalOwed)}</div>
          </div>
          <button onClick={load} aria-label="Refresh" className="p-2 rounded-xl hover:bg-slate-100 transition-colors">
            <RefreshCw className={`w-4 h-4 text-slate-400 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {done && (
        <div className="flex items-start gap-2 p-4 rounded-2xl bg-emerald-50 border border-emerald-100">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
          <p className="text-xs font-bold text-emerald-800">{done}</p>
        </div>
      )}

      {loadFailed ? (
        <div className="p-8 text-center space-y-3 bg-slate-50 rounded-2xl">
          <p className="text-xs font-bold text-slate-600">
            The list of owed bonuses could not be loaded. This is not the same as nothing being owed.
          </p>
          <button onClick={load} className="text-[10px] font-black uppercase tracking-widest text-[#7851A9]">
            Try again
          </button>
        </div>
      ) : loading ? (
        <div className="py-12 text-center text-slate-400 text-xs font-bold">Loading…</div>
      ) : owed.length === 0 ? (
        <div className="py-12 text-center text-slate-400 text-xs font-bold">
          Nothing is owed right now.
        </div>
      ) : (
        <div className="space-y-3">
          {owed.map(p => (
            <div key={p.id} className="p-5 bg-white rounded-2xl border border-slate-100 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-sm font-black truncate">{p.nonprofit.orgName}</div>
                  <div className="text-[11px] font-medium text-slate-500 mt-0.5">
                    {p.tierName} · referred {p.referredMerchant.businessName}
                  </div>
                  {p.nonprofit.contactEmail && (
                    <div className="text-[10px] font-medium text-slate-400 mt-0.5">{p.nonprofit.contactEmail}</div>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xl font-black">{money(p.amount)}</div>
                  <div className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                    earned {new Date(p.earnedAt).toLocaleDateString()}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 text-[10px] font-bold p-3 bg-slate-50 rounded-xl">
                <div>
                  <div className="text-slate-400 uppercase tracking-widest">Platform fees earned</div>
                  <div className="text-xs font-black">{money(p.coverage.platformFeesEarned)}</div>
                </div>
                <div>
                  <div className="text-slate-400 uppercase tracking-widest">Bonuses after paying</div>
                  <div className="text-xs font-black">{money(p.coverage.cumulativeAfterPaying)}</div>
                </div>
                <div>
                  <div className="text-slate-400 uppercase tracking-widest">
                    {p.coverage.covered ? 'Left over' : 'Shortfall'}
                  </div>
                  <div className={`text-xs font-black ${p.coverage.covered ? 'text-emerald-600' : 'text-red-600'}`}>
                    {money(Math.abs(Number(p.coverage.headroom)))}
                  </div>
                </div>
              </div>

              {!p.coverage.covered && (
                <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-100">
                  <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                  <p className="text-[11px] font-bold text-amber-800">
                    This merchant has not yet earned Good Circles enough to cover this bonus. You can still pay
                    it, but you will be asked why.
                  </p>
                </div>
              )}

              <button
                onClick={() => { setActive(p); setDone(null); }}
                className="w-full py-3 bg-black text-white rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-colors"
              >
                Record a payment
              </button>
            </div>
          ))}
        </div>
      )}

      {active && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-white rounded-3xl p-6 w-full max-w-md space-y-4 max-h-[90vh] overflow-y-auto">
            <div>
              <h4 className="text-sm font-black uppercase tracking-widest">Record a payment</h4>
              <p className="text-[11px] font-medium text-slate-500 mt-1">
                {money(active.amount)} to {active.nonprofit.orgName}. Send the money from the Good Circles bank
                account first, then record it here. This screen does not transfer anything.
              </p>
            </div>

            <div className="space-y-1">
              <label htmlFor="gc-payout-method" className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                How it was sent
              </label>
              <select
                id="gc-payout-method"
                value={method}
                onChange={e => setMethod(e.target.value as typeof method)}
                className="w-full p-3 bg-slate-50 rounded-xl text-xs font-bold border-none"
              >
                <option value="ACH">ACH transfer</option>
                <option value="CHECK">Check</option>
                <option value="WIRE">Wire</option>
                <option value="OTHER">Other</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="gc-payout-ref" className="text-[9px] font-black uppercase tracking-widest text-slate-400">
                Confirmation number from your bank
              </label>
              <input
                id="gc-payout-ref"
                value={reference}
                onChange={e => setReference(e.target.value)}
                placeholder="e.g. ACH-20261223-0041"
                className="w-full p-3 bg-slate-50 rounded-xl text-xs font-bold border-none"
              />
              <p className="text-[10px] font-medium text-slate-400">
                Never enter an account or routing number. This system does not store them.
              </p>
            </div>

            {!active.coverage.covered && (
              <div className="space-y-1">
                <label htmlFor="gc-payout-reason" className="text-[9px] font-black uppercase tracking-widest text-amber-700">
                  Why pay this despite the shortfall
                </label>
                <textarea
                  id="gc-payout-reason"
                  value={overrideReason}
                  onChange={e => setOverrideReason(e.target.value)}
                  rows={3}
                  className="w-full p-3 bg-amber-50 rounded-xl text-xs font-bold border border-amber-100"
                />
                <p className="text-[10px] font-medium text-slate-400">
                  Recorded in the audit log with your name. At least 10 characters.
                </p>
              </div>
            )}

            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={e => setConfirmed(e.target.checked)}
                className="mt-0.5"
              />
              <span className="text-[11px] font-bold text-slate-600">
                I have already sent {money(active.amount)} from the Good Circles bank account.
              </span>
            </label>

            {formError && (
              <p className="text-[11px] font-bold text-red-600 p-3 bg-red-50 rounded-xl">{formError}</p>
            )}

            <div className="flex gap-2 pt-1">
              <button
                onClick={closeDialog}
                disabled={submitting}
                className="flex-1 py-3 bg-slate-100 rounded-xl text-[10px] font-black uppercase tracking-widest disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                onClick={submit}
                disabled={!canSubmit || submitting}
                className="flex-1 py-3 bg-black text-white rounded-xl text-[10px] font-black uppercase tracking-widest disabled:opacity-40"
              >
                {submitting ? 'Recording…' : 'Record as paid'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
