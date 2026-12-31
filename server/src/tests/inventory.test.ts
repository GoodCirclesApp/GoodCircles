import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { csvCell, guessColumns, parseCsv, readCount } from '../../../utils/csv';

/**
 * Stock that cannot oversell, against a real Postgres with Stripe mocked.
 *
 * The mock keeps each payment page's state, because the rule under test is that
 * units come back only once Stripe says the page is closed.
 */
const pages = new Map<string, 'open' | 'complete' | 'expired'>();
let n = 0;
let stripeDown = false;
let created: any[] = [];
vi.mock('stripe', () => ({
  default: class {
    checkout = {
      sessions: {
        create: async (a: any) => {
          if (stripeDown) throw new Error('stripe down');
          const id = `cs_inv_${process.pid}_${++n}`; pages.set(id, 'open'); created.push(a); return { id, url: `https://pay.test/${id}` };
        },
        expire: async (id: string) => {
          if (stripeDown) throw new Error('stripe down');
          if (pages.get(id) !== 'open') throw new Error('not open');
          pages.set(id, 'expired'); return { id, status: 'expired' };
        },
        retrieve: async (id: string) => { if (stripeDown) throw new Error('stripe down'); return { id, status: pages.get(id) }; },
      },
    };
    accounts = { retrieve: async (id: string) => ({ id, details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' }, requirements: { currently_due: [] } }) };
  },
}));

let prisma: any, checkout: any, release: any, search: any, detail: any, ctl: any, inv: any, createListing: any, updateListing: any;
const u = `inv-${Date.now()}`;
const id: Record<string, string> = {};
let shoppers: string[] = [];
const mkRes = () => {
  const r: any = { statusCode: 200, body: null, headersSent: false, locals: {}, status(c: number) { r.statusCode = c; return r; }, json(b: any) { r.body = b; r.headersSent = true; return r; } };
  return r;
};
const call = async (h: any, req: any, locals = {}) => { const res = mkRes(); Object.assign(res.locals, locals); await h({ params: {}, query: {}, body: {}, headers: {}, ...req }, res); return res; };

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_inv'; process.env.APP_URL = 'https://app.example.org';
  ({ prisma } = await import('../lib/prisma'));
  ({ checkout, releaseMyCheckout: release, searchMarketplace: search, getListingDetail: detail } = await import('../controllers/marketplaceController'));
  ({ createListing, updateListing } = await import('../controllers/merchantController'));
  ctl = await import('../controllers/inventoryController'); inv = await import('../services/inventoryService');
  const user = (k: string, role: string, extra = {}) => prisma.user.create({ data: { email: `${u}-${k}@test.local`, passwordHash: 'x', role, updatedAt: new Date(), ...extra } });
  const np = await prisma.nonprofit.create({ data: { userId: (await user('np', 'NONPROFIT')).id, orgName: 'Inv Cause', ein: `02-${String(Date.now()).slice(-7)}`, isVerified: true, stripeAccountId: `acct_np_${u}` } });
  for (const k of ['a', 'b']) {
    const mu = await user(k, 'MERCHANT');
    id[`${k}User`] = mu.id;
    id[k] = (await prisma.merchant.create({ data: { userId: mu.id, businessName: `Inv ${k}`, businessType: 'FARM', physicalCity: 'Meridian', isVerified: true, stripeAccountId: `acct_${k}_${u}` } })).id;
  }
  shoppers = (await Promise.all(Array.from({ length: 20 }, (_, i) => user(`s${i}`, 'NEIGHBOR', { electedNonprofitId: np.id })))).map((x: any) => x.id);
});

let p: any;
const item = (stock: number | null, extra = {}) => prisma.productService.create({ data: { merchantId: id.a, name: `Item ${++n}`, price: 10, cogs: 4, type: 'PRODUCT', category: 'PRODUCE', ...(stock === null ? {} : { trackStock: true, stockQuantity: stock }), ...extra } });
const left = async (x = p) => (await prisma.productService.findUnique({ where: { id: x.id } })).stockQuantity;
const buy = (who: number, quantity = 1, x = p) => call(checkout, { user: { id: shoppers[who], role: 'NEIGHBOR' }, body: { paymentMethod: 'CARD', items: [{ merchantId: x.merchantId, productServiceId: x.id, quantity }] } });
const sale = (r: any) => prisma.transaction.findUnique({ where: { id: r.body.orders[0].id } });
const pay = async (r: any, at = new Date()) => { const t = await sale(r); pages.set(t.stripeCheckoutSessionId, 'complete'); return prisma.transaction.update({ where: { id: t.id }, data: { status: 'COMPLETED', completedAt: at } }); };
beforeEach(() => { stripeDown = false; created = []; });

describe('the last ones', () => {
  it('sells 3 of 3 when 20 shoppers try at the same moment', async () => {
    p = await item(3);
    const results = await Promise.all(shoppers.map((_, i) => buy(i)));
    expect(results.filter(r => r.statusCode === 201)).toHaveLength(3);
    const refused = results.filter(r => r.statusCode === 409);
    expect(refused).toHaveLength(17);
    expect(refused[0].body.error).toMatch(/sold out.*not been charged/);
    expect(await left()).toBe(0);
    expect(created).toHaveLength(3);
  }, 60_000);

  it('never splits an order: 3 of 2 is refused whole and takes nothing', async () => {
    p = await item(2);
    const r = await buy(0, 3);
    expect(r.statusCode).toBe(409);
    expect(r.body.error).toMatch(/Only 2 of/);
    expect(await left()).toBe(2);
    expect(await prisma.transaction.count({ where: { productServiceId: p.id } })).toBe(0);
  });

  it('the database itself refuses a count below zero', async () => {
    p = await item(1);
    await expect(prisma.productService.update({ where: { id: p.id }, data: { stockQuantity: -1 } })).rejects.toThrow();
  });

  it('leaves items nobody counts, and services, without a limit', async () => {
    p = await item(null);
    expect((await buy(0, 50)).statusCode).toBe(201);
    expect(created[0].expires_at).toBeUndefined();
    p = await item(0, { type: 'SERVICE' });
    expect((await buy(1)).statusCode).toBe(201);
  });
});

describe('when nobody pays', () => {
  it('closes the payment page after 31 minutes, not a day', async () => {
    p = await item(5); await buy(0, 2);
    const minutes = (created[0].expires_at * 1000 - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(30); expect(minutes).toBeLessThan(32);
  });

  it('puts units back once when the shopper backs out, however often they press', async () => {
    p = await item(4);
    const r = await buy(0, 3); expect(await left()).toBe(1);
    const t = await sale(r);
    const go = () => call(release, { user: { id: shoppers[0] }, params: { id: t.id } });
    await Promise.all([go(), go(), go()]); await go();
    expect(await left()).toBe(4);
    expect((await sale(r)).status).toBe('ABANDONED');
  });

  it('will not let one shopper cancel another shopper’s order', async () => {
    p = await item(1);
    const t = await sale(await buy(0));
    expect((await call(release, { user: { id: shoppers[1] }, params: { id: t.id } })).statusCode).toBe(404);
    expect(await left()).toBe(0);
  });

  it('lets the shopper holding the last one try again', async () => {
    p = await item(1);
    await buy(0);
    expect((await buy(0)).statusCode).toBe(201);
    expect(await left()).toBe(0);
  });

  it('sweeps up closed tabs, but only old ones', async () => {
    p = await item(2);
    const old = await sale(await buy(0)); await buy(1);
    await prisma.transaction.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 40 * 60_000) } });
    await inv.sweepExpiredHolds();
    expect(await left()).toBe(1);
  });

  it('does not put a unit back if the shopper paid at the last second', async () => {
    p = await item(1);
    const t = await sale(await buy(0));
    pages.set(t.stripeCheckoutSessionId, 'complete');
    expect(await inv.releaseCheckout(t.id)).toBe('paid');
    expect(await left()).toBe(0);
    expect((await prisma.transaction.findUnique({ where: { id: t.id } })).status).toBe('PENDING');
    expect((await buy(0)).body.error).toMatch(/still being confirmed/);
  });

  it('keeps holding when Stripe cannot be reached, and takes nothing when a payment page cannot open', async () => {
    p = await item(1);
    const t = await sale(await buy(0));
    stripeDown = true;
    expect(await inv.releaseCheckout(t.id)).toBe('unknown');
    expect(await left()).toBe(0);
    p = await item(6);
    expect((await buy(1)).statusCode).toBe(500);
    expect(await left()).toBe(6);
  });
});

describe('counts', () => {
  const put = (x: any, body: any, who = id.aUser) => call(ctl.updateItem, { user: { id: who }, params: { id: x.id }, body });

  it('takes off what is being paid for right now', async () => {
    p = await item(5); await buy(0, 2);
    await put(p, { count: 10 });
    expect(await left()).toBe(8);
  });

  it('an old count cannot bring sold units back', async () => {
    p = await item(5);
    const counted = new Date(Date.now() - 60_000);
    await pay(await buy(0, 3));
    expect(await inv.setCount({ merchantId: id.a, productServiceId: p.id, count: 5, reason: 'LINK', countedAt: counted })).toBe(2);
    expect(await inv.setCount({ merchantId: id.a, productServiceId: p.id, count: 5, reason: 'LINK' })).toBe(5);
  });

  it('survives a count landing in the middle of a rush', async () => {
    p = await item(10);
    const all = await Promise.all([...shoppers.slice(0, 10).map((_, i) => buy(i)), put(p, { count: 10 }), put(p, { count: 10 })]);
    const sold = all.slice(0, 10).filter(r => r.statusCode === 201).length;
    expect(sold + (await left())).toBe(10);
  }, 60_000);

  it('needs a number to switch counting on, and refuses nonsense', async () => {
    p = await item(null);
    expect((await put(p, { trackStock: true })).statusCode).toBe(400);
    for (const count of [-1, 1.5, '4', 1e9]) expect((await put(p, { count })).statusCode).toBe(400);
    expect((await prisma.productService.findUnique({ where: { id: p.id } })).trackStock).toBe(false);
    expect((await put(p, { count: 0, trackStock: true })).statusCode).toBe(200);
    expect((await buy(0)).statusCode).toBe(409);
    await put(p, { trackStock: false });
    expect((await buy(0)).statusCode).toBe(201);
  });

  it('a refund goes back on sale only when the merchant says so, and only once', async () => {
    p = await item(3);
    const t = await pay(await buy(0, 2));
    await prisma.transaction.update({ where: { id: t.id }, data: { status: 'REFUNDED' } });
    expect(await left()).toBe(1);
    const back = (who: string) => call(ctl.returnToStock, { user: { id: who }, params: { transactionId: t.id } });
    expect((await back(id.bUser)).statusCode).toBe(404);
    expect((await back(id.aUser)).statusCode).toBe(200);
    expect((await back(id.aUser)).statusCode).toBe(409);
    expect(await left()).toBe(3);
  });

  it('a new listing can open with a count; the listing form cannot change it afterwards', async () => {
    const body = { name: 'Fresh eggs', description: 'x', price: 6, cogs: 2, type: 'PRODUCT', category: 'PRODUCE', stockQuantity: 12, sku: `EGG-${u}` };
    const r = await call(createListing, { user: { id: id.aUser }, body });
    expect(r.body).toMatchObject({ trackStock: true, stockQuantity: 12 });
    expect((await call(createListing, { user: { id: id.aUser }, body })).statusCode).toBe(409);
    await call(updateListing, { user: { id: id.aUser }, params: { id: r.body.id }, body: { name: 'Fresh eggs', stockQuantity: 999, trackStock: false } });
    expect(await prisma.productService.findUnique({ where: { id: r.body.id } })).toMatchObject({ trackStock: true, stockQuantity: 12 });
  });
});

describe('who can see and change what', () => {
  it('one merchant cannot touch another’s stock', async () => {
    p = await item(5);
    expect((await call(ctl.updateItem, { user: { id: id.bUser }, params: { id: p.id }, body: { count: 0 } })).statusCode).toBe(404);
    expect((await call(ctl.list, { user: { id: id.bUser } })).body.items).toEqual([]);
    const r = await call(ctl.importCounts, { user: { id: id.bUser }, body: { apply: true, rows: [{ name: p.name, quantity: 0 }] } });
    expect(r.body.matched).toEqual([]);
    expect(await left()).toBe(5);
  });

  it('shoppers learn "sold out" or the last few, never the code or the real count', async () => {
    p = await item(400, { sku: `SECRET-${u}` });
    for (const r of [await call(detail, { params: { id: p.id } }), await call(search, { query: { q: p.name } })]) {
      const s = JSON.stringify(r.body);
      expect(r.statusCode).toBe(200); expect(s).toContain(p.name);
      expect(s).not.toMatch(/SECRET|stockQuantity|lowStockAt|trackStock|cogs/);
    }
    await prisma.productService.update({ where: { id: p.id }, data: { stockQuantity: 2 } });
    expect((await call(detail, { params: { id: p.id } })).body.stock).toEqual({ soldOut: false, left: 2 });
  });
});

describe('spreadsheets', () => {
  it('shows changes first, saves only when told, and reports what it cannot match', async () => {
    p = await item(5, { sku: `CSV-${u}` });
    const rows = [{ sku: `csv-${u}`, quantity: 9 }, { name: 'No such thing', quantity: 1 }, { sku: `CSV-${u}`, quantity: 1 }, { name: p.name, quantity: null }];
    const go = (apply: boolean) => call(ctl.importCounts, { user: { id: id.aUser }, body: { rows, apply } });
    const seen = await go(false);
    expect(seen.body.matched).toHaveLength(1); expect(seen.body.problems).toHaveLength(3);
    expect(await left()).toBe(5);
    await go(true); expect(await left()).toBe(9);
  });

  it('reads the usual exports', () => {
    const sq = parseCsv('\uFEFF"Item Name","SKU","Current Quantity Meridian Market"\r\n"Quilt, ""Blue""",Q-1,"1,200"\r\n\r\nCandle,,3\r\n');
    expect(sq).toHaveLength(3);
    expect(sq[1][0]).toBe('Quilt, "Blue"');
    expect(guessColumns(sq[0])).toEqual({ name: 0, sku: 1, quantity: 2 });
    expect(guessColumns(['Handle', 'Title', 'SKU', 'On hand (current)', 'Available (not editable)'])).toEqual({ sku: 2, name: 1, quantity: 4 });
    expect(guessColumns(['Handle', 'Title', 'Variant SKU', 'Variant Inventory Qty'])).toEqual({ sku: 2, name: 1, quantity: 3 });
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(['1,200', '12.0', '0', '', '-1', '1.5', 'x', undefined].map(readCount)).toEqual([1200, 12, 0, null, null, null, null, null]);
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  });
});

describe('the link for outside systems', () => {
  const door = async (auth?: string) => { const res = mkRes(); let ok = false; await ctl.requireKey({ headers: { authorization: auth } }, res, () => { ok = true; }); return { ok, res }; };

  it('works with a key, for that merchant only, and stops when disconnected', async () => {
    p = await item(5, { sku: `LINK-${u}` });
    const key = (await call(ctl.addKey, { user: { id: id.aUser }, body: { label: 'Square' } })).body;
    const stored = await prisma.inventoryKey.findUnique({ where: { id: key.id } });
    expect(JSON.stringify(stored)).not.toContain(key.key);
    expect(JSON.stringify((await call(ctl.keys, { user: { id: id.aUser } })).body)).not.toMatch(/keyHash|gcstock_/);

    const inside = await door(`Bearer ${key.key}`);
    expect(inside.ok).toBe(true); expect(inside.res.locals.merchantId).toBe(id.a);
    for (const bad of [undefined, 'Bearer ', 'Bearer gcstock_wrong', key.key]) expect((await door(bad)).res.statusCode).toBe(401);

    const as = { merchantId: id.a };
    const since = new Date(Date.now() - 1000).toISOString();
    await pay(await buy(0, 2));
    const sales = (await call(ctl.linkSales, { query: { since } }, as)).body.sales;
    expect(sales.find((s: any) => s.sku === `LINK-${u}`)).toMatchObject({ quantity: 2, refunded: false });
    expect(JSON.stringify(sales)).not.toMatch(/@|neighbor|cogs|amount/i);
    const set = await call(ctl.linkSetStock, { body: { countedAt: since, items: [{ sku: `LINK-${u}`, quantity: 5 }, { sku: 'nope', quantity: 1 }] } }, as);
    expect(set.body.updated[0].available).toBe(3); expect(set.body.problems).toHaveLength(1);
    expect((await call(ctl.linkSetStock, { body: { items: [{ sku: `LINK-${u}`, quantity: 5 }] } }, { merchantId: id.b })).body.updated).toEqual([]);

    expect((await call(ctl.removeKey, { user: { id: id.bUser }, params: { id: key.id } })).statusCode).toBe(404);
    await call(ctl.removeKey, { user: { id: id.aUser }, params: { id: key.id } });
    expect((await door(`Bearer ${key.key}`)).ok).toBe(false);
  });
});
