import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { insertReservation, local, standardFixture } from '../helpers/fixtures.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let admin: string;
let waiter1: string;
let waiter2: string;
let alice: string;
let bob: string;
let paneer: number;
let naan: number;

const post = (path: string, token: string, body?: object) => request(ctx.app).post(`/api/${path}`).set(bearer(token)).send(body);
const get = (path: string, token: string) => request(ctx.app).get(`/api/${path}`).set(bearer(token));

/** Alice's 19:00–21:00 booking today on T02 (waiter1's 4-seat table). */
const aliceTonight = () =>
  insertReservation(ctx.pool, {
    customerId: f.alice.id,
    tableId: f.t4,
    start: local('2026-12-14T19:00'),
    end: local('2026-12-14T21:00'),
    partySize: 3,
  });

beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T18:30');
  f = await standardFixture(ctx.pool);
  [admin, waiter1, waiter2, alice, bob] = await Promise.all([
    loginAs(ctx.app, f.admin.email),
    loginAs(ctx.app, f.waiter1.email),
    loginAs(ctx.app, f.waiter2.email),
    loginAs(ctx.app, f.alice.email),
    loginAs(ctx.app, f.bob.email),
  ]);
  paneer = (await post('admin/menu', admin, { name: 'Paneer Tikka', category: 'Starters', price: '280.00' })).body.item.id;
  naan = (await post('admin/menu', admin, { name: 'Garlic Naan', category: 'Breads', price: '60.00' })).body.item.id;
});

describe('food menu', () => {
  it('is managed by admins and read by waiters (active dishes only)', async () => {
    expect((await post('admin/menu', admin, { name: 'garlic naan', category: 'Breads', price: '70.00' })).status).toBe(409);
    expect((await post('admin/menu', admin, { name: 'Kulfi', category: 'Desserts', price: '0' })).status).toBe(400);
    const edited = await request(ctx.app).patch(`/api/admin/menu/${naan}`).set(bearer(admin)).send({ price: '65.00', isActive: false });
    expect(edited.body.item).toMatchObject({ name: 'Garlic Naan', price: '65.00', isActive: false });

    expect((await get('menu', admin)).body.items).toHaveLength(2);
    expect((await get('menu', waiter1)).body.items.map((i: { name: string }) => i.name)).toEqual(['Paneer Tikka']);
    expect((await post('admin/menu', waiter1, { name: 'Tea', category: 'Drinks', price: '20.00' })).status).toBe(403);
    expect((await get('menu', alice)).status).toBe(403);
  });
});

describe('guest arrival', () => {
  it('checks a guest in from 3 hours before the booking, once, and then locks the booking', async () => {
    const id = await aliceTonight();
    ctx.clock.now = local('2026-12-14T15:59');
    expect((await post(`reservations/${id}/check-in`, waiter1)).body.error.code).toBe('TOO_EARLY');
    ctx.clock.now = local('2026-12-14T18:50'); // ten minutes early is fine
    const res = await post(`reservations/${id}/check-in`, waiter1);
    expect(res.status).toBe(200);
    expect(res.body.reservation).toMatchObject({ serviceState: 'SEATED', seatedAt: '2026-12-14T18:50:00.000+05:30' });
    expect((await post(`reservations/${id}/check-in`, admin)).body.error.code).toBe('ALREADY_SEATED');
    // The guest is at the table: they can no longer change or cancel the booking online.
    expect((await post(`reservations/${id}/cancel`, alice)).body.error.code).toBe('RESERVATION_STARTED');
    const events = await ctx.pool.query(`SELECT event_type FROM reservation_events WHERE reservation_id = $1`, [id]);
    expect(events.rows.map((r) => r.event_type)).toEqual(['SEATED']);
  });

  it('is limited to staff for that table', async () => {
    const id = await aliceTonight();
    expect((await post(`reservations/${id}/check-in`, alice)).status).toBe(403);
    expect((await post(`reservations/${id}/check-in`, waiter2)).status).toBe(404); // not waiter2's table
    expect((await post(`reservations/${id}/check-in`, admin)).status).toBe(200);
  });

  it('marks a no-show only after the booked time, and frees the table on the floor plan', async () => {
    const id = await aliceTonight();
    expect((await post(`reservations/${id}/no-show`, waiter1)).body.error.code).toBe('NOT_STARTED');
    ctx.clock.now = local('2026-12-14T19:20');
    const floorBefore = (await get('floor', admin)).body.tables.find((t: { id: number }) => t.id === f.t4);
    expect(floorBefore).toMatchObject({ status: 'RESERVED', current: { reservationId: id, seatedAt: null } });

    expect((await post(`reservations/${id}/no-show`, waiter1)).body.reservation.serviceState).toBe('NO_SHOW');
    expect((await post(`reservations/${id}/check-in`, waiter1)).body.error.code).toBe('MARKED_NO_SHOW');
    const floorAfter = (await get('floor', admin)).body.tables.find((t: { id: number }) => t.id === f.t4);
    expect(floorAfter).toMatchObject({ status: 'AVAILABLE', current: null });
  });

  it('seats the party on the floor plan and frees the table when they leave', async () => {
    const id = await aliceTonight();
    ctx.clock.now = local('2026-12-14T18:45');
    expect((await post(`reservations/${id}/complete`, waiter1)).body.error.code).toBe('NOT_SEATED');
    await post(`reservations/${id}/check-in`, waiter1);
    // Seated early: the table is taken even before the booked start.
    expect((await get('floor', waiter1)).body.tables.find((t: { id: number }) => t.id === f.t4)).toMatchObject({
      status: 'OCCUPIED',
      current: { reservationId: id, guestName: 'Alice Customer' },
    });
    ctx.clock.now = local('2026-12-14T20:15');
    expect((await post(`reservations/${id}/complete`, waiter1)).body.reservation).toMatchObject({ serviceState: 'COMPLETED' });
    expect((await get('floor', admin)).body.tables.find((t: { id: number }) => t.id === f.t4).status).toBe('AVAILABLE');
  });
});

describe('billing at the table', () => {
  const menuBill = (token: string, extra: object = {}) =>
    post('bills', token, {
      tableId: f.t4,
      items: [
        { menuItemId: paneer, quantity: 2 },
        { menuItemId: naan, quantity: 3 },
      ],
      ...extra,
    });

  it('lets a waiter bill their own table from the menu, with server prices snapshotted', async () => {
    const id = await aliceTonight();
    const res = await menuBill(waiter1, { reservationId: id });
    expect(res.status).toBe(201);
    expect(res.body.bill).toMatchObject({ subtotal: '740.00', taxAmount: '37.00', totalAmount: '777.00', waiter: { id: f.waiter1.id } });
    expect(res.body.bill.items).toEqual([
      { lineNo: 1, name: 'Paneer Tikka', quantity: 2, unitPrice: '280.00', lineTotal: '560.00', menuItemId: paneer },
      { lineNo: 2, name: 'Garlic Naan', quantity: 3, unitPrice: '60.00', lineTotal: '180.00', menuItemId: naan },
    ]);
    // A later price change never touches the issued bill.
    await request(ctx.app).patch(`/api/admin/menu/${paneer}`).set(bearer(admin)).send({ price: '300.00' });
    expect((await get(`bills/${res.body.bill.id}`, waiter1)).body.bill.totalAmount).toBe('777.00');
  });

  it("refuses another waiter's table, free-text lines from waiters and retired dishes", async () => {
    expect((await menuBill(waiter2)).status).toBe(404);
    const custom = await post('bills', waiter1, { tableId: f.t4, items: [{ name: 'Thali', quantity: 1, unitPrice: '450.00' }] });
    expect(custom.status).toBe(403);
    expect(custom.body.error.code).toBe('MENU_ITEMS_ONLY');
    await request(ctx.app).patch(`/api/admin/menu/${naan}`).set(bearer(admin)).send({ isActive: false });
    const retired = await menuBill(waiter1);
    expect(retired.status).toBe(422);
    expect(retired.body.error).toMatchObject({ code: 'MENU_ITEM_UNAVAILABLE', details: { menuItemIds: [naan] } });
    // Admins can still type a line in.
    expect((await post('bills', admin, { tableId: f.t4, items: [{ name: 'Thali', quantity: 1, unitPrice: '450.00' }] })).status).toBe(201);
  });

  it('keeps one open bill per party and none for a no-show', async () => {
    const id = await aliceTonight();
    expect((await menuBill(waiter1, { reservationId: id })).status).toBe(201);
    const second = await menuBill(admin, { reservationId: id });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('BILL_ALREADY_OPEN');

    const late = await insertReservation(ctx.pool, {
      customerId: f.bob.id,
      tableId: f.t2,
      start: local('2026-12-14T12:00'),
      end: local('2026-12-14T14:00'),
    });
    await post(`reservations/${late}/no-show`, waiter1);
    const ns = await post('bills', waiter1, { tableId: f.t2, reservationId: late, items: [{ menuItemId: naan, quantity: 1 }] });
    expect(ns.body.error.code).toBe('RESERVATION_NO_SHOW');
  });

  it('shows the bill to the guest who booked, and to nobody else', async () => {
    const id = await aliceTonight();
    const bill = (await menuBill(waiter1, { reservationId: id })).body.bill;
    const mine = await get('bills', alice);
    expect(mine.body.bills.map((b: { id: number }) => b.id)).toEqual([bill.id]);
    expect(mine.body.bills[0].payToken).toMatch(/^\d+\.[A-Za-z0-9_-]{24}$/);
    expect((await get(`bills/${bill.id}`, bob)).status).toBe(404);
    expect((await get('bills', bob)).body.bills).toEqual([]);
    const note = await ctx.pool.query(`SELECT title FROM notifications WHERE user_id = $1 AND event_type = 'BILL_ISSUED'`, [f.alice.id]);
    expect(note.rows).toEqual([{ title: 'Your bill is ready' }]);
  });

  it('lets the waiter record a card payment on their own bill; voiding stays with admins', async () => {
    const bill = (await menuBill(waiter1)).body.bill;
    expect((await post(`bills/${bill.id}/pay`, waiter2, { method: 'CARD' })).status).toBe(404);
    expect((await post(`admin/bills/${bill.id}/void`, waiter1, { reason: 'Wrong table' })).status).toBe(403);
    const paid = await post(`bills/${bill.id}/pay`, waiter1, { method: 'CARD' });
    expect(paid.body.bill).toMatchObject({ status: 'PAID', paymentMethod: 'CARD', payToken: null });
    expect((await post(`bills/${bill.id}/pay`, waiter1, { method: 'QR' })).status).toBe(400); // QR only via the pay page
  });
});

describe('pay by QR (simulated)', () => {
  const openBill = async () => {
    const id = await aliceTonight();
    return (
      await post('bills', waiter1, {
        tableId: f.t4,
        reservationId: id,
        items: [{ menuItemId: paneer, quantity: 1 }],
      })
    ).body.bill as { id: number; billNumber: string; payToken: string };
  };

  it('shows the bill without signing in, with no staff or guest details, and rejects forged links', async () => {
    const bill = await openBill();
    const res = await request(ctx.app).get(`/api/pay/${bill.payToken}`);
    expect(res.status).toBe(200);
    expect(res.body.bill).toEqual({
      billNumber: bill.billNumber,
      tableName: 'T02',
      issuedAt: '2026-12-14T18:30:00.000+05:30',
      items: [{ name: 'Paneer Tikka', quantity: 1, unitPrice: '280.00', lineTotal: '280.00' }],
      subtotal: '280.00',
      taxRatePercent: '5.00',
      taxAmount: '14.00',
      totalAmount: '294.00',
      status: 'UNPAID',
      paidAt: null,
      paymentMethod: null,
    });
    const [, sig] = bill.payToken.split('.');
    expect((await request(ctx.app).get(`/api/pay/${bill.id + 1}.${sig}`)).status).toBe(404); // signature is per bill
    expect((await request(ctx.app).get(`/api/pay/${bill.id}.${'A'.repeat(24)}`)).status).toBe(404);
    expect((await request(ctx.app).get(`/api/pay/${bill.id}`)).status).toBe(404);
  });

  it('marks the bill paid by QR exactly once, even when paid from two phones at once', async () => {
    const bill = await openBill();
    const results = await Promise.all(Array.from({ length: 5 }, () => request(ctx.app).post(`/api/pay/${bill.payToken}`)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(results.filter((r) => r.body.alreadyPaid === false)).toHaveLength(1);
    expect(results.every((r) => r.body.bill.status === 'PAID' && r.body.bill.paymentMethod === 'QR')).toBe(true);

    const staffView = (await get(`bills/${bill.id}`, waiter1)).body.bill;
    expect(staffView).toMatchObject({ status: 'PAID', paymentMethod: 'QR', payToken: null });
    const notes = await ctx.pool.query(`SELECT count(*)::int n FROM notifications WHERE event_type = 'BILL_PAID' AND user_id = $1`, [
      f.alice.id,
    ]);
    expect(notes.rows[0].n).toBe(1);
    // It counts as a sale like any other paid bill.
    const report = await get('admin/reports/monthly?year=2026&month=12', admin);
    expect(report.body.kpis.netSales).toBe('280.00');
  });

  it('refuses to pay a bill the restaurant voided', async () => {
    const bill = await openBill();
    await post(`admin/bills/${bill.id}/void`, admin, { reason: 'Entered on the wrong table' });
    const res = await request(ctx.app).post(`/api/pay/${bill.payToken}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('BILL_VOIDED');
  });
});
