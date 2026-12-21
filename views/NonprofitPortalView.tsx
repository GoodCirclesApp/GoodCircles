
import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  LayoutDashboard,
  History,
  BarChart3,
  Users,
  Target,
  UserCircle,
  CreditCard,
  Heart
} from 'lucide-react';
import { useGoodCirclesStore } from '../hooks/useGoodCirclesStore';
import { NonprofitDashboard } from '../components/NonprofitDashboard';
import { NonprofitTransactions } from '../components/NonprofitTransactions';
import { NonprofitAnalytics } from '../components/NonprofitAnalytics';
import { NonprofitReferrals } from '../components/NonprofitReferrals';
import { NonprofitInitiatives } from '../components/NonprofitInitiatives';
import { NonprofitProfile } from '../components/NonprofitProfile';
import { NonprofitPayouts } from '../components/NonprofitPayouts';
import { NonprofitDMS } from '../components/NonprofitDMS';
import { nonprofitService } from '../services/nonprofitService';

type NonprofitSubView = 'DASHBOARD' | 'TRANSACTIONS' | 'ANALYTICS' | 'REFERRALS' | 'INITIATIVES' | 'PROFILE' | 'PAYOUTS' | 'DMS';

export const NonprofitPortalView: React.FC = () => {
  const [activeSubView, setActiveSubView] = useState<NonprofitSubView>('DASHBOARD');
  // Open on payment setup until it is done.
  //
  // Payment setup was not part of onboarding at all: a nonprofit finished
  // signing up and had to discover this tab unaided, even though being payable
  // is the difference between having an account and being able to receive a single dollar.
  // So when Stripe is not ready yet, that is the first thing shown.
  //
  // Guarded by a ref and only ever redirects ONCE, and only away from the
  // default tab -- it must never yank someone out of a tab they chose, and
  // once setup is complete it never fires again.
  // Drives the header badge as well as the tab nudge: null until known.
  const [payoutReady, setPayoutReady] = useState<boolean | null>(null);
  const payoutNudged = useRef(false);
  useEffect(() => {
    let alive = true;
    nonprofitService
      .getStripeStatus()
      .then((s) => {
        if (!alive) return;
        setPayoutReady(s?.isReady === true);
        if (payoutNudged.current) return;
        payoutNudged.current = true;
        if (s?.isReady !== true) {
          setActiveSubView((cur) => (cur === 'DASHBOARD' ? 'PAYOUTS' : cur));
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const { currentUser } = useGoodCirclesStore();

  const navItems = [
    { id: 'DASHBOARD', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'TRANSACTIONS', label: 'Transaction Feed', icon: History },
    { id: 'ANALYTICS', label: 'Impact Analytics', icon: BarChart3 },
    { id: 'REFERRALS', label: 'Referral Program', icon: Users },
    { id: 'INITIATIVES', label: 'Community Initiatives', icon: Target },
    { id: 'PROFILE', label: 'Org Profile', icon: UserCircle },
    { id: 'PAYOUTS', label: 'Payout History', icon: CreditCard },
    { id: 'DMS', label: 'Donor Management', icon: Heart },
  ];

  const renderSubView = () => {
    switch (activeSubView) {
      case 'DASHBOARD': return <NonprofitDashboard />;
      case 'TRANSACTIONS': return <NonprofitTransactions />;
      case 'ANALYTICS': return <NonprofitAnalytics />;
      case 'REFERRALS': return <NonprofitReferrals />;
      case 'INITIATIVES': return <NonprofitInitiatives />;
      case 'PROFILE': return <NonprofitProfile />;
      case 'PAYOUTS': return <NonprofitPayouts />;
      case 'DMS': return <NonprofitDMS />;
      default: return <NonprofitDashboard />;
    }
  };

  return (
    <div className="min-h-[50vh] bg-[#f8fafc] font-sans">
      {/* Always-visible tab bar */}
      <div className="bg-white border border-slate-100 rounded-2xl sm:rounded-[2rem] p-2 mb-6 shadow-sm overflow-x-auto">
        <nav className="flex gap-1 min-w-max sm:min-w-0 sm:flex-wrap">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setActiveSubView(item.id as NonprofitSubView)}
              className={`flex items-center gap-2 px-3 sm:px-4 py-2.5 rounded-xl transition-all shrink-0 ${activeSubView === item.id ? 'bg-black text-white shadow-md' : 'text-slate-500 hover:bg-slate-50 hover:text-black'}`}
            >
              <item.icon size={14} className={activeSubView === item.id ? 'text-white' : 'text-slate-400'} />
              <span className="text-[10px] font-black uppercase tracking-wider whitespace-nowrap">{item.label}</span>
            </button>
          ))}
        </nav>
      </div>

      {/* Header */}
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-8 sm:mb-16">
        <div className="flex items-center gap-4 sm:gap-6">
          <div className="w-12 h-12 sm:w-16 sm:h-16 bg-white rounded-2xl sm:rounded-[1.5rem] border border-slate-100 shadow-sm flex items-center justify-center text-xl sm:text-2xl font-black italic uppercase tracking-tighter text-[#7851A9]">
            {currentUser?.firstName?.[0]}
          </div>
          <div>
            <h2 className="text-lg sm:text-2xl font-black italic uppercase tracking-tighter">Impact Report: {currentUser?.firstName || 'Your Org'}.</h2>
            {/* Was "Your organization is actively receiving community-driven
                funding." — hardcoded, shown to every organization whether or
                not payouts were enabled and whether or not a single dollar had
                moved. The first nonprofit to test the platform reported exactly
                that contradiction. It now follows the same payoutReady state as
                the badge beside it, and describes capability rather than
                activity: being able to receive funding is not the same as
                receiving it. */}
            <p className="text-slate-400 text-[10px] sm:text-xs font-medium">
              {payoutReady === null
                ? 'Checking your payout setup…'
                : payoutReady
                  ? 'Your organization is set up to receive community-driven funding.'
                  : 'Payout setup is unfinished, so supporters cannot fund your organization yet.'}
            </p>
          </div>
        </div>
        <div className="flex gap-4">
          <div className="bg-white px-4 sm:px-6 py-2.5 sm:py-3 rounded-xl sm:rounded-2xl border border-slate-100 shadow-sm flex items-center gap-3 sm:gap-4">
            {/* Was a hardcoded "Verified Partner", shown to every organization
                whether or not anything about it had been verified. It now
                reports payout readiness, which is both true and actionable. */}
            <div className="text-right">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Payout Status</p>
              <p className={`text-[10px] font-black uppercase ${payoutReady ? 'text-[#7851A9]' : 'text-amber-600'}`}>
                {payoutReady === null ? 'Checking…' : payoutReady ? 'Ready for payouts' : 'Setup unfinished'}
              </p>
            </div>
            <div className={`w-2 h-2 rounded-full ${payoutReady ? 'bg-[#7851A9] animate-pulse' : 'bg-amber-500'}`} />
          </div>
        </div>
      </header>

      {/* Content */}
      <AnimatePresence mode="wait">
        <motion.div
          key={activeSubView}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -20 }}
          transition={{ duration: 0.3 }}
        >
          {renderSubView()}
        </motion.div>
      </AnimatePresence>
    </div>
  );
};
