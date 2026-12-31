import React, { useEffect, useState } from 'react';
import { adminService } from '../services/adminService';
import { showToast } from '../hooks/toast';

/**
 * Nonprofits waiting for a person.
 *
 * Most are matched to the IRS list the moment they sign up. Churches usually are
 * not on that list, because the law does not require them to be, so they wait
 * here. The server could always approve them, but no screen ever asked it to.
 */
export const NonprofitReview: React.FC<{ isViewer?: boolean }> = ({ isViewer }) => {
  const [rows, setRows] = useState<any[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const load = () => adminService.getPendingNonprofits()
    .then(r => { setRows(Array.isArray(r) ? r : r?.pending ?? r?.nonprofits ?? []); setFailed(false); })
    .catch(() => setFailed(true));
  useEffect(() => { load(); }, []);

  const approve = async (n: any) => {
    if (!window.confirm(`Approve ${n.orgName}?\n\nNeighbors will be able to choose it, and it can receive money once its payouts are set up. We will email them to say so.`)) return;
    setWorking(n.id);
    try { await adminService.approveNonprofit(n.id); showToast(`${n.orgName} is approved`, 'success'); }
    catch (err: any) { showToast(err?.message || 'That did not save. Please try again.', 'error'); }
    finally { setWorking(null); load(); }
  };

  return (
    <section className="space-y-4">
      <div>
        <h3 className="text-xl font-black italic uppercase tracking-tighter">Nonprofit Review</h3>
        <p className="text-sm text-slate-600 mt-1">These could not be matched to the IRS list by themselves. For a church that is normal. Check who they are before approving.</p>
      </div>
      {failed && <p role="alert" className="p-4 bg-rose-50 border border-rose-100 rounded-2xl text-sm font-bold text-rose-700">The list could not be loaded. This does not mean nobody is waiting. Please reload the page.</p>}
      {!failed && rows === null && <p className="text-sm text-slate-500">Loading…</p>}
      {rows?.length === 0 && <p className="p-8 text-center border border-slate-100 rounded-2xl text-sm font-bold text-slate-500">No nonprofits are waiting for review.</p>}
      {rows?.map(n => {
        const r = n.religiousReview;
        return (
          <div key={n.id} className="p-5 border border-slate-100 rounded-2xl flex flex-col sm:flex-row sm:items-center gap-4">
            <div className="flex-1 min-w-0 text-sm text-slate-600 space-y-1">
              <p className="font-bold text-black">{n.orgName}{n.isReligiousOrganization ? ' (church or religious organization)' : ''}</p>
              <p>EIN {n.ein}, {n.user?.email}, applied {new Date(n.createdAt).toLocaleDateString()}</p>
              {n.missionStatement && <p>{n.missionStatement}</p>}
              {r?.parentLookup && (
                <p>Parent organization: {r.parentLookup.legalName ?? r.parentOrganizationEin}. {r.parentLookup.isRevoked ? 'The IRS has REVOKED its status.' : r.parentLookup.verified ? 'It is on the IRS list in good standing.' : 'It was not found on the IRS list.'}</p>
              )}
              {r?.groupExemptionAlreadyApprovedFor && <p>You already approved {r.groupExemptionAlreadyApprovedFor.orgName} under the same group exemption.</p>}
            </div>
            {!isViewer && (
              <button type="button" onClick={() => approve(n)} disabled={working === n.id} className="px-5 py-3 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50">
                {working === n.id ? 'Saving…' : 'Approve'}
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
};
