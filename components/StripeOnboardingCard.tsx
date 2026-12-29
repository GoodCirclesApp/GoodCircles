import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, ShieldAlert, ExternalLink, Loader2, RefreshCw, CircleDashed } from 'lucide-react';
import { merchantService, type StripeReadiness } from '../services/merchantService';
import { nonprofitService } from '../services/nonprofitService';

/**
 * Start, resume and monitor Stripe Connect onboarding.
 *
 * Why this exists: both payees need a Connect account that can actually
 * receive money before any sale can complete, and there was no way to start
 * one from the UI. Merchants had a backend endpoint and no button; nonprofits
 * had neither.
 *
 * The distinction this card is careful about: an account id exists from the
 * moment onboarding STARTS. "Connected" therefore means almost nothing. What
 * matters is whether Stripe will let the account receive and pay out, which is
 * `isReady`. A payee who opened the form and walked away looks connected and
 * cannot be paid -- and previously had no way to discover that.
 */

type Role = 'merchant' | 'nonprofit';

/**
 * Stripe's requirement keys are machine-readable, not human-readable.
 * "individual.id_number" tells a small-business owner nothing. Translate the
 * common ones and prettify the rest rather than showing raw keys.
 */
const REQUIREMENT_LABELS: Record<string, string> = {
  'individual.verification.document': 'A photo of your government-issued ID',
  'individual.id_number': 'Your full Social Security number',
  'individual.ssn_last_4': 'The last 4 digits of your SSN',
  'individual.address.line1': 'Your street address',
  'individual.dob.day': 'Your date of birth',
  'individual.dob.month': 'Your date of birth',
  'individual.dob.year': 'Your date of birth',
  'individual.first_name': 'Your first name',
  'individual.last_name': 'Your last name',
  'individual.email': 'Your email address',
  'individual.phone': 'Your phone number',
  'external_account': 'A bank account to receive payouts',
  'business_profile.url': 'A website or business profile URL',
  'business_profile.mcc': 'Your business category',
  'business_profile.product_description': 'A short description of what you sell',
  'company.tax_id': 'Your EIN / tax ID',
  'company.address.line1': "Your organization's street address",
  'company.name': "Your organization's legal name",
  'company.verification.document': 'A verification document for your organization',
  'tos_acceptance.date': "Accepting Stripe's terms of service",
  'tos_acceptance.ip': "Accepting Stripe's terms of service",
};

function humanizeRequirement(key: string): string {
  if (REQUIREMENT_LABELS[key]) return REQUIREMENT_LABELS[key];
  // Fall back to a readable form of the key: strip the namespace and
  // de-snake-case it, so "company.owners_provided" reads as "Owners provided".
  const tail = key.split('.').slice(-2).join(' ');
  const words = tail.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Dedupe, because several DOB fields map to the same sentence. */
function humanizeAll(keys: string[]): string[] {
  return Array.from(new Set(keys.map(humanizeRequirement)));
}

export const StripeOnboardingCard: React.FC<{ role: Role; accent?: string }> = ({
  role,
  accent = '#7851A9',
}) => {
  const [status, setStatus] = useState<StripeReadiness | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const svc = role === 'merchant' ? merchantService : nonprofitService;
      setStatus(await svc.getStripeStatus());
    } catch (err: any) {
      setError(err?.message ?? 'Could not load your payment setup.');
    } finally {
      setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    load();
  }, [load]);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const svc = role === 'merchant' ? merchantService : nonprofitService;
      const { url } = await svc.setupStripe();
      if (!url) throw new Error('Stripe did not return an onboarding link.');
      // Full navigation rather than a new tab: Stripe returns the payee to our
      // own return_url when they finish, so the round trip should replace the
      // page instead of leaving a stale one behind it.
      window.location.href = url;
    } catch (err: any) {
      setError(err?.message ?? 'Could not start Stripe onboarding.');
      setStarting(false);
    }
  };

  /**
   * Reconnect, for an account Stripe will no longer accept.
   *
   * Clears the dead id and goes straight into ordinary onboarding, so the payee
   * experiences one action rather than two. The server refuses to clear an
   * account that still works, which is what makes this safe to put in front of
   * someone who is merely confused.
   */
  const reconnect = async () => {
    setStarting(true);
    setError(null);
    try {
      const svc = role === 'merchant' ? merchantService : nonprofitService;
      const result = await svc.reconnectStripe();
      if (!result.readyToConnect) throw new Error(result.reason ?? 'Could not disconnect the old account.');
      const { url } = await svc.setupStripe();
      if (!url) throw new Error('Stripe did not return an onboarding link.');
      window.location.href = url;
    } catch (err: any) {
      setError(err?.message ?? 'Could not reconnect to Stripe.');
      setStarting(false);
      load();
    }
  };

  const canReconnect = status?.canReconnect === true;
  const ready = status?.isReady === true;
  const unknown = status?.isReady === null || status?.isReady === undefined;
  const started = !!status?.isConnected;
  const due = humanizeAll(status?.currentlyDue ?? []);

  return (
    <div className="bg-white p-8 sm:p-12 rounded-[2rem] sm:rounded-[4rem] border border-slate-100 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-6 mb-8">
        <div className="flex items-start gap-4">
          <div
            className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: ready ? `${accent}1a` : '#f1f5f9' }}
          >
            {loading ? (
              <Loader2 size={20} className="animate-spin text-slate-400" />
            ) : ready ? (
              <ShieldCheck size={20} strokeWidth={2.75} style={{ color: accent }} />
            ) : unknown && started ? (
              <CircleDashed size={20} strokeWidth={2.75} className="text-slate-500" />
            ) : (
              <ShieldAlert size={20} strokeWidth={2.75} className="text-amber-600" />
            )}
          </div>
          <div>
            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">
              {/* The state in a WORD, not only in the colour of the shield.
                  A thin green shield and a thin amber one are the same picture
                  to a colour-blind reader, and roughly one man in twelve is.
                  The headline below happens to differ per state too, but that
                  was luck rather than design -- this is the deliberate part. */}
              Payouts
              {!loading && (
                <span className="ml-2 normal-case tracking-normal">
                  {ready
                    ? '\u2014 Ready'
                    : canReconnect
                      ? '\u2014 Needs reconnecting'
                      : unknown && started
                        ? '\u2014 Status unknown'
                        : started
                          ? '\u2014 Action needed'
                          : '\u2014 Not set up'}
                </span>
              )}
            </p>
            <h3 className="text-xl sm:text-2xl font-black italic uppercase tracking-tighter">
              {loading
                ? 'Checking your setup…'
                : ready
                ? 'Ready to receive funds'
                : unknown && started
                ? 'Setup status unavailable'
                : started
                ? 'Setup unfinished'
                : 'Set up payouts'}
            </h3>
          </div>
        </div>

        {!loading && (
          <button
            onClick={load}
            className="self-start flex items-center gap-2 px-3 py-2 rounded-xl text-slate-400 hover:bg-slate-50 hover:text-black transition-all"
            title="Re-check with Stripe"
          >
            <RefreshCw size={12} />
            <span className="text-[10px] font-black uppercase tracking-wider">Re-check</span>
          </button>
        )}
      </div>

      {!loading && (
        <div className="space-y-6">
          <p className="text-sm text-slate-500 font-medium leading-relaxed">
            {ready
              ? role === 'merchant'
                ? 'Stripe has everything it needs. Your listings can be purchased and your share is paid out to your bank account.'
                : 'Stripe has everything it needs. Your organization can receive its share of every sale that names you.'
              : unknown && started
              ? status?.reason ??
                'We could not reach Stripe to check your setup. Your account may be fine — try again shortly.'
              : started
              ? role === 'merchant'
                ? 'Stripe still needs something from you. Until this is finished your listings cannot be purchased.'
                : 'Stripe still needs something from you. Until this is finished, supporters who choose your organization cannot complete a purchase.'
              : role === 'merchant'
              ? 'Before your listings can be purchased, Stripe needs to verify your business and a bank account to pay you into.'
              : 'Before your organization can receive funds, Stripe needs to verify it and a bank account to pay into.'}
          </p>

          {/* What Stripe is still waiting on. Only ever shown to the payee
              themselves -- these are their own verification requirements. */}
          {!ready && due.length > 0 && (
            <div className="bg-amber-50/60 border border-amber-100 rounded-2xl p-5">
              <p className="text-[10px] font-black text-amber-700 uppercase tracking-widest mb-3">
                Stripe still needs
              </p>
              <ul className="space-y-2">
                {due.map((d) => (
                  <li key={d} className="flex items-start gap-2 text-sm text-amber-900 font-medium">
                    <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                    <span>{d}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* The detail behind "ready", so the state is auditable rather than
              a single opaque badge. */}
          {started && !unknown && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[
                { label: 'Details submitted', ok: status?.detailsSubmitted },
                { label: 'Transfers enabled', ok: status?.transfersCapability === 'active' },
                { label: 'Payouts enabled', ok: status?.payoutsEnabled },
              ].map((row) => (
                <div
                  key={row.label}
                  className="flex items-center gap-2 bg-slate-50 rounded-xl px-4 py-3"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${row.ok ? 'bg-emerald-500' : 'bg-slate-300'}`}
                  />
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                    {row.label}
                  </span>
                </div>
              ))}
            </div>
          )}

          {error && (
            <div className="bg-red-50 border border-red-100 rounded-2xl p-4">
              <p className="text-sm text-red-700 font-medium">{error}</p>
            </div>
          )}

          {canReconnect && (
            <div className="mb-4 p-4 rounded-2xl bg-amber-50 border border-amber-200">
              <p className="text-sm text-amber-900 font-medium">
                Good Circles can no longer reach your payment account.
              </p>
              <p className="mt-1 text-xs text-amber-800">
                This happens if the account was set up before a change on our side. Reconnecting
                sets it up again and restores payouts. Nothing else about your account, your
                listings or your history changes. If you had money waiting, contact{' '}
                <a className="underline" href="mailto:support@goodcircles.org">support@goodcircles.org</a>{' '}
                before reconnecting and we will trace it first.
              </p>
            </div>
          )}

          {!ready && (
            <button
              onClick={canReconnect ? reconnect : start}
              disabled={starting}
              className="w-full sm:w-auto flex items-center justify-center gap-3 px-8 py-4 rounded-2xl bg-black text-white hover:opacity-90 disabled:opacity-50 transition-all"
            >
              {starting ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <ExternalLink size={14} />
              )}
              <span className="text-[10px] font-black uppercase tracking-widest">
                {starting
                  ? 'Opening Stripe…'
                  : canReconnect
                    ? 'Reconnect to Stripe'
                    : started
                      ? 'Finish setup on Stripe'
                      : 'Start setup on Stripe'}
              </span>
            </button>
          )}

          <p className="text-[10px] text-slate-400 font-medium leading-relaxed">
            Stripe handles verification and holds the money-transmitter licences; Good Circles never
            stores your bank details. You will be taken to Stripe and returned here when you are done.
          </p>
        </div>
      )}
    </div>
  );
};
