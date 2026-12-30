// The app's canonical host. VITE_API_BASE still overrides it, so a preview
// build can point elsewhere without a code change.
//
// Was the raw goodcircles-production.up.railway.app host. That still works and
// is kept attached as a fallback, but every waitlist form on this site posts
// through here, so the canonical name belongs in the default rather than an
// implementation detail of where the app happens to be hosted.
const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'https://app.goodcircles.org';

export interface WaitlistPayload {
  email:      string;
  role:       string;
  zipCode?:   string;
  city?:      string;
  state?:     string;
  // NEIGHBOR
  preferredCauseHint?: string;
  // MERCHANT
  businessName?: string;
  website?:      string;
  category?:     string;
  // NONPROFIT
  orgName?: string;
  ein?:     string;
  // CDFI
  cdfiCertNumber?: string;
  lendingRegions?: string[];
  // MUNICIPAL
  jurisdiction?:      string;
  decisionMakerRole?: string;
  interestArea?:      string;
  requestBriefing?:   boolean;
  // Funnel metadata
  referrer?:    string;
  utmSource?:   string;
  utmCampaign?: string;
}

export interface WaitlistResponse {
  position?:          number;
  inviteCode?:        string;
  overflow?:          boolean;
  alreadyRegistered?: boolean;
}

export async function submitWaitlist(payload: WaitlistPayload): Promise<WaitlistResponse> {
  const res = await fetch(`${BASE}/api/waitlist`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({
      ...payload,
      referrer:    document.referrer || undefined,
      utmSource:   new URLSearchParams(window.location.search).get('utm_source')   || undefined,
      utmCampaign: new URLSearchParams(window.location.search).get('utm_campaign') || undefined,
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as any).error ?? 'Failed to join the waitlist. Please try again.');
  }
  return res.json();
}

/** Where people now create a real account. */
export const ENROLL_URL = 'https://app.goodcircles.org';

export interface BriefingRequestPayload {
  email:         string;
  role:          'CDFI' | 'MUNICIPAL';
  orgName?:      string;
  businessName?: string;
  city?:         string;
  state?:        string;
  firstName?:    string;
}

/**
 * CDFI and municipal partners are activated by an admin after a meeting, so
 * this asks for a conversation. It returns no account and no invite code.
 */
export async function requestBriefing(payload: BriefingRequestPayload): Promise<{ requested: boolean; alreadyRequested?: boolean }> {
  const res = await fetch(`${BASE}/api/waitlist/briefing-request`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as any).error ?? 'We could not record that request. Please try again.');
  }
  return res.json();
}

export interface InterestPayload {
  email:  string;
  role?:  string;
  city?:  string;
  state?: string;
}

/**
 * For people outside the launch area. Records where the demand is; enrolls
 * nobody, because there is nothing in their state to buy yet.
 */
export async function recordInterest(payload: InterestPayload): Promise<{ recorded: boolean }> {
  const res = await fetch(`${BASE}/api/waitlist/interest`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as any).error ?? 'We could not record that. Please try again.');
  }
  return res.json();
}

export async function getWaitlistCount(): Promise<number> {
  try {
    const res = await fetch(`${BASE}/api/waitlist/count`);
    if (!res.ok) return 0;
    const data: { count: number } = await res.json();
    return data.count;
  } catch {
    return 0;
  }
}

// ── Meridian early-access elections (2026-07-06) ────────────────────────────
// The seeds payload contains names/categories ONLY — the API never exposes
// counts, rankings, or any traction signal publicly (honesty rules).

export interface SeedNonprofit {
  id: string;
  name: string;
  category: string;
}

export interface SeedBusiness {
  id: string;
  name: string;
  category: string;
  area: string | null;
}

export async function getElectionSeeds(): Promise<{ nonprofits: SeedNonprofit[]; businesses: SeedBusiness[] }> {
  const res = await fetch(`${BASE}/api/election/seeds`);
  if (!res.ok) throw new Error('Could not load the ballot.');
  return res.json();
}

export interface ElectionPayload {
  email: string;
  firstName?: string;
  zip: string;
  nonprofitId: string;
  businessIds: string[];
  suggestion?: { type: 'nonprofit' | 'business'; rawName: string; note?: string };
}

export async function submitElection(payload: ElectionPayload): Promise<{ ok: boolean; nonprofitName: string }> {
  const res = await fetch(`${BASE}/api/election/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as any).error ?? 'Could not record your election. Please try again.');
  }
  return res.json();
}
