import React, { useState, useId } from 'react';
import { User } from '../types';

import { MERCHANT_AGREEMENT } from '../utils/agreement';

const AGREEMENT_VERSION = MERCHANT_AGREEMENT.version;

/**
 * A nonprofit's share link is <app>/?ref=REF-ORG-XXXXX. Nothing read it: the
 * app only ever looked for ?token= and ?invite=, so a merchant arriving from a
 * nonprofit's link landed with the code sitting in the address bar and an empty
 * Referral Code field, and had to notice it and retype it. Every merchant who
 * did not was a referral the nonprofit never got credit for -- which is the
 * whole of the growth mechanism leaking at its last step.
 */
const REFERRAL_CODE_FROM_URL: string = (() => {
  if (typeof window === 'undefined') return '';
  try {
    const ref = new URLSearchParams(window.location.search).get('ref');
    return ref && ref.trim() ? ref.trim().toUpperCase() : '';
  } catch {
    return '';
  }
})();

interface MerchantCompleteData extends Partial<User> {
  password?: string;
  ownerName?: string;
  referralCode?: string;
  businessType?: string;
  physicalAddress?: string;
  physicalCity?: string;
  physicalState?: string;
  physicalZip?: string;
  agreementVersion?: string;
}

export interface MerchantPrefill {
  ownerName?: string;
  email?: string;
  password?: string;
}

interface Props {
  onComplete: (merchantData: MerchantCompleteData) => void;
  onCancel: () => void;
  /**
   * What the merchant already typed in the signup form before choosing the
   * merchant role. Without it they filled in name, email and password, picked
   * MERCHANT, and were handed a fresh three-step form asking for all three
   * again -- the first thing a new merchant saw was their own work discarded.
   */
  prefill?: MerchantPrefill;
  /** Why the account could not be created, and whether it is being created now. */
  error?: string | null;
  busy?: boolean;
}

export const MerchantOnboarding: React.FC<Props> = ({ onComplete, onCancel, prefill, error, busy }) => {
  const [step, setStep] = useState(1);
  const [formData, setFormData] = useState({
    ownerName: prefill?.ownerName ?? '',
    businessName: '',
    email: prefill?.email ?? '',
    password: prefill?.password ?? '',
    taxId: '',
    website: '',
    businessType: 'GOODS' as 'GOODS' | 'SERVICES' | 'BOTH',
    referralCode: REFERRAL_CODE_FROM_URL,
    physicalAddress: '',
    physicalCity: '',
    physicalState: '',
    physicalZip: '',
  });
  const [agreementAccepted, setAgreementAccepted] = useState(false);

  const update = (field: string, value: string) =>
    setFormData(prev => ({ ...prev, [field]: value }));

  // This used to send the tax ID, which for a sole proprietor is a Social Security
  // number, to an automated screening service that never answered, and then showed
  // every merchant a warning about it. A person reviews each merchant instead.
  const handleNext = () => setStep(s => s + 1);

  const handleFinish = () => {
    onComplete({
      name: formData.businessName,
      ownerName: formData.ownerName,
      email: formData.email,
      password: formData.password,
      taxId: formData.taxId,
      businessWebsite: formData.website,
      businessType: formData.businessType,
      referralCode: formData.referralCode,
      physicalAddress: formData.physicalAddress,
      physicalCity: formData.physicalCity,
      physicalState: formData.physicalState,
      physicalZip: formData.physicalZip,
      agreementVersion: AGREEMENT_VERSION,
      role: 'MERCHANT',
    });
  };

  const businessTypeOptions: { label: string; value: 'GOODS' | 'SERVICES' | 'BOTH' }[] = [
    { label: 'Physical Goods / Retail', value: 'GOODS' },
    { label: 'Services', value: 'SERVICES' },
    { label: 'Both Products & Services', value: 'BOTH' },
  ];

  const step1Valid = formData.ownerName.trim() && formData.businessName.trim() && formData.email.trim() && formData.password.length >= 10;
  const step2Valid = formData.taxId.trim() && formData.physicalAddress.trim() && formData.physicalCity.trim() && formData.physicalState.trim() && formData.physicalZip.trim() && agreementAccepted;

  return (
    <div className="space-y-10 animate-in fade-in duration-500">
      {/* Progress Bar */}
      <div className="flex gap-2">
        {[1, 2, 3].map(i => (
          <div
            key={i}
            className={`flex-1 h-1.5 rounded-full transition-all duration-500 ${step >= i ? 'bg-[#7851A9]' : 'bg-slate-100'}`}
          />
        ))}
      </div>

      {/* Step 1: Business Identity */}
      {step === 1 && (
        <div className="space-y-8 animate-in slide-in-from-right-4 duration-500">
          <header>
            <p className="text-[10px] font-black text-[#7851A9] uppercase tracking-widest mb-1">Step 1 of 3</p>
            <h3 className="text-3xl font-black italic uppercase tracking-tighter">Business Identity</h3>
            <p className="text-slate-400 text-sm mt-2 font-medium">
              Tell us about yourself and your business.
            </p>
          </header>
          <div className="space-y-5">
            <InputField
              label="Your Name (Account Holder)"
              value={formData.ownerName}
              onChange={v => update('ownerName', v)}
              placeholder="Jane Smith"
            />
            <InputField
              label="Legal Business Name"
              value={formData.businessName}
              onChange={v => update('businessName', v)}
              placeholder="Smith's Hardware, LLC"
            />
            <InputField
              label="Business Email"
              type="email"
              value={formData.email}
              onChange={v => update('email', v)}
              placeholder="hello@yourbusiness.com"
            />
            <InputField
              label="Account Password"
              type="password"
              value={formData.password}
              onChange={v => update('password', v)}
              placeholder="Min. 10 characters"
            />
          </div>
        </div>
      )}

      {/* Step 2: Compliance */}
      {step === 2 && (
        <div className="space-y-8 animate-in slide-in-from-right-4 duration-500">
          <header>
            <p className="text-[10px] font-black text-[#7851A9] uppercase tracking-widest mb-1">Step 2 of 3</p>
            <h3 className="text-3xl font-black italic uppercase tracking-tighter">Compliance & Presence</h3>
            <p className="text-slate-400 text-sm mt-2 font-medium">
              We ask for your legal details so your listing can be attributed to a real business.
            </p>
          </header>
          <div className="space-y-5">
            <InputField
              label="Federal Tax ID (EIN)"
              value={formData.taxId}
              onChange={v => update('taxId', v)}
              placeholder="XX-XXXXXXX"
              autoComplete="off"
            />
            <p className="text-sm text-slate-600 ml-2">
              Trade as yourself and have no EIN? Use your Social Security number, or get a free EIN from irs.gov first. It is encrypted when we store it and used only for tax reporting.
            </p>
            <InputField
              label="Business Street Address"
              value={formData.physicalAddress}
              onChange={v => update('physicalAddress', v)}
              placeholder="123 Main Street"
            />
            <div className="grid grid-cols-2 gap-3">
              <InputField
                label="City"
                value={formData.physicalCity}
                onChange={v => update('physicalCity', v)}
                placeholder="Jackson"
              />
              <InputField
                label="State (2-letter)"
                value={formData.physicalState}
                onChange={v => update('physicalState', v.toUpperCase().slice(0, 2))}
                placeholder="MS"
              />
            </div>
            <InputField
              label="ZIP Code"
              value={formData.physicalZip}
              onChange={v => update('physicalZip', v)}
              placeholder="39201"
            />
            <InputField
              label="Business Website (optional)"
              value={formData.website}
              onChange={v => update('website', v)}
              placeholder="https://www.yourbusiness.com"
            />
            <InputField
              label="Referral Code (optional)"
              value={formData.referralCode}
              onChange={v => update('referralCode', v)}
              placeholder="REF-ORG-XXXXX"
            />
            {REFERRAL_CODE_FROM_URL && formData.referralCode === REFERRAL_CODE_FROM_URL && (
              <p className="text-[10px] font-bold text-[#7851A9] ml-2 -mt-1">
                Referral code applied from your invitation link.
              </p>
            )}
            <div className="space-y-2">
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-2">
                What does your business offer?
              </label>
              <div className="space-y-2">
                {businessTypeOptions.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => update('businessType', opt.value)}
                    className={`w-full px-6 py-4 rounded-2xl border text-left text-sm font-bold transition-all ${
                      formData.businessType === opt.value
                        ? 'border-[#7851A9] bg-[#7851A9]/5 text-[#7851A9]'
                        : 'border-slate-100 bg-slate-50 text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Click-wrap Merchant Services Agreement */}
            <div className="p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Merchant Services Agreement</p>
              <p className="text-sm text-slate-600 leading-relaxed">
                Your agreement with Good Circles. It covers how each sale is divided, when you are paid, sales tax, refunds, and what you may sell. Please read it before you agree.
              </p>
              <p className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-bold">
                <a href={MERCHANT_AGREEMENT.page} target="_blank" rel="noopener" className="text-[#7851A9] underline">Read the agreement</a>
                <a href={MERCHANT_AGREEMENT.pdf} download className="text-[#7851A9] underline">Download it (PDF)</a>
              </p>
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={agreementAccepted}
                  onChange={e => setAgreementAccepted(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-[#7851A9] shrink-0"
                />
                <span className="text-sm font-bold text-slate-800">
                  I have read and agree to the Merchant Services Agreement, version {AGREEMENT_VERSION}, and I am at least 18 and authorized to agree for this business.
                </span>
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Step 3: what happens next */}
      {step === 3 && (
        <div className="space-y-8 animate-in slide-in-from-right-4 duration-500">
          <header>
            <p className="text-[10px] font-black text-[#7851A9] uppercase tracking-widest mb-1">Step 3 of 3</p>
            <h3 className="text-3xl font-black italic uppercase tracking-tighter">What happens next</h3>
          </header>
          <ol className="list-decimal pl-6 space-y-4 text-base text-slate-600">
            <li><strong className="text-black">Confirm your email.</strong> We send a link to {formData.email}.</li>
            <li><strong className="text-black">We review your business.</strong> A person at Good Circles checks every merchant before they can sell.</li>
            <li><strong className="text-black">Set up your payouts.</strong> Stripe needs to know who you are and which bank account to pay.</li>
            <li><strong className="text-black">Add what you sell.</strong> Shoppers can buy once the first three are done.</li>
          </ol>
          <p className="text-sm text-slate-600">Creating an account for <strong className="text-black">{formData.businessName}</strong> in {formData.physicalCity}. Go back if anything needs changing.</p>
        </div>
      )}

      {error && <p role="alert" className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-2xl px-5 py-4">{error}</p>}

      {/* Action Buttons */}
      <div className="flex gap-4 pt-2">
        {step < 3 ? (
          <>
            <button
              type="button"
              onClick={step === 1 ? onCancel : () => setStep(s => s - 1)}
              className="flex-1 py-5 rounded-2xl text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-black transition-all"
            >
              {step === 1 ? 'Cancel' : '← Back'}
            </button>
            <button
              type="button"
              onClick={handleNext}
              disabled={(step === 1 && !step1Valid) || (step === 2 && !step2Valid)}
              className="flex-[2] bg-black text-white py-5 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all shadow-xl disabled:opacity-50"
            >
              Continue →
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="flex-1 py-5 rounded-2xl text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-black transition-all"
            >
              ← Back
            </button>
            <button
              type="button"
              onClick={handleFinish}
              disabled={busy}
              className="disabled:opacity-50 flex-[2] bg-black text-white py-5 rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all shadow-xl"
            >
              {busy ? 'Creating your account…' : 'Create my account'}
            </button>
          </>
        )}
      </div>
    </div>
  );
};

// label and input were siblings with no htmlFor and no id, so every field in
// merchant onboarding -- tax ID, address, password -- announced as an unnamed
// edit box, and nothing could be filled or saved by a password manager.
const InputField = ({
  label, value, onChange, placeholder, type = 'text', autoComplete,
}: {
  label: string; value: string; onChange: (v: string) => void; placeholder: string; type?: string; autoComplete?: string;
}) => {
  const id = useId();
  return (
  <div className="space-y-2">
    <label htmlFor={id} className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-2">{label}</label>
    <input
      id={id}
      type={type}
      autoComplete={autoComplete ?? (type === 'password' ? 'new-password' : type === 'email' ? 'email' : 'on')}
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full px-8 py-5 rounded-2xl border border-slate-100 bg-slate-50 focus:bg-white focus:ring-4 focus:ring-[#7851A9]/10 outline-none transition-all font-bold"
      placeholder={placeholder}
    />
  </div>
  );
};
