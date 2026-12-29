import React from 'react';
import { canViewAs } from '../viewAccess';
import type { ActiveView } from '../viewAccess';
import type { UserRole } from '../types';
import type { LegalDoc } from './LegalPages';

/**
 * The site footer.
 *
 * Two rules it follows, both learned the hard way on this codebase:
 *
 * 1. EVERY LINK GOES SOMEWHERE REAL. No placeholder "About", no "Careers", no
 *    social icons for accounts that do not exist. A footer of dead links reads
 *    as abandonment, which is the opposite of what a marketplace asking people
 *    for bank details needs to convey. Each destination below is a view that
 *    exists in VIEW_ROLES.
 *
 * 2. NOTHING IS SHOWN THAT THE READER CANNOT OPEN. Links are filtered through
 *    canViewAs, the same check the router uses, so a neighbour is never shown a
 *    merchant screen and no one is ever shown an admin one. A link that bounces
 *    you to a fallback view is worse than an absent link.
 *
 * Accessibility: headings are real headings, each group is a labelled <nav>,
 * and nothing here carries meaning by colour alone -- every link is readable as
 * text. A colour-blind reader could not tell this platform's green shield from
 * its amber one, so that is not a theoretical concern here.
 */

type Props = {
  role: UserRole | null | undefined;
  onNavigate: (view: ActiveView) => void;
  onShowLegal: (doc: LegalDoc) => void;
};

type Link = { label: string; view: ActiveView };

const GROUPS: { heading: string; links: Link[] }[] = [
  {
    heading: 'Shop',
    links: [
      { label: 'Browse the marketplace', view: 'MAIN' },
      { label: 'Choose your cause', view: 'NONPROFIT_SELECTION' },
      { label: 'Your orders', view: 'ORDER_HISTORY' },
      { label: 'Community credits', view: 'CREDITS' },
    ],
  },
  {
    heading: 'Where the money goes',
    links: [
      { label: 'Impact', view: 'IMPACT' },
      { label: 'Impact map', view: 'IMPACT_MAP' },
      { label: 'Public ledger', view: 'PUBLIC_LEDGER' },
      { label: 'Governance', view: 'GOVERNANCE' },
    ],
  },
  {
    heading: 'Community',
    links: [
      { label: 'Community needs', view: 'COMMUNITY_NEEDS' },
      { label: 'Initiatives', view: 'COMMUNITY_INITIATIVES' },
      { label: 'Leaderboard', view: 'LEADERBOARD' },
    ],
  },
  {
    heading: 'For merchants',
    links: [
      { label: 'Your business', view: 'MERCHANT_PORTAL' },
      { label: 'Listings and uploads', view: 'CATALOG_UPLOAD' },
      { label: 'Incentives', view: 'MERCHANT_INCENTIVES' },
      { label: 'Tax centre', view: 'TAX_CENTER' },
    ],
  },
  {
    heading: 'For nonprofits',
    links: [
      { label: 'Your organization', view: 'NONPROFIT_PORTAL' },
      { label: 'Referrals', view: 'REFERRALS' },
    ],
  },
];

export const SiteFooter: React.FC<Props> = ({ role, onNavigate, onShowLegal }) => {
  const visible = GROUPS
    .map((g) => ({ ...g, links: g.links.filter((l) => canViewAs(l.view, role)) }))
    .filter((g) => g.links.length > 0);

  const linkClass =
    'text-left text-sm text-slate-600 hover:text-[#7851A9] hover:underline ' +
    'focus:outline-none focus-visible:ring-2 focus-visible:ring-[#7851A9] focus-visible:ring-offset-2 rounded';

  return (
    <footer className="border-t border-[#CA9CE1]/20 mt-12 bg-white" aria-labelledby="site-footer-heading">
      <h2 id="site-footer-heading" className="sr-only">Good Circles site information</h2>

      <div className="max-w-7xl mx-auto px-4 py-12">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <p className="text-lg font-black italic uppercase tracking-tighter text-slate-800">Good Circles</p>
            <p className="mt-3 text-sm text-slate-600 leading-relaxed max-w-xs">
              A community marketplace where every purchase sends a share of the profit to a
              local nonprofit you choose. Built in Mississippi, starting in the Meridian corridor.
            </p>

            <h3 className="mt-6 text-[10px] font-black text-slate-500 uppercase tracking-widest">Contact</h3>
            <ul className="mt-2 space-y-1 text-sm">
              <li>
                <a className={linkClass} href="mailto:support@goodcircles.org">support@goodcircles.org</a>
                <span className="text-slate-500"> — anything at all</span>
              </li>
              <li>
                <a className={linkClass} href="mailto:payments@goodcircles.org">payments@goodcircles.org</a>
                <span className="text-slate-500"> — payouts and refunds</span>
              </li>
            </ul>
          </div>

          {visible.map((group) => (
            <nav key={group.heading} aria-label={group.heading}>
              <h3 className="text-[10px] font-black text-slate-500 uppercase tracking-widest">{group.heading}</h3>
              <ul className="mt-3 space-y-2">
                {group.links.map((l) => (
                  <li key={l.view}>
                    <button type="button" onClick={() => onNavigate(l.view)} className={linkClass}>
                      {l.label}
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <div className="mt-10 pt-6 border-t border-slate-100 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="text-xs text-slate-500 leading-relaxed">
            <p>© {new Date().getFullYear()} Good Circles L3C, LLC. All rights reserved.</p>
            <p className="mt-1">
              A low-profit limited liability company — organized so that community benefit, not
              shareholder return, is its stated purpose.
            </p>
          </div>

          <nav aria-label="Legal" className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-bold uppercase tracking-widest">
            {canViewAs('FAQ', role) && (
              <button type="button" onClick={() => onNavigate('FAQ')} className={linkClass}>Help &amp; FAQ</button>
            )}
            <button type="button" onClick={() => onShowLegal('terms')} className={linkClass}>Terms</button>
            <button type="button" onClick={() => onShowLegal('privacy')} className={linkClass}>Privacy</button>
            <button type="button" onClick={() => onShowLegal('cookies')} className={linkClass}>Cookies</button>
          </nav>
        </div>
      </div>
    </footer>
  );
};
