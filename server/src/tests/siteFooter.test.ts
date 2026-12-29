import { describe, it, expect } from 'vitest';
import { VIEW_ROLES, canViewAs } from '../../../viewAccess';

/**
 * The footer's two promises, asserted rather than trusted.
 *
 * A footer is the one part of a site nobody reviews again, so the failure mode
 * is quiet: a link to a screen that was renamed, or one offered to someone who
 * cannot open it. Either reads as neglect on a platform asking people for bank
 * details.
 */

// Kept in step with components/SiteFooter.tsx by the first test below.
const FOOTER_VIEWS = [
  'MAIN', 'NONPROFIT_SELECTION', 'ORDER_HISTORY', 'CREDITS',
  'IMPACT', 'IMPACT_MAP', 'PUBLIC_LEDGER', 'GOVERNANCE',
  'COMMUNITY_NEEDS', 'COMMUNITY_INITIATIVES', 'LEADERBOARD',
  'MERCHANT_PORTAL', 'CATALOG_UPLOAD', 'MERCHANT_INCENTIVES', 'TAX_CENTER',
  'NONPROFIT_PORTAL', 'REFERRALS',
  'FAQ',
] as const;

describe('every footer link goes somewhere real', () => {
  it('names only views the router knows about', () => {
    const unknown = FOOTER_VIEWS.filter((v) => !(v in VIEW_ROLES));
    expect(unknown).toEqual([]);
  });

  it('matches the component, so a renamed view cannot rot unnoticed', async () => {
    const fs = await import('node:fs/promises');
    const src = await fs.readFile(new URL('../../../components/SiteFooter.tsx', import.meta.url), 'utf8');
    for (const v of FOOTER_VIEWS) {
      expect(src, `${v} is listed in the test but missing from the footer`).toContain(`'${v}'`);
    }
  });
});

describe('nobody is shown a link they cannot open', () => {
  it('offers a neighbour nothing from the merchant or nonprofit sections', () => {
    const offered = FOOTER_VIEWS.filter((v) => canViewAs(v as any, 'NEIGHBOR'));
    expect(offered).not.toContain('MERCHANT_PORTAL');
    expect(offered).not.toContain('NONPROFIT_PORTAL');
    expect(offered).not.toContain('CATALOG_UPLOAD');
    expect(offered).not.toContain('TAX_CENTER');
  });

  it('still offers a neighbour the public ones', () => {
    for (const v of ['MAIN', 'IMPACT', 'PUBLIC_LEDGER', 'GOVERNANCE', 'FAQ'] as const) {
      expect(canViewAs(v as any, 'NEIGHBOR'), v).toBe(true);
    }
  });

  it('offers a merchant their own screens', () => {
    for (const v of ['MERCHANT_PORTAL', 'CATALOG_UPLOAD', 'TAX_CENTER'] as const) {
      expect(canViewAs(v as any, 'MERCHANT'), v).toBe(true);
    }
    expect(canViewAs('NONPROFIT_PORTAL' as any, 'MERCHANT')).toBe(false);
  });

  it('never routes anyone to an admin screen from the footer', () => {
    for (const role of ['NEIGHBOR', 'MERCHANT', 'NONPROFIT', 'CDFI'] as const) {
      const offered = FOOTER_VIEWS.filter((v) => canViewAs(v as any, role));
      for (const v of offered) expect(v.startsWith('ADMIN')).toBe(false);
    }
  });

  it('shows a signed-out visitor only public links', () => {
    const offered = FOOTER_VIEWS.filter((v) => canViewAs(v as any, null));
    expect(offered).not.toContain('MERCHANT_PORTAL');
    expect(offered).not.toContain('NONPROFIT_PORTAL');
  });
});

/**
 * Social links. The rule is the same as for every other link here: it goes to a
 * real place, supplied by the owner, or it does not appear.
 */
describe('social links', () => {
  it('points only at the accounts Good Circles actually has', async () => {
    const fs = await import('node:fs/promises');
    const src = await fs.readFile(new URL('../../../components/SiteFooter.tsx', import.meta.url), 'utf8');
    expect(src).toContain('https://www.facebook.com/goodcirclesorg');
    expect(src).toContain('https://www.instagram.com/goodcirclesorg/');
    // No placeholders for accounts that do not exist.
    for (const absent of ['twitter.com', 'x.com', 'linkedin.com', 'tiktok.com', 'youtube.com', '#']) {
      expect(src.includes(`href="${absent}`)).toBe(false);
    }
  });

  it('gives every icon-only link its own accessible name', async () => {
    const fs = await import('node:fs/promises');
    const src = await fs.readFile(new URL('../../../components/SiteFooter.tsx', import.meta.url), 'utf8');
    expect(src).toContain('aria-label={label}');
    expect(src).toContain('aria-hidden="true"');
  });

  it('does not let a new tab reach back into the app', async () => {
    const fs = await import('node:fs/promises');
    const src = await fs.readFile(new URL('../../../components/SiteFooter.tsx', import.meta.url), 'utf8');
    expect(src).toContain('rel="noreferrer noopener"');
  });
});
