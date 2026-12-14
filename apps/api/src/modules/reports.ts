import { Router } from 'express';
import { DateTime } from 'luxon';
import { monthQuerySchema } from '@rr/shared';
import type { AppDeps } from '../types.js';
import { monthBounds } from '../lib/time.js';
import { requireRole } from '../auth/middleware.js';

/**
 * Monthly dashboard (D5, D6). All aggregation happens in PostgreSQL with exact NUMERIC.
 *
 * SALES = sum of `subtotal` of PAID bills, grouped by bill issue date in the restaurant timezone.
 * Status counts/values use gross `total_amount`. Bills are attributed to the waiter and table
 * stored on the bill (no join to assignment history → no double counting).
 *
 * Params: $1 month start (UTC instant), $2 next month start, $3 timezone, $4 first day, $5 last day.
 */
const DAYS = `days AS (SELECT d::date AS day FROM generate_series($4::date, $5::date, interval '1 day') d)`;
const MONTH_BILLS = `mb AS (
  SELECT b.*, (b.issued_at AT TIME ZONE $3)::date AS day FROM bills b WHERE b.issued_at >= $1 AND b.issued_at < $2)`;
const money = (expr: string) => `coalesce(${expr}, 0)::numeric(14,2)`;

export function reportRoutes(deps: AppDeps): Router {
  const { pool, config } = deps;
  const tz = config.timezone;
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/reports/monthly', async (req, res) => {
    const { year, month } = monthQuerySchema.parse(req.query);
    const m = monthBounds(year, month, tz);
    const p = [m.start, m.end, tz, m.firstDay, m.lastDay];

    const [kpis, daily, weekly, waiters, tables, dailyRes, weekday] = await Promise.all([
      pool.query(
        `WITH ${DAYS}, ${MONTH_BILLS}
         SELECT ${money(`sum(subtotal) FILTER (WHERE status = 'PAID')`)} AS net_sales,
                ${money(`sum(tax_amount) FILTER (WHERE status = 'PAID')`)} AS tax_collected,
                ${money(`sum(total_amount) FILTER (WHERE status = 'PAID')`)} AS gross_collections,
                count(*) FILTER (WHERE status = 'PAID')::int AS paid_count,
                count(*) FILTER (WHERE status = 'UNPAID')::int AS unpaid_count,
                ${money(`sum(total_amount) FILTER (WHERE status = 'UNPAID')`)} AS unpaid_value,
                count(*) FILTER (WHERE status = 'VOIDED')::int AS voided_count,
                ${money(`sum(total_amount) FILTER (WHERE status = 'VOIDED')`)} AS voided_value,
                count(*)::int AS total_count,
                ${money('sum(total_amount)')} AS total_value,
                (SELECT count(*)::int FROM reservations r WHERE r.status = 'CONFIRMED' AND r.starts_at >= $1 AND r.starts_at < $2)
                  AS confirmed_reservations,
                (SELECT count(*)::int FROM reservations r WHERE r.status = 'CANCELLED' AND r.starts_at >= $1 AND r.starts_at < $2)
                  AS cancelled_reservations,
                (SELECT count(*)::int FROM days) AS day_count
           FROM mb`,
        p,
      ),
      pool.query(
        `WITH ${DAYS}, ${MONTH_BILLS}
         SELECT to_char(days.day, 'YYYY-MM-DD') AS date,
                ${money(`sum(mb.subtotal) FILTER (WHERE mb.status = 'PAID')`)} AS net_sales,
                ${money(`sum(mb.tax_amount) FILTER (WHERE mb.status = 'PAID')`)} AS tax,
                ${money(`sum(mb.total_amount) FILTER (WHERE mb.status = 'PAID')`)} AS gross,
                count(mb.id) FILTER (WHERE mb.status = 'PAID')::int AS paid_bills,
                count(mb.id)::int AS bills
           FROM days LEFT JOIN mb ON mb.day = days.day
          GROUP BY days.day ORDER BY days.day`,
        p,
      ),
      pool.query(
        `WITH ${DAYS}, ${MONTH_BILLS},
              weeks AS (SELECT date_trunc('week', day::timestamp)::date AS week_start,
                               min(day) AS first_day, max(day) AS last_day, count(*)::int AS days
                          FROM days GROUP BY 1)
         SELECT to_char(w.first_day, 'YYYY-MM-DD') AS first_day, to_char(w.last_day, 'YYYY-MM-DD') AS last_day, w.days,
                ${money(`sum(mb.subtotal) FILTER (WHERE mb.status = 'PAID')`)} AS net_sales,
                count(mb.id) FILTER (WHERE mb.status = 'PAID')::int AS paid_bills,
                round(${money(`sum(mb.subtotal) FILTER (WHERE mb.status = 'PAID')`)} / w.days, 2)::numeric(14,2) AS avg_daily
           FROM weeks w LEFT JOIN mb ON date_trunc('week', mb.day::timestamp)::date = w.week_start
          GROUP BY w.week_start, w.first_day, w.last_day, w.days ORDER BY w.week_start`,
        p,
      ),
      pool.query(
        `WITH ${MONTH_BILLS}
         SELECT u.id, u.full_name, u.is_active,
                ${money(`sum(mb.subtotal) FILTER (WHERE mb.status = 'PAID')`)} AS net_sales,
                count(mb.id) FILTER (WHERE mb.status = 'PAID')::int AS paid_bills,
                count(mb.id)::int AS bills
           FROM users u LEFT JOIN mb ON mb.waiter_id = u.id
          WHERE u.role = 'WAITER'
          GROUP BY u.id ORDER BY u.full_name`,
        p.slice(0, 3),
      ),
      pool.query(
        `WITH ${MONTH_BILLS}
         SELECT t.id, t.name, t.table_number, t.capacity, t.is_active,
                ${money(`sum(mb.subtotal) FILTER (WHERE mb.status = 'PAID')`)} AS net_sales,
                count(mb.id) FILTER (WHERE mb.status = 'PAID')::int AS paid_bills,
                count(mb.id)::int AS bills
           FROM dining_tables t LEFT JOIN mb ON mb.table_id = t.id
          GROUP BY t.id ORDER BY t.table_number`,
        p.slice(0, 3),
      ),
      pool.query(
        `WITH ${DAYS},
              r AS (SELECT (starts_at AT TIME ZONE $3)::date AS day, status FROM reservations
                     WHERE starts_at >= $1 AND starts_at < $2)
         SELECT to_char(days.day, 'YYYY-MM-DD') AS date,
                count(r.status) FILTER (WHERE r.status = 'CONFIRMED')::int AS confirmed,
                count(r.status) FILTER (WHERE r.status = 'CANCELLED')::int AS cancelled,
                count(r.status)::int AS total
           FROM days LEFT JOIN r ON r.day = days.day
          GROUP BY days.day ORDER BY days.day`,
        p,
      ),
      pool.query(
        `WITH ${DAYS},
              occ AS (SELECT extract(isodow FROM day)::int AS dow, count(*)::int AS occurrences FROM days GROUP BY 1),
              r AS (SELECT extract(isodow FROM (starts_at AT TIME ZONE $3))::int AS dow FROM reservations
                     WHERE status = 'CONFIRMED' AND starts_at >= $1 AND starts_at < $2)
         SELECT occ.dow, occ.occurrences, count(r.dow)::int AS confirmed,
                round(count(r.dow)::numeric / occ.occurrences, 2)::numeric(10,2) AS avg_per_day
           FROM occ LEFT JOIN r ON r.dow = occ.dow
          GROUP BY occ.dow, occ.occurrences ORDER BY occ.dow`,
        p,
      ),
    ]);

    // Extras for the dashboard: previous month (trend %), top items, weekday × time heatmap.
    const prev = monthBounds(month === 1 ? year - 1 : year, month === 1 ? 12 : month - 1, tz);
    const [prevKpis, items, heat] = await Promise.all([
      pool.query(
        `SELECT ${money(`sum(subtotal) FILTER (WHERE status = 'PAID')`)} AS net_sales,
                count(*) FILTER (WHERE status = 'PAID')::int AS paid_count,
                (SELECT count(*)::int FROM reservations r WHERE r.status = 'CONFIRMED' AND r.starts_at >= $1 AND r.starts_at < $2)
                  AS confirmed_reservations,
                (SELECT count(*)::int FROM reservations r WHERE r.status = 'CANCELLED' AND r.starts_at >= $1 AND r.starts_at < $2)
                  AS cancelled_reservations
           FROM bills WHERE issued_at >= $1 AND issued_at < $2`,
        [prev.start, prev.end],
      ),
      pool.query(
        `SELECT i.item_name AS name, sum(i.quantity)::int AS quantity, ${money('sum(i.line_total)')} AS net_sales
           FROM bill_items i JOIN bills b ON b.id = i.bill_id
          WHERE b.status = 'PAID' AND b.issued_at >= $1 AND b.issued_at < $2
          GROUP BY i.item_name ORDER BY sum(i.line_total) DESC, i.item_name LIMIT 6`,
        [m.start, m.end],
      ),
      pool.query(
        `WITH ${DAYS},
              occ AS (SELECT extract(isodow FROM day)::int AS dow, count(*)::int AS occurrences FROM days GROUP BY 1),
              r AS (SELECT extract(isodow FROM (starts_at AT TIME ZONE $3))::int AS dow,
                           least(4, greatest(0, (extract(hour FROM (starts_at AT TIME ZONE $3))::int - 12) / 2)) AS band
                      FROM reservations WHERE status = 'CONFIRMED' AND starts_at >= $1 AND starts_at < $2)
         SELECT occ.dow, b.band, count(r.dow)::int AS confirmed,
                round(count(r.dow)::numeric / occ.occurrences, 2)::numeric(10,2) AS avg_per_day
           FROM occ CROSS JOIN generate_series(0, 4) AS b(band)
           LEFT JOIN r ON r.dow = occ.dow AND r.band = b.band
          GROUP BY occ.dow, occ.occurrences, b.band ORDER BY occ.dow, b.band`,
        p,
      ),
    ]);
    const pk = prevKpis.rows[0];

    const k = kpis.rows[0];
    const label = (first: string, last: string) => {
      const a = DateTime.fromISO(first);
      const b = DateTime.fromISO(last);
      return first === last ? a.toFormat('LLL d') : `${a.toFormat('LLL d')}–${b.toFormat('d')}`;
    };
    const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

    res.json({
      period: { year, month, timezone: tz, firstDay: m.firstDay, lastDay: m.lastDay, days: k.day_count, currency: config.currency },
      definitions: {
        netSales: 'Sum of subtotals (before tax) of PAID bills, grouped by bill issue date in the restaurant timezone.',
        taxCollected: 'Sum of tax on PAID bills.',
        grossCollections: 'Sum of totals (subtotal + tax) of PAID bills.',
        statusValues: 'Bill counts and gross totals by current status (PAID, UNPAID, VOIDED).',
      },
      kpis: {
        netSales: k.net_sales,
        taxCollected: k.tax_collected,
        grossCollections: k.gross_collections,
        bills: {
          PAID: { count: k.paid_count, value: k.gross_collections },
          UNPAID: { count: k.unpaid_count, value: k.unpaid_value },
          VOIDED: { count: k.voided_count, value: k.voided_value },
          total: { count: k.total_count, value: k.total_value },
        },
        confirmedReservations: k.confirmed_reservations,
        cancelledReservations: k.cancelled_reservations,
      },
      dailySales: daily.rows.map((r) => ({
        date: r.date,
        netSales: r.net_sales,
        tax: r.tax,
        gross: r.gross,
        paidBills: r.paid_bills,
        bills: r.bills,
      })),
      weeklySales: weekly.rows.map((r) => ({
        label: label(r.first_day, r.last_day),
        firstDay: r.first_day,
        lastDay: r.last_day,
        days: r.days,
        partial: r.days < 7,
        netSales: r.net_sales,
        paidBills: r.paid_bills,
        avgDailyNetSales: r.avg_daily,
      })),
      waiterSales: waiters.rows.map((r) => ({
        waiterId: r.id,
        fullName: r.full_name,
        isActive: r.is_active,
        netSales: r.net_sales,
        paidBills: r.paid_bills,
        bills: r.bills,
      })),
      tableSales: tables.rows.map((r) => ({
        tableId: r.id,
        name: r.name,
        tableNumber: r.table_number,
        capacity: r.capacity,
        isActive: r.is_active,
        netSales: r.net_sales,
        paidBills: r.paid_bills,
        bills: r.bills,
      })),
      previous: {
        year: prev.firstDay.slice(0, 4),
        month: Number(prev.firstDay.slice(5, 7)),
        netSales: pk.net_sales,
        paidBills: pk.paid_count,
        confirmedReservations: pk.confirmed_reservations,
        cancelledReservations: pk.cancelled_reservations,
      },
      topItems: items.rows.map((r) => ({ name: r.name, quantity: r.quantity, netSales: r.net_sales })),
      heatmap: {
        bands: ['12–14', '14–16', '16–18', '18–20', '20–22'],
        cells: heat.rows.map((r) => ({ isoWeekday: r.dow, band: r.band, confirmed: r.confirmed, avgPerDay: r.avg_per_day })),
      },
      dailyReservations: dailyRes.rows,
      weekdayReservations: weekday.rows.map((r) => ({
        isoWeekday: r.dow,
        weekday: WEEKDAYS[r.dow - 1],
        confirmed: r.confirmed,
        occurrences: r.occurrences,
        avgPerDay: r.avg_per_day,
      })),
    });
  });

  return router;
}
