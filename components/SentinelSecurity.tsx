import React from 'react';
import { ShieldCheck, ShieldAlert, Lock, Info } from 'lucide-react';

/**
 * Security posture — what is actually in place, and what is not.
 *
 * WHAT THIS REPLACED, and why: the previous version of this file was a
 * 308-line simulated security console. Its own code comment said
 * "Passive Monitoring Simulation": every three seconds it had a 15% chance
 * of inventing a threat with Math.random() -- SQL_INJECTION, XSS,
 * BRUTE_FORCE, SYBIL_ATTEMPT -- assigning it a fabricated origin IP and a
 * timestamp, and rendering it as a BLOCKED attack in a live threat log. It
 * also displayed "Blocked Requests 12,842", "Global Node Latency 14ms", an
 * "Active Encryption Key ID" that was a hardcoded string, a "Ransomware
 * Killswitch" with a button wired to nothing, and a Security Credentials
 * list asserting "SOC2 Compliance: VERIFIED", "PCI-DSS Gateway: ACTIVE" and
 * "Biometric Verification: ENABLED".
 *
 * None of that was true. There is no WAF, no intrusion detection and no
 * threat log. No SOC 2 audit has been performed. There is no biometric
 * authentication anywhere in the codebase. It also claimed merchant payout
 * details were "vaulted using asynchronous RSA keys rotating every 72
 * hours" -- there is no RSA and no key rotation, and payout details are
 * held by Stripe rather than by Good Circles at all.
 *
 * Asserting a SOC 2 certification that does not exist is not a cosmetic
 * problem: this console is seen by the people doing diligence on Good
 * Circles -- CDFI partners, municipal buyers, counsel.
 *
 * So this panel now states only what is verifiable in the code and
 * infrastructure, and says plainly what is missing. Every line here should
 * be checkable by someone reading the repo. If a claim becomes true, move
 * it up; if something is added, add it -- do not soften the gaps.
 */

type Posture = { label: string; detail: string };

/** Verifiable in the codebase or the deployed infrastructure. */
const IN_PLACE: Posture[] = [
  {
    label: 'Transport encryption',
    detail: 'HTTPS enforced on app.goodcircles.org with a Let’s Encrypt certificate; HTTP redirects to HTTPS.',
  },
  {
    label: 'Password storage',
    detail: 'Passwords are hashed with bcrypt at cost factor 12. Plaintext passwords are never stored.',
  },
  {
    label: 'Card data never touches our servers',
    detail: 'Card numbers go directly to Stripe, which is certified PCI DSS Level 1. Good Circles never receives or stores a card number.',
  },
  {
    label: 'Field encryption primitive',
    detail: 'AES-256-GCM authenticated encryption is implemented for sensitive at-rest fields such as tax identifiers, with no insecure fallback in production. Not yet applied to any stored field — it is waiting on the tax migration.',
  },
  {
    label: 'Rate limiting on public endpoints',
    detail: 'The waitlist, election and affiliate endpoints are rate limited. Authenticated API routes are not yet globally rate limited.',
  },
  {
    label: 'Nightly off-box backups',
    detail: 'The database is dumped nightly to object storage outside the database host. A restore drill has been run and row counts matched the live database.',
  },
  {
    label: 'Boot-time configuration audit',
    detail: 'On start in production the server checks that required secrets are present and usable, and logs any that are missing, misspelled or still placeholders.',
  },
  {
    label: 'Money-path alerting',
    detail: 'Failures on the payment and payout paths raise a critical alert rather than failing silently.',
  },
];

/** Deliberately listed. These are the honest gaps. */
const NOT_IN_PLACE: Posture[] = [
  {
    label: 'No SOC 2 audit',
    detail: 'No SOC 2 examination has been performed. Good Circles holds no SOC 2 report and should not be described as SOC 2 compliant.',
  },
  {
    label: 'No PCI certification of our own',
    detail: 'PCI DSS compliance for card handling rests with Stripe. Good Circles has not been independently assessed.',
  },
  {
    label: 'No threat monitoring or WAF',
    detail: 'There is no web application firewall, no intrusion detection and no security event log. Attacks would not currently be detected or recorded.',
  },
  {
    label: 'No multi-factor or biometric authentication',
    detail: 'Accounts are protected by a password alone. There is no MFA, no passkey support and no biometric verification.',
  },
];

export const SentinelSecurity: React.FC = () => (
  <div className="space-y-8">
    <div className="flex items-start gap-4 p-6 bg-slate-50 border border-slate-200 rounded-3xl">
      <Info size={18} className="text-slate-400 flex-shrink-0 mt-0.5" />
      <p className="text-xs text-slate-500 font-medium leading-relaxed">
        This page lists the security measures that are actually implemented, and the
        ones that are not. It is written to be checkable against the codebase. Please
        do not describe Good Circles as holding a certification it has not been
        audited for.
      </p>
    </div>

    <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
      <div className="bg-white rounded-[3rem] p-10 border border-slate-200 shadow-sm">
        <div className="flex items-center gap-3 mb-8">
          <ShieldCheck size={20} className="text-emerald-500" />
          <h4 className="text-xl font-black uppercase italic tracking-tighter">In Place</h4>
        </div>
        <ul className="space-y-6">
          {IN_PLACE.map((item) => (
            <li key={item.label}>
              <p className="text-xs font-black uppercase tracking-tight text-slate-800">{item.label}</p>
              <p className="text-xs text-slate-500 font-medium leading-relaxed mt-1">{item.detail}</p>
            </li>
          ))}
        </ul>
      </div>

      <div className="bg-white rounded-[3rem] p-10 border border-slate-200 shadow-sm">
        <div className="flex items-center gap-3 mb-8">
          <ShieldAlert size={20} className="text-[#A20021]" />
          <h4 className="text-xl font-black uppercase italic tracking-tighter">Not In Place</h4>
        </div>
        <ul className="space-y-6">
          {NOT_IN_PLACE.map((item) => (
            <li key={item.label}>
              <p className="text-xs font-black uppercase tracking-tight text-slate-800">{item.label}</p>
              <p className="text-xs text-slate-500 font-medium leading-relaxed mt-1">{item.detail}</p>
            </li>
          ))}
        </ul>
      </div>
    </div>

    <div className="flex items-start gap-4 p-6 bg-white border border-slate-200 rounded-3xl">
      <Lock size={18} className="text-slate-400 flex-shrink-0 mt-0.5" />
      <p className="text-xs text-slate-500 font-medium leading-relaxed">
        Diligence requests for a security questionnaire, a SOC 2 report or a
        penetration test result should be answered with what is on this page.
      </p>
    </div>
  </div>
);
