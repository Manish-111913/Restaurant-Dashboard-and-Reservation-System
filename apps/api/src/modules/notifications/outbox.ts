import crypto from 'node:crypto';
import type pg from 'pg';
import type { Logger } from 'pino';
import nodemailer from 'nodemailer';
import type { AppConfig } from '../../config.js';

/**
 * Transactional outbox worker (D13).
 * - Claims due rows with FOR UPDATE SKIP LOCKED + a unique claim token + an expiring lease.
 * - The SMTP timeout is shorter than the lease (validated in config).
 * - A worker only updates rows it still owns (claim token match), so a slow/crashed
 *   worker can never overwrite the outcome recorded by the worker that recovered the row.
 * - Five total attempts: immediate, then +30s, +1m, +2m, +4m; then FAILED.
 * - Delivery is at-least-once; the Message-ID is stable per outbox row.
 */
export const MAX_ATTEMPTS = 5;
export const RETRY_DELAYS_SECONDS = [30, 60, 120, 240] as const;

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  messageId: string;
}

export interface Mailer {
  send(msg: OutgoingEmail): Promise<void>;
}

export function createSmtpMailer(config: AppConfig): Mailer {
  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.auth,
    connectionTimeout: config.smtp.timeoutMs,
    greetingTimeout: config.smtp.timeoutMs,
    socketTimeout: config.smtp.timeoutMs,
  });
  return {
    async send(msg) {
      await transport.sendMail(msg);
    },
  };
}

export interface ClaimedEmail {
  id: number;
  recipient: string;
  subject: string;
  body_text: string;
  body_html: string | null;
  attempts: number;
  lifetime_attempts: number;
  claim_token: string;
  last_attempt_at: Date;
}

export const messageIdFor = (id: number) => `<outbox-${id}@saffron-table.test>`;

export class OutboxWorker {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = true;

  constructor(
    private readonly opts: {
      pool: pg.Pool;
      mailer: Mailer;
      logger: Logger;
      from: string;
      leaseMs: number;
      pollMs: number;
      batchSize?: number;
    },
  ) {}

  async claimBatch(): Promise<ClaimedEmail[]> {
    const token = crypto.randomUUID();
    const { rows } = await this.opts.pool.query<ClaimedEmail>(
      `WITH due AS (
         SELECT id FROM email_outbox
          WHERE status = 'PENDING' AND next_attempt_at <= now()
            AND (lease_expires_at IS NULL OR lease_expires_at < now())
          ORDER BY next_attempt_at, id
          LIMIT $1
          FOR UPDATE SKIP LOCKED)
       UPDATE email_outbox o
          SET claim_token = $2,
              lease_expires_at = now() + make_interval(secs => $3::double precision / 1000),
              attempts = o.attempts + 1,
              lifetime_attempts = o.lifetime_attempts + 1,
              last_attempt_at = now()
         FROM due WHERE o.id = due.id
       RETURNING o.id, o.recipient, o.subject, o.body_text, o.body_html, o.attempts, o.lifetime_attempts,
                 o.claim_token, o.last_attempt_at`,
      [this.opts.batchSize ?? 10, token, this.opts.leaseMs],
    );
    return rows;
  }

  async recordSuccess(e: ClaimedEmail): Promise<boolean> {
    const { rowCount } = await this.opts.pool.query(
      `UPDATE email_outbox SET status = 'SENT', sent_at = now(), claim_token = NULL, lease_expires_at = NULL, last_error = NULL
        WHERE id = $1 AND claim_token = $2`,
      [e.id, e.claim_token],
    );
    await this.logAttempt(e, true, null);
    return rowCount === 1;
  }

  async recordFailure(e: ClaimedEmail, err: unknown): Promise<boolean> {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    const { rowCount } = await this.opts.pool.query(
      `UPDATE email_outbox
          SET status = CASE WHEN attempts >= $3 THEN 'FAILED'::outbox_status ELSE 'PENDING'::outbox_status END,
              next_attempt_at = now() + make_interval(secs => (ARRAY[${RETRY_DELAYS_SECONDS.join(',')}])[least(attempts, 4)]),
              claim_token = NULL, lease_expires_at = NULL, last_error = $4
        WHERE id = $1 AND claim_token = $2`,
      [e.id, e.claim_token, MAX_ATTEMPTS, message],
    );
    await this.logAttempt(e, false, message);
    return rowCount === 1;
  }

  private async logAttempt(e: ClaimedEmail, succeeded: boolean, error: string | null) {
    await this.opts.pool.query(
      `INSERT INTO email_delivery_attempts (outbox_id, attempt_no, started_at, succeeded, error) VALUES ($1, $2, $3, $4, $5)`,
      [e.id, e.lifetime_attempts, e.last_attempt_at, succeeded, error],
    );
  }

  /** Claims and delivers one batch. Returns the number of rows processed. */
  async processBatch(): Promise<number> {
    const batch = await this.claimBatch();
    for (const e of batch) {
      try {
        await this.opts.mailer.send({
          from: this.opts.from,
          to: e.recipient,
          subject: e.subject,
          text: e.body_text,
          ...(e.body_html ? { html: e.body_html } : {}),
          messageId: messageIdFor(e.id),
        });
        const owned = await this.recordSuccess(e);
        if (!owned) this.opts.logger.warn({ outboxId: e.id }, 'Outbox claim lost before success was recorded');
      } catch (err) {
        this.opts.logger.warn({ outboxId: e.id, attempt: e.attempts, err: (err as Error).message }, 'Email delivery failed');
        await this.recordFailure(e, err).catch((dbErr) =>
          this.opts.logger.error({ outboxId: e.id, err: dbErr }, 'Could not record email failure (lease will expire)'),
        );
      }
    }
    return batch.length;
  }

  start(): void {
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      this.running = this.processBatch().catch((err) => this.opts.logger.error({ err }, 'Outbox batch failed'));
      await this.running;
      if (!this.stopped) this.timer = setTimeout(tick, this.opts.pollMs);
    };
    this.timer = setTimeout(tick, this.opts.pollMs);
  }

  /** Graceful stop: no new claims; waits for the in-flight batch to finish (D13 rule 9). */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
}
