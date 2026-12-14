import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { insertReservation, local, standardFixture } from '../helpers/fixtures.js';
import { floorStatus } from '../../src/modules/floor.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let admin: string;
let alice: string;
let k = 0;

beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T12:00');
  f = await standardFixture(ctx.pool);
  [admin, alice] = await Promise.all([loginAs(ctx.app, f.admin.email), loginAs(ctx.app, f.alice.email)]);
});

describe('floor status rules', () => {
  const at = local('2026-12-14T19:00');
  const plus = (min: number) => new Date(at.getTime() + min * 60_000);
  it('derives each status', () => {
    expect(floorStatus({ at, currentEndsAt: null, nextStartsAt: null, unpaidIssuedAt: null })).toBe('AVAILABLE');
    expect(floorStatus({ at, currentEndsAt: null, nextStartsAt: plus(45), unpaidIssuedAt: null })).toBe('RESERVED');
    expect(floorStatus({ at, currentEndsAt: null, nextStartsAt: plus(90), unpaidIssuedAt: null })).toBe('AVAILABLE');
    expect(floorStatus({ at, currentEndsAt: plus(80), nextStartsAt: null, unpaidIssuedAt: null })).toBe('OCCUPIED');
    expect(floorStatus({ at, currentEndsAt: plus(20), nextStartsAt: null, unpaidIssuedAt: null })).toBe('AVAILABLE_SOON');
    expect(floorStatus({ at, currentEndsAt: plus(20), nextStartsAt: null, unpaidIssuedAt: plus(-10) })).toBe('BILLED');
    expect(floorStatus({ at, currentEndsAt: null, nextStartsAt: null, unpaidIssuedAt: plus(-600) })).toBe('AVAILABLE');
    // Booked for now but not checked in yet: the table is held for the expected guest.
    expect(floorStatus({ at, currentEndsAt: plus(80), currentSeated: false, nextStartsAt: null, unpaidIssuedAt: null })).toBe('RESERVED');
  });
});

describe('GET /api/floor', () => {
  it('shows live table status for admins', async () => {
    const seated = await insertReservation(ctx.pool, {
      customerId: f.alice.id,
      tableId: f.t2,
      start: local('2026-12-14T18:00'),
      end: local('2026-12-14T20:00'),
    });
    await ctx.pool.query(`UPDATE reservations SET seated_at = $2 WHERE id = $1`, [seated, local('2026-12-14T18:05')]);
    await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t4,
      start: local('2026-12-14T19:40'),
      end: local('2026-12-14T21:40'),
    });
    const res = await request(ctx.app).get('/api/floor').query({ at: '2026-12-14T19:00:00+05:30' }).set(bearer(admin));
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.tables.map((t: { id: number }) => [t.id, t]));
    expect(byId[f.t2]).toMatchObject({ status: 'OCCUPIED', current: { guestName: 'Alice Customer', partySize: 2 } });
    expect(byId[f.t4]).toMatchObject({ status: 'RESERVED', next: { guestName: 'Bob Customer' } });
    expect(byId[f.t6]).toMatchObject({ status: 'AVAILABLE', area: 'Main Hall' });
    expect(res.body.counts).toMatchObject({ OCCUPIED: 1, RESERVED: 1, AVAILABLE: 1 });
  });

  it('marks a table BILLED while its bill is unpaid', async () => {
    ctx.clock.now = local('2026-12-14T13:00');
    const bill = await request(ctx.app)
      .post('/api/admin/bills')
      .set(bearer(admin))
      .send({ tableId: f.t6, items: [{ name: 'Thali', quantity: 1, unitPrice: '450.00' }] });
    expect(bill.status).toBe(201);
    const res = await request(ctx.app).get('/api/floor').set(bearer(admin));
    expect(res.body.tables.find((t: { id: number }) => t.id === f.t6)).toMatchObject({
      status: 'BILLED',
      unpaidBill: { billNumber: bill.body.bill.billNumber },
    });

    // A day later the bill is still unpaid (it stays on the Bills page), but it no longer sits on the table.
    ctx.clock.now = local('2026-12-15T13:00');
    const later = await request(ctx.app).get('/api/floor').set(bearer(admin));
    expect(later.body.tables.find((t: { id: number }) => t.id === f.t6)).toMatchObject({ status: 'AVAILABLE', unpaidBill: null });
  });

  it('limits waiters to their current tables and refuses customers', async () => {
    const waiter2 = await loginAs(ctx.app, f.waiter2.email);
    const res = await request(ctx.app).get('/api/floor').set(bearer(waiter2));
    expect(res.status).toBe(200);
    expect(res.body.tables.map((t: { id: number }) => t.id)).toEqual([f.t6]);
    expect((await request(ctx.app).get('/api/floor').set(bearer(alice))).status).toBe(403);
  });
});

describe('GET /api/availability/day', () => {
  const day = (q: Record<string, unknown>, token = alice) => request(ctx.app).get('/api/availability/day').query(q).set(bearer(token));

  it('lists every start slot with the number of free suitable tables', async () => {
    const res = await day({ date: '2026-12-20', partySize: 4 });
    expect(res.status).toBe(200);
    expect(res.body.slots[0]).toMatchObject({ time: '12:00', shift: 'LUNCH', available: 2, bookable: true });
    expect(res.body.slots.at(-1)).toMatchObject({ time: '21:00', shift: 'DINNER' });
    expect(res.body.slots).toHaveLength(19);
    const book = await request(ctx.app)
      .post('/api/reservations')
      .set(bearer(alice))
      .set('Idempotency-Key', `day-${++k}-${Date.now()}`)
      .send({ tableId: f.t4, date: '2026-12-20', time: '19:00', partySize: 4 });
    expect(book.status).toBe(201);
    const after = await day({ date: '2026-12-20', partySize: 4 });
    const at = (t: string) => after.body.slots.find((s: { time: string }) => s.time === t);
    expect(at('17:00').available).toBe(2); // 17:00–19:00 only touches 19:00 (half-open ranges)
    expect(at('17:30').available).toBe(1); // 17:30–19:30 overlaps 19:00–21:00
    expect(at('19:00').available).toBe(1);
    expect(at('20:30').available).toBe(1);
    expect(at('21:00').available).toBe(2);
    // The guest's own booking does not block their own change.
    const own = await day({ date: '2026-12-20', partySize: 4, excludeReservationId: book.body.reservation.id });
    expect(own.body.slots.find((s: { time: string }) => s.time === '19:00').available).toBe(2);
  });

  it('marks past and too-soon slots unbookable and full slots as fully booked', async () => {
    const today = await day({ date: '2026-12-14', partySize: 2 });
    const at = (t: string) => today.body.slots.find((s: { time: string }) => s.time === t);
    expect(at('12:00')).toMatchObject({ bookable: false, reason: 'TOO_SOON' });
    expect(at('13:00')).toMatchObject({ bookable: true });
    const big = await day({ date: '2026-12-20', partySize: 7 });
    expect(big.status).toBe(422);
  });
});
