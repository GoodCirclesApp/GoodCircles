import React, { useState, useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { adminService } from '../services/adminService';

/**
 * Lifted out of AdminPortalView on 24 December 2026 so that one real queue can
 * serve both the admin portal and the governance hub.
 *
 * The governance hub's Approvals tab used to render a different component
 * entirely: it read pending merchants from localStorage under `gc_mock_users`,
 * a key nothing in the application has ever written. So that tab was always
 * empty and said "Queue Cleared. System integrity optimal." -- and approving
 * from it wrote to that same browser key while announcing "Merchant account
 * officially activated. Sentinel Credentials issued." No request left the page.
 * An administrator reading it would have concluded nobody was waiting while a
 * real applicant waited indefinitely. Two screens for one job, disagreeing.
 */

/**
 * Merchant review.
 *
 * This queue is the only way a business can begin trading: an unapproved
 * merchant is filtered out of every public marketplace surface and
 * processTransaction refuses the sale outright. So a queue nobody empties is the
 * same thing as a closed marketplace, which is why it shows how long each
 * applicant has been waiting rather than only who they are.
 */
/**
 * Stripe's verdict in plain words.
 *
 * Stripe's identity and bank verification is the only automated check on an
 * applicant -- there is no separate background screening -- so this column
 * should say exactly what it knows and nothing more.
 */
const STRIPE_STATE_LABEL: Record<string, string> = {
  VERIFIED: 'Stripe verified \u2014 can be paid',
  INCOMPLETE: 'Stripe setup unfinished \u2014 cannot be paid yet',
  UNUSABLE: 'Stripe account unreachable \u2014 needs reconnecting',
  NOT_STARTED: 'Stripe not started',
  UNKNOWN: 'Stripe status unknown',
};

export const MerchantReview = ({ isViewer }: { isViewer?: boolean }) => {
  const [pending, setPending] = useState<any[]>([]);
  const [guidance, setGuidance] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminService.getPendingMerchants();
      setPending(res?.pending ?? []);
      setGuidance(res?.reviewGuidance ?? []);
    } catch (err: any) {
      setError(err?.message ?? 'Could not load the review queue.');
      setPending([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const approve = async (m: any) => {
    if (!window.confirm(
      `Approve ${m.businessName}?\n\nThis lets them list publicly AND take payment. There is no partial approval.`
    )) return;
    setWorking(m.id);
    try { await adminService.approveMerchant(m.id); await load(); }
    catch (err: any) { alert(err?.message ?? 'Approval failed.'); }
    finally { setWorking(null); }
  };

  const decline = async (m: any) => {
    // A reason is required by the endpoint, so the applicant can be told
    // something true rather than just being left in limbo.
    const note = window.prompt(
      `Decline ${m.businessName}?\n\nGive the reason (at least a few words). They can be told this.`
    );
    if (note === null) return;
    if (note.trim().length < 5) { alert('A reason is required to decline.'); return; }
    setWorking(m.id);
    try { await adminService.declineMerchant(m.id, note.trim()); await load(); }
    catch (err: any) { alert(err?.message ?? 'Decline failed.'); }
    finally { setWorking(null); }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-xl font-black italic uppercase tracking-tighter">Merchant Review</h3>
          <p className="text-xs text-slate-400 font-medium mt-1">
            Approval is what lets a business list publicly and accept payment. Until then they are invisible in the marketplace and cannot be paid.
          </p>
        </div>
        <button onClick={load} aria-label="Refresh" className="p-2 hover:bg-slate-100 rounded-xl transition-colors">
          <RefreshCw className={`w-4 h-4 text-slate-400 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {guidance.length > 0 && (
        <div className="p-5 bg-slate-50 border border-slate-100 rounded-2xl">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Before you approve</p>
          <ul className="space-y-1">
            {guidance.map((g, i) => (
              <li key={i} className="text-xs text-slate-500 font-medium">— {g}</li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div className="p-4 bg-rose-50 border border-rose-100 rounded-2xl text-xs font-bold text-rose-700">{error}</div>
      )}

      {loading ? (
        <p className="text-sm text-slate-400 font-medium">Loading the queue…</p>
      ) : pending.length === 0 ? (
        <div className="p-10 text-center border border-slate-100 rounded-2xl">
          <p className="text-sm font-bold text-slate-500">No businesses are waiting for review.</p>
          <p className="text-xs text-slate-400 font-medium mt-1">Declined applications do not reappear here.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {pending.map((m) => (
            <div key={m.id} className="p-5 border border-slate-100 rounded-2xl flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="flex-grow min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="font-black text-sm truncate">{m.businessName}</p>
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 text-[10px] font-black uppercase tracking-widest text-slate-500">
                    {m.businessType}
                  </span>
                  {m.waitingDays >= 3 && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-100 text-[10px] font-black uppercase tracking-widest text-amber-700">
                      Waiting {m.waitingDays}d
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 font-medium mt-1 truncate">
                  {m.user?.email}
                  {(m.physicalCity || m.physicalState) && ` · ${[m.physicalCity, m.physicalState].filter(Boolean).join(', ')}`}
                </p>
                <p className="text-[11px] text-slate-400 font-medium mt-1">
                  {m.listingsPrepared} listing{m.listingsPrepared === 1 ? '' : 's'} prepared
                  {' · '}
                  {/* What Stripe says, not merely whether an id exists. An id is
                      created the moment onboarding starts, so "connected" used to
                      appear for an applicant who opened the form and walked away. */}
                  {STRIPE_STATE_LABEL[m.stripeState ?? 'UNKNOWN']}
                  {' · '}
                  applied {new Date(m.createdAt).toLocaleDateString()}
                </p>
              </div>

              {!isViewer && (
                <div className="flex gap-2 shrink-0">
                  <button
                    onClick={() => approve(m)}
                    disabled={working === m.id}
                    className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-[10px] font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50"
                  >
                    {working === m.id ? '…' : 'Approve'}
                  </button>
                  <button
                    onClick={() => decline(m)}
                    disabled={working === m.id}
                    className="px-4 py-2 rounded-xl bg-white border border-rose-200 text-rose-600 text-[10px] font-black uppercase tracking-widest hover:bg-rose-50 transition-colors disabled:opacity-50"
                  >
                    Decline
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
