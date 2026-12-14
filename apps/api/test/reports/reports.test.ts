import request from 'supertest';
import { Decimal } from 'decimal.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { insertReservation, local, standardFixture } from '../helpers/fixtures.js';
import { computeBill } from '../../src/lib/money.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());

let f: Awaited<ReturnType<typeof standardFixture>>;
let report: any;

async function bill(tableId: number, waiterId: number, issuedAt: string, unitPrice: string, status: 'PAID' | 'UNPAID' | 'VOIDED') {
  const c = computeBill([{ name: 'Item', quantity: 1, unitPrice }], '5.00');
  const at = local(issuedAt);
  await ctx.pool.query(
    `INSERT INTO bills (table_id, waiter_id, issued_at, subtotal, tax_rate_percent, tax_amount, total_amount, status, paid_at, voided_at, void_reason)
     VALUES ($1, $2, $3, $4, 5.00, $5, $6, $7::bill_status,
             CASE WHEN $7::bill_status = 'PAID' THEN $3::timestamptz END,
             CASE WHEN $7::bill_status = 'VOIDED' THEN $3::timestamptz END,
             CASE WHEN $7::bill_status = 'VOIDED' THEN 'test void' END)`,
    [tableId, waiterId, at, c.subtotal, c.taxAmount, c.totalAmount, status],
  );
}

beforeAll(async () => {
  ctx.clock.now = local('2026-12-14T12:00');
  f = await standardFixture(ctx.pool);
  // Swap waiters on t4 at 16 Nov 00:00 IST: before → waiter1, after → waiter2.
  await ctx.pool.query(`UPDATE waiter_assignments SET effective_to = $2 WHERE table_id = $1`, [f.t4, local('2026-11-16T00:00')]);
  await ctx.pool.query(`INSERT INTO waiter_assignments (table_id, waiter_id, effective_from) VALUES ($1, $2, $3)`, [
    f.t4,
    f.waiter2.id,
    local('2026-11-16T00:00'),
  ]);

  await bill(f.t4, f.waiter1.id, '2026-10-31T23:55', '999.00', 'PAID'); // October: excluded
  await bill(f.t4, f.waiter1.id, '2026-11-01T00:10', '100.00', 'PAID'); // 31 Oct 18:40 UTC, still 1 Nov in IST
  await bill(f.t2, f.waiter1.id, '2026-11-01T20:00', '200.00', 'UNPAID');
  await bill(f.t4, f.waiter1.id, '2026-11-15T23:59', '300.00', 'PAID');
  await bill(f.t4, f.waiter2.id, '2026-11-16T00:01', '400.00', 'PAID');
  await bill(f.t6, f.waiter2.id, '2026-11-18T13:00', '50.50', 'VOIDED');
  await bill(f.t6, f.waiter2.id, '2026-11-30T23:50', '10.10', 'PAID');
  await bill(f.t6, f.waiter2.id, '2026-12-01T00:05', '777.00', 'PAID'); // December: excluded

  // Reservations: Mon 2 Nov ×2 confirmed, Mon 9 Nov ×1, Tue 3 Nov ×1 cancelled, one rescheduled into Sun 29 Nov.
  await insertReservation(ctx.pool, {
    customerId: f.alice.id,
    tableId: f.t4,
    start: local('2026-11-02T19:00'),
    end: local('2026-11-02T21:00'),
  });
  await insertReservation(ctx.pool, {
    customerId: f.bob.id,
    tableId: f.t6,
    start: local('2026-11-02T19:00'),
    end: local('2026-11-02T21:00'),
  });
  await insertReservation(ctx.pool, {
    customerId: f.alice.id,
    tableId: f.t4,
    start: local('2026-11-09T13:00'),
    end: local('2026-11-09T15:00'),
  });
  await insertReservation(ctx.pool, {
    customerId: f.bob.id,
    tableId: f.t4,
    start: local('2026-11-03T19:00'),
    end: local('2026-11-03T21:00'),
    status: 'CANCELLED',
  });
  const moved = await insertReservation(ctx.pool, {
    customerId: f.bob.id,
    tableId: f.t2,
    start: local('2026-11-05T12:00'),
    end: local('2026-11-05T14:00'),
  });
  await ctx.pool.query(`UPDATE reservations SET starts_at = $2, ends_at = $3 WHERE id = $1`, [
    moved,
    local('2026-11-29T12:00'),
    local('2026-11-29T14:00'),
  ]);
  await ctx.pool.query(
    `INSERT INTO reservation_events (reservation_id, event_type, after_state) VALUES ($1, 'CHANGED', '{}'), ($1, 'CHANGED', '{}')`,
    [moved],
  );

  const admin = await loginAs(ctx.app, f.admin.email);
  const res = await request(ctx.app).get('/api/admin/reports/monthly').query({ year: 2026, month: 11 }).set(bearer(admin));
  expect(res.status).toBe(200);
  report = res.body;
});

const sum = (xs: string[]) => xs.reduce((a, x) => a.plus(x), new Decimal(0)).toFixed(2);

describe('monthly report (November 2026)', () => {
  it('defines sales as net subtotal of PAID bills issued in the month (Asia/Kolkata dates)', () => {
    // 100 + 300 + 400 + 10.10 (October and December bills excluded; unpaid/voided excluded)
    expect(report.kpis.netSales).toBe('810.10');
    expect(report.kpis.taxCollected).toBe('40.51'); // 5.00 + 15.00 + 20.00 + 0.51
    expect(report.kpis.grossCollections).toBe('850.61');
  });

  it('reports bill status counts and gross values', () => {
    expect(report.kpis.bills).toEqual({
      PAID: { count: 4, value: '850.61' },
      UNPAID: { count: 1, value: '210.00' },
      VOIDED: { count: 1, value: '53.03' },
      total: { count: 6, value: '1113.64' },
    });
  });

  it('includes every day with zeros and buckets bills by restaurant-local date', () => {
    expect(report.dailySales).toHaveLength(30);
    expect(report.dailySales[0]).toMatchObject({ date: '2026-11-01', netSales: '100.00', paidBills: 1, bills: 2 });
    expect(report.dailySales[1]).toMatchObject({ date: '2026-11-02', netSales: '0.00', paidBills: 0, bills: 0 });
    expect(report.dailySales[29]).toMatchObject({ date: '2026-11-30', netSales: '10.10' });
  });

  it('uses Monday–Sunday weeks clipped to the month with partial weeks flagged', () => {
    expect(report.weeklySales.map((w: any) => [w.label, w.days, w.partial])).toEqual([
      ['Nov 1', 1, true],
      ['Nov 2–8', 7, false],
      ['Nov 9–15', 7, false],
      ['Nov 16–22', 7, false],
      ['Nov 23–29', 7, false],
      ['Nov 30', 1, true],
    ]);
    expect(report.weeklySales[0]).toMatchObject({ netSales: '100.00', avgDailyNetSales: '100.00' });
    expect(report.weeklySales[2]).toMatchObject({ netSales: '300.00', avgDailyNetSales: '42.86' });
  });

  it('attributes waiter sales by the waiter stored on each bill (swap on 16 Nov)', () => {
    const byWaiter = Object.fromEntries(report.waiterSales.map((w: any) => [w.waiterId, w.netSales]));
    expect(byWaiter[f.waiter1.id]).toBe('400.00'); // 100 + 300, before the swap
    expect(byWaiter[f.waiter2.id]).toBe('410.10'); // 400 on t4 after the swap + 10.10
  });

  it('reconciles: month = Σ daily = Σ weekly = Σ waiter = Σ table', () => {
    const net = report.kpis.netSales;
    expect(sum(report.dailySales.map((d: any) => d.netSales))).toBe(net);
    expect(sum(report.weeklySales.map((w: any) => w.netSales))).toBe(net);
    expect(sum(report.waiterSales.map((w: any) => w.netSales))).toBe(net);
    expect(sum(report.tableSales.map((t: any) => t.netSales))).toBe(net);
    expect(report.dailySales.reduce((a: number, d: any) => a + d.bills, 0)).toBe(report.kpis.bills.total.count);
  });

  it('counts reservations per day by current arrival date, confirmed and cancelled separately', () => {
    const day = (d: string) => report.dailyReservations.find((r: any) => r.date === d);
    expect(report.dailyReservations).toHaveLength(30);
    expect(day('2026-11-02')).toEqual({ date: '2026-11-02', confirmed: 2, cancelled: 0, total: 2 });
    expect(day('2026-11-03')).toEqual({ date: '2026-11-03', confirmed: 0, cancelled: 1, total: 1 });
    expect(day('2026-11-05')).toMatchObject({ total: 0 }); // moved away
    expect(day('2026-11-29')).toMatchObject({ confirmed: 1 }); // counted once, history rows ignored
  });

  it('reports weekday frequency of confirmed reservations with occurrences and averages', () => {
    const byDay = Object.fromEntries(report.weekdayReservations.map((w: any) => [w.weekday, w]));
    expect(report.weekdayReservations).toHaveLength(7);
    expect(byDay.Monday).toEqual({ isoWeekday: 1, weekday: 'Monday', confirmed: 3, occurrences: 5, avgPerDay: '0.60' });
    expect(byDay.Tuesday).toMatchObject({ confirmed: 0, occurrences: 4 }); // cancelled not counted
    expect(byDay.Sunday).toMatchObject({ confirmed: 1, occurrences: 5 });
  });

  it('is admin-only', async () => {
    const waiter = await loginAs(ctx.app, f.waiter1.email);
    expect((await request(ctx.app).get('/api/admin/reports/monthly').query({ year: 2026, month: 11 }).set(bearer(waiter))).status).toBe(
      403,
    );
  });
});
