
import React, { useState, useMemo, useEffect } from 'react';
import { apiClient } from '../services/apiClient';
import { Order, UserRole, Product } from '../types';
import { GlobalStats } from '../hooks/useGoodCirclesStore';
import { useRegionalStore } from '../hooks/useRegionalStore';
import { EcosystemHealthHUD } from './EcosystemHealthHUD';
import { IntegrityTestSuite } from './IntegrityTestSuite';
import { CatalogMonitorDashboard } from './CatalogMonitorDashboard';
import { SentinelSecurity } from './SentinelSecurity';
import { MerchantReview } from './MerchantReview';
import { ComplianceAudit } from './ComplianceAudit';
import { ReferralPayouts } from './ReferralPayouts';
import { RegionalGovernance } from './RegionalGovernance';

interface Props {
  orders: Order[];
  currentRole: UserRole;
  products: Product[];
  onUpdateProduct: (p: Product) => void;
  globalStats: GlobalStats;
}

export const AccountingHub: React.FC<Props> = ({ orders, currentRole, products, onUpdateProduct, globalStats }) => {
  // This counted listings whose `cogsAuditStatus` was 'SUSPICIOUS' -- a field
  // the server has never set, so the count was always zero and the Integrity
  // Index always read 100%. It now comes from the real flag queue, the same one
  // ComplianceAudit lists, so the headline and the list agree because they come
  // from the same place rather than because they share a predicate.
  const [openFlagCount, setOpenFlagCount] = useState<number | null>(null);
  useEffect(() => {
    if (currentRole !== 'PLATFORM' && currentRole !== 'PLATFORM_VIEWER') return;
    apiClient.get<{ flags: unknown[] }>('/admin/cogs/flags')
      .then(d => setOpenFlagCount(Array.isArray(d.flags) ? d.flags.length : 0))
      .catch(() => setOpenFlagCount(null));
  }, [currentRole]);
  const flaggedListingRate = openFlagCount !== null && products.length > 0
    ? (openFlagCount / products.length) * 100
    : null;

  // LEDGER, TREASURY and MEDIATION were all removed on 26 December. All three read
  // useLedgerStore — browser storage nothing writes to — so all three showed zero
  // whatever the database held, beside Transaction Monitoring and Financial
  // Overview in this same portal, which read the server and are correct. Tabs
  // showing zero next to tabs showing the truth is how an admin stops trusting
  // the panel.
  //
  // NOTES went with them. It wrote to localStorage under gc_dev_notes and rendered
  // each entry as "Authored by <name>" with a date, so it read as a shared
  // governance record while being a private notepad in one browser — invisible to
  // another admin, or to the same admin on another machine, and gone if browser
  // data was cleared. A record only one person can see is worse than none, because
  // the authored-by line invites people to rely on it. Real governance decisions
  // live in the audit document and in the proposals table, which is server-backed.
  //
  // Mediation was the worst of them. There is no dispute model, no dispute route
  // and no dispute controller anywhere on the server, so the Resolution Center
  // could never have shown a case. Its "Resolve & Credit" button wrote a status
  // into the admin's own browser while announcing that a member had been
  // credited. Until a real dispute process exists, a disputed sale is handled
  // through Admin Portal → Transaction Monitoring → REFUND, which is real and
  // goes through Stripe.
  const [governanceTab, setGovernanceTab] = useState<'HEALTH' | 'INTEGRITY' | 'CATALOG' | 'SECURITY' | 'APPROVALS' | 'COMPLIANCE' | 'REGIONS' | 'REFERRAL_PAYOUTS'>('HEALTH');

  // Restored 26 December. Removing the Mediation block took this line out with
  // it — it sat immediately below the useLedgerStore call being deleted — and the
  // Governance tab below reads both of these. The build has failed on it ever
  // since, which is how five commits ended up on main without reaching
  // production.
  const { allRegions, updateCommunityPolicy } = useRegionalStore();

  return (
    <div className="space-y-16 animate-in fade-in duration-700">
      {currentRole === 'PLATFORM' && (
        <div className="flex bg-slate-100 p-1.5 rounded-[2rem] w-fit mx-auto overflow-x-auto scrollbar-hide max-w-full">
          <TabButton active={governanceTab === 'HEALTH'} onClick={() => setGovernanceTab('HEALTH')} label="Ecosystem Health" />
          <TabButton active={governanceTab === 'REGIONS'} onClick={() => setGovernanceTab('REGIONS')} label="Governance" />
          <TabButton active={governanceTab === 'APPROVALS'} onClick={() => setGovernanceTab('APPROVALS')} label="Approvals" />
          <TabButton active={governanceTab === 'REFERRAL_PAYOUTS'} onClick={() => setGovernanceTab('REFERRAL_PAYOUTS')} label="Referral Payouts" highlight="gold" />
          <TabButton active={governanceTab === 'COMPLIANCE'} onClick={() => setGovernanceTab('COMPLIANCE')} label="Compliance" highlight="red" />
          <TabButton active={governanceTab === 'SECURITY'} onClick={() => setGovernanceTab('SECURITY')} label="Security" highlight="red" />
          <TabButton active={governanceTab === 'CATALOG'} onClick={() => setGovernanceTab('CATALOG')} label="Catalog COGS" />
        </div>
      )}

      {governanceTab === 'HEALTH' && (
        <div className="space-y-12">
          <header className="max-w-2xl">
            <h2 className="text-5xl font-black italic uppercase tracking-tighter">Network Overseer.</h2>
            <p className="text-slate-500 font-medium mt-4">Platform totals compiled from recorded transactions.</p>
          </header>
          {/* anomalyRate was hardcoded to 0.04, so the Integrity Index always read
              99.96% regardless of the catalogue. It is now computed from the same
              flags ComplianceAudit lists. */}
          <EcosystemHealthHUD
            totalFeesSaved={globalStats.totalFeesSaved}
            activeNodes={globalStats.merchantCount + globalStats.nonprofitCount}
            anomalyRate={flaggedListingRate ?? 0}
            listingCount={products.length}
            merchantCount={globalStats.merchantCount}
            nonprofitCount={globalStats.nonprofitCount}
          />
        </div>
      )}


      {governanceTab === 'APPROVALS' && <MerchantReview />}
      {governanceTab === 'REFERRAL_PAYOUTS' && <ReferralPayouts />}
      {governanceTab === 'COMPLIANCE' && <ComplianceAudit />}
      {governanceTab === 'INTEGRITY' && <IntegrityTestSuite />}
      {/* Reads real CatalogImport / CatalogBilling rows via /admin/catalog/metrics.
          Shows zeros until imports exist, which is the honest state. */}
      {governanceTab === 'CATALOG' && <CatalogMonitorDashboard />}
      {governanceTab === 'SECURITY' && <SentinelSecurity />}
      {governanceTab === 'REGIONS' && <RegionalGovernance communities={allRegions} onUpdatePolicy={updateCommunityPolicy} />}
    </div>
  );
};

const TabButton = ({ active, onClick, label, highlight }: { active: boolean, onClick: () => void, label: string, highlight?: 'red' | 'gold' }) => {
  const activeColor = highlight === 'red' ? 'text-[#A20021]' : highlight === 'gold' ? 'text-[#C2A76F]' : 'text-[#7851A9]';
  return (
    <button 
      onClick={onClick} 
      className={`px-8 py-3 rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all whitespace-nowrap ${active ? `bg-white ${activeColor} shadow-sm` : 'text-slate-400 hover:text-slate-600'}`}
    >
      {label}
    </button>
  );
};
