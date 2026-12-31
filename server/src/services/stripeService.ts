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

/**
 * How long a merchant's funds sit in their Stripe balance before being paid out.
 *
 * This is the single control that decides whether a refund can actually recover
 * the merchant's share. A transfer reversal is only possible while the
 * destination account still holds the money; Stripe's default is a daily
 * rolling payout, so by the time a return arrives the balance is typically
 * empty, the reversal fails, and the platform is out the merchant's entire net
 * -- $86.70 on a $93.00 order, against a $0.30 platform fee.
 *
 * Seven days is the deliberate middle. It covers the bulk of early returns and
 * fraud, while a crafter waiting two weeks for their first payment from a
 * platform that did not exist last month is a real cost to the trust this is
 * being built on. Raise it for a merchant who gives cause; do not raise it for
 * everyone by default.
 */
export const MERCHANT_PAYOUT_DELAY_DAYS = Number(process.env.MERCHANT_PAYOUT_DELAY_DAYS ?? 7);

/**
 * The API version used ONLY for Accounts v2 and Balance Settings.
 *
 * The client above pins 2025-01-27.acacia, and both of those calls are refused
 * on it: account creation rejects the v2 `configuration` shape, and Balance
 * Settings answers "To use `payments`, your API version must be on
 * 2025-08-27.preview or newer". Rather than move the global pin -- which would
 * silently change behaviour of every other v1 call in this service -- the two
 * calls that need a newer version ask for it per request. Everything else stays
 * exactly where it was.
 */
const ACCOUNTS_V2_API_VERSION = '2026-12-16.endive';

/**
 * Create the Stripe account a merchant or nonprofit is paid through.
 *
 * This uses Accounts v2. It is not a modernisation: Stripe REFUSES v1
 * `accounts.create` for this platform outright --
 *
 *   "Stripe no longer recommends Accounts v1 for new Connect integrations.
 *    Create connected accounts with POST /v2/core/accounts instead."
 *
 * -- and returns it as an error, not a warning. Pinning the API version does
 * not help; it was verified against 2025-01-27.acacia, the version this client
 * pins, and refused there too. The v1 call could therefore never have
 * succeeded, which is why both live and test mode held zero connected accounts:
 * not "nobody has onboarded yet" but "onboarding has never once worked".
 *
 * Capability requests are kept exactly as v1 asked for them. Strictly, a
 * connected account here only RECEIVES transfers -- charges are made on the
 * platform under separate charges and transfers -- so `card_payments` is not
 * needed and asking for it adds identity requirements a merchant must clear for
 * no functional gain. That is a product decision about onboarding burden, not
 * part of unbreaking this, so it is left alone and flagged.
 */
export const createConnectAccount = async (email: string, type: 'merchant' | 'nonprofit') => {
  // Stripe refuses the account outright when configuration.recipient is
  // supplied without a contact email, and the error it returns names the
  // request field rather than the cause. This was reached in production with
  // `undefined`, read from a JWT that never carried an email. Fail here, where
  // the message can say what is actually wrong.
  if (!email || !email.includes('@')) {
    throw new Error(
      `createConnectAccount requires a contact email for the ${type}; received ${JSON.stringify(email)}`,
    );
  }
  const stripe = getStripe();
  const account = await stripe.v2.core.accounts.create({
    contact_email: email,
    identity: { country: 'US' },
    dashboard: 'express',
    // The platform collects the fees and carries the losses. This is what makes
    // the platform, not the merchant, liable for a refund or chargeback -- and
    // is why the payout hold below has to exist at all.
    defaults: {
      responsibilities: { fees_collector: 'application', losses_collector: 'application' },
    },
    configuration: {
      merchant: { capabilities: { card_payments: { requested: true } } },
      recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
    },
    metadata: { type },
  } as any, { apiVersion: ACCOUNTS_V2_API_VERSION } as any);

  // v2 does not carry payout settings on the account, so they cannot be set in
  // the call above the way v1 did. They have to be applied separately, and
  // until they are the account sits on Stripe's defaults -- which for a
  // nonprofit means Stripe may debit their bank account. Do not skip this.
  await applyPayoutProtections(account.id, type);
  return account;
};

/**
 * Apply the payout hold and negative-balance settings to an account.
 *
 * Under Accounts v2 these live in Balance Settings, per connected account, not
 * in `settings.payouts` on the account object. Verified against Stripe: setting
 * `delay_days_override` on one account moved it to 7 while the platform's own
 * default stayed at 2, so holds really are per-merchant and the reservation of
 * rights in the terms describes something the system can actually do.
 *
 * Two defaults here are traps, both confirmed against a freshly created v2
 * account:
 *
 *   - `delay_days` defaults to 2, not to anything resembling a hold.
 *   - `debit_negative_balances` defaults to TRUE. Left alone, Stripe would be
 *     authorised to pull from a small charity's bank account to cover a
 *     negative balance. It is set to false for nonprofits deliberately and
 *     explicitly; that is a decision a person should make, not a default.
 *
 * Safe to call repeatedly. Note that delay_days counts BUSINESS days for US
 * accounts, so 7 here is nine to eleven calendar days.
 */
export const applyPayoutProtections = async (
  accountId: string,
  type: 'merchant' | 'nonprofit',
) => {
  const stripe = getStripe();
  const isMerchant = type === 'merchant';
  return (stripe as any).balanceSettings.update(
    {
      payments: {
        settlement_timing: isMerchant
          // Hold merchant funds long enough that a return can still be recovered.
          ? { delay_days_override: MERCHANT_PAYOUT_DELAY_DAYS }
          // A nonprofit's share is non-refundable by policy, so their transfers
          // are never reversed and there is nothing a delay would protect. An
          // empty override returns the account to Stripe's lowest permitted
          // value -- local nonprofits get their money as fast as Stripe allows.
          : { delay_days_override: '' },
        debit_negative_balances: isMerchant,
        payouts: { schedule: { interval: 'daily' } },
      },
    },
    { stripeAccount: accountId, apiVersion: ACCOUNTS_V2_API_VERSION },
  );
};

/**
 * What a connected account currently holds, in dollars, for the given currency.
 *
 * Stripe lists checking the balance before refunding among its own marketplace
 * best practices, and the reason is specific: the reversal that recovers the
 * merchant's share fails outright if the balance will not cover it. Knowing
 * that BEFORE the buyer's card is refunded is the difference between declining
 * to proceed and discovering the shortfall afterwards.
 */
export const connectedAccountAvailable = async (
  accountId: string,
  currency = 'usd',
): Promise<number> => {
  const stripe = getStripe();
  const balance = await stripe.balance.retrieve({ stripeAccount: accountId });
  const entry = balance.available.find(b => b.currency === currency.toLowerCase());
  return (entry?.amount ?? 0) / 100;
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
  /** What the shopper sees on Stripe's payment page. */
  description?: string;
  merchantAccountId: string;
  nonprofitAccountId: string;
  metadata: any;
  successUrl: string;
  cancelUrl: string;
  /** Close the payment page after this long. Stripe's minimum is 30. Omitted means Stripe's 24 hours. */
  expiresInMinutes?: number;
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
            name: params.description?.trim().slice(0, 250) || 'Good Circles Transaction',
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
    ...(params.expiresInMinutes
      ? { expires_at: Math.floor(Date.now() / 1000) + params.expiresInMinutes * 60 }
      : {}),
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

/**
 * Why a connected-account lookup failed, which decides what we can tell the
 * person to do about it.
 *
 * UNUSABLE  the id cannot be used with this platform's current keys -- the
 *           account does not exist in this mode (a test-mode id read with a
 *           live key is the common one), or it is not ours. Permanent. The only
 *           way forward is connecting again.
 * UNREACHABLE  Stripe could not be asked. Transient; refreshing may fix it.
 *
 * Telling these apart is the whole point. Reporting "could not reach Stripe,
 * please refresh shortly" for a dead id leaves someone refreshing a page that
 * will never come good, with no hint that the fix is to reconnect.
 */
export type AccountLookupFailure = 'UNUSABLE' | 'UNREACHABLE';

export const classifyAccountLookupError = (err: any): AccountLookupFailure => {
  const code = err?.code ?? err?.raw?.code;
  const status = err?.statusCode ?? err?.status ?? err?.raw?.statusCode;
  const message = String(err?.message ?? '');

  // Stripe answers resource_missing for an id that does not exist under these
  // keys, and permission_error for one that exists but is not ours. Neither is
  // recoverable by waiting.
  if (code === 'resource_missing' || code === 'account_invalid' || code === 'permission_error') {
    return 'UNUSABLE';
  }
  if (status === 404 || status === 403) return 'UNUSABLE';
  if (/no such account/i.test(message)) return 'UNUSABLE';
  return 'UNREACHABLE';
};

/**
 * Whether a stored account id is still usable, for the reconnect flow.
 *
 * Deliberately asks Stripe rather than trusting the column: clearing an id that
 * still points at a working account would orphan it, and any balance on it with
 * it. Reconnect is only ever offered on the strength of this answer.
 */
export const inspectStoredAccount = async (
  accountId: string,
): Promise<{ usable: boolean; failure: AccountLookupFailure | null; detail?: string }> => {
  try {
    await getStripe().accounts.retrieve(accountId);
    return { usable: true, failure: null };
  } catch (err: any) {
    const failure = classifyAccountLookupError(err);
    return { usable: false, failure, detail: err?.message ?? String(err) };
  }
};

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
