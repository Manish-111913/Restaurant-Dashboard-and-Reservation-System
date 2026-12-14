import { Router } from 'express';
import { DateTime } from 'luxon';
import { floorQuerySchema } from '@rr/shared';
import type { AppDeps } from '../types.js';
import { toZonedIso } from '../lib/time.js';
import { currentUser, requireRole } from '../auth/middleware.js';

export type FloorStatus = 'AVAILABLE' | 'RESERVED' | 'OCCUPIED' | 'AVAILABLE_SOON' | 'BILLED';

/** Minutes before a reservation that a table shows as RESERVED, and before its end as AVAILABLE_SOON. */
export const RESERVED_WINDOW_MIN = 60;
export const SOON_WINDOW_MIN = 30;
/** An UNPAID bill issued this recently means the party is still settling up. */
export const BILLED_WINDOW_MIN = 180;
/** A checked-in party that was never marked finished stops holding the table after this long. */
export const SEATED_MAX_HOURS = 6;

export function floorStatus(t: {
  currentEndsAt: Date | null;
  /** false = the booking is under way but the guest hasn't been checked in yet (still expected). */
  currentSeated?: boolean;
  nextStartsAt: Date | null;
  unpaidIssuedAt: Date | null;
  at: Date;
}): FloorStatus {
  const min = (d: Date) => (d.getTime() - t.at.getTime()) / 60_000;
  if (t.unpaidIssuedAt && -min(t.unpaidIssuedAt) <= BILLED_WINDOW_MIN) return 'BILLED';
  if (t.currentEndsAt && t.currentSeated === false) return 'RESERVED';
  if (t.currentEndsAt) return min(t.currentEndsAt) <= SOON_WINDOW_MIN ? 'AVAILABLE_SOON' : 'OCCUPIED';
  if (t.nextStartsAt && min(t.nextStartsAt) <= RESERVED_WINDOW_MIN) return 'RESERVED';
  return 'AVAILABLE';
}

/**
 * Live floor plan. Admins see every active table; waiters see only the tables assigned
 * to them right now (and guest names only, never contact details).
 */
export function floorRoutes(deps: AppDeps): Router {
  const { pool, config, now } = deps;
  const tz = config.timezone;
  const router = Router();

  router.get('/floor', requireRole('ADMIN', 'WAITER'), async (req, res) => {
    const q = floorQuerySchema.parse(req.query);
    const user = currentUser(req);
    const at = q.at ? new Date(q.at) : now();
    const endOfDay = DateTime.fromJSDate(at, { zone: tz }).endOf('day').toJSDate();
    const { rows } = await pool.query(
      `SELECT t.id, t.table_number, t.name, t.capacity, t.area,
              cur.waiter_id, w.full_name AS waiter_name,
              r.id AS r_id, r.party_size AS r_party, r.starts_at AS r_start, r.ends_at AS r_end, ru.full_name AS r_guest,
              r.seated_at AS r_seated,
              n.id AS n_id, n.party_size AS n_party, n.starts_at AS n_start, n.ends_at AS n_end, nu.full_name AS n_guest,
              b.id AS b_id, b.bill_number AS b_number, b.total_amount AS b_total, b.issued_at AS b_issued
         FROM dining_tables t
         LEFT JOIN waiter_assignments cur ON cur.table_id = t.id AND cur.effective_from <= $1
              AND (cur.effective_to IS NULL OR cur.effective_to > $1)
         LEFT JOIN users w ON w.id = cur.waiter_id
         -- The party at the table: checked in and not finished, or booked for now and not yet marked.
         LEFT JOIN LATERAL (SELECT * FROM reservations x WHERE x.table_id = t.id AND x.status = 'CONFIRMED'
                              AND x.no_show_at IS NULL AND x.left_at IS NULL
                              AND ((x.seated_at <= $1 AND x.seated_at > $1 - make_interval(hours => $4))
                                   OR (x.seated_at IS NULL AND x.starts_at <= $1 AND x.ends_at > $1))
                            ORDER BY x.seated_at NULLS LAST, x.starts_at LIMIT 1) r ON true
         LEFT JOIN users ru ON ru.id = r.customer_id
         LEFT JOIN LATERAL (SELECT * FROM reservations x WHERE x.table_id = t.id AND x.status = 'CONFIRMED'
                              AND x.seated_at IS NULL AND x.no_show_at IS NULL
                              AND x.starts_at > $1 AND x.starts_at <= $3 ORDER BY x.starts_at LIMIT 1) n ON true
         LEFT JOIN users nu ON nu.id = n.customer_id
         -- An unpaid bill belongs to the party at the table only while a party could still be there;
         -- older unpaid bills stay on the Bills page (and in the unpaid-bill alert), not on the floor.
         LEFT JOIN LATERAL (SELECT * FROM bills x WHERE x.table_id = t.id AND x.status = 'UNPAID' AND x.issued_at <= $1
                              AND x.issued_at > $1 - make_interval(hours => $4)
                              ORDER BY x.issued_at DESC LIMIT 1) b ON true
        WHERE t.is_active AND ($2::bigint IS NULL OR cur.waiter_id = $2)
        ORDER BY t.table_number`,
      [at, user.role === 'WAITER' ? user.id : null, endOfDay, SEATED_MAX_HOURS],
    );
    const tables = rows.map((r) => {
      const status = floorStatus({
        currentEndsAt: r.r_end,
        currentSeated: r.r_id ? r.r_seated !== null : undefined,
        nextStartsAt: r.n_start,
        unpaidIssuedAt: r.b_issued,
        at,
      });
      const res = (id: number | null, guest: string, party: number, s: Date, e: Date, seated: Date | null = null) =>
        id
          ? {
              reservationId: id,
              guestName: guest,
              partySize: party,
              startsAt: toZonedIso(s, tz),
              endsAt: toZonedIso(e, tz),
              seatedAt: toZonedIso(seated, tz),
            }
          : null;
      return {
        id: r.id,
        tableNumber: r.table_number,
        name: r.name,
        capacity: r.capacity,
        area: r.area,
        status,
        waiter: r.waiter_id ? { id: r.waiter_id, fullName: r.waiter_name } : null,
        current: res(r.r_id, r.r_guest, r.r_party, r.r_start, r.r_end, r.r_seated),
        next: res(r.n_id, r.n_guest, r.n_party, r.n_start, r.n_end),
        unpaidBill: r.b_id ? { id: r.b_id, billNumber: r.b_number, totalAmount: r.b_total, issuedAt: toZonedIso(r.b_issued, tz) } : null,
      };
    });
    const counts: Record<FloorStatus, number> = { AVAILABLE: 0, RESERVED: 0, OCCUPIED: 0, AVAILABLE_SOON: 0, BILLED: 0 };
    for (const t of tables) counts[t.status]++;
    res.json({
      at: toZonedIso(at, tz),
      areas: [...new Set(tables.map((t) => t.area))].sort(),
      counts,
      tables,
    });
  });

  return router;
}
