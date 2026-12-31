import React, { useState, useId } from 'react';
import { UserRole } from '../types';
import { screenEntity } from '../services/entityScreening';
import { authService } from '../services/authService';
import { NonprofitSelector } from './NonprofitSelector';
import { motion, AnimatePresence } from 'framer-motion';
import { LegalDoc, TERMS_VERSION } from './LegalPages';
import { MERCHANT_AGREEMENT } from '../utils/agreement';

interface Props {
  onComplete: (email: string, password?: string) => Promise<any>;
  onMerchantOnboarding: (prefill: { ownerName: string; email: string; password: string }) => void;
  onShowLegal?: (doc: LegalDoc) => void;
  /** Preselect the role when signup was reached from a role landing page. */
  initialRole?: SignupRole;
  /** Founding invite code from an early-access link, applied at registration. */
  inviteCode?: string | null;
}

export type SignupRole = 'NEIGHBOR' | 'MERCHANT' | 'NONPROFIT' | 'CDFI';

const ROLE_CONFIG: Record<SignupRole, {
  label: string;
  icon: React.ReactNode;
  tagline: string;
  perks: string[];
  accent: string;
  bg: string;
}> = {
  NEIGHBOR: {
    label: 'Neighbor',
    tagline: 'Shop local, build community.',
    perks: ['Up to 10% off every purchase', 'Fund your chosen nonprofit', 'Earn impact credits'],
    accent: 'text-[#7851A9]',
    bg: 'bg-[#7851A9]/5 border-[#7851A9]/30',
    icon: (
      <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
      </svg>
    ),
  },
  MERCHANT: {
    label: 'Merchant',
    tagline: 'Grow with mission-aligned customers.',
    perks: ['List products & services', 'Build community loyalty', 'Access co-op pricing'],
    accent: 'text-[#C2A76F]',
    bg: 'bg-[#C2A76F]/5 border-[#C2A76F]/30',
    icon: (
      <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
      </svg>
    ),
  },
  NONPROFIT: {
    label: 'Nonprofit',
    tagline: 'Receive recurring community funding.',
    perks: ['Auto-directed donations', 'Real-time impact tracking', 'Mission amplification'],
    accent: 'text-emerald-600',
    bg: 'bg-emerald-50 border-emerald-200',
    icon: (
      <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
      </svg>
    ),
  },
  CDFI: {
    label: 'CDFI',
    tagline: 'Deploy capital in underserved communities.',
    perks: ['Auto-matched merchant pipeline', 'AI loan underwriting', 'TLR reporting & first-loss pool'],
    accent: 'text-blue-600',
    bg: 'bg-blue-50 border-blue-200',
    icon: (
      <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M8 14v3m4-3v3m4-3v3M3 21h18M3 10h18M3 7l9-4 9 4M4 10h16v11H4V10z" />
      </svg>
    ),
  },
};

export const SignupFlow: React.FC<Props> = ({ onComplete, onMerchantOnboarding, onShowLegal, initialRole, inviteCode }) => {
  const [role, setRole] = useState<SignupRole>(initialRole ?? 'NEIGHBOR');
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [taxId, setTaxId] = useState('');
  // Religious-entity election. A church is automatically exempt under IRC
  // 508(c)(1)(A) and need not file Form 1023, so most never appear in the IRS
  // Exempt Organizations file our verification reads. Self-declaring routes the
  // application to admin review instead of failing a lookup it cannot pass.
  const [isReligiousOrganization, setIsReligiousOrganization] = useState(false);
  const [groupExemptionNumber, setGroupExemptionNumber] = useState('');
  const [parentOrganizationEin, setParentOrganizationEin] = useState('');
  // CDFI-specific
  const [missionStatement, setMissionStatement] = useState('');
  const [cdfiCertNumber, setCdfiCertNumber] = useState('');
  const [lendingRegions, setLendingRegions] = useState('');

  const [selectedNonprofit, setSelectedNonprofit] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNonprofitSelector, setShowNonprofitSelector] = useState(false);
  const [cdfiSuccess, setCdfiSuccess] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!agreedToTerms) {
      setError('Please confirm you are 16 or older and agree to the Terms of Service and Privacy Policy to continue.');
      return;
    }

    if (role === 'MERCHANT') {
      // Carry what they already typed into the merchant form rather than
      // handing them an empty one.
      if (password !== confirmPassword) { setError('Passwords do not match.'); return; }
      if (password.length < 10) { setError('Password must be at least 10 characters.'); return; }
      onMerchantOnboarding({ ownerName: name, email, password });
      return;
    }

    if (role === 'NEIGHBOR' && !showNonprofitSelector) {
      if (password !== confirmPassword) { setError('Passwords do not match.'); return; }
      if (password.length < 10) { setError('Password must be at least 10 characters.'); return; }
      setShowNonprofitSelector(true);
      return;
    }

    // Deliberately NOT a hard requirement. On launch day no nonprofit has
    // joined yet, and requiring one here meant a neighbour could not finish
    // signing up at all. The share is held and they choose later from their
    // profile; the selector offers an explicit way through.
    

    if (password !== confirmPassword) { setError('Passwords do not match.'); return; }
    if (password.length < 10) { setError('Password must be at least 10 characters.'); return; }

    setIsLoading(true);

    if (role === 'NONPROFIT') {
      if (!taxId.trim()) {
        setError('EIN / Tax-ID is required for nonprofit registration.');
        setIsLoading(false);
        return;
      }
      // KYB screen. Advisory, not a gate: see services/entityScreening, which
      // owns the scale normalization and the blocking decision so the two
      // onboarding flows cannot drift apart again.
      const screen = await screenEntity(name, taxId, role);
      // A confident "not found" is the EXPECTED answer for a legitimate church:
      // automatic exemption means it was never required to appear in the file
      // being searched. Blocking here would turn away the organizations this
      // election exists to admit. The server pends these for admin review.
      if (screen.shouldBlock && !isReligiousOrganization) {
        setError(`Verification failed: ${screen.note}`);
        setIsLoading(false);
        return;
      }
    }

    if (role === 'CDFI') {
      if (!name.trim()) { setError('Organization name is required.'); setIsLoading(false); return; }
      if (!cdfiCertNumber.trim()) { setError('CDFI certification number is required.'); setIsLoading(false); return; }
    }

    try {
      const regions = lendingRegions
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);

      const finalUser = await authService.register({
        email,
        name,
        role: role as UserRole,
        password,
        ...(inviteCode ? { inviteCode } : {}),
        ...(role === 'NEIGHBOR' && selectedNonprofit ? { electedNonprofitId: selectedNonprofit } : {}),
        ...(role === 'NONPROFIT' && {
          orgName: name,
          ein: taxId,
          ...(missionStatement.trim() && { missionStatement: missionStatement.trim() }),
          isReligiousOrganization,
          ...(isReligiousOrganization && groupExemptionNumber.trim() && {
            groupExemptionNumber: groupExemptionNumber.trim(),
          }),
          ...(isReligiousOrganization && parentOrganizationEin.trim() && {
            parentOrganizationEin: parentOrganizationEin.trim(),
          }),
        }),
        ...(role === 'CDFI' && {
          cdfiOrgName: name,
          cdfiCertificationNumber: cdfiCertNumber,
          lendingRegions: regions.length > 0 ? regions : undefined,
        }),
        acceptedTermsVersion: TERMS_VERSION,
      });

      // The welcome email is sent by the server at registration now
      // (authController -> sendWelcomeEmail). This client sequence posted to
      // /api/email/send with no Authorization header, so it answered 401 and
      // silently never sent, to anyone.

      if (role === 'CDFI') {
        // CDFI accounts require admin activation — show confirmation, don't auto-login
        setCdfiSuccess(true);
        setIsLoading(false);
        return;
      }

      await onComplete(email, password);
    } catch (err: any) {
      console.error('Signup Error:', err);
      setError(err.message || 'Registration failed. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  // CDFI success screen
  if (cdfiSuccess) {
    return (
      <div className="text-center space-y-6 py-4">
        <div className="w-16 h-16 bg-blue-50 rounded-full flex items-center justify-center mx-auto">
          <svg className="w-8 h-8 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>
        <div>
          <p className="text-xl font-black italic uppercase tracking-tighter text-blue-700">Application Received</p>
          <p className="text-sm text-slate-500 font-medium mt-3 leading-relaxed">
            Your CDFI partner application has been submitted. A Good Circles admin will review your certification and activate your account within 24 hours, Monday through Friday.
          </p>
          <p className="text-xs text-slate-400 font-bold mt-4 uppercase tracking-widest">
            You'll receive an email at {email} once your account is activated.
          </p>
        </div>
      </div>
    );
  }

  // Nonprofit selector step
  if (showNonprofitSelector && role === 'NEIGHBOR') {
    return (
      <div className="space-y-6">
        <div>
          <h3 className="text-sm font-black text-[#7851A9] uppercase tracking-wider mb-2">Choose Your Cause</h3>
          <p className="text-xs text-slate-600 font-medium mb-6">
            Select a nonprofit to receive 10% of the merchant's net profit on your purchases. You can change this anytime in your profile.
          </p>
        </div>
        <NonprofitSelector onSelect={setSelectedNonprofit} currentNonprofitId={selectedNonprofit} />
        <div className="flex gap-3 pt-4">
          <button
            type="button"
            onClick={() => { setShowNonprofitSelector(false); setSelectedNonprofit(''); }}
            className="flex-1 py-4 rounded-2xl bg-slate-100 text-slate-600 text-[10px] font-black uppercase tracking-widest hover:bg-slate-200 transition-all"
          >
            ← Back
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={isLoading}
            className="flex-1 py-4 rounded-2xl bg-black text-white text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] disabled:opacity-50 transition-all"
          >
            {isLoading
              ? 'Creating account...'
              : selectedNonprofit
              ? 'Complete Signup →'
              : 'Skip for now →'}
          </button>
        </div>
      </div>
    );
  }

  const conf = ROLE_CONFIG[role];

  return (
    <div className="space-y-6">
      {inviteCode && (
        <div className="rounded-2xl border-2 border-[#C2A76F] bg-[#FDFBF5] px-5 py-4 space-y-1">
          <p className="text-[10px] font-black uppercase tracking-widest text-[#9a7d3a]">Founding invite applied</p>
          <p className="text-sm font-bold text-slate-700">
            Code <span className="font-black tracking-wider">{inviteCode}</span> is attached to this signup. Your founding status is locked in when you create the account.
          </p>
        </div>
      )}
      {/* Role selector — 2×2 grid */}
      <div className="space-y-2">
        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">I am joining as a…</p>
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(ROLE_CONFIG) as SignupRole[]).map(r => {
            const c = ROLE_CONFIG[r];
            const isActive = role === r;
            return (
              <button
                key={r}
                type="button"
                onClick={() => {
                  setRole(r);
                  setError(null);
                  setShowNonprofitSelector(false);
                  setSelectedNonprofit('');
                }}
                className={`relative flex flex-col items-center gap-2 p-4 rounded-2xl border-2 text-center transition-all ${
                  isActive
                    ? `border-current ${c.accent} ${c.bg} shadow-md`
                    : 'border-slate-100 bg-slate-50 text-slate-400 hover:border-slate-200 hover:text-slate-600'
                }`}
              >
                <span className={isActive ? c.accent : 'text-slate-300'}>{c.icon}</span>
                <span className="text-[10px] font-black uppercase tracking-widest leading-none">{c.label}</span>
                {isActive && (
                  <motion.div
                    layoutId="role-active-indicator"
                    className="absolute inset-0 rounded-2xl ring-2 ring-current pointer-events-none"
                    transition={{ type: 'spring', stiffness: 400, damping: 30 }}
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Role value proposition */}
        <AnimatePresence mode="wait">
          <motion.div
            key={role}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2 }}
            className={`rounded-2xl border p-4 ${conf.bg}`}
          >
            <p className={`text-xs font-black italic mb-2 ${conf.accent}`}>{conf.tagline}</p>
            <ul className="space-y-1">
              {conf.perks.map(perk => (
                <li key={perk} className="flex items-center gap-2 text-[10px] font-bold text-slate-600">
                  <span className={`w-1 h-1 rounded-full ${conf.accent.replace('text-', 'bg-')} shrink-0`} />
                  {perk}
                </li>
              ))}
            </ul>
            {role === 'CDFI' && (
              <p className="text-[10px] font-bold text-blue-500 mt-3 uppercase tracking-widest">
                ✦ Requires admin activation after signup
              </p>
            )}
            {/* Choosing Merchant hands off to a different, longer component
                (MerchantOnboarding). The picker otherwise presents four
                equal-looking options and then teleports one of them into a
                multi-step flow, so the seam is invisible until you are through
                it. Say so up front. */}
            {role === 'MERCHANT' && (
              <p className="text-[10px] font-bold text-[#C2A76F] mt-3 uppercase tracking-widest">
                ✦ A few more details — business, location and payouts
              </p>
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        <SignupInput
          label={role === 'NONPROFIT' ? 'Legal Organization Name' : role === 'CDFI' ? 'CDFI Organization Name' : 'Full Name'}
          value={name}
          onChange={setName}
          placeholder={
            role === 'NONPROFIT' ? 'Your organization\u2019s legal name'
            : role === 'CDFI' ? 'Tri-County Community Development Fund'
            : 'Jane Smith'
          }
        />

        {role === 'NONPROFIT' && (
          <SignupInput
            label="EIN / Tax-ID Number"
            value={taxId}
            onChange={setTaxId}
            placeholder="XX-XXXXXXX"
            helper="Checked against the IRS Exempt Organizations file"
          />
        )}

        {role === 'NONPROFIT' && (
          <div className="space-y-3">
            <label className="flex items-start gap-3 px-5 py-4 rounded-2xl border border-slate-100 bg-slate-50 cursor-pointer hover:bg-white transition-all">
              <input
                type="checkbox"
                checked={isReligiousOrganization}
                onChange={(e) => setIsReligiousOrganization(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded accent-[#7851A9] shrink-0"
              />
              <span className="text-xs font-bold text-slate-600 leading-relaxed">
                We are a church or religious organization
                <span className="block font-medium text-slate-400 mt-1">
                  Churches are automatically tax exempt and are not required to file
                  Form 1023, so most do not appear in the IRS file we check. Telling us
                  here sends your application to a person for review instead of failing
                  a lookup it was never going to pass.
                </span>
              </span>
            </label>

            {isReligiousOrganization && (
              <div className="space-y-3 pl-2 border-l-2 border-[#7851A9]/20">
                <SignupInput
                  label="Group Exemption Number (optional)"
                  value={groupExemptionNumber}
                  onChange={setGroupExemptionNumber}
                  placeholder="4-digit GEN"
                  helper="If your denomination holds a group ruling. Speeds up review considerably."
                />
                <SignupInput
                  label="Parent Organization EIN (optional)"
                  value={parentOrganizationEin}
                  onChange={setParentOrganizationEin}
                  placeholder="XX-XXXXXXX"
                  helper="Your denomination or convention. Parent bodies usually do appear in the IRS file."
                />
                <p className="text-[10px] font-bold text-slate-400 ml-2 leading-relaxed">
                  Neither is required. Providing either lets us verify once at the
                  denomination level rather than reviewing each congregation separately.
                </p>
              </div>
            )}
          </div>
        )}

        {role === 'NONPROFIT' && (
          <div className="space-y-2">
            <label htmlFor="signupflow-mission-statement" className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-2">
              Mission Statement
            </label>
            <textarea id="signupflow-mission-statement"
              value={missionStatement}
              onChange={(e) => setMissionStatement(e.target.value)}
              rows={3}
              maxLength={400}
              className="w-full px-8 py-5 rounded-2xl border border-slate-100 bg-slate-50 focus:bg-white focus:ring-4 focus:ring-[#7851A9]/10 outline-none transition-all font-medium text-sm resize-none"
              placeholder="In a sentence or two, what does your organization do?"
            />
            {/* Not decoration: NonprofitSelectionView shows the mission to
                neighbours deciding which cause to fund, so an organization
                without one starts effectively invisible. Optional, because a
                blocked signup is worse than a blank mission they can fill in
                later from their profile. */}
            <p className="text-[10px] font-bold text-slate-400 ml-2">
              Neighbors read this when choosing which cause to support. You can edit it later.
            </p>
          </div>
        )}

        {role === 'CDFI' && (
          <>
            <SignupInput
              label="CDFI Certification Number"
              value={cdfiCertNumber}
              onChange={setCdfiCertNumber}
              placeholder="e.g. CDFI-2024-00123"
              helper="✦ Issued by the CDFI Fund (U.S. Treasury)"
            />
            <SignupInput
              label="Lending Regions (optional)"
              value={lendingRegions}
              onChange={setLendingRegions}
              placeholder="e.g. MS, AL, TN"
              helper="Comma-separated state abbreviations"
            />
          </>
        )}

        <SignupInput
          label="Email Address"
          type="email"
          value={email}
          onChange={setEmail}
          placeholder={
            role === 'NONPROFIT' ? 'contact@yourorg.org'
            : role === 'CDFI' ? 'contact@yourcdfi.org'
            : 'you@email.com'
          }
        />
        <SignupInput
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          placeholder="Min. 10 characters"
        />
        {/*
          * Shown for every role, merchants included.
          *
          * This used to be hidden for MERCHANT while handleSubmit still ran
          * `password !== confirmPassword` for merchants -- so confirmPassword
          * was always the empty string, every merchant signup failed with
          * "Passwords do not match", and the field it was complaining about was
          * not on the screen. Merchant registration was impossible.
          *
          * Rendering it is the right fix rather than dropping the check: a
          * merchant who typos the password they will use to reach their own
          * payouts should get the same second chance as everybody else.
          */}
        <SignupInput
          label="Confirm Password"
          type="password"
          value={confirmPassword}
          onChange={setConfirmPassword}
          placeholder="Re-enter your password"
        />

        {/* Terms & Privacy consent — required for all roles */}
        <label className="flex items-start gap-3 px-1 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={agreedToTerms}
            onChange={e => setAgreedToTerms(e.target.checked)}
            className="mt-0.5 w-4 h-4 shrink-0 accent-[#7851A9]"
            // The Terms and Privacy links inside this label are buttons, and
            // interactive descendants are dropped from a label's name
            // computation -- so a screen reader announced "I confirm I am 16 or
            // older and agree to the and ." Naming the control explicitly says
            // what is being agreed to; the visible links still work for anyone
            // who wants to read them first.
            aria-label="I confirm I am 16 or older and agree to the Terms of Service and the Privacy Policy"
          />
          <span className="text-[11px] font-semibold text-slate-500 leading-snug">
            I confirm I am 16 or older and agree to the{' '}
            <button type="button" onClick={() => onShowLegal?.('terms')} className="text-[#7851A9] font-black underline">Terms of Service</button>
            {' '}and{' '}
            <button type="button" onClick={() => onShowLegal?.('privacy')} className="text-[#7851A9] font-black underline">Privacy Policy</button>.
          </span>
        </label>
        {/* Offered to everyone, not only merchants: shoppers and nonprofits can
            see the terms their merchants work under before they join. */}
        <p className="px-1 text-sm text-slate-600 leading-relaxed">
          {role === 'MERCHANT' ? 'You will be asked to accept the Merchant Services Agreement in the next steps.' : 'Our merchants work under the Merchant Services Agreement.'}{' '}
          <a href={MERCHANT_AGREEMENT.page} target="_blank" rel="noopener" className="text-[#7851A9] font-bold underline">Read it</a> or{' '}
          <a href={MERCHANT_AGREEMENT.pdf} download className="text-[#7851A9] font-bold underline">download it (PDF)</a>.
        </p>

        {error && (
          <div className="p-4 bg-red-50 text-red-500 text-xs font-bold rounded-2xl border border-red-100">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={isLoading || !agreedToTerms}
          className="w-full py-6 rounded-2xl bg-black text-white text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] disabled:opacity-50 transition-all"
        >
          {isLoading
            ? 'Creating your account...'
            : role === 'MERCHANT'
            ? 'Begin Merchant Onboarding →'
            : role === 'CDFI'
            ? 'Submit CDFI Application →'
            : role === 'NONPROFIT'
            // Only MERCHANT and CDFI were special-cased, so a nonprofit was
            // shown the neighbour's label and promised a cause-selection step
            // that is gated to NEIGHBOR and never comes. Reported by the first
            // nonprofit to test the platform as shopper-facing language.
            ? 'Create Nonprofit Account →'
            : 'Continue to Select Cause →'}
        </button>
      </form>
    </div>
  );
};

/**
 * The label and the input were siblings with no htmlFor and no id, so every
 * field in signup announced as an unnamed edit box, and with no autoComplete a
 * password manager could not fill or save any of it. AuthSystem's LoginInput
 * was fixed for exactly this and carries a useId comment saying so; these were
 * missed.
 */
const AUTOCOMPLETE: Record<string, string> = {
  email: 'email',
  password: 'new-password',
  tel: 'tel',
  url: 'url',
};

const SignupInput = ({
  label, value, onChange, placeholder, type = 'text', helper, autoComplete,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  type?: string;
  helper?: string;
  autoComplete?: string;
}) => {
  const id = useId();
  return (
  <div className="space-y-2">
    <label htmlFor={id} className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-2">{label}</label>
    <input
      id={id}
      type={type}
      required
      autoComplete={autoComplete ?? AUTOCOMPLETE[type] ?? 'on'}
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full px-8 py-5 rounded-2xl border border-slate-100 bg-slate-50 focus:bg-white focus:ring-4 focus:ring-[#7851A9]/10 outline-none transition-all font-bold"
      placeholder={placeholder}
    />
    {helper && (
      <p className="text-[10px] font-bold text-[#7851A9] uppercase tracking-widest ml-2 opacity-70">{helper}</p>
    )}
  </div>
  );
};
