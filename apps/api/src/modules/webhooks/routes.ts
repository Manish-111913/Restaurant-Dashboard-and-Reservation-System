import { Router } from 'express';
import { createWebhookSchema, deliveryListQuerySchema, idParam, updateWebhookSchema, WEBHOOK_EVENTS } from '@rr/shared';
import type { AppDeps } from '../../types.js';
import { conflict, notFound } from '../../lib/errors.js';
import { toZonedIso } from '../../lib/time.js';
import { currentUser, requireRole } from '../../auth/middleware.js';
import { enqueueWebhookEvent, newWebhookSecret } from './events.js';

interface EndpointRow {
  id: number;
  name: string;
  url: string;
  secret: string;
  events: string[];
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  sent?: number;
  failed?: number;
  pending?: number;
  last_delivery_at?: Date | null;
}

const preview = (secret: string) => `${secret.slice(0, 9)}…${secret.slice(-4)}`;

/** Admin-only management of outgoing webhooks. Secrets are returned in full only on create/rotate. */
export function webhookRoutes(deps: AppDeps): Router {
  const { pool, config, now } = deps;
  const tz = config.timezone;
  const router = Router();
  router.use(requireRole('ADMIN'));

  const serialize = (e: EndpointRow) => ({
    id: e.id,
    name: e.name,
    url: e.url,
    events: e.events,
    isActive: e.is_active,
    secretPreview: preview(e.secret),
    createdAt: toZonedIso(e.created_at, tz),
    updatedAt: toZonedIso(e.updated_at, tz),
    stats: { sent: e.sent ?? 0, failed: e.failed ?? 0, pending: e.pending ?? 0 },
    lastDeliveryAt: toZonedIso(e.last_delivery_at, tz),
  });

  router.get('/webhooks', async (_req, res) => {
    const { rows } = await pool.query<EndpointRow>(
      `SELECT e.*,
              count(d.id) FILTER (WHERE d.status = 'SENT')::int    AS sent,
              count(d.id) FILTER (WHERE d.status = 'FAILED')::int  AS failed,
              count(d.id) FILTER (WHERE d.status = 'PENDING')::int AS pending,
              max(d.delivered_at) AS last_delivery_at
         FROM webhook_endpoints e LEFT JOIN webhook_deliveries d ON d.endpoint_id = e.id
        GROUP BY e.id ORDER BY e.id`,
    );
    res.json({ events: WEBHOOK_EVENTS, endpoints: rows.map(serialize) });
  });

  router.post('/webhooks', async (req, res) => {
    const input = createWebhookSchema.parse(req.body);
    const secret = newWebhookSecret();
    const { rows } = await pool.query<EndpointRow>(
      `INSERT INTO webhook_endpoints (name, url, secret, events, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [input.name, input.url, secret, [...new Set(input.events)], currentUser(req).id],
    );
    res.status(201).json({ endpoint: serialize(rows[0]!), secret });
  });

  router.patch('/webhooks/:id', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const input = updateWebhookSchema.parse(req.body);
    const { rows } = await pool.query<EndpointRow>(
      `UPDATE webhook_endpoints
          SET name = coalesce($2, name), url = coalesce($3, url), events = coalesce($4, events),
              is_active = coalesce($5, is_active), updated_at = now()
        WHERE id = $1 RETURNING *`,
      [id, input.name ?? null, input.url ?? null, input.events ? [...new Set(input.events)] : null, input.isActive ?? null],
    );
    if (!rows[0]) throw notFound('Webhook');
    res.json({ endpoint: serialize(rows[0]) });
  });

  router.post('/webhooks/:id/rotate-secret', async (req, res) => {
    const secret = newWebhookSecret();
    const { rowCount } = await pool.query(`UPDATE webhook_endpoints SET secret = $2, updated_at = now() WHERE id = $1`, [
      idParam.parse(req.params.id),
      secret,
    ]);
    if (!rowCount) throw notFound('Webhook');
    res.json({ secret });
  });

  router.post('/webhooks/:id/test', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { rows } = await pool.query<{ is_active: boolean }>(`SELECT is_active FROM webhook_endpoints WHERE id = $1`, [id]);
    if (!rows[0]) throw notFound('Webhook');
    if (!rows[0].is_active) throw conflict('WEBHOOK_INACTIVE', 'Enable the endpoint before sending a test event.');
    const result = await enqueueWebhookEvent(
      pool,
      'webhook.test',
      { message: 'Test event from Saffron Table', requestedBy: currentUser(req).fullName },
      { now: now(), endpointId: id },
    );
    res.status(202).json(result);
  });

  router.get('/webhook-deliveries', async (req, res) => {
    const q = deliveryListQuerySchema.parse(req.query);
    const { rows } = await pool.query(
      `SELECT d.id, d.endpoint_id, e.name AS endpoint_name, d.event_id, d.event_type, d.payload, d.status, d.attempts,
              d.lifetime_attempts, d.manual_retry_count, d.next_attempt_at, d.last_attempt_at, d.last_status_code,
              d.last_error, d.delivered_at, d.created_at,
              (SELECT coalesce(json_agg(json_build_object('attemptNo', a.attempt_no, 'succeeded', a.succeeded,
                        'statusCode', a.status_code, 'error', a.error, 'finishedAt', a.finished_at) ORDER BY a.attempt_no), '[]')
                 FROM webhook_delivery_attempts a WHERE a.delivery_id = d.id) AS history
         FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
        WHERE ($1::outbox_status IS NULL OR d.status = $1) AND ($2::bigint IS NULL OR d.endpoint_id = $2)
        ORDER BY d.id DESC LIMIT 200`,
      [q.status ?? null, q.endpointId ?? null],
    );
    const counts = await pool.query(`SELECT status, count(*)::int AS n FROM webhook_deliveries GROUP BY status`);
    res.json({
      counts: Object.fromEntries(counts.rows.map((r) => [r.status, r.n])),
      deliveries: rows.map((r) => ({
        id: r.id,
        endpointId: r.endpoint_id,
        endpointName: r.endpoint_name,
        eventId: r.event_id,
        eventType: r.event_type,
        payload: r.payload,
        status: r.status,
        attempts: r.attempts,
        lifetimeAttempts: r.lifetime_attempts,
        manualRetryCount: r.manual_retry_count,
        nextAttemptAt: toZonedIso(r.next_attempt_at, tz),
        lastAttemptAt: toZonedIso(r.last_attempt_at, tz),
        lastStatusCode: r.last_status_code,
        lastError: r.last_error,
        deliveredAt: toZonedIso(r.delivered_at, tz),
        createdAt: toZonedIso(r.created_at, tz),
        history: r.history,
      })),
    });
  });

  router.post('/webhook-deliveries/:id/retry', async (req, res) => {
    const id = idParam.parse(req.params.id);
    const { rowCount } = await pool.query(
      `UPDATE webhook_deliveries SET status = 'PENDING', attempts = 0, next_attempt_at = now(),
              manual_retry_count = manual_retry_count + 1, claim_token = NULL, lease_expires_at = NULL
        WHERE id = $1 AND status = 'FAILED'`,
      [id],
    );
    if (!rowCount) {
      const exists = await pool.query(`SELECT 1 FROM webhook_deliveries WHERE id = $1`, [id]);
      if (!exists.rowCount) throw notFound('Delivery');
      throw conflict('NOT_FAILED', 'Only failed deliveries can be retried.');
    }
    res.json({ ok: true });
  });

  return router;
}
