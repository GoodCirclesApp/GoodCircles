
import React, { useState, useMemo, useEffect } from 'react';
import { apiClient } from '../services/apiClient';
import { Order, UserRole, Product } from '../types';
import { GlobalStats } from '../hooks/useGoodCirclesStore';
import { useLedgerStore } from '../hooks/useLedgerStore';
import { useRegionalStore } from '../hooks/useRegionalStore';
import { EcosystemHealthHUD } from './EcosystemHealthHUD';
import { IntegrityTestSuite } from './IntegrityTestSuite';
import { CatalogMonitorDashboard } from './CatalogMonitorDashboard';
import { SentinelSecurity } from './SentinelSecurity';
import { GovernanceNotes } from './GovernanceNotes';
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

  // LEDGER and TREASURY were removed on 26 December. Both read useLedgerStore,
  // which is browser storage nothing writes to, so both showed zero whatever the
  // database held — beside Transaction Monitoring and Financial Overview in the
  // same portal, which read the server and are correct. Two tabs showing zero
  // next to two showing the truth is how an admin stops trusting the panel.
  const [governanceTab, setGovernanceTab] = useState<'HEALTH' | 'INTEGRITY' | 'CATALOG' | 'SECURITY' | 'APPROVALS' | 'COMPLIANCE' | 'NOTES' | 'REGIONS' | 'MEDIATION' | 'REFERRAL_PAYOUTS'>('HEALTH');

  // Still from the local store, and still empty for the same reason: Mediation
  // reads disputes off the browser-local orders. Recorded in the audit rather
  // than changed here, because it was not part of what was decided.
  const { resolveDispute } = useLedgerStore();
  const { allRegions, updateCommunityPolicy } = useRegionalStore();

  const disputedOrders = useMemo(() => orders.filter(o => o.disputeStatus === 'OPEN'), [orders]);

  return (
    <div className="space-y-16 animate-in fade-in duration-700">
      {currentRole === 'PLATFORM' && (
        <div className="flex bg-slate-100 p-1.5 rounded-[2rem] w-fit mx-auto overflow-x-auto scrollbar-hide max-w-full">
          <TabButton active={governanceTab === 'HEALTH'} onClick={() => setGovernanceTab('HEALTH')} label="Ecosystem Health" />
          <TabButton 
            active={governanceTab === 'MEDIATION'} 
            onClick={() => setGovernanceTab('MEDIATION')} 
            label={`Mediation ${disputedOrders.length > 0 ? `(${disputedOrders.length})` : ''}`} 
            highlight={disputedOrders.length > 0 ? 'red' : undefined} 
          />
          <TabButton active={governanceTab === 'REGIONS'} onClick={() => setGovernanceTab('REGIONS')} label="Governance" />
          <TabButton active={governanceTab === 'APPROVALS'} onClick={() => setGovernanceTab('APPROVALS')} label="Approvals" />
          <TabButton active={governanceTab === 'REFERRAL_PAYOUTS'} onClick={() => setGovernanceTab('REFERRAL_PAYOUTS')} label="Referral Payouts" highlight="gold" />
          <TabButton active={governanceTab === 'COMPLIANCE'} onClick={() => setGovernanceTab('COMPLIANCE')} label="Compliance" highlight="red" />
          <TabButton active={governanceTab === 'SECURITY'} onClick={() => setGovernanceTab('SECURITY')} label="Security" highlight="red" />
          <TabButton active={governanceTab === 'CATALOG'} onClick={() => setGovernanceTab('CATALOG')} label="Catalog COGS" />
          <TabButton active={governanceTab === 'NOTES'} onClick={() => setGovernanceTab('NOTES')} label="Notes" />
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

      {governanceTab === 'MEDIATION' && (
        <div className="bg-white rounded-[4rem] p-12 border border-[#A20021]/20 shadow-sm space-y-12 animate-in fade-in duration-500">
           <header className="max-w-xl">
              <h3 className="text-3xl font-black italic uppercase tracking-tighter">Resolution Center</h3>
              <p className="text-slate-500 font-medium">Platform arbitration for merchant settlement disputes.</p>
           </header>
           <div className="grid grid-cols-1 gap-6">
              {disputedOrders.length === 0 ? (
                <div className="py-24 text-center border-2 border-dashed border-slate-100 rounded-[3rem] opacity-40">
                   <p className="font-black text-slate-400 italic">No active disputes requiring arbitration.</p>
                </div>
              ) : (
                disputedOrders.map(o => (
                  <div key={o.id} className="p-10 bg-slate-50 rounded-[3rem] border border-slate-100 flex flex-col md:flex-row items-center justify-between gap-10">
                     <div className="flex-1 space-y-4">
                        <div>
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">Hash: GC-{o.id?.slice(-8) || 'N/A'}</p>
                          <h4 className="text-2xl font-black italic tracking-tighter uppercase">Dispute from {o.items[0]?.product.merchantName}</h4>
                        </div>
                        <div className="p-6 bg-white rounded-2xl border border-red-100">
                           <p className="text-[10px] font-black text-[#A20021] uppercase mb-2">Claim Reason</p>
                           <p className="text-sm font-medium italic text-slate-700">"{o.disputeReason}"</p>
                        </div>
                     </div>
                     <div className="flex flex-col gap-3 shrink-0">
                        <button 
                          onClick={() => resolveDispute(o.id, 'RESOLVED')}
                          className="bg-emerald-500 text-white px-10 py-5 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-emerald-600 transition-all shadow-xl"
                        >
                          Resolve & Credit
                        </button>
                        <button 
                          onClick={() => resolveDispute(o.id, 'REJECTED')}
                          className="bg-white text-[#A20021] border border-[#A20021]/20 px-10 py-5 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-red-50 transition-all"
                        >
                          Reject Claim
                        </button>
                     </div>
                  </div>
                ))
              )}
           </div>
        </div>
      )}

      {governanceTab === 'APPROVALS' && <MerchantReview />}
      {governanceTab === 'REFERRAL_PAYOUTS' && <ReferralPayouts />}
      {governanceTab === 'COMPLIANCE' && <ComplianceAudit />}
      {governanceTab === 'NOTES' && <GovernanceNotes />}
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
