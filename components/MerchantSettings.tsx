
import React, { useState, useEffect } from 'react';
import { merchantService } from '../services/merchantService';
import { accountService } from '../services/accountService';
import { Settings, User, CreditCard, Shield, Check, Zap, Lock, Globe } from 'lucide-react';
import { showToast } from '../hooks/toast';
import { StripeOnboardingCard } from './StripeOnboardingCard';

export const MerchantSettings: React.FC = () => {
  const [profile, setProfile] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [showPwd, setShowPwd] = useState(false);
  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [changingPwd, setChangingPwd] = useState(false);

  const changePassword = async () => {
    if (newPwd !== confirmPwd) { showToast('The new passwords do not match.', 'error'); return; }
    if (newPwd.length < 10) { showToast('Use at least 10 characters.', 'error'); return; }
    setChangingPwd(true);
    try {
      const res = await accountService.changePassword(currentPwd, newPwd);
      showToast(res?.note ?? 'Your password has been changed.', 'success');
      setCurrentPwd(''); setNewPwd(''); setConfirmPwd(''); setShowPwd(false);
    } catch (err: any) {
      showToast(err?.message ?? 'The password could not be changed.', 'error');
    } finally {
      setChangingPwd(false);
    }
  };

  useEffect(() => {
    fetchProfile();
  }, []);

  const fetchProfile = async () => {
    try {
      const data = await merchantService.getProfile();
      setProfile(data);
    } catch (err) {
      console.error('Failed to fetch profile', err);
    } finally {
      setLoading(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      await merchantService.updateProfile(profile);
      showToast('Profile updated successfully.', 'success');
    } catch (err) {
      console.error('Failed to update profile', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleStripeSetup = async () => {
    try {
      const { url } = await merchantService.setupStripe();
      window.location.href = url;
    } catch (err) {
      console.error('Failed to setup Stripe', err);
    }
  };

  if (loading) return <div className="animate-pulse space-y-4">{[1,2,3].map(i => <div key={i} className="h-64 bg-slate-100 rounded-[3rem]" />)}</div>;

  if (!profile) return <div className="p-8 text-center text-slate-500">Could not load settings. Please refresh the page.</div>;
  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      {/* Payout setup first: until Stripe is ready this merchant's listings
          cannot be purchased, which matters more than any other setting here. */}
      <StripeOnboardingCard role="merchant" accent="#0f766e" />

      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div>
          <h3 className="text-3xl font-black italic uppercase tracking-tighter">Merchant Node Settings.</h3>
          <p className="text-slate-400 text-xs font-medium mt-1">Configure your business profile, payment preferences, and data privacy.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-8">
          <form onSubmit={handleUpdate} className="bg-white p-10 rounded-[4rem] border border-slate-100 shadow-sm space-y-8">
            <div className="flex items-center gap-4 mb-8">
              <div className="w-12 h-12 bg-slate-50 rounded-2xl flex items-center justify-center text-[#7851A9]">
                <User size={24} />
              </div>
              <h4 className="text-xl font-black italic uppercase tracking-tighter">Business Profile</h4>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <InputBlock label="Business Name" value={profile.businessName} onChange={(v: any) => setProfile({...profile, businessName: v})} />
              <InputBlock label="Category" value={profile.category} onChange={(v: any) => setProfile({...profile, category: v})} />
              <div className="md:col-span-2 space-y-2">
                <label htmlFor="field-business-description" className="text-[10px] font-black text-slate-400 uppercase ml-2">Business Description</label>
                <textarea
                  id="field-business-description"
                  value={profile.description} onChange={e => setProfile({...profile, description: e.target.value})}
                  rows={3} className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none"
                />
              </div>
            </div>

            <div className="pt-8 border-t border-slate-50">
              <div className="flex items-center gap-4 mb-8">
                <div className="w-12 h-12 bg-slate-50 rounded-2xl flex items-center justify-center text-[#7851A9]">
                  <Zap size={24} />
                </div>
                <h4 className="text-xl font-black italic uppercase tracking-tighter">Payment & Credit Preferences</h4>
              </div>

              <div className="space-y-6">
                <div className="flex items-center justify-between p-6 bg-slate-50 rounded-[2rem] border border-slate-100">
                  <div className="flex items-center gap-4">
                    <div className="w-10 h-10 bg-white rounded-xl flex items-center justify-center text-[#7851A9] shadow-sm">
                      <Shield size={20} />
                    </div>
                    <div>
                      <p className="text-sm font-black uppercase tracking-tight">Credit Acceptance</p>
                      <p className="text-[10px] font-medium text-slate-400">Allow customers to pay with platform credits.</p>
                    </div>
                  </div>
                  {/* A bare <button> containing only a sliding <div> announced as
                      "button", with no name and no indication of whether it was on
                      or off. role="switch" + aria-checked makes a screen reader
                      read it as the toggle it visually is. */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={profile.creditAcceptance !== 'NONE'}
                    aria-label="Accept platform credits as payment"
                    onClick={() => setProfile({...profile, creditAcceptance: profile.creditAcceptance === 'NONE' ? 'FULL' : 'NONE'})}
                    className={`w-14 h-8 rounded-full transition-all relative ${profile.creditAcceptance !== 'NONE' ? 'bg-[#7851A9]' : 'bg-slate-200'}`}
                  >
                    <div className={`absolute top-1 w-6 h-6 bg-white rounded-full transition-all ${profile.creditAcceptance !== 'NONE' ? 'right-1' : 'left-1'}`} />
                  </button>
                </div>

                {profile.creditAcceptance !== 'NONE' && (
                  <div className="p-6 bg-white border border-slate-100 rounded-[2rem] space-y-4 animate-in slide-in-from-top-4">
                    <label htmlFor="merchantse-max-credit-percentage-per-transaction" className="text-[10px] font-black text-slate-400 uppercase ml-2">Max Credit Percentage per Transaction</label>
                    <input id="merchantse-max-credit-percentage-per-transaction" 
                      type="range" min="0" max="100" step="5" value={profile.maxCreditPercentage} 
                      onChange={e => setProfile({...profile, maxCreditPercentage: parseInt(e.target.value)})}
                      className="w-full h-2 bg-slate-100 rounded-full appearance-none cursor-pointer accent-[#7851A9]"
                    />
                    <div className="flex justify-between text-[10px] font-black uppercase tracking-widest text-[#7851A9]">
                      <span>0%</span>
                      <span>{profile.maxCreditPercentage}%</span>
                      <span>100%</span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <button 
              type="submit" disabled={isSaving}
              className="w-full py-6 bg-black text-white rounded-3xl text-[10px] font-black uppercase tracking-widest shadow-xl hover:bg-[#7851A9] transition-all"
            >
              {isSaving ? 'Securing Node...' : 'Save All Preferences'}
            </button>
          </form>

          <div className="bg-white p-10 rounded-[4rem] border border-slate-100 shadow-sm space-y-8">
            <div className="flex items-center gap-4 mb-8">
              <div className="w-12 h-12 bg-slate-50 rounded-2xl flex items-center justify-center text-[#7851A9]">
                <Globe size={24} />
              </div>
              <h4 className="text-xl font-black italic uppercase tracking-tighter">Data Cooperative</h4>
            </div>
            <div className="p-8 bg-slate-900 rounded-[3rem] text-white relative overflow-hidden">
              <div className="relative z-10 space-y-4">
                <h5 className="text-lg font-black italic uppercase tracking-tighter">Opt-in to Collective Intelligence</h5>
                <p className="text-slate-400 text-xs font-medium">Share your anonymized transaction data so the co-op can negotiate supplier pricing with real volume figures, and so the category price benchmarks are drawn from more listings. Opting out does not affect your listings or payouts.</p>
              </div>
              <div className="absolute -right-10 -bottom-10 opacity-10">
                <Globe size={150} />
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-8">
          <div className="bg-white p-10 rounded-[4rem] border border-slate-100 shadow-sm space-y-8">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-slate-50 rounded-2xl flex items-center justify-center text-[#7851A9]">
                <CreditCard size={24} />
              </div>
              <h4 className="text-xl font-black italic uppercase tracking-tighter">Payout Node</h4>
            </div>
            <div className="space-y-6">
              <div className="p-6 bg-slate-50 rounded-[2rem] border border-slate-100">
                <p className="text-[10px] font-black text-slate-400 uppercase mb-2 tracking-widest">Stripe Connection</p>
                {/* WAS keyed on stripeAccountId existing. StripeOnboardingCard,
                    rendered at the top of this same page, documents why that is
                    wrong: an account id exists from the moment onboarding
                    STARTS, so someone who opened the form and walked away read
                    as "Connected" and could not be paid -- and this page could
                    say "Setup unfinished" and "Connected" at the same time.
                    Deferring to that card rather than asserting a second,
                    weaker answer beside it. */}
                {profile.stripeAccountId ? (
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-slate-500">
                      <Check size={16} />
                      <span className="text-xs font-black uppercase tracking-widest">
                        Started &mdash; see Payout Readiness above
                      </span>
                    </div>
                  </div>
                ) : (
                  <button 
                    onClick={handleStripeSetup}
                    className="w-full py-4 bg-black text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all"
                  >
                    Connect Stripe
                  </button>
                )}
              </div>

              <div className="p-6 bg-slate-50 rounded-[2rem] border border-slate-100">
                {/* WAS a select with no value, no onChange, no name and no
                    form binding -- the merchant's choice about when they get
                    their money was read by nothing and saved nowhere. Stripe
                    owns the payout schedule for a connected account, and there
                    is no column for it here, so this now says where the setting
                    actually lives instead of pretending to be it. */}
                <p className="text-[10px] font-black text-slate-400 uppercase mb-2 tracking-widest">Payout Frequency</p>
                <p className="text-sm font-black uppercase tracking-widest text-slate-500">Set on Stripe</p>
                <p className="text-[10px] font-medium text-slate-400 mt-2 normal-case tracking-normal">
                  Your payout schedule is managed in your Stripe dashboard, alongside your bank account and tax details.
                </p>
              </div>
            </div>
          </div>

          <div className="bg-white p-8 rounded-[3rem] border border-slate-100 shadow-sm">
            <h4 className="text-sm font-black uppercase tracking-widest mb-6 flex items-center gap-2">
              <Lock size={16} className="text-slate-400" /> Security Node
            </h4>
            <div className="space-y-4">
              <button
                onClick={() => setShowPwd(v => !v)}
                className="w-full py-3 text-left px-4 hover:bg-slate-50 rounded-xl text-[10px] font-black uppercase tracking-widest text-slate-500 transition-all"
              >
                Change Password
              </button>

              {showPwd && (
                <div className="space-y-3 p-4 bg-slate-50 rounded-2xl">
                  <input aria-label="Current password"
                    type="password"
                    value={currentPwd}
                    onChange={e => setCurrentPwd(e.target.value)}
                    placeholder="Current password"
                    autoComplete="current-password"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-white text-sm font-medium outline-none focus:ring-4 focus:ring-[#7851A9]/10"
                  />
                  <input aria-label="New password"
                    type="password"
                    value={newPwd}
                    onChange={e => setNewPwd(e.target.value)}
                    placeholder="New password (10 characters or more)"
                    autoComplete="new-password"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-white text-sm font-medium outline-none focus:ring-4 focus:ring-[#7851A9]/10"
                  />
                  <input aria-label="Confirm new password"
                    type="password"
                    value={confirmPwd}
                    onChange={e => setConfirmPwd(e.target.value)}
                    placeholder="Confirm new password"
                    autoComplete="new-password"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-white text-sm font-medium outline-none focus:ring-4 focus:ring-[#7851A9]/10"
                  />
                  <button
                    onClick={changePassword}
                    disabled={changingPwd || !currentPwd || !newPwd || !confirmPwd}
                    className="w-full py-3 bg-black text-white rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all disabled:opacity-50"
                  >
                    {changingPwd ? 'Updating…' : 'Update Password'}
                  </button>
                  <p className="text-[10px] font-bold text-slate-400 leading-relaxed">
                    Changing your password signs out every other device.
                  </p>
                </div>
              )}
              {/* Two-Factor Auth and Deactivate are not rendered.
                  Two-factor needs product decisions before code — authenticator
                  app or SMS, optional or mandatory, and what happens when
                  someone loses their device, which is the part that gets skipped
                  and then cannot be supported. Deactivate needs reconciling with
                  the existing right-to-erasure endpoint, which anonymises in
                  place and retains financial records as the law requires.
                  A greyed-out control still advertises a capability; better to
                  show nothing than to promise both and deliver neither. */}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// The label was a bare <label> with no htmlFor beside an <input> with no id, so
// a screen reader reached the field and announced nothing — the label was
// adjacent text, visible but unassociated. Every field built from this
// component had the problem; wiring it here fixes all of them.
const InputBlock = ({ label, value, onChange, placeholder, type = "text" }: any) => {
  const id = `field-${String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-2">{label}</label>
      <input
        id={id}
        type={type} required value={value} onChange={e => onChange(e.target.value)}
        className="w-full p-5 bg-slate-50 border border-slate-100 rounded-2xl font-bold outline-none focus:bg-white focus:ring-4 focus:ring-[#7851A9]/10 transition-all"
        placeholder={placeholder}
      />
    </div>
  );
};
