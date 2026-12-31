import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { CASH_PAYMENTS_LOCKED, CASH_LOCKED_MESSAGE } from '../../../constants';
import { QrCheckoutService } from '../services/qrCheckoutService';
import { normalizePaymentMethod } from '../lib/paymentMethod';
import { processQrCheckout } from '../controllers/merchantController';
import { generateQrToken } from '../controllers/neighborController';

const mkRes = () => ({ statusCode: 200, payload: null as any, status(c: number) { this.statusCode = c; return this; }, json(p: any) { this.payload = p; return this; } }) as any;

/**
 * If this file fails because someone opened the lock: that is its job. See the
 * unlock checklist ("Cash payments: lock and unlock plan") before changing it.
 */
describe('cash is locked', () => {
  it('is locked, and says why without naming a date', () => {
    expect(CASH_PAYMENTS_LOCKED).toBe(true);
    expect(CASH_LOCKED_MESSAGE).toMatch(/in development.*compliance review.*later date/i);
    expect(CASH_LOCKED_MESSAGE).not.toMatch(/\d/);
  });

  it('issues no code and accepts none', async () => {
    await expect(QrCheckoutService.generateToken('u1')).rejects.toMatchObject({ code: 'CASH_LOCKED' });
    await expect(QrCheckoutService.consumeToken('anything')).rejects.toMatchObject({ code: 'CASH_LOCKED' });
  });

  it('refuses a direct request for a code, a scan or a cash order', async () => {
    const user = { id: 'u1', role: 'MERCHANT', email: 'x@y.co' };
    const a = mkRes(); await generateQrToken({ user } as any, a);
    const b = mkRes(); await processQrCheckout({ user, body: { qrToken: 't', productServiceId: 'p' } } as any, b);
    for (const r of [a, b]) {
      expect(r.statusCode).toBe(503);
      expect(r.payload.error).toContain(CASH_LOCKED_MESSAGE);
    }
    for (const m of ['CASH', 'cash', 'QR']) expect(() => normalizePaymentMethod(m)).toThrow(CASH_LOCKED_MESSAGE);
    expect(normalizePaymentMethod('CARD')).toBe('STRIPE');
  });

  it('no page or guide promises cash or QR payment today', () => {
    const files = ['constants.ts', 'components/MerchantLandingPage.tsx', 'components/MerchantWelcomeKit.tsx', 'components/CartDrawer.tsx', 'walkthroughs/neighbor-guide.md', 'public/guides/neighbor-guide.html'];
    for (const f of files) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/paying by cash|pay by cash|In-Person QR Pay|scan to pay\.|cash saves you|Surcharge"/i);
    }
  });
});
