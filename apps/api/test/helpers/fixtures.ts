import argon2 from 'argon2';
import type pg from 'pg';
import { DateTime } from 'luxon';

export const TZ = 'Asia/Kolkata';
export const PASSWORD = 'Password@123';

let cachedHash: Promise<string> | undefined;
const passwordHash = () => (cachedHash ??= argon2.hash(PASSWORD, { type: argon2.argon2id }));

const ALL_TABLES = [
  'forecast_snapshots',
  'forecast_adjustments',
  'insight_actions',
  'ai_briefings',
  'automation_actions',
  'automation_runs',
  'webhook_delivery_attempts',
  'webhook_deliveries',
  'webhook_endpoints',
  'email_delivery_attempts',
  'email_outbox',
  'notifications',
  'idempotency_keys',
  'reservation_events',
  'bill_items',
  'bills',
  'menu_items',
  'reservations',
  'waiter_assignments',
  'dining_tables',
  'refresh_sessions',
  'restaurant_settings',
  'seed_runs',
  'users',
];

export async function resetDb(pool: pg.Pool) {
  await pool.query(`TRUNCATE ${ALL_TABLES.join(', ')} RESTART IDENTITY CASCADE`);
  await pool.query('ALTER SEQUENCE bill_number_seq RESTART');
  await pool.query('INSERT INTO restaurant_settings DEFAULT VALUES');
  // Automation flows are configuration rows (TRUNCATE … CASCADE empties them via updated_by): restore defaults.
  await pool.query(`INSERT INTO automation_flows (key, config) VALUES
      ('GUEST_REMINDER', '{"hoursBefore": 24}'), ('DAILY_DIGEST', '{"sendAt": "10:00"}'),
      ('HIGH_LOAD_ALERT', '{"utilizationPercent": 80, "daysAhead": 7}'), ('UNPAID_BILL_ALERT', '{"afterHours": 3}')
    ON CONFLICT (key) DO UPDATE SET enabled = true, config = EXCLUDED.config, updated_by = NULL`);
}

let seq = 0;
export async function createUser(
  pool: pg.Pool,
  role: 'ADMIN' | 'WAITER' | 'CUSTOMER',
  overrides: { email?: string; fullName?: string; phone?: string } = {},
) {
  seq++;
  const email = overrides.email ?? `${role.toLowerCase()}${seq}@example.test`;
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO users (email, full_name, phone, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [email, overrides.fullName ?? `${role} ${seq}`, overrides.phone ?? '+91 90000 00000', await passwordHash(), role],
  );
  return { id: rows[0]!.id, email, role };
}

/** Restaurant-local wall-clock time → JS Date. */
export const local = (iso: string) => DateTime.fromISO(iso, { zone: TZ }).toJSDate();

export async function createTable(pool: pg.Pool, opts: { number: number; capacity: number; waiterId: number; from?: Date; name?: string }) {
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO dining_tables (table_number, name, capacity) VALUES ($1, $2, $3) RETURNING id`,
    [opts.number, opts.name ?? `T${String(opts.number).padStart(2, '0')}`, opts.capacity],
  );
  const id = rows[0]!.id;
  await pool.query(`INSERT INTO waiter_assignments (table_id, waiter_id, effective_from) VALUES ($1, $2, $3)`, [
    id,
    opts.waiterId,
    opts.from ?? local('2026-01-01T00:00'),
  ]);
  return id;
}

export async function insertReservation(
  pool: pg.Pool,
  opts: { customerId: number; tableId: number; start: Date; end: Date; partySize?: number; status?: 'CONFIRMED' | 'CANCELLED' },
) {
  const cancelled = opts.status === 'CANCELLED';
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO reservations (customer_id, table_id, party_size, starts_at, ends_at, status, cancelled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [opts.customerId, opts.tableId, opts.partySize ?? 2, opts.start, opts.end, opts.status ?? 'CONFIRMED', cancelled ? new Date() : null],
  );
  return rows[0]!.id;
}

/** A small standard restaurant: 1 admin, 2 waiters, 2 customers, 3 tables (2, 4, 6 seats). */
export async function standardFixture(pool: pg.Pool) {
  await resetDb(pool);
  const admin = await createUser(pool, 'ADMIN');
  const waiter1 = await createUser(pool, 'WAITER');
  const waiter2 = await createUser(pool, 'WAITER');
  const alice = await createUser(pool, 'CUSTOMER', { fullName: 'Alice Customer' });
  const bob = await createUser(pool, 'CUSTOMER', { fullName: 'Bob Customer' });
  const t2 = await createTable(pool, { number: 1, capacity: 2, waiterId: waiter1.id });
  const t4 = await createTable(pool, { number: 2, capacity: 4, waiterId: waiter1.id });
  const t6 = await createTable(pool, { number: 3, capacity: 6, waiterId: waiter2.id });
  return { admin, waiter1, waiter2, alice, bob, t2, t4, t6 };
}
