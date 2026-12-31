import React, { useState, useEffect, useId } from 'react';
import { BrandLogo } from './BrandAssets';
import { authService } from '../services/authService';
import { MerchantOnboarding } from './MerchantOnboarding';
import { SignupFlow, type SignupRole } from './SignupFlow';
import { LegalDoc, TERMS_VERSION } from './LegalPages';

interface Props {
  onLogin: (email: string, password?: string, totpCode?: string) => Promise<any>;
  onShowLegal?: (doc: LegalDoc) => void;
  /** Present when the page was opened from a reset link. */
  resetToken?: string | null;
  /**
   * Which view to open on. Set to SIGNUP when the member arrived from a role
   * landing page, whose calls to action previously only closed the landing and
   * returned them to the login form -- which read as the sign-up button
   * looping back to login, because that is exactly what it did.
   */
  initialView?: 'LOGIN' | 'SIGNUP';
  /** Role to preselect on the signup form, from that same landing page. */
  initialRole?: SignupRole;
  /** Founding invite code from an early-access link. */
  inviteCode?: string | null;
}

export const AuthSystem: React.FC<Props> = ({ onLogin, onShowLegal, resetToken, initialView, initialRole, inviteCode }) => {
  const [view, setView] = useState<'LOGIN' | 'SIGNUP' | 'RECOVERY' | 'RESET' | 'MERCHANT_ONBOARDING'>(
    resetToken ? 'RESET' : (initialView ?? 'LOGIN'),
  );
  const [merchantPrefill, setMerchantPrefill] = useState<{ ownerName: string; email: string; password: string } | undefined>(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Second factor, for the accounts that have one.
  const [needsCode, setNeedsCode] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoverySuccess, setRecoverySuccess] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetDone, setResetDone] = useState(false);
  // null while the link is being checked, then usable or not. Checking first
  // means a dead link is refused before anyone types a password twice.
  const [tokenUsable, setTokenUsable] = useState<boolean | null>(resetToken ? null : false);

  useEffect(() => {
    if (!resetToken) return;
    let cancelled = false;
    (async () => {
      try {
        await authService.validateResetToken(resetToken);
        if (!cancelled) setTokenUsable(true);
      } catch (err: any) {
        if (!cancelled) {
          setTokenUsable(false);
          setError(err.message || 'This reset link is not valid.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [resetToken]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      await onLogin(email, password, needsCode ? totpCode : undefined);
    } catch (err: any) {
      // Accounts with two-factor on get a 401 carrying totpRequired once the
      // password is accepted. Read the flag rather than matching the message,
      // so a copy edit to the server text cannot quietly turn the code box off.
      if (err?.details?.totpRequired) {
        setNeedsCode(true);
        setTotpCode('');
        // On the first ask there is nothing wrong yet — only on a retry.
        setError(needsCode ? 'That code was not accepted. Try the current one.' : null);
      } else {
        setNeedsCode(false);
        setError(err.message || 'Invalid credentials. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * SECURITY (compliance audit D2): never read a stored password, never email a
   * credential, and never reveal whether an account exists. The endpoint answers
   * identically for a registered address, an unknown one and a deactivated one,
   * so the neutral acknowledgement comes from the server rather than from
   * swallowing the outcome here.
   *
   * What this previously did: called an authenticated email endpoint without a
   * token, took the 401, and set success in a `finally` block regardless. The
   * member was told to check an inbox that would never receive anything. A
   * failure now surfaces, because somebody locked out needs to know the request
   * did not land.
   */
  const handleRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      await authService.forgotPassword(email);
      setRecoverySuccess(true);
    } catch (err: any) {
      setError(err.message || 'Could not send the reset link. Check your connection and try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError('Those two passwords do not match.');
      return;
    }
    if (newPassword.length < 10) {
      setError('Use at least 10 characters.');
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      await authService.resetPassword(resetToken as string, newPassword);
      setResetDone(true);
    } catch (err: any) {
      setError(err.message || 'Could not set your password. Request a new link and try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const viewTitle: Record<typeof view, string> = {
    LOGIN: 'Login',
    SIGNUP: 'Sign Up',
    RECOVERY: 'Account Recovery',
    RESET: 'Set a New Password',
    MERCHANT_ONBOARDING: 'Merchant Setup',
  };

  return (
    <div className="min-h-screen bg-[#FDFCFE] flex flex-col items-center justify-center p-6 pb-10 sm:pb-44 relative overflow-hidden font-sans">
      <div className="absolute top-0 right-0 w-96 h-96 bg-[#7851A9]/5 rounded-full blur-[120px] -mr-48 -mt-48" />

      <main id="main-content" className="w-full max-w-xl z-10 space-y-12">
        <div className="flex flex-col items-center text-center space-y-6">
          <BrandLogo variant="GOLD" className="transform scale-125 mb-4" />
          <h1 className="text-4xl font-black text-black tracking-tighter italic uppercase">
            {viewTitle[view]}
          </h1>
        </div>

        <div className="bg-white rounded-[4rem] p-12 border border-[#CA9CE1]/20 shadow-2xl space-y-10 relative overflow-hidden">

          {/* Merchant Onboarding */}
          {view === 'MERCHANT_ONBOARDING' && (
            <MerchantOnboarding
              onComplete={async (d) => {
                setIsLoading(true);
                setError(null);
                try {
                  const finalUser = await authService.register({
                    email: d.email!,
                    name: d.ownerName || d.name || '',
                    role: 'MERCHANT',
                    password: d.password,
                    businessName: d.name,
                    businessType: d.businessType as 'GOODS' | 'SERVICES' | 'BOTH',
                    referralCode: d.referralCode,
                    // The invitation they arrived with. It was dropped here, so an
                    // invited merchant never showed as having joined.
                    ...(inviteCode ? { inviteCode } : {}),
                    // MerchantOnboarding collects all of these and step 2 will
                    // not advance without them; this call used to forward eight
                    // fields and silently drop the rest.
                    taxId: d.taxId,
                    physicalAddress: d.physicalAddress,
                    physicalCity: d.physicalCity,
                    physicalState: d.physicalState,
                    physicalZip: d.physicalZip,
                    agreementVersion: d.agreementVersion,
                    acceptedTermsVersion: TERMS_VERSION,
                  });
                  // Welcome email now sent server-side at registration.
                  await onLogin(d.email!, d.password);
                } catch (err: any) {
                  setError(err.message || 'Registration failed. Please try again.');
                  setView('MERCHANT_ONBOARDING');
                } finally {
                  setIsLoading(false);
                }
              }}
              prefill={merchantPrefill}
              error={error}
              busy={isLoading}
              onCancel={() => setView('SIGNUP')}
            />
          )}

          {/* Signup */}
          {view === 'SIGNUP' && (
            <SignupFlow
              onComplete={onLogin}
              onMerchantOnboarding={(prefill) => { setMerchantPrefill(prefill); setView('MERCHANT_ONBOARDING'); }}
              onShowLegal={onShowLegal}
              initialRole={initialRole}
              inviteCode={inviteCode}
            />
          )}

          {/* Login */}
          {view === 'LOGIN' && (
            <form onSubmit={handleLogin} className="space-y-6">
              <LoginInput label="Email" value={email} onChange={setEmail} type="email" />
              <LoginInput label="Password" value={password} onChange={setPassword} type="password" />

              {needsCode && (
                <div className="space-y-2">
                  <LoginInput
                    label="Authentication Code"
                    value={totpCode}
                    onChange={setTotpCode}
                    autoComplete="one-time-code"
                  />
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Enter the 6-digit code from your authenticator app. If you no longer have your
                    phone, enter one of your recovery codes instead.
                  </p>
                </div>
              )}

              {error && <p className="text-red-500 text-xs font-bold p-3 bg-red-50 rounded-xl">{error}</p>}
              <button
                type="submit"
                disabled={isLoading || (needsCode && !totpCode.trim())}
                className="w-full py-6 bg-black text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all disabled:opacity-50"
              >
                {isLoading ? 'Authenticating...' : needsCode ? 'Verify Code' : 'Access Circle'}
              </button>
            </form>
          )}

          {/* Recovery */}
          {view === 'RECOVERY' && !recoverySuccess && (
            <form onSubmit={handleRecovery} className="space-y-6">
              <LoginInput label="Your Email Address" value={email} onChange={setEmail} type="email" />
              {error && <p className="text-red-500 text-xs font-bold p-3 bg-red-50 rounded-xl">{error}</p>}
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-6 bg-black text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all disabled:opacity-50"
              >
                {isLoading ? 'Sending...' : 'Send Recovery Link'}
              </button>
            </form>
          )}
          {view === 'RECOVERY' && recoverySuccess && (
            <div className="space-y-4 text-center">
              {/* Deliberately does not assert that an account exists or that mail
                  was sent to this particular address — saying so would confirm
                  which addresses are registered. */}
              <p className="font-bold text-emerald-500">
                If an account exists for that address, a reset link is on its way.
              </p>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest leading-relaxed">
                The link works once and expires in one hour. Check your spam folder before
                requesting another.
              </p>
            </div>
          )}

          {/* Reset — reached from the link in that email */}
          {view === 'RESET' && (
            <div className="space-y-6">
              {tokenUsable === null && (
                <p className="text-center text-[10px] font-black uppercase tracking-widest text-slate-400 py-6">
                  Checking your link…
                </p>
              )}

              {tokenUsable === false && !resetDone && (
                <div className="space-y-6">
                  <p className="text-red-500 text-xs font-bold p-3 bg-red-50 rounded-xl">
                    {error || 'This reset link is not valid.'}
                  </p>
                  <button
                    onClick={() => {
                      setView('RECOVERY');
                      setError(null);
                      setRecoverySuccess(false);
                    }}
                    className="w-full py-6 bg-black text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all"
                  >
                    Send me a new link
                  </button>
                </div>
              )}

              {tokenUsable === true && !resetDone && (
                <form onSubmit={handleReset} className="space-y-6">
                  <LoginInput
                    label="New Password"
                    value={newPassword}
                    onChange={setNewPassword}
                    type="password"
                    autoComplete="new-password"
                  />
                  <LoginInput
                    label="Confirm New Password"
                    value={confirmPassword}
                    onChange={setConfirmPassword}
                    type="password"
                    autoComplete="new-password"
                  />
                  <p className="text-[10px] font-bold text-slate-400 leading-relaxed">
                    At least 10 characters. Setting a new password signs out every other device
                    currently signed in to this account.
                  </p>
                  {error && <p className="text-red-500 text-xs font-bold p-3 bg-red-50 rounded-xl">{error}</p>}
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full py-6 bg-black text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all disabled:opacity-50"
                  >
                    {isLoading ? 'Saving…' : 'Set New Password'}
                  </button>
                </form>
              )}

              {resetDone && (
                <div className="space-y-6 text-center">
                  <p className="font-bold text-emerald-500">
                    Your password is set, and every other device on this account has been signed out.
                  </p>
                  <button
                    onClick={() => {
                      setView('LOGIN');
                      setError(null);
                      setPassword('');
                      setNewPassword('');
                      setConfirmPassword('');
                    }}
                    className="w-full py-6 bg-black text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all"
                  >
                    Sign In
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Bottom nav */}
          <div className="text-center pt-2 space-y-4">
            <button
              onClick={() => { setView(view === 'LOGIN' ? 'SIGNUP' : 'LOGIN'); setError(null); }}
              className="text-[#7851A9] text-[10px] font-black uppercase tracking-widest hover:underline"
            >
              {view === 'LOGIN' ? 'New here? Create an account' : '← Back to Login'}
            </button>
            {view === 'LOGIN' && (
              <button
                onClick={() => { setView('RECOVERY'); setError(null); }}
                className="block mx-auto text-[10px] font-black text-slate-400 uppercase tracking-widest hover:text-slate-600"
              >
                Forgot your password?
              </button>
            )}
          </div>


        </div>

        {onShowLegal && (
          <div className="flex justify-center gap-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">
            <button onClick={() => onShowLegal('terms')} className="hover:text-[#7851A9] transition-colors">Terms</button>
            <span aria-hidden="true">·</span>
            <button onClick={() => onShowLegal('privacy')} className="hover:text-[#7851A9] transition-colors">Privacy</button>
            <span aria-hidden="true">·</span>
            <button onClick={() => onShowLegal('cookies')} className="hover:text-[#7851A9] transition-colors">Cookies</button>
          </div>
        )}
      </main>
    </div>
  );
};

const LoginInput = ({ label, value, onChange, type = 'text', autoComplete }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; autoComplete?: string;
}) => {
  /**
   * The label here was decoration: a <label> with no htmlFor, an <input> with
   * no id, and no nesting between them. Sighted users saw "EMAIL" and "SECURE
   * KEY"; a screen reader announced two unnamed edit boxes on the first screen
   * of the product. There was no autocomplete either, so password managers had
   * nothing to fill and people were pushed toward typing credentials by hand.
   *
   * useId gives a stable id that survives hydration, so the association is real
   * rather than a generated string that changes between render passes.
   */
  const id = useId();
  const auto = autoComplete ?? (type === 'email' ? 'email' : type === 'password' ? 'current-password' : undefined);
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-2">{label}</label>
      <input
        id={id}
        name={type === 'email' ? 'email' : type === 'password' ? 'password' : undefined}
        type={type}
        required
        autoComplete={auto}
        value={value}
        onChange={e => onChange(e.target.value)}
        className="w-full px-8 py-5 rounded-2xl border border-slate-100 bg-slate-50 focus:bg-white focus:ring-4 focus:ring-[#7851A9]/10 outline-none transition-all font-bold text-base"
      />
    </div>
  );
};
