import { UserRole } from './types';

/**
 * Who is allowed to see which screen.
 *
 * Before this existed, the navigation hid screens by role but the screens
 * themselves rendered on `activeView` alone, with no check of any kind. The
 * menu was the only thing standing between a neighbour and the admin portal --
 * so anything that put 'ADMIN_PORTAL' into `activeView` (a stale value, a
 * mistaken handler, a console call) rendered the platform's administration
 * screens to whoever was signed in.
 *
 * The server was never the problem: every admin route sits behind
 * authorizeRole(['PLATFORM','PLATFORM_VIEWER']) and refuses anyone else, so no
 * admin DATA could be read. But an admin screen rendering at all -- its tabs,
 * its controls, its labels, its structure -- is not something a member should
 * ever see, and a screenful of failed requests is not a permission system.
 *
 * This table is the single place that answers the question, and the view layer
 * asks it before rendering anything. Keep it exhaustive: a new screen must name
 * its audience here or it cannot be reached at all, which is the safe default.
 */
export type ActiveView =
  | 'MAIN' | 'LEADERBOARD' | 'FAQ' | 'TIMELINE' | 'COMMUNITY_NEEDS' | 'PROJECTS'
  | 'TAX_CENTER' | 'PUBLIC_LEDGER' | 'SOCIAL_HUB' | 'IMPACT_MAP' | 'GOVERNANCE'
  | 'NETTING' | 'ADMIN_NETTING' | 'ADMIN_RECONCILIATION' | 'COOP' | 'ADMIN_COOP' | 'CREDITS' | 'REFERRALS'
  | 'SCHEDULE' | 'DATA_COOP' | 'ADMIN_DATA_COOP' | 'CDFI_DASHBOARD' | 'BENEFITS'
  | 'SUPPLY_CHAIN' | 'ADMIN_IMPACT' | 'MUNICIPAL_PORTAL' | 'MERCHANT_INCENTIVES'
  | 'PROFILE' | 'NONPROFIT_SELECTION' | 'ORDER_HISTORY' | 'IMPACT'
  | 'COMMUNITY_INITIATIVES' | 'MERCHANT_PORTAL' | 'NONPROFIT_PORTAL'
  | 'CATALOG_UPLOAD' | 'ADMIN_PORTAL';

/** Anyone with an account. Merchants and nonprofits shop here too. */
const EVERYONE: UserRole[] = ['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'CDFI', 'PLATFORM', 'PLATFORM_VIEWER'];

/** Platform staff only. PLATFORM_VIEWER is read-only and enforced server-side. */
const ADMIN_ONLY: UserRole[] = ['PLATFORM', 'PLATFORM_VIEWER'];

export const VIEW_ROLES: Record<ActiveView, UserRole[]> = {
  // Shared: shopping, impact and the public record
  MAIN: EVERYONE,
  FAQ: EVERYONE,
  PROFILE: EVERYONE,
  TIMELINE: EVERYONE,
  ORDER_HISTORY: EVERYONE,
  IMPACT: EVERYONE,
  IMPACT_MAP: EVERYONE,
  PUBLIC_LEDGER: EVERYONE,
  LEADERBOARD: EVERYONE,
  NONPROFIT_SELECTION: EVERYONE,
  COMMUNITY_NEEDS: EVERYONE,
  COMMUNITY_INITIATIVES: EVERYONE,
  GOVERNANCE: EVERYONE,
  SOCIAL_HUB: EVERYONE,
  PROJECTS: EVERYONE,
  CREDITS: EVERYONE,

  // A merchant's own business: their listings, bookings, costs and obligations.
  // A neighbour has no listings and a nonprofit has no inventory, so these are
  // not screens either of them has any use for.
  MERCHANT_PORTAL: ['MERCHANT'],
  SCHEDULE: ['MERCHANT'],
  NETTING: ['MERCHANT'],
  COOP: ['MERCHANT'],
  DATA_COOP: ['MERCHANT'],
  BENEFITS: ['MERCHANT'],
  SUPPLY_CHAIN: ['MERCHANT'],
  MERCHANT_INCENTIVES: ['MERCHANT'],
  CATALOG_UPLOAD: ['MERCHANT'],

  // A nonprofit's own organization. Referrals belong here too: both of its
  // endpoints refuse anyone who is not a NONPROFIT, so a neighbour opening
  // that screen would have met two 403s and an empty page.
  NONPROFIT_PORTAL: ['NONPROFIT'],
  REFERRALS: ['NONPROFIT'],

  // Both file tax paperwork with us; a neighbour does not
  TAX_CENTER: ['MERCHANT', 'NONPROFIT'],

  // A lending partner's own portfolio
  CDFI_DASHBOARD: ['CDFI'],

  // Administration. Nobody else, ever.
  ADMIN_PORTAL: ADMIN_ONLY,
  ADMIN_NETTING: ADMIN_ONLY,
  // Reads the whole platform's money. Admin only, never a viewer-shared view.
  ADMIN_RECONCILIATION: ADMIN_ONLY,
  ADMIN_COOP: ADMIN_ONLY,
  ADMIN_DATA_COOP: ADMIN_ONLY,
  ADMIN_IMPACT: ADMIN_ONLY,
  MUNICIPAL_PORTAL: ADMIN_ONLY,
};

/**
 * Whether `role` may see `view`. An unknown view or an absent role is refused,
 * so a screen added without an entry above fails closed rather than open.
 */
export function canViewAs(view: ActiveView, role: UserRole | null | undefined): boolean {
  if (!role) return false;
  const allowed = VIEW_ROLES[view];
  if (!allowed) return false;
  return allowed.includes(role);
}

/** Where someone lands when they are sent back from a screen not theirs. */
export const FALLBACK_VIEW: ActiveView = 'MAIN';
