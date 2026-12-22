/**
 * One place that decides what a payment method means.
 *
 * The bug this exists to prevent, found on the live path:
 *
 *   The frontend sends paymentMethod: 'CARD'. marketplaceController mapped only
 *   'BALANCE' -> 'INTERNAL' and passed everything else through untouched.
 *   transactionService then branches on 'INTERNAL' and 'STRIPE' -- so 'CARD'
 *   matched NEITHER. No payment was attempted, no Stripe session was created,
 *   and because the row was written status: 'COMPLETED' regardless, the
 *   transaction was recorded as paid. The merchant got an order email, the
 *   neighbor got a receipt, the nonprofit share was counted as earned, and no
 *   money was ever collected. Card checkout gave the goods away and booked the
 *   revenue.
 *
 * `paymentMethod` is a plain string on the Prisma model with no enum backing
 * it, so nothing failed loudly. The lesson is not "add the missing branch" --
 * it is that an unrecognised payment method must never fall through to a path
 * that treats the sale as settled. Here, unknown is an error.
 */

/**
 * How the money actually moves. There used to be a second way: INTERNAL, which
 * moved a balance the platform held on the member's behalf. Holding a member
 * balance and letting them spend or cash it out is stored value, and stored
 * value is what money-transmitter licensing governs. Good Circles is a
 * marketplace and is not going to need that licence, so the custodial wallet
 * was removed on 22 December 2026 and card is the only way a sale settles.
 *
 * BALANCE, WALLET and INTERNAL are refused by name rather than dropped from the
 * table, so an old client or a stale bookmark gets a clear 400 instead of
 * "Unrecognised payment method" -- and never a silent fall-through, which is
 * the mistake the rest of this file exists to prevent.
 */
export type SettlementMethod = 'STRIPE';

const ALIASES: Record<string, SettlementMethod> = {
  STRIPE: 'STRIPE',
  CARD: 'STRIPE',
};

/**
 * Methods that are real but cannot be collected through an online checkout.
 * Refused explicitly rather than silently, which is how CARD became free.
 */
const NOT_COLLECTIBLE_ONLINE: Record<string, string> = {
  CASH: 'Cash is collected in person, so it cannot be used for an online checkout.',
  QR: 'In-person QR payment is not available yet; it settles through Stripe Connect once that is live.',
  BALANCE: 'Paying from a Good Circles balance is no longer available. Please pay by card.',
  WALLET: 'Paying from a Good Circles balance is no longer available. Please pay by card.',
  INTERNAL: 'Paying from a Good Circles balance is no longer available. Please pay by card.',
};

export function normalizePaymentMethod(raw: unknown): SettlementMethod {
  const key = typeof raw === 'string' ? raw.trim().toUpperCase() : '';

  if (!key) {
    const err: any = new Error('A payment method is required.');
    err.statusCode = 400;
    throw err;
  }

  const unsupported = NOT_COLLECTIBLE_ONLINE[key];
  if (unsupported) {
    const err: any = new Error(unsupported);
    err.statusCode = 400;
    throw err;
  }

  const method = ALIASES[key];
  if (!method) {
    const err: any = new Error(`Unrecognised payment method "${key}".`);
    err.statusCode = 400;
    err.unrecognisedPaymentMethod = key;
    throw err;
  }

  return method;
}

/**
 * Whether the sale is settled by the time the row is written.
 *
 * Only one case remains: nothing is owed, which is settled by definition. A
 * card sale is DEFERRED -- the neighbor has not paid until
 * `checkout.session.completed` arrives, so the row must be PENDING and no
 * receipt, merchant notification or credit redemption may fire until the
 * webhook promotes it.
 */
export function settlesImmediately(_method: SettlementMethod, amountDue: { equals(n: number): boolean }): boolean {
  return amountDue.equals(0);
}
