import crypto from 'node:crypto';
import type { WebhookEventType } from '@rr/shared';
import type { Queryable } from '../../db/pool.js';

export interface WebhookEnvelope {
  id: string;
  type: WebhookEventType;
  createdAt: string;
  data: Record<string, unknown>;
}

/**
 * Enqueues one delivery per active endpoint subscribed to `type`.
 * Call it with the transaction client of the business change: the deliveries commit
 * or roll back together with it (transactional outbox), so receivers never hear about
 * a booking that was not saved, and never miss one that was.
 */
export async function enqueueWebhookEvent(
  db: Queryable,
  type: WebhookEventType,
  data: Record<string, unknown>,
  opts: { now?: Date; endpointId?: number } = {},
): Promise<{ eventId: string; deliveries: number }> {
  const envelope: WebhookEnvelope = {
    id: crypto.randomUUID(),
    type,
    createdAt: (opts.now ?? new Date()).toISOString(),
    data,
  };
  const { rowCount } = await db.query(
    `INSERT INTO webhook_deliveries (endpoint_id, event_id, event_type, payload)
     SELECT e.id, $1, $2, $3
       FROM webhook_endpoints e
      WHERE e.is_active AND ($4::bigint IS NOT NULL AND e.id = $4 OR $4::bigint IS NULL AND $2 = ANY (e.events))`,
    [envelope.id, type, JSON.stringify(envelope), opts.endpointId ?? null],
  );
  return { eventId: envelope.id, deliveries: rowCount ?? 0 };
}

/** `sha256=<hex>` over `${timestamp}.${body}`: receivers recompute it with the shared secret. */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function verifyWebhookSignature(secret: string, timestamp: number, body: string, signature: string): boolean {
  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

export const newWebhookSecret = () => 'whsec_' + crypto.randomBytes(24).toString('base64url');
