import { DateTime } from 'luxon';
import { DINNER_STARTS_AT, type Shift } from '@rr/shared';
import type { Queryable } from '../../db/pool.js';
import type { RestaurantSettings } from '../settings.js';

/**
 * Next-week load forecast: a small, explainable local model computed from the
 * restaurant's own history in PostgreSQL. No external service is involved.
 *
 * For every day × shift (Lunch < 16:00 ≤ Dinner) of the next `days` days:
 *  1. Baseline  = weighted average of the same weekday & shift over the last 8 weeks
 *                 (weights 8,7,…,1: recent weeks count more). Parties = reservations + walk-ins.
 *  2. Trend     = parties in the last 28 days ÷ the 28 days before, clamped to [0.80, 1.25].
 *  3. Expected  = max(reservations already on the books, baseline × trend) + walk-ins × trend.
 *                 A forecast is never below what is already booked.
 *  4. Capacity  = active tables × table turns in the shift (shift length ÷ standard duration).
 *  5. Staffing  = one waiter per 4 tables seated at once (the restaurant's 4-tables-per-waiter policy).
 * Walk-in parties are bills without a reservation; their arrival is the issue time minus the
 * standard meal duration. Revenue uses the average net check (subtotal) of PAID bills per shift.
 */

export const HISTORY_WEEKS = 8;
export const TREND_DAYS = 28;
export const TREND_CLAMP = [0.8, 1.25] as const;
export const TABLES_PER_WAITER = 4;

export type LoadLevel = 'QUIET' | 'NORMAL' | 'BUSY' | 'HIGH';

export interface ForecastSlot {
  date: string;
  weekday: string;
  shift: Shift;
  onBooks: number;
  onBooksCovers: number;
  expectedReservations: number;
  expectedWalkIns: number;
  expectedParties: number;
  expectedCovers: number;
  capacity: number;
  utilizationPercent: number;
  level: LoadLevel;
  expectedNetSales: string;
  waitersNeeded: number;
  historyWeeks: number;
  confidence: 'low' | 'medium' | 'high';
}

export interface Recommendation {
  severity: 'critical' | 'warning' | 'info' | 'success';
  title: string;
  detail: string;
}

export interface Forecast {
  generatedAt: string;
  method: string[];
  window: { from: string; to: string; days: number };
  thresholdPercent: number;
  trend: { ratio: number; rawRatio: number | null; last28Parties: number; previous28Parties: number };
  cancellationRatePercent: number;
  activeTables: number;
  activeWaiters: number;
  turns: Record<Shift, number>;
  slots: ForecastSlot[];
  days: Array<{
    date: string;
    weekday: string;
    expectedParties: number;
    expectedCovers: number;
    onBooks: number;
    expectedNetSales: string;
    peakUtilizationPercent: number;
    level: LoadLevel;
  }>;
  totals: { expectedParties: number; expectedCovers: number; onBooks: number; expectedNetSales: string; expectedCancellations: number };
  history: Array<{ date: string; parties: number }>;
  topItems: Array<{ name: string; expectedQuantity: number; last28Quantity: number }>;
  recommendations: Recommendation[];
}

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const round1 = (n: number) => Math.round(n * 10) / 10;
const key = (date: string, shift: Shift) => `${date}|${shift}`;

export function levelFor(utilizationPercent: number, thresholdPercent: number): LoadLevel {
  if (utilizationPercent >= thresholdPercent) return 'HIGH';
  if (utilizationPercent >= 50) return 'BUSY';
  if (utilizationPercent >= 25) return 'NORMAL';
  return 'QUIET';
}

export function turnsFor(settings: RestaurantSettings): Record<Shift, number> {
  const split = minutesOf(DINNER_STARTS_AT);
  const lunch = Math.max(0, split - minutesOf(settings.openingTime));
  const dinner = Math.max(0, minutesOf(settings.closingTime) - Math.max(split, minutesOf(settings.openingTime)));
  const d = settings.defaultDurationMinutes;
  return { LUNCH: lunch > 0 ? Math.max(1, Math.floor(lunch / d)) : 0, DINNER: dinner > 0 ? Math.max(1, Math.floor(dinner / d)) : 0 };
}

export async function computeForecast(
  db: Queryable,
  opts: { now: Date; zone: string; settings: RestaurantSettings; thresholdPercent: number; days?: number },
): Promise<Forecast> {
  const { zone, settings, thresholdPercent } = opts;
  const days = opts.days ?? 7;
  const today = DateTime.fromJSDate(opts.now, { zone }).startOf('day');
  const firstDay = today.plus({ days: 1 });
  const endDay = firstDay.plus({ days }); // exclusive
  const histStart = today.minus({ weeks: HISTORY_WEEKS });
  const duration = settings.defaultDurationMinutes;
  const p = { zone, split: DINNER_STARTS_AT };

  // Sequential on purpose: `db` may be a single transaction client (the high-load alert runs inside one).
  const [resRows, walkRows, checkRows, itemRows, counts] = [
    // Reservations by local date × shift × status, history window through the forecast window.
    await db.query<{ d: string; shift: Shift; status: string; n: number; covers: number }>(
      `SELECT to_char((r.starts_at AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS d,
              CASE WHEN to_char(r.starts_at AT TIME ZONE $3, 'HH24:MI') < $4 THEN 'LUNCH' ELSE 'DINNER' END AS shift,
              CASE WHEN r.no_show_at IS NOT NULL THEN 'NO_SHOW' ELSE r.status::text END AS status,
              count(*)::int AS n, coalesce(sum(r.party_size), 0)::int AS covers
         FROM reservations r
        WHERE r.starts_at >= $1 AND r.starts_at < $2
        GROUP BY 1, 2, 3`,
      [histStart.toJSDate(), endDay.toJSDate(), p.zone, p.split],
    ),
    // Walk-in parties (bills without a reservation, not voided), arrival = issue − duration.
    await db.query<{ d: string; shift: Shift; n: number }>(
      `WITH w AS (SELECT (b.issued_at - make_interval(mins => $4)) AT TIME ZONE $3 AS arrived
                    FROM bills b
                   WHERE b.reservation_id IS NULL AND b.status <> 'VOIDED' AND b.issued_at >= $1 AND b.issued_at < $2)
       SELECT to_char(arrived::date, 'YYYY-MM-DD') AS d,
              CASE WHEN to_char(arrived, 'HH24:MI') < $5 THEN 'LUNCH' ELSE 'DINNER' END AS shift, count(*)::int AS n
         FROM w GROUP BY 1, 2`,
      [histStart.toJSDate(), today.toJSDate(), p.zone, duration, p.split],
    ),
    // Average net check per shift (PAID bills in the history window).
    await db.query<{ shift: Shift; avg: string | null }>(
      `SELECT CASE WHEN to_char((b.issued_at - make_interval(mins => $4)) AT TIME ZONE $3, 'HH24:MI') < $5 THEN 'LUNCH' ELSE 'DINNER' END AS shift,
              round(avg(b.subtotal), 2)::text AS avg
         FROM bills b WHERE b.status = 'PAID' AND b.issued_at >= $1 AND b.issued_at < $2
        GROUP BY 1`,
      [histStart.toJSDate(), today.toJSDate(), p.zone, duration, p.split],
    ),
    // Items sold on PAID bills in the last 28 days.
    await db.query<{ name: string; qty: number }>(
      `SELECT i.item_name AS name, sum(i.quantity)::int AS qty
         FROM bill_items i JOIN bills b ON b.id = i.bill_id
        WHERE b.status = 'PAID' AND b.issued_at >= $1 AND b.issued_at < $2
        GROUP BY 1 ORDER BY qty DESC, name LIMIT 8`,
      [today.minus({ days: TREND_DAYS }).toJSDate(), today.toJSDate()],
    ),
    await db.query<{ tables: number; waiters: number }>(
      `SELECT (SELECT count(*)::int FROM dining_tables WHERE is_active) AS tables,
              (SELECT count(*)::int FROM users WHERE role = 'WAITER' AND is_active) AS waiters`,
    ),
  ];

  // ---- Index the history ----
  const confirmed = new Map<string, { n: number; covers: number }>();
  let cancelled = 0;
  let totalHist = 0;
  for (const r of resRows.rows) {
    const k = key(r.d, r.shift);
    if (r.status === 'CONFIRMED') confirmed.set(k, { n: r.n, covers: r.covers });
    if (r.d < today.toISODate()!) {
      totalHist += r.n;
      if (r.status === 'CANCELLED') cancelled += r.n;
    }
  }
  const walkIns = new Map(walkRows.rows.map((r) => [key(r.d, r.shift), r.n]));
  const avgCheck: Record<Shift, number> = { LUNCH: 0, DINNER: 0 };
  for (const r of checkRows.rows) avgCheck[r.shift] = Number(r.avg ?? 0);
  // A walk-in-only restaurant can have sales long before its first reservation.
  const firstData = [...resRows.rows, ...walkRows.rows].reduce((first, row) => (row.d < first ? row.d : first), today.toISODate()!);
  const activeTables = counts.rows[0]?.tables ?? 0;
  const activeWaiters = counts.rows[0]?.waiters ?? 0;
  const turns = turnsFor(settings);

  const partiesOn = (date: string) =>
    (['LUNCH', 'DINNER'] as const).reduce((sum, s) => sum + (confirmed.get(key(date, s))?.n ?? 0) + (walkIns.get(key(date, s)) ?? 0), 0);

  // ---- Trend: last 28 days vs the 28 before ----
  let last28 = 0;
  let prev28 = 0;
  const history: Forecast['history'] = [];
  for (let i = 2 * TREND_DAYS; i >= 1; i--) {
    const d = today.minus({ days: i }).toISODate()!;
    const n = partiesOn(d);
    if (i <= TREND_DAYS) {
      last28 += n;
      history.push({ date: d, parties: n });
    } else prev28 += n;
  }
  const rawRatio = prev28 > 0 ? last28 / prev28 : null;
  const trend = rawRatio === null ? 1 : Math.min(TREND_CLAMP[1], Math.max(TREND_CLAMP[0], rawRatio));

  // Average party size per shift from history (fallback 2.5 when there is none).
  const avgParty: Record<Shift, number> = { LUNCH: 2.5, DINNER: 2.5 };
  for (const s of ['LUNCH', 'DINNER'] as const) {
    let n = 0;
    let covers = 0;
    for (const [k, v] of confirmed) {
      if (k.endsWith(s) && k < today.toISODate()!) {
        n += v.n;
        covers += v.covers;
      }
    }
    if (n > 0) avgParty[s] = covers / n;
  }

  // ---- Forecast each day × shift ----
  const slots: ForecastSlot[] = [];
  for (let i = 0; i < days; i++) {
    const day = firstDay.plus({ days: i });
    const date = day.toISODate()!;
    for (const shift of ['LUNCH', 'DINNER'] as const) {
      if (turns[shift] === 0) continue;
      let wRes = 0;
      let wWalk = 0;
      let wSum = 0;
      let weeks = 0;
      for (let k = 1; k <= HISTORY_WEEKS; k++) {
        const past = day.minus({ weeks: k }).toISODate()!;
        if (past >= today.toISODate()! || past < firstData) continue;
        const weight = HISTORY_WEEKS + 1 - k;
        wRes += weight * (confirmed.get(key(past, shift))?.n ?? 0);
        wWalk += weight * (walkIns.get(key(past, shift)) ?? 0);
        wSum += weight;
        weeks++;
      }
      const baseRes = wSum ? wRes / wSum : 0;
      const baseWalk = wSum ? wWalk / wSum : 0;
      const booked = confirmed.get(key(date, shift)) ?? { n: 0, covers: 0 };
      const expectedReservations = Math.max(booked.n, Math.round(baseRes * trend));
      const expectedWalkIns = Math.round(baseWalk * trend);
      const expectedParties = expectedReservations + expectedWalkIns;
      const capacity = activeTables * turns[shift];
      const utilizationPercent = capacity ? Math.round((expectedParties / capacity) * 100) : 0;
      const extraParties = expectedParties - booked.n;
      slots.push({
        date,
        weekday: day.toFormat('cccc'),
        shift,
        onBooks: booked.n,
        onBooksCovers: booked.covers,
        expectedReservations,
        expectedWalkIns,
        expectedParties,
        expectedCovers: Math.round(booked.covers + extraParties * avgParty[shift]),
        capacity,
        utilizationPercent,
        level: levelFor(utilizationPercent, thresholdPercent),
        expectedNetSales: (expectedParties * avgCheck[shift]).toFixed(2),
        waitersNeeded: expectedParties ? Math.max(1, Math.ceil(expectedParties / turns[shift] / TABLES_PER_WAITER)) : 0,
        historyWeeks: weeks,
        confidence: weeks >= 6 ? 'high' : weeks >= 3 ? 'medium' : 'low',
      });
    }
  }

  const dayRows: Forecast['days'] = [];
  for (let i = 0; i < days; i++) {
    const day = firstDay.plus({ days: i });
    const date = day.toISODate()!;
    const s = slots.filter((x) => x.date === date);
    const peak = Math.max(0, ...s.map((x) => x.utilizationPercent));
    dayRows.push({
      date,
      weekday: day.toFormat('cccc'),
      expectedParties: s.reduce((a, x) => a + x.expectedParties, 0),
      expectedCovers: s.reduce((a, x) => a + x.expectedCovers, 0),
      onBooks: s.reduce((a, x) => a + x.onBooks, 0),
      expectedNetSales: s.reduce((a, x) => a + Number(x.expectedNetSales), 0).toFixed(2),
      peakUtilizationPercent: peak,
      level: levelFor(peak, thresholdPercent),
    });
  }

  const cancellationRatePercent = totalHist ? round1((cancelled / totalHist) * 100) : 0;
  const totals = {
    expectedParties: dayRows.reduce((a, d) => a + d.expectedParties, 0),
    expectedCovers: dayRows.reduce((a, d) => a + d.expectedCovers, 0),
    onBooks: dayRows.reduce((a, d) => a + d.onBooks, 0),
    expectedNetSales: dayRows.reduce((a, d) => a + Number(d.expectedNetSales), 0).toFixed(2),
    expectedCancellations: Math.round((dayRows.reduce((a, d) => a + d.onBooks, 0) * cancellationRatePercent) / 100),
  };

  const parties28 = last28 || 1;
  const topItems = itemRows.rows.map((r) => ({
    name: r.name,
    last28Quantity: r.qty,
    expectedQuantity: Math.round((r.qty / parties28) * totals.expectedParties),
  }));

  return {
    generatedAt: DateTime.fromJSDate(opts.now, { zone }).toISO()!,
    method: [
      `Baseline: weighted average of the same weekday and shift over the last ${HISTORY_WEEKS} weeks (recent weeks weigh more).`,
      `Trend: parties in the last ${TREND_DAYS} days vs the ${TREND_DAYS} days before, clamped to ${TREND_CLAMP[0]}–${TREND_CLAMP[1]}.`,
      'Reservations never fall below what is already booked; walk-ins come from bills without a reservation.',
      `Capacity: active tables × table turns per shift (${duration}-minute sittings). Lunch starts before ${DINNER_STARTS_AT}, dinner from ${DINNER_STARTS_AT}.`,
      `Staffing: one waiter per ${TABLES_PER_WAITER} tables seated at the same time.`,
    ],
    window: { from: firstDay.toISODate()!, to: endDay.minus({ days: 1 }).toISODate()!, days },
    thresholdPercent,
    trend: {
      ratio: round1(trend * 100) / 100,
      rawRatio: rawRatio === null ? null : Math.round(rawRatio * 100) / 100,
      last28Parties: last28,
      previous28Parties: prev28,
    },
    cancellationRatePercent,
    activeTables,
    activeWaiters,
    turns,
    slots,
    days: dayRows,
    totals,
    history,
    topItems,
    recommendations: recommend({ slots, dayRows, trend, rawRatio, cancellationRatePercent, activeWaiters, topItems, thresholdPercent }),
  };
}

const shortDay = (date: string) => DateTime.fromISO(date).toFormat('ccc d LLL');
const shiftName = (s: Shift) => (s === 'LUNCH' ? 'lunch' : 'dinner');

/** Rule-based suggestions an admin can act on. Deterministic: same data → same advice. */
export function recommend(f: {
  slots: ForecastSlot[];
  dayRows: Forecast['days'];
  trend: number;
  rawRatio: number | null;
  cancellationRatePercent: number;
  activeWaiters: number;
  topItems: Forecast['topItems'];
  thresholdPercent: number;
}): Recommendation[] {
  const out: Recommendation[] = [];
  const high = f.slots.filter((s) => s.level === 'HIGH').sort((a, b) => b.utilizationPercent - a.utilizationPercent);
  for (const s of high.slice(0, 3)) {
    out.push({
      severity: 'critical',
      title: `${shortDay(s.date)} ${shiftName(s.shift)} at ${s.utilizationPercent}% of capacity`,
      detail:
        `About ${s.expectedParties} parties (${s.expectedCovers} guests) for ${s.capacity} table-turns; ${s.onBooks} already booked. ` +
        `Roster ${s.waitersNeeded} waiter${s.waitersNeeded === 1 ? '' : 's'}, stagger seatings and keep walk-in waiting times visible.`,
    });
  }
  const short = f.slots.filter((s) => s.waitersNeeded > f.activeWaiters);
  if (short.length) {
    out.push({
      severity: 'warning',
      title: `Staffing gap in ${short.length} service${short.length === 1 ? '' : 's'}`,
      detail: `Peak needs ${Math.max(...short.map((s) => s.waitersNeeded))} waiters but only ${f.activeWaiters} are active. Add cover or limit bookings.`,
    });
  }
  const busy = f.slots.filter((s) => s.level === 'BUSY');
  if (!high.length && busy.length) {
    const top = busy.sort((a, b) => b.utilizationPercent - a.utilizationPercent)[0]!;
    out.push({
      severity: 'info',
      title: `Busiest service: ${shortDay(top.date)} ${shiftName(top.shift)}`,
      detail: `Forecast ${top.utilizationPercent}% of capacity (${top.expectedParties} parties). Below the ${f.thresholdPercent}% alert threshold.`,
    });
  }
  const hasDemand = f.slots.some((s) => s.expectedParties > 0);
  if (!hasDemand) {
    out.push({
      severity: 'info',
      title: 'No demand projected yet',
      detail: 'Record bookings and walk-ins, then close paid bills with menu items to improve the forecast and kitchen prep estimates.',
    });
  }
  const quietLunches = f.slots.filter((s) => hasDemand && s.shift === 'LUNCH' && s.level === 'QUIET');
  if (quietLunches.length >= 2) {
    out.push({
      severity: 'info',
      title: `${quietLunches.length} quiet lunches ahead`,
      detail: `${quietLunches.map((s) => DateTime.fromISO(s.date).toFormat('ccc')).join(', ')} lunch are under 25% of capacity: consider a set-lunch offer or a lighter roster.`,
    });
  }
  if (f.rawRatio !== null && Math.abs(f.rawRatio - 1) >= 0.05) {
    const pct = Math.round((f.rawRatio - 1) * 100);
    out.push({
      severity: pct > 0 ? 'success' : 'warning',
      title: `Demand ${pct > 0 ? 'up' : 'down'} ${Math.abs(pct)}% on the previous four weeks`,
      detail:
        f.trend !== f.rawRatio
          ? `The forecast applies a capped ${Math.round((f.trend - 1) * 100)}% adjustment so one unusual month cannot swing it too far.`
          : 'The forecast applies this trend to the weekday baseline.',
    });
  }
  if (f.cancellationRatePercent >= 10) {
    out.push({
      severity: 'warning',
      title: `Cancellation rate ${f.cancellationRatePercent}%`,
      detail: 'Keep the 24-hour guest reminder automation on and offer released tables to walk-ins.',
    });
  }
  if (f.topItems.length) {
    out.push({
      severity: 'info',
      title: 'Prep list for the week',
      detail: f.topItems
        .slice(0, 4)
        .map((i) => `${i.name} ≈ ${i.expectedQuantity}`)
        .join(', '),
    });
  }
  if (!out.length) out.push({ severity: 'success', title: 'A steady week', detail: 'No service is forecast near capacity.' });
  return out;
}
