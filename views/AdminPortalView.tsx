
import { NonprofitReview } from '../components/NonprofitReview';
import React, { useState, useEffect } from 'react';
import { showToast } from '../hooks/toast';
import { MerchantReview } from '../components/MerchantReview';
import { TwoFactorPanel } from '../components/TwoFactorPanel';
import { WaitlistSendPanel } from '../components/WaitlistSendPanel';
import {
  LayoutDashboard,
  Users,
  History,
  DollarSign,
  Building2,
  ShieldCheck,
  Map,
  Database,
  Activity,
  Menu,
  X,
  ChevronRight,
  Search,
  Filter,
  CheckCircle2,
  AlertCircle,
  Clock,
  ArrowUpRight,
  ArrowDownRight,
  MoreVertical,
  RefreshCw,
  Presentation,
  FlaskConical,
  Link,
  ShieldAlert,
  ThumbsUp,
  ThumbsDown,
  Landmark,
  Settings,
  ClipboardList,
  Eye,
  Edit3,
  CreditCard,
  Wallet,
  KeyRound,
  ToggleLeft,
  ToggleRight,
  Trash2,
  ListChecks,
  Download,
  Inbox,
  MailOpen,
  Send,
  CornerDownLeft,
  Circle,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { adminService } from '../services/adminService';
import { apiClient } from '../services/apiClient';
import { useGoodCirclesStore } from '../hooks/useGoodCirclesStore';
import { MunicipalDemoSimulator } from '../components/MunicipalDemoSimulator';
import { AdminAffiliateDashboard } from '../components/AdminAffiliateDashboard';
import { ComplianceDashboard } from '../components/ComplianceDashboard';
import AdminIntegrityTest from '../components/AdminIntegrityTest';
import { Scale, Vote, Lock } from 'lucide-react';
import { CASH_PAYMENTS_LOCKED, CASH_LOCKED_MESSAGE } from '../constants';
import { MeridianDemandManager } from '../components/MeridianDemandManager';
import { AlertTriangle, Network } from 'lucide-react';
import EmailCampaignsManager from '../components/EmailCampaignsManager';
import { ErrorMonitor } from '../components/ErrorMonitor';
import { LocalDollarGraphView } from '../components/LocalDollarGraphView';
import { AdminReconciliation } from '../components/AdminReconciliation';

// Sub-components


const SystemDashboard = ({ isViewer }: { isViewer?: boolean }) => {
  const [stats, setStats] = useState<any>(null);
  useEffect(() => { adminService.getStats().then(setStats); }, []);

  if (!stats) return <div className="p-8">Loading...</div>;
  const activeStats = stats;
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <StatCard title="Platform Revenue" value={`$${activeStats.totalRevenue.toLocaleString()}`} icon={<DollarSign className="w-5 h-5" />} />
        <StatCard title="Transaction Volume" value={`$${activeStats.totalTransactionVolume.toLocaleString()}`} icon={<History className="w-5 h-5" />} />
        <StatCard title="Nonprofit Funding" value={`$${activeStats.totalNonprofitFunding.toLocaleString()}`} icon={<Heart className="w-5 h-5" />} />
        <StatCard title="Active Users" value={Object.values((activeStats.activeUsersByRole ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0).toString()} icon={<Users className="w-5 h-5" />} />
      </div>

      {/*
        A "Banking Adoption" panel stood beside this one, reporting an
        "Internal Banking Adoption Rate" from `internalBankingAdoption` -- a
        field removed from this endpoint with the custodial wallet on 22
        December 2026. `undefined * 100` is NaN, and NaN.toFixed(0) is the
        string "NaN", so it did not crash; it displayed "NaN%" to the platform
        admin. There is no internal banking to adopt: every sale is a card sale.
      */}
      <div className="bg-white p-6 rounded-2xl border border-slate-100">
        <h4 className="text-lg font-bold mb-6">Users by Role</h4>
        <div className="space-y-4">
          {Object.entries((activeStats.activeUsersByRole ?? {}) as Record<string, number>).map(([role, count]) => (
            <div key={role} className="flex items-center justify-between">
              <span className="text-slate-500 font-medium">{role}</span>
              <span className="font-bold">{count}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

const UserManagement = () => {
  const [users, setUsers] = useState<any[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  useEffect(() => { adminService.getUsers().then(setUsers); }, []);
  const filteredUsers = users.filter(u => u.email.toLowerCase().includes(searchTerm.toLowerCase()) || (u.firstName + ' ' + u.lastName).toLowerCase().includes(searchTerm.toLowerCase()));
  const toggleUserStatus = async (userId: string, currentStatus: boolean) => {
    try { await adminService.updateUserStatus(userId, !currentStatus); setUsers(await adminService.getUsers()); } catch (err) { console.error('Failed to update user status:', err); }
  };
  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row gap-4 justify-between items-center">
        <div className="relative w-full md:w-96">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input aria-label="Search users by name or email" type="text" placeholder="Search users by name or email..." className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/20" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
        </div>
      </div>
      <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-slate-50 border-bottom border-slate-100">
            <tr>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">User</th>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Role</th>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Status</th>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Joined</th>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredUsers.length === 0 && (
              <tr><td colSpan={5} className="px-6 py-16 text-center text-slate-400 italic font-medium">No users found{searchTerm ? ' matching your search' : ''}.</td></tr>
            )}
            {filteredUsers.map(user => (
              <tr key={user.id} className="hover:bg-slate-50 transition-colors">
                <td className="px-6 py-4"><div className="flex items-center gap-3"><div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold text-xs">{user.firstName?.[0] || user.email[0].toUpperCase()}</div><div><div className="font-bold text-sm">{user.firstName ? `${user.firstName} ${user.lastName || ''}` : 'No Name'}</div><div className="text-xs text-slate-400">{user.email}</div></div></div></td>
                <td className="px-6 py-4 text-sm font-medium text-slate-600">{user.role}</td>
                <td className="px-6 py-4"><span className={`px-2 py-1 rounded-full text-[10px] font-bold uppercase ${user.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>{user.isActive ? 'ACTIVE' : 'INACTIVE'}</span></td>
                <td className="px-6 py-4 text-sm text-slate-500">{new Date(user.createdAt).toLocaleDateString()}</td>
                <td className="px-6 py-4 text-right"><button onClick={() => toggleUserStatus(user.id, user.isActive)} className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${user.isActive ? 'text-rose-600 hover:bg-rose-50' : 'text-emerald-600 hover:bg-emerald-50'}`}>{user.isActive ? 'DEACTIVATE' : 'ACTIVATE'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};


/**
 * The "System Online" badge was hardcoded JSX: a green pulsing dot that claimed
 * the system was healthy no matter what, including while the panel beside it
 * was failing to load. A reassurance that cannot fail is not a status, it is
 * decoration, and it is worse than no badge at all because an admin reads it as
 * a check that passed.
 *
 * /api/health/ready already exists and is honest: it runs SELECT 1 and returns
 * 503 when the database is unreachable. The badge now reports that.
 */
const SystemStatusBadge = () => {
  const [state, setState] = useState<'checking' | 'online' | 'degraded'>('checking');

  useEffect(() => {
    let alive = true;
    const probe = async () => {
      try {
        const r = await fetch('/api/health/ready', { cache: 'no-store' });
        if (!alive) return;
        setState(r.ok ? 'online' : 'degraded');
      } catch {
        if (alive) setState('degraded');
      }
    };
    probe();
    const t = setInterval(probe, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  const look = state === 'online'
    ? { wrap: 'bg-emerald-50', dot: 'bg-emerald-500 animate-pulse', text: 'text-emerald-700', label: 'System Online' }
    : state === 'degraded'
    ? { wrap: 'bg-rose-50 border border-rose-200', dot: 'bg-rose-500', text: 'text-rose-700', label: 'System Unreachable' }
    : { wrap: 'bg-slate-100', dot: 'bg-slate-400', text: 'text-slate-500', label: 'Checking…' };

  return (
    <div
      className={`flex items-center gap-2 px-3 py-1.5 rounded-full ${look.wrap}`}
      title={state === 'degraded'
        ? 'The API or its database did not answer the readiness check. Figures on this page may be stale or missing.'
        : state === 'online' ? 'API and database answered the readiness check.' : 'Checking the API…'}
    >
      <div className={`w-2 h-2 rounded-full ${look.dot}`} />
      <span className={`text-[10px] font-bold uppercase ${look.text}`}>{look.label}</span>
    </div>
  );
};

const TransactionMonitoring = ({ isViewer }: { isViewer?: boolean }) => {
  const [transactions, setTransactions] = useState<any[]>([]);
  const [refunding, setRefunding] = useState<string | null>(null);

  /**
   * Loading, failed and genuinely-empty used to render the same thing: a bare
   * header row and nothing underneath. The old reload() swallowed the error
   * into setTransactions([]), so an admin looking at a broken endpoint saw
   * exactly what an admin with no sales saw. On a platform whose whole job is
   * moving other people's money, "no transactions" and "I could not find out"
   * must never look alike.
   */
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string>('');

  const reload = () => {
    setLoadState('loading');
    return adminService.getTransactions()
      .then(rows => { setTransactions(Array.isArray(rows) ? rows : []); setLoadState('ready'); })
      .catch((err: any) => {
        setTransactions([]);
        setLoadError(err?.message ?? 'The transaction list could not be loaded.');
        setLoadState('error');
      });
  };
  useEffect(() => { reload(); }, []);
  const activeTxs = transactions;

  /**
   * Refunds work now: refundService issues a real Stripe refund for a card sale
   * and reverses the merchant's transfer. This button was disabled while that
   * path returned 501.
   *
   * The donation is NOT refunded, so the buyer gets back less than they paid.
   * Say that in the confirmation rather than letting an admin discover it from
   * a customer complaint.
   */
  const refund = async (tx: any) => {
    const gross = Number(tx.grossAmount ?? 0).toFixed(2);
    const donation = Number(tx.nonprofitShare ?? 0).toFixed(2);
    if (!window.confirm(
      `Refund this ${gross} transaction?\n\n` +
      `The $${donation} nonprofit donation is NOT returned — it has already been given, and the ` +
      `buyer's refund is reduced by exactly that amount. This cannot be undone.`
    )) return;

    setRefunding(tx.id);
    try {
      const res: any = await adminService.refundTransaction(tx.id);
      if (res?.merchantReversalFailed) {
        // The buyer is whole but the platform is short. Do not let this pass quietly.
        alert(
          'The buyer has been refunded, but recovering the money from the merchant FAILED:\n\n' +
          (res.merchantReversalError ?? 'unknown error') +
          '\n\nThe platform is short by the merchant amount until this is resolved with them.'
        );
      }
      await reload();
    } catch (err: any) {
      alert(err?.message ?? 'The refund could not be completed.');
    } finally {
      setRefunding(null);
    }
  };
  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-slate-50"><tr><th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Transaction</th><th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Amount</th><th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Status</th><th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Date</th><th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500 text-right">Actions</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{activeTxs.map(tx => (<tr key={tx.id} className="hover:bg-slate-50"><td className="px-6 py-4"><div className="text-sm font-bold">{tx.merchant?.businessName || 'Merchant'}</div><div className="text-xs text-slate-400">ID: {tx.id.slice(0, 8)}...</div></td><td className="px-6 py-4 font-bold text-sm">${Number(tx.grossAmount).toFixed(2)}</td><td className="px-6 py-4">{(() => {
                /* This badge was hardcoded to COMPLETED for every row, so a PENDING
                   or ABANDONED transaction was shown to the platform admin as
                   completed. It now reports the row's real status. */
                const st = (tx as any).status ?? 'UNKNOWN';
                const tone = st === 'COMPLETED' ? 'bg-emerald-100 text-emerald-700'
                  : st === 'PENDING' ? 'bg-amber-100 text-amber-700'
                  : st === 'ABANDONED' ? 'bg-slate-200 text-slate-600'
                  : 'bg-rose-100 text-rose-700';
                return <span className={`px-2 py-1 rounded-full text-[10px] font-bold uppercase ${tone}`}>{st}</span>;
              })()}</td><td className="px-6 py-4 text-sm text-slate-500">{new Date(tx.createdAt).toLocaleString()}</td><td className="px-6 py-4 text-right">{!isViewer && (((tx as any).status === 'COMPLETED' && !(tx as any).refund)
                  ? <button onClick={() => refund(tx)} disabled={refunding === tx.id} className="text-xs font-bold text-rose-600 hover:underline disabled:opacity-40">{refunding === tx.id ? 'REFUNDING…' : 'REFUND'}</button>
                  : <span className="text-xs font-bold text-slate-300" title={(tx as any).refund ? 'Already refunded' : 'Only a completed sale can be refunded'}>REFUND</span>)}</td></tr>))}
            {activeTxs.length === 0 && (
              <tr><td colSpan={5} className="px-6 py-16 text-center">
                {loadState === 'loading' && (
                  <span className="text-sm text-slate-400">Loading transactions…</span>
                )}
                {loadState === 'error' && (
                  <div className="space-y-3">
                    <div className="text-sm font-bold text-rose-600">The transaction list could not be loaded.</div>
                    <div className="text-xs text-slate-500 max-w-md mx-auto">{loadError}</div>
                    <div className="text-xs text-slate-400">This is a failure to read, not a confirmation that there are no transactions.</div>
                    <button onClick={reload} className="text-xs font-bold text-emerald-700 hover:underline">TRY AGAIN</button>
                  </div>
                )}
                {loadState === 'ready' && (
                  <div className="space-y-2">
                    <div className="text-sm font-bold text-slate-600">No transactions yet</div>
                    <div className="text-xs text-slate-400 max-w-md mx-auto">
                      Nothing has been sold on the platform yet. Sales appear here as soon as the first
                      checkout completes, and this list is read live — it is empty because there is
                      nothing to show, not because it failed to load.
                    </div>
                  </div>
                )}
              </td></tr>
            )}</tbody>
        </table>
      </div>
    </div>
  );
};


/**
 * Platform revenue.
 *
 * This screen crashed from 22 to 24 December 2026. Removing the custodial
 * wallet took `nettingSavings` and `paymentSplit` out of the server's response,
 * and the comment about the removed wallet-balance card was written while the
 * two cards that read those fields were left in place. So the render reached
 * `nettingSavings.toLocaleString()` on undefined and threw, and the whole tab
 * became "Oops! Something went wrong." The lesson is the ordinary one: deleting
 * a field from a payload means finding every reader, not the readers you
 * happen to be looking at.
 *
 * What the endpoint returns now is platformFeeRevenue and
 * processingFeePassThrough, and nothing else.
 */
const FinancialOverview = () => {
  const [financials, setFinancials] = useState<any>(null);
  const [failed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    adminService
      .getFinancials()
      .then(setFinancials)
      // There was no catch here, so a refused or failed read left "Loading..."
      // on screen for ever, which reads as a slow query rather than a problem.
      .catch(() => setFailed(true));
  };

  useEffect(() => { load(); }, []);

  if (failed) {
    return (
      <div className="p-8 space-y-3">
        <p className="text-xs font-bold text-slate-600">
          Platform revenue could not be loaded. This is not the same as it being zero.
        </p>
        <button onClick={load} className="text-[10px] font-black uppercase tracking-widest text-[#7851A9]">
          Try again
        </button>
      </div>
    );
  }

  if (!financials) return <div className="p-8">Loading...</div>;

  const money = (v: unknown) =>
    `$${Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <StatCard
          title="Platform Fees Earned"
          value={money(financials.platformFeeRevenue)}
          icon={<DollarSign className="w-5 h-5" />}
        />
        <StatCard
          title="Processing Fees (estimated)"
          value={money(financials.processingFeePassThrough)}
          icon={<RefreshCw className="w-5 h-5" />}
        />
      </div>

      <div className="bg-white p-6 rounded-2xl border border-slate-100 space-y-3">
        <h4 className="text-lg font-bold">What these two figures are</h4>
        <p className="text-xs font-medium text-slate-500 leading-relaxed">
          <strong>Platform fees earned</strong> is the sum of the 1% share on every completed sale, taken
          from the transactions themselves. <strong>Processing fees</strong> is an estimate, derived from
          the average sale size rather than from Stripe&apos;s own figures, and it is pass-through: the card
          price is set to cover it, so it is not revenue and is never split.
        </p>
        <p className="text-xs font-medium text-slate-500 leading-relaxed">
          A payment split between card and internal balance used to sit here. Every sale is a card sale
          now &mdash; the custodial balance was removed on 22 December, which is the point: a marketplace
          that never holds a member balance does not need a money-transmitter licence. Netting savings
          went with it, since there are no balances between which to net.
        </p>
      </div>
    </div>
  );
};


const CooperativeManagement = () => {
  const [coops, setCoops] = useState<any[]>([]);
  useEffect(() => { adminService.getCooperatives().then(setCoops); }, []);
  const activeCoops = coops;
  return (
    <div className="space-y-6">
      {activeCoops.length === 0 ? (
        <div className="bg-white p-10 rounded-2xl border border-slate-100 text-center">
          <p className="font-bold text-slate-600">No cooperatives registered</p>
          <p className="text-sm text-slate-400 mt-2 max-w-md mx-auto">
            This panel previously listed a "Westside Merchant Coop" and an "Eastside Artisan Coop" with
            invented member counts. Both were literals in the API. It now reads the Cooperative table.
          </p>
        </div>
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">{activeCoops.map(coop => (<div key={coop.id} className="bg-white p-6 rounded-2xl border border-slate-100"><div className="flex justify-between items-start mb-4"><div className="w-12 h-12 rounded-xl bg-indigo-50 flex items-center justify-center text-indigo-600"><Building2 className="w-6 h-6" /></div><span className={`px-2 py-1 rounded-full text-[10px] font-bold uppercase ${coop.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}`}>{coop.isActive ? 'Active' : 'Inactive'}</span></div><h4 className="font-bold text-lg">{coop.name}</h4><div className="text-xs text-slate-400 uppercase tracking-wider mt-1">{coop.type}</div><div className="mt-4 flex items-center gap-4 text-sm text-slate-500"><div className="flex items-center gap-1"><Users className="w-4 h-4" /> {coop.members} Members</div></div></div>))}</div>
      )}
    </div>
  );
};


const CommunityFundOversight = () => {
  const [fund, setFund] = useState<any>(null);
  useEffect(() => { adminService.getCommunityFund().then(setFund); }, []);
  if (!fund) return <div className="p-8">Loading...</div>;
  const activeFund = fund;
  return (
    <div className="space-y-8">
      {/* These four were $1,250,000 / $850,000 / 98% / $42,000 — all literals in
          adminController, never read from the database. They now report the real
          fund tables, which is why they are zero: no capital has been raised or
          deployed. Loan performance is "—" rather than 0.0%, because with nothing
          deployed there is no performance, and 0% would read as nobody repaying. */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6"><StatCard title="Fund Balance" value={`$${Number(activeFund.fundBalance ?? 0).toLocaleString()}`} icon={<DollarSign className="w-5 h-5" />} /><StatCard title="Deployed Capital" value={`$${Number(activeFund.deployedCapital ?? 0).toLocaleString()}`} icon={<ArrowUpRight className="w-5 h-5" />} /><StatCard title="Loan Performance" value={activeFund.loanPerformance == null ? '—' : `${(activeFund.loanPerformance * 100).toFixed(1)}%`} icon={<CheckCircle2 className="w-5 h-5" />} /><StatCard title="Return Distributions" value={`$${Number(activeFund.returnDistributions ?? 0).toLocaleString()}`} icon={<RefreshCw className="w-5 h-5" />} /></div>
      {Number(activeFund.deployedCapital ?? 0) === 0 && (
        <p className="text-xs text-slate-400">No capital has been contributed or deployed yet. These figures are read from the fund tables, not estimated.</p>
      )}
    </div>
  );
};


const MunicipalPartnerships = () => {
  const [partners, setPartners] = useState<any[]>([]);
  useEffect(() => { adminService.getMunicipalPartners().then(setPartners); }, []);
  const activePartners = partners;
  return (
    <div className="space-y-6">
      {/* This listed "City of Portland" with 12,000 active users and "City of
          Seattle" with 15,000 — invented, and in two cities two thousand miles
          from Meridian. There is no source anywhere for an active-user count or
          an impact score per partner, so those are gone rather than replaced
          with another plausible-looking number. */}
      {activePartners.length === 0 ? (
        <div className="bg-white p-10 rounded-2xl border border-slate-100 text-center">
          <p className="font-bold text-slate-600">No municipal partners</p>
          <p className="text-sm text-slate-400 mt-2 max-w-md mx-auto">
            No city has been onboarded yet. This panel now reads the MunicipalPartner table.
          </p>
        </div>
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">{activePartners.map(p => (<div key={p.id} className="bg-white p-6 rounded-2xl border border-slate-100"><div className="flex justify-between items-center mb-3"><h4 className="font-bold text-lg">{p.name}</h4><span className={`px-2 py-1 rounded-full text-[10px] font-bold uppercase ${p.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}`}>{p.partnershipStatus}</span></div><div className="text-sm text-slate-500">{p.contactName ? `Contact: ${p.contactName}` : 'No contact recorded'}</div>{p.activatedAt && <div className="text-xs text-slate-400 mt-1">Active since {new Date(p.activatedAt).toLocaleDateString()}</div>}</div>))}</div>
      )}
    </div>
  );
};


const DataCooperative = () => {
  const [dataCoop, setDataCoop] = useState<any>(null);
  useEffect(() => { adminService.getDataCoop().then(setDataCoop); }, []);
  if (!dataCoop) return <div className="p-8">Loading...</div>;
  const activeData = dataCoop;
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6"><div className="bg-white p-6 rounded-2xl border border-slate-100"><h4 className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-2">Aggregation Status</h4><div className="flex items-center gap-2"><div className={`w-3 h-3 rounded-full ${activeData.aggregationStatus === 'ACTIVE' ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} /><span className="text-2xl font-black">{activeData.aggregationStatus}</span></div></div><div className="bg-white p-6 rounded-2xl border border-slate-100"><h4 className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-2">Last Insight Log</h4><div className="text-2xl font-black">{activeData.lastInsightLog ? new Date(activeData.lastInsightLog).toLocaleDateString() : '—'}</div></div><div className="bg-white p-6 rounded-2xl border border-slate-100"><h4 className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-2">Premium Revenue</h4><div className="text-2xl font-black">${activeData.premiumRevenue.toLocaleString()}</div></div></div>
    </div>
  );
};


const DatabaseMaintenance = () => {
  const [diskData, setDiskData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearResult, setClearResult] = useState<string | null>(null);

  const loadDisk = async () => {
    setLoading(true);
    try {
      const data = await adminService.getDiskUsage();
      setDiskData(data);
    } finally {
      setLoading(false);
    }
  };

  const clearIrs = async () => {
    if (!window.confirm('This will delete all IRS records and sync logs. You will need to trigger a fresh sync. Continue?')) return;
    setClearing(true);
    setClearResult(null);
    try {
      const result = await adminService.clearIrsData();
      setClearResult(result.message);
      await loadDisk();
    } catch (e: any) {
      setClearResult('Error: ' + e.message);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-100 p-6 space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-lg font-bold">Database Maintenance</h4>
          <p className="text-sm text-slate-400 mt-0.5">Monitor disk usage and clear data when Railway storage is full.</p>
        </div>
        <button onClick={loadDisk} disabled={loading} className="flex items-center gap-2 px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-xl text-sm font-bold transition-colors disabled:opacity-50">
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Check Disk
        </button>
      </div>

      {diskData && (
        <div className="space-y-3">
          <div className="flex items-center gap-3 px-4 py-3 bg-slate-50 rounded-xl">
            <Database className="w-4 h-4 text-slate-400" />
            <span className="text-sm font-bold text-slate-700">Total DB size: {diskData.totalDatabaseSize}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="border-b border-slate-100">
                  <th className="pb-2 font-bold text-slate-500 text-xs uppercase tracking-wider">Table</th>
                  <th className="pb-2 font-bold text-slate-500 text-xs uppercase tracking-wider text-right">Size</th>
                  <th className="pb-2 font-bold text-slate-500 text-xs uppercase tracking-wider text-right">Rows</th>
                </tr>
              </thead>
              <tbody>
                {diskData.tables.map((t: any) => (
                  <tr key={t.table} className="border-b border-slate-50">
                    <td className="py-2 font-mono text-xs text-slate-600">{t.table}</td>
                    <td className="py-2 text-right font-bold text-slate-700">{t.total_size}</td>
                    <td className="py-2 text-right text-slate-400">{t.live_rows.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {clearResult && (
        <div className="px-4 py-3 bg-emerald-50 border border-emerald-100 rounded-xl text-sm font-medium text-emerald-700">
          {clearResult}
        </div>
      )}

      <div className="pt-2 border-t border-slate-100">
        <button onClick={clearIrs} disabled={clearing} className="flex items-center gap-2 px-4 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-sm font-bold transition-colors disabled:opacity-50">
          {clearing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <AlertCircle className="w-4 h-4" />}
          {clearing ? 'Clearing…' : 'Clear IRS Data (Free Disk Space)'}
        </button>
        <p className="text-xs text-slate-400 mt-2">Removes all IRS records and sync logs. Trigger a fresh sync from the Compliance tab afterward.</p>
      </div>
    </div>
  );
};

const SystemHealth = () => {
  const [health, setHealth] = useState<any>(null);
  useEffect(() => { adminService.getSystemHealth().then(setHealth); }, []);
  if (!health) return <div className="p-8">Loading...</div>;
  const activeHealth = health;
  return (
    <div className="space-y-8">
      <DatabaseMaintenance />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6"><div className="bg-white p-6 rounded-2xl border border-slate-100"><h4 className="text-lg font-bold mb-6">API Performance</h4><div className="flex items-end gap-2"><span className="text-4xl font-black">{activeHealth.apiResponseTime}ms</span><span className="text-emerald-500 text-sm font-bold mb-1">Healthy</span></div><p className="text-slate-400 text-sm mt-2">Average response time across all endpoints</p></div><div className="bg-white p-6 rounded-2xl border border-slate-100"><h4 className="text-lg font-bold mb-6">Error Rate</h4><div className="flex items-end gap-2"><span className="text-4xl font-black">{(activeHealth.errorRate * 100).toFixed(2)}%</span><span className="text-emerald-500 text-sm font-bold mb-1">Normal</span></div><p className="text-slate-400 text-sm mt-2">Percentage of failed requests in last 24h</p></div></div><div className="bg-white p-6 rounded-2xl border border-slate-100"><h4 className="text-lg font-bold mb-6">Scheduled Jobs</h4><div className="space-y-4">{activeHealth.jobs.map((job: any) => (<div key={job.name} className="flex items-center justify-between p-4 bg-slate-50 rounded-xl"><div className="flex items-center gap-3"><div className={`w-2 h-2 rounded-full ${job.status === 'SUCCESS' ? 'bg-emerald-500' : 'bg-rose-500'}`} /><span className="font-bold">{job.name}</span></div><div className="text-xs text-slate-400">Last run: {new Date(job.lastRun).toLocaleString()}</div></div>))}</div></div>
    </div>
  );
};

const PriceSentinelReview = ({ isViewer }: { isViewer?: boolean }) => {
  const [flags, setFlags] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    adminService.getSentinelFlags().then(f => { setFlags(f); setLoading(false); }).catch(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const handle = async (flagId: string, approve: boolean) => {
    setActing(flagId);
    try {
      await adminService.resolveSentinelFlag(flagId, approve);
      setFlags(prev => prev.filter(f => f.id !== flagId));
    } finally {
      setActing(null);
    }
  };

  if (loading) return <div className="p-8 text-slate-400 font-medium">Loading flags...</div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-slate-500 text-sm font-medium mt-1">
            Listings automatically paused because their price exceeded 125% of the category median.
            <strong> Approve</strong> to reinstate the listing as-is, or <strong>Reject</strong> to keep it paused pending merchant correction.
          </p>
        </div>
        <button onClick={load} aria-label="Refresh" className="p-2 rounded-xl hover:bg-slate-100 transition-colors"><RefreshCw className="w-4 h-4 text-slate-400" /></button>
      </div>

      {flags.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-100 p-16 flex flex-col items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-emerald-50 flex items-center justify-center">
            <CheckCircle2 className="w-7 h-7 text-emerald-500" />
          </div>
          <div className="text-center">
            <p className="font-black italic uppercase tracking-tighter text-xl">All Clear</p>
            <p className="text-slate-400 text-sm font-medium mt-1">No listings are currently flagged for price review.</p>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
          <div className="bg-amber-50 border-b border-amber-100 px-6 py-3 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-600" />
            <span className="text-xs font-black uppercase tracking-widest text-amber-700">{flags.length} listing{flags.length !== 1 ? 's' : ''} pending review</span>
          </div>
          <table className="w-full text-left">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Listing</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Merchant</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Category</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Listed Price</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Market Median</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Suggested Max</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Flagged</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {flags.map(flag => (
                <tr key={flag.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-6 py-4">
                    <div className="font-bold text-sm">{flag.listing?.name || '—'}</div>
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-600">{flag.listing?.merchant?.businessName || '—'}</td>
                  <td className="px-6 py-4">
                    <span className="px-2 py-1 bg-slate-100 rounded-full text-[10px] font-bold uppercase tracking-wider text-slate-600">{flag.listing?.category || '—'}</span>
                  </td>
                  <td className="px-6 py-4 font-black text-sm text-rose-600">${Number(flag.listing?.price ?? 0).toFixed(2)}</td>
                  <td className="px-6 py-4 text-sm font-bold text-slate-500">${Number(flag.marketMedian ?? 0).toFixed(2)}</td>
                  <td className="px-6 py-4 text-sm font-bold text-slate-500">${Number(flag.suggestedMax ?? 0).toFixed(2)}</td>
                  <td className="px-6 py-4 text-xs text-slate-400">{new Date(flag.createdAt).toLocaleDateString()}</td>
                  <td className="px-6 py-4 text-right">
                    {isViewer ? (
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">View Only</span>
                    ) : (
                      <div className="flex gap-2 justify-end">
                        <button
                          onClick={() => handle(flag.id, true)}
                          disabled={acting === flag.id}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold hover:bg-emerald-100 transition-colors disabled:opacity-50"
                        >
                          <ThumbsUp className="w-3 h-3" /> Approve
                        </button>
                        <button
                          onClick={() => handle(flag.id, false)}
                          disabled={acting === flag.id}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-bold hover:bg-rose-100 transition-colors disabled:opacity-50"
                        >
                          <ThumbsDown className="w-3 h-3" /> Reject
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

// ── CDFI Partner Management ──────────────────────────────────────────────────

const STATUS_STYLES: Record<string, string> = {
  applied:   'bg-amber-50 text-amber-700',
  active:    'bg-emerald-50 text-emerald-700',
  suspended: 'bg-red-50 text-red-500',
  inactive:  'bg-slate-100 text-slate-500',
};

/**
 * Email deliverability.
 *
 * Built because these controls were API-only, which is useless to an operator
 * who does not run commands. The suppression list matters more than it looks: a
 * single hard bounce or spam complaint blocks an address permanently, every
 * later send to it is skipped, and sendEmail still returns true — so mail stops
 * with nothing anywhere reporting it.
 *
 * The backfill is here for the same reason. When a Resend webhook endpoint is
 * auto-disabled after repeated failures it does not re-enable itself and does
 * not backfill, so inbound mail is silently dropped until someone notices. That
 * happened for three weeks.
 */
const EmailDelivery = ({ isViewer }: { isViewer?: boolean }) => {
  const [suppressions, setSuppressions] = useState<any[]>([]);
  const [globalUnsubs, setGlobalUnsubs] = useState<any[]>([]);
  const [hooks, setHooks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);
  const [lookup, setLookup] = useState('');
  const [lookupResult, setLookupResult] = useState<any>(null);
  const [backfill, setBackfill] = useState<any>(null);

  const load = async () => {
    setLoading(true);
    try {
      const [s, w] = await Promise.all([
        adminService.getSuppressions().catch(() => null),
        adminService.listEmailWebhooks().catch(() => null),
      ]);
      setSuppressions(s?.suppressions ?? []);
      setGlobalUnsubs(s?.globalUnsubscribes ?? []);
      setHooks(w?.webhooks ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const check = async () => {
    if (!lookup.includes('@')) { showToast('Enter a full email address.', 'error'); return; }
    setWorking('lookup');
    try { setLookupResult(await adminService.getDeliverability(lookup.trim())); }
    catch (err: any) { showToast(err?.message ?? 'Lookup failed.', 'error'); }
    finally { setWorking(null); }
  };

  const unblock = async (address: string) => {
    if (!window.confirm(
      `Unblock ${address}?\n\nIf the original bounce was real, mail to this address will bounce again and harm sender reputation. Confirm the mailbox exists first.`
    )) return;
    setWorking(address);
    try { await adminService.clearSuppression(address); await load(); setLookupResult(null); showToast('Address unblocked.', 'success'); }
    catch (err: any) { showToast(err?.message ?? 'Could not unblock.', 'error'); }
    finally { setWorking(null); }
  };

  const runBackfill = async (confirm: boolean) => {
    const since = window.prompt('Recover inbound mail received since (YYYY-MM-DD):', '2026-11-20');
    if (!since) return;
    setWorking('backfill');
    try {
      const res = await adminService.backfillInbound(new Date(since).toISOString(), confirm);
      setBackfill(res);
      if (confirm) showToast(`Imported ${res.importedCount ?? 0} message(s).`, 'success');
    } catch (err: any) { showToast(err?.message ?? 'Backfill failed.', 'error'); }
    finally { setWorking(null); }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-xl font-black italic uppercase tracking-tighter">Email Delivery</h3>
          <p className="text-xs text-slate-400 font-medium mt-1">
            Who is blocked and why, what happened to mail for one address, and recovery when a webhook outage drops inbound mail.
          </p>
        </div>
        <button onClick={load} aria-label="Refresh" className="p-2 hover:bg-slate-100 rounded-xl transition-colors">
          <RefreshCw className={`w-4 h-4 text-slate-400 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="p-5 border border-slate-100 rounded-2xl space-y-3">
        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Check one address</p>
        <div className="flex gap-2">
          <input aria-label="Email address to check"
            value={lookup}
            onChange={e => setLookup(e.target.value)}
            placeholder="someone@example.com"
            className="flex-grow px-4 py-3 rounded-xl border border-slate-200 bg-white text-sm font-medium outline-none focus:ring-4 focus:ring-emerald-600/10"
          />
          <button onClick={check} disabled={working === 'lookup'} className="px-5 py-3 rounded-xl bg-slate-900 text-white text-[10px] font-black uppercase tracking-widest hover:bg-slate-700 transition-colors disabled:opacity-50">
            {working === 'lookup' ? '…' : 'Check'}
          </button>
        </div>

        {lookupResult && (
          <div className="pt-2 space-y-2">
            <p className={`text-xs font-black ${lookupResult.blocked ? 'text-rose-600' : 'text-emerald-700'}`}>
              {lookupResult.blocked ? `BLOCKED — ${lookupResult.blockedBecause}` : 'Not blocked'}
            </p>
            <p className="text-[11px] text-slate-400 font-medium">{lookupResult.howToRead}</p>
            {(lookupResult.recentSends ?? []).length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead><tr className="text-slate-400"><th className="py-1 pr-3 font-black uppercase tracking-widest">Sent</th><th className="py-1 pr-3 font-black uppercase tracking-widest">Status</th><th className="py-1 font-black uppercase tracking-widest">Subject</th></tr></thead>
                  <tbody>
                    {lookupResult.recentSends.slice(0, 10).map((r: any, i: number) => (
                      <tr key={i} className="border-t border-slate-100">
                        <td className="py-1.5 pr-3 text-slate-500">{r.sentAt ? new Date(r.sentAt).toLocaleDateString() : '—'}</td>
                        <td className="py-1.5 pr-3 font-bold text-slate-600">{r.status}{r.deliveredAt ? '' : r.status === 'SENT' ? ' (never confirmed)' : ''}</td>
                        <td className="py-1.5 text-slate-500 truncate max-w-xs">{r.subject}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!isViewer && lookupResult.blocked && (
              <button onClick={() => unblock(lookupResult.address)} disabled={working === lookupResult.address} className="px-4 py-2 rounded-xl bg-white border border-rose-200 text-rose-600 text-[10px] font-black uppercase tracking-widest hover:bg-rose-50 transition-colors disabled:opacity-50">
                Unblock this address
              </button>
            )}
          </div>
        )}
      </div>

      <div className="p-5 border border-slate-100 rounded-2xl">
        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-3">
          Blocked addresses ({suppressions.length + globalUnsubs.length})
        </p>
        {loading ? (
          <p className="text-sm text-slate-400 font-medium">Loading…</p>
        ) : suppressions.length === 0 && globalUnsubs.length === 0 ? (
          <p className="text-sm font-bold text-slate-500">Nobody is blocked.</p>
        ) : (
          <div className="space-y-2">
            {[...suppressions.map((x: any) => ({ ...x, kind: x.reason })), ...globalUnsubs.map((x: any) => ({ ...x, kind: 'UNSUBSCRIBED' }))].map((row: any, i: number) => (
              <div key={i} className="flex items-center justify-between gap-3 py-2 border-b border-slate-50 last:border-0">
                <div className="min-w-0">
                  <p className="text-xs font-bold truncate">{row.emailAddress}</p>
                  <p className="text-[10px] text-slate-400 font-medium">{row.kind} · {new Date(row.createdAt).toLocaleDateString()}</p>
                </div>
                {!isViewer && (
                  <button onClick={() => unblock(row.emailAddress)} disabled={working === row.emailAddress} className="shrink-0 text-[10px] font-black uppercase tracking-widest text-rose-600 hover:underline disabled:opacity-50">
                    Unblock
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="p-5 border border-slate-100 rounded-2xl space-y-3">
        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Webhook endpoints</p>
        {hooks.length === 0 ? (
          <p className="text-xs text-slate-400 font-medium">Could not read them from Resend.</p>
        ) : hooks.map((w: any) => (
          <div key={w.id} className="text-[11px]">
            <span className={`font-black uppercase tracking-widest ${w.status === 'enabled' ? 'text-emerald-700' : 'text-rose-600'}`}>{w.status}</span>
            <span className="text-slate-500 font-medium"> — {w.endpoint}</span>
            {w.looksInbound && <span className="text-slate-400"> · receives inbound</span>}
          </div>
        ))}
        <p className="text-[10px] font-bold text-slate-400 leading-relaxed">
          A disabled endpoint drops every event until re-enabled and never backfills. If one shows disabled, re-enable it in Resend, then recover what was missed below.
        </p>
      </div>

      {!isViewer && (
        <div className="p-5 border border-slate-100 rounded-2xl space-y-3">
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Recover missed inbound mail</p>
          <div className="flex gap-2 flex-wrap">
            <button onClick={() => runBackfill(false)} disabled={working === 'backfill'} className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-[10px] font-black uppercase tracking-widest hover:bg-slate-200 transition-colors disabled:opacity-50">
              {working === 'backfill' ? '…' : 'Check what is missing'}
            </button>
            {backfill && backfill.dryRun && (backfill.missingLocally ?? 0) > 0 && (
              <button onClick={() => runBackfill(true)} disabled={working === 'backfill'} className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-[10px] font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50">
                Import {backfill.missingLocally} message{backfill.missingLocally === 1 ? '' : 's'}
              </button>
            )}
          </div>
          {backfill && (
            <p className="text-[11px] text-slate-500 font-medium">
              Resend holds {backfill.resendHolds}; {backfill.alreadyStored} already here; <strong>{backfill.missingLocally} missing</strong>
              {backfill.oldestMissing ? ` (${new Date(backfill.oldestMissing).toLocaleDateString()} onward)` : ''}.
              {backfill.dryRun ? ' Nothing was written.' : ` Imported ${backfill.importedCount}.`}
              {' '}Safe to run again — duplicates are ignored.
            </p>
          )}
        </div>
      )}
    </div>
  );
};


const CdfiManagement = ({ isViewer }: { isViewer?: boolean }) => {
  const [cdfis, setCdfis] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try { setCdfis(await adminService.getCdfiApplicants()); }
    catch { setCdfis([]); }
    finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const activate = async (id: string) => {
    setWorking(id);
    try { await adminService.activateCdfi(id); await load(); }
    catch (err: any) { alert(err.message); }
    finally { setWorking(null); }
  };

  const deactivate = async (id: string) => {
    if (!window.confirm('Suspend this CDFI partner? They will lose access to the portal.')) return;
    setWorking(id);
    try { await adminService.deactivateCdfi(id); await load(); }
    catch (err: any) { alert(err.message); }
    finally { setWorking(null); }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-xl font-black italic uppercase tracking-tighter">CDFI Partner Management</h3>
          <p className="text-xs text-slate-400 font-medium mt-1">Review applicants and activate CDFI accounts to enable the partner portal and first-loss fund.</p>
        </div>
        <button onClick={load} aria-label="Refresh" className="p-2 hover:bg-slate-100 rounded-xl transition-colors">
          <RefreshCw className="w-4 h-4 text-slate-400" />
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16">
          <div className="w-8 h-8 border-4 border-emerald-600/20 border-t-emerald-600 rounded-full animate-spin" />
        </div>
      ) : cdfis.length === 0 ? (
        <div className="p-12 text-center border-2 border-dashed border-slate-100 rounded-[2rem]">
          <Landmark className="w-10 h-10 text-slate-200 mx-auto mb-3" />
          <p className="text-slate-400 font-bold">No CDFI applicants yet.</p>
          <p className="text-xs text-slate-300 font-medium mt-1">CDFIs register through the signup flow and appear here for review.</p>
        </div>
      ) : (
        <div className="bg-white border border-slate-100 rounded-[2rem] overflow-hidden">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-slate-50">
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Organization</th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Certification #</th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Regions</th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Status</th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Applied</th>
                <th className="px-6 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Actions</th>
              </tr>
            </thead>
            <tbody>
              {cdfis.map((cdfi: any) => (
                <tr key={cdfi.id} className="border-b border-slate-50 hover:bg-slate-50/50 transition-colors">
                  <td className="px-6 py-4">
                    <p className="font-black text-sm">{cdfi.orgName}</p>
                    <p className="text-xs text-slate-400 font-medium">{cdfi.user?.email}</p>
                  </td>
                  <td className="px-6 py-4 font-mono text-xs text-slate-600">{cdfi.cdfiCertificationNumber}</td>
                  <td className="px-6 py-4 text-xs text-slate-500 font-medium">
                    {(() => {
                      try {
                        const r = JSON.parse(cdfi.lendingRegions || '[]');
                        return Array.isArray(r) && r.length > 0 ? r.join(', ') : '—';
                      } catch { return cdfi.lendingRegions || '—'; }
                    })()}
                  </td>
                  <td className="px-6 py-4">
                    <span className={`px-3 py-1.5 rounded-full text-[9px] font-black uppercase tracking-widest ${STATUS_STYLES[cdfi.partnershipStatus] ?? 'bg-slate-100 text-slate-500'}`}>
                      {cdfi.partnershipStatus}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-xs text-slate-400 font-medium">
                    {new Date(cdfi.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-6 py-4">
                    {isViewer ? (
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">—</span>
                    ) : (
                      <div className="flex gap-2">
                        {cdfi.partnershipStatus !== 'active' && (
                          <button
                            onClick={() => activate(cdfi.id)}
                            disabled={working === cdfi.id}
                            className="px-4 py-2 bg-emerald-50 text-emerald-700 rounded-xl text-[9px] font-black uppercase tracking-widest hover:bg-emerald-600 hover:text-white transition-all disabled:opacity-40"
                          >
                            {working === cdfi.id ? '…' : 'Activate'}
                          </button>
                        )}
                        {cdfi.partnershipStatus === 'active' && (
                          <button
                            onClick={() => deactivate(cdfi.id)}
                            disabled={working === cdfi.id}
                            className="px-4 py-2 bg-red-50 text-red-500 rounded-xl text-[9px] font-black uppercase tracking-widest hover:bg-red-500 hover:text-white transition-all disabled:opacity-40"
                          >
                            {working === cdfi.id ? '…' : 'Suspend'}
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="p-4 bg-blue-50 border border-blue-100 rounded-2xl text-xs text-blue-700 font-medium">
        <strong>Activation</strong> creates the CDFI's first-loss reserve fund, sets status to <em>active</em>, and unlocks the CDFI Partner Portal. The CDFI must log in after activation for the portal to show live data.
      </div>
    </div>
  );
};

// ── User Detail Modal ────────────────────────────────────────────────────────

const UserDetailModal = ({ user, onClose, onRefresh, isViewer }: { user: any; onClose: () => void; onRefresh: () => void; isViewer?: boolean }) => {
  const [tab, setTab] = useState<'info' | 'credits' | 'password' | 'erasure'>('info');
  // Right-to-erasure, for a request that arrived by email from someone who
  // cannot sign in and action it themselves.
  const [erasureReason, setErasureReason] = useState('');
  const [erasureTyped, setErasureTyped] = useState('');
  const [erasureResult, setErasureResult] = useState<any>(null);
  const [editData, setEditData] = useState({ firstName: user.firstName || '', lastName: user.lastName || '', role: user.role });
  const [creditAmount, setCreditAmount] = useState('');
  const [creditReason, setCreditReason] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const flash = (ok: boolean, text: string) => { setMsg({ ok, text }); setTimeout(() => setMsg(null), 4000); };

  const saveEdit = async () => {
    setSaving(true);
    try { await adminService.editUser(user.id, editData); flash(true, 'User updated.'); onRefresh(); }
    catch (e: any) { flash(false, e.message); }
    finally { setSaving(false); }
  };

  const saveCredits = async () => {
    if (!creditAmount || !creditReason) return;
    setSaving(true);
    try { await adminService.issueCredits(user.id, parseFloat(creditAmount), creditReason); flash(true, 'Credits issued.'); setCreditAmount(''); setCreditReason(''); }
    catch (e: any) { flash(false, e.message); }
    finally { setSaving(false); }
  };

  const savePwd = async () => {
    if (!newPassword || newPassword.length < 10) { flash(false, 'Password must be at least 10 characters.'); return; }
    setSaving(true);
    try { await adminService.resetUserPassword(user.id, newPassword); flash(true, 'Password reset.'); setNewPassword(''); }
    catch (e: any) { flash(false, e.message); }
    finally { setSaving(false); }
  };

  // Erasure cannot be undone, so it asks for the account's own email address to
  // be typed out. A confirm dialog is dismissed by reflex; transcribing the
  // address makes you look at which account you are about to erase.
  const isAdminAccount = user.role === 'PLATFORM' || user.role === 'PLATFORM_VIEWER';
  const erasureArmed =
    erasureReason.trim().length >= 3 &&
    erasureTyped.trim().toLowerCase() === String(user.email).toLowerCase() &&
    !isAdminAccount;

  const runErasure = async () => {
    if (!erasureArmed) return;
    setSaving(true);
    try {
      const res = await adminService.anonymizeUser(user.id, erasureReason.trim());
      setErasureResult(res);
      setErasureTyped('');
      onRefresh();
    } catch (e: any) {
      flash(false, e.message);
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20';

  return (
    <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
          <div>
            <p className="font-black text-lg">{user.firstName ? `${user.firstName} ${user.lastName || ''}` : user.email}</p>
            <p className="text-xs text-slate-400">{user.email} · {user.role}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-2 hover:bg-slate-100 rounded-xl"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex border-b border-slate-100">
          {(isViewer
            ? [['info', 'Info']] as const
            : [['info', 'Edit'], ['credits', 'Credits'], ['password', 'Password'], ['erasure', 'Erasure']] as const
          ).map(([id, label]) => (
            <button key={id} onClick={() => setTab(id as typeof tab)} className={`flex-1 py-3 text-xs font-bold uppercase tracking-wider transition-colors ${tab === id ? 'border-b-2 border-emerald-600 text-emerald-700' : 'text-slate-400 hover:text-slate-600'}`}>{label}</button>
          ))}
        </div>
        <div className="p-6 space-y-4">
          {msg && <div className={`px-4 py-2 rounded-xl text-xs font-bold ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}
          {tab === 'info' && (
            <>
              <div className="grid grid-cols-2 gap-4">
                <div><label htmlFor="adminporta-first-name" className="text-xs font-bold text-slate-500 uppercase tracking-wider">First Name</label><input id="adminporta-first-name" className={inputCls + ' mt-1'} value={editData.firstName} onChange={e => !isViewer && setEditData(p => ({ ...p, firstName: e.target.value }))} readOnly={isViewer} /></div>
                <div><label htmlFor="adminporta-last-name" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Last Name</label><input id="adminporta-last-name" className={inputCls + ' mt-1'} value={editData.lastName} onChange={e => !isViewer && setEditData(p => ({ ...p, lastName: e.target.value }))} readOnly={isViewer} /></div>
              </div>
              <div>
                <label htmlFor="adminporta-role" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Role</label>
                <select id="adminporta-role" className={inputCls + ' mt-1'} value={editData.role} onChange={e => !isViewer && setEditData(p => ({ ...p, role: e.target.value }))} disabled={isViewer}>
                  {['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'CDFI', 'PLATFORM', 'PLATFORM_VIEWER'].map(r => <option key={r}>{r}</option>)}
                </select>
              </div>
              {!isViewer && <button onClick={saveEdit} disabled={saving} className="w-full py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50">{saving ? 'Saving…' : 'Save Changes'}</button>}
            </>
          )}
          {tab === 'credits' && (
            <>
              <div><label htmlFor="adminporta-amount" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Amount ($)</label><input id="adminporta-amount" type="number" min="0" step="0.01" className={inputCls + ' mt-1'} value={creditAmount} onChange={e => setCreditAmount(e.target.value)} placeholder="10.00" /></div>
              <div><label htmlFor="adminporta-reason" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Reason</label><input id="adminporta-reason" className={inputCls + ' mt-1'} value={creditReason} onChange={e => setCreditReason(e.target.value)} placeholder="Promotional credit, support adjustment…" /></div>
              <button onClick={saveCredits} disabled={saving || !creditAmount || !creditReason} className="w-full py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50">{saving ? 'Issuing…' : 'Issue Credits'}</button>
            </>
          )}
          {tab === 'password' && (
            <>
              <div><label htmlFor="adminporta-new-password" className="text-xs font-bold text-slate-500 uppercase tracking-wider">New Password</label><input id="adminporta-new-password" type="password" className={inputCls + ' mt-1'} value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder="Min 10 characters" /></div>
              <p className="text-xs text-slate-400">This immediately overrides the user's current password. The user will need to use the new password on their next login.</p>
              <button onClick={savePwd} disabled={saving || newPassword.length < 10} className="w-full py-2.5 bg-rose-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-rose-700 transition-colors disabled:opacity-50">{saving ? 'Resetting…' : 'Reset Password'}</button>
            </>
          )}
          {tab === 'erasure' && (
            <>
              {erasureResult ? (
                <div className="space-y-3">
                  <div className="px-4 py-3 rounded-xl bg-emerald-50 text-emerald-800 text-xs font-bold">
                    Account anonymised and deactivated.
                  </div>
                  <div className="text-xs text-slate-600 space-y-1">
                    <p className="font-bold text-slate-900">What was removed</p>
                    <ul className="space-y-0.5 pl-4 list-disc">
                      <li>Name, phone, address and email on the account</li>
                      <li>Password and any two-factor secret</li>
                      <li>{erasureResult.scrubbed?.emailRecipients ?? 0} mail delivery record(s)</li>
                      <li>{erasureResult.scrubbed?.authEvents ?? 0} sign-in log entr(ies) — address, IP and device</li>
                      <li>{erasureResult.scrubbed?.waitlistEntries ?? 0} waitlist record(s)</li>
                      <li>{(erasureResult.scrubbed?.resetTokens ?? 0) + (erasureResult.scrubbed?.verificationTokens ?? 0)} live token(s) and {erasureResult.scrubbed?.recoveryCodes ?? 0} recovery code(s)</li>
                    </ul>
                    <p className="font-bold text-slate-900 pt-2">What was kept, on purpose</p>
                    <p>
                      Transactions, ledger entries and donation receipts stay, de-identified. A donation
                      receipt may have been claimed on a tax return, and the tax and program-compliance
                      obligations run for years.
                    </p>
                    {erasureResult.retainedForReview?.inboundEmails > 0 && (
                      <p className="text-amber-800 bg-amber-50 rounded-lg px-3 py-2 mt-2">
                        {erasureResult.retainedForReview.inboundEmails} support email(s) from this address
                        were <strong>not</strong> removed. Correspondence can evidence a dispute or a refund,
                        so whether it goes is your decision, not an automatic one.
                      </p>
                    )}
                  </div>
                </div>
              ) : isAdminAccount ? (
                <div className="px-4 py-3 rounded-xl bg-slate-50 text-slate-600 text-xs leading-relaxed">
                  <p className="font-bold text-slate-900 mb-1">Not available for administrator accounts.</p>
                  Erasure is a member's data right, not a way to manage staff accounts — allowing it here
                  would let one administrator destroy another's access and scrub the record of who they
                  were. Deactivate the account instead.
                </div>
              ) : (
                <>
                  <div className="px-4 py-3 rounded-xl bg-rose-50 text-rose-800 text-xs leading-relaxed">
                    <p className="font-bold mb-1">This cannot be undone.</p>
                    Use this only for a request from this person to be erased — typically one that arrived
                    by email from someone who cannot sign in to do it themselves. Their name, address,
                    phone, email and sign-in history are removed permanently. Financial records are kept,
                    de-identified, as tax law requires.
                  </div>
                  <div>
                    <label htmlFor="adminporta-where-the-request-came-from" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Where the request came from</label>
                    <input id="adminporta-where-the-request-came-from"
                      className={inputCls + ' mt-1'}
                      value={erasureReason}
                      onChange={e => setErasureReason(e.target.value)}
                      placeholder="e.g. emailed support 2026-12-26"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      Recorded in the audit log against your account. This is the evidence that the request
                      was real, which is what an auditor — or this person, later — will ask to see.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="adminporta-input" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Type the account's email to confirm</label>
                    <input id="adminporta-input"
                      className={inputCls + ' mt-1 font-mono'}
                      value={erasureTyped}
                      onChange={e => setErasureTyped(e.target.value)}
                      placeholder={user.email}
                      autoComplete="off"
                    />
                  </div>
                  <button
                    onClick={runErasure}
                    disabled={saving || !erasureArmed}
                    className="w-full py-2.5 bg-rose-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-rose-700 transition-colors disabled:opacity-50"
                  >
                    {saving ? 'Erasing…' : 'Anonymise This Account'}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

// ── Enhanced UserManagement with detail modal ─────────────────────────────────

const UserManagementEnhanced = ({ isViewer }: { isViewer?: boolean }) => {
  const [users, setUsers] = useState<any[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedUser, setSelectedUser] = useState<any | null>(null);

  const load = () => adminService.getUsers().then(setUsers);
  useEffect(() => { load(); }, []);

  const filteredUsers = users.filter(u =>
    u.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
    (u.firstName + ' ' + u.lastName).toLowerCase().includes(searchTerm.toLowerCase())
  );

  const toggleStatus = async (userId: string, current: boolean) => {
    try { await adminService.updateUserStatus(userId, !current); load(); }
    catch (err) { console.error(err); }
  };

  return (
    <div className="space-y-6">
      {selectedUser && <UserDetailModal user={selectedUser} onClose={() => setSelectedUser(null)} onRefresh={load} isViewer={isViewer} />}
      <div className="flex flex-col md:flex-row gap-4 justify-between items-center">
        <div className="relative w-full md:w-96">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <input type="text" aria-label="Search members by name or email" placeholder="Search by name or email…" className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/20" value={searchTerm} onChange={e => setSearchTerm(e.target.value)} />
        </div>
        <button onClick={load} aria-label="Refresh" className="p-2 hover:bg-slate-100 rounded-xl transition-colors"><RefreshCw className="w-4 h-4 text-slate-400" /></button>
      </div>
      <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-slate-50 border-b border-slate-100">
            <tr>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">User</th>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Role</th>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Status</th>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Joined</th>
              <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredUsers.length === 0 && (
              <tr><td colSpan={5} className="px-6 py-16 text-center text-slate-400 italic font-medium">No users found{searchTerm ? ' matching your search' : ''}.</td></tr>
            )}
            {filteredUsers.map(user => (
              <tr key={user.id} className="hover:bg-slate-50 transition-colors">
                <td className="px-6 py-4">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold text-xs">{user.firstName?.[0] || user.email[0].toUpperCase()}</div>
                    <div><div className="font-bold text-sm">{user.firstName ? `${user.firstName} ${user.lastName || ''}` : 'No Name'}</div><div className="text-xs text-slate-400">{user.email}</div></div>
                  </div>
                </td>
                <td className="px-6 py-4 text-sm font-medium text-slate-600">{user.role}</td>
                <td className="px-6 py-4"><span className={`px-2 py-1 rounded-full text-[10px] font-bold uppercase ${user.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>{user.isActive ? 'ACTIVE' : 'INACTIVE'}</span></td>
                <td className="px-6 py-4 text-sm text-slate-500">{new Date(user.createdAt).toLocaleDateString()}</td>
                <td className="px-6 py-4 text-right">
                  <div className="flex items-center justify-end gap-2">
                    <button onClick={() => setSelectedUser(user)} className="px-3 py-1.5 rounded-lg text-xs font-bold text-indigo-600 hover:bg-indigo-50 transition-colors flex items-center gap-1"><Eye className="w-3 h-3" /> {isViewer ? 'View' : 'Manage'}</button>
                    {!isViewer && <button onClick={() => toggleStatus(user.id, user.isActive)} className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${user.isActive ? 'text-rose-600 hover:bg-rose-50' : 'text-emerald-600 hover:bg-emerald-50'}`}>{user.isActive ? 'Deactivate' : 'Activate'}</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// ── Audit Log ────────────────────────────────────────────────────────────────

const AuditLogPanel = () => {
  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try { setEntries(await adminService.getAuditLog()); }
    catch { setEntries([]); }
    finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500 font-medium">All admin actions are logged here for compliance and accountability.</p>
        <button onClick={load} aria-label="Refresh" className="p-2 hover:bg-slate-100 rounded-xl transition-colors"><RefreshCw className={`w-4 h-4 text-slate-400 ${loading ? 'animate-spin' : ''}`} /></button>
      </div>
      {loading ? (
        <div className="p-16 text-center text-slate-400 font-medium">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-100 p-16 text-center text-slate-400 font-medium italic">No audit entries yet.</div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
          <table className="w-full text-left">
            <thead className="bg-slate-50 border-b border-slate-100">
              <tr>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">When</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Action</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Target</th>
                <th className="px-6 py-4 text-xs font-bold uppercase tracking-wider text-slate-500">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.map((e: any) => (
                <tr key={e.id} className="hover:bg-slate-50 transition-colors">
                  <td className="px-6 py-4 text-xs text-slate-400 whitespace-nowrap">{new Date(e.createdAt).toLocaleString()}</td>
                  <td className="px-6 py-4"><span className="px-2 py-1 bg-slate-100 rounded-full text-[10px] font-black uppercase tracking-widest text-slate-600">{e.action}</span></td>
                  <td className="px-6 py-4 text-xs font-mono text-slate-500">{e.targetId ? e.targetId.slice(0, 12) + '…' : '—'}</td>
                  <td className="px-6 py-4 text-xs text-slate-500">{e.detail || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

// ── Admin Settings (password, demo mode, flags, demo reset) ──────────────────

const AdminSettings = ({ isViewer }: { isViewer?: boolean }) => {
  // A view-only admin still gets the two-factor panel. They can read every
  // member record on the platform, so their account is worth protecting just as
  // much; "view-only" limits what they can change about the platform, not what
  // they can do to secure themselves.
  if (isViewer) return (
    <div className="max-w-2xl space-y-8">
      <div className="bg-blue-50 border border-blue-100 rounded-2xl p-8 flex items-center gap-5">
        <Eye className="w-8 h-8 text-blue-400 shrink-0" />
        <div>
          <p className="font-black text-base text-blue-900">View-Only Access</p>
          <p className="text-sm text-blue-600 mt-1">Password changes, demo mode, feature flags, and demo reset are only available to full Platform Admin accounts.</p>
        </div>
      </div>
      <TwoFactorPanel />
    </div>
  );
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdMsg, setPwdMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [savingPwd, setSavingPwd] = useState(false);

  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [togglingFlag, setTogglingFlag] = useState<string | null>(null);

  const [resetting, setResetting] = useState(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);

  const inputCls = 'w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20';

  useEffect(() => {
    adminService.getFeatureFlags().then(setFlags);
  }, []);

  const changePwd = async () => {
    if (newPwd !== confirmPwd) { setPwdMsg({ ok: false, text: 'Passwords do not match.' }); return; }
    if (newPwd.length < 8) { setPwdMsg({ ok: false, text: 'Password must be at least 8 characters.' }); return; }
    setSavingPwd(true);
    try {
      await adminService.changeAdminPassword(currentPwd, newPwd);
      setPwdMsg({ ok: true, text: 'Password changed successfully.' });
      setCurrentPwd(''); setNewPwd(''); setConfirmPwd('');
    } catch (e: any) {
      setPwdMsg({ ok: false, text: e.message || 'Failed to change password.' });
    } finally {
      setSavingPwd(false);
    }
  };

  const toggleFlag = async (key: string) => {
    setTogglingFlag(key);
    try {
      await adminService.updateFeatureFlag(key, !flags[key]);
      setFlags(prev => ({ ...prev, [key]: !prev[key] }));
    } catch (e: any) { alert(e.message); }
    finally { setTogglingFlag(null); }
  };

  const resetDemo = async () => {
    if (!window.confirm('This will wipe ALL transactions and reset every account balance to $0. This cannot be undone. Continue?')) return;
    setResetting(true);
    try {
      const result = await adminService.resetDemo();
      setResetMsg(result.message || 'Demo data reset successfully.');
    } catch (e: any) {
      setResetMsg('Error: ' + e.message);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-8 max-w-2xl">
      <TwoFactorPanel />

      {/* Password Change */}
      <div className="bg-white p-6 rounded-2xl border border-slate-100 space-y-4">
        <div className="flex items-center gap-3 mb-2">
          <div className="p-2 bg-slate-100 rounded-xl"><KeyRound className="w-4 h-4 text-slate-600" /></div>
          <div><h4 className="font-black text-base">Change Admin Password</h4><p className="text-xs text-slate-400">Update your admin portal credentials.</p></div>
        </div>
        {pwdMsg && <div className={`px-4 py-2 rounded-xl text-xs font-bold ${pwdMsg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{pwdMsg.text}</div>}
        <div><label htmlFor="adminporta-current-password" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Current Password</label><input id="adminporta-current-password" type="password" className={inputCls + ' mt-1'} value={currentPwd} onChange={e => setCurrentPwd(e.target.value)} /></div>
        <div><label htmlFor="adminporta-new-password-2" className="text-xs font-bold text-slate-500 uppercase tracking-wider">New Password</label><input id="adminporta-new-password-2" type="password" className={inputCls + ' mt-1'} value={newPwd} onChange={e => setNewPwd(e.target.value)} /></div>
        <div><label htmlFor="adminporta-confirm-new-password" className="text-xs font-bold text-slate-500 uppercase tracking-wider">Confirm New Password</label><input id="adminporta-confirm-new-password" type="password" className={inputCls + ' mt-1'} value={confirmPwd} onChange={e => setConfirmPwd(e.target.value)} /></div>
        <button onClick={changePwd} disabled={savingPwd || !currentPwd || !newPwd || !confirmPwd} className="px-5 py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50">{savingPwd ? 'Saving…' : 'Update Password'}</button>
      </div>

      {CASH_PAYMENTS_LOCKED && (
        <div className="bg-white p-6 rounded-2xl border border-slate-100 flex items-start gap-3">
          <div className="p-2 bg-slate-100 rounded-xl"><Lock className="w-4 h-4 text-slate-600" /></div>
          <div className="space-y-1">
            <h4 className="font-black text-base">Cash sales: locked</h4>
            <p className="text-sm text-slate-600">{CASH_LOCKED_MESSAGE}</p>
            <p className="text-sm text-slate-600">Still needed: the lawyer's answer, the accountant's answer, the weekly collection build, a real test sale and a small trial. There is no switch here on purpose. Unlocking takes a new release of the app.</p>
          </div>
        </div>
      )}

      {/* Feature Flags */}
      <div className="bg-white p-6 rounded-2xl border border-slate-100 space-y-4">
        <div className="flex items-center gap-3 mb-2">
          <div className="p-2 bg-indigo-50 rounded-xl"><Settings className="w-4 h-4 text-indigo-600" /></div>
          <div><h4 className="font-black text-base">Feature Flags</h4><p className="text-xs text-slate-400">Enable or disable platform features without redeployment.</p></div>
        </div>
        {Object.keys(flags).length === 0 ? (
          <p className="text-sm text-slate-400 italic">Loading flags…</p>
        ) : (
          <div className="space-y-3">
            {Object.entries(flags).map(([key, val]) => (
              <div key={key} className="flex items-center justify-between p-4 bg-slate-50 rounded-xl">
                <span className="text-sm font-bold text-slate-700">{key}</span>
                <button onClick={() => toggleFlag(key)} disabled={togglingFlag === key} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-widest transition-colors disabled:opacity-50 ${val ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'bg-slate-200 text-slate-500 hover:bg-slate-300'}`}>
                  {val ? <ToggleRight className="w-4 h-4" /> : <ToggleLeft className="w-4 h-4" />}
                  {val ? 'Enabled' : 'Disabled'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Demo Reset */}
      <div className="bg-white p-6 rounded-2xl border border-rose-100 space-y-4">
        <div className="flex items-center gap-3 mb-2">
          <div className="p-2 bg-rose-50 rounded-xl"><Trash2 className="w-4 h-4 text-rose-600" /></div>
          <div><h4 className="font-black text-base">Reset Platform Data</h4><p className="text-xs text-slate-400">Wipe all transactions and reset every account balance to $0. Use to return the platform to a clean pre-launch state.</p></div>
        </div>
        {resetMsg && <div className="px-4 py-2 bg-amber-50 border border-amber-100 rounded-xl text-xs font-bold text-amber-700">{resetMsg}</div>}
        <button onClick={resetDemo} disabled={resetting} className="flex items-center gap-2 px-5 py-2.5 bg-rose-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-rose-700 transition-colors disabled:opacity-50">
          {resetting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
          {resetting ? 'Resetting…' : 'Reset All Platform Data'}
        </button>
      </div>
    </div>
  );
};

// ── Support Inbox ─────────────────────────────────────────────────────────────

const SupportInbox = ({ isViewer }: { isViewer?: boolean }) => {
  const [emails, setEmails]               = useState<any[]>([]);
  const [selected, setSelected]           = useState<any | null>(null);
  const [loading, setLoading]             = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [replyBody, setReplyBody]         = useState('');
  const [sending, setSending]             = useState(false);
  const [sendMsg, setSendMsg]             = useState<{ ok: boolean; text: string } | null>(null);
  const [deleting, setDeleting]           = useState<string | null>(null);
  const [clearingRead, setClearingRead]   = useState(false);
  const [composing, setComposing]         = useState(false);
  const [composeTo, setComposeTo]         = useState('');
  const [composeToName, setComposeToName] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeBody, setComposeBody]     = useState('');
  const [composeSending, setComposeSending] = useState(false);
  const [composeMsg, setComposeMsg]       = useState<{ ok: boolean; text: string } | null>(null);

  async function load() {
    setLoading(true);
    try {
      const data = await apiClient.get<{ emails: any[] }>('/inbound');
      setEmails(data.emails ?? []);
    } finally {
      setLoading(false);
    }
  }

  async function open(email: any) {
    setSelected(null);
    setReplyBody('');
    setSendMsg(null);
    setDetailLoading(true);
    try {
      const data = await apiClient.get<{ email: any }>(`/inbound/${email.id}`);
      setSelected(data.email);
      setEmails(prev => prev.map(e => e.id === email.id ? { ...e, isRead: true } : e));
    } finally {
      setDetailLoading(false);
    }
  }

  async function sendReply() {
    if (!selected || !replyBody.trim()) return;
    setSending(true);
    setSendMsg(null);
    try {
      await apiClient.post(`/inbound/${selected.id}/reply`, { body: replyBody });
      const newReply = { id: Date.now().toString(), body: replyBody.trim(), sentAt: new Date().toISOString() };
      setSendMsg({ ok: true, text: 'Reply sent and saved to thread.' });
      setReplyBody('');
      setSelected((prev: any) => prev ? {
        ...prev,
        isReplied: true,
        repliedAt: new Date().toISOString(),
        replies: [...(prev.replies ?? []), newReply],
      } : prev);
      setEmails(prev => prev.map(e => e.id === selected.id ? { ...e, isReplied: true } : e));
    } catch (err: any) {
      setSendMsg({ ok: false, text: err?.status === 409 ? err.message : 'Failed to send. Please try again.' });
    } finally {
      setSending(false);
    }
  }

  async function clearRead() {
    const readCount = emails.filter(e => e.isRead).length;
    if (readCount === 0) return;
    if (!window.confirm(`Delete all ${readCount} read email${readCount !== 1 ? 's' : ''}? Unread emails will not be touched.`)) return;
    setClearingRead(true);
    try {
      await apiClient.delete('/inbound/read');
      setEmails(prev => prev.filter(e => !e.isRead));
      if (selected && selected.isRead) setSelected(null);
    } finally {
      setClearingRead(false);
    }
  }

  async function deleteThread(emailId: string) {
    if (!window.confirm('Delete this email thread? This cannot be undone.')) return;
    setDeleting(emailId);
    try {
      await apiClient.delete(`/inbound/${emailId}`);
      setEmails(prev => prev.filter(e => e.id !== emailId));
      if (selected?.id === emailId) setSelected(null);
    } finally {
      setDeleting(null);
    }
  }

  async function sendCompose() {
    if (!composeTo.trim() || !composeSubject.trim() || !composeBody.trim()) return;
    setComposeSending(true);
    setComposeMsg(null);
    try {
      const html = composeBody.trim().split('\n\n')
        .map(p => `<p style="margin:0 0 1em 0">${p.replace(/\n/g, '<br/>')}</p>`).join('');
      await apiClient.post('/email/send', {
        to:      composeTo.trim(),
        toName:  composeToName.trim() || undefined,
        subject: composeSubject.trim(),
        html,
      });
      setComposeMsg({ ok: true, text: `Email sent to ${composeTo.trim()}.` });
      setComposeTo(''); setComposeToName(''); setComposeSubject(''); setComposeBody('');
    } catch (err: any) {
      setComposeMsg({ ok: false, text: err.message?.includes('expired') ? 'Session expired — please log in again.' : err.status === 409 ? err.message : 'Failed to send. Please try again.' });
    } finally {
      setComposeSending(false);
    }
  }

  useEffect(() => { load(); }, []);

  const unreadCount = emails.filter(e => !e.isRead).length;

  return (
    <div className="flex gap-0 h-[calc(100vh-160px)] min-h-[500px] bg-white rounded-2xl border border-slate-100 overflow-hidden">
      {/* Thread list */}
      <div className="w-80 shrink-0 border-r border-slate-100 flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
          <div>
            <span className="font-black text-sm">Inbox</span>
            {unreadCount > 0 && (
              <span className="ml-2 px-2 py-0.5 bg-emerald-600 text-white text-[10px] font-black rounded-full">{unreadCount}</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {!isViewer && emails.some(e => e.isRead) && (
              <button
                onClick={clearRead}
                disabled={clearingRead}
                className="flex items-center gap-1 px-2 py-1.5 text-[10px] font-black uppercase tracking-wider text-rose-500 hover:bg-rose-50 rounded-lg transition-colors disabled:opacity-50"
                title="Delete all read emails"
              >
                <Trash2 className="w-3 h-3" />
                {clearingRead ? 'Clearing…' : 'Clear read'}
              </button>
            )}
            {!isViewer && (
              <button
                onClick={() => { setComposing(true); setSelected(null); setComposeMsg(null); }}
                className="flex items-center gap-1 px-2 py-1.5 text-[10px] font-black uppercase tracking-wider text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                title="Compose new email"
              >
                <Edit3 className="w-3 h-3" /> Compose
              </button>
            )}
            <button onClick={load} aria-label="Refresh" className="p-1.5 hover:bg-slate-100 rounded-lg transition-colors">
              <RefreshCw className={`w-3.5 h-3.5 text-slate-400 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {loading && emails.length === 0 ? (
            <div className="flex items-center justify-center py-16 text-slate-400 text-sm">Loading…</div>
          ) : emails.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 gap-3 text-slate-300">
              <Inbox className="w-10 h-10" />
              <p className="text-sm font-bold text-slate-400">No messages yet</p>
              <p className="text-xs text-slate-300 text-center px-6">Emails sent to support@goodcircles.org will appear here.</p>
            </div>
          ) : (
            emails.map(email => (
              <div
                key={email.id}
                className={`group relative border-b border-slate-50 transition-colors hover:bg-slate-50 ${selected?.id === email.id ? 'bg-emerald-50 border-l-2 border-l-emerald-500' : ''}`}
              >
                <button
                  onClick={() => open(email)}
                  className="w-full text-left px-5 py-4 pr-10"
                >
                  <div className="flex items-start justify-between gap-2 mb-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {!email.isRead && <Circle className="w-2 h-2 text-emerald-500 fill-emerald-500 shrink-0" />}
                      <span className={`text-xs truncate ${!email.isRead ? 'font-black text-slate-900' : 'font-medium text-slate-600'}`}>
                        {email.fromName || email.fromAddress}
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-400 shrink-0 whitespace-nowrap">
                      {new Date(email.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                    </span>
                  </div>
                  <p className={`text-xs truncate mb-1 ${!email.isRead ? 'font-bold text-slate-800' : 'text-slate-600'}`}>{email.subject}</p>
                  {email.isReplied && (
                    <span className="text-[10px] font-bold text-emerald-600 flex items-center gap-1">
                      <CornerDownLeft className="w-2.5 h-2.5" /> Replied
                    </span>
                  )}
                </button>
                {!isViewer && (
                  <button
                    onClick={() => deleteThread(email.id)}
                    disabled={deleting === email.id}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 opacity-0 group-hover:opacity-100 text-slate-300 hover:text-rose-500 hover:bg-rose-50 rounded-lg transition-all"
                    title="Delete thread"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Detail pane */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {detailLoading ? (
          <div className="flex items-center justify-center flex-1 text-slate-400 text-sm">Loading…</div>
        ) : composing ? (
          <div className="flex flex-col h-full">
            {/* Compose header */}
            <div className="flex items-center justify-between px-8 py-5 border-b border-slate-100">
              <h3 className="font-black text-lg text-slate-900">New Message</h3>
              <button
                onClick={() => { setComposing(false); setComposeMsg(null); }}
                className="p-1.5 hover:bg-slate-100 rounded-lg transition-colors text-slate-400 hover:text-slate-600"
                title="Discard"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Compose fields */}
            <div className="flex-1 overflow-y-auto px-8 py-6 flex flex-col gap-4">
              {composeMsg && (
                <div className={`px-4 py-3 rounded-xl text-xs font-bold ${composeMsg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                  {composeMsg.text}
                </div>
              )}
              <div className="flex gap-3">
                <div className="flex-1">
                  <label htmlFor="adminporta-to" className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1 block">To *</label>
                  <input id="adminporta-to"
                    type="email"
                    placeholder="recipient@example.com"
                    value={composeTo}
                    onChange={e => setComposeTo(e.target.value)}
                    className="w-full text-sm border border-slate-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 focus:border-emerald-400 bg-white"
                  />
                </div>
                <div className="flex-1">
                  <label htmlFor="adminporta-recipient-name" className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1 block">Recipient name</label>
                  <input id="adminporta-recipient-name"
                    type="text"
                    placeholder="Jane Smith (optional)"
                    value={composeToName}
                    onChange={e => setComposeToName(e.target.value)}
                    className="w-full text-sm border border-slate-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 focus:border-emerald-400 bg-white"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="adminporta-subject" className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1 block">Subject *</label>
                <input id="adminporta-subject"
                  type="text"
                  placeholder="Subject"
                  value={composeSubject}
                  onChange={e => setComposeSubject(e.target.value)}
                  className="w-full text-sm border border-slate-200 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 focus:border-emerald-400 bg-white"
                />
              </div>
              <div className="flex-1">
                <label htmlFor="adminporta-message" className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1 block">Message *</label>
                <textarea id="adminporta-message"
                  rows={12}
                  placeholder="Write your message here…&#10;&#10;Separate paragraphs with a blank line."
                  value={composeBody}
                  onChange={e => setComposeBody(e.target.value)}
                  className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 resize-none focus:outline-none focus:ring-2 focus:ring-emerald-400/30 focus:border-emerald-400 bg-white"
                />
              </div>
            </div>

            {/* Compose footer */}
            <div className="px-8 py-4 border-t border-slate-100 bg-slate-50/60 flex items-center justify-between gap-4">
              <p className="text-[10px] text-slate-400">Sent from support@goodcircles.org</p>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => { setComposing(false); setComposeMsg(null); setComposeTo(''); setComposeToName(''); setComposeSubject(''); setComposeBody(''); }}
                  className="px-4 py-2 text-xs font-bold text-slate-500 hover:text-slate-700 transition-colors"
                >
                  Discard
                </button>
                <button
                  onClick={sendCompose}
                  disabled={composeSending || !composeTo.trim() || !composeSubject.trim() || !composeBody.trim()}
                  className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50"
                >
                  {composeSending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  {composeSending ? 'Sending…' : 'Send'}
                </button>
              </div>
            </div>
          </div>
        ) : !selected ? (
          <div className="flex flex-col items-center justify-center flex-1 gap-3 text-slate-300">
            <MailOpen className="w-12 h-12" />
            <p className="text-sm font-bold text-slate-400">Select a message</p>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="px-8 py-5 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h3 className="font-black text-lg text-slate-900 mb-2">{selected.subject}</h3>
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-500">
                  <span><strong>From:</strong> {selected.fromName ? `${selected.fromName} <${selected.fromAddress}>` : selected.fromAddress}</span>
                  <span><strong>To:</strong> {selected.toAddress}</span>
                  <span><strong>Received:</strong> {new Date(selected.createdAt).toLocaleString()}</span>
                </div>
              </div>
              {!isViewer && (
                <button
                  onClick={() => deleteThread(selected.id)}
                  disabled={deleting === selected.id}
                  className="shrink-0 flex items-center gap-1.5 px-3 py-2 text-xs font-bold text-rose-500 hover:bg-rose-50 rounded-xl transition-colors"
                  title="Delete thread"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              )}
            </div>

            {/* Thread — original message + saved replies */}
            <div className="flex-1 overflow-y-auto px-8 py-6 space-y-6">
              {/* Inbound message */}
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                  {selected.fromName || selected.fromAddress} · {new Date(selected.createdAt).toLocaleString()}
                </p>
                <div className="bg-slate-50 rounded-2xl rounded-tl-sm p-5">
                  {selected.htmlBody ? (
                    <iframe
                      srcDoc={selected.htmlBody}
                      className="w-full border-0"
                      style={{ minHeight: 120 }}
                      sandbox="allow-same-origin"
                      title="Email content"
                    />
                  ) : (
                    <pre className="text-sm text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">{selected.textBody || '(empty message)'}</pre>
                  )}
                </div>
              </div>

              {/* Saved replies */}
              {(selected.replies ?? []).map((reply: any) => (
                <div key={reply.id} className="flex flex-col items-end">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                    You (support@goodcircles.org) · {new Date(reply.sentAt).toLocaleString()}
                  </p>
                  <div className="bg-emerald-600 text-white rounded-2xl rounded-tr-sm px-5 py-4 max-w-[85%]">
                    <pre className="text-sm whitespace-pre-wrap font-sans leading-relaxed">{reply.body}</pre>
                  </div>
                </div>
              ))}
            </div>

            {/* Reply composer */}
            {isViewer ? (
              <div className="px-8 py-4 border-t border-slate-100 bg-slate-50/60 flex items-center gap-2">
                <Eye className="w-4 h-4 text-slate-300 shrink-0" />
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">View Only — replies require a full Platform Admin account</p>
              </div>
            ) : (
              <div className="px-8 py-5 border-t border-slate-100 bg-slate-50/60">
                {sendMsg && (
                  <div className={`mb-3 px-4 py-2 rounded-xl text-xs font-bold ${sendMsg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                    {sendMsg.text}
                  </div>
                )}
                <div className="flex gap-3 items-end">
                  <textarea aria-label="Reply message"
                    rows={3}
                    placeholder={`Reply to ${selected.fromName || selected.fromAddress}…`}
                    value={replyBody}
                    onChange={e => setReplyBody(e.target.value)}
                    className="flex-1 text-sm text-slate-700 border border-slate-200 rounded-xl px-4 py-3 resize-none focus:outline-none focus:ring-2 focus:ring-emerald-400/30 focus:border-emerald-400 bg-white"
                  />
                  <button
                    onClick={sendReply}
                    disabled={sending || !replyBody.trim()}
                    className="flex items-center gap-2 px-5 py-3 bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-widest hover:bg-emerald-700 transition-colors disabled:opacity-50 shrink-0"
                  >
                    {sending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    {sending ? 'Sending…' : 'Send'}
                  </button>
                </div>
                <p className="text-[10px] text-slate-400 mt-2">Sent from support@goodcircles.org · Replies are saved to this thread.</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

// Main View

const BRIEFING_STATUS: Record<string, { label: string; cls: string }> = {
  pending:   { label: 'Pending',   cls: 'bg-amber-100 text-amber-700' },
  scheduled: { label: 'Scheduled', cls: 'bg-blue-100 text-blue-700' },
  completed: { label: 'Completed', cls: 'bg-emerald-100 text-emerald-700' },
};

const BriefingRequests = ({ isViewer }: { isViewer?: boolean }) => {
  const token = localStorage.getItem('gc_auth_token');
  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [tab, setTab]         = useState<'CDFI' | 'MUNICIPAL'>('CDFI');
  const [notes, setNotes]     = useState<Record<string, string>>({});
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => { load(); }, []);

  async function load() {
    setLoading(true);
    try {
      const res  = await fetch('/api/waitlist/admin/briefings', { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      const all  = data.entries ?? [];
      setEntries(all);
      const n: Record<string, string> = {};
      all.forEach((e: any) => { n[e.id] = e.briefingNotes ?? ''; });
      setNotes(n);
    } finally {
      setLoading(false);
    }
  }

  async function updateStatus(id: string, status: string) {
    await fetch(`/api/waitlist/admin/briefings/${id}`, {
      method:  'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ status }),
    });
    setEntries(prev => prev.map(e => e.id === id ? { ...e, briefingStatus: status } : e));
  }

  async function saveNotes(id: string) {
    await fetch(`/api/waitlist/admin/briefings/${id}`, {
      method:  'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ notes: notes[id] ?? '' }),
    });
  }

  async function dismiss(id: string) {
    setDeleting(id);
    await fetch(`/api/waitlist/admin/briefings/${id}`, {
      method:  'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    setEntries(prev => prev.filter(e => e.id !== id));
    setDeleting(null);
  }

  // Someone who joined earlier as a neighbor, merchant or nonprofit keeps that
  // role, so file their request by what the partner form asked them for.
  const kindOf = (e: any) => ['CDFI', 'MUNICIPAL'].includes(e.role) ? e.role
    : (e.cdfiCertNumber || e.lendingRegions?.length) ? 'CDFI' : 'MUNICIPAL';
  const visible = entries.filter(e => kindOf(e) === tab);
  const pending   = entries.filter(e => kindOf(e) === tab && !e.briefingStatus).length;
  const scheduled = entries.filter(e => kindOf(e) === tab && e.briefingStatus === 'scheduled').length;
  const completed = entries.filter(e => kindOf(e) === tab && e.briefingStatus === 'completed').length;

  return (
    <div className="space-y-6">
      {/* Tabs + counts */}
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div className="flex gap-2">
          {(['CDFI', 'MUNICIPAL'] as const).map(r => (
            <button key={r} onClick={() => setTab(r)}
              className={`px-5 py-2 rounded-xl text-xs font-bold transition-all ${tab === r ? 'bg-emerald-600 text-white shadow-sm' : 'bg-white border border-slate-200 text-slate-500 hover:bg-slate-50'}`}>
              {r === 'CDFI' ? 'CDFI Partners' : 'Municipal Partners'}
              <span className={`ml-2 px-1.5 py-0.5 rounded-full text-[10px] ${tab === r ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'}`}>
                {entries.filter(e => kindOf(e) === r).length}
              </span>
            </button>
          ))}
        </div>
        <div className="flex gap-3 text-xs font-bold">
          <span className="px-3 py-1.5 bg-amber-50 text-amber-700 rounded-full">{pending} Pending</span>
          <span className="px-3 py-1.5 bg-blue-50 text-blue-700 rounded-full">{scheduled} Scheduled</span>
          <span className="px-3 py-1.5 bg-emerald-50 text-emerald-700 rounded-full">{completed} Completed</span>
        </div>
      </div>

      {loading && <div className="text-center py-16 text-slate-400 text-sm font-bold">Loading...</div>}

      {!loading && visible.length === 0 && (
        <div className="bg-white rounded-2xl border border-slate-100 flex flex-col items-center justify-center py-16 text-slate-400">
          <div className="text-4xl mb-3">📋</div>
          <div className="text-sm font-bold">No briefing requests yet for {tab === 'CDFI' ? 'CDFI' : 'Municipal'} partners.</div>
        </div>
      )}

      <div className="grid gap-4">
        {visible.map(e => {
          const status = e.briefingStatus ?? 'pending';
          const badge  = BRIEFING_STATUS[status] ?? BRIEFING_STATUS.pending;
          return (
            <div key={e.id} className="bg-white rounded-2xl border border-slate-100 p-6 shadow-sm space-y-4">
              {/* Header */}
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <span className={`text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full ${badge.cls}`}>{badge.label}</span>
                    <span className="text-[10px] font-bold text-slate-400">{new Date(e.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                  </div>
                  <div className="font-black text-slate-900 text-lg">{e.email}</div>
                  <div className="text-sm text-slate-500 font-medium">{[e.city, e.state].filter(Boolean).join(', ') || 'Location not provided'}</div>
                </div>
                {/* Delete */}
                {!isViewer && (
                  <button onClick={() => dismiss(e.id)} disabled={deleting === e.id}
                    className="p-2 text-slate-300 hover:text-rose-500 hover:bg-rose-50 rounded-xl transition-all shrink-0"
                    title="Remove from briefing list">
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Role-specific details */}
              <div className="grid sm:grid-cols-2 gap-3">
                {tab === 'CDFI' ? (<>
                  {e.orgName        && <Detail label="Organization"    value={e.orgName} />}
                  {e.cdfiCertNumber && <Detail label="CDFI Cert #"     value={e.cdfiCertNumber} />}
                  {e.lendingRegions?.length > 0 && <Detail label="Lending Regions" value={e.lendingRegions.join(', ')} />}
                </>) : (<>
                  {e.jurisdiction      && <Detail label="Jurisdiction"      value={e.jurisdiction} />}
                  {e.decisionMakerRole && <Detail label="Role / Title"      value={e.decisionMakerRole} />}
                  {e.interestArea      && <Detail label="Area of Interest"  value={e.interestArea} />}
                </>)}
                <Detail label="Invite Code" value={e.inviteCode} mono />
              </div>

              {/* Admin notes */}
              <div>
                <label htmlFor="adminporta-admin-notes" className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">Admin Notes</label>
                <textarea id="adminporta-admin-notes"
                  rows={2}
                  value={notes[e.id] ?? ''}
                  onChange={ev => !isViewer && setNotes(prev => ({ ...prev, [e.id]: ev.target.value }))}
                  onBlur={() => !isViewer && saveNotes(e.id)}
                  readOnly={isViewer}
                  placeholder={isViewer ? '(view only)' : 'Add scheduling notes, contact details, etc…'}
                  className={`w-full text-sm text-slate-700 border border-slate-200 rounded-xl px-3 py-2 resize-none focus:outline-none focus:ring-2 focus:ring-emerald-400/30 focus:border-emerald-400 ${isViewer ? 'bg-slate-50 text-slate-400 cursor-default' : ''}`}
                />
              </div>

              {/* Status actions */}
              {!isViewer && (
                <div className="flex gap-2 pt-1">
                  {status !== 'scheduled' && status !== 'completed' && (
                    <button onClick={() => updateStatus(e.id, 'scheduled')}
                      className="px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-bold hover:bg-blue-700 transition-colors">
                      Mark Scheduled
                    </button>
                  )}
                  {status === 'scheduled' && (
                    <button onClick={() => updateStatus(e.id, 'completed')}
                      className="px-4 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold hover:bg-emerald-700 transition-colors">
                      Mark Completed
                    </button>
                  )}
                  {status !== 'pending' && (
                    <button onClick={() => updateStatus(e.id, '')}
                      className="px-4 py-2 bg-slate-100 text-slate-500 rounded-xl text-xs font-bold hover:bg-slate-200 transition-colors">
                      Reset to Pending
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const Detail = ({ label, value, mono }: { label: string; value: string; mono?: boolean }) => (
  <div className="bg-slate-50 rounded-xl px-4 py-3">
    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">{label}</div>
    <div className={`text-sm font-semibold text-slate-700 ${mono ? 'font-mono' : ''}`}>{value}</div>
  </div>
);

const ROLE_COLORS: Record<string, string> = {
  NEIGHBOR:  'bg-emerald-100 text-emerald-700',
  MERCHANT:  'bg-amber-100 text-amber-700',
  NONPROFIT: 'bg-rose-100 text-rose-700',
  CDFI:      'bg-yellow-100 text-yellow-800',
  MUNICIPAL: 'bg-blue-100 text-blue-700',
};

const WaitlistManagement = ({ isViewer }: { isViewer: boolean }) => {
  const token = localStorage.getItem('gc_auth_token');
  const [entries, setEntries]     = useState<any[]>([]);
  const [total, setTotal]         = useState(0);
  const [page, setPage]           = useState(1);
  const [roleFilter, setRoleFilter] = useState('');
  const [loading, setLoading]     = useState(false);
  const [tab, setTab]             = useState<'waitlist' | 'overflow'>('waitlist');
  const [loadError, setLoadError] = useState<string | null>(null);

  const limit = 50;

  useEffect(() => { load(); }, [tab, page, roleFilter]);

  async function load() {
    setLoading(true);
    try {
      const path = tab === 'waitlist'
        ? `/waitlist/admin?page=${page}&limit=${limit}${roleFilter ? `&role=${roleFilter}` : ''}`
        : `/waitlist/admin/overflow`;
      const data = await apiClient.get<{ entries?: any[]; total?: number }>(path);
      setEntries(data.entries ?? []);
      setTotal(data.total ?? (data.entries?.length ?? 0));
      setLoadError(null);
    } catch (e: any) {
      // A failed read must never be shown as an empty waitlist. This was a raw
      // fetch read through `data.entries ?? []` inside a try/finally with NO
      // catch, so any error -- a 429 from the shared rate limiter above all --
      // rendered "0 On Waitlist" while every real signup sat safely in the
      // database. Reported as lost members on 21 December; nothing was lost.
      setLoadError(e?.message || 'Could not load the waitlist.');
    } finally {
      setLoading(false);
    }
  }

  async function exportCsv() {
    const base = tab === 'waitlist'
      ? `/api/waitlist/admin?csv=true${roleFilter ? `&role=${roleFilter}` : ''}`
      : `/api/waitlist/admin/overflow?csv=true`;
    // The token goes in the Authorization header, never the query string. The
    // server only ever read it from the header, so the old `&token=` download
    // always came back 401 and saved nothing -- and a token in a URL lands in
    // browser history, server logs and any referrer.
    try {
      const res = await fetch(base, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = tab === 'waitlist' ? 'waitlist.csv' : 'waitlist-overflow.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      showToast(e?.message || 'Export failed.', 'error');
    }
  }

  const roles = ['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'CDFI', 'MUNICIPAL'];
  const pages = Math.ceil(total / limit);

  return (
    <div className="space-y-6">
      {loadError && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl px-5 py-4 text-sm font-semibold">
          The waitlist could not be loaded, so the numbers below are not a count of your members — {loadError}
          <button onClick={() => load()} className="ml-3 underline font-bold">Try again</button>
        </div>
      )}
      {/* Stats row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-100 p-5 text-center">
          <div className="text-3xl font-black text-slate-900">{total.toLocaleString()}</div>
          <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mt-1">
            {tab === 'waitlist' ? 'On Waitlist' : 'On Interest List'}
          </div>
        </div>
        {tab === 'waitlist' && roles.map(role => {
          const count = entries.filter(e => e.role === role).length;
          return (
            <div key={role} className="bg-white rounded-2xl border border-slate-100 p-5 text-center">
              <div className="text-2xl font-black text-slate-900">{count}</div>
              <div className={`text-xs font-bold uppercase tracking-wider mt-1 inline-block px-2 py-0.5 rounded-full ${ROLE_COLORS[role]}`}>{role}</div>
            </div>
          );
        })}
      </div>

      {/* Controls */}
      <div className="bg-white rounded-2xl border border-slate-100 p-4 flex flex-wrap gap-3 items-center justify-between">
        <div className="flex gap-2">
          <button onClick={() => { setTab('waitlist'); setPage(1); }}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${tab === 'waitlist' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>
            Waitlist
          </button>
          <button onClick={() => { setTab('overflow'); setPage(1); }}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${tab === 'overflow' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>
            Interest List (Overflow)
          </button>
        </div>
        <div className="flex gap-2 items-center">
          {tab === 'waitlist' && (
            <select aria-label="Filter by role" value={roleFilter} onChange={e => { setRoleFilter(e.target.value); setPage(1); }}
              className="text-xs border border-slate-200 rounded-xl px-3 py-2 font-bold text-slate-600 bg-white">
              <option value="">All Roles</option>
              {roles.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          )}
          <button onClick={load} aria-label="Refresh" className="p-2 rounded-xl hover:bg-slate-100 transition-colors">
            <RefreshCw className="w-4 h-4 text-slate-400" />
          </button>
          <button onClick={exportCsv}
            className="flex items-center gap-2 px-4 py-2 bg-slate-800 text-white rounded-xl text-xs font-bold hover:bg-slate-700 transition-colors">
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>
        </div>
      </div>

      {tab === 'waitlist' && !isViewer && <WaitlistSendPanel />}

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-100 overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-16 text-slate-400 text-sm font-bold">Loading...</div>
        ) : entries.length === 0 ? (
          <div className="flex items-center justify-center py-16 text-slate-400 text-sm font-bold">No entries yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50">
                  {tab === 'waitlist' && <th className="text-left px-5 py-3 text-xs font-bold text-slate-400 uppercase tracking-wider">#</th>}
                  <th className="text-left px-5 py-3 text-xs font-bold text-slate-400 uppercase tracking-wider">Email</th>
                  <th className="text-left px-5 py-3 text-xs font-bold text-slate-400 uppercase tracking-wider">Role</th>
                  {tab === 'waitlist' && <>
                    <th className="text-left px-5 py-3 text-xs font-bold text-slate-400 uppercase tracking-wider">Invite Code</th>
                    <th className="text-left px-5 py-3 text-xs font-bold text-slate-400 uppercase tracking-wider">Location</th>
                    <th className="text-left px-5 py-3 text-xs font-bold text-slate-400 uppercase tracking-wider">Redeemed</th>
                  </>}
                  <th className="text-left px-5 py-3 text-xs font-bold text-slate-400 uppercase tracking-wider">Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {entries.map((e: any) => (
                  <tr key={e.id} className="hover:bg-slate-50 transition-colors">
                    {tab === 'waitlist' && (
                      <td className="px-5 py-3 font-black text-slate-400 text-xs">#{e.position}</td>
                    )}
                    <td className="px-5 py-3 font-medium text-slate-700">{e.email}</td>
                    <td className="px-5 py-3">
                      <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-full ${ROLE_COLORS[e.role] ?? 'bg-slate-100 text-slate-500'}`}>
                        {e.role}
                      </span>
                    </td>
                    {tab === 'waitlist' && <>
                      <td className="px-5 py-3 font-mono text-xs text-slate-500">{e.inviteCode}</td>
                      <td className="px-5 py-3 text-xs text-slate-500">{[e.city, e.state].filter(Boolean).join(', ') || '—'}</td>
                      <td className="px-5 py-3">
                        {e.redeemedAt
                          ? <span className="text-[10px] font-bold text-emerald-600 bg-emerald-50 px-2 py-1 rounded-full">Redeemed</span>
                          : <span className="text-[10px] font-bold text-slate-400">—</span>}
                      </td>
                    </>}
                    <td className="px-5 py-3 text-xs text-slate-400">{new Date(e.createdAt).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Pagination */}
      {tab === 'waitlist' && pages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <button disabled={page === 1} onClick={() => setPage(p => p - 1)}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-white border border-slate-200 disabled:opacity-40 hover:bg-slate-50">
            Previous
          </button>
          <span className="text-xs font-bold text-slate-500">Page {page} of {pages}</span>
          <button disabled={page === pages} onClick={() => setPage(p => p + 1)}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-white border border-slate-200 disabled:opacity-40 hover:bg-slate-50">
            Next
          </button>
        </div>
      )}
    </div>
  );
};

type AdminSubView =
  | 'DASHBOARD' | 'USERS' | 'TRANSACTIONS' | 'FINANCIALS' | 'RECONCILIATION'
  | 'COOPS' | 'FUND' | 'MUNICIPAL' | 'DATA' | 'HEALTH'
  | 'DEMO' | 'AFFILIATE' | 'SENTINEL' | 'COMPLIANCE' | 'CDFI_MGMT' | 'MERCHANT_REVIEW' | 'EMAIL_DELIVERY'
  | 'AUDIT_LOG' | 'SETTINGS' | 'INTEGRITY' | 'WAITLIST' | 'BRIEFINGS' | 'INBOX' | 'EMAIL' | 'ERRORS' | 'LDG'
  | 'MERIDIAN';

export const AdminPortalView: React.FC = () => {
  const [activeSubView, setActiveSubView] = useState<AdminSubView>('DASHBOARD');
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const store = useGoodCirclesStore();
  const isViewer = store.currentUser?.role === 'PLATFORM_VIEWER';

  // The server refuses everything here until an admin has a second factor, so
  // show the setup instead of a portal full of errors. The answer comes from the
  // server; null means not known yet.
  const [hasSecondFactor, setHasSecondFactor] = useState<boolean | null>(null);
  useEffect(() => {
    apiClient.get<{ enabled: boolean }>('/admin/totp/status')
      .then((r) => setHasSecondFactor(r.enabled))
      .catch(() => setHasSecondFactor(true)); // the portal shows its own errors
  }, []);

  const menuItems = [
    { id: 'DASHBOARD', label: 'System Dashboard', icon: LayoutDashboard },
    { id: 'USERS', label: 'User Management', icon: Users },
    { id: 'MERCHANT_REVIEW', label: 'Approvals', icon: ShieldCheck },
    { id: 'TRANSACTIONS', label: 'Transaction Monitoring', icon: History },
    { id: 'FINANCIALS', label: 'Financial Overview', icon: DollarSign },
    { id: 'RECONCILIATION', label: 'Reconciliation', icon: Scale },
    { id: 'COOPS', label: 'Cooperative Management', icon: Building2 },
    { id: 'FUND', label: 'Community Fund', icon: ShieldCheck },
    { id: 'MUNICIPAL', label: 'Municipal Partners', icon: Map },
    { id: 'DATA', label: 'Data Cooperative', icon: Database },
    { id: 'LDG', label: 'Local Dollar Graph', icon: Network },
    { id: 'HEALTH', label: 'System Health', icon: Activity },
    { id: 'DEMO', label: 'Municipal Demo', icon: Presentation },
    { id: 'AFFILIATE', label: 'Affiliate Marketplace', icon: Link },
    { id: 'SENTINEL', label: 'Price Sentinel', icon: ShieldAlert },
    { id: 'COMPLIANCE', label: 'L3C Compliance', icon: Scale },
    { id: 'CDFI_MGMT', label: 'CDFI Partners', icon: Landmark },
    { id: 'WAITLIST',   label: 'Waitlist',           icon: ListChecks },
    { id: 'MERIDIAN',   label: 'Meridian Demand',    icon: Vote },
    { id: 'BRIEFINGS',  label: 'Briefing Requests',  icon: ClipboardList },
    { id: 'INBOX',      label: 'Support Inbox',      icon: Inbox },
    { id: 'EMAIL',      label: 'Email Campaigns',    icon: Send },
    { id: 'EMAIL_DELIVERY', label: 'Email Delivery',  icon: AlertTriangle },
    { id: 'AUDIT_LOG', label: 'Audit Log', icon: ClipboardList },
    { id: 'ERRORS', label: 'Error Monitor', icon: AlertTriangle },
    { id: 'SETTINGS', label: 'Admin Settings', icon: Settings },
    { id: 'INTEGRITY', label: 'System Integrity Test', icon: FlaskConical },
  ];

  const renderContent = () => {
    switch (activeSubView) {
      case 'DASHBOARD': return <SystemDashboard isViewer={isViewer} />;
      case 'USERS': return <UserManagementEnhanced isViewer={isViewer} />;
      case 'MERCHANT_REVIEW': return <div className="space-y-12"><MerchantReview isViewer={isViewer} /><NonprofitReview isViewer={isViewer} /></div>;
      case 'TRANSACTIONS': return <TransactionMonitoring isViewer={isViewer} />;
      case 'FINANCIALS': return <FinancialOverview />;
      case 'RECONCILIATION': return <AdminReconciliation />;
      case 'COOPS': return <CooperativeManagement />;
      case 'FUND': return <CommunityFundOversight />;
      case 'MUNICIPAL': return <MunicipalPartnerships />;
      case 'DATA': return <DataCooperative />;
      case 'HEALTH': return <SystemHealth />;
      case 'DEMO': return <MunicipalDemoSimulator />;
      case 'AFFILIATE': return <AdminAffiliateDashboard />;
      case 'SENTINEL': return <PriceSentinelReview isViewer={isViewer} />;
      case 'COMPLIANCE': return <ComplianceDashboard />;
      case 'CDFI_MGMT': return <CdfiManagement isViewer={isViewer} />;
      case 'WAITLIST':   return <WaitlistManagement isViewer={isViewer} />;
      case 'MERIDIAN':   return <MeridianDemandManager isViewer={isViewer} />;
      case 'BRIEFINGS':  return <BriefingRequests isViewer={isViewer} />;
      case 'INBOX':      return <SupportInbox isViewer={isViewer} />;
      case 'EMAIL':      return <EmailCampaignsManager isViewer={isViewer} />;
      case 'EMAIL_DELIVERY': return <EmailDelivery isViewer={isViewer} />;
      case 'AUDIT_LOG': return <AuditLogPanel />;
      case 'ERRORS': return <ErrorMonitor />;
      case 'LDG': return <LocalDollarGraphView />;
      case 'SETTINGS': return <AdminSettings isViewer={isViewer} />;
      case 'INTEGRITY': return <AdminIntegrityTest />;
      default: return <SystemDashboard isViewer={isViewer} />;
    }
  };

  if (hasSecondFactor === null) {
    return <div className="flex h-screen items-center justify-center text-sm font-bold text-slate-400">Loading…</div>;
  }
  if (!hasSecondFactor) {
    return (
      <div className="min-h-screen bg-slate-50 p-8">
        <div className="max-w-xl mx-auto space-y-6">
          <div>
            <h2 className="text-2xl font-black">Set up two-factor sign-in</h2>
            <p className="text-slate-600 text-sm mt-2">
              Every admin account needs it. Turn it on below and save your recovery codes, then continue.
            </p>
          </div>
          <TwoFactorPanel />
          <button onClick={async () => {
            const r = await apiClient.get<{ enabled: boolean }>('/admin/totp/status').catch(() => null);
            if (r?.enabled) setHasSecondFactor(true);
            else showToast('Two-factor sign-in is not on yet.', 'error');
          }} className="px-5 py-3 bg-emerald-600 text-white rounded-xl text-sm font-bold">I saved my codes. Continue</button>
          <button onClick={() => store.setActiveView('MAIN')} className="ml-3 text-sm font-bold text-slate-500 underline">Back to Platform</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen bg-slate-50 overflow-hidden">
      <motion.aside initial={false} animate={{ width: isSidebarOpen ? 280 : 80 }} className="bg-white border-r border-slate-100 flex flex-col z-20">
        <div className="p-6 flex items-center justify-between">
          <div className="flex items-center gap-3 overflow-hidden"><div className="w-8 h-8 bg-emerald-600 rounded-lg flex items-center justify-center text-white shrink-0"><ShieldCheck className="w-5 h-5" /></div>{isSidebarOpen && <span className="font-black italic uppercase tracking-tighter text-xl">Admin</span>}</div>
          <button onClick={() => setIsSidebarOpen(!isSidebarOpen)} className="p-2 hover:bg-slate-50 rounded-lg transition-colors">{isSidebarOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}</button>
        </div>
        <nav className="flex-1 px-4 py-4 space-y-1 overflow-y-auto">
          <button onClick={() => store.setActiveView('MAIN')} className="w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 text-slate-500 hover:bg-slate-50 mb-4 border-b border-slate-50 pb-4"><ChevronRight className="w-5 h-5 shrink-0 rotate-180" />{isSidebarOpen && <span className="font-bold text-sm whitespace-nowrap">Back to Platform</span>}</button>
          {menuItems.map((item) => (
            <button key={item.id} onClick={() => setActiveSubView(item.id as AdminSubView)} className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition-all duration-200 ${activeSubView === item.id ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20' : 'text-slate-500 hover:bg-slate-50'}`}>
              <item.icon className="w-5 h-5 shrink-0" />{isSidebarOpen && <span className="font-bold text-sm whitespace-nowrap">{item.label}</span>}
            </button>
          ))}
        </nav>
        <div className="p-4 border-t border-slate-100"><div className={`flex items-center gap-3 p-3 rounded-xl bg-slate-50 ${!isSidebarOpen && 'justify-center'}`}><div className="w-8 h-8 rounded-full bg-slate-200 shrink-0 flex items-center justify-center text-xs font-black text-slate-500">{(store.currentUser?.firstName?.[0] || store.currentUser?.email?.[0] || 'A').toUpperCase()}</div>{isSidebarOpen && (<div className="overflow-hidden"><div className="font-bold text-xs truncate">{isViewer ? 'View-Only Account' : 'Platform Admin'}</div><div className="text-[10px] text-slate-400 truncate">{store.currentUser?.email || 'admin@goodcircles.org'}</div></div>)}</div></div>
      </motion.aside>

      <main className="flex-1 overflow-y-auto">
        <header className="bg-white/80 backdrop-blur-md border-b border-slate-100 sticky top-0 z-10 px-8 py-4">
          <div className="flex justify-between items-center">
            <div><h2 className="text-2xl font-black italic uppercase tracking-tighter">{menuItems.find(i => i.id === activeSubView)?.label}</h2><p className="text-slate-400 text-xs font-medium">Platform Management Portal</p></div>
            <div className="flex items-center gap-3">
              {isViewer && (
                <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-50 rounded-full border border-blue-100">
                  <Eye className="w-3 h-3 text-blue-500" />
                  <span className="text-[10px] font-bold text-blue-700 uppercase tracking-wider">View Only</span>
                </div>
              )}
              <SystemStatusBadge />
            </div>
          </div>
        </header>
        <div className="p-8 max-w-7xl mx-auto">
          <AnimatePresence mode="wait"><motion.div key={activeSubView} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.2 }}>{renderContent()}</motion.div></AnimatePresence>
        </div>
      </main>
    </div>
  );
};

const StatCard = ({ title, value, icon, trend }: { title: string, value: string, icon: React.ReactNode, trend?: string }) => (
  <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm hover:shadow-md transition-shadow">
    <div className="flex justify-between items-start mb-4"><div className="p-2 bg-slate-50 rounded-xl text-slate-600">{icon}</div>{trend && (<span className={`text-xs font-bold ${trend.startsWith('+') ? 'text-emerald-500' : 'text-rose-500'}`}>{trend}</span>)}</div>
    <div className="text-2xl font-black">{value}</div>
    <div className="text-slate-400 text-xs font-bold uppercase tracking-wider mt-1">{title}</div>
  </div>
);

const Heart = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" /></svg>
);
