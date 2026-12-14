import argon2 from 'argon2';
import type pg from 'pg';
import { DateTime } from 'luxon';
import { withTransaction } from '../db/tx.js';
import { computeBill } from '../lib/money.js';
import { describeSlot } from '../modules/notifications/notify.js';
import { newWebhookSecret } from '../modules/webhooks/events.js';
import { WEBHOOK_EVENTS } from '@rr/shared';
import { DEMO_PASSWORDS, MENU, VOID_REASONS, ZONE, prng, slug } from './seed.js';

/**
 * Second, independent demo seed ("demo-v2-insights"), applied after demo-v1.
 * It never touches November 2026 (the assignment's reporting month). It adds:
 *  - more fictional guests;
 *  - October 2026 (quieter) and December 2026 up to yesterday (busier) so the forecast has
 *    eight weeks of history and a visible upward trend;
 *  - today's service (some seated, one table settling its bill) for the live floor plan;
 *  - next week's bookings, including a busy Friday and a near-full Saturday dinner;
 *  - an optional demo webhook endpoint (DEMO_WEBHOOK_URL) pointing at the request inspector.
 * Idempotent like demo-v1: guarded by its own marker row, in one transaction.
 */
export const EXTRAS_SEED_NAME = 'demo-v2-insights';

const MORE_GUESTS = [
  'Tara Mukherjee',
  'Nikhil Agarwal',
  'Pooja Hegde',
  'Manish Tiwari',
  'Ritika Sen',
  'Omkar Patil',
  'Zoya Siddiqui',
  'Harsh Vardhan',
  'Lakshmi Iyengar',
  'Devansh Chopra',
  'Meghna Pillai',
  'Yusuf Khan',
  'Shreya Ghosh',
  'Varun Bhatt',
  'Nandini Krishnan',
  'Kunal Saxena',
  'Aisha Thomas',
  'Gaurav Malhotra',
];

const DURATION_MIN = 120;
const LUNCH_SLOTS = ['12:00', '12:30', '13:00', '13:30', '14:00', '14:30', '15:00'];
const DINNER_SLOTS = ['16:00', '17:00', '18:00', '18:30', '19:00', '19:30', '20:00', '20:30', '21:00'];
const PEAK_SLOTS = ['19:00', '19:30', '20:00', '20:30', '21:00'];

type Interval = [number, number];

export async function seedDemoExtras(
  pool: pg.Pool,
  opts: { now?: Date; log?: (m: string) => void; webhookUrl?: string } = {},
): Promise<{ applied: boolean }> {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? new Date();
  return withTransaction(pool, async (c) => {
    const v1 = await c.query(`SELECT 1 FROM seed_runs WHERE name = 'demo-v1'`);
    if (!v1.rowCount) {
      log('Insights seed skipped: the base demo seed has not been applied.');
      return { applied: false };
    }
    const marker = await c.query(`INSERT INTO seed_runs (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING name`, [EXTRAS_SEED_NAME]);
    if (!marker.rowCount) {
      log(`Seed "${EXTRAS_SEED_NAME}" already applied; nothing to do.`);
      return { applied: false };
    }
    const rnd = prng(20261214);
    const ms = (d: DateTime) => d.toMillis();

    // ---- Areas for the demo tables (same rule as demo-v1's inserts, for installs seeded before areas existed) ----
    await c.query(`UPDATE dining_tables SET area = CASE WHEN table_number <= 8 THEN 'Main Hall' WHEN table_number <= 14 THEN 'Terrace' ELSE 'Garden' END
                    WHERE name ~ '^T[0-9]{2}$'`);

    // ---- More fictional guests ----
    const hash = await argon2.hash(DEMO_PASSWORDS.customer, { type: argon2.argon2id });
    for (const [i, name] of MORE_GUESTS.entries()) {
      await c.query(
        `INSERT INTO users (email, full_name, phone, password_hash, role, created_at)
         VALUES ($1, $2, $3, $4, 'CUSTOMER', $5) ON CONFLICT DO NOTHING`,
        [
          `${slug(name)}@example.test`,
          name,
          `+91 96000 ${String(20000 + i).padStart(5, '0')}`,
          hash,
          DateTime.fromISO('2026-09-20', { zone: ZONE }).toJSDate(),
        ],
      );
    }
    const customers = (
      await c.query<{ id: number; full_name: string }>(
        `SELECT id, full_name FROM users WHERE role = 'CUSTOMER' AND is_active AND email LIKE '%@example.test' AND email NOT LIKE 'e2e.%' ORDER BY id`,
      )
    ).rows;
    const tables = (
      await c.query<{ id: number; name: string; capacity: number }>(
        `SELECT id, name, capacity FROM dining_tables WHERE is_active ORDER BY table_number`,
      )
    ).rows;
    const assignments = (
      await c.query<{ table_id: number; waiter_id: number; effective_from: Date; effective_to: Date | null }>(
        `SELECT table_id, waiter_id, effective_from, effective_to FROM waiter_assignments`,
      )
    ).rows;
    const waiterAt = (tableId: number, when: Date) =>
      assignments.find((a) => a.table_id === tableId && a.effective_from <= when && (!a.effective_to || a.effective_to > when))?.waiter_id;

    // ---- Overlap maps, primed with every CONFIRMED reservation already in the database ----
    const byTable = new Map<number, Interval[]>();
    const byCustomer = new Map<number, Interval[]>();
    const add = (m: Map<number, Interval[]>, k: number, iv: Interval) => m.set(k, [...(m.get(k) ?? []), iv]);
    const clash = (m: Map<number, Interval[]>, k: number, [s, e]: Interval) => !!m.get(k)?.some(([a, b]) => s < b && a < e);
    for (const r of (await c.query(`SELECT table_id, customer_id, starts_at, ends_at FROM reservations WHERE status = 'CONFIRMED'`)).rows) {
      const iv: Interval = [r.starts_at.getTime(), r.ends_at.getTime()];
      add(byTable, r.table_id, iv);
      add(byCustomer, r.customer_id, iv);
    }

    let reservationCount = 0;
    let billCount = 0;

    const insertBill = async (tableId: number, issuedAt: Date, reservationId: number | null, status: 'PAID' | 'UNPAID' | 'VOIDED') => {
      const waiter = waiterAt(tableId, issuedAt);
      if (!waiter) return;
      const lines = Array.from({ length: rnd.int(2, 6) }, () => {
        const [name, price] = rnd.pick(MENU);
        return { name, quantity: rnd.int(1, 3), unitPrice: price };
      });
      const calc = computeBill(lines, '5.00');
      const { rows } = await c.query<{ id: number }>(
        `INSERT INTO bills (table_id, waiter_id, reservation_id, issued_at, subtotal, tax_rate_percent, tax_amount, total_amount,
                            status, paid_at, voided_at, void_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $4) RETURNING id`,
        [
          tableId,
          waiter,
          reservationId,
          issuedAt,
          calc.subtotal,
          calc.taxRatePercent,
          calc.taxAmount,
          calc.totalAmount,
          status,
          status === 'PAID' ? new Date(issuedAt.getTime() + rnd.int(3, 20) * 60_000) : null,
          status === 'VOIDED' ? new Date(issuedAt.getTime() + rnd.int(2, 30) * 60_000) : null,
          status === 'VOIDED' ? rnd.pick(VOID_REASONS) : null,
        ],
      );
      for (const it of calc.items) {
        await c.query(
          `INSERT INTO bill_items (bill_id, line_no, item_name, quantity, unit_price, line_total) VALUES ($1, $2, $3, $4, $5, $6)`,
          [rows[0]!.id, it.lineNo, it.name, it.quantity, it.unitPrice, it.lineTotal],
        );
      }
      billCount++;
    };
    const pastStatus = () => {
      const roll = rnd.next();
      return roll < 0.05 ? ('VOIDED' as const) : roll < 0.07 ? ('UNPAID' as const) : ('PAID' as const);
    };

    /** Tries to book one party at `time` on `day`; returns the reservation or null if nothing fits. */
    const book = async (day: DateTime, time: string, cancelRate: number) => {
      for (let attempt = 0; attempt < 25; attempt++) {
        const party = rnd.pick([2, 2, 2, 3, 4, 4, 4, 5, 6, 1]);
        const fitting = tables.filter((t) => t.capacity >= party);
        const minCap = Math.min(...fitting.map((t) => t.capacity));
        const table = rnd.pick(rnd.next() < 0.75 ? fitting.filter((t) => t.capacity === minCap) : fitting);
        const cust = rnd.pick(customers);
        const start = DateTime.fromISO(`${day.toISODate()}T${time}`, { zone: ZONE });
        const iv: Interval = [ms(start), ms(start.plus({ minutes: DURATION_MIN }))];
        const cancelled = rnd.next() < cancelRate;
        if (!cancelled && (clash(byTable, table.id, iv) || clash(byCustomer, cust.id, iv))) continue;
        const startsAt = new Date(iv[0]);
        const endsAt = new Date(iv[1]);
        const lead = rnd.int(1, 14) * 86_400_000 + rnd.int(0, 600) * 60_000;
        // Booked 1–14 days ahead, never "in the future" relative to now.
        const createdAt = new Date(Math.min(iv[0] - lead, now.getTime() - rnd.int(1, 72) * 3_600_000));
        const cancelledAt = cancelled
          ? new Date(Math.min(now.getTime(), createdAt.getTime() + (iv[0] - createdAt.getTime()) * rnd.next() * 0.8))
          : null;
        const { rows } = await c.query<{ id: number }>(
          `INSERT INTO reservations (customer_id, table_id, party_size, starts_at, ends_at, status, cancelled_at, cancelled_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9::timestamptz, coalesce($7::timestamptz, $9::timestamptz)) RETURNING id`,
          [
            cust.id,
            table.id,
            party,
            startsAt,
            endsAt,
            cancelled ? 'CANCELLED' : 'CONFIRMED',
            cancelledAt,
            cancelled ? cust.id : null,
            createdAt,
          ],
        );
        const id = rows[0]!.id;
        const state = { tableId: table.id, partySize: party, startsAt, endsAt };
        await c.query(
          `INSERT INTO reservation_events (reservation_id, event_type, actor_id, after_state, created_at) VALUES ($1, 'CREATED', $2, $3, $4)`,
          [id, cust.id, { ...state, status: 'CONFIRMED' }, createdAt],
        );
        await c.query(
          `INSERT INTO notifications (user_id, reservation_id, event_type, title, body, read_at, created_at)
           VALUES ($1, $2, 'RESERVATION_CONFIRMED', 'Reservation confirmed', $3, $4, $4)`,
          [
            cust.id,
            id,
            `Your reservation #${id} for ${party} guest${party === 1 ? '' : 's'} at table ${table.name} on ${describeSlot(startsAt, endsAt, ZONE)} is confirmed.`,
            createdAt,
          ],
        );
        if (cancelled) {
          await c.query(
            `INSERT INTO reservation_events (reservation_id, event_type, actor_id, before_state, after_state, created_at)
             VALUES ($1, 'CANCELLED', $2, $3, $4, $5)`,
            [id, cust.id, { ...state, status: 'CONFIRMED' }, { ...state, status: 'CANCELLED' }, cancelledAt],
          );
        } else {
          add(byTable, table.id, iv);
          add(byCustomer, cust.id, iv);
        }
        reservationCount++;
        return { id, tableId: table.id, startsAt, endsAt, cancelled };
      }
      return null;
    };
    const pickTime = (dinnerShare: number) =>
      rnd.next() < dinnerShare ? rnd.pick(rnd.next() < 0.7 ? PEAK_SLOTS : DINNER_SLOTS) : rnd.pick(LUNCH_SLOTS);

    /** A finished day: reservations with bills, plus walk-in bills. */
    const pastDay = async (day: DateTime, reservations: number, walkIns: number, cancelRate: number) => {
      for (let n = 0; n < reservations; n++) {
        const r = await book(day, pickTime(0.72), cancelRate);
        if (r && !r.cancelled) await insertBill(r.tableId, new Date(r.endsAt.getTime() - rnd.int(10, 25) * 60_000), r.id, pastStatus());
      }
      for (let n = 0; n < walkIns; n++) {
        const issued = day.set({ hour: rnd.next() < 0.35 ? rnd.int(13, 15) : rnd.int(19, 22), minute: rnd.int(0, 59) });
        await insertBill(rnd.pick(tables).id, issued.toJSDate(), null, pastStatus());
      }
    };

    const today = DateTime.fromJSDate(now, { zone: ZONE }).startOf('day');
    const weekendish = (d: DateTime) => d.weekday >= 5;

    // ---- October 2026: quieter opening month ----
    const oct1 = DateTime.fromISO('2026-10-01', { zone: ZONE });
    for (let d = oct1; d.month === 10 && d < today; d = d.plus({ days: 1 })) {
      await pastDay(d, weekendish(d) ? rnd.int(7, 10) : rnd.int(3, 6), rnd.int(2, 4), 0.12);
    }
    // ---- December up to yesterday: party season, busier (at most the last 90 days) ----
    const dec1 = DateTime.fromISO('2026-12-01', { zone: ZONE });
    const from = DateTime.max(dec1, today.minus({ days: 90 }));
    for (let d = from; d < today; d = d.plus({ days: 1 })) {
      await pastDay(d, weekendish(d) ? rnd.int(14, 18) : rnd.int(8, 11), rnd.int(4, 7), 0.11);
    }
    // Two bills left open from yesterday's dinner (for the unpaid-bill automation).
    if (today > dec1) {
      const y = today.minus({ days: 1 });
      await insertBill(tables[2]!.id, y.set({ hour: 21, minute: 40 }).toJSDate(), null, 'UNPAID');
      await insertBill(tables[11]!.id, y.set({ hour: 22, minute: 15 }).toJSDate(), null, 'UNPAID');
    }

    // ---- Today: a live service for the floor plan ----
    for (const time of [...LUNCH_SLOTS, ...DINNER_SLOTS, ...PEAK_SLOTS]) {
      for (let n = 0; n < (PEAK_SLOTS.includes(time) ? 2 : 1); n++) {
        const r = await book(today, time, 0.05);
        if (!r || r.cancelled) continue;
        const end = r.endsAt.getTime();
        if (end <= now.getTime() - 60 * 60_000) await insertBill(r.tableId, new Date(end - rnd.int(10, 25) * 60_000), r.id, 'PAID');
        else if (end <= now.getTime() + 15 * 60_000 && r.startsAt.getTime() < now.getTime()) {
          // Finishing now: the bill is out and not yet paid → BILLED on the floor plan.
          await insertBill(r.tableId, new Date(Math.min(now.getTime() - 5 * 60_000, end - 10 * 60_000)), r.id, 'UNPAID');
        }
      }
    }

    // ---- Next week: bookings on the books, with a busy Friday and a near-full Saturday dinner ----
    for (let i = 1; i <= 7; i++) {
      const d = today.plus({ days: i });
      const extra = d.weekday === 6 ? 56 : d.weekday === 5 ? 24 : d.weekday === 7 ? 12 : rnd.int(3, 7);
      // Big nights are booked in three sittings (16:00, 18:00, 20:00), so every table turns three times.
      const sittings = ['20:00', '18:00', '16:00'];
      for (let n = 0; n < extra; n++) await book(d, d.weekday >= 5 ? sittings[n % sittings.length]! : pickTime(0.7), 0.04);
    }

    // ---- Demo webhook endpoint (request inspector) ----
    if (opts.webhookUrl) {
      await c.query(`INSERT INTO webhook_endpoints (name, url, secret, events) VALUES ('Request inspector (demo)', $1, $2, $3)`, [
        opts.webhookUrl,
        newWebhookSecret(),
        [...WEBHOOK_EVENTS],
      ]);
    }

    log(
      `Seeded insights data: ${MORE_GUESTS.length} more guests, ${reservationCount} reservations (Oct, Dec, today, next week), ` +
        `${billCount} bills${opts.webhookUrl ? ', 1 demo webhook endpoint' : ''}.`,
    );
    return { applied: true };
  });
}
