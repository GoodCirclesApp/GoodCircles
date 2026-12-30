/**
 * Who each waitlist message is for.
 *
 * The two emails say opposite things -- "your account is ready" and "we cannot
 * enroll you yet" -- so nobody is placed by guesswork:
 *
 *   PARTNER       CDFI and municipal contacts. They are activated by an admin
 *                 after a meeting, so neither email applies to them.
 *   COURSE        enrolled in the free nonprofit course after the waitlist closed.
 *                 They never joined the waitlist, so its emails are not theirs.
 *   MISSISSIPPI   every location signal they gave points to Mississippi
 *   OUT_OF_STATE  every location signal they gave points elsewhere
 *   UNRESOLVED    no signal, or the state and the ZIP disagree
 */
export type WaitlistAudience = 'PARTNER' | 'COURSE' | 'MISSISSIPPI' | 'OUT_OF_STATE' | 'UNRESOLVED';

export const WAITLIST_CLOSED_AT = new Date('2026-12-30T16:47:00Z');

const PARTNER_ROLES = new Set(['CDFI', 'MUNICIPAL']);

export function waitlistAudience(e: {
  role: string;
  state?: string | null;
  zipCode?: string | null;
  utmSource?: string | null;
  createdAt?: Date;
}): WaitlistAudience {
  if (PARTNER_ROLES.has(e.role)) return 'PARTNER';
  if (e.utmSource === 'launch-course' && e.createdAt && e.createdAt > WAITLIST_CLOSED_AT) return 'COURSE';

  const signals: boolean[] = [];

  const state = (e.state ?? '').trim().replace(/\./g, '');
  if (state) signals.push(/^(ms|miss|mississippi)$/i.test(state));

  // Mississippi ZIPs are the 386-397 prefixes. A malformed ZIP tells us nothing.
  const zip = (e.zipCode ?? '').trim().match(/^(\d{3})\d{2}(-?\d{4})?$/);
  if (zip) signals.push(Number(zip[1]) >= 386 && Number(zip[1]) <= 397);

  if (signals.length === 0 || new Set(signals).size > 1) return 'UNRESOLVED';
  return signals[0] ? 'MISSISSIPPI' : 'OUT_OF_STATE';
}
