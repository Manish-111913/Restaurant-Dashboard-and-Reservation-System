import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { insertReservation, local, standardFixture } from '../helpers/fixtures.js';
import { computeBill } from '../../src/lib/money.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let admin: string;
beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T20:00');
  f = await standardFixture(ctx.pool);
  admin = await loginAs(ctx.app, f.admin.email);
});

const items = [
  { name: 'Paneer Tikka', quantity: 2, unitPrice: '280.00' },
  { name: 'Garlic Naan', quantity: 3, unitPrice: '60.50' },
];
const createBill = (body: object, token = admin) => request(ctx.app).post('/api/admin/bills').set(bearer(token)).send(body);

describe('money', () => {
  it('rounds tax once per bill, half-up, with exact decimals', () => {
    expect(computeBill([{ name: 'x', quantity: 1, unitPrice: '10.10' }], '5.00')).toMatchObject({
      subtotal: '10.10',
      taxAmount: '0.51',
      totalAmount: '10.61',
    });
    // 0.1 + 0.2 style float traps do not apply.
    const b = computeBill(
      [
        { name: 'a', quantity: 1, unitPrice: '0.10' },
        { name: 'b', quantity: 1, unitPrice: '0.20' },
      ],
      '0',
    );
    expect(b.subtotal).toBe('0.30');
  });

  it('rejects amounts that overflow NUMERIC(12,2)', () => {
    expect(() => computeBill([{ name: 'x', quantity: 1000, unitPrice: '9999999999.00' }], '5')).toThrow(/too large/i);
  });
});

describe('creating bills', () => {
  it('calculates totals on the server and snapshots items, waiter and table', async () => {
    const res = await createBill({ tableId: f.t4, items });
    expect(res.status).toBe(201);
    expect(res.body.bill).toMatchObject({
      status: 'UNPAID',
      subtotal: '741.50',
      taxRatePercent: '5.00',
      taxAmount: '37.08',
      totalAmount: '778.58',
      table: { id: f.t4 },
      waiter: { id: f.waiter1.id },
    });
    expect(res.body.bill.items).toEqual([
      { lineNo: 1, name: 'Paneer Tikka', quantity: 2, unitPrice: '280.00', lineTotal: '560.00', menuItemId: null },
      { lineNo: 2, name: 'Garlic Naan', quantity: 3, unitPrice: '60.50', lineTotal: '181.50', menuItemId: null },
    ]);
  });

  it('rejects invalid money input instead of rounding it', async () => {
    expect((await createBill({ tableId: f.t4, items: [{ name: 'x', quantity: 1, unitPrice: '10.123' }] })).status).toBe(400);
    expect((await createBill({ tableId: f.t4, items: [{ name: 'x', quantity: 0, unitPrice: '10.00' }] })).status).toBe(400);
    expect((await createBill({ tableId: f.t4, items: [{ name: 'x', quantity: 1, unitPrice: 10 }] })).status).toBe(400);
    const big = await createBill({ tableId: f.t4, items: [{ name: 'x', quantity: 1000, unitPrice: '9999999999.00' }] });
    expect(big.status).toBe(422);
    expect(big.body.error.code).toBe('AMOUNT_TOO_LARGE');
  });

  it('attributes bills to the waiter effective at issuance, unaffected by later changes', async () => {
    const before = (await createBill({ tableId: f.t4, items })).body.bill;
    const tables = await request(ctx.app).get('/api/admin/tables').set(bearer(admin));
    const t4 = tables.body.tables.find((t: { id: number }) => t.id === f.t4);
    await request(ctx.app)
      .post(`/api/admin/tables/${f.t4}/assignments`)
      .set(bearer(admin))
      .send({ waiterId: f.waiter2.id, expectedVersion: t4.version });
    ctx.clock.now = local('2026-12-14T20:05');
    const after = (await createBill({ tableId: f.t4, items })).body.bill;
    expect(before.waiter.id).toBe(f.waiter1.id);
    expect(after.waiter.id).toBe(f.waiter2.id);
    const reread = await request(ctx.app).get(`/api/bills/${before.id}`).set(bearer(admin));
    expect(reread.body.bill.waiter.id).toBe(f.waiter1.id);
  });

  it('validates the optional reservation link', async () => {
    const onT6 = await insertReservation(ctx.pool, {
      customerId: f.alice.id,
      tableId: f.t6,
      start: local('2026-12-14T19:00'),
      end: local('2026-12-14T21:00'),
    });
    const mismatch = await createBill({ tableId: f.t4, reservationId: onT6, items });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error.code).toBe('RESERVATION_TABLE_MISMATCH');
    expect((await createBill({ tableId: f.t6, reservationId: onT6, items })).status).toBe(201);
    const cancelled = await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t4,
      start: local('2026-12-14T18:00'),
      end: local('2026-12-14T20:00'),
      status: 'CANCELLED',
    });
    expect((await createBill({ tableId: f.t4, reservationId: cancelled, items })).body.error.code).toBe('RESERVATION_NOT_CONFIRMED');
  });

  it('refuses bills for a table without a waiter', async () => {
    const tables = await request(ctx.app).get('/api/admin/tables').set(bearer(admin));
    const t2 = tables.body.tables.find((t: { id: number }) => t.id === f.t2);
    await request(ctx.app).post(`/api/admin/tables/${f.t2}/deactivate`).set(bearer(admin)).send({ expectedVersion: t2.version });
    const res = await createBill({ tableId: f.t2, items });
    expect(res.status).toBe(409);
  });
});

describe('bill status lifecycle', () => {
  it('allows only UNPAID → PAID and UNPAID → VOIDED', async () => {
    const b1 = (await createBill({ tableId: f.t4, items })).body.bill;
    const paid = await request(ctx.app).post(`/api/admin/bills/${b1.id}/pay`).set(bearer(admin));
    expect(paid.status).toBe(200);
    expect(paid.body.bill.status).toBe('PAID');
    expect(paid.body.bill.paidAt).toBe('2026-12-14T20:00:00.000+05:30');
    expect((await request(ctx.app).post(`/api/admin/bills/${b1.id}/pay`).set(bearer(admin))).status).toBe(409);
    const voidPaid = await request(ctx.app)
      .post(`/api/admin/bills/${b1.id}/void`)
      .set(bearer(admin))
      .send({ reason: 'Customer complaint' });
    expect(voidPaid.status).toBe(409);
    expect(voidPaid.body.error.code).toBe('INVALID_TRANSITION');

    const b2 = (await createBill({ tableId: f.t4, items })).body.bill;
    expect((await request(ctx.app).post(`/api/admin/bills/${b2.id}/void`).set(bearer(admin)).send({})).status).toBe(400);
    const voided = await request(ctx.app).post(`/api/admin/bills/${b2.id}/void`).set(bearer(admin)).send({ reason: 'Entered twice' });
    expect(voided.body.bill).toMatchObject({ status: 'VOIDED', voidReason: 'Entered twice' });
  });

  it('lets only one of a concurrent pay and void succeed', async () => {
    const b = (await createBill({ tableId: f.t4, items })).body.bill;
    const results = await Promise.all([
      request(ctx.app).post(`/api/admin/bills/${b.id}/pay`).set(bearer(admin)),
      request(ctx.app).post(`/api/admin/bills/${b.id}/void`).set(bearer(admin)).send({ reason: 'Race test' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('bill access', () => {
  it('scopes waiters to bills stored with their name; customers see only bills for their own bookings', async () => {
    const mine = (await createBill({ tableId: f.t4, items })).body.bill; // waiter1
    const theirs = (await createBill({ tableId: f.t6, items })).body.bill; // waiter2
    const w1 = await loginAs(ctx.app, f.waiter1.email);
    const list = await request(ctx.app).get('/api/bills').set(bearer(w1));
    expect(list.body.bills.map((b: { id: number }) => b.id)).toEqual([mine.id]);
    expect((await request(ctx.app).get(`/api/bills/${theirs.id}`).set(bearer(w1))).status).toBe(404);
    expect((await request(ctx.app).post(`/api/admin/bills/${mine.id}/pay`).set(bearer(w1))).status).toBe(403);
    const alice = await loginAs(ctx.app, f.alice.email);
    const aliceList = await request(ctx.app).get('/api/bills').set(bearer(alice));
    expect(aliceList.status).toBe(200);
    expect(aliceList.body.bills).toEqual([]); // walk-in bills belong to no customer
    expect((await request(ctx.app).get(`/api/bills/${mine.id}`).set(bearer(alice))).status).toBe(404);
  });
});
