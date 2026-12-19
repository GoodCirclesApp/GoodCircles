import React, { useState, useEffect } from 'react';
import { BrandLogo } from './BrandAssets';
import { authService } from '../services/authService';

/**
 * Where the link in the confirmation email lands.
 *
 * Rendered before anything else in App when the URL carries a verification
 * token, so it works whether or not the member happens to be signed in on this
 * device — the token is the proof, not the session. Following the same link
 * twice, or following it after confirming elsewhere, lands on success rather
 * than an error: the address is confirmed either way, which is what the person
 * was trying to achieve.
 */

interface Props {
  token: string;
  onDone: () => void;
}

export const EmailVerificationLanding: React.FC<Props> = ({ token, onDone }) => {
  const [state, setState] = useState<'CHECKING' | 'OK' | 'FAILED'>('CHECKING');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await authService.verifyEmail(token);
        if (cancelled) return;
        setState('OK');
        setMessage(result.note || 'Your email address is confirmed.');
      } catch (err: any) {
        if (cancelled) return;
        setState('FAILED');
        setMessage(err.message || 'This confirmation link is not valid.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <div className="min-h-screen bg-[#FDFCFE] flex flex-col items-center justify-center p-6 relative overflow-hidden font-sans">
      <div className="absolute top-0 right-0 w-96 h-96 bg-[#7851A9]/5 rounded-full blur-[120px] -mr-48 -mt-48" />

      <main id="main-content" className="w-full max-w-xl z-10 space-y-12">
        <div className="flex flex-col items-center text-center space-y-6">
          <BrandLogo variant="GOLD" className="transform scale-125 mb-4" />
          <h1 className="text-4xl font-black text-black tracking-tighter italic uppercase">
            Email Confirmation
          </h1>
        </div>

        <div className="bg-white rounded-[4rem] p-12 border border-[#CA9CE1]/20 shadow-2xl space-y-8 text-center">
          {state === 'CHECKING' && (
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 py-6">
              Confirming your address…
            </p>
          )}

          {state === 'OK' && (
            <>
              <p className="font-bold text-emerald-500">{message}</p>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest leading-relaxed">
                Receipts, payout notices and anything else we send will reach this address.
              </p>
            </>
          )}

          {state === 'FAILED' && (
            <>
              <p className="text-red-500 text-xs font-bold p-3 bg-red-50 rounded-xl">{message}</p>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest leading-relaxed">
                Sign in and request a new confirmation link.
              </p>
            </>
          )}

          {state !== 'CHECKING' && (
            <button
              onClick={onDone}
              className="w-full py-6 bg-black text-white rounded-2xl text-[10px] font-black uppercase tracking-widest hover:bg-[#7851A9] transition-all"
            >
              Continue
            </button>
          )}
        </div>
      </main>
    </div>
  );
};
