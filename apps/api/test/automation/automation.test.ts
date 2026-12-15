import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { createUser, insertReservation, local, resetDb, standardFixture } from '../helpers/fixtures.js';
import { runFlow } from '../../src/modules/automation/flows.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let admin: string;
let alice: string;

beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T12:00');
  f = await standardFixture(ctx.pool);
  [admin, alice] = await Promise.all([loginAs(ctx.app, f.admin.email), loginAs(ctx.app, f.alice.email)]);
});

const count = async (sql: string, params: unknown[] = []) => (await ctx.pool.query(sql, params)).rows[0].n as number;
const reminders = () => count(`SELECT count(*)::int AS n FROM notifications WHERE event_type = 'RESERVATION_REMINDER'`);
const runNow = (key: string) => request(ctx.app).post(`/api/admin/automations/${key}/run`).set(bearer(admin));

describe('guest reminder flow', () => {
  it('reminds guests within the window exactly once, with an email', async () => {
    const soon = await insertReservation(ctx.pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      start: local('2026-12-15T08:00'), // 20h ahead
      end: local('2026-12-15T10:00'),
    });
    await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t4,
      start: local('2026-12-16T19:00'),
      end: local('2026-12-16T21:00'),
    }); // 55h
    await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t2,
      start: local('2026-12-15T09:00'),
      end: local('2026-12-15T11:00'),
      status: 'CANCELLED',
    });

    const first = await runNow('GUEST_REMINDER');
    expect(first.status).toBe(200);
    expect(first.body.run).toMatchObject({ status: 'SUCCEEDED', actions: 1 });
    expect(await reminders()).toBe(1);
    expect(
      await count(`SELECT count(*)::int AS n FROM email_outbox WHERE event_type = 'RESERVATION_REMINDER' AND recipient = $1`, [
        f.alice.email,
      ]),
    ).toBe(1);

    expect((await runNow('GUEST_REMINDER')).body.run).toMatchObject({ status: 'SUCCEEDED', actions: 0 });
    expect(await reminders()).toBe(1);

    // Moving the reservation to a new time earns a fresh reminder.
    await ctx.pool.query(`UPDATE reservations SET starts_at = $2, ends_at = $3 WHERE id = $1`, [
      soon,
      local('2026-12-15T09:00'),
      local('2026-12-15T11:00'),
    ]);
    expect((await runNow('GUEST_REMINDER')).body.run.actions).toBe(1);
    expect(await reminders()).toBe(2);
    const inbox = await request(ctx.app).get('/api/notifications').set(bearer(alice));
    expect(inbox.body.notifications[0].title).toBe('Reservation reminder');
  });

  it('never double-sends when several runners race', async () => {
    await insertReservation(ctx.pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      start: local('2026-12-15T08:00'),
      end: local('2026-12-15T10:00'),
    });
    const outcomes = await Promise.all(Array.from({ length: 6 }, () => runFlow(ctx.deps, 'GUEST_REMINDER', 'SCHEDULE')));
    expect(outcomes.reduce((a, o) => a + o.actions, 0)).toBe(1);
    expect(await reminders()).toBe(1);
  });

  it('logs a failed run and sends nothing when a run breaks midway', async () => {
    await insertReservation(ctx.pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      start: local('2026-12-15T08:00'),
      end: local('2026-12-15T10:00'),
    });
    // Make the email insert fail inside the run's transaction, after the notification row was written.
    await ctx.pool.query(`ALTER TABLE email_outbox ADD CONSTRAINT test_block_reminders CHECK (event_type <> 'RESERVATION_REMINDER')`);
    try {
      const outcome = await runFlow(ctx.deps, 'GUEST_REMINDER', 'SCHEDULE');
      expect(outcome).toMatchObject({ status: 'FAILED', actions: 0 });
      expect(await reminders()).toBe(0); // rolled back: no half-sent reminder
      expect(await count(`SELECT count(*)::int AS n FROM automation_actions`)).toBe(0);
      expect(await count(`SELECT count(*)::int AS n FROM automation_runs WHERE status = 'FAILED' AND error IS NOT NULL`)).toBe(1);
    } finally {
      await ctx.pool.query(`ALTER TABLE email_outbox DROP CONSTRAINT test_block_reminders`);
    }
    // Once the fault is gone the next run delivers it.
    expect((await runFlow(ctx.deps, 'GUEST_REMINDER', 'SCHEDULE')).actions).toBe(1);
  });

  it('logs scheduled runs only when they act', async () => {
    expect((await runFlow(ctx.deps, 'GUEST_REMINDER', 'SCHEDULE')).status).toBe('SKIPPED');
    expect(await count(`SELECT count(*)::int AS n FROM automation_runs`)).toBe(0);
    await runNow('GUEST_REMINDER');
    expect(await count(`SELECT count(*)::int AS n FROM automation_runs WHERE trigger = 'MANUAL'`)).toBe(1);
  });
});

describe('daily digest flow', () => {
  it('skips before first admin setup and sends once after setup on the same day', async () => {
    await resetDb(ctx.pool);
    const digest = () => runFlow(ctx.deps, 'DAILY_DIGEST', 'SCHEDULE');
    expect(await digest()).toMatchObject({ status: 'SKIPPED', actions: 0 });
    expect(await count('SELECT count(*)::int AS n FROM automation_runs')).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM automation_actions')).toBe(0);
    await createUser(ctx.pool, 'ADMIN');
    expect(await digest()).toMatchObject({ status: 'SUCCEEDED', actions: 1 });
    expect(await digest()).toMatchObject({ status: 'SKIPPED', actions: 0 });
  });

  it('waits for the configured time, then sends once per day to every admin', async () => {
    ctx.clock.now = local('2026-12-14T09:30'); // before 10:00
    expect((await runFlow(ctx.deps, 'DAILY_DIGEST', 'SCHEDULE')).actions).toBe(0);
    ctx.clock.now = local('2026-12-14T10:05');
    expect((await runFlow(ctx.deps, 'DAILY_DIGEST', 'SCHEDULE')).actions).toBe(1);
    expect((await runFlow(ctx.deps, 'DAILY_DIGEST', 'SCHEDULE')).actions).toBe(0);
    const manual = await runNow('DAILY_DIGEST');
    expect(manual.body.run.summary).toContain('already sent');
    const n = await ctx.pool.query(`SELECT title, body FROM notifications WHERE event_type = 'DAILY_DIGEST'`);
    expect(n.rows).toHaveLength(1);
    expect(n.rows[0].body).toContain('Open bills');
    ctx.clock.now = local('2026-12-15T10:05');
    expect((await runFlow(ctx.deps, 'DAILY_DIGEST', 'SCHEDULE')).actions).toBe(1);
  });
});

describe('unpaid bill alert flow', () => {
  it('flags each overdue bill once and fires a webhook per bill', async () => {
    await request(ctx.app)
      .post('/api/admin/webhooks')
      .set(bearer(admin))
      .send({ name: 'Finance', url: 'http://finance.test/hook', events: ['bill.unpaid_overdue'] });
    ctx.clock.now = local('2026-12-14T08:00');
    const bill = await request(ctx.app)
      .post('/api/admin/bills')
      .set(bearer(admin))
      .send({ tableId: f.t4, items: [{ name: 'Masala Chai', quantity: 2, unitPrice: '90.00' }] });
    expect(bill.status).toBe(201);
    ctx.clock.now = local('2026-12-14T10:00'); // 2h: not yet overdue (3h)
    expect((await runFlow(ctx.deps, 'UNPAID_BILL_ALERT', 'SCHEDULE')).actions).toBe(0);
    ctx.clock.now = local('2026-12-14T11:30');
    expect((await runFlow(ctx.deps, 'UNPAID_BILL_ALERT', 'SCHEDULE')).actions).toBe(1);
    expect((await runFlow(ctx.deps, 'UNPAID_BILL_ALERT', 'SCHEDULE')).actions).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM webhook_deliveries WHERE event_type = 'bill.unpaid_overdue'`)).toBe(1);
    const alert = await ctx.pool.query(`SELECT title, body FROM notifications WHERE event_type = 'UNPAID_BILL_ALERT'`);
    expect(alert.rows[0].body).toContain(bill.body.bill.billNumber);
  });
});

describe('automation settings', () => {
  it('validates configuration per flow and refuses to run a disabled flow', async () => {
    const bad = await request(ctx.app)
      .patch('/api/admin/automations/GUEST_REMINDER')
      .set(bearer(admin))
      .send({ config: { hoursBefore: 500 } });
    expect(bad.status).toBe(422);
    const ok = await request(ctx.app)
      .patch('/api/admin/automations/GUEST_REMINDER')
      .set(bearer(admin))
      .send({ enabled: false, config: { hoursBefore: 12 } });
    expect(ok.status).toBe(200);
    expect((await runNow('GUEST_REMINDER')).status).toBe(409);
    expect((await runFlow(ctx.deps, 'GUEST_REMINDER', 'SCHEDULE')).status).toBe('SKIPPED');
    const list = await request(ctx.app).get('/api/admin/automations').set(bearer(admin));
    expect(list.body.flows.find((x: { key: string }) => x.key === 'GUEST_REMINDER')).toMatchObject({
      enabled: false,
      config: { hoursBefore: 12 },
    });
    expect((await request(ctx.app).get('/api/admin/automations').set(bearer(alice))).status).toBe(403);
    expect((await request(ctx.app).post('/api/admin/automations/NOPE/run').set(bearer(admin))).status).toBe(400);
  });
});
