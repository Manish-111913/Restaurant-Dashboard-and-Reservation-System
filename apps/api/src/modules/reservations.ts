import { Router } from 'express';
import type pg from 'pg';
import { DateTime } from 'luxon';
import {
  availabilityQuerySchema,
  createReservationSchema,
  dayAvailabilityQuerySchema,
  shiftOf,
  idParam,
  modifyReservationSchema,
  reservationListQuerySchema,
  type ReservationDisplayState,
  type ServiceState,
} from '@rr/shared';
import type { AppDeps, AuthUser } from '../types.js';
import type { Queryable } from '../db/pool.js';
import { withTransaction } from '../db/tx.js';
import { AppError, conflict, notFound, unprocessable } from '../lib/errors.js';
import { fingerprint, readIdempotencyKey, withIdempotency } from '../lib/idempotency.js';
import { formatMinutes, latestStartMinutes, parseLocalDateTime, toZonedIso, validateBookingWindow } from '../lib/time.js';
import { currentUser, requireRole } from '../auth/middleware.js';
import { getMaxPartySize, getSettings } from './settings.js';
import { notifyReservationEvent, type ReservationEvent } from './notifications/notify.js';
import { enqueueWebhookEvent } from './webhooks/events.js';

const WEBHOOK_EVENT = {
  RESERVATION_CONFIRMED: 'reservation.confirmed',
  RESERVATION_CHANGED: 'reservation.changed',
  RESERVATION_CANCELLED: 'reservation.cancelled',
} as const;

interface ReservationRow {
  id: number;
  customer_id: number;
  table_id: number;
  party_size: number;
  starts_at: Date;
  ends_at: Date;
  status: 'CONFIRMED' | 'CANCELLED';
  cancelled_at: Date | null;
  seated_at: Date | null;
  left_at: Date | null;
  no_show_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  table_name: string;
  table_number: number;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
}

const SELECT_RESERVATION = `
  SELECT r.id, r.customer_id, r.table_id, r.party_size, r.starts_at, r.ends_at, r.status, r.cancelled_at,
         r.seated_at, r.left_at, r.no_show_at, r.version, r.created_at, r.updated_at,
         t.name AS table_name, t.table_number,
         u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone
    FROM reservations r
    JOIN dining_tables t ON t.id = r.table_id
    JOIN users u ON u.id = r.customer_id`;

/**
 * Resource-level authorization lives in SQL (D7 rule 18):
 * customers see their own; waiters see reservations whose START falls inside their
 * assignment period for that table (D7 rule 3); admins see all.
 */
function scopeFor(user: AuthUser, paramIndex: number): { sql: string; params: unknown[] } {
  switch (user.role) {
    case 'CUSTOMER':
      return { sql: `r.customer_id = $${paramIndex}`, params: [user.id] };
    case 'WAITER':
      return {
        sql: `EXISTS (SELECT 1 FROM waiter_assignments a
                       WHERE a.table_id = r.table_id AND a.waiter_id = $${paramIndex}
                         AND r.starts_at >= a.effective_from
                         AND (a.effective_to IS NULL OR r.starts_at < a.effective_to))`,
        params: [user.id],
      };
    case 'ADMIN':
      return { sql: 'TRUE', params: [] };
  }
}

export function displayState(r: Pick<ReservationRow, 'status' | 'starts_at' | 'ends_at'>, now: Date): ReservationDisplayState {
  if (r.status === 'CANCELLED') return 'CANCELLED';
  if (now < r.starts_at) return 'UPCOMING';
  if (now < r.ends_at) return 'IN_PROGRESS';
  return 'PAST';
}

/** How early a guest may be checked in before the booked start (they may arrive early). */
export const CHECK_IN_EARLY_MIN = 180;

export function serviceState(r: Pick<ReservationRow, 'seated_at' | 'left_at' | 'no_show_at'>): ServiceState {
  if (r.no_show_at) return 'NO_SHOW';
  if (r.left_at) return 'COMPLETED';
  if (r.seated_at) return 'SEATED';
  return 'BOOKED';
}

function serialize(r: ReservationRow, viewer: AuthUser, now: Date, zone: string) {
  const start = DateTime.fromJSDate(r.starts_at, { zone });
  return {
    id: r.id,
    tableId: r.table_id,
    tableName: r.table_name,
    tableNumber: r.table_number,
    partySize: r.party_size,
    date: start.toISODate(),
    time: start.toFormat('HH:mm'),
    endTime: DateTime.fromJSDate(r.ends_at, { zone }).toFormat('HH:mm'),
    startsAt: toZonedIso(r.starts_at, zone),
    endsAt: toZonedIso(r.ends_at, zone),
    durationMinutes: Math.round((r.ends_at.getTime() - r.starts_at.getTime()) / 60_000),
    status: r.status,
    displayState: displayState(r, now),
    cancelledAt: toZonedIso(r.cancelled_at, zone),
    serviceState: serviceState(r),
    seatedAt: toZonedIso(r.seated_at, zone),
    leftAt: toZonedIso(r.left_at, zone),
    noShowAt: toZonedIso(r.no_show_at, zone),
    createdAt: toZonedIso(r.created_at, zone),
    version: r.version,
    // Waiters get the guest name only, never contact details (D7 rule 5).
    ...(viewer.role === 'ADMIN'
      ? { customer: { id: r.customer_id, fullName: r.customer_name, email: r.customer_email, phone: r.customer_phone } }
      : viewer.role === 'WAITER'
        ? { customer: { fullName: r.customer_name } }
        : {}),
  };
}

async function loadScoped(db: Queryable, user: AuthUser, id: number, lock = false): Promise<ReservationRow> {
  const scope = scopeFor(user, 2);
  const { rows } = await db.query<ReservationRow>(
    `${SELECT_RESERVATION} WHERE r.id = $1 AND ${scope.sql} ${lock ? 'FOR UPDATE OF r' : ''}`,
    [id, ...scope.params],
  );
  if (!rows[0]) throw notFound('Reservation');
  return rows[0];
}

/** Shared lock on the table: concurrent bookings proceed; admin changes (FOR UPDATE) wait (D3 rule 12). */
async function lockTableForBooking(c: pg.PoolClient, tableId: number) {
  const { rows } = await c.query<{ id: number; name: string; capacity: number; is_active: boolean }>(
    `SELECT id, name, capacity, is_active FROM dining_tables WHERE id = $1 FOR SHARE`,
    [tableId],
  );
  const t = rows[0];
  if (!t) throw notFound('Table');
  if (!t.is_active) throw conflict('TABLE_INACTIVE', 'This table is not available for booking.');
  return t;
}

async function checkPartySize(db: Queryable, partySize: number, tableCapacity?: number) {
  const max = await getMaxPartySize(db);
  if (partySize > max) {
    throw unprocessable('PARTY_TOO_LARGE', `Our largest table seats ${max}. For larger groups, please contact the restaurant.`, {
      maxPartySize: max,
    });
  }
  if (tableCapacity !== undefined && partySize > tableCapacity) {
    throw unprocessable('CAPACITY_EXCEEDED', `This table seats at most ${tableCapacity} guests.`);
  }
}

export function reservationRoutes(deps: AppDeps): Router {
  const { pool, now, config } = deps;
  const zone = config.timezone;
  const router = Router();

  const emit = async (c: pg.PoolClient, event: ReservationEvent, r: ReservationRow, before?: ReservationRow) => {
    const snap = (x: ReservationRow) => ({
      id: x.id,
      tableName: x.table_name,
      partySize: x.party_size,
      startsAt: x.starts_at,
      endsAt: x.ends_at,
    });
    await notifyReservationEvent(c, {
      event,
      reservation: snap(r),
      before: before ? snap(before) : undefined,
      customer: { id: r.customer_id, email: r.customer_email, fullName: r.customer_name },
      zone,
    });
    // Webhook payloads carry the guest's name but never contact details.
    const hook = (x: ReservationRow) => ({
      id: x.id,
      status: x.status,
      tableId: x.table_id,
      tableName: x.table_name,
      partySize: x.party_size,
      startsAt: toZonedIso(x.starts_at, zone),
      endsAt: toZonedIso(x.ends_at, zone),
      customer: { id: x.customer_id, fullName: x.customer_name },
    });
    await enqueueWebhookEvent(
      c,
      WEBHOOK_EVENT[event],
      { reservation: hook(r), ...(before ? { previous: hook(before) } : {}) },
      { now: now() },
    );
  };
  const audit = (c: pg.PoolClient, type: string, r: ReservationRow, actorId: number, before?: ReservationRow) => {
    const state = (x: ReservationRow) => ({
      tableId: x.table_id,
      partySize: x.party_size,
      startsAt: x.starts_at,
      endsAt: x.ends_at,
      status: x.status,
    });
    return c.query(
      `INSERT INTO reservation_events (reservation_id, event_type, actor_id, before_state, after_state) VALUES ($1, $2, $3, $4, $5)`,
      [r.id, type, actorId, before ? state(before) : null, state(r)],
    );
  };

  // ---------------- Availability ----------------
  router.get('/availability', requireRole('CUSTOMER', 'ADMIN'), async (req, res) => {
    const q = availabilityQuerySchema.parse(req.query);
    const user = currentUser(req);
    const settings = await getSettings(pool);
    let duration = settings.defaultDurationMinutes;
    let excludeId: number | null = null;
    if (q.excludeReservationId) {
      // Only honoured for a reservation the caller may modify; its own duration applies (D1 rule 7).
      const own = await loadScoped(pool, user, q.excludeReservationId).catch(() => undefined);
      if (own) {
        excludeId = own.id;
        duration = Math.round((own.ends_at.getTime() - own.starts_at.getTime()) / 60_000);
      }
    }
    await checkPartySize(pool, q.partySize);
    const { startsAt, endsAt } = validateBookingWindow(parseLocalDateTime(q.date, q.time, zone), duration, settings, now());
    const { rows } = await pool.query(
      `SELECT t.id, t.table_number, t.name, t.capacity, t.area
         FROM dining_tables t
        WHERE t.is_active AND t.capacity >= $1
          AND NOT EXISTS (
                SELECT 1 FROM reservations r
                 WHERE r.table_id = t.id AND r.status = 'CONFIRMED'
                   AND tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange($2, $3, '[)')
                   AND ($4::bigint IS NULL OR r.id <> $4))
        ORDER BY t.capacity, t.table_number`,
      [q.partySize, startsAt, endsAt, excludeId],
    );
    res.json({
      date: q.date,
      time: q.time,
      partySize: q.partySize,
      durationMinutes: duration,
      startsAt: toZonedIso(startsAt, zone),
      endsAt: toZonedIso(endsAt, zone),
      // Only table number and capacity: nothing about other customers (D3 rule 5).
      tables: rows.map((t, i) => ({
        id: t.id,
        tableNumber: t.table_number,
        name: t.name,
        capacity: t.capacity,
        area: t.area,
        recommended: i === 0,
      })),
    });
  });

  // Whole-day view for the slot chips: how many suitable tables are free at each start time.
  router.get('/availability/day', requireRole('CUSTOMER', 'ADMIN'), async (req, res) => {
    const q = dayAvailabilityQuerySchema.parse(req.query);
    const user = currentUser(req);
    const settings = await getSettings(pool);
    let duration = settings.defaultDurationMinutes;
    let excludeId: number | null = null;
    if (q.excludeReservationId) {
      const own = await loadScoped(pool, user, q.excludeReservationId).catch(() => undefined);
      if (own) {
        excludeId = own.id;
        duration = Math.round((own.ends_at.getTime() - own.starts_at.getTime()) / 60_000);
      }
    }
    await checkPartySize(pool, q.partySize);
    const open = parseLocalDateTime(q.date, settings.openingTime, zone);
    const dayStart = open.startOf('day');
    const { rows: tables } = await pool.query<{ id: number; area: string }>(
      `SELECT id, area FROM dining_tables WHERE is_active AND capacity >= $1`,
      [q.partySize],
    );
    const { rows: busy } = await pool.query<{ table_id: number; starts_at: Date; ends_at: Date }>(
      `SELECT table_id, starts_at, ends_at FROM reservations
        WHERE status = 'CONFIRMED' AND table_id = ANY($1::bigint[]) AND starts_at < $3 AND ends_at > $2
          AND ($4::bigint IS NULL OR id <> $4)`,
      [tables.map((t) => t.id), dayStart.toJSDate(), dayStart.plus({ days: 1 }).toJSDate(), excludeId],
    );
    const slots = [];
    const [oh, om] = settings.openingTime.split(':').map(Number);
    for (let m = oh! * 60 + om!; m <= latestStartMinutes(settings, duration); m += settings.slotMinutes) {
      const time = formatMinutes(m);
      let reason: string | null = null;
      let startsAt: Date | null = null;
      let endsAt: Date | null = null;
      try {
        ({ startsAt, endsAt } = validateBookingWindow(parseLocalDateTime(q.date, time, zone), duration, settings, now()));
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        reason = err.code;
      }
      const free = startsAt
        ? tables.filter((t) => !busy.some((b) => b.table_id === t.id && b.starts_at < endsAt! && b.ends_at > startsAt!))
        : [];
      slots.push({
        time,
        shift: shiftOf(time),
        available: free.length,
        areas: [...new Set(free.map((t) => t.area))].sort(),
        bookable: !reason && free.length > 0,
        reason: reason ?? (free.length ? null : 'FULLY_BOOKED'),
      });
    }
    res.json({ date: q.date, partySize: q.partySize, durationMinutes: duration, slots });
  });

  // ---------------- Read ----------------
  router.get('/reservations', async (req, res) => {
    const q = reservationListQuerySchema.parse(req.query);
    const user = currentUser(req);
    const scope = scopeFor(user, 1);
    const params: unknown[] = [...scope.params];
    const where = [scope.sql];
    if (q.from) {
      params.push(DateTime.fromISO(q.from, { zone }).toJSDate());
      where.push(`r.starts_at >= $${params.length}`);
    }
    if (q.to) {
      params.push(DateTime.fromISO(q.to, { zone }).plus({ days: 1 }).toJSDate());
      where.push(`r.starts_at < $${params.length}`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`r.status = $${params.length}`);
    }
    if (q.tableId) {
      params.push(q.tableId);
      where.push(`r.table_id = $${params.length}`);
    }
    const { rows } = await pool.query<ReservationRow>(
      `${SELECT_RESERVATION} WHERE ${where.join(' AND ')} ORDER BY r.starts_at LIMIT 1000`,
      params,
    );
    const at = now();
    res.json({ reservations: rows.map((r) => serialize(r, user, at, zone)) });
  });

  router.get('/reservations/:id', async (req, res) => {
    const user = currentUser(req);
    const r = await loadScoped(pool, user, idParam.parse(req.params.id));
    res.json({ reservation: serialize(r, user, now(), zone) });
  });

  // ---------------- Create ----------------
  router.post('/reservations', requireRole('CUSTOMER'), async (req, res) => {
    const user = currentUser(req);
    const idemKey = readIdempotencyKey(req, true);
    const input = createReservationSchema.parse(req.body);
    const result = await withTransaction(pool, (c) =>
      withIdempotency(
        c,
        { userId: user.id, operation: 'reservation.create', key: idemKey, requestFingerprint: fingerprint(input) },
        async () => {
          const table = await lockTableForBooking(c, input.tableId);
          await checkPartySize(c, input.partySize, table.capacity);
          const settings = await getSettings(c);
          const window = validateBookingWindow(
            parseLocalDateTime(input.date, input.time, zone),
            settings.defaultDurationMinutes,
            settings,
            now(),
          );
          // The exclusion constraints decide races: the loser gets 23P01 → 409.
          const ins = await c.query<{ id: number }>(
            `INSERT INTO reservations (customer_id, table_id, party_size, starts_at, ends_at)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [user.id, table.id, input.partySize, window.startsAt, window.endsAt],
          );
          const r = await loadScoped(c, user, ins.rows[0]!.id);
          await audit(c, 'CREATED', r, user.id);
          await emit(c, 'RESERVATION_CONFIRMED', r);
          return { status: 201, body: { reservation: serialize(r, user, now(), zone) } };
        },
      ),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  });

  // ---------------- Modify ----------------
  router.patch('/reservations/:id', requireRole('CUSTOMER', 'ADMIN'), async (req, res) => {
    const user = currentUser(req);
    const id = idParam.parse(req.params.id);
    const idemKey = readIdempotencyKey(req, false);
    const input = modifyReservationSchema.parse(req.body);
    const result = await withTransaction(pool, (c) =>
      withIdempotency(
        c,
        { userId: user.id, operation: `reservation.modify:${id}`, key: idemKey, requestFingerprint: fingerprint(input) },
        async () => {
          const before = await loadScoped(c, user, id, true);
          if (before.status === 'CANCELLED') throw conflict('RESERVATION_CANCELLED', 'This reservation has been cancelled.');
          if (before.starts_at <= now() || before.seated_at || before.no_show_at) {
            throw conflict('RESERVATION_STARTED', 'This reservation has already started.');
          }

          const duration = Math.round((before.ends_at.getTime() - before.starts_at.getTime()) / 60_000);
          const startLocal = DateTime.fromJSDate(before.starts_at, { zone });
          const date = input.date ?? startLocal.toISODate()!;
          const time = input.time ?? startLocal.toFormat('HH:mm');
          const tableId = input.tableId ?? before.table_id;
          const partySize = input.partySize ?? before.party_size;

          const table = await lockTableForBooking(c, tableId);
          await checkPartySize(c, partySize, table.capacity);
          const settings = await getSettings(c);
          // Original duration is preserved (D1 rule 7); all D2 rules re-checked.
          const window = validateBookingWindow(parseLocalDateTime(date, time, zone), duration, settings, now());

          await c.query(
            `UPDATE reservations SET table_id = $2, party_size = $3, starts_at = $4, ends_at = $5,
                    version = version + 1, updated_at = now()
              WHERE id = $1`,
            [id, tableId, partySize, window.startsAt, window.endsAt],
          );
          const after = await loadScoped(c, user, id);
          await audit(c, 'CHANGED', after, user.id, before);
          await emit(c, 'RESERVATION_CHANGED', after, before);
          return { status: 200, body: { reservation: serialize(after, user, now(), zone) } };
        },
      ),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  });

  // ---------------- Cancel ----------------
  router.post('/reservations/:id/cancel', requireRole('CUSTOMER', 'ADMIN'), async (req, res) => {
    const user = currentUser(req);
    const id = idParam.parse(req.params.id);
    const r = await withTransaction(pool, async (c) => {
      const before = await loadScoped(c, user, id, true);
      if (before.status === 'CANCELLED') return before; // already cancelled: idempotent, no new notification
      if (before.starts_at <= now() || before.seated_at || before.no_show_at) {
        throw conflict('RESERVATION_STARTED', 'This reservation has already started.');
      }
      await c.query(
        `UPDATE reservations SET status = 'CANCELLED', cancelled_at = $2, cancelled_by = $3,
                version = version + 1, updated_at = now() WHERE id = $1`,
        [id, now(), user.id],
      );
      const after = await loadScoped(c, user, id);
      await audit(c, 'CANCELLED', after, user.id, before);
      await emit(c, 'RESERVATION_CANCELLED', after);
      return after;
    });
    res.json({ reservation: serialize(r, user, now(), zone) });
  });

  // ---------------- Dine-in service: arrival, no-show, finished (D16) ----------------
  // Admins for any table; waiters for reservations on their tables (same scope as reading them).
  const service = (path: string, event: 'SEATED' | 'NO_SHOW' | 'COMPLETED', check: (r: ReservationRow, at: Date) => void, update: string) =>
    router.post(`/reservations/:id/${path}`, requireRole('ADMIN', 'WAITER'), async (req, res) => {
      const user = currentUser(req);
      const id = idParam.parse(req.params.id);
      const r = await withTransaction(pool, async (c) => {
        const before = await loadScoped(c, user, id, true);
        if (before.status === 'CANCELLED') throw conflict('RESERVATION_CANCELLED', 'This reservation has been cancelled.');
        const at = now();
        check(before, at);
        await c.query(`UPDATE reservations SET ${update}, version = version + 1, updated_at = now() WHERE id = $1`, [id, at]);
        const after = await loadScoped(c, user, id);
        await c.query(
          `INSERT INTO reservation_events (reservation_id, event_type, actor_id, before_state, after_state) VALUES ($1, $2, $3, $4, $5)`,
          [id, event, user.id, { serviceState: serviceState(before) }, { serviceState: serviceState(after) }],
        );
        return after;
      });
      res.json({ reservation: serialize(r, user, now(), zone) });
    });

  service(
    'check-in',
    'SEATED',
    (r, at) => {
      if (r.seated_at) throw conflict('ALREADY_SEATED', 'This guest is already checked in.');
      if (r.no_show_at) throw conflict('MARKED_NO_SHOW', 'This guest was marked as a no-show.');
      if (at.getTime() < r.starts_at.getTime() - CHECK_IN_EARLY_MIN * 60_000) {
        throw conflict('TOO_EARLY', 'Guests can be checked in from 3 hours before their booking.');
      }
      if (at >= r.ends_at) throw conflict('RESERVATION_OVER', 'This booking has already ended.');
    },
    'seated_at = $2',
  );
  service(
    'no-show',
    'NO_SHOW',
    (r, at) => {
      if (r.seated_at) throw conflict('ALREADY_SEATED', 'This guest is checked in.');
      if (r.no_show_at) throw conflict('MARKED_NO_SHOW', 'This guest is already marked as a no-show.');
      if (at < r.starts_at) throw conflict('NOT_STARTED', 'A guest can only be marked as a no-show after the booked time.');
    },
    'no_show_at = $2',
  );
  service(
    'complete',
    'COMPLETED',
    (r) => {
      if (!r.seated_at) throw conflict('NOT_SEATED', 'Check the guest in first.');
      if (r.left_at) throw conflict('ALREADY_COMPLETED', 'This visit is already finished.');
    },
    'left_at = $2',
  );

  return router;
}
