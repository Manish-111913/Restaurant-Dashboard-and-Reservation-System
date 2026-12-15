import type pg from 'pg';
import { DateTime } from 'luxon';
import { automationConfigSchemas, type AutomationKey } from '@rr/shared';
import type { AppDeps } from '../../types.js';
import { withTransaction } from '../../db/tx.js';
import { conflict, notFound } from '../../lib/errors.js';
import { describeSlot, notifyAdmins, notifyUser } from '../notifications/notify.js';
import { enqueueWebhookEvent } from '../webhooks/events.js';
import { computeForecast } from '../insights/forecast.js';
import { getSettings } from '../settings.js';

/**
 * Preset automation flows. Each run is one transaction:
 *   1. pg_try_advisory_xact_lock(flow) — only one runner per flow at a time (several API
 *      instances or a manual "Run now" racing the scheduler simply skip);
 *   2. every action first claims its subject in `automation_actions` (PRIMARY KEY dedupe), then
 *      writes its notification / email / webhook rows in the same transaction.
 * So an action happens exactly once, and a failure rolls back the whole run (logged as FAILED).
 */
export const FLOW_INFO: Record<AutomationKey, { name: string; description: string; schedule: string }> = {
  GUEST_REMINDER: {
    name: 'Guest reminder',
    description: 'Emails and notifies each guest once before their reservation.',
    schedule: 'Every scheduler tick: reservations starting within the configured hours',
  },
  DAILY_DIGEST: {
    name: 'Daily admin digest',
    description: "Yesterday's sales, open bills, today's bookings and the busiest service ahead, sent to every admin.",
    schedule: 'Once a day after the configured time (restaurant time)',
  },
  HIGH_LOAD_ALERT: {
    name: 'High-load alert',
    description: 'Alerts admins and fires a forecast.high_load webhook when a service is forecast above the threshold.',
    schedule: 'Every scheduler tick; each service is alerted once',
  },
  UNPAID_BILL_ALERT: {
    name: 'Unpaid bill alert',
    description: 'Flags bills still unpaid after the configured hours (bills from the last 7 days) and fires a webhook per bill.',
    schedule: 'Every scheduler tick; each bill is flagged once',
  },
};

const UNPAID_LOOKBACK_DAYS = 7;

interface FlowContext {
  c: pg.PoolClient;
  deps: AppDeps;
  runId: number;
  trigger: 'SCHEDULE' | 'MANUAL';
  now: Date;
}
interface FlowResult {
  actions: number;
  summary: string;
}

/** Claims an action subject. Returns false if it was already done (by any run, ever). */
async function claim(ctx: FlowContext, flow: AutomationKey, subject: string): Promise<boolean> {
  const { rowCount } = await ctx.c.query(
    `INSERT INTO automation_actions (flow_key, subject_key, run_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [flow, subject, ctx.runId],
  );
  return rowCount === 1;
}

const inr = (amount: number | string, currency: string) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(Number(amount));

async function guestReminder(ctx: FlowContext, cfg: { hoursBefore: number }): Promise<FlowResult> {
  const zone = ctx.deps.config.timezone;
  const { rows } = await ctx.c.query<{
    id: number;
    starts_at: Date;
    ends_at: Date;
    party_size: number;
    table_name: string;
    customer_id: number;
    email: string;
    full_name: string;
  }>(
    `SELECT r.id, r.starts_at, r.ends_at, r.party_size, t.name AS table_name, u.id AS customer_id, u.email, u.full_name
       FROM reservations r JOIN users u ON u.id = r.customer_id JOIN dining_tables t ON t.id = r.table_id
      WHERE r.status = 'CONFIRMED' AND r.starts_at > $1::timestamptz AND r.starts_at <= $1::timestamptz + make_interval(hours => $2)
      ORDER BY r.starts_at`,
    [ctx.now, cfg.hoursBefore],
  );
  let sent = 0;
  for (const r of rows) {
    // Keyed on the start time too: a reservation moved to a new time gets a fresh reminder.
    if (!(await claim(ctx, 'GUEST_REMINDER', `reservation:${r.id}:${r.starts_at.toISOString()}`))) continue;
    await notifyUser(ctx.c, {
      user: { id: r.customer_id, email: r.email, fullName: r.full_name },
      reservationId: r.id,
      eventType: 'RESERVATION_REMINDER',
      title: 'Reservation reminder',
      body: `A reminder of your reservation #${r.id} for ${r.party_size} guest${r.party_size === 1 ? '' : 's'} at table ${r.table_name} on ${describeSlot(r.starts_at, r.ends_at, zone)}. We look forward to seeing you. If your plans change, you can modify or cancel it in the app.`,
    });
    sent++;
  }
  return { actions: sent, summary: sent ? `Sent ${sent} reminder${sent === 1 ? '' : 's'}` : 'No reminders due' };
}

async function dailyDigest(ctx: FlowContext, cfg: { sendAt: string }): Promise<FlowResult> {
  const { config } = ctx.deps;
  const zone = config.timezone;
  const local = DateTime.fromJSDate(ctx.now, { zone });
  // The scheduler waits for the configured time; a manual run may send earlier. Once a day either way.
  if (ctx.trigger === 'SCHEDULE' && local.toFormat('HH:mm') < cfg.sendAt) return { actions: 0, summary: 'Not yet time' };
  const today = local.startOf('day');
  const subject = `digest:${today.toISODate()}`;
  if (!(await claim(ctx, 'DAILY_DIGEST', subject))) {
    return { actions: 0, summary: `Digest for ${today.toISODate()} was already sent` };
  }
  const yesterday = today.minus({ days: 1 });
  const [sales, open, bookings] = [
    // Sequential: ctx.c is one transaction client, which runs one query at a time.
    await ctx.c.query(
      `SELECT coalesce(sum(subtotal) FILTER (WHERE status = 'PAID'), 0)::text AS net,
              count(*) FILTER (WHERE status = 'PAID')::int AS paid, count(*) FILTER (WHERE status = 'VOIDED')::int AS voided
         FROM bills WHERE issued_at >= $1 AND issued_at < $2`,
      [yesterday.toJSDate(), today.toJSDate()],
    ),
    await ctx.c.query(`SELECT count(*)::int AS n, coalesce(sum(total_amount), 0)::text AS value FROM bills WHERE status = 'UNPAID'`),
    await ctx.c.query(
      `SELECT count(*)::int AS n, coalesce(sum(party_size), 0)::int AS covers,
              count(*) FILTER (WHERE to_char(starts_at AT TIME ZONE $3, 'HH24:MI') < '16:00')::int AS lunch
         FROM reservations WHERE status = 'CONFIRMED' AND starts_at >= $1 AND starts_at < $2`,
      [today.toJSDate(), today.plus({ days: 1 }).toJSDate(), zone],
    ),
  ];
  const settings = await getSettings(ctx.c);
  const forecast = await computeForecast(ctx.c, { now: ctx.now, zone, settings, thresholdPercent: 80 });
  const peak = [...forecast.slots].sort((a, b) => b.utilizationPercent - a.utilizationPercent)[0];
  const s = sales.rows[0];
  const b = bookings.rows[0];
  const o = open.rows[0];
  const body = [
    `Yesterday (${yesterday.toFormat('ccc d LLL')}): net sales ${inr(s.net, config.currency)} from ${s.paid} paid bills${s.voided ? `, ${s.voided} voided` : ''}.`,
    `Open bills: ${o.n} unpaid worth ${inr(o.value, config.currency)}.`,
    `Today: ${b.n} reservations (${b.covers} guests): ${b.lunch} at lunch, ${b.n - b.lunch} at dinner.`,
    peak && peak.expectedParties > 0
      ? `Busiest service this week: ${DateTime.fromISO(peak.date).toFormat('ccc d LLL')} ${peak.shift.toLowerCase()} at ${peak.utilizationPercent}% of capacity (~${peak.expectedParties} parties).`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  const admins = await notifyAdmins(ctx.c, { eventType: 'DAILY_DIGEST', title: `Daily digest · ${today.toFormat('d LLL yyyy')}`, body });
  if (admins === 0) {
    // Release this run's claim so the first admin can still receive today's digest.
    await ctx.c.query(`DELETE FROM automation_actions WHERE flow_key = 'DAILY_DIGEST' AND subject_key = $1 AND run_id = $2`, [
      subject,
      ctx.runId,
    ]);
    return { actions: 0, summary: 'No active admins' };
  }
  return { actions: admins, summary: `Digest sent to ${admins} admin${admins === 1 ? '' : 's'}` };
}

async function highLoadAlert(ctx: FlowContext, cfg: { utilizationPercent: number; daysAhead: number }): Promise<FlowResult> {
  const zone = ctx.deps.config.timezone;
  const settings = await getSettings(ctx.c);
  const forecast = await computeForecast(ctx.c, {
    now: ctx.now,
    zone,
    settings,
    thresholdPercent: cfg.utilizationPercent,
    days: cfg.daysAhead,
  });
  const high = forecast.slots.filter((s) => s.level === 'HIGH');
  const fresh = [];
  for (const s of high) if (await claim(ctx, 'HIGH_LOAD_ALERT', `load:${s.date}:${s.shift}`)) fresh.push(s);
  if (!fresh.length) {
    return { actions: 0, summary: high.length ? `${high.length} high-load service(s), already alerted` : 'No service above threshold' };
  }
  const lines = fresh.map(
    (s) =>
      `${DateTime.fromISO(s.date).toFormat('ccc d LLL')} ${s.shift.toLowerCase()}: ${s.utilizationPercent}% of capacity, ~${s.expectedParties} parties (${s.onBooks} booked), ${s.waitersNeeded} waiters needed, ${s.assigned} assigned at ${s.peakTime}. Check cover and stagger arrivals.`,
  );
  await notifyAdmins(ctx.c, {
    eventType: 'HIGH_LOAD_ALERT',
    title: `High load forecast: ${fresh.length} service${fresh.length === 1 ? '' : 's'}`,
    body: `These services are forecast at or above ${cfg.utilizationPercent}% of table capacity:\n${lines.join('\n')}`,
  });
  for (const s of fresh) {
    await enqueueWebhookEvent(
      ctx.c,
      'forecast.high_load',
      {
        date: s.date,
        shift: s.shift,
        utilizationPercent: s.utilizationPercent,
        thresholdPercent: cfg.utilizationPercent,
        expectedParties: s.expectedParties,
        expectedCovers: s.expectedCovers,
        onBooks: s.onBooks,
        capacity: s.capacity,
        waitersNeeded: s.waitersNeeded,
      },
      { now: ctx.now },
    );
  }
  return { actions: fresh.length, summary: `Alerted ${fresh.length} high-load service${fresh.length === 1 ? '' : 's'}` };
}

async function unpaidBillAlert(ctx: FlowContext, cfg: { afterHours: number }): Promise<FlowResult> {
  const { config } = ctx.deps;
  const { rows } = await ctx.c.query<{
    id: number;
    bill_number: string;
    total_amount: string;
    issued_at: Date;
    table_name: string;
    waiter_name: string;
    waiter_id: number;
    table_id: number;
  }>(
    `SELECT b.id, b.bill_number, b.total_amount, b.issued_at, t.name AS table_name, t.id AS table_id, w.full_name AS waiter_name, w.id AS waiter_id
       FROM bills b JOIN dining_tables t ON t.id = b.table_id JOIN users w ON w.id = b.waiter_id
      WHERE b.status = 'UNPAID' AND b.issued_at <= $1::timestamptz - make_interval(hours => $2)
        AND b.issued_at > $1::timestamptz - make_interval(days => $3)
      ORDER BY b.issued_at`,
    [ctx.now, cfg.afterHours, UNPAID_LOOKBACK_DAYS],
  );
  const fresh = [];
  for (const b of rows) if (await claim(ctx, 'UNPAID_BILL_ALERT', `bill:${b.id}`)) fresh.push(b);
  if (!fresh.length) return { actions: 0, summary: 'No newly overdue bills' };
  const zone = config.timezone;
  await notifyAdmins(ctx.c, {
    eventType: 'UNPAID_BILL_ALERT',
    title: `${fresh.length} bill${fresh.length === 1 ? '' : 's'} unpaid for over ${cfg.afterHours}h`,
    body: fresh
      .map(
        (b) =>
          `${b.bill_number} · ${b.table_name} · ${b.waiter_name} · ${inr(b.total_amount, config.currency)} · issued ${DateTime.fromJSDate(b.issued_at, { zone }).toFormat('d LLL HH:mm')}`,
      )
      .join('\n'),
  });
  for (const b of fresh) {
    await enqueueWebhookEvent(
      ctx.c,
      'bill.unpaid_overdue',
      {
        bill: {
          id: b.id,
          billNumber: b.bill_number,
          totalAmount: b.total_amount,
          issuedAt: DateTime.fromJSDate(b.issued_at, { zone }).toISO(),
          table: { id: b.table_id, name: b.table_name },
          waiter: { id: b.waiter_id, fullName: b.waiter_name },
        },
        overdueAfterHours: cfg.afterHours,
      },
      { now: ctx.now },
    );
  }
  return { actions: fresh.length, summary: `Flagged ${fresh.length} overdue bill${fresh.length === 1 ? '' : 's'}` };
}

const HANDLERS: { [K in AutomationKey]: (ctx: FlowContext, cfg: never) => Promise<FlowResult> } = {
  GUEST_REMINDER: guestReminder,
  DAILY_DIGEST: dailyDigest,
  HIGH_LOAD_ALERT: highLoadAlert,
  UNPAID_BILL_ALERT: unpaidBillAlert,
};

export interface RunOutcome {
  runId: number | null;
  status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED';
  actions: number;
  summary: string;
}

/**
 * Runs one flow. Scheduled runs that do nothing are not logged (the scheduler ticks every
 * minute); manual runs and runs that act or fail always are.
 */
export async function runFlow(
  deps: AppDeps,
  key: AutomationKey,
  trigger: 'SCHEDULE' | 'MANUAL',
  actorId: number | null = null,
): Promise<RunOutcome> {
  const startedAt = deps.now();
  try {
    return await withTransaction(deps.pool, async (c) => {
      const { rows } = await c.query<{ enabled: boolean; config: unknown }>(`SELECT enabled, config FROM automation_flows WHERE key = $1`, [
        key,
      ]);
      const flow = rows[0];
      if (!flow) throw notFound('Automation');
      if (!flow.enabled) {
        if (trigger === 'MANUAL') throw conflict('FLOW_DISABLED', 'Enable this automation before running it.');
        return { runId: null, status: 'SKIPPED' as const, actions: 0, summary: 'Disabled' };
      }
      const lock = await c.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtext('automation:' || $1)) AS ok`, [key]);
      if (!lock.rows[0]!.ok) return { runId: null, status: 'SKIPPED' as const, actions: 0, summary: 'Another run is in progress' };
      const cfg = automationConfigSchemas[key].parse(flow.config);
      const run = await c.query<{ id: number }>(
        `INSERT INTO automation_runs (flow_key, trigger, status, summary, started_at, triggered_by)
         VALUES ($1, $2, 'SUCCEEDED', '', $3, $4) RETURNING id`,
        [key, trigger, startedAt, actorId],
      );
      const runId = run.rows[0]!.id;
      const result = await HANDLERS[key]({ c, deps, runId, trigger, now: startedAt }, cfg as never);
      if (trigger === 'SCHEDULE' && result.actions === 0) {
        await c.query(`DELETE FROM automation_runs WHERE id = $1`, [runId]);
        return { runId: null, status: 'SKIPPED' as const, ...result };
      }
      await c.query(`UPDATE automation_runs SET actions = $2, summary = $3, finished_at = now() WHERE id = $1`, [
        runId,
        result.actions,
        result.summary,
      ]);
      return { runId, status: 'SUCCEEDED' as const, ...result };
    });
  } catch (err) {
    if ((err as { status?: number }).status && (err as { status: number }).status < 500) throw err; // 404 / 409 to the caller
    deps.logger.error({ err, flow: key }, 'Automation run failed');
    // The run's own transaction rolled back (nothing was half-sent); record the failure separately.
    const { rows } = await deps.pool.query<{ id: number }>(
      `INSERT INTO automation_runs (flow_key, trigger, status, summary, error, started_at, triggered_by)
       VALUES ($1, $2, 'FAILED', 'Run failed; nothing was sent', $3, $4, $5) RETURNING id`,
      [key, trigger, (err as Error).message.slice(0, 500), startedAt, actorId],
    );
    return { runId: rows[0]!.id, status: 'FAILED', actions: 0, summary: 'Run failed; nothing was sent' };
  }
}
