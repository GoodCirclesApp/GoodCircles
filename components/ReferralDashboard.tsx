import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Share2, Users, Trophy, DollarSign, Copy, CheckCircle } from 'lucide-react';
import { apiClient } from '../services/apiClient';

/**
 * A nonprofit's merchant referrals.
 *
 * Two bugs lived here. The fetch read `localStorage.getItem('token')` -- a key
 * this app has never used; the token is under `gc_auth_token` -- so it sent
 * "Bearer null", got a 401, and rendered an undefined referral code. And the
 * totals were hardcoded zeros beside a comment saying there was no stats API
 * to call, which was not true: GET /nonprofit/referrals has existed all along
 * and returns each referred merchant with the funding it generated, the
 * bonuses paid, its current tier and its progress toward the next one.
 *
 * Both now come through apiClient, which carries the token and throws rather
 * than handing back an empty object.
 */

interface Referral {
  id: string;
  merchantId: string;
  businessName: string;
  referredAt: string;
  totalFundingGenerated: string | number;
  totalBonusesEarned: string | number;
  currentTier: string;
  nextTier: { name: string; threshold: string | number; progress: number } | null;
}

export const ReferralDashboard: React.FC = () => {
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [referrals, setReferrals] = useState<Referral[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetchStats();
  }, []);

  const fetchStats = async () => {
    try {
      const [codeRes, referralRes] = await Promise.all([
        apiClient.get<{ referralCode: string }>('/nonprofit/referral-code'),
        apiClient.get<Referral[]>('/nonprofit/referrals'),
      ]);
      setReferralCode(codeRes?.referralCode ?? null);
      setReferrals(Array.isArray(referralRes) ? referralRes : []);
      setLoadError(null);
    } catch (err: any) {
      setLoadError(err?.message || 'Your referral details could not be loaded. Reload the page to try again.');
    } finally {
      setLoading(false);
    }
  };

  const copyToClipboard = () => {
    if (referralCode) {
      navigator.clipboard.writeText(referralCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  if (loading) return <div className="p-8 text-center text-zinc-500">Loading referral dashboard...</div>;

  const totalBonuses = (referrals ?? []).reduce(
    (sum, r) => sum + Number(r.totalBonusesEarned || 0), 0,
  );

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-8">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold tracking-tight text-zinc-900">Merchant Referral Program</h1>
        <p className="text-zinc-500">Earn bonuses by recruiting merchants to the Good Circles platform.</p>
      </header>

      {loadError && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm font-medium">
          {loadError}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Referral Code Card */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="md:col-span-2 bg-white rounded-2xl border border-zinc-200 p-8 shadow-sm flex flex-col justify-between"
        >
          <div className="space-y-4">
            <div className="flex items-center gap-3 text-emerald-600">
              <Share2 className="w-6 h-6" />
              <h2 className="text-xl font-semibold">Your Referral Code</h2>
            </div>
            <p className="text-zinc-600">
              Share this code with merchants during their registration. When they reach funding milestones, you earn bonuses!
            </p>
          </div>

          <div className="mt-8 flex items-center gap-4">
            <div className="flex-1 bg-zinc-50 border-2 border-dashed border-zinc-200 rounded-xl p-4 text-center">
              <span className="text-2xl font-mono font-bold tracking-widest text-zinc-800">
                {referralCode ?? '\u2014'}
              </span>
            </div>
            <button 
              onClick={copyToClipboard}
              className="flex items-center gap-2 bg-zinc-900 text-white px-6 py-4 rounded-xl font-medium hover:bg-zinc-800 transition-colors"
            >
              {copied ? <CheckCircle className="w-5 h-5" /> : <Copy className="w-5 h-5" />}
              {copied ? 'Copied!' : 'Copy Code'}
            </button>
          </div>
        </motion.div>

        {/* Quick Stats */}
        <div className="space-y-6">
          <motion.div 
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.1 }}
            className="bg-white rounded-2xl border border-zinc-200 p-6 shadow-sm"
          >
            <div className="flex items-center justify-between">
              <div className="p-3 bg-blue-50 text-blue-600 rounded-xl">
                <Users className="w-6 h-6" />
              </div>
              <span className="text-2xl font-bold text-zinc-900">{referrals === null ? '\u2014' : referrals.length}</span>
            </div>
            <p className="mt-4 text-sm font-medium text-zinc-500 uppercase tracking-wider">Total Referrals</p>
          </motion.div>

          <motion.div 
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.2 }}
            className="bg-white rounded-2xl border border-zinc-200 p-6 shadow-sm"
          >
            <div className="flex items-center justify-between">
              <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl">
                <DollarSign className="w-6 h-6" />
              </div>
              <span className="text-2xl font-bold text-zinc-900">
                {referrals === null ? '\u2014' : `$${totalBonuses.toFixed(2)}`}
              </span>
            </div>
            <p className="mt-4 text-sm font-medium text-zinc-500 uppercase tracking-wider">Bonuses Earned</p>
          </motion.div>
        </div>
      </div>

      {/* Bonus Tiers Info */}
      <section className="space-y-4">
        <div className="flex items-center gap-2 text-zinc-900">
          <Trophy className="w-6 h-6 text-amber-500" />
          <h2 className="text-2xl font-bold">Bonus Tiers</h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { name: 'Activation', threshold: '$7,500', bonus: '$500' },
            { name: 'Established', threshold: '$25,000', bonus: '$1,000' },
            { name: 'High Volume', threshold: '$75,000', bonus: '$2,500' },
            { name: 'Anchor Merchant', threshold: '$150,000', bonus: '$5,000' },
          ].map((tier, i) => (
            <div key={i} className="bg-zinc-50 border border-zinc-200 rounded-2xl p-6 space-y-2">
              <h3 className="font-bold text-zinc-900">{tier.name}</h3>
              <p className="text-sm text-zinc-500">Threshold: {tier.threshold}</p>
              <div className="pt-2">
                <span className="text-xl font-bold text-emerald-600">{tier.bonus}</span>
                <span className="text-xs text-zinc-400 ml-1">bonus</span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Referral history -- real rows, where there are any. */}
      <section className="bg-white rounded-2xl border border-zinc-200 overflow-hidden shadow-sm">
        <div className="p-6 border-b border-zinc-200">
          <h2 className="text-xl font-bold text-zinc-900">Referral History</h2>
        </div>

        {referrals === null ? (
          <div className="p-12 text-center text-zinc-500">
            Your referrals could not be loaded, which is not the same as having none.
          </div>
        ) : referrals.length === 0 ? (
          <div className="p-12 text-center space-y-4">
            <div className="inline-flex p-4 bg-zinc-50 rounded-full text-zinc-400">
              <Users className="w-8 h-8" />
            </div>
            <p className="text-zinc-500">No referrals yet. Start sharing your code to earn bonuses.</p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-100">
            {referrals.map(ref => (
              <div key={ref.id} className="p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="font-semibold text-zinc-900">{ref.businessName}</p>
                  <p className="text-sm text-zinc-500">
                    Referred {new Date(ref.referredAt).toLocaleDateString()} &middot; Tier: {ref.currentTier}
                  </p>
                  {ref.nextTier && (
                    <p className="text-xs text-zinc-400">
                      {(ref.nextTier.progress * 100).toFixed(0)}% of the way to {ref.nextTier.name}
                    </p>
                  )}
                </div>
                <div className="text-right space-y-1">
                  <p className="text-sm text-zinc-500">
                    Funding generated: ${Number(ref.totalFundingGenerated || 0).toFixed(2)}
                  </p>
                  <p className="font-bold text-emerald-600">
                    ${Number(ref.totalBonusesEarned || 0).toFixed(2)} earned
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
