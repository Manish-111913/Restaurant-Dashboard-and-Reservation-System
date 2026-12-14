import request from 'supertest';
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { local, standardFixture } from '../helpers/fixtures.js';
import { OutboxWorker, type Mailer, type OutgoingEmail } from '../../src/modules/notifications/outbox.js';
import { translateDbError } from '../../src/lib/errors.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let alice: string;
let admin: string;
let k = 0;

class FakeMailer implements Mailer {
  sent: OutgoingEmail[] = [];
  failuresLeft = 0;
  async send(msg: OutgoingEmail) {
    if (this.failuresLeft > 0) {
      this.failuresLeft--;
      throw new Error('SMTP connection refused');
    }
    this.sent.push(msg);
  }
}

const worker = (mailer: Mailer) =>
  new OutboxWorker({ pool: ctx.pool, mailer, logger: pino({ level: 'silent' }), from: 'test@example.test', leaseMs: 60_000, pollMs: 10 });

beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T12:00');
  f = await standardFixture(ctx.pool);
  [alice, admin] = await Promise.all([loginAs(ctx.app, f.alice.email), loginAs(ctx.app, f.admin.email)]);
});

const bookOne = async () => {
  const res = await request(ctx.app)
    .post('/api/reservations')
    .set(bearer(alice))
    .set('Idempotency-Key', `outbox-test-${++k}-${Date.now()}`)
    .send({ tableId: f.t4, date: '2026-12-20', time: '19:00', partySize: 2 });
  expect(res.status).toBe(201);
  return res.body.reservation;
};
const outboxRow = async () => (await ctx.pool.query(`SELECT * FROM email_outbox ORDER BY id LIMIT 1`)).rows[0];
const makeDue = () => ctx.pool.query(`UPDATE email_outbox SET next_attempt_at = now() WHERE status = 'PENDING'`);

describe('outbox delivery', () => {
  it('keeps the reservation confirmed when the email fails, and schedules a retry', async () => {
    const r = await bookOne();
    const mailer = new FakeMailer();
    mailer.failuresLeft = 1;
    await worker(mailer).processBatch();
    const row = await outboxRow();
    expect(row).toMatchObject({ status: 'PENDING', attempts: 1, lifetime_attempts: 1, last_error: 'SMTP connection refused' });
    const delaySec = (row.next_attempt_at.getTime() - row.last_attempt_at.getTime()) / 1000;
    expect(delaySec).toBeGreaterThanOrEqual(29);
    expect(delaySec).toBeLessThanOrEqual(31);
    const view = await request(ctx.app).get(`/api/reservations/${r.id}`).set(bearer(alice));
    expect(view.body.reservation.status).toBe('CONFIRMED');
  });

  it('retries after 30s, 1m, 2m, 4m and marks FAILED after 5 attempts', async () => {
    await bookOne();
    const mailer = new FakeMailer();
    mailer.failuresLeft = 99;
    const w = worker(mailer);
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      await makeDue();
      await w.processBatch();
      const row = await outboxRow();
      if (row.status === 'PENDING') delays.push(Math.round((row.next_attempt_at - row.last_attempt_at) / 1000));
    }
    expect(delays).toEqual([30, 60, 120, 240]);
    const row = await outboxRow();
    expect(row).toMatchObject({ status: 'FAILED', attempts: 5, lifetime_attempts: 5 });
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM email_delivery_attempts WHERE NOT succeeded`)).rows[0].n).toBe(5);
    // Not picked up again automatically.
    await makeDue();
    expect(await w.processBatch()).toBe(0);
  });

  it('sends with a stable Message-ID and marks the row SENT', async () => {
    await bookOne();
    const mailer = new FakeMailer();
    await worker(mailer).processBatch();
    const row = await outboxRow();
    expect(row.status).toBe('SENT');
    expect(mailer.sent[0]).toMatchObject({ to: f.alice.email, messageId: `<outbox-${row.id}@saffron-table.test>` });
    expect(mailer.sent[0]!.text).toContain('is confirmed');
  });

  it('lets an admin retry a FAILED email, keeping the failure history', async () => {
    await bookOne();
    const mailer = new FakeMailer();
    mailer.failuresLeft = 5;
    const w = worker(mailer);
    for (let i = 0; i < 5; i++) {
      await makeDue();
      await w.processBatch();
    }
    const row = await outboxRow();
    const list = await request(ctx.app).get('/api/admin/outbox').query({ status: 'FAILED' }).set(bearer(admin));
    expect(list.body.emails.map((e: { id: number }) => e.id)).toEqual([row.id]);
    const retry = await request(ctx.app).post(`/api/admin/outbox/${row.id}/retry`).set(bearer(admin));
    expect(retry.status).toBe(200);
    expect(await outboxRow()).toMatchObject({ status: 'PENDING', attempts: 0, lifetime_attempts: 5, manual_retry_count: 1 });
    await w.processBatch();
    expect(await outboxRow()).toMatchObject({ status: 'SENT', lifetime_attempts: 6 });
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM email_delivery_attempts`)).rows[0].n).toBe(6);
    expect((await request(ctx.app).post(`/api/admin/outbox/${row.id}/retry`).set(bearer(admin))).status).toBe(409);
  });

  it('recovers a row whose worker crashed, and the stale worker cannot overwrite it', async () => {
    await bookOne();
    const crashed = worker(new FakeMailer());
    const claimed = await crashed.claimBatch(); // claimed, then "crashes" before sending
    expect(claimed).toHaveLength(1);
    const rescuer = new FakeMailer();
    const w2 = worker(rescuer);
    expect(await w2.processBatch()).toBe(0); // lease still active
    await ctx.pool.query(`UPDATE email_outbox SET lease_expires_at = now() - interval '1 second'`);
    expect(await w2.processBatch()).toBe(1);
    expect(rescuer.sent).toHaveLength(1);
    // The original worker wakes up and tries to record a failure with its old claim token.
    expect(await crashed.recordFailure(claimed[0]!, new Error('late'))).toBe(false);
    expect((await outboxRow()).status).toBe('SENT');
  });

  it('never hands the same row to two concurrent workers', async () => {
    for (let i = 0; i < 6; i++) {
      await ctx.pool.query(
        `INSERT INTO email_outbox (event_type, recipient, subject, body_text) VALUES ('TEST', 'x@example.test', 's', 'b')`,
      );
    }
    const mailer = new FakeMailer();
    const results = await Promise.all([worker(mailer).processBatch(), worker(mailer).processBatch(), worker(mailer).processBatch()]);
    expect(results.reduce((a, b) => a + b, 0)).toBe(6);
    expect(new Set(mailer.sent.map((m) => m.messageId)).size).toBe(6);
  });
});

describe('in-app notifications', () => {
  it('are private to their owner', async () => {
    await bookOne();
    const mine = await request(ctx.app).get('/api/notifications').set(bearer(alice));
    expect(mine.body.notifications).toHaveLength(1);
    expect(mine.body.unreadCount).toBe(1);
    const bob = await loginAs(ctx.app, f.bob.email);
    expect((await request(ctx.app).get('/api/notifications').set(bearer(bob))).body.notifications).toHaveLength(0);
    const id = mine.body.notifications[0].id;
    expect((await request(ctx.app).post(`/api/notifications/${id}/read`).set(bearer(bob))).status).toBe(404);
    expect((await request(ctx.app).post(`/api/notifications/${id}/read`).set(bearer(alice))).status).toBe(200);
  });
});

describe('transient database failures', () => {
  // Test-only fault injection. A SEQUENCE is used as the counter because nextval() is not
  // undone by ROLLBACK, so "fail the first N attempts" survives the transaction retries.
  const installDeadlockTrigger = (failures: number) =>
    ctx.pool.query(`
      DROP SEQUENCE IF EXISTS test_fault_seq; CREATE SEQUENCE test_fault_seq;
      CREATE OR REPLACE FUNCTION test_deadlock() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('test_fault_seq') <= ${failures} THEN
          RAISE EXCEPTION 'simulated deadlock' USING ERRCODE = '40P01';
        END IF;
        RETURN NEW;
      END $$;
      DROP TRIGGER IF EXISTS test_deadlock ON reservations;
      CREATE TRIGGER test_deadlock BEFORE INSERT ON reservations FOR EACH ROW EXECUTE FUNCTION test_deadlock();`);
  const removeTrigger = () =>
    ctx.pool.query(`DROP TRIGGER IF EXISTS test_deadlock ON reservations; DROP FUNCTION IF EXISTS test_deadlock();
                    DROP SEQUENCE IF EXISTS test_fault_seq;`);
  const attempt = () =>
    request(ctx.app)
      .post('/api/reservations')
      .set(bearer(alice))
      .set('Idempotency-Key', `deadlock-${Date.now()}-${++k}`)
      .send({ tableId: f.t4, date: '2026-12-20', time: '19:00', partySize: 2 });

  it('retries the whole transaction after a deadlock and succeeds', async () => {
    await installDeadlockTrigger(2);
    try {
      const res = await attempt();
      expect(res.status).toBe(201);
      expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM reservations`)).rows[0].n).toBe(1);
      expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM email_outbox`)).rows[0].n).toBe(1);
    } finally {
      await removeTrigger();
    }
  });

  it('gives up after 3 retries with 503 and leaves nothing behind', async () => {
    await installDeadlockTrigger(100);
    try {
      const res = await attempt();
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('TRANSIENT_CONFLICT');
      expect((await ctx.pool.query(`SELECT nextval('test_fault_seq') AS n`)).rows[0].n).toBe(5); // 4 consumed (1 try + 3 retries), this probe is the 5th
      expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM reservations`)).rows[0].n).toBe(0);
    } finally {
      await removeTrigger();
    }
  });
});

describe('error translation', () => {
  const pgErr = (code: string, constraint?: string) => Object.assign(new Error('x'), { code, constraint });
  it('maps PostgreSQL errors to stable API errors', () => {
    expect(translateDbError(pgErr('23P01', 'reservations_no_table_overlap'))).toMatchObject({ status: 409, code: 'TABLE_NOT_AVAILABLE' });
    expect(translateDbError(pgErr('23P01', 'reservations_no_customer_overlap'))).toMatchObject({ status: 409, code: 'CUSTOMER_OVERLAP' });
    expect(translateDbError(pgErr('40001'))).toMatchObject({ status: 503 });
    expect(translateDbError(pgErr('08006'))).toMatchObject({ status: 503, code: 'DATABASE_UNAVAILABLE' });
    expect(translateDbError(new Error('connect ECONNREFUSED 127.0.0.1:5432'))).toMatchObject({ status: 503 });
    expect(translateDbError(pgErr('42P01'))).toBeUndefined(); // unexpected → generic 500
  });
});
