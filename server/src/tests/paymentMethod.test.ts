import { describe, it, expect } from 'vitest';
import { Decimal } from '@prisma/client/runtime/library';
import { normalizePaymentMethod, settlesImmediately } from '../lib/paymentMethod';

/**
 * The bug: the frontend sent 'CARD'; only 'BALANCE' was remapped; and
 * TransactionService branched on 'INTERNAL'/'STRIPE'. 'CARD' matched neither,
 * so no payment was attempted -- yet the row was written COMPLETED. The goods
 * went out free and the revenue was booked.
 *
 * The invariant these tests protect: an unrecognised payment method must never
 * resolve to something that looks settled. It must throw.
 */

describe('normalizePaymentMethod', () => {
  it("maps the frontend's CARD to STRIPE — the case that was silently free", () => {
    expect(normalizePaymentMethod('CARD')).toBe('STRIPE');
  });

  it("maps the frontend's BALANCE to INTERNAL", () => {
    expect(normalizePaymentMethod('BALANCE')).toBe('INTERNAL');
  });

  it('accepts the canonical names', () => {
    expect(normalizePaymentMethod('STRIPE')).toBe('STRIPE');
    expect(normalizePaymentMethod('INTERNAL')).toBe('INTERNAL');
    expect(normalizePaymentMethod('WALLET')).toBe('INTERNAL');
  });

  it('is case and whitespace insensitive', () => {
    expect(normalizePaymentMethod(' card ')).toBe('STRIPE');
    expect(normalizePaymentMethod('Balance')).toBe('INTERNAL');
  });

  it('REFUSES an unrecognised method rather than falling through', () => {
    const err = (() => { try { normalizePaymentMethod('VENMO'); } catch (e) { return e as any; } })();
    expect(err).toBeDefined();
    expect(err.statusCode).toBe(400);
    expect(err.unrecognisedPaymentMethod).toBe('VENMO');
  });

  it('refuses CASH for an online checkout, explicitly', () => {
    const err = (() => { try { normalizePaymentMethod('CASH'); } catch (e) { return e as any; } })();
    expect(err.statusCode).toBe(400);
    expect(err.message).toMatch(/in person/i);
  });

  it('refuses QR while in-person settlement is not live', () => {
    const err = (() => { try { normalizePaymentMethod('QR'); } catch (e) { return e as any; } })();
    expect(err.statusCode).toBe(400);
    expect(err.message).toMatch(/not available yet/i);
  });

  it('refuses empty, missing and non-string input', () => {
    for (const bad of ['', '   ', undefined, null, 42, {}]) {
      expect(() => normalizePaymentMethod(bad as any)).toThrow();
    }
  });

  it('never returns a value outside the two settlement methods', () => {
    for (const ok of ['CARD', 'STRIPE', 'BALANCE', 'INTERNAL', 'WALLET']) {
      expect(['INTERNAL', 'STRIPE']).toContain(normalizePaymentMethod(ok));
    }
  });
});

describe('settlesImmediately', () => {
  it('treats a wallet payment as settled', () => {
    expect(settlesImmediately('INTERNAL', new Decimal(25))).toBe(true);
  });

  it('treats a card payment as NOT settled — it is deferred to the webhook', () => {
    // This is what makes the row PENDING instead of COMPLETED.
    expect(settlesImmediately('STRIPE', new Decimal(25))).toBe(false);
  });

  it('treats a fully-credit-covered card order as settled', () => {
    // Nothing left to charge, so there is no payment to wait for.
    expect(settlesImmediately('STRIPE', new Decimal(0))).toBe(true);
  });

  it('does not treat a one-cent card order as settled', () => {
    expect(settlesImmediately('STRIPE', new Decimal(0.01))).toBe(false);
  });
});
