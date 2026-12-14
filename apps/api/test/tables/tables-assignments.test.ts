import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { createUser, insertReservation, local, standardFixture } from '../helpers/fixtures.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let admin: string;
beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T12:00');
  f = await standardFixture(ctx.pool);
  admin = await loginAs(ctx.app, f.admin.email);
});

const getTable = async (id: number) => {
  const res = await request(ctx.app).get('/api/admin/tables').set(bearer(admin));
  return res.body.tables.find((t: { id: number }) => t.id === id);
};
const timeline = async (id: number) =>
  (await request(ctx.app).get(`/api/admin/tables/${id}/assignments`).set(bearer(admin))).body.assignments as Array<{
    id: number;
    waiterId: number;
    effectiveFrom: string;
    effectiveTo: string | null;
    state: string;
  }>;
const reassign = (tableId: number, body: object) =>
  request(ctx.app).post(`/api/admin/tables/${tableId}/assignments`).set(bearer(admin)).send(body);

describe('tables', () => {
  it('lists tables with their current waiter and version', async () => {
    const t = await getTable(f.t4);
    expect(t).toMatchObject({ tableNumber: 2, capacity: 4, isActive: true, currentWaiter: { id: f.waiter1.id } });
    expect(t.version).toBeTypeOf('number');
  });

  it('creates a table together with its first waiter assignment', async () => {
    const res = await request(ctx.app)
      .post('/api/admin/tables')
      .set(bearer(admin))
      .send({ tableNumber: 9, name: 'T09', capacity: 4, waiterId: f.waiter2.id });
    expect(res.status).toBe(201);
    expect((await getTable(res.body.table.id)).currentWaiter.id).toBe(f.waiter2.id);
  });

  it('rejects a non-waiter as the assigned waiter', async () => {
    const res = await request(ctx.app)
      .post('/api/admin/tables')
      .set(bearer(admin))
      .send({ tableNumber: 9, name: 'T09', capacity: 4, waiterId: f.alice.id });
    expect(res.status).toBe(422);
    expect((await ctx.pool.query(`SELECT 1 FROM dining_tables WHERE table_number = 9`)).rowCount).toBe(0);
  });

  it('blocks capacity reductions that would invalidate a future reservation, allows increases', async () => {
    await insertReservation(ctx.pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      partySize: 4,
      start: local('2026-12-20T19:00'),
      end: local('2026-12-20T21:00'),
    });
    const down = await request(ctx.app).patch(`/api/admin/tables/${f.t4}`).set(bearer(admin)).send({ capacity: 2 });
    expect(down.status).toBe(409);
    expect(down.body.error.code).toBe('CAPACITY_CONFLICT');
    const up = await request(ctx.app).patch(`/api/admin/tables/${f.t4}`).set(bearer(admin)).send({ capacity: 6 });
    expect(up.status).toBe(200);
  });

  it('blocks deactivation while future confirmed reservations exist; past/cancelled do not block', async () => {
    await insertReservation(ctx.pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      start: local('2026-11-20T19:00'),
      end: local('2026-11-20T21:00'),
    });
    const future = await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t4,
      start: local('2026-12-20T19:00'),
      end: local('2026-12-20T21:00'),
    });
    const t = await getTable(f.t4);
    const blocked = await request(ctx.app)
      .post(`/api/admin/tables/${f.t4}/deactivate`)
      .set(bearer(admin))
      .send({ expectedVersion: t.version });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('TABLE_HAS_RESERVATIONS');
    expect(blocked.body.error.details.reservations[0].id).toBe(future);

    await ctx.pool.query(`UPDATE reservations SET status = 'CANCELLED', cancelled_at = now() WHERE id = $1`, [future]);
    const ok = await request(ctx.app).post(`/api/admin/tables/${f.t4}/deactivate`).set(bearer(admin)).send({ expectedVersion: t.version });
    expect(ok.status).toBe(200);
    const after = await getTable(f.t4);
    expect(after.isActive).toBe(false);
    expect(after.currentWaiter).toBeNull();
    // History preserved: the old assignment now ends at "now".
    const tl = await timeline(f.t4);
    expect(tl).toHaveLength(1);
    expect(new Date(tl[0]!.effectiveTo!).getTime()).toBe(ctx.clock.now.getTime());

    const re = await request(ctx.app).post(`/api/admin/tables/${f.t4}/activate`).set(bearer(admin)).send({ waiterId: f.waiter2.id });
    expect(re.status).toBe(200);
    expect((await getTable(f.t4)).currentWaiter.id).toBe(f.waiter2.id);
  });
});

describe('waiter assignments', () => {
  it('reassigns now: old period ends exactly when the new one starts', async () => {
    const t = await getTable(f.t4);
    const res = await reassign(f.t4, { waiterId: f.waiter2.id, expectedVersion: t.version });
    expect(res.status).toBe(200);
    const tl = await timeline(f.t4);
    expect(tl).toHaveLength(2);
    expect(tl[0]!.effectiveTo).toBe(tl[1]!.effectiveFrom);
    expect(tl[1]).toMatchObject({ waiterId: f.waiter2.id, effectiveTo: null, state: 'CURRENT' });
  });

  it('rejects stale versions with 409 and backdating with 422', async () => {
    const t = await getTable(f.t4);
    const stale = await reassign(f.t4, { waiterId: f.waiter2.id, expectedVersion: t.version + 5 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');
    const back = await reassign(f.t4, {
      waiterId: f.waiter2.id,
      expectedVersion: t.version,
      effectiveFrom: '2026-12-01T00:00:00+05:30',
    });
    expect(back.status).toBe(422);
    expect(back.body.error.code).toBe('BACKDATING_NOT_ALLOWED');
  });

  it('supports future scheduling and inserting before an existing scheduled assignment', async () => {
    const waiter3 = await createUser(ctx.pool, 'WAITER');
    let t = await getTable(f.t4);
    expect(
      (await reassign(f.t4, { waiterId: f.waiter2.id, expectedVersion: t.version, effectiveFrom: '2026-12-20T00:00:00+05:30' })).status,
    ).toBe(200);
    expect((await getTable(f.t4)).currentWaiter.id).toBe(f.waiter1.id); // not effective yet

    t = await getTable(f.t4);
    expect(
      (await reassign(f.t4, { waiterId: waiter3.id, expectedVersion: t.version, effectiveFrom: '2026-12-17T00:00:00+05:30' })).status,
    ).toBe(200);
    const tl = await timeline(f.t4);
    expect(tl.map((a) => a.waiterId)).toEqual([f.waiter1.id, waiter3.id, f.waiter2.id]);
    expect(tl[1]!.effectiveTo).toBe(tl[2]!.effectiveFrom); // ends where the scheduled one begins

    // Time passes: the scheduled assignment becomes current without any scheduler.
    ctx.clock.now = local('2026-12-21T10:00');
    expect((await getTable(f.t4)).currentWaiter.id).toBe(f.waiter2.id);
  });

  it('cancels a scheduled assignment without leaving a coverage gap', async () => {
    let t = await getTable(f.t4);
    await reassign(f.t4, { waiterId: f.waiter2.id, expectedVersion: t.version, effectiveFrom: '2026-12-20T00:00:00+05:30' });
    const scheduled = (await timeline(f.t4))[1]!;
    t = await getTable(f.t4);
    const res = await request(ctx.app)
      .post(`/api/admin/assignments/${scheduled.id}/cancel`)
      .set(bearer(admin))
      .send({ expectedVersion: t.version });
    expect(res.status).toBe(200);
    const tl = await timeline(f.t4);
    expect(tl).toHaveLength(1);
    expect(tl[0]).toMatchObject({ waiterId: f.waiter1.id, effectiveTo: null });
  });

  it('swaps two tables atomically, and rolls back entirely if one side is stale', async () => {
    const a = await getTable(f.t4); // waiter1
    const b = await getTable(f.t6); // waiter2
    const bad = await request(ctx.app)
      .post('/api/admin/assignments/swap')
      .set(bearer(admin))
      .send({ tableAId: f.t4, tableBId: f.t6, expectedVersionA: a.version, expectedVersionB: b.version + 1 });
    expect(bad.status).toBe(409);
    expect((await getTable(f.t4)).currentWaiter.id).toBe(f.waiter1.id);
    expect(await timeline(f.t4)).toHaveLength(1);

    const ok = await request(ctx.app)
      .post('/api/admin/assignments/swap')
      .set(bearer(admin))
      .send({ tableAId: f.t4, tableBId: f.t6, expectedVersionA: a.version, expectedVersionB: b.version });
    expect(ok.status).toBe(200);
    expect((await getTable(f.t4)).currentWaiter.id).toBe(f.waiter2.id);
    expect((await getTable(f.t6)).currentWaiter.id).toBe(f.waiter1.id);
  });

  it('lets exactly one of two concurrent changes with the same expected version win', async () => {
    const waiter3 = await createUser(ctx.pool, 'WAITER');
    const t = await getTable(f.t4);
    const results = await Promise.all([
      reassign(f.t4, { waiterId: f.waiter2.id, expectedVersion: t.version }),
      reassign(f.t4, { waiterId: waiter3.id, expectedVersion: t.version }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await timeline(f.t4)).toHaveLength(2);
  });
});

describe('staff', () => {
  it('blocks deactivating a waiter who still has current or future assignments', async () => {
    const res = await request(ctx.app).post(`/api/admin/staff/${f.waiter1.id}/deactivate`).set(bearer(admin));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('WAITER_HAS_ASSIGNMENTS');
  });

  it('deactivates a waiter without assignments and revokes their access', async () => {
    const waiter3 = await createUser(ctx.pool, 'WAITER');
    const token = await loginAs(ctx.app, waiter3.email);
    expect((await request(ctx.app).post(`/api/admin/staff/${waiter3.id}/deactivate`).set(bearer(admin))).status).toBe(200);
    expect((await request(ctx.app).get('/api/auth/me').set(bearer(token))).status).toBe(401);
  });

  it('never deactivates the last active admin', async () => {
    const res = await request(ctx.app).post(`/api/admin/staff/${f.admin.id}/deactivate`).set(bearer(admin));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LAST_ADMIN');
  });

  it('creates staff accounts and shows workload warnings', async () => {
    const res = await request(ctx.app)
      .post('/api/admin/staff')
      .set(bearer(admin))
      .send({ email: 'new.waiter@example.test', password: 'waiter-pass-1', fullName: 'New Waiter', role: 'WAITER' });
    expect(res.status).toBe(201);
    const list = await request(ctx.app).get('/api/admin/staff').set(bearer(admin));
    const w1 = list.body.staff.find((s: { id: number }) => s.id === f.waiter1.id);
    expect(w1).toMatchObject({ currentTableCount: 2, workloadWarning: true });
  });

  it('is admin-only (403 for waiters and customers)', async () => {
    const waiter = await loginAs(ctx.app, f.waiter1.email);
    const customer = await loginAs(ctx.app, f.alice.email);
    expect((await request(ctx.app).get('/api/admin/tables').set(bearer(waiter))).status).toBe(403);
    expect((await request(ctx.app).get('/api/admin/staff').set(bearer(customer))).status).toBe(403);
  });
});

describe('waiter view of own tables', () => {
  it('shows current tables and historical assignments after a swap', async () => {
    const a = await getTable(f.t4);
    const b = await getTable(f.t6);
    await request(ctx.app)
      .post('/api/admin/assignments/swap')
      .set(bearer(admin))
      .send({ tableAId: f.t4, tableBId: f.t6, expectedVersionA: a.version, expectedVersionB: b.version });
    const token = await loginAs(ctx.app, f.waiter1.email);
    const res = await request(ctx.app).get('/api/waiter/tables').set(bearer(token));
    expect(res.status).toBe(200);
    expect(res.body.current.map((t: { tableId: number }) => t.tableId).sort()).toEqual([f.t2, f.t6].sort());
    expect(res.body.history.some((h: { tableId: number }) => h.tableId === f.t4)).toBe(true);
  });
});
