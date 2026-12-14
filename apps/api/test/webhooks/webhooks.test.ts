import request from 'supertest';
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { local, standardFixture } from '../helpers/fixtures.js';
import { WebhookWorker, type WebhookRequest } from '../../src/modules/webhooks/worker.js';
import { verifyWebhookSignature } from '../../src/modules/webhooks/events.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let alice: string;
let bob: string;
let admin: string;
let waiter: string;
let k = 0;

beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T12:00');
  f = await standardFixture(ctx.pool);
  [alice, bob, admin, waiter] = await Promise.all([
    loginAs(ctx.app, f.alice.email),
    loginAs(ctx.app, f.bob.email),
    loginAs(ctx.app, f.admin.email),
    loginAs(ctx.app, f.waiter1.email),
  ]);
});

/** Fake receiver: records requests and answers with the queued status codes (default 200). */
class FakeReceiver {
  requests: WebhookRequest[] = [];
  statuses: number[] = [];
  send = async (req: WebhookRequest) => {
    this.requests.push(req);
    return { status: this.statuses.shift() ?? 200 };
  };
}
const worker = (r: FakeReceiver) =>
  new WebhookWorker({ pool: ctx.pool, send: r.send, logger: pino({ level: 'silent' }), leaseMs: 60_000, pollMs: 10, timeoutMs: 1000 });

const createEndpoint = (events: string[], name = 'CRM') =>
  request(ctx.app).post('/api/admin/webhooks').set(bearer(admin)).send({ name, url: 'http://receiver.test/hook', events });
const book = (token = alice, time = '19:00', tableId = f.t4) =>
  request(ctx.app)
    .post('/api/reservations')
    .set(bearer(token))
    .set('Idempotency-Key', `wh-test-${++k}-${Date.now()}`)
    .send({ tableId, date: '2026-12-20', time, partySize: 2 });
const deliveries = async () => (await ctx.pool.query(`SELECT * FROM webhook_deliveries ORDER BY id`)).rows;
const makeDue = () => ctx.pool.query(`UPDATE webhook_deliveries SET next_attempt_at = now() WHERE status = 'PENDING'`);

describe('webhook endpoints (admin)', () => {
  it('creates an endpoint, returns the secret once, and lists only a preview', async () => {
    const res = await createEndpoint(['reservation.confirmed']);
    expect(res.status).toBe(201);
    expect(res.body.secret).toMatch(/^whsec_/);
    const list = await request(ctx.app).get('/api/admin/webhooks').set(bearer(admin));
    expect(list.body.endpoints).toHaveLength(1);
    expect(list.body.endpoints[0].secretPreview).toContain('…');
    expect(JSON.stringify(list.body)).not.toContain(res.body.secret);
  });

  it('is admin-only and validates input', async () => {
    expect((await request(ctx.app).get('/api/admin/webhooks').set(bearer(waiter))).status).toBe(403);
    expect((await request(ctx.app).get('/api/admin/webhooks').set(bearer(alice))).status).toBe(403);
    expect((await createEndpoint(['not.an.event'])).status).toBe(400);
    const badUrl = await request(ctx.app)
      .post('/api/admin/webhooks')
      .set(bearer(admin))
      .send({ name: 'x', url: 'ftp://x', events: ['bill.paid'] });
    expect(badUrl.status).toBe(400);
  });
});

describe('transactional enqueue', () => {
  it('enqueues a booking event only for active endpoints subscribed to it', async () => {
    await createEndpoint(['reservation.confirmed'], 'Subscribed');
    await createEndpoint(['bill.paid'], 'Other event');
    const inactive = await createEndpoint(['reservation.confirmed'], 'Paused');
    await request(ctx.app).patch(`/api/admin/webhooks/${inactive.body.endpoint.id}`).set(bearer(admin)).send({ isActive: false });

    expect((await book()).status).toBe(201);
    const rows = await deliveries();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event_type: 'reservation.confirmed', status: 'PENDING' });
    expect(rows[0].payload.data.reservation).toMatchObject({ status: 'CONFIRMED', partySize: 2, customer: { fullName: 'Alice Customer' } });
    // Never contact details in webhook payloads.
    expect(JSON.stringify(rows[0].payload)).not.toContain(f.alice.email);
  });

  it('writes nothing when the booking fails and rolls back', async () => {
    await createEndpoint(['reservation.confirmed']);
    expect((await book(alice)).status).toBe(201);
    const clash = await book(bob); // same table, same time
    expect(clash.status).toBe(409);
    expect(await deliveries()).toHaveLength(1);
  });

  it('enqueues bill events with the bill change', async () => {
    await createEndpoint(['bill.created', 'bill.paid']);
    const bill = await request(ctx.app)
      .post('/api/admin/bills')
      .set(bearer(admin))
      .send({ tableId: f.t4, items: [{ name: 'Dal Makhani', quantity: 2, unitPrice: '320.00' }] });
    expect(bill.status).toBe(201);
    expect((await request(ctx.app).post(`/api/admin/bills/${bill.body.bill.id}/pay`).set(bearer(admin))).status).toBe(200);
    // A second pay is rejected, and enqueues nothing.
    expect((await request(ctx.app).post(`/api/admin/bills/${bill.body.bill.id}/pay`).set(bearer(admin))).status).toBe(409);
    const types = (await deliveries()).map((d) => d.event_type);
    expect(types).toEqual(['bill.created', 'bill.paid']);
    expect((await deliveries())[1].payload.data.bill).toMatchObject({ status: 'PAID', totalAmount: '672.00' });
  });
});

describe('delivery worker', () => {
  it('sends a signed request the receiver can verify, and marks it SENT', async () => {
    const created = await createEndpoint(['reservation.confirmed']);
    await book();
    const receiver = new FakeReceiver();
    expect(await worker(receiver).processBatch()).toBe(1);
    const req = receiver.requests[0]!;
    expect(req.url).toBe('http://receiver.test/hook');
    expect(req.headers['X-Saffron-Event']).toBe('reservation.confirmed');
    const ts = Number(req.headers['X-Saffron-Timestamp']);
    expect(verifyWebhookSignature(created.body.secret, ts, req.body, req.headers['X-Saffron-Signature']!)).toBe(true);
    expect(verifyWebhookSignature('wrong-secret-wrong-secret', ts, req.body, req.headers['X-Saffron-Signature']!)).toBe(false);
    expect(JSON.parse(req.body).id).toBe(req.headers['X-Saffron-Event-Id']);
    const [row] = await deliveries();
    expect(row).toMatchObject({ status: 'SENT', attempts: 1, last_status_code: 200 });
    expect(await worker(receiver).processBatch()).toBe(0); // nothing left to send
  });

  it('retries non-2xx answers with backoff, fails after 5 attempts, and can be retried manually', async () => {
    await createEndpoint(['reservation.confirmed']);
    await book();
    const receiver = new FakeReceiver();
    receiver.statuses = [500, 503, 404, 500, 502];
    const w = worker(receiver);
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      await makeDue();
      await w.processBatch();
      const [row] = await deliveries();
      if (row.status === 'PENDING') delays.push(Math.round((row.next_attempt_at - row.last_attempt_at) / 1000));
    }
    expect(delays).toEqual([30, 60, 120, 240]);
    const [failed] = await deliveries();
    expect(failed).toMatchObject({ status: 'FAILED', attempts: 5, last_status_code: 502, last_error: 'Receiver answered HTTP 502' });

    const list = await request(ctx.app).get('/api/admin/webhook-deliveries?status=FAILED').set(bearer(admin));
    expect(list.body.deliveries[0].history).toHaveLength(5);
    expect((await request(ctx.app).post(`/api/admin/webhook-deliveries/${failed.id}/retry`).set(bearer(admin))).status).toBe(200);
    await w.processBatch();
    expect((await deliveries())[0]).toMatchObject({ status: 'SENT', lifetime_attempts: 6, manual_retry_count: 1 });
    // Retrying a delivered webhook is refused.
    expect((await request(ctx.app).post(`/api/admin/webhook-deliveries/${failed.id}/retry`).set(bearer(admin))).status).toBe(409);
  });

  it('treats a network error as a failed attempt without losing the delivery', async () => {
    await createEndpoint(['reservation.confirmed']);
    await book();
    const w = new WebhookWorker({
      pool: ctx.pool,
      send: async () => {
        throw new Error('ECONNREFUSED');
      },
      logger: pino({ level: 'silent' }),
      leaseMs: 60_000,
      pollMs: 10,
      timeoutMs: 1000,
    });
    await w.processBatch();
    expect((await deliveries())[0]).toMatchObject({ status: 'PENDING', attempts: 1, last_error: 'ECONNREFUSED', last_status_code: null });
  });

  it('sends a test event to one endpoint regardless of its subscriptions', async () => {
    const e = await createEndpoint(['bill.paid']);
    const res = await request(ctx.app).post(`/api/admin/webhooks/${e.body.endpoint.id}/test`).set(bearer(admin));
    expect(res.status).toBe(202);
    expect(res.body.deliveries).toBe(1);
    expect((await deliveries())[0].event_type).toBe('webhook.test');
  });
});
