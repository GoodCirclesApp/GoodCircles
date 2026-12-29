import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Reconnecting to Stripe.
 *
 * A stale account id used to be unrecoverable from the UI: onboarding only runs
 * when the column is empty, so anyone holding an id Stripe would not accept was
 * stuck, and it took a database migration to free them.
 *
 * The danger in the fix is the opposite one. Clearing an id that still points
 * at a live account orphans it, and any balance on it. So the tests that matter
 * most here are the ones where reconnect must REFUSE.
 */

let record: any = null;
/** What Stripe says about the stored id. The controller's branch under test. */
let inspection: any = { usable: true, failure: null };
let updated: any = null;

const err = (over: Record<string, any>) => Object.assign(new Error(over.message ?? 'boom'), over);

vi.mock('../lib/prisma', () => ({
  prisma: {
    merchant: {
      findUnique: async () => record,
      update: async ({ data }: any) => { updated = data; return { ...record, ...data }; },
    },
  },
}));
// inspectStoredAccount is mocked rather than getStripe: it calls the module's
// own getStripe binding, which an exported-symbol mock does not reach, so
// mocking the key would silently leave the real one in place and send every
// case down the "Stripe unreachable" branch. classifyAccountLookupError stays
// real -- it is the thing being asserted in the first block.
vi.mock('../services/stripeService', async () => {
  const actual: any = await vi.importActual('../services/stripeService');
  return {
    ...actual,
    inspectStoredAccount: async () => inspection,
    getAccountReadiness: async () => { throw new Error('not used here'); },
  };
});
vi.mock('../utils/logger', () => ({ logger: { info: () => {}, warn: () => {}, error: () => {} } }));

const { reconnectStripe } = await import('../controllers/merchantController');
const { classifyAccountLookupError } = await import('../services/stripeService');

const run = async () => {
  const res: any = { statusCode: 200, body: null };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: any) => { res.body = b; return res; };
  await reconnectStripe({ user: { id: 'u1' } } as any, res);
  return res;
};

beforeEach(() => {
  updated = null;
  record = { id: 'm1', userId: 'u1', stripeAccountId: 'acct_stale' };
  inspection = { usable: true, failure: null };
});

describe('telling a dead id from an unreachable Stripe', () => {
  it('calls a missing account unusable', () => {
    expect(classifyAccountLookupError(err({ code: 'resource_missing' }))).toBe('UNUSABLE');
  });
  it('calls an account that is not ours unusable', () => {
    expect(classifyAccountLookupError(err({ code: 'permission_error' }))).toBe('UNUSABLE');
  });
  it('reads a 404 as unusable even without a code', () => {
    expect(classifyAccountLookupError(err({ statusCode: 404 }))).toBe('UNUSABLE');
  });
  it('reads Stripe\u2019s own wording as unusable', () => {
    expect(classifyAccountLookupError(err({ message: 'No such account: acct_x' }))).toBe('UNUSABLE');
  });
  it('treats anything else as merely unreachable', () => {
    expect(classifyAccountLookupError(err({ code: 'api_connection_error' }))).toBe('UNREACHABLE');
    expect(classifyAccountLookupError(err({ statusCode: 500 }))).toBe('UNREACHABLE');
  });
});

describe('refusing to disconnect', () => {
  it('will not clear an account that still works', async () => {
    const res = await run();
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ACCOUNT_STILL_USABLE');
    expect(updated).toBeNull();
  });

  it('says why, in terms of the money at stake', async () => {
    const res = await run();
    expect(res.body.error).toMatch(/strand any money/i);
  });

  it('changes nothing when Stripe cannot be reached', async () => {
    inspection = { usable: false, failure: 'UNREACHABLE', detail: 'connection error' };
    const res = await run();
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('STRIPE_UNREACHABLE');
    expect(updated).toBeNull();
  });

  it('does not invent work when there is no id to clear', async () => {
    record = { id: 'm1', userId: 'u1', stripeAccountId: null };
    const res = await run();
    expect(res.body).toMatchObject({ cleared: false, readyToConnect: true });
    expect(updated).toBeNull();
  });
});

describe('clearing a dead id', () => {
  beforeEach(() => {
    inspection = { usable: false, failure: 'UNUSABLE', detail: 'No such account' };
  });

  it('empties the column so onboarding can run again', async () => {
    const res = await run();
    expect(res.statusCode).toBe(200);
    expect(updated).toEqual({ stripeAccountId: null });
    expect(res.body).toMatchObject({ cleared: true, readyToConnect: true });
  });

  it('tells the person plainly what happened', async () => {
    const res = await run();
    expect(res.body.reason).toMatch(/set it up again/i);
  });

  it('clears a test-mode id being read with live keys', async () => {
    // The exact case the migration had to repair by hand.
    record = { id: 'm1', userId: 'u1', stripeAccountId: 'acct_1UrTv1KDU2AVIFDV' };
    const res = await run();
    expect(updated).toEqual({ stripeAccountId: null });
    expect(res.body.cleared).toBe(true);
  });
});
