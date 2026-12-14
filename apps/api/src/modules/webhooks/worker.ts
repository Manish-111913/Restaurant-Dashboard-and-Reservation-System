import crypto from 'node:crypto';
import type pg from 'pg';
import type { Logger } from 'pino';
import { MAX_ATTEMPTS } from '../notifications/outbox.js';
import { signWebhook } from './events.js';

/**
 * Webhook delivery worker. Same guarantees as the email outbox (D13):
 * SKIP LOCKED claims with a claim token and an expiring lease, five attempts with
 * backoff (immediate, +30s, +1m, +2m, +4m) then FAILED, manual retry from the admin UI,
 * and an attempt log. Delivery is at-least-once: receivers de-duplicate on the event id.
 */
export interface WebhookRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}
export interface WebhookResponse {
  status: number;
}
export type WebhookSender = (req: WebhookRequest) => Promise<WebhookResponse>;

/** Real HTTP sender: no redirects (a 3xx is a failure), hard timeout. */
export const fetchSender: WebhookSender = async ({ url, headers, body, timeoutMs }) => {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  await res.body?.cancel().catch(() => undefined);
  return { status: res.status };
};

interface ClaimedDelivery {
  id: number;
  event_id: string;
  event_type: string;
  payload: unknown;
  attempts: number;
  lifetime_attempts: number;
  claim_token: string;
  last_attempt_at: Date;
  url: string;
  secret: string;
}

export class WebhookWorker {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = true;

  constructor(
    private readonly opts: {
      pool: pg.Pool;
      send: WebhookSender;
      logger: Logger;
      leaseMs: number;
      pollMs: number;
      timeoutMs: number;
      batchSize?: number;
      now?: () => Date;
    },
  ) {}

  async claimBatch(): Promise<ClaimedDelivery[]> {
    const { rows } = await this.opts.pool.query<ClaimedDelivery>(
      `WITH due AS (
         SELECT d.id FROM webhook_deliveries d
          WHERE d.status = 'PENDING' AND d.next_attempt_at <= now()
            AND (d.lease_expires_at IS NULL OR d.lease_expires_at < now())
          ORDER BY d.next_attempt_at, d.id
          LIMIT $1
          FOR UPDATE SKIP LOCKED)
       UPDATE webhook_deliveries d
          SET claim_token = $2,
              lease_expires_at = now() + make_interval(secs => $3::double precision / 1000),
              attempts = d.attempts + 1,
              lifetime_attempts = d.lifetime_attempts + 1,
              last_attempt_at = now()
         FROM due, webhook_endpoints e
        WHERE d.id = due.id AND e.id = d.endpoint_id
       RETURNING d.id, d.event_id, d.event_type, d.payload, d.attempts, d.lifetime_attempts, d.claim_token,
                 d.last_attempt_at, e.url, e.secret`,
      [this.opts.batchSize ?? 10, crypto.randomUUID(), this.opts.leaseMs],
    );
    return rows;
  }

  private async logAttempt(d: ClaimedDelivery, succeeded: boolean, statusCode: number | null, error: string | null) {
    await this.opts.pool.query(
      `INSERT INTO webhook_delivery_attempts (delivery_id, attempt_no, started_at, succeeded, status_code, error)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [d.id, d.lifetime_attempts, d.last_attempt_at, succeeded, statusCode, error],
    );
  }

  private async recordSuccess(d: ClaimedDelivery, statusCode: number) {
    await this.opts.pool.query(
      `UPDATE webhook_deliveries
          SET status = 'SENT', delivered_at = now(), claim_token = NULL, lease_expires_at = NULL,
              last_status_code = $3, last_error = NULL
        WHERE id = $1 AND claim_token = $2`,
      [d.id, d.claim_token, statusCode],
    );
    await this.logAttempt(d, true, statusCode, null);
  }

  private async recordFailure(d: ClaimedDelivery, statusCode: number | null, error: string) {
    await this.opts.pool.query(
      `UPDATE webhook_deliveries
          SET status = CASE WHEN attempts >= $3 THEN 'FAILED'::outbox_status ELSE 'PENDING'::outbox_status END,
              next_attempt_at = now() + make_interval(secs => (ARRAY[30, 60, 120, 240])[least(attempts, 4)]),
              claim_token = NULL, lease_expires_at = NULL, last_status_code = $4, last_error = $5
        WHERE id = $1 AND claim_token = $2`,
      [d.id, d.claim_token, MAX_ATTEMPTS, statusCode, error.slice(0, 500)],
    );
    await this.logAttempt(d, false, statusCode, error.slice(0, 500));
  }

  async processBatch(): Promise<number> {
    const batch = await this.claimBatch();
    for (const d of batch) {
      const body = JSON.stringify(d.payload);
      const timestamp = Math.floor((this.opts.now?.() ?? new Date()).getTime() / 1000);
      const headers = {
        'Content-Type': 'application/json',
        'User-Agent': 'SaffronTable-Webhooks/1.0',
        'X-Saffron-Event': d.event_type,
        'X-Saffron-Event-Id': d.event_id,
        'X-Saffron-Delivery': String(d.id),
        'X-Saffron-Timestamp': String(timestamp),
        'X-Saffron-Signature': signWebhook(d.secret, timestamp, body),
      };
      let statusCode: number | null = null;
      try {
        const res = await this.opts.send({ url: d.url, headers, body, timeoutMs: this.opts.timeoutMs });
        statusCode = res.status;
        if (res.status < 200 || res.status >= 300) throw new Error(`Receiver answered HTTP ${res.status}`);
        await this.recordSuccess(d, res.status);
      } catch (err) {
        const message = (err as Error).name === 'TimeoutError' ? 'Timed out' : (err as Error).message;
        this.opts.logger.warn({ deliveryId: d.id, attempt: d.attempts, err: message }, 'Webhook delivery failed');
        await this.recordFailure(d, statusCode, message).catch((dbErr) =>
          this.opts.logger.error({ deliveryId: d.id, err: dbErr }, 'Could not record webhook failure (lease will expire)'),
        );
      }
    }
    return batch.length;
  }

  start(): void {
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      this.running = this.processBatch().catch((err) => this.opts.logger.error({ err }, 'Webhook batch failed'));
      await this.running;
      if (!this.stopped) this.timer = setTimeout(tick, this.opts.pollMs);
    };
    this.timer = setTimeout(tick, this.opts.pollMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
}
