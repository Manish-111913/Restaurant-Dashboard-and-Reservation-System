import { DateTime } from 'luxon';
import type { Queryable } from '../../db/pool.js';
import type { Forecast } from './forecast.js';
import type { IntelligencePanel } from '@rr/shared';

const percent = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 + '%' : '—');
const change = (n: number, p: number) => (p ? (n > p ? '+' : '') + percent(n - p, p) : '—');

// Completed calendar days in restaurant time. Today's partial figures are shown separately.
export async function intelligence(db: Queryable, now: Date, zone: string, currency: string, f: Forecast) {
  const day = DateTime.fromJSDate(now, { zone }).startOf('day');
  const at = (n: number) => day.plus({ days: n }).toJSDate();
  const money = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(n);
  const panels: IntelligencePanel[] = [];
  const alerts: string[] = [];
  const { rows: daily } = await db.query<{ d: string; net: number; paid: number; open: number; due: number; voids: number }>(
    `
 SELECT (issued_at AT TIME ZONE $3)::date d, coalesce(sum(subtotal) filter(where status='PAID'),0)::float8 net,
 count(*) filter(where status='PAID')::int paid,count(*) filter(where status='UNPAID')::int open,
 coalesce(sum(total_amount) filter(where status='UNPAID'),0)::float8 due,count(*) filter(where status='VOIDED')::int voids
 FROM bills WHERE issued_at >= $1 AND issued_at <= $2 GROUP BY 1`,
    [at(-56), now, zone],
  );
  const sum = (start: number, end: number) => {
    const from = day.plus({ days: start }).toISODate()!,
      to = day.plus({ days: end }).toISODate()!;
    const rows = daily.filter((r) => r.d >= from && r.d < to);
    const total = (k: 'net' | 'paid' | 'open' | 'due' | 'voids') => rows.reduce((n, r) => n + r[k], 0);
    const paid = total('paid'),
      net = total('net');
    return { paid, net, avg: paid ? net / paid : 0, open: total('open'), due: total('due'), voids: total('voids') };
  };
  const cur = sum(-28, 0),
    prev = sum(-56, -28),
    today = sum(0, 1),
    yesterday = sum(-1, 0);
  const salesLine = (a: typeof cur) => [money(a.net), String(a.paid), a.paid ? money(a.avg) : '—', money(a.due), String(a.voids)];
  const delta = cur.net - prev.net;
  const volume = (cur.paid - prev.paid) * prev.avg;
  const drivers =
    prev.paid && cur.paid
      ? `Net sales changed by ${money(delta)} (${change(cur.net, prev.net)}). Bill volume accounts for ${money(volume)} at the previous average. The change in average bill accounts for ${money(delta - volume)}.`
      : 'A comparison needs paid bills in both periods. Sales use paid subtotals by issue date. Outstanding balances include tax.';
  const columns = ['Period', 'Net sales', 'Paid bills', 'Avg. bill', 'Unpaid', 'Voids'];
  panels.push({
    key: 'sales',
    title: 'Revenue',
    summary: drivers,
    columns,
    rows: [
      ['Today so far', ...salesLine(today)],
      ['Yesterday', ...salesLine(yesterday)],
      ['Last 28 days', ...salesLine(cur)],
      ['Previous 28', ...salesLine(prev)],
      ...[4, 3, 2, 1].map((w) => [day.minus({ days: w * 7 }).toFormat('dd LLL') + ' · 7 days', ...salesLine(sum(-7 * w, -7 * w + 7))]),
    ],
  });
  const weekdays = Array.from({ length: 7 }, (_, i) => {
    const a = sum(-i - 1, -i),
      b = sum(-i - 8, -i - 7);
    return [
      day.minus({ days: i + 1 }).toFormat('cccc dd LLL'),
      money(a.net),
      money(b.net),
      change(a.net, b.net),
      a.paid + ' / ' + b.paid,
      a.paid && b.paid ? change(a.avg, b.avg) : '—',
      String(a.open),
    ];
  });
  panels.push({
    key: 'days',
    title: 'Weekdays',
    summary:
      'Last seven completed days compared with the same weekdays one week earlier. Check bill counts and spending before attributing a drop to demand.',
    columns: ['Day', 'Net sales', 'Week earlier', 'Change', 'Bills now / prior', 'Avg. change', 'Unpaid bills'],
    rows: weekdays,
  });
  const { rows: items } = await db.query<{ name: string; qty: number; prior: number; net: number }>(
    `
 SELECT i.item_name AS name, coalesce(sum(i.quantity) filter(where b.issued_at >= $2),0)::int qty,
 coalesce(sum(i.quantity) filter(where b.issued_at < $2),0)::int prior,
 coalesce(sum(i.line_total) filter(where b.issued_at >= $2),0)::float8 net
 FROM bill_items i JOIN bills b ON i.bill_id=b.id WHERE b.issued_at >= $1 AND b.issued_at < $3 AND b.status='PAID'
 GROUP BY 1 ORDER BY qty DESC,net DESC,name`,
    [at(-56), at(-28), at(0)],
  );
  const { rows: pairs } = await db.query<{ a: string; b: string; n: number }>(
    `
 WITH dishes AS (SELECT DISTINCT i.bill_id,i.item_name FROM bill_items i JOIN bills b ON b.id=i.bill_id
 WHERE b.status='PAID' AND b.issued_at >= $1 AND b.issued_at < $2)
 SELECT a.item_name a,b.item_name b,count(*)::int n FROM dishes a JOIN dishes b ON a.bill_id=b.bill_id AND a.item_name<b.item_name
 GROUP BY 1,2 HAVING count(*)>=2 ORDER BY n DESC,1,2 LIMIT 3`,
    [at(-28), at(0)],
  );
  const declining = items.filter((i) => i.qty < i.prior).sort((a, b) => b.prior - b.qty - (a.prior - a.qty))[0];
  panels.push({
    key: 'menu',
    title: 'Menu',
    summary: [
      items[0]?.qty ? `${items[0].name} leads by portions sold.` : 'No paid portions in the last 28 complete days.',
      declining ? `Review ${declining.name}, down ${declining.prior - declining.qty} portions.` : '',
      pairs.length ? 'Often paired on paid bills — ' + pairs.map((p) => p.a + ' + ' + p.b + ' (' + p.n + ')').join(', ') : '',
    ].join(' '),
    columns: ['Dish', 'Portions', 'Previous 28d', 'Net sales', 'Share', 'Next 7d est.'],
    rows: items.map((i) => [
      i.name,
      String(i.qty),
      String(i.prior),
      money(i.net),
      percent(i.net, cur.net),
      f.trend.last28Parties ? String(Math.round((i.qty * f.totals.expectedParties) / f.trend.last28Parties)) : '—',
    ]),
  });
  const { rows: staff } = await db.query<{ name: string; tables: number; booked: number; guests: number; bills: number; avg: number }>(
    `
 WITH assigned AS (SELECT waiter_id,count(*)::int n FROM waiter_assignments WHERE effective_from <= $1 AND (effective_to IS NULL OR effective_to>$1) GROUP BY waiter_id),
 future AS (SELECT w.waiter_id,count(*)::int n,sum(r.party_size)::int guests FROM reservations r JOIN waiter_assignments w ON w.table_id=r.table_id
 AND w.effective_from<=r.starts_at AND (w.effective_to IS NULL OR r.starts_at<w.effective_to)
 WHERE r.status='CONFIRMED' AND r.starts_at >= $2 AND r.starts_at < $3 GROUP BY w.waiter_id),
 history AS (SELECT waiter_id,count(*)::int n,avg(subtotal)::float8 avg FROM bills WHERE status='PAID' AND issued_at >= $4 AND issued_at < $5 GROUP BY waiter_id)
 SELECT u.full_name AS name,coalesce(a.n,0) AS tables,coalesce(f.n,0) booked,coalesce(f.guests,0) guests,coalesce(h.n,0) bills,coalesce(h.avg,0) avg
 FROM users u LEFT JOIN assigned a ON a.waiter_id=u.id LEFT JOIN future f ON f.waiter_id=u.id LEFT JOIN history h ON h.waiter_id=u.id
 WHERE u.role='WAITER' AND u.is_active ORDER BY booked DESC, guests DESC,u.id`,
    [now, at(1), at(8), at(-28), at(0)],
  );
  const gap = staff.length > 1 && staff[0]!.booked - staff.at(-1)!.booked >= 3;
  if (gap) alerts.push('Future bookings differ by at least three between waiters. Check availability before moving assignments.');
  panels.push({
    key: 'staff',
    title: 'Staff',
    summary: gap
      ? `Review future table assignments between ${staff[0]!.name} and ${staff.at(-1)!.name}. Check shift availability first.`
      : 'Bookings follow table assignments at arrival time. Paid bills cover the last 28 days. Active accounts do not confirm attendance.',
    columns: ['Waiter', 'Tables now', 'Next 7d bookings', 'Booked guests', 'Paid bills', 'Avg. bill'],
    rows: staff.map((s) => [s.name, String(s.tables), String(s.booked), String(s.guests), String(s.bills), s.bills ? money(s.avg) : '—']),
  });
  const { rows: tables } = await db.query<{
    name: string;
    capacity: number;
    checks: number;
    net: number;
    minutes: number | null;
    used: number;
    seats: number;
  }>(
    `
 WITH visits AS (SELECT table_id,round(avg(extract(epoch from left_at-seated_at)/60))::int minutes,sum(party_size)::int used,count(*)::int n
 FROM reservations WHERE seated_at >= $1 AND seated_at < $2 GROUP BY table_id),
 sales AS (SELECT table_id,count(*)::int checks,sum(subtotal)::float8 net FROM bills WHERE status='PAID' AND issued_at >= $1 AND issued_at < $2 GROUP BY table_id)
 SELECT t.name,t.capacity,coalesce(s.checks,0) checks,coalesce(s.net,0) net,v.minutes,coalesce(v.used,0) used,coalesce(v.n,0)*t.capacity seats
 FROM dining_tables t LEFT JOIN visits v ON v.table_id=t.id LEFT JOIN sales s ON s.table_id=t.id WHERE t.is_active ORDER BY net DESC,t.id`,
    [at(-28), at(0)],
  );
  const under = tables.filter((t) => t.seats >= 5 * t.capacity && t.used / t.seats < 0.5);
  if (under.length)
    alerts.push(`Review seating fit at ${under.length} tables with fewer than half the seats filled over at least five check-ins.`);
  panels.push({
    key: 'tables',
    title: 'Tables',
    summary:
      'Seat fill uses party size at reservation check-in. Duration requires checkout. Paid bills include walk-ins. All figures cover 28 complete days.',
    columns: ['Table', 'Seats', 'Paid bills', 'Net sales', 'Avg. minutes', 'Seat fill', 'Unused seats'],
    rows: tables.map((t) => [
      t.name,
      String(t.capacity),
      String(t.checks),
      money(t.net),
      String(t.minutes ?? '—'),
      percent(t.used, t.seats),
      t.seats ? String(t.seats - t.used) : '—',
    ]),
  });
  const { rows: guests } = await db.query<{ visits: string; customers: number; n: number; spend: number; payments: number }>(
    `
 WITH payments AS (SELECT reservation_id,sum(subtotal) net FROM bills WHERE status='PAID' AND reservation_id IS NOT NULL GROUP BY reservation_id),
 people AS (SELECT customer_id,count(*) n,sum(p.net) net,count(p.net) paid FROM reservations r LEFT JOIN payments p ON p.reservation_id=r.id
 WHERE r.starts_at >= $1 AND r.starts_at < $2 AND (r.seated_at IS NOT NULL OR p.net IS NOT NULL) GROUP BY customer_id)
 SELECT CASE WHEN n=1 THEN 'One visit' WHEN n<=3 THEN '2–3 visits' ELSE '4+ visits' END visits,count(*)::int customers,sum(n)::int n,coalesce(sum(net),0)::float8 spend,sum(paid)::int payments FROM people GROUP BY 1 ORDER BY min(n)`,
    [at(-28), at(0)],
  );
  panels.push({
    key: 'guests',
    title: 'Guests',
    summary: 'Repeat visits by booking account over 28 complete days. Only checked-in or paid reservations count. Walk-ins are anonymous.',
    columns: ['Frequency', 'Accounts', 'Visits', 'Linked sales', 'Avg. per paid visit'],
    rows: guests.map((g) => [g.visits, String(g.customers), String(g.n), money(g.spend), g.payments ? money(g.spend / g.payments) : '—']),
  });
  const { rows: attendance } = await db.query<{ recent: boolean; n: number; cancel: number; missed: number; arrived: number }>(
    `
 SELECT starts_at >= $2 AS recent,count(*)::int n,count(*) filter(where status='CANCELLED')::int cancel,
 count(no_show_at)::int missed,count(seated_at)::int arrived FROM reservations WHERE starts_at >= $1 AND starts_at < $3 GROUP BY 1 ORDER BY 1 DESC`,
    [at(-56), at(-28), at(0)],
  );
  const recent = attendance.find((x) => x.recent),
    older = attendance.find((x) => !x.recent);
  if (recent && older && Math.min(recent.n, older.n) >= 10 && recent.cancel / recent.n - older.cancel / older.n >= 0.1)
    alerts.push('Cancellations increased by at least 10 percentage points. Review reminder timing.');
  panels.push({
    key: 'attendance',
    title: 'Attendance',
    summary:
      'No-show rates use explicitly marked arrivals and absences. Use reminders for confirmed bookings. No guest is automatically flagged or cancelled.',
    columns: ['Period', 'Reservations', 'Cancelled', 'Cancel rate', 'Arrivals', 'No-shows', 'Miss rate'],
    rows: attendance.map((a) => [
      a.recent ? 'Last 28 days' : 'Previous 28',
      String(a.n),
      String(a.cancel),
      percent(a.cancel, a.n),
      String(a.arrived),
      String(a.missed),
      percent(a.missed, a.missed + a.arrived),
    ]),
  });
  const failures = await db.query<{ n: number }>(`SELECT count(*)::int n FROM email_outbox WHERE status='FAILED' AND created_at >= $1`, [
    at(-7),
  ]);
  if (failures.rows[0]!.n >= 3) alerts.push('At least three recent emails failed. Check the notification outbox.');
  if (prev.paid >= 10 && cur.net < 0.8 * prev.net)
    alerts.push('Net sales fell by more than 20%. Compare transaction count and average bill.');
  if (cur.voids >= 3 && cur.voids > prev.voids * 1.5)
    alerts.push('Voided bills increased more than 50% or rose from zero. Review recorded reasons.');
  if (cur.open + today.open > 0)
    alerts.push(`${cur.open + today.open} bills remain open since ${day.minus({ days: 28 }).toFormat('d LLL')}. Check payment status.`);
  return { asOf: day.toISODate()!, panels, alerts };
}
