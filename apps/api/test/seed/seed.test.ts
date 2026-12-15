import request from 'supertest';
import { Decimal } from 'decimal.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { local, resetDb } from '../helpers/fixtures.js';
import { DEMO_PASSWORDS, seedDemoData } from '../../src/seed/seed.js';
import { seedDemoExtras } from '../../src/seed/extras.js';
import { seedDemoDineIn } from '../../src/seed/dinein.js';

const ctx = makeTestApp(local('2026-12-14T12:00'));
afterAll(() => ctx.close());
const q = async (sql: string) => (await ctx.pool.query(sql)).rows;

const NOVEMBER = `SELECT (SELECT count(*)::int FROM bills WHERE issued_at >= '2026-10-31T18:30Z' AND issued_at < '2026-11-30T18:30Z') AS bills,
  (SELECT coalesce(sum(subtotal), 0)::text FROM bills WHERE status = 'PAID' AND issued_at >= '2026-10-31T18:30Z' AND issued_at < '2026-11-30T18:30Z') AS sales,
  (SELECT count(*)::int FROM reservations WHERE starts_at >= '2026-10-31T18:30Z' AND starts_at < '2026-11-30T18:30Z') AS reservations`;
let novemberBeforeExtras: unknown;

beforeAll(async () => {
  await resetDb(ctx.pool);
  expect((await seedDemoData(ctx.pool, { now: ctx.clock.now })).applied).toBe(true);
  novemberBeforeExtras = await q(NOVEMBER);
  const extras = await seedDemoExtras(ctx.pool, { now: ctx.clock.now, webhookUrl: 'http://webhooks.test/demo' });
  expect(extras.applied).toBe(true);
  expect((await seedDemoDineIn(ctx.pool, { now: ctx.clock.now })).applied).toBe(true);
}, 240_000);

describe('dashboard extras on the seeded data', () => {
  it('reconciles the heatmap and top items with the November totals, and compares with October', async () => {
    const admin = await loginAs(ctx.app, 'admin@saffron-table.test', DEMO_PASSWORDS.admin);
    const r = (await request(ctx.app).get('/api/admin/reports/monthly').query({ year: 2026, month: 11 }).set(bearer(admin))).body;
    const heatTotal = r.heatmap.cells.reduce((a: number, c: { confirmed: number }) => a + c.confirmed, 0);
    expect(heatTotal).toBe(r.kpis.confirmedReservations);
    expect(r.heatmap.cells).toHaveLength(35);
    const items = (
      await q(`SELECT coalesce(sum(i.line_total), 0)::text AS net FROM bill_items i JOIN bills b ON b.id = i.bill_id
                WHERE b.status = 'PAID' AND b.issued_at >= '2026-10-31T18:30Z' AND b.issued_at < '2026-11-30T18:30Z'`)
    )[0].net;
    // Line totals of PAID bills add up to net sales (subtotal); the top six are a part of it.
    expect(new Decimal(items).toFixed(2)).toBe(r.kpis.netSales);
    expect(r.topItems.length).toBe(6);
    expect(r.previous).toMatchObject({ month: 10 });
    expect(r.previous.confirmedReservations).toBeGreaterThan(0);
  });
});

describe('insights seed (demo-v2)', () => {
  it('leaves the November 2026 reporting month untouched', async () => {
    expect(await q(NOVEMBER)).toEqual(novemberBeforeExtras);
  });

  it('is idempotent', async () => {
    const before = await q(`SELECT (SELECT count(*) FROM bills) b, (SELECT count(*) FROM reservations) r, (SELECT count(*) FROM users) u`);
    expect((await seedDemoExtras(ctx.pool, { now: ctx.clock.now, webhookUrl: 'http://webhooks.test/demo' })).applied).toBe(false);
    expect(await q(`SELECT (SELECT count(*) FROM bills) b, (SELECT count(*) FROM reservations) r, (SELECT count(*) FROM users) u`)).toEqual(
      before,
    );
  });

  it('lays out areas, a demo webhook, history for the forecast and a busy week ahead', async () => {
    expect(await q(`SELECT area, count(*)::int n FROM dining_tables GROUP BY area ORDER BY area`)).toEqual([
      { area: 'Garden', n: 6 },
      { area: 'Main Hall', n: 8 },
      { area: 'Terrace', n: 6 },
    ]);
    expect((await q(`SELECT count(*)::int n FROM webhook_endpoints WHERE is_active`))[0].n).toBe(1);
    const admin = await loginAs(ctx.app, 'admin@saffron-table.test', DEMO_PASSWORDS.admin);
    const { forecast } = (await request(ctx.app).get('/api/admin/forecast').set(bearer(admin))).body;
    expect(forecast.trend.ratio).toBeGreaterThan(1);
    expect(forecast.demo).toBe(true);
    expect(forecast.slots.every((s: { confidence: string }) => s.confidence === 'low')).toBe(true);
    // Saturday 19 Dec 2026 dinner is nearly full on the books.
    const sat = forecast.slots.find((s: { date: string; shift: string }) => s.date === '2026-12-19' && s.shift === 'DINNER');
    expect(sat.level).toBe('HIGH');
    expect(sat.onBooks).toBeGreaterThan(40);
    const floor = (await request(ctx.app).get('/api/floor').set(bearer(admin))).body;
    expect(floor.areas).toEqual(['Garden', 'Main Hall', 'Terrace']);
    expect(floor.counts.OCCUPIED + floor.counts.AVAILABLE_SOON + floor.counts.BILLED).toBeGreaterThan(0);
  });
});

describe('dine-in seed (demo-v3)', () => {
  it('adds the menu and check-in times, leaves November totals alone and is idempotent', async () => {
    expect((await q(`SELECT count(*)::int n FROM menu_items WHERE is_active`))[0].n).toBe(16);
    expect(await q(`SELECT DISTINCT category FROM menu_items ORDER BY 1`)).toEqual([
      { category: 'Desserts' },
      { category: 'Drinks' },
      { category: 'Mains' },
      { category: 'Rice & breads' },
      { category: 'Starters' },
    ]);
    // Every finished confirmed booking has a visit; none is left half-recorded.
    const [v] = await q(`SELECT count(*) FILTER (WHERE seated_at IS NULL)::int AS missing,
                                count(*) FILTER (WHERE left_at < seated_at)::int AS bad
                           FROM reservations WHERE status = 'CONFIRMED' AND ends_at <= '2026-12-14T06:30Z'`);
    expect(v).toEqual({ missing: 0, bad: 0 });
    expect(await q(NOVEMBER)).toEqual(novemberBeforeExtras);
    expect((await seedDemoDineIn(ctx.pool, { now: ctx.clock.now })).applied).toBe(false);
  });
});

describe('demo seed', () => {
  it('is idempotent: a second run changes nothing', async () => {
    const before = await q(`SELECT (SELECT count(*) FROM users) u, (SELECT count(*) FROM bills) b, (SELECT count(*) FROM reservations) r`);
    await ctx.pool.query(`UPDATE users SET full_name = 'Renamed By Admin' WHERE email = 'waiter1@saffron-table.test'`);
    expect((await seedDemoData(ctx.pool, { now: ctx.clock.now })).applied).toBe(false);
    expect(await q(`SELECT (SELECT count(*) FROM users) u, (SELECT count(*) FROM bills) b, (SELECT count(*) FROM reservations) r`)).toEqual(
      before,
    );
    expect((await q(`SELECT full_name FROM users WHERE email = 'waiter1@saffron-table.test'`))[0].full_name).toBe('Renamed By Admin');
  });

  it('matches the suggested sample data', async () => {
    expect((await q(`SELECT count(*)::int n FROM dining_tables`))[0].n).toBe(20);
    expect((await q(`SELECT count(DISTINCT capacity)::int n FROM dining_tables`))[0].n).toBe(3);
    // 5 waiters × 4 tables, at every point in November
    for (const day of ['2026-11-10T12:00', '2026-11-20T12:00']) {
      const rows = await ctx.pool.query(
        `SELECT waiter_id, count(*)::int n FROM waiter_assignments
          WHERE effective_from <= $1 AND (effective_to IS NULL OR effective_to > $1) GROUP BY waiter_id`,
        [local(day)],
      );
      expect(rows.rows.map((r) => r.n)).toEqual([4, 4, 4, 4, 4]);
    }
    expect((await q(`SELECT count(*)::int n FROM waiter_assignments WHERE effective_to IS NOT NULL`))[0].n).toBeGreaterThanOrEqual(1);
    const statuses = await q(
      `SELECT DISTINCT status FROM bills WHERE issued_at >= '2026-10-31T18:30Z' AND issued_at < '2026-11-30T18:30Z'`,
    );
    expect(statuses.map((s) => s.status).sort()).toEqual(['PAID', 'UNPAID', 'VOIDED']);
    expect((await q(`SELECT DISTINCT status FROM reservations`)).map((s) => s.status).sort()).toEqual(['CANCELLED', 'CONFIRMED']);
    expect(
      (await q(`SELECT count(DISTINCT extract(isodow FROM starts_at AT TIME ZONE 'Asia/Kolkata'))::int n FROM reservations`))[0].n,
    ).toBe(7);
  });

  it('logs in with the documented demo credentials', async () => {
    await loginAs(ctx.app, 'admin@saffron-table.test', DEMO_PASSWORDS.admin);
    await loginAs(ctx.app, 'waiter1@saffron-table.test', DEMO_PASSWORDS.waiter);
    await loginAs(ctx.app, 'ananya.rao@example.test', DEMO_PASSWORDS.customer);
  });

  it('reconciles the November 2026 dashboard on the full seeded dataset', async () => {
    const admin = await loginAs(ctx.app, 'admin@saffron-table.test', DEMO_PASSWORDS.admin);
    const r = (await request(ctx.app).get('/api/admin/reports/monthly').query({ year: 2026, month: 11 }).set(bearer(admin))).body;
    const total = (xs: string[]) => xs.reduce((a, x) => a.plus(x), new Decimal(0)).toFixed(2);
    const net = r.kpis.netSales;
    expect(new Decimal(net).greaterThan(0)).toBe(true);
    expect(total(r.dailySales.map((d: any) => d.netSales))).toBe(net);
    expect(total(r.weeklySales.map((d: any) => d.netSales))).toBe(net);
    expect(total(r.waiterSales.map((d: any) => d.netSales))).toBe(net);
    expect(total(r.tableSales.map((d: any) => d.netSales))).toBe(net);
    // Independent SQL check of the definition.
    const direct = await ctx.pool.query(
      `SELECT sum(subtotal)::numeric(14,2) AS net FROM bills
        WHERE status = 'PAID' AND (issued_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN '2026-11-01' AND '2026-11-30'`,
    );
    expect(direct.rows[0].net).toBe(net);
    const b = r.kpis.bills;
    expect(b.PAID.count + b.UNPAID.count + b.VOIDED.count).toBe(b.total.count);
    expect(total([b.PAID.value, b.UNPAID.value, b.VOIDED.value])).toBe(b.total.value);
    const confirmed = r.dailyReservations.reduce((a: number, d: any) => a + d.confirmed, 0);
    expect(confirmed).toBe(r.kpis.confirmedReservations);
    expect(r.weekdayReservations.reduce((a: number, d: any) => a + d.confirmed, 0)).toBe(confirmed);
  });
});
