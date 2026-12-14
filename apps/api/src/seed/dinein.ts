import type pg from 'pg';
import { withTransaction } from '../db/tx.js';
import { MENU } from './seed.js';

/**
 * Third demo seed ("demo-v3-dine-in", D16), applied after demo-v1:
 *  - the dishes used on the demo bills become the food menu, grouped by category;
 *  - finished demo bookings get check-in and leaving times, and bookings under way right now
 *    are checked in, so the floor plan and the waiter's service screen look like a real shift.
 * Idempotent: guarded by its own marker row, in one transaction.
 */
export const DINE_IN_SEED_NAME = 'demo-v3-dine-in';

export const MENU_CATEGORY: Record<string, string> = {
  'Paneer Tikka': 'Starters',
  'Butter Chicken': 'Mains',
  'Dal Makhani': 'Mains',
  'Palak Paneer': 'Mains',
  'Fish Curry': 'Mains',
  'Masala Dosa': 'Mains',
  'Veg Biryani': 'Rice & breads',
  'Chicken Biryani': 'Rice & breads',
  'Jeera Rice': 'Rice & breads',
  'Garlic Naan': 'Rice & breads',
  'Tandoori Roti': 'Rice & breads',
  'Masala Chai': 'Drinks',
  'Mango Lassi': 'Drinks',
  'Fresh Lime Soda': 'Drinks',
  'Gulab Jamun': 'Desserts',
  Kulfi: 'Desserts',
};

export async function seedDemoDineIn(pool: pg.Pool, opts: { now?: Date; log?: (m: string) => void } = {}): Promise<{ applied: boolean }> {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? new Date();
  return withTransaction(pool, async (c) => {
    const v1 = await c.query(`SELECT 1 FROM seed_runs WHERE name = 'demo-v1'`);
    if (!v1.rowCount) {
      log('Dine-in seed skipped: the base demo seed has not been applied.');
      return { applied: false };
    }
    const marker = await c.query(`INSERT INTO seed_runs (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING name`, [DINE_IN_SEED_NAME]);
    if (!marker.rowCount) {
      log(`Seed "${DINE_IN_SEED_NAME}" already applied; nothing to do.`);
      return { applied: false };
    }
    for (const [name, price] of MENU) {
      await c.query(`INSERT INTO menu_items (name, category, price) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
        name,
        MENU_CATEGORY[name] ?? 'Mains',
        price,
      ]);
    }
    // Past visits: arrived 5 minutes after the booked start, left 10 minutes before its end.
    const past = await c.query(
      `UPDATE reservations SET seated_at = starts_at + interval '5 minutes', left_at = ends_at - interval '10 minutes'
        WHERE status = 'CONFIRMED' AND seated_at IS NULL AND no_show_at IS NULL AND ends_at <= $1`,
      [now],
    );
    // Parties at their tables right now.
    const current = await c.query(
      `UPDATE reservations SET seated_at = LEAST(starts_at + interval '5 minutes', $1)
        WHERE status = 'CONFIRMED' AND seated_at IS NULL AND no_show_at IS NULL AND starts_at <= $1 AND ends_at > $1`,
      [now],
    );
    log(`Seeded dine-in data: ${MENU.length} menu dishes, ${past.rowCount} finished visits, ${current.rowCount} parties seated now.`);
    return { applied: true };
  });
}
