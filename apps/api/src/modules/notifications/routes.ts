import { Router } from 'express';
import { z } from 'zod';
import { idParam } from '@rr/shared';
import type { AppDeps } from '../../types.js';
import { conflict, notFound } from '../../lib/errors.js';
import { toZonedIso } from '../../lib/time.js';
import { currentUser, requireRole } from '../../auth/middleware.js';

export function notificationRoutes(deps: AppDeps): Router {
  const { pool, config } = deps;
  const tz = config.timezone;
  const router = Router();

  router.get('/notifications', async (req, res) => {
    const me = currentUser(req);
    const { rows } = await pool.query(
      `SELECT id, reservation_id, event_type, title, body, read_at, created_at
         FROM notifications WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100`,
      [me.id],
    );
    res.json({
      unreadCount: rows.filter((r) => !r.read_at).length,
      notifications: rows.map((r) => ({
        id: r.id,
        reservationId: r.reservation_id,
        eventType: r.event_type,
        title: r.title,
        body: r.body,
        read: !!r.read_at,
        createdAt: toZonedIso(r.created_at, tz),
      })),
    });
  });

  router.post('/notifications/:id/read', async (req, res) => {
    const { rowCount } = await pool.query(`UPDATE notifications SET read_at = coalesce(read_at, now()) WHERE id = $1 AND user_id = $2`, [
      idParam.parse(req.params.id),
      currentUser(req).id,
    ]);
    if (!rowCount) throw notFound('Notification');
    res.json({ ok: true });
  });

  router.post('/notifications/read-all', async (req, res) => {
    await pool.query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [currentUser(req).id]);
    res.json({ ok: true });
  });

  // ---- Admin: email outbox monitoring and manual retry (D13 rule 6) ----
  const outboxQuery = z.strictObject({ status: z.enum(['PENDING', 'SENT', 'FAILED']).optional() });

  router.get('/admin/outbox', requireRole('ADMIN'), async (req, res) => {
    const q = outboxQuery.parse(req.query);
    const { rows } = await pool.query(
      `SELECT o.id, o.event_type, o.recipient, o.subject, o.status, o.attempts, o.lifetime_attempts,
              o.manual_retry_count, o.next_attempt_at, o.last_attempt_at, o.last_error, o.sent_at, o.created_at,
              (SELECT coalesce(json_agg(json_build_object('attemptNo', a.attempt_no, 'succeeded', a.succeeded,
                        'error', a.error, 'finishedAt', a.finished_at) ORDER BY a.attempt_no), '[]')
                 FROM email_delivery_attempts a WHERE a.outbox_id = o.id) AS history
         FROM email_outbox o
        WHERE ($1::outbox_status IS NULL OR o.status = $1)
        ORDER BY o.id DESC LIMIT 200`,
      [q.status ?? null],
    );
    const counts = await pool.query(`SELECT status, count(*)::int AS n FROM email_outbox GROUP BY status`);
    res.json({
      counts: Object.fromEntries(counts.rows.map((r) => [r.status, r.n])),
      emails: rows.map((r) => ({
        id: r.id,
        eventType: r.event_type,
        recipient: r.recipient,
        subject: r.subject,
        status: r.status,
        attempts: r.attempts,
        lifetimeAttempts: r.lifetime_attempts,
        manualRetryCount: r.manual_retry_count,
        nextAttemptAt: toZonedIso(r.next_attempt_at, tz),
        lastAttemptAt: toZonedIso(r.last_attempt_at, tz),
        lastError: r.last_error,
        sentAt: toZonedIso(r.sent_at, tz),
        createdAt: toZonedIso(r.created_at, tz),
        history: r.history,
      })),
    });
  });

  router.post('/admin/outbox/:id/retry', requireRole('ADMIN'), async (req, res) => {
    const id = idParam.parse(req.params.id);
    // Resets only the current-cycle counter; lifetime attempts and the attempt log are kept.
    const { rowCount } = await pool.query(
      `UPDATE email_outbox SET status = 'PENDING', attempts = 0, next_attempt_at = now(),
              manual_retry_count = manual_retry_count + 1, claim_token = NULL, lease_expires_at = NULL
        WHERE id = $1 AND status = 'FAILED'`,
      [id],
    );
    if (!rowCount) {
      const exists = await pool.query(`SELECT 1 FROM email_outbox WHERE id = $1`, [id]);
      if (!exists.rowCount) throw notFound('Email');
      throw conflict('NOT_FAILED', 'Only failed emails can be retried.');
    }
    res.json({ ok: true });
  });

  return router;
}
