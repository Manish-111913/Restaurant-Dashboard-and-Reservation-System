import argon2 from 'argon2';
import type pg from 'pg';
import { DateTime } from 'luxon';
import { withTransaction } from '../db/tx.js';
import { computeBill } from '../lib/money.js';
import { describeSlot } from '../modules/notifications/notify.js';

/**
 * Fictional demo data (no real people). Deterministic (seeded PRNG), so every
 * fresh install produces the same November 2026 figures.
 *
 * Idempotent (D10 rule 6): a marker row in `seed_runs` is inserted first inside the same
 * transaction; if it already exists, nothing is written. Data is never overwritten.
 */
export const SEED_NAME = 'demo-v1';
export const ZONE = 'Asia/Kolkata';

export const DEMO_PASSWORDS = { admin: 'Admin@12345', waiter: 'Waiter@12345', customer: 'Customer@12345' };

const WAITERS = ['Aarav Mehta', 'Diya Kapoor', 'Kabir Nair', 'Meera Iyer', 'Rohan Das'];
const CUSTOMERS = [
  'Ananya Rao',
  'Vikram Shah',
  'Ishita Bose',
  'Arjun Pillai',
  'Neha Kulkarni',
  'Siddharth Menon',
  'Priya Desai',
  'Rahul Verma',
  'Kavya Reddy',
  'Aditya Joshi',
  'Sneha Banerjee',
  'Farhan Qureshi',
];
// 6 × 2-seat, 10 × 4-seat, 4 × 6-seat = 76 seats; every waiter gets a mix.
export const CAPACITIES = [2, 4, 4, 6, 2, 4, 4, 6, 2, 4, 4, 6, 2, 4, 4, 6, 2, 2, 4, 4];
export const MENU: Array<[string, string]> = [
  ['Paneer Tikka', '280.00'],
  ['Butter Chicken', '360.00'],
  ['Dal Makhani', '240.00'],
  ['Garlic Naan', '60.00'],
  ['Jeera Rice', '180.00'],
  ['Veg Biryani', '300.00'],
  ['Chicken Biryani', '340.00'],
  ['Masala Dosa', '160.00'],
  ['Masala Chai', '50.00'],
  ['Mango Lassi', '110.00'],
  ['Fresh Lime Soda', '90.00'],
  ['Gulab Jamun', '120.00'],
  ['Tandoori Roti', '35.00'],
  ['Palak Paneer', '260.00'],
  ['Fish Curry', '380.00'],
  ['Kulfi', '130.00'],
];
export const VOID_REASONS = ['Entered on the wrong table', 'Duplicate bill', 'Order cancelled before service', 'Manager comp'];

/** Small deterministic PRNG (mulberry32). */
export function prng(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!,
  };
}

/** Floor plan: T01–T08 Main Hall, T09–T14 Terrace, T15–T20 Garden. */
export const areaFor = (tableNumber: number) => (tableNumber <= 8 ? 'Main Hall' : tableNumber <= 14 ? 'Terrace' : 'Garden');

export const slug = (name: string) => name.toLowerCase().replace(/[^a-z]+/g, '.');

export async function seedDemoData(pool: pg.Pool, opts: { now?: Date; log?: (m: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? new Date();
  return withTransaction(pool, async (c) => {
    const marker = await c.query(`INSERT INTO seed_runs (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING name`, [SEED_NAME]);
    if (!marker.rowCount) {
      log(`Seed "${SEED_NAME}" already applied; nothing to do.`);
      return { applied: false };
    }
    const rnd = prng(20261101);
    const hash = (p: string) => argon2.hash(p, { type: argon2.argon2id });
    const adminHash = await hash(DEMO_PASSWORDS.admin);
    const waiterHash = await hash(DEMO_PASSWORDS.waiter);
    const customerHash = await hash(DEMO_PASSWORDS.customer);
    const at = (iso: string) => DateTime.fromISO(iso, { zone: ZONE }).toJSDate();

    // ---- Users ----
    const insertUser = async (email: string, name: string, phone: string, hash: string, role: string) =>
      (
        await c.query<{ id: number }>(
          `INSERT INTO users (email, full_name, phone, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [email, name, phone, hash, role, at('2026-09-15T10:00')],
        )
      ).rows[0]!.id;
    await insertUser('admin@saffron-table.test', 'Asha Fernandes', '+91 98000 00001', adminHash, 'ADMIN');
    const waiterIds: number[] = [];
    for (const [i, name] of WAITERS.entries()) {
      waiterIds.push(await insertUser(`waiter${i + 1}@saffron-table.test`, name, `+91 98000 0010${i + 1}`, waiterHash, 'WAITER'));
    }
    const customers: Array<{ id: number; name: string; email: string }> = [];
    for (const [i, name] of CUSTOMERS.entries()) {
      const email = `${slug(name)}@example.test`;
      customers.push({
        id: await insertUser(email, name, `+91 97000 ${String(10000 + i).padStart(5, '0')}`, customerHash, 'CUSTOMER'),
        name,
        email,
      });
    }

    // ---- Tables and assignments (T04 ↔ T05 swap on 16 Nov 2026 00:00 IST) ----
    const tableIds: number[] = [];
    for (const [i, cap] of CAPACITIES.entries()) {
      const n = i + 1;
      tableIds.push(
        (
          await c.query<{ id: number }>(
            `INSERT INTO dining_tables (table_number, name, capacity, area, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [n, `T${String(n).padStart(2, '0')}`, cap, areaFor(n), at('2026-09-15T10:00')],
          )
        ).rows[0]!.id,
      );
    }
    const opening = at('2026-10-01T00:00');
    const swapAt = at('2026-11-16T00:00');
    // [tableIndex, waiterIndex, from, to]
    const periods: Array<[number, number, Date, Date | null]> = [];
    tableIds.forEach((_, i) => {
      const w = Math.floor(i / 4);
      if (i === 3)
        periods.push([i, 0, opening, swapAt], [i, 1, swapAt, null]); // T04: Aarav → Diya
      else if (i === 4)
        periods.push([i, 1, opening, swapAt], [i, 0, swapAt, null]); // T05: Diya → Aarav
      else periods.push([i, w, opening, null]);
    });
    for (const [ti, wi, from, to] of periods) {
      await c.query(`INSERT INTO waiter_assignments (table_id, waiter_id, effective_from, effective_to) VALUES ($1, $2, $3, $4)`, [
        tableIds[ti],
        waiterIds[wi],
        from,
        to,
      ]);
    }
    const waiterAt = (ti: number, when: Date) => waiterIds[periods.find(([t, , f, e]) => t === ti && f <= when && (!e || e > when))![1]]!;

    // ---- Reservations ----
    const DURATION = 120;
    const SLOTS: string[] = [];
    for (let m = 12 * 60; m <= 21 * 60; m += 30)
      SLOTS.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    const DINNER = SLOTS.filter((s) => s >= '19:00');
    const confirmedByTable = new Map<number, Array<[number, number]>>();
    const confirmedByCustomer = new Map<number, Array<[number, number]>>();
    const overlaps = (list: Array<[number, number]> | undefined, s: number, e: number) => !!list?.some(([a, b]) => s < b && a < e);
    const reserve = (map: Map<number, Array<[number, number]>>, k: number, s: number, e: number) =>
      map.set(k, [...(map.get(k) ?? []), [s, e]]);

    interface SeedRes {
      id: number;
      tableIndex: number;
      start: Date;
      end: Date;
      status: string;
      partySize: number;
    }
    const created: SeedRes[] = [];

    const addReservation = async (day: DateTime, count: number, cancelRate: number, createdAtFn: (start: Date) => Date) => {
      for (let n = 0; n < count; n++) {
        for (let attempt = 0; attempt < 15; attempt++) {
          const time = rnd.next() < 0.6 ? rnd.pick(DINNER) : rnd.pick(SLOTS);
          const party = rnd.pick([1, 2, 2, 2, 3, 4, 4, 4, 5, 6]);
          const cust = rnd.pick(customers);
          const fitting = tableIds.map((_, i) => i).filter((i) => CAPACITIES[i]! >= party);
          const minCap = Math.min(...fitting.map((i) => CAPACITIES[i]!));
          const ti = rnd.pick(rnd.next() < 0.75 ? fitting.filter((i) => CAPACITIES[i] === minCap) : fitting);
          const start = DateTime.fromISO(`${day.toISODate()}T${time}`, { zone: ZONE });
          const s = start.toMillis();
          const e = start.plus({ minutes: DURATION }).toMillis();
          const cancelled = rnd.next() < cancelRate;
          if (!cancelled && (overlaps(confirmedByTable.get(ti), s, e) || overlaps(confirmedByCustomer.get(cust.id), s, e))) continue;
          const startDate = new Date(s);
          const createdAt = createdAtFn(startDate);
          const cancelledAt = cancelled ? new Date(createdAt.getTime() + (s - createdAt.getTime()) * rnd.next() * 0.8) : null;
          const { rows } = await c.query<{ id: number }>(
            `INSERT INTO reservations (customer_id, table_id, party_size, starts_at, ends_at, status, cancelled_at, cancelled_by, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9::timestamptz, coalesce($7::timestamptz, $9::timestamptz))
             RETURNING id`,
            [
              cust.id,
              tableIds[ti],
              party,
              startDate,
              new Date(e),
              cancelled ? 'CANCELLED' : 'CONFIRMED',
              cancelledAt,
              cancelled ? cust.id : null,
              createdAt,
            ],
          );
          const id = rows[0]!.id;
          if (!cancelled) {
            reserve(confirmedByTable, ti, s, e);
            reserve(confirmedByCustomer, cust.id, s, e);
          }
          const tableName = `T${String(ti + 1).padStart(2, '0')}`;
          const when = describeSlot(startDate, new Date(e), ZONE);
          const state = { tableId: tableIds[ti], partySize: party, startsAt: startDate, endsAt: new Date(e) };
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
              `Your reservation #${id} for ${party} guest${party === 1 ? '' : 's'} at table ${tableName} on ${when} is confirmed.`,
              createdAt,
            ],
          );
          if (cancelled) {
            await c.query(
              `INSERT INTO reservation_events (reservation_id, event_type, actor_id, before_state, after_state, created_at)
               VALUES ($1, 'CANCELLED', $2, $3, $4, $5)`,
              [id, cust.id, { ...state, status: 'CONFIRMED' }, { ...state, status: 'CANCELLED' }, cancelledAt],
            );
            await c.query(
              `INSERT INTO notifications (user_id, reservation_id, event_type, title, body, read_at, created_at)
               VALUES ($1, $2, 'RESERVATION_CANCELLED', 'Reservation cancelled', $3, $4, $4)`,
              [cust.id, id, `Your reservation #${id} at table ${tableName} on ${when} has been cancelled.`, cancelledAt],
            );
          }
          created.push({
            id,
            tableIndex: ti,
            start: startDate,
            end: new Date(e),
            status: cancelled ? 'CANCELLED' : 'CONFIRMED',
            partySize: party,
          });
          break;
        }
      }
    };

    const nov1 = DateTime.fromISO('2026-11-01', { zone: ZONE });
    for (let d = 0; d < 30; d++) {
      const day = nov1.plus({ days: d });
      const busy = day.weekday >= 5; // Fri, Sat, Sun
      await addReservation(
        day,
        busy ? rnd.int(10, 14) : rnd.int(5, 9),
        0.13,
        (start) => new Date(start.getTime() - rnd.int(1, 20) * 86_400_000 - rnd.int(0, 600) * 60_000),
      );
    }
    const novemberReservations = created.length;
    // A few upcoming reservations relative to "now", so the customer and waiter views have live data.
    const today = DateTime.fromJSDate(now, { zone: ZONE }).startOf('day');
    for (let d = 1; d <= 10; d++) {
      await addReservation(today.plus({ days: d }), rnd.int(3, 6), 0.1, () => new Date(now.getTime() - rnd.int(1, 72) * 3_600_000));
    }

    // ---- Bills (November 2026) ----
    let billCount = 0;
    const insertBill = async (ti: number, issuedAt: Date, reservationId: number | null, forceStatus?: string, paidAtOverride?: Date) => {
      const lines = Array.from({ length: rnd.int(2, 6) }, () => {
        const [name, price] = rnd.pick(MENU);
        return { name, quantity: rnd.int(1, 3), unitPrice: price };
      });
      const calc = computeBill(lines, '5.00');
      const roll = rnd.next();
      const status = forceStatus ?? (roll < 0.06 ? 'VOIDED' : roll < 0.14 ? 'UNPAID' : 'PAID');
      const paidAt = status === 'PAID' ? (paidAtOverride ?? new Date(issuedAt.getTime() + rnd.int(3, 20) * 60_000)) : null;
      const voidedAt = status === 'VOIDED' ? new Date(issuedAt.getTime() + rnd.int(2, 30) * 60_000) : null;
      const { rows } = await c.query<{ id: number }>(
        `INSERT INTO bills (table_id, waiter_id, reservation_id, issued_at, subtotal, tax_rate_percent, tax_amount, total_amount,
                            status, paid_at, voided_at, void_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $4) RETURNING id`,
        [
          tableIds[ti],
          waiterAt(ti, issuedAt),
          reservationId,
          issuedAt,
          calc.subtotal,
          calc.taxRatePercent,
          calc.taxAmount,
          calc.totalAmount,
          status,
          paidAt,
          voidedAt,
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
    // One bill per confirmed November reservation, issued near the end of the visit.
    for (const r of created.slice(0, novemberReservations)) {
      if (r.status !== 'CONFIRMED') continue;
      await insertBill(r.tableIndex, new Date(r.end.getTime() - rnd.int(10, 25) * 60_000), r.id);
    }
    // Walk-in bills (no reservation).
    for (let d = 0; d < 30; d++) {
      const day = nov1.plus({ days: d });
      for (let n = 0; n < rnd.int(3, 7); n++) {
        const issued = day.set({ hour: rnd.int(13, 22), minute: rnd.int(0, 59) });
        await insertBill(rnd.int(0, 19), issued.toJSDate(), null);
      }
    }
    // Late payments: November bills settled in December (documented reporting behaviour).
    await insertBill(6, at('2026-11-30T21:40'), null, 'PAID', at('2026-12-02T11:15'));
    await insertBill(14, at('2026-11-29T22:05'), null, 'UNPAID');

    log(
      `Seeded: 1 admin, ${WAITERS.length} waiters, ${CUSTOMERS.length} customers, ${tableIds.length} tables, ` +
        `${created.length} reservations (${novemberReservations} in Nov 2026), ${billCount} bills.`,
    );
    return { applied: true, reservations: created.length, bills: billCount };
  });
}
