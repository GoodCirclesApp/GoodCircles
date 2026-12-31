import { describe, it, expect } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { MERCHANT_AGREEMENT as A } from '../../../utils/agreement';
import { REFUND_WINDOW_DAYS } from '../services/refundService';

/**
 * Merchants once ticked "I have read and agree" to a document that did not
 * exist. It has to exist, be downloadable where everyone signs up, carry the
 * version we record, and say what the app does.
 */
const read = (p: string) => readFileSync(p, 'utf8');
const page = read(`public${A.page}`);

describe('the Merchant Services Agreement', () => {
  it('exists as a page and a PDF, under the version recorded at sign-up', () => {
    expect(page).toContain(`Version ${A.version}`);
    expect(statSync(`public${A.pdf}`).size).toBeGreaterThan(20_000);
    expect(readFileSync(`public${A.pdf}`).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('is built from the current text', () => {
    const plain = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/[\\*#|\-\s]+/g, '');
    const body = plain(page.slice(page.indexOf('<main>'), page.indexOf('</main>')));
    expect(body).toBe(plain(read('legal/merchant-services-agreement.md')));
  });

  it('is offered on the sign-up form to everyone, and where a merchant agrees', () => {
    for (const f of ['components/SignupFlow.tsx', 'components/MerchantOnboarding.tsx']) {
      expect(read(f)).toContain('MERCHANT_AGREEMENT.pdf} download');
      expect(read(f)).toContain('MERCHANT_AGREEMENT.page');
    }
  });

  it('states the same refund window the app enforces', () => {
    expect(page).toContain(`within ${REFUND_WINDOW_DAYS} days of the sale`);
  });

  it('nowhere promises a fixed payday or calls the nonprofit share a donation the merchant can deduct', () => {
    for (const f of ['legal/merchant-services-agreement.md', 'public/guides/merchant-guide.html', 'public/guides/nonprofit-guide.html', 'components/MerchantLandingPage.tsx', 'components/MerchantFinancials.tsx', 'components/MerchantDashboard.tsx']) {
      const t = read(f).replace(/<[^>]+>/g, '');
      expect(t, f).not.toMatch(/on Mondays|every\s+Monday|week behind|every\s+7\s+days|14\s+days\s+after\s+your\s+first/i);
      expect(t, f).not.toMatch(/Charitable contribution deduction|Donations[^\n]*Tax deductible/i);
    }
  });
});
