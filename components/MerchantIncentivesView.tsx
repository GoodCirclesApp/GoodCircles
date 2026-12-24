import React, { useState, useEffect } from 'react';
import { useGoodCirclesStore } from '../hooks/useGoodCirclesStore';
import { CheckCircle, Lock, Activity, Info } from 'lucide-react';
import { isFeatureOpen } from '../featureAvailability';
import { FeatureComingSoon } from './FeatureComingSoon';

export const MerchantIncentivesView: React.FC = () => {
  const { currentUser } = useGoodCirclesStore();
  const [incentives, setIncentives] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Nothing to ask for while the feature is closed; see the gate below.
    if (!isFeatureOpen('MUNICIPAL')) {
      setLoading(false);
      return;
    }
    fetchIncentives();
  }, []);

  /**
   * This has never been able to load, for two reasons, and it failed quietly.
   *
   * The request carried no Authorization header at all, so it came back 401 --
   * and `if (res.ok)` then skipped the assignment, leaving `incentives` empty
   * and the page showing its "no incentives" state. A merchant read that as
   * their municipality offering nothing, when in truth the request was refused.
   *
   * Adding a token would not have fixed it either: GET
   * /api/municipal/merchant-incentives/:merchantId sits on a router gated by
   * authorizeRole(['PLATFORM']), so a merchant is refused by design. The screen
   * is merchant-facing and the endpoint is admin-only.
   *
   * When municipal partnerships open, this needs a merchant-scoped route --
   * something like GET /api/merchant/incentives, authorised as the merchant and
   * scoped to req.user, with no merchantId in the path. Passing an id a caller
   * supplies is also how one merchant ends up reading another's.
   */
  const fetchIncentives = async () => {
    if (!currentUser?.merchantId) {
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(`/api/municipal/merchant-incentives/${currentUser.merchantId}`);
      if (res.ok) {
        const data = await res.json();
        setIncentives(data);
      }
    } catch (err) {
      console.error('Failed to fetch incentives:', err);
    } finally {
      setLoading(false);
    }
  };

  // Below the hooks, never above them: a component must call the same hooks on
  // every render, and an early return above would break that the moment this
  // stops being a module constant.
  if (!isFeatureOpen('MUNICIPAL')) {
    return <FeatureComingSoon feature="MUNICIPAL" />;
  }

  if (loading) return <div className="p-12 text-center font-black uppercase tracking-widest animate-pulse">Checking Eligibility...</div>;

  return (
    <div className="max-w-6xl mx-auto p-4 sm:p-8 space-y-12 font-sans overflow-x-hidden">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div className="space-y-2">
          <h1 className="text-3xl sm:text-6xl font-black tracking-tighter italic uppercase leading-none">Municipal Incentives</h1>
          <p className="text-slate-500 font-medium max-w-xl">Exclusive benefits and supports provided by your local municipality for participating in the Good Circles network.</p>
        </div>
      </div>

      {incentives.length === 0 ? (
        <div className="bg-white border-2 border-black rounded-[3rem] p-16 text-center space-y-8 shadow-xl">
          <div className="w-24 h-24 bg-slate-50 rounded-full flex items-center justify-center mx-auto">
            <Lock className="w-12 h-12 text-slate-300" />
          </div>
          <div className="space-y-2">
            <h2 className="text-3xl font-black italic uppercase">No Active Partnerships</h2>
            <p className="text-slate-500 font-medium max-w-md mx-auto">Your municipality hasn't activated a Good Circles partnership yet, or you don't meet the current eligibility criteria for available incentives.</p>
          </div>
          <div className="pt-8 border-t border-slate-100 max-w-lg mx-auto">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-4">How to activate?</p>
            <p className="text-sm text-slate-400 italic">Encourage your local economic development office to join the Good Circles network to unlock these benefits for all local merchants.</p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {incentives.map(incentive => (
            <div key={incentive.id} className="bg-white border-2 border-black rounded-[2.5rem] p-8 space-y-6 hover:shadow-2xl transition-all group relative overflow-hidden">
              <div className="absolute top-0 right-0 w-32 h-32 bg-[#7851A9]/5 rounded-full blur-2xl -mr-16 -mt-16"></div>
              
              <div className="flex justify-between items-start">
                <div className="space-y-1">
                  <p className="text-[10px] font-black uppercase tracking-widest text-[#7851A9]">{incentive.incentiveType.replace('_', ' ')}</p>
                  <h3 className="text-2xl font-black italic uppercase leading-none">{incentive.description}</h3>
                </div>
                <div className="bg-emerald-50 text-emerald-600 p-3 rounded-2xl">
                  <CheckCircle className="w-6 h-6" />
                </div>
              </div>

              <div className="bg-slate-50 p-6 rounded-2xl space-y-4">
                <div className="flex items-center gap-3">
                  <Info className="w-4 h-4 text-slate-400" />
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Eligibility Criteria Met</p>
                </div>
                <p className="text-sm font-bold text-slate-600">
                  You qualify for this incentive based on your recent platform activity and regional merchant status.
                </p>
              </div>

            </div>
          ))}
        </div>
      )}

      <div className="bg-[#7851A9]/5 rounded-[3rem] p-12 border border-[#7851A9]/10">
        <div className="flex items-center gap-4 mb-6">
          <Activity className="w-6 h-6 text-[#7851A9]" />
          <h2 className="text-xl font-black italic uppercase">The Power of Partnership</h2>
        </div>
        <p className="text-slate-600 font-medium leading-relaxed">
          Municipal partnerships allow local governments to directly support the businesses that build community wealth. By providing incentives like streamlined permitting or tax abatements to Good Circles merchants, cities can accelerate the transition to a more resilient, local-first economy.
        </p>
      </div>
    </div>
  );
};
