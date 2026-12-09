import Stripe from 'stripe';

let stripeClient: Stripe | null = null;

export const getStripe = (): Stripe => {
  if (!stripeClient) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) {
      throw new Error('STRIPE_SECRET_KEY environment variable is required');
    }
    stripeClient = new Stripe(key, {
      apiVersion: '2025-01-27.acacia' as any,
    });
  }
  return stripeClient;
};

export const createConnectAccount = async (email: string, type: 'merchant' | 'nonprofit') => {
  const stripe = getStripe();
  const account = await stripe.accounts.create({
    type: 'express',
    email,
    capabilities: {
      card_payments: { requested: true },
      transfers: { requested: true },
    },
    metadata: { type },
  });
  return account;
};

export const createAccountLink = async (accountId: string, returnUrl: string, refreshUrl: string) => {
  const stripe = getStripe();
  const accountLink = await stripe.accountLinks.create({
    account: accountId,
    refresh_url: refreshUrl,
    return_url: returnUrl,
    type: 'account_onboarding',
  });
  return accountLink;
};

export const createCheckoutSession = async (params: {
  amount: number;
  currency: string;
  merchantAccountId: string;
  nonprofitAccountId: string;
  metadata: any;
  successUrl: string;
  cancelUrl: string;
}) => {
  const stripe = getStripe();

  // NOTE: the destination split (merchant/nonprofit/platform) is computed authoritatively
  // in transactionService.calculateDistribution and recorded on the ledger. This Checkout
  // session charges the full neighbor amount with a transfer_group; Connect destination
  // transfers are wired at the disbursement (Stripe Connect) phase. Do NOT re-derive the
  // split here. (Removed the dead legacy 79/10/11 computation that contradicted the ledger.)
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    line_items: [
      {
        price_data: {
          currency: params.currency,
          product_data: {
            name: 'Good Circles Transaction',
          },
          unit_amount: params.amount,
        },
        quantity: 1,
      },
    ],
    payment_intent_data: {
      transfer_group: params.metadata.transactionId,
    },
    metadata: params.metadata,
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
  });

  return session;
};

/**
 * Stripe Connect account readiness.
 *
 * Checkout used to require only that `stripeAccountId` was non-null. An id is
 * created the moment onboarding STARTS, so a merchant who opened the Stripe
 * form and abandoned it still had an id and still passed. The charge would
 * succeed, the money would land on the platform account, and the transfer to
 * that merchant would then fail -- leaving funds sitting in the platform
 * balance with a COMPLETED ledger row claiming they had been distributed.
 *
 * Under separate charges and transfers the connected account is a RECIPIENT,
 * not a charger: the charge is on the platform. So the capabilities that
 * matter are the ones needed to receive funds and get them out of Stripe.
 * `charges_enabled` is deliberately NOT required -- it governs an account
 * charging its own customers, which these accounts never do, and requiring it
 * would refuse accounts that are perfectly able to be paid.
 */
export type AccountReadiness = {
  ready: boolean;
  accountId: string;
  detailsSubmitted: boolean;
  payoutsEnabled: boolean;
  transfersCapability: string | null;
  /** Stripe's own list of what the account still owes. Admin-facing only. */
  currentlyDue: string[];
  /** Short reason, for logs and admin surfaces. Null when ready. */
  reason: string | null;
};

const READINESS_CACHE_MS = 60_000;
const readinessCache = new Map<string, { at: number; value: AccountReadiness }>();

/**
 * Look up whether a connected account can actually be paid.
 *
 * Positive results are cached for 60s to keep two extra API calls off the
 * checkout path. Negative results are NEVER cached, so a merchant who has just
 * finished onboarding is not locked out for a further minute.
 */
export const getAccountReadiness = async (accountId: string): Promise<AccountReadiness> => {
  const cached = readinessCache.get(accountId);
  if (cached && Date.now() - cached.at < READINESS_CACHE_MS) {
    return cached.value;
  }

  const stripe = getStripe();
  const account = await stripe.accounts.retrieve(accountId);

  const detailsSubmitted = account.details_submitted === true;
  const payoutsEnabled = account.payouts_enabled === true;
  const transfersCapability = account.capabilities?.transfers ?? null;
  const currentlyDue = account.requirements?.currently_due ?? [];

  let reason: string | null = null;
  if (!detailsSubmitted) reason = 'Stripe onboarding has not been completed (details_submitted=false)';
  else if (transfersCapability !== 'active') reason = `transfers capability is "${transfersCapability ?? 'missing'}", not "active"`;
  else if (!payoutsEnabled) reason = 'payouts are not enabled on the account';

  const value: AccountReadiness = {
    ready: reason === null,
    accountId,
    detailsSubmitted,
    payoutsEnabled,
    transfersCapability,
    currentlyDue,
    reason,
  };

  if (value.ready) readinessCache.set(accountId, { at: Date.now(), value });
  else readinessCache.delete(accountId);

  return value;
};

/**
 * Fail-closed readiness assertion for the money path.
 *
 * If Stripe itself cannot be reached we REFUSE rather than proceed. Letting a
 * charge through unverified risks taking the customer's money for a payee who
 * cannot receive it, which is materially worse than a declined checkout.
 */
export const assertAccountReady = async (
  accountId: string,
  role: 'merchant' | 'nonprofit'
): Promise<AccountReadiness> => {
  let readiness: AccountReadiness;
  try {
    readiness = await getAccountReadiness(accountId);
  } catch (err: any) {
    const error: any = new Error(
      `Could not verify the ${role}'s payment account with Stripe, so this checkout was refused. Please try again shortly.`
    );
    error.statusCode = 503;
    error.stripeReadinessRole = role;
    error.stripeReadinessAccountId = accountId;
    error.cause = err;
    throw error;
  }

  if (!readiness.ready) {
    const error: any = new Error(
      role === 'merchant'
        ? 'This merchant has not finished setting up payments yet, so their items cannot be purchased.'
        : 'The nonprofit you have chosen has not finished setting up payments yet. Please choose another, or try again once they are set up.'
    );
    error.statusCode = 400;
    error.stripeReadinessRole = role;
    error.stripeReadinessAccountId = accountId;
    error.stripeReadinessReason = readiness.reason;
    error.stripeReadinessCurrentlyDue = readiness.currentlyDue;
    throw error;
  }

  return readiness;
};

/** Test seam: drop cached readiness. */
export const __clearAccountReadinessCache = () => readinessCache.clear();
