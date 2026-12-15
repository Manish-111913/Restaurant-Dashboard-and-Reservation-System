import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import type { OutlookPlan, PlanStatus } from '@rr/shared';
import type { Queryable } from '../../db/pool.js';
import type { Forecast } from './forecast.js';

// Keep the first forecast each day. Never rewrite history after bookings change.
export async function capture(db: Queryable, f: Forecast) {
  await db.query(`INSERT INTO forecast_snapshots(as_of,forecast) VALUES($1,$2) ON CONFLICT DO NOTHING`, [
    f.generatedAt.slice(0, 10),
    JSON.stringify(f.days.map((d) => ({ date: d.date, parties: d.expectedParties }))),
  ]);
}

export function priorities(f: Forecast) {
  const rank = { critical: 0, warning: 1, info: 2, success: 3 };
  return f.recommendations
    .filter((r) => r.severity !== 'success' && r.title !== 'No demand projected yet')
    .sort((a, b) => rank[a.severity] - rank[b.severity])
    .map((r) => ({
      ...r,
      id: createHash('sha256')
        .update(JSON.stringify([f.window.from, r.title, r.detail]))
        .digest('hex'),
    }));
}

export async function planFor(db: Queryable, f: Forecast): Promise<OutlookPlan> {
  const tasks = priorities(f);
  const { rows } = await db.query<{ action_key: string; status: PlanStatus }>(
    'SELECT action_key,status FROM insight_actions WHERE action_key=ANY($1::text[])',
    [tasks.map((t) => t.id)],
  );
  const status = new Map(rows.map((r) => [r.action_key, r.status]));
  // Compare a consistent seven-day lead, excluding missing snapshots from both sides.
  const snapshots = await db.query<{ forecast: { date: string; parties: number }[] }>(
    `
 SELECT forecast FROM forecast_snapshots WHERE as_of BETWEEN $1::date-35 AND $1::date-8 ORDER BY as_of`,
    [f.generatedAt.slice(0, 10)],
  );
  const actual = new Map(f.history.map((d) => [d.date, d.parties]));
  const weeks = new Map<string, OutlookPlan['accuracy'][number]>();
  for (const row of snapshots.rows) {
    const d = row.forecast[6];
    if (!d || !actual.has(d.date)) continue;
    const n = actual.get(d.date)!;
    const week = DateTime.fromISO(d.date, { zone: 'utc' }).startOf('week').toISODate()!;
    const w = weeks.get(week) ?? { week, predicted: 0, actual: 0, days: 0, meanError: 0 };
    w.predicted += d.parties;
    w.actual += n;
    w.days++;
    w.meanError += Math.abs(n - d.parties);
    weeks.set(week, w);
  }
  return {
    actions: tasks.map((t) => ({ ...t, status: status.get(t.id) ?? 'open' })),
    accuracy: [...weeks.values()].map((w) => ({ ...w, meanError: Math.round((10 * w.meanError) / w.days) / 10 })),
  };
}
