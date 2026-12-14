import { Router } from 'express';
import type pg from 'pg';
import {
  activateTableSchema,
  cancelAssignmentSchema,
  createAssignmentSchema,
  createTableSchema,
  deactivateTableSchema,
  idParam,
  swapAssignmentsSchema,
  updateTableSchema,
} from '@rr/shared';
import type { AppDeps } from '../types.js';
import { withTransaction } from '../db/tx.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { toZonedIso } from '../lib/time.js';
import { currentUser, requireRole } from '../auth/middleware.js';

/** Tolerance for "now" sent by a client clock that is slightly behind the server. */
const BACKDATE_TOLERANCE_MS = 60_000;

interface TableRow {
  id: number;
  table_number: number;
  name: string;
  capacity: number;
  is_active: boolean;
  version: number;
}

/** Exclusive lock on a table row: serializes admin timeline changes (D12 rule 12). */
async function lockTableForUpdate(c: pg.PoolClient, tableId: number, expectedVersion?: number): Promise<TableRow> {
  const { rows } = await c.query<TableRow>(`SELECT * FROM dining_tables WHERE id = $1 FOR UPDATE`, [tableId]);
  const t = rows[0];
  if (!t) throw notFound('Table');
  if (expectedVersion !== undefined && t.version !== expectedVersion) {
    throw conflict('STALE_VERSION', 'This table was changed by someone else. Reload and try again.', {
      currentVersion: t.version,
    });
  }
  return t;
}

const bumpVersion = (c: pg.PoolClient, tableId: number) =>
  c.query(`UPDATE dining_tables SET version = version + 1, updated_at = now() WHERE id = $1`, [tableId]);

/** Shared lock on the waiter: blocks a concurrent deactivation until we commit (D12 rule 9). */
async function lockActiveWaiter(c: pg.PoolClient, waiterId: number) {
  const { rows } = await c.query<{ role: string; is_active: boolean }>(`SELECT role, is_active FROM users WHERE id = $1 FOR SHARE`, [
    waiterId,
  ]);
  const w = rows[0];
  if (!w || w.role !== 'WAITER') throw unprocessable('NOT_A_WAITER', 'Only waiter accounts can be assigned to tables.');
  if (!w.is_active) throw unprocessable('WAITER_INACTIVE', 'This waiter account is deactivated.');
}

/** Effective time for a change: never in the past (D12 rule 4). */
function resolveEffectiveFrom(iso: string | undefined, now: Date): Date {
  if (!iso) return now;
  const at = new Date(iso);
  if (at.getTime() < now.getTime() - BACKDATE_TOLERANCE_MS) {
    throw unprocessable('BACKDATING_NOT_ALLOWED', 'Assignment changes cannot take effect in the past.');
  }
  return at < now ? now : at;
}

/**
 * Assign `waiterId` to a (locked) table from `from` onward, keeping the timeline gap-free:
 * - the assignment covering `from` is cut at `from` (or replaced if it starts exactly then);
 * - the new period ends where the next scheduled assignment begins (D12 rule 6), else open-ended.
 */
export async function assignWaiter(c: pg.PoolClient, opts: { tableId: number; waiterId: number; from: Date; actorId: number | null }) {
  await lockActiveWaiter(c, opts.waiterId);
  const { rows } = await c.query<{ id: number; waiter_id: number; effective_from: Date; effective_to: Date | null }>(
    `SELECT id, waiter_id, effective_from, effective_to FROM waiter_assignments
      WHERE table_id = $1 AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)`,
    [opts.tableId, opts.from],
  );
  const covering = rows[0];
  let newEnd: Date | null;
  if (covering) {
    if (covering.waiter_id === opts.waiterId) {
      throw conflict('ALREADY_ASSIGNED', 'This waiter is already assigned to the table at that time.');
    }
    newEnd = covering.effective_to;
    if (covering.effective_from.getTime() < opts.from.getTime()) {
      await c.query(`UPDATE waiter_assignments SET effective_to = $2 WHERE id = $1`, [covering.id, opts.from]);
    } else {
      // Starts exactly at `from`, so it has not taken effect yet: replace it.
      await c.query(`DELETE FROM waiter_assignments WHERE id = $1`, [covering.id]);
    }
  } else {
    const next = await c.query<{ next: Date | null }>(
      `SELECT min(effective_from) AS next FROM waiter_assignments WHERE table_id = $1 AND effective_from > $2`,
      [opts.tableId, opts.from],
    );
    newEnd = next.rows[0]?.next ?? null;
  }
  await c.query(
    `INSERT INTO waiter_assignments (table_id, waiter_id, effective_from, effective_to, created_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [opts.tableId, opts.waiterId, opts.from, newEnd, opts.actorId],
  );
}

async function waiterAt(c: pg.PoolClient, tableId: number, at: Date): Promise<number | undefined> {
  const { rows } = await c.query<{ waiter_id: number }>(
    `SELECT waiter_id FROM waiter_assignments
      WHERE table_id = $1 AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)`,
    [tableId, at],
  );
  return rows[0]?.waiter_id;
}

export function tableRoutes(deps: AppDeps): Router {
  const { pool, now, config } = deps;
  const tz = config.timezone;
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/tables', async (_req, res) => {
    const at = now();
    const { rows } = await pool.query(
      `SELECT t.id, t.table_number, t.name, t.capacity, t.area, t.is_active, t.version,
              cur.waiter_id, u.full_name AS waiter_name,
              nxt.effective_from AS next_change_at, nu.full_name AS next_waiter_name,
              (SELECT count(*)::int FROM reservations r
                WHERE r.table_id = t.id AND r.status = 'CONFIRMED' AND r.ends_at > $1) AS upcoming_reservations
         FROM dining_tables t
         LEFT JOIN waiter_assignments cur ON cur.table_id = t.id AND cur.effective_from <= $1
              AND (cur.effective_to IS NULL OR cur.effective_to > $1)
         LEFT JOIN users u ON u.id = cur.waiter_id
         LEFT JOIN LATERAL (SELECT a.effective_from, a.waiter_id FROM waiter_assignments a
                             WHERE a.table_id = t.id AND a.effective_from > $1
                             ORDER BY a.effective_from LIMIT 1) nxt ON true
         LEFT JOIN users nu ON nu.id = nxt.waiter_id
        ORDER BY t.table_number`,
      [at],
    );
    res.json({
      tables: rows.map((r) => ({
        id: r.id,
        tableNumber: r.table_number,
        name: r.name,
        capacity: r.capacity,
        area: r.area,
        isActive: r.is_active,
        version: r.version,
        currentWaiter: r.waiter_id ? { id: r.waiter_id, fullName: r.waiter_name } : null,
        nextChange: r.next_change_at ? { at: toZonedIso(r.next_change_at, tz), waiterName: r.next_waiter_name } : null,
        upcomingReservations: r.upcoming_reservations,
      })),
    });
  });

  router.post('/tables', async (req, res) => {
    const input = createTableSchema.parse(req.body);
    const actor = currentUser(req);
    const table = await withTransaction(pool, async (c) => {
      const { rows } = await c.query<TableRow>(
        `INSERT INTO dining_tables (table_number, name, capacity, area) VALUES ($1, $2, $3, coalesce($4, 'Main Hall')) RETURNING *`,
        [input.tableNumber, input.name, input.capacity, input.area ?? null],
      );
      // An active table always has waiter coverage (D12 rule 7).
      await assignWaiter(c, { tableId: rows[0]!.id, waiterId: input.waiterId, from: now(), actorId: actor.id });
      return rows[0]!;
    });
    res.status(201).json({ table: { id: table.id, tableNumber: table.table_number, name: table.name, capacity: table.capacity } });
  });

  router.patch('/tables/:id', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const input = updateTableSchema.parse(req.body);
    await withTransaction(pool, async (c) => {
      const t = await lockTableForUpdate(c, id);
      if (input.capacity !== undefined && input.capacity < t.capacity) {
        // FOR UPDATE on the table blocks new bookings (they take FOR SHARE) while we check.
        const { rows } = await c.query(
          `SELECT id, party_size FROM reservations
            WHERE table_id = $1 AND status = 'CONFIRMED' AND ends_at > $2 AND party_size > $3
            ORDER BY starts_at`,
          [id, now(), input.capacity],
        );
        if (rows.length) {
          throw conflict('CAPACITY_CONFLICT', 'Ongoing or future reservations need more seats than the new capacity.', {
            reservations: rows.map((r) => ({ id: r.id, partySize: r.party_size })),
          });
        }
      }
      await c.query(
        `UPDATE dining_tables SET name = coalesce($2, name), capacity = coalesce($3, capacity), area = coalesce($4, area),
                version = version + 1, updated_at = now() WHERE id = $1`,
        [id, input.name ?? null, input.capacity ?? null, input.area ?? null],
      );
    });
    res.json({ ok: true });
  });

  router.post('/tables/:id/deactivate', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { expectedVersion } = deactivateTableSchema.parse(req.body);
    await withTransaction(pool, async (c) => {
      const t = await lockTableForUpdate(c, id, expectedVersion);
      if (!t.is_active) throw conflict('ALREADY_INACTIVE', 'This table is already inactive.');
      const at = now();
      const { rows } = await c.query(
        `SELECT id, starts_at, party_size FROM reservations
          WHERE table_id = $1 AND status = 'CONFIRMED' AND ends_at > $2 ORDER BY starts_at`,
        [id, at],
      );
      if (rows.length) {
        throw conflict('TABLE_HAS_RESERVATIONS', 'Move or cancel the ongoing and future reservations first.', {
          reservations: rows.map((r) => ({ id: r.id, startsAt: toZonedIso(r.starts_at, tz), partySize: r.party_size })),
        });
      }
      // End the current assignment, cancel scheduled ones; history is kept (D12 rule 8).
      await c.query(`DELETE FROM waiter_assignments WHERE table_id = $1 AND effective_from >= $2`, [id, at]);
      await c.query(
        `UPDATE waiter_assignments SET effective_to = $2
          WHERE table_id = $1 AND effective_from < $2 AND (effective_to IS NULL OR effective_to > $2)`,
        [id, at],
      );
      await c.query(`UPDATE dining_tables SET is_active = false, version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    });
    res.json({ ok: true });
  });

  router.post('/tables/:id/activate', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { waiterId } = activateTableSchema.parse(req.body);
    const actor = currentUser(req);
    await withTransaction(pool, async (c) => {
      const t = await lockTableForUpdate(c, id);
      if (t.is_active) throw conflict('ALREADY_ACTIVE', 'This table is already active.');
      await assignWaiter(c, { tableId: id, waiterId, from: now(), actorId: actor.id });
      await c.query(`UPDATE dining_tables SET is_active = true, version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    });
    res.json({ ok: true });
  });

  router.get('/tables/:id/assignments', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const at = now();
    const { rows } = await pool.query(
      `SELECT a.id, a.waiter_id, u.full_name, u.is_active, a.effective_from, a.effective_to, a.created_at
         FROM waiter_assignments a JOIN users u ON u.id = a.waiter_id
        WHERE a.table_id = $1 ORDER BY a.effective_from`,
      [id],
    );
    res.json({
      assignments: rows.map((r) => ({
        id: r.id,
        waiterId: r.waiter_id,
        waiterName: r.full_name,
        waiterActive: r.is_active,
        effectiveFrom: toZonedIso(r.effective_from, tz),
        effectiveTo: toZonedIso(r.effective_to, tz),
        state: r.effective_from > at ? 'SCHEDULED' : r.effective_to && r.effective_to <= at ? 'PAST' : 'CURRENT',
      })),
    });
  });

  router.post('/tables/:id/assignments', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const input = createAssignmentSchema.parse(req.body);
    const actor = currentUser(req);
    await withTransaction(pool, async (c) => {
      const t = await lockTableForUpdate(c, id, input.expectedVersion);
      if (!t.is_active) throw conflict('TABLE_INACTIVE', 'Activate the table before assigning a waiter.');
      const from = resolveEffectiveFrom(input.effectiveFrom, now());
      await assignWaiter(c, { tableId: id, waiterId: input.waiterId, from, actorId: actor.id });
      await bumpVersion(c, id);
    });
    res.json({ ok: true });
  });

  router.post('/assignments/:id/cancel', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { expectedVersion } = cancelAssignmentSchema.parse(req.body);
    await withTransaction(pool, async (c) => {
      const found = await c.query<{ table_id: number }>(`SELECT table_id FROM waiter_assignments WHERE id = $1`, [id]);
      if (!found.rows[0]) throw notFound('Assignment');
      const tableId = found.rows[0].table_id;
      await lockTableForUpdate(c, tableId, expectedVersion);
      const { rows } = await c.query<{ effective_from: Date; effective_to: Date | null }>(
        `SELECT effective_from, effective_to FROM waiter_assignments WHERE id = $1`,
        [id],
      );
      const a = rows[0]!;
      if (a.effective_from <= now()) {
        throw conflict('NOT_SCHEDULED', 'Only assignments that have not started yet can be cancelled.');
      }
      await c.query(`DELETE FROM waiter_assignments WHERE id = $1`, [id]);
      // The previous period absorbs the cancelled one, so there is no coverage gap.
      await c.query(`UPDATE waiter_assignments SET effective_to = $3 WHERE table_id = $1 AND effective_to = $2`, [
        tableId,
        a.effective_from,
        a.effective_to,
      ]);
      await bumpVersion(c, tableId);
    });
    res.json({ ok: true });
  });

  router.post('/assignments/swap', async (req, res) => {
    const input = swapAssignmentsSchema.parse(req.body);
    if (input.tableAId === input.tableBId) throw unprocessable('SAME_TABLE', 'Choose two different tables.');
    const actor = currentUser(req);
    await withTransaction(pool, async (c) => {
      // Lock in ascending id order to avoid deadlocks between concurrent swaps (D12 rule 11).
      const versions = new Map([
        [input.tableAId, input.expectedVersionA],
        [input.tableBId, input.expectedVersionB],
      ]);
      for (const tid of [...versions.keys()].sort((x, y) => x - y)) {
        const t = await lockTableForUpdate(c, tid, versions.get(tid));
        if (!t.is_active) throw conflict('TABLE_INACTIVE', `Table ${t.name} is inactive.`);
      }
      const from = resolveEffectiveFrom(input.effectiveFrom, now());
      const wA = await waiterAt(c, input.tableAId, from);
      const wB = await waiterAt(c, input.tableBId, from);
      if (!wA || !wB) throw conflict('NO_COVERAGE', 'Both tables need a waiter at the swap time.');
      if (wA === wB) throw conflict('SAME_WAITER', 'Both tables already have the same waiter.');
      await assignWaiter(c, { tableId: input.tableAId, waiterId: wB, from, actorId: actor.id });
      await assignWaiter(c, { tableId: input.tableBId, waiterId: wA, from, actorId: actor.id });
      await bumpVersion(c, input.tableAId);
      await bumpVersion(c, input.tableBId);
    });
    res.json({ ok: true });
  });

  return router;
}

/** Waiter's own tables: current assignments plus their full history (D7 rule 4). */
export function waiterTableRoutes(deps: AppDeps): Router {
  const router = Router();
  router.use(requireRole('WAITER'));
  router.get('/tables', async (req, res) => {
    const me = currentUser(req);
    const at = deps.now();
    const { rows } = await deps.pool.query(
      `SELECT a.id, a.table_id, t.name, t.table_number, t.capacity, t.is_active, a.effective_from, a.effective_to
         FROM waiter_assignments a JOIN dining_tables t ON t.id = a.table_id
        WHERE a.waiter_id = $1 ORDER BY a.effective_from DESC`,
      [me.id],
    );
    const map = (r: (typeof rows)[number]) => ({
      assignmentId: r.id,
      tableId: r.table_id,
      tableName: r.name,
      tableNumber: r.table_number,
      capacity: r.capacity,
      effectiveFrom: toZonedIso(r.effective_from, deps.config.timezone),
      effectiveTo: toZonedIso(r.effective_to, deps.config.timezone),
    });
    res.json({
      current: rows.filter((r) => r.effective_from <= at && (!r.effective_to || r.effective_to > at)).map(map),
      upcoming: rows.filter((r) => r.effective_from > at).map(map),
      history: rows.filter((r) => r.effective_to && r.effective_to <= at).map(map),
    });
  });
  return router;
}
