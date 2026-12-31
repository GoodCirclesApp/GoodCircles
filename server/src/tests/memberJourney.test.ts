import { describe, it, expect, vi, beforeAll } from 'vitest';

/**
 * The money and booking journey, start to finish, against a real database with a
 * Stripe that behaves like Stripe: new card money is not available straight
 * away, transfers beyond the available balance are refused, and a transfer can
 * be drawn on a charge that has not settled.
 */
const S = {
  sessions: new Map<string, any>(), transfers: [] as any[], refunds: [] as any[], reversals: [] as any[],
  available: 0, keys: new Map<string, any>(), n: 0,
};
const idem = (key: string | undefined, make: () => any) => {
  if (key && S.keys.has(key)) return S.keys.get(key);
  const made = make(); if (key) S.keys.set(key, made); return made;
};
let event: any = null;
vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: {
      create: async (a: any) => { const s = { id: `cs_j_${process.pid}_${++S.n}`, status: 'open', url: `https://pay.test/${S.n}`, ...a }; S.sessions.set(s.id, s); return s; },
      expire: async (id: string) => { const s = S.sessions.get(id); if (s.status !== 'open') throw new Error('not open'); s.status = 'expired'; return s; },
      retrieve: async (id: string) => S.sessions.get(id),
    } };
    accounts = { retrieve: async (id: string) => ({ id, details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' }, requirements: { currently_due: [] } }) };
    webhooks = { constructEvent: () => event };
    paymentIntents = { retrieve: async (id: string) => ({ id, latest_charge: { id: id.replace('pi_', 'ch_'), balance_transaction: { fee: 320 } } }) };
    balance = { retrieve: async () => ({ available: [{ currency: 'usd', amount: 1_000_000 }] }) };
    transfers = {
      create: async (a: any, o: any) => {
        if (!a.source_transaction && a.amount > S.available) throw new Error('You have insufficient available funds in your Stripe account.');
        return idem(o?.idempotencyKey, () => { const t = { id: `tr_${++S.n}`, ...a }; S.transfers.push(t); return t; });
      },
      createReversal: async (id: string, a: any) => { S.reversals.push({ id, ...a }); return { id: `trr_${++S.n}` }; },
    };
    refunds = { create: async (a: any) => { S.refunds.push(a); return { id: `re_${++S.n}` }; } };
  },
}));
const mails: any[] = [];
vi.mock('../services/emailTransport', async (orig) => ({ ...(await orig() as any), transport: async (_from: string, m: any) => { mails.push(m); return { ok: true, id: `m${mails.length}` }; } }));

let prisma: any, checkout: any, handleWebhook: any, sweep: any, Refund: any, Booking: any, Avail: any, Flags: any, schedule: any, mine: any, updateStatus: any, book: any;
const u = `journey-${Date.now()}`;
const id: Record<string, string> = {};
const res = () => { const r: any = { statusCode: 200, body: null, status(c: number) { r.statusCode = c; return r; }, json(b: any) { r.body = b; return r; } }; return r; };
const call = async (h: any, req: any) => { const r = res(); await h({ params: {}, query: {}, body: {}, headers: {}, ...req }, r); return r; };
const shopper = () => ({ id: id.n, role: 'NEIGHBOR' });
const seller = () => ({ id: id.mUser, role: 'MERCHANT' });

const payPage = async (cs: any) => {
  cs.status = 'complete';
  event = { id: `evt_${u}_${++S.n}`, type: 'checkout.session.completed', data: { object: { id: cs.id, metadata: cs.metadata, payment_intent: `pi_${cs.metadata.transactionId}` } } };
  const r = await call(handleWebhook, { body: Buffer.from('{}') });
  expect(r.statusCode).toBe(200);
  return prisma.transaction.findUnique({ where: { id: cs.metadata.transactionId } });
};
const last = () => [...S.sessions.values()].at(-1);
const buy = async (quantity = 1) => {
  const r = await call(checkout, { user: shopper(), body: { paymentMethod: 'CARD', items: [{ merchantId: id.m, productServiceId: id.p, quantity }] } });
  expect(r.statusCode).toBe(201);
  return payPage(last());
};
const sentFor = (t: any, leg: string) => S.transfers.filter(x => x.metadata.transactionId === t.id && x.metadata.leg === leg);
const due = (t: any) => prisma.transaction.update({ where: { id: t.id }, data: { merchantTransferDueAt: new Date(Date.now() - 1000) } });
const owed = async () => Number((await prisma.merchant.findUnique({ where: { id: id.m } })).owedToPlatform);
const mailed = async (to: string, subject: RegExp) => { await vi.waitFor(() => { if (!mails.some(m => JSON.stringify(m.to).includes(to) && subject.test(m.subject))) throw new Error(`no mail ${subject} to ${to}: ${mails.map(m => m.subject)}`); }, 3000); return mails.filter(m => subject.test(m.subject)).at(-1); };

beforeAll(async () => {
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_j', STRIPE_WEBHOOK_SECRET: 'whsec_x', APP_URL: 'https://app.example.org' });
  ({ prisma } = await import('../lib/prisma'));
  ({ checkout } = await import('../controllers/marketplaceController'));
  ({ handleWebhook } = await import('../controllers/paymentController'));
  ({ runPayoutSweep: sweep } = await import('../services/transferService'));
  ({ RefundService: Refund } = await import('../services/refundService'));
  ({ BookingService: Booking } = await import('../services/bookingService'));
  ({ AvailabilityService: Avail } = await import('../services/availabilityService'));
  ({ FeatureFlagService: Flags } = await import('../services/featureFlagService'));
  ({ getSchedule: schedule, updateBookingStatus: updateStatus } = await import('../controllers/merchantController'));
  ({ listMyBookings: mine, createBooking: book } = await import('../controllers/bookingController'));
  await prisma.transaction.updateMany({ where: { status: { in: ['COMPLETED', 'REFUNDED'] } }, data: { transferStatus: 'COMPLETE' } });
  const user = (k: string, role: string, x = {}) => prisma.user.create({ data: { email: `${u}-${k}@test.local`, firstName: k, passwordHash: 'secret-hash', role, updatedAt: new Date(), emailVerifiedAt: new Date(), ...x } });
  id.np = (await prisma.nonprofit.create({ data: { userId: (await user('np', 'NONPROFIT')).id, orgName: 'Journey Cause', ein: `04-${String(Date.now()).slice(-7)}`, isVerified: true, stripeAccountId: `acct_np_${u}` } })).id;
  id.mUser = (await user('seller', 'MERCHANT')).id;
  id.m = (await prisma.merchant.create({ data: { userId: id.mUser, businessName: 'Journey Farm', businessType: 'FARM', physicalCity: 'Meridian', isVerified: true, stripeAccountId: `acct_m_${u}`, censusTractId: '28075000100' } })).id;
  id.n = (await user('shopper', 'NEIGHBOR', { electedNonprofitId: id.np })).id;
  id.other = (await user('other', 'NEIGHBOR', { electedNonprofitId: id.np })).id;
  id.p = (await prisma.productService.create({ data: { merchantId: id.m, name: 'Quilt', price: 100, cogs: 60, type: 'PRODUCT', category: 'PRODUCE' } })).id;
  id.s = (await prisma.productService.create({ data: { merchantId: id.m, name: 'Garden tidy', price: 100, cogs: 60, type: 'SERVICE', category: 'PRODUCE' } })).id;
  await Avail.setWeeklyAvailability(id.m, [0, 1, 2, 3, 4, 5, 6].map(dayOfWeek => ({ dayOfWeek, startTime: '09:00', endTime: '17:00' })));
  await Flags.setFlag('enable_connect_payouts', true);
});

describe('a sale pays everyone', () => {
  it('pays the nonprofit at once, although none of the card money is available yet', async () => {
    const t = await buy(2);
    expect(S.available).toBe(0);
    expect(sentFor(t, 'nonprofit')).toMatchObject([{ amount: 600, destination: `acct_np_${u}`, source_transaction: `ch_${t.id}` }]);
    expect(sentFor(t, 'merchant')).toEqual([]);
    expect((await prisma.transaction.findUnique({ where: { id: t.id } })).transferStatus).toBe('SCHEDULED');
  });

  it('pays the merchant when the week is due, once, however often the timer runs', async () => {
    const t = await buy();
    await sweep(); expect(sentFor(t, 'merchant')).toEqual([]);
    await due(t);
    await sweep(); await sweep(); await Promise.all([sweep(), sweep()]);
    expect(sentFor(t, 'merchant')).toMatchObject([{ amount: 8670, destination: `acct_m_${u}` }]);
    expect(sentFor(t, 'nonprofit')).toHaveLength(1);
  });

  it('does nothing at all while payouts are switched off', async () => {
    const t = await buy(); await due(t);
    await Flags.setFlag('enable_connect_payouts', false);
    expect(await sweep()).toEqual({ attempted: 0, sent: 0, failed: 0 });
    await Flags.setFlag('enable_connect_payouts', true);
    await sweep(); expect(sentFor(t, 'merchant')).toHaveLength(1);
  });

  it('records the contribution and tells the shopper exactly what the card was charged', async () => {
    const t = await buy();
    expect(await prisma.donationReceipt.count({ where: { transactionId: t.id } })).toBe(1);
    const m = JSON.stringify(await mailed('shopper', /^Receipt: Quilt/));
    for (const part of ['sales tax', '6.52', 'Card processing', '3.20', '99.72']) expect(m).toContain(part);
  });
});

describe('the 7 + 7 rolling payout', () => {
  it('starts the retainer at the first paid sale, even when that one is refunded', async () => {
    const { payoutTransaction } = await import('../services/transferService');
    const { localDay, addDaysTo, localInstant } = await import('../utils/localTime');
    const u = await prisma.user.create({ data: { email: `cycle-${Date.now()}@test.local`, passwordHash: 'x', role: 'MERCHANT', updatedAt: new Date() } });
    const m = await prisma.merchant.create({ data: { userId: u.id, businessName: 'Cycle Farm', businessType: 'FARM', isVerified: true, stripeAccountId: `acct_cyc${Date.now()}` } });
    const np = (await prisma.transaction.findFirst({ where: { merchantId: id.m }, select: { nonprofitId: true, neighborId: true, productServiceId: true } }));
    const today = localDay(new Date());
    const sell = (daysAgo: number, status = 'COMPLETED', card = true) => prisma.transaction.create({ data: { ...np, merchantId: m.id, grossAmount: 10, discountAmount: 1, nonprofitShare: 0, platformFee: 0, merchantNet: 9, paymentMethod: 'STRIPE', status, completedAt: localInstant(addDaysTo(today, -daysAgo), '12:00'), stripeChargeId: card ? `ch_${Math.random()}` : null } });
    await sell(40, 'COMPLETED', false);        // an old test order nobody paid for: not day 1
    await sell(6, 'REFUNDED');                 // day 1
    const inFirst = await sell(0), dueOf = async (t: any) => { await payoutTransaction(t.id); return localDay((await prisma.transaction.findUnique({ where: { id: t.id } })).merchantTransferDueAt); };
    expect(await dueOf(inFirst)).toBe(addDaysTo(today, 8));   // last day of the retainer: paid on day 15
  });
});

describe('a refund', () => {
  it('inside the held week returns the money, sends the merchant nothing, and tells the buyer', async () => {
    const t = await buy();
    await Refund.refundTransaction(t.id, 'admin', 'PLATFORM');
    expect(S.refunds.at(-1).amount).toBe(9352);
    await sweep();
    expect(sentFor(t, 'merchant')).toEqual([]);
    expect(sentFor(t, 'nonprofit')).toHaveLength(1);
    expect(JSON.stringify(await mailed('shopper', /^Your refund: Quilt/))).toContain('93.52');
  });

  it('still pays the nonprofit if its payment had not gone out before the refund', async () => {
    await Flags.setFlag('enable_connect_payouts', false);
    const t = await buy();
    await Refund.refundTransaction(t.id, 'admin', 'PLATFORM');
    await Flags.setFlag('enable_connect_payouts', true);
    await sweep(); await sweep();
    expect(sentFor(t, 'nonprofit')).toHaveLength(1);
    expect(sentFor(t, 'merchant')).toEqual([]);
  });

  it('takes a debt off later payouts once each, and never writes it off twice', async () => {
    await prisma.merchant.update({ where: { id: id.m }, data: { owedToPlatform: 100 } });
    const a = await buy(); await due(a);
    await sweep(); expect(await owed()).toBeCloseTo(13.3, 2);
    await sweep(); await sweep(); expect(await owed()).toBeCloseTo(13.3, 2);
    expect(sentFor(a, 'merchant')).toEqual([]);
    const b = await buy(); await due(b); await sweep();
    expect(await owed()).toBeCloseTo(0, 2);
    expect(sentFor(b, 'merchant')).toMatchObject([{ amount: 7340 }]);
    // Undo the first: the debt it cleared comes back, and nothing is reversed.
    const before = S.reversals.length;
    await Refund.refundTransaction(a.id, 'admin', 'PLATFORM');
    expect(await owed()).toBeCloseTo(86.7, 2); expect(S.reversals).toHaveLength(before);
    await prisma.merchant.update({ where: { id: id.m }, data: { owedToPlatform: 0 } });
  });
});

describe('a booked service', () => {
  const day = new Date(Date.now() + 9 * 86400_000).toISOString().slice(0, 10);
  const ask = (who: string, time: string, d = day) => call(book, { user: { id: who, role: 'NEIGHBOR' }, body: { listingId: id.s, scheduledDate: d, scheduledTime: time, durationMinutes: 60 } });
  const act = (b: string, status: string) => call(updateStatus, { user: seller(), params: { id: b }, body: { status } });

  it('runs from request to paid, with the customer paying from their own account', async () => {
    const b = (await ask(id.n, '10:00')).body;
    await mailed('seller', /^Booking request: Garden tidy, .* at 10:00 AM/);
    expect((await act(b.id, 'COMPLETED')).statusCode).toBe(409); // not confirmed yet
    expect((await act(b.id, 'CONFIRMED')).statusCode).toBe(200);
    await mailed('shopper', /^Confirmed: Garden tidy/);
    await expect(Booking.payForBooking(b.id, id.n)).rejects.toThrow(/nothing to pay/);
    const before = S.sessions.size;
    expect((await act(b.id, 'COMPLETED')).body.status).toBe('PAYMENT_PENDING');
    expect(S.sessions.size).toBe(before); // no payment page for the merchant
    await mailed('shopper', /^Ready to pay: Garden tidy/);

    await expect(Booking.payForBooking(b.id, id.other)).rejects.toThrow(/not found/);
    await Booking.payForBooking(b.id, id.n); const abandoned = last();
    expect(await Booking.payForBooking(b.id, id.n)).toMatch(/pay\.test/);
    expect(abandoned.status).toBe('expired');
    const t = await payPage(last());
    expect(Number(t.amountCharged)).toBe(99.72);
    expect(await prisma.booking.findUnique({ where: { id: b.id } })).toMatchObject({ status: 'COMPLETED', transactionId: t.id });
    await expect(Booking.payForBooking(b.id, id.n)).rejects.toThrow(/already paid/);
    expect(sentFor(t, 'nonprofit')).toHaveLength(1);
  });

  it('gives one slot to one person when several ask together, and never overlaps', async () => {
    const all = await Promise.all([id.n, id.other, id.n, id.other].map(w => ask(w, '13:00')));
    expect(all.filter(r => r.statusCode === 201)).toHaveLength(1);
    expect((await ask(id.n, '13:30')).statusCode).toBe(409);
    expect((await ask(id.n, '12:30')).statusCode).toBe(409);
    const slots = await Avail.getAvailableSlots(id.s, day);
    for (const t of ['12:30', '13:00', '13:30', '16:30', '08:30']) expect(slots).not.toContain(t);
    for (const t of ['12:00', '14:00', '16:00']) expect(slots).toContain(t);
    expect((await ask(id.n, '10:00', '2026-01-05')).statusCode).toBe(409);
  });

  it('a block covers the merchant’s own local hours', async () => {
    const { localInstant } = await import('../utils/localTime');
    const d = new Date(Date.now() + 12 * 86400_000).toISOString().slice(0, 10);
    await Avail.addBlock(id.m, localInstant(d, '09:00'), localInstant(d, '12:00'));
    expect((await Avail.getAvailableSlots(id.s, d))[0]).toBe('12:00');
  });

  it('either side can cancel, the other is told, and strangers cannot', async () => {
    const a = (await ask(id.n, '14:00')).body, b = (await ask(id.n, '15:00')).body;
    expect((await act(a.id, 'CANCELLED')).body.status).toBe('CANCELLED');
    await mailed('shopper', /^Cancelled: Garden tidy/);
    await expect(Booking.cancelBooking(b.id, id.other, 'NEIGHBOR', 'x')).rejects.toThrow(/not found/);
    await Booking.cancelBooking(b.id, id.n, 'NEIGHBOR', 'x');
    await mailed('seller', /^Cancelled: Garden tidy/);
    expect(await Avail.getAvailableSlots(id.s, day)).toContain('14:00');
  });

  it('really sends reminders, once, and only for confirmed bookings', async () => {
    const d = new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10);
    const yes = (await ask(id.n, '09:00', d)).body, no = (await ask(id.n, '11:00', d)).body;
    await act(yes.id, 'CONFIRMED');
    for (const b of [yes, no]) {
      const first = await prisma.bookingReminder.findFirst({ where: { bookingId: b.id }, orderBy: { remindAt: 'asc' } });
      await prisma.bookingReminder.update({ where: { id: first.id }, data: { remindAt: new Date(Date.now() - 1000) } });
    }
    mails.length = 0;
    await Promise.all([Booking.processReminders(), Booking.processReminders()]);
    await mailed('shopper', /^Reminder: Garden tidy/);
    await Booking.processReminders(); await new Promise(r => setTimeout(r, 200));
    expect(mails.filter(m => /^Reminder/.test(m.subject))).toHaveLength(1);
  });

  it('shows each side the names, and never the customer’s private record', async () => {
    const m = await call(schedule, { user: seller() });
    expect(m.body[0]).toMatchObject({ listingName: 'Garden tidy', consumerName: expect.stringMatching(/^(shopper|other)$/) });
    expect(JSON.stringify(m.body)).not.toMatch(/secret-hash|passwordHash|@test\.local/);
    expect((await call(mine, { user: shopper() })).body[0]).toMatchObject({ listingName: 'Garden tidy', merchantName: 'Journey Farm' });
  });
});

describe('Central time', () => {
  it('is right on both sides of a clock change', async () => {
    const { localInstant, localDay } = await import('../utils/localTime');
    expect(localInstant('2027-01-05', '09:00').toISOString()).toBe('2027-01-05T15:00:00.000Z');
    expect(localInstant('2027-07-05', '09:00').toISOString()).toBe('2027-07-05T14:00:00.000Z');
    expect(localInstant('2027-03-14', '09:00').toISOString()).toBe('2027-03-14T14:00:00.000Z');
    // 8 PM in Meridian is already tomorrow in London. It is still today here.
    expect(localDay(localInstant('2027-01-10', '20:00'))).toBe('2027-01-10');
  });
});
