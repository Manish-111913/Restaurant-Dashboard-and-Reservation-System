import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { createUser, insertReservation, local, standardFixture } from '../helpers/fixtures.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let alice: string;
let bob: string;
let admin: string;
let keySeq = 0;
const key = () => `test-key-${Date.now()}-${++keySeq}`;

beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T12:00'); // "today" in the restaurant
  f = await standardFixture(ctx.pool);
  [alice, bob, admin] = await Promise.all([
    loginAs(ctx.app, f.alice.email),
    loginAs(ctx.app, f.bob.email),
    loginAs(ctx.app, f.admin.email),
  ]);
});

const availability = (token: string, q: Record<string, string | number>) =>
  request(ctx.app).get('/api/availability').query(q).set(bearer(token));
const book = (token: string, body: object, idemKey: string | null = key()) => {
  const r = request(ctx.app).post('/api/reservations').set(bearer(token));
  if (idemKey) r.set('Idempotency-Key', idemKey);
  return r.send(body);
};
const slot = { date: '2026-12-20', time: '19:00' };
const count = async (sql: string, params: unknown[] = []) => Number((await ctx.pool.query(sql, params)).rows[0].count);

describe('availability', () => {
  it('shows only tables with enough seats, best fit first and recommended', async () => {
    const res = await availability(alice, { ...slot, partySize: 4 });
    expect(res.status).toBe(200);
    expect(res.body.tables.map((t: { id: number }) => t.id)).toEqual([f.t4, f.t6]);
    expect(res.body.tables[0].recommended).toBe(true);
    expect(res.body.tables[1].recommended).toBe(false);
    expect(Object.keys(res.body.tables[0]).sort()).toEqual(['area', 'capacity', 'id', 'name', 'recommended', 'tableNumber']);
    expect(res.body).toMatchObject({ startsAt: '2026-12-20T19:00:00.000+05:30', endsAt: '2026-12-20T21:00:00.000+05:30' });
  });

  it('excludes tables with an overlapping confirmed booking but not cancelled ones', async () => {
    await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t4,
      start: local('2026-12-20T18:00'),
      end: local('2026-12-20T20:00'),
    });
    await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t6,
      start: local('2026-12-20T19:00'),
      end: local('2026-12-20T21:00'),
      status: 'CANCELLED',
    });
    const res = await availability(alice, { ...slot, partySize: 4 });
    expect(res.body.tables.map((t: { id: number }) => t.id)).toEqual([f.t6]);
    // Back-to-back: 20:00 on t4 is free again.
    const later = await availability(alice, { date: '2026-12-20', time: '20:00', partySize: 4 });
    expect(later.body.tables.map((t: { id: number }) => t.id)).toContain(f.t4);
  });

  it('rejects parties larger than the largest active table', async () => {
    const res = await availability(alice, { ...slot, partySize: 7 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PARTY_TOO_LARGE');
  });

  it.each([
    ['21:30', 'OUTSIDE_OPENING_HOURS'],
    ['11:30', 'OUTSIDE_OPENING_HOURS'],
    ['19:15', 'INVALID_SLOT'],
  ])('rejects %s (%s)', async (time, code) => {
    const res = await availability(alice, { date: '2026-12-20', time, partySize: 2 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe(code);
  });

  it('enforces notice, advance window and real calendar dates', async () => {
    expect((await availability(alice, { date: '2026-12-14', time: '12:00', partySize: 2 })).body.error.code).toBe('TOO_SOON');
    expect((await availability(alice, { date: '2026-12-14', time: '12:30', partySize: 2 })).status).toBe(200);
    expect((await availability(alice, { date: '2027-02-13', time: '19:00', partySize: 2 })).body.error.code).toBe('TOO_FAR_AHEAD');
    expect((await availability(alice, { date: '2027-02-30', time: '19:00', partySize: 2 })).body.error.code).toBe('INVALID_DATE_TIME');
  });

  it('computes the latest start from the configured duration', async () => {
    expect((await availability(alice, { date: '2026-12-20', time: '21:00', partySize: 2 })).status).toBe(200);
    await request(ctx.app).patch('/api/admin/settings').set(bearer(admin)).send({ defaultDurationMinutes: 150 });
    expect((await availability(alice, { date: '2026-12-20', time: '21:00', partySize: 2 })).body.error.code).toBe('OUTSIDE_OPENING_HOURS');
    expect((await availability(alice, { date: '2026-12-20', time: '20:30', partySize: 2 })).status).toBe(200);
  });
});

describe('booking', () => {
  it('creates a confirmed reservation with notification and outbox rows in one transaction', async () => {
    const res = await book(alice, { tableId: f.t4, ...slot, partySize: 3 });
    expect(res.status).toBe(201);
    expect(res.body.reservation).toMatchObject({
      tableId: f.t4,
      partySize: 3,
      status: 'CONFIRMED',
      displayState: 'UPCOMING',
      durationMinutes: 120,
      startsAt: '2026-12-20T19:00:00.000+05:30',
      endsAt: '2026-12-20T21:00:00.000+05:30',
    });
    const id = res.body.reservation.id;
    expect(await count(`SELECT count(*) FROM notifications WHERE reservation_id = $1 AND event_type = 'RESERVATION_CONFIRMED'`, [id])).toBe(
      1,
    );
    expect(
      await count(`SELECT count(*) FROM email_outbox WHERE event_type = 'RESERVATION_CONFIRMED' AND recipient = $1`, [f.alice.email]),
    ).toBe(1);
  });

  it('rejects a party larger than the chosen table', async () => {
    const res = await book(alice, { tableId: f.t2, ...slot, partySize: 4 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CAPACITY_EXCEEDED');
  });

  it('requires an Idempotency-Key header', async () => {
    const res = await book(alice, { tableId: f.t4, ...slot, partySize: 2 }, null);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('only lets customers create reservations (403 for admin and waiter)', async () => {
    const waiter = await loginAs(ctx.app, f.waiter1.email);
    expect((await book(admin, { tableId: f.t4, ...slot, partySize: 2 })).status).toBe(403);
    expect((await book(waiter, { tableId: f.t4, ...slot, partySize: 2 })).status).toBe(403);
  });
});

describe('duplicates and concurrency', () => {
  it('replays the original result for a repeated key, without a second reservation', async () => {
    const k = key();
    const first = await book(alice, { tableId: f.t4, ...slot, partySize: 2 }, k);
    const second = await book(alice, { tableId: f.t4, ...slot, partySize: 2 }, k);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await count(`SELECT count(*) FROM reservations`)).toBe(1);
    expect(await count(`SELECT count(*) FROM email_outbox`)).toBe(1);
  });

  it('rejects the same key with a different body (422)', async () => {
    const k = key();
    await book(alice, { tableId: f.t4, ...slot, partySize: 2 }, k);
    const res = await book(alice, { tableId: f.t6, ...slot, partySize: 2 }, k);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('handles a burst of identical requests (double-click) as one booking', async () => {
    const k = key();
    const results = await Promise.all(Array.from({ length: 5 }, () => book(alice, { tableId: f.t4, ...slot, partySize: 2 }, k)));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.reservation.id)).size).toBe(1);
    expect(await count(`SELECT count(*) FROM reservations`)).toBe(1);
  });

  it('lets exactly one of many simultaneous customers book the same table and time', async () => {
    const customers = await Promise.all(Array.from({ length: 8 }, () => createUser(ctx.pool, 'CUSTOMER')));
    const tokens = await Promise.all(customers.map((c) => loginAs(ctx.app, c.email)));
    const results = await Promise.all(tokens.map((t) => book(t, { tableId: f.t4, ...slot, partySize: 2 })));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(7);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('TABLE_NOT_AVAILABLE');
    expect(await count(`SELECT count(*) FROM reservations WHERE table_id = $1`, [f.t4])).toBe(1);
  });

  it('blocks one customer from holding two overlapping bookings', async () => {
    expect((await book(alice, { tableId: f.t4, ...slot, partySize: 2 })).status).toBe(201);
    const res = await book(alice, { tableId: f.t6, date: '2026-12-20', time: '20:00', partySize: 2 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CUSTOMER_OVERLAP');
  });

  it('treats an expired key as a new request, still subject to all validations', async () => {
    const k = key();
    await book(alice, { tableId: f.t4, ...slot, partySize: 2 }, k);
    await ctx.pool.query(`UPDATE idempotency_keys SET expires_at = now() - interval '1 minute'`);
    const res = await book(alice, { tableId: f.t4, ...slot, partySize: 2 }, k);
    expect(res.status).toBe(409); // not a replay; the overlap constraints still protect
  });
});

describe('changing and cancelling', () => {
  const create = async (body: object = { tableId: f.t4, ...slot, partySize: 2 }) => (await book(alice, body)).body.reservation;

  it('cancelling frees the table and is idempotent', async () => {
    const r = await create();
    const c1 = await request(ctx.app).post(`/api/reservations/${r.id}/cancel`).set(bearer(alice));
    expect(c1.status).toBe(200);
    expect(c1.body.reservation).toMatchObject({ status: 'CANCELLED', displayState: 'CANCELLED' });
    const c2 = await request(ctx.app).post(`/api/reservations/${r.id}/cancel`).set(bearer(alice));
    expect(c2.status).toBe(200);
    expect(await count(`SELECT count(*) FROM notifications WHERE event_type = 'RESERVATION_CANCELLED'`)).toBe(1);
    expect((await book(bob, { tableId: f.t4, ...slot, partySize: 2 })).status).toBe(201);
  });

  it('reschedules keeping the original duration even after the default changes', async () => {
    const r = await create();
    await request(ctx.app).patch('/api/admin/settings').set(bearer(admin)).send({ defaultDurationMinutes: 150 });
    const res = await request(ctx.app).patch(`/api/reservations/${r.id}`).set(bearer(alice)).send({ date: '2026-12-21', time: '20:00' });
    expect(res.status).toBe(200);
    expect(res.body.reservation).toMatchObject({
      durationMinutes: 120,
      startsAt: '2026-12-21T20:00:00.000+05:30',
      endsAt: '2026-12-21T22:00:00.000+05:30',
    });
    expect(await count(`SELECT count(*) FROM notifications WHERE event_type = 'RESERVATION_CHANGED'`)).toBe(1);
  });

  it('leaves the original untouched when a change fails (conflict or capacity)', async () => {
    const r = await create();
    await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t6,
      start: local('2026-12-20T19:00'),
      end: local('2026-12-20T21:00'),
    });
    const conflictRes = await request(ctx.app).patch(`/api/reservations/${r.id}`).set(bearer(alice)).send({ tableId: f.t6 });
    expect(conflictRes.status).toBe(409);
    const capacityRes = await request(ctx.app).patch(`/api/reservations/${r.id}`).set(bearer(alice)).send({ partySize: 5 });
    expect(capacityRes.status).toBe(422);
    const after = await request(ctx.app).get(`/api/reservations/${r.id}`).set(bearer(alice));
    expect(after.body.reservation).toMatchObject({ tableId: f.t4, partySize: 2, startsAt: r.startsAt, version: r.version });
  });

  it('changes table and party size together', async () => {
    const r = await create();
    const res = await request(ctx.app).patch(`/api/reservations/${r.id}`).set(bearer(alice)).send({ tableId: f.t6, partySize: 5 });
    expect(res.status).toBe(200);
    expect(res.body.reservation).toMatchObject({ tableId: f.t6, partySize: 5 });
  });

  it('locks reservations that have started', async () => {
    const r = await create();
    ctx.clock.now = local('2026-12-20T19:30');
    const mod = await request(ctx.app).patch(`/api/reservations/${r.id}`).set(bearer(alice)).send({ partySize: 3 });
    expect(mod.status).toBe(409);
    expect(mod.body.error.code).toBe('RESERVATION_STARTED');
    expect((await request(ctx.app).post(`/api/reservations/${r.id}/cancel`).set(bearer(alice))).status).toBe(409);
    const view = await request(ctx.app).get(`/api/reservations/${r.id}`).set(bearer(alice));
    expect(view.body.reservation.displayState).toBe('IN_PROGRESS');
    ctx.clock.now = local('2026-12-20T21:00');
    expect((await request(ctx.app).get(`/api/reservations/${r.id}`).set(bearer(alice))).body.reservation.displayState).toBe('PAST');
  });
});

describe('authorization', () => {
  it("hides other customers' reservations (404 on read, change and cancel)", async () => {
    const r = (await book(alice, { tableId: f.t4, ...slot, partySize: 2 })).body.reservation;
    expect((await request(ctx.app).get(`/api/reservations/${r.id}`).set(bearer(bob))).status).toBe(404);
    expect((await request(ctx.app).patch(`/api/reservations/${r.id}`).set(bearer(bob)).send({ partySize: 3 })).status).toBe(404);
    expect((await request(ctx.app).post(`/api/reservations/${r.id}/cancel`).set(bearer(bob))).status).toBe(404);
    const list = await request(ctx.app).get('/api/reservations').set(bearer(bob));
    expect(list.body.reservations).toHaveLength(0);
  });

  it('lets admins cancel any reservation but still applies business rules', async () => {
    const r = (await book(alice, { tableId: f.t4, ...slot, partySize: 2 })).body.reservation;
    const tooSoon = await request(ctx.app)
      .patch(`/api/reservations/${r.id}`)
      .set(bearer(admin))
      .send({ date: '2026-12-14', time: '12:00' });
    expect(tooSoon.status).toBe(422);
    expect((await request(ctx.app).post(`/api/reservations/${r.id}/cancel`).set(bearer(admin))).status).toBe(200);
  });

  it('shows waiters only reservations on their tables during their assignment, without contact details', async () => {
    const onT4 = (await book(alice, { tableId: f.t4, ...slot, partySize: 2 })).body.reservation; // waiter1's table
    await book(bob, { tableId: f.t6, ...slot, partySize: 2 }); // waiter2's table
    const w1 = await loginAs(ctx.app, f.waiter1.email);
    const list = await request(ctx.app).get('/api/reservations').set(bearer(w1));
    expect(list.body.reservations.map((r: { id: number }) => r.id)).toEqual([onT4.id]);
    expect(list.body.reservations[0].customer).toEqual({ fullName: 'Alice Customer' });
    expect(
      (
        await request(ctx.app)
          .get(`/api/reservations/${onT4.id + 1}`)
          .set(bearer(w1))
      ).status,
    ).toBe(404);
    expect((await request(ctx.app).post(`/api/reservations/${onT4.id}/cancel`).set(bearer(w1))).status).toBe(403);
  });

  it('follows the assignment at reservation start after a handover', async () => {
    const r = (await book(alice, { tableId: f.t4, ...slot, partySize: 2 })).body.reservation;
    // Hand t4 over to waiter2 from 2026-12-18; the 20 Dec booking now belongs to waiter2.
    const tables = await request(ctx.app).get('/api/admin/tables').set(bearer(admin));
    const t4 = tables.body.tables.find((t: { id: number }) => t.id === f.t4);
    await request(ctx.app)
      .post(`/api/admin/tables/${f.t4}/assignments`)
      .set(bearer(admin))
      .send({ waiterId: f.waiter2.id, expectedVersion: t4.version, effectiveFrom: '2026-12-18T00:00:00+05:30' });
    const w1 = await loginAs(ctx.app, f.waiter1.email);
    const w2 = await loginAs(ctx.app, f.waiter2.email);
    expect((await request(ctx.app).get(`/api/reservations/${r.id}`).set(bearer(w1))).status).toBe(404);
    expect((await request(ctx.app).get(`/api/reservations/${r.id}`).set(bearer(w2))).status).toBe(200);
  });
});

describe('failed database save', () => {
  it('rolls back everything and a retry with the same key succeeds', async () => {
    // Test-only fault injection: a trigger that makes the outbox insert fail (D13 rule 11).
    await ctx.pool.query(`
      CREATE OR REPLACE FUNCTION test_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated disk failure'; END $$;
      CREATE TRIGGER test_fail_outbox BEFORE INSERT ON email_outbox FOR EACH ROW EXECUTE FUNCTION test_fail_outbox();`);
    const k = key();
    try {
      const failed = await book(alice, { tableId: f.t4, ...slot, partySize: 2 }, k);
      expect(failed.status).toBe(500);
      expect(failed.body.error).toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(JSON.stringify(failed.body)).not.toContain('simulated disk failure'); // no internals leak
      expect(await count(`SELECT count(*) FROM reservations`)).toBe(0);
      expect(await count(`SELECT count(*) FROM notifications`)).toBe(0);
      expect(await count(`SELECT count(*) FROM idempotency_keys`)).toBe(0);
    } finally {
      await ctx.pool.query(`DROP TRIGGER IF EXISTS test_fail_outbox ON email_outbox; DROP FUNCTION IF EXISTS test_fail_outbox();`);
    }
    const retry = await book(alice, { tableId: f.t4, ...slot, partySize: 2 }, k);
    expect(retry.status).toBe(201);
  });
});
