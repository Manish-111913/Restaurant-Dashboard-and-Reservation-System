import { Router } from 'express';
import argon2 from 'argon2';
import { createStaffSchema, idParam } from '@rr/shared';
import type { AppDeps } from '../types.js';
import { withTransaction } from '../db/tx.js';
import { conflict, notFound } from '../lib/errors.js';
import { toZonedIso } from '../lib/time.js';
import { currentUser, requireRole } from '../auth/middleware.js';
import { revokeAllSessions } from '../auth/tokens.js';

/** Staffing guideline: 4 tables per waiter (warning only, D12 rule 10). */
export const TABLES_PER_WAITER_GUIDELINE = 4;

export function staffRoutes(deps: AppDeps): Router {
  const { pool, now, config } = deps;
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/staff', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.full_name, u.phone, u.role, u.is_active, u.created_at,
              (SELECT count(*)::int FROM waiter_assignments a
                WHERE a.waiter_id = u.id AND a.effective_from <= $1
                  AND (a.effective_to IS NULL OR a.effective_to > $1)) AS current_tables
         FROM users u WHERE u.role IN ('ADMIN', 'WAITER')
        ORDER BY u.role, u.full_name`,
      [now()],
    );
    res.json({
      tablesPerWaiterGuideline: TABLES_PER_WAITER_GUIDELINE,
      staff: rows.map((r) => ({
        id: r.id,
        email: r.email,
        fullName: r.full_name,
        phone: r.phone,
        role: r.role,
        isActive: r.is_active,
        createdAt: toZonedIso(r.created_at, config.timezone),
        currentTableCount: r.role === 'WAITER' ? r.current_tables : null,
        workloadWarning: r.role === 'WAITER' && r.is_active && r.current_tables !== TABLES_PER_WAITER_GUIDELINE,
      })),
    });
  });

  router.post('/staff', async (req, res) => {
    const input = createStaffSchema.parse(req.body);
    const hash = await argon2.hash(input.password, { type: argon2.argon2id });
    const { rows } = await pool.query(
      `INSERT INTO users (email, full_name, phone, password_hash, role, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, email, full_name, role`,
      [input.email, input.fullName, input.phone ?? null, hash, input.role, currentUser(req).id],
    );
    const u = rows[0]!;
    res.status(201).json({ user: { id: u.id, email: u.email, fullName: u.full_name, role: u.role } });
  });

  router.post('/staff/:id/deactivate', async (req, res) => {
    const id = idParam.parse(req.params.id);
    await withTransaction(pool, async (c) => {
      const { rows } = await c.query<{ role: string; is_active: boolean }>(
        `SELECT role, is_active FROM users WHERE id = $1 AND role IN ('ADMIN', 'WAITER') FOR UPDATE`,
        [id],
      );
      const u = rows[0];
      if (!u) throw notFound('Staff member');
      if (!u.is_active) throw conflict('ALREADY_INACTIVE', 'This account is already deactivated.');
      if (u.role === 'ADMIN') {
        // Lock every active admin so two admins can't deactivate each other at once (D7 rule 13).
        const admins = await c.query(`SELECT id FROM users WHERE role = 'ADMIN' AND is_active FOR UPDATE`);
        if (admins.rowCount! <= 1) throw conflict('LAST_ADMIN', 'The last active administrator cannot be deactivated.');
      } else {
        // The FOR UPDATE above conflicts with the FOR SHARE taken by assignment changes (D12 rule 9).
        const { rows: assigned } = await c.query(
          `SELECT t.name, a.effective_from FROM waiter_assignments a JOIN dining_tables t ON t.id = a.table_id
            WHERE a.waiter_id = $1 AND (a.effective_to IS NULL OR a.effective_to > $2) ORDER BY t.table_number`,
          [id, now()],
        );
        if (assigned.length) {
          throw conflict('WAITER_HAS_ASSIGNMENTS', 'Reassign this waiter’s current and scheduled tables first.', {
            tables: assigned.map((a) => a.name),
          });
        }
      }
      await c.query(`UPDATE users SET is_active = false, deactivated_at = now(), updated_at = now() WHERE id = $1`, [id]);
      await revokeAllSessions(c, id);
    });
    res.json({ ok: true });
  });

  router.post('/staff/:id/activate', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { rowCount } = await pool.query(
      `UPDATE users SET is_active = true, deactivated_at = NULL, updated_at = now()
        WHERE id = $1 AND role IN ('ADMIN', 'WAITER') AND NOT is_active`,
      [id],
    );
    if (!rowCount) throw notFound('Inactive staff member');
    res.json({ ok: true });
  });

  return router;
}
