import React, { useEffect, useState } from 'react';
import { CreditCard, CheckCircle2, Clock, ShieldCheck, ShieldAlert } from 'lucide-react';
import { nonprofitService } from '../services/nonprofitService';
import { StripeOnboardingCard } from './StripeOnboardingCard';

interface Payout {
  id: string;
  amount: number;
  date: string;
  status: string;
  method: string;
}

const money = (n: number) => '$' + (n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const NonprofitPayouts: React.FC = () => {
  const [payouts, setPayouts] = useState<Payout[]>([]);
  // Readiness, NOT 'an account exists'. An account id is created the moment
  // onboarding starts, so the old isConnected check showed "Stripe Connected"
  // to an organization that had abandoned the form and could not be paid.
  // `ready` is tri-state on purpose: merchantService documents that isReady
  // null means Stripe could not be REACHED, which is deliberately distinct from
  // a setup the organisation has not finished. Collapsing it to false told a
  // nonprofit it had unfinished paperwork when the truth was an outage.
  const [ready, setReady] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  // A payout history that failed to load is not an organisation that has been
  // paid nothing. `.catch(() => [])` made those identical, and the totals then
  // reduced to $0.00 and were presented as a statement of fact about its
  // finances.
  const [payoutsFailed, setPayoutsFailed] = useState(false);

  useEffect(() => {
    Promise.all([
      nonprofitService.getPayouts().then(
        (p) => ({ ok: true as const, p }),
        () => ({ ok: false as const, p: [] as any[] }),
      ),
      nonprofitService.getStripeStatus().catch(() => ({ isReady: null } as any)),
    ])
      .then(([res, s]: any) => {
        setPayouts(Array.isArray(res.p) ? res.p : []);
        setPayoutsFailed(!res.ok);
        setReady(s?.isReady === true ? true : s?.isReady === false ? false : null);
      })
      .finally(() => setLoading(false));
  }, []);

  const totalPaid = payouts.filter((p) => p.status === 'PAID').reduce((s, p) => s + Number(p.amount), 0);
  const totalPending = payouts.filter((p) => p.status === 'PENDING').reduce((s, p) => s + Number(p.amount), 0);

  return (
    <div className="space-y-10">
      <StripeOnboardingCard role="nonprofit" />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-10">
        <div className="lg:col-span-2 bg-white p-12 rounded-[4rem] border border-slate-100 shadow-sm relative overflow-hidden">
          <div className="absolute top-0 right-0 p-16 opacity-5">
            <CreditCard size={200} />
          </div>
          <div className="relative z-10">
            <div className="flex justify-between items-start mb-12">
              <div>
                <h3 className="text-3xl font-black italic uppercase tracking-tighter mb-2">Payout Hub</h3>
                <p className="text-slate-400 text-xs font-medium">Automated fund distribution via Stripe Connect</p>
              </div>
              {ready === true ? (
                <div className="px-6 py-3 bg-emerald-50 text-emerald-600 rounded-2xl border border-emerald-100 flex items-center gap-3">
                  <ShieldCheck size={18} />
                  <span className="text-[10px] font-black uppercase tracking-widest">Ready for payouts</span>
                </div>
              ) : ready === null ? (
                <div className="px-6 py-3 bg-slate-50 text-slate-500 rounded-2xl border border-slate-200 flex items-center gap-3">
                  <ShieldAlert size={18} />
                  <span className="text-[10px] font-black uppercase tracking-widest">Payout status unavailable</span>
                </div>
              ) : (
                <div className="px-6 py-3 bg-amber-50 text-amber-600 rounded-2xl border border-amber-100 flex items-center gap-3">
                  <ShieldAlert size={18} />
                  <span className="text-[10px] font-black uppercase tracking-widest">Setup unfinished</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
              <div className="bg-slate-50 p-8 rounded-[2.5rem] border border-slate-100">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Pending Payout</p>
                <p className="text-4xl font-black tracking-tighter text-[#7851A9]">{money(totalPending)}</p>
                <p className="text-[10px] font-medium text-slate-400 mt-4 italic">
                  {totalPending > 0 ? 'Scheduled for your next payout date' : 'No funds pending yet'}
                </p>
              </div>
              <div className="bg-slate-50 p-8 rounded-[2.5rem] border border-slate-100">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Total Paid Out</p>
                <p className="text-4xl font-black tracking-tighter">{money(totalPaid)}</p>
                <p className="text-[10px] font-medium text-slate-400 mt-4 italic">Since joining Good Circles</p>
              </div>
            </div>
          </div>
        </div>

        <div className="bg-black text-white p-12 rounded-[4rem] shadow-2xl space-y-8">
          <h4 className="text-xl font-black italic uppercase tracking-tighter">Stripe Settings</h4>
          <p className="text-slate-400 text-xs font-medium leading-relaxed italic">
            {ready === true
              ? 'Your bank account, tax information and payout schedule are managed on Stripe.'
              : ready === null
              ? 'We could not reach Stripe just now, so we cannot tell you whether your payout setup is complete. This is not a decision about your account.'
              : 'Funds route to you automatically as neighbors who chose your cause make purchases — once Stripe setup is finished above.'}
          </p>
          <div className="space-y-4 pt-4">
            <p className="text-[10px] font-black uppercase tracking-widest text-white/50 leading-relaxed">
              Use the Payouts panel above to start or finish Stripe setup.
            </p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-[3rem] border border-slate-100 shadow-sm overflow-hidden">
        <div className="p-10 border-b border-slate-50">
          <h3 className="text-xl font-black uppercase tracking-tight">Payout History</h3>
          <p className="text-slate-400 text-xs font-medium">Detailed log of all funds received</p>
        </div>
        {loading ? (
          <div className="py-16 text-center text-slate-400 text-xs font-black uppercase tracking-widest">Loading…</div>
        ) : payoutsFailed ? (
          <div className="py-16 px-8 text-center">
            <p className="text-red-700 font-black uppercase tracking-widest">Payout history could not be loaded</p>
            <p className="text-slate-500 text-sm mt-2 max-w-md mx-auto">
              The figures above are not a record of what your organization has received. Please reload, and tell us
              if it keeps happening.
            </p>
          </div>
        ) : payouts.length === 0 ? (
          <div className="py-16 px-8 text-center">
            <p className="text-[#7851A9] font-black uppercase tracking-widest">No payouts yet</p>
            <p className="text-slate-400 text-sm mt-2 max-w-md mx-auto">
              Your payout history will appear here once your community's contributions are disbursed to your connected
              bank account.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="bg-slate-50/50">
                  <th className="px-10 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest">Amount</th>
                  <th className="px-10 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest">Date</th>
                  <th className="px-10 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest">Method</th>
                  <th className="px-10 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {payouts.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/50 transition-colors">
                    <td className="px-10 py-8 font-black text-lg">{money(Number(p.amount))}</td>
                    <td className="px-10 py-8 text-sm font-bold text-slate-500">{new Date(p.date).toLocaleDateString()}</td>
                    <td className="px-10 py-8 text-xs font-medium text-slate-400 italic">{p.method}</td>
                    <td className="px-10 py-8">
                      <div className="flex items-center gap-3">
                        {p.status === 'PAID' ? <CheckCircle2 className="text-emerald-500" size={16} /> : <Clock className="text-amber-500" size={16} />}
                        <span className={`text-[10px] font-black uppercase tracking-widest ${p.status === 'PAID' ? 'text-emerald-500' : 'text-amber-500'}`}>{p.status}</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
