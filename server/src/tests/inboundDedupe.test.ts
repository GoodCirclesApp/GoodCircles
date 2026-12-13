import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Replaying a Resend webhook event re-POSTs the same message. Recovering a
 * backlog after an outage means replaying in bulk, so the inbound handler must
 * ignore a message it has already stored — otherwise recovery fills the inbox
 * with duplicates of mail that was already there.
 */

const state: { rows: any[] } = { rows: [] };

vi.mock('../lib/prisma', () => ({
  prisma: {
    inboundEmail: {
      findFirst: vi.fn(async ({ where }: any) =>
        state.rows.find((r) => r.resendId === where.resendId) ?? null),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `row-${state.rows.length + 1}`, ...data };
        state.rows.push(row);
        return row;
      }),
    },
  },
}));

vi.mock('resend', () => ({
  Resend: class {
    emails = { receiving: { get: async () => ({ data: { text: 'hello', html: '<p>hello</p>' }, error: null }) } };
  },
}));

vi.mock('../services/emailService', () => ({ sendEmail: vi.fn(async () => true) }));
vi.mock('../services/emailCampaignService', () => ({ linkInboundReply: vi.fn(async () => undefined) }));
vi.mock('../services/emailLayoutService', () => ({
  wrap: (x: any) => x, heading: (x: any) => x, paragraph: (x: any) => x, FROM_ADDRESSES: { support: 'support@goodcircles.org' },
}));

import { receiveWebhook } from '../controllers/inboundEmailController';

function mockReqRes(emailId: string | null, subject = 'Hello there') {
  const payload = {
    type: 'email.received',
    data: {
      from: 'Jane Doe <jane@example.com>',
      to: ['hello@goodcircles.org'],
      subject,
      ...(emailId ? { email_id: emailId } : {}),
    },
  };
  const req: any = { body: Buffer.from(JSON.stringify(payload)), headers: {} };
  const res: any = {
    statusCode: 0, payload: null,
    status(c: number) { this.statusCode = c; return this; },
    json(p: any) { this.payload = p; return this; },
  };
  return { req, res };
}

describe('Inbound email ingest', () => {
  beforeEach(() => { state.rows = []; });

  it('stores a message the first time it arrives', async () => {
    const { req, res } = mockReqRes('msg-aaa');
    await receiveWebhook(req, res);
    expect(res.statusCode).toBe(200);
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]).toMatchObject({ resendId: 'msg-aaa', fromAddress: 'jane@example.com' });
  });

  it('ignores a replay of the same message instead of duplicating it', async () => {
    const first = mockReqRes('msg-bbb');
    await receiveWebhook(first.req, first.res);
    const replay = mockReqRes('msg-bbb');
    await receiveWebhook(replay.req, replay.res);

    expect(state.rows).toHaveLength(1);
    expect(replay.res.statusCode).toBe(200);
    expect(replay.res.payload).toMatchObject({ duplicate: true });
  });

  it('survives a bulk replay of the same backlog twice over', async () => {
    const ids = ['m1', 'm2', 'm3', 'm4', 'm5'];
    for (const id of ids) { const c = mockReqRes(id); await receiveWebhook(c.req, c.res); }
    expect(state.rows).toHaveLength(5);
    for (const id of ids) { const c = mockReqRes(id); await receiveWebhook(c.req, c.res); }
    expect(state.rows).toHaveLength(5);
  });

  it('still stores distinct messages', async () => {
    for (const id of ['x1', 'x2']) { const c = mockReqRes(id); await receiveWebhook(c.req, c.res); }
    expect(state.rows).toHaveLength(2);
  });

  it('ignores event types that are not inbound mail', async () => {
    const req: any = { body: Buffer.from(JSON.stringify({ type: 'email.delivered', data: {} })), headers: {} };
    const res: any = { statusCode: 0, payload: null, status(c: number) { this.statusCode = c; return this; }, json(p: any) { this.payload = p; return this; } };
    await receiveWebhook(req, res);
    expect(res.statusCode).toBe(200);
    expect(state.rows).toHaveLength(0);
  });
});
