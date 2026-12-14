import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool } from '../../src/db/pool.js';
import { assertTestDatabase, TEST_DATABASE_URL } from '../setup/test-db.js';
import { createUser, insertReservation, local, standardFixture } from '../helpers/fixtures.js';

const pool = createPool(TEST_DATABASE_URL);
afterAll(() => pool.end());

let f: Awaited<ReturnType<typeof standardFixture>>;
beforeEach(async () => {
  f = await standardFixture(pool);
});

const expectPgError = async (p: Promise<unknown>, code: string, constraint?: string) => {
  await expect(p).rejects.toMatchObject(constraint ? { code, constraint } : { code });
};

describe('test database guard', () => {
  it('refuses database names that do not end with _test', () => {
    expect(() => assertTestDatabase('postgres://u:p@localhost:5432/restaurant')).toThrow(/must end with "_test"/);
    expect(() => assertTestDatabase(TEST_DATABASE_URL)).not.toThrow();
  });
});

describe('reservations: exclusion constraints', () => {
  it('rejects overlapping CONFIRMED reservations on the same table', async () => {
    await insertReservation(pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      start: local('2026-11-20T19:00'),
      end: local('2026-11-20T21:00'),
    });
    await expectPgError(
      insertReservation(pool, { customerId: f.bob.id, tableId: f.t4, start: local('2026-11-20T20:00'), end: local('2026-11-20T22:00') }),
      '23P01',
      'reservations_no_table_overlap',
    );
  });

  it('allows back-to-back reservations (half-open ranges)', async () => {
    await insertReservation(pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      start: local('2026-11-20T19:00'),
      end: local('2026-11-20T21:00'),
    });
    await expect(
      insertReservation(pool, { customerId: f.bob.id, tableId: f.t4, start: local('2026-11-20T21:00'), end: local('2026-11-20T23:00') }),
    ).resolves.toBeGreaterThan(0);
  });

  it('ignores CANCELLED reservations', async () => {
    await insertReservation(pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      start: local('2026-11-20T19:00'),
      end: local('2026-11-20T21:00'),
      status: 'CANCELLED',
    });
    await expect(
      insertReservation(pool, { customerId: f.bob.id, tableId: f.t4, start: local('2026-11-20T19:00'), end: local('2026-11-20T21:00') }),
    ).resolves.toBeGreaterThan(0);
  });

  it('rejects overlapping reservations for the same customer on different tables', async () => {
    await insertReservation(pool, {
      customerId: f.alice.id,
      tableId: f.t4,
      start: local('2026-11-20T19:00'),
      end: local('2026-11-20T21:00'),
    });
    await expectPgError(
      insertReservation(pool, { customerId: f.alice.id, tableId: f.t6, start: local('2026-11-20T20:30'), end: local('2026-11-20T22:30') }),
      '23P01',
      'reservations_no_customer_overlap',
    );
  });

  it('only allows CUSTOMER accounts to own reservations', async () => {
    await expectPgError(
      insertReservation(pool, {
        customerId: f.waiter1.id,
        tableId: f.t4,
        start: local('2026-11-20T19:00'),
        end: local('2026-11-20T21:00'),
      }),
      '23503',
      'reservations_customer_fk',
    );
  });
});

describe('waiter assignments', () => {
  it('rejects overlapping assignments for one table but allows a handover at the same instant', async () => {
    // Fixture: t4 assigned to waiter1 from 2026-01-01, open-ended.
    await expectPgError(
      pool.query(`INSERT INTO waiter_assignments (table_id, waiter_id, effective_from) VALUES ($1, $2, $3)`, [
        f.t4,
        f.waiter2.id,
        local('2026-11-16T00:00'),
      ]),
      '23P01',
      'waiter_assignments_no_overlap',
    );
    await pool.query(`UPDATE waiter_assignments SET effective_to = $2 WHERE table_id = $1`, [f.t4, local('2026-11-16T00:00')]);
    await expect(
      pool.query(`INSERT INTO waiter_assignments (table_id, waiter_id, effective_from) VALUES ($1, $2, $3)`, [
        f.t4,
        f.waiter2.id,
        local('2026-11-16T00:00'),
      ]),
    ).resolves.toBeTruthy();
  });

  it('rejects assigning a non-waiter (database-enforced role)', async () => {
    const t = await pool.query<{ id: number }>(
      `INSERT INTO dining_tables (table_number, name, capacity) VALUES (50, 'T50', 4) RETURNING id`,
    );
    await expectPgError(
      pool.query(`INSERT INTO waiter_assignments (table_id, waiter_id, effective_from) VALUES ($1, $2, now())`, [
        t.rows[0]!.id,
        f.alice.id,
      ]),
      '23503',
      'waiter_assignments_waiter_fk',
    );
  });
});

describe('users', () => {
  it('enforces case-insensitive unique emails and immutable roles', async () => {
    await expectPgError(createUser(pool, 'CUSTOMER', { email: f.alice.email }), '23505', 'users_email_unique');
    await expectPgError(pool.query(`UPDATE users SET role = 'ADMIN' WHERE id = $1`, [f.alice.id]), '23514');
  });
});

describe('bills', () => {
  const insertBill = (status = 'UNPAID', subtotal = '100.00', tax = '5.00') =>
    pool.query<{ id: number }>(
      `INSERT INTO bills (table_id, waiter_id, issued_at, subtotal, tax_rate_percent, tax_amount, total_amount, status, paid_at)
       VALUES ($1, $2, now(), $3, 5.00, $4, $3::numeric + $4::numeric, $5::bill_status,
               CASE WHEN $5::bill_status = 'PAID' THEN now() END) RETURNING id`,
      [f.t4, f.waiter1.id, subtotal, tax, status],
    );

  it('rejects inconsistent tax (rounded once per bill, half-up)', async () => {
    await expectPgError(insertBill('UNPAID', '10.10', '0.50'), '23514', 'bills_tax_consistent');
    await expect(insertBill('UNPAID', '10.10', '0.51')).resolves.toBeTruthy();
  });

  it('makes PAID bills immutable and forbids PAID → VOIDED and deletes', async () => {
    const { rows } = await insertBill('PAID');
    const id = rows[0]!.id;
    await expectPgError(
      pool.query(`UPDATE bills SET status = 'VOIDED', voided_at = now(), void_reason = 'x', paid_at = NULL WHERE id = $1`, [id]),
      '23514',
    );
    await expectPgError(pool.query(`DELETE FROM bills WHERE id = $1`, [id]), '23514');
  });

  it('forbids changing financial details of UNPAID bills and bill items', async () => {
    const { rows } = await insertBill('UNPAID');
    const id = rows[0]!.id;
    await expectPgError(pool.query(`UPDATE bills SET subtotal = 200, tax_amount = 10, total_amount = 210 WHERE id = $1`, [id]), '23514');
    await pool.query(
      `INSERT INTO bill_items (bill_id, line_no, item_name, quantity, unit_price, line_total) VALUES ($1, 1, 'Tea', 2, 50, 100)`,
      [id],
    );
    await expectPgError(pool.query(`UPDATE bill_items SET quantity = 3 WHERE bill_id = $1`, [id]), '23514');
  });

  it('only allows WAITER accounts as the bill waiter', async () => {
    await expectPgError(
      pool.query(
        `INSERT INTO bills (table_id, waiter_id, issued_at, subtotal, tax_rate_percent, tax_amount, total_amount)
         VALUES ($1, $2, now(), 100, 5, 5, 105)`,
        [f.t4, f.admin.id],
      ),
      '23503',
      'bills_waiter_fk',
    );
  });
});
