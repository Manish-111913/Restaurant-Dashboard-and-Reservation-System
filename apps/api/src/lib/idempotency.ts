import crypto from 'node:crypto';
import type pg from 'pg';
import type { Request } from 'express';
import { AppError, unprocessable } from './errors.js';

const KEY_RE = /^[A-Za-z0-9._:-]{8,200}$/;
const TTL_HOURS = 24;

export function readIdempotencyKey(req: Request, required: boolean): string | undefined {
  const k = req.header('Idempotency-Key');
  if (!k) {
    if (required) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header is required.');
    return undefined;
  }
  if (!KEY_RE.test(k)) throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8–200 safe characters.');
  return k;
}

/** Deterministic fingerprint of the normalized request (sorted keys), D4 idempotency rules. */
export function fingerprint(value: unknown): string {
  const canonical = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as object)
              .sort()
              .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
              .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
          )
        : v;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

export interface IdempotentResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}

/**
 * Runs `fn` at most once per (user, operation, key), inside the caller's transaction.
 *
 * The key row is inserted FIRST. A concurrent request with the same key blocks on the
 * primary key until the first transaction finishes, then replays its stored result.
 * If the transaction rolls back (validation error, conflict, DB failure), the key row
 * disappears with it, so the client can safely retry.
 */
export async function withIdempotency<T>(
  c: pg.PoolClient,
  opts: { userId: number; operation: string; key: string | undefined; requestFingerprint: string },
  fn: () => Promise<{ status: number; body: T }>,
): Promise<IdempotentResult<T>> {
  if (!opts.key) return { ...(await fn()), replayed: false };
  const id = [opts.userId, opts.operation, opts.key];
  // Expired keys are treated as new requests.
  await c.query(`DELETE FROM idempotency_keys WHERE user_id = $1 AND operation = $2 AND idempotency_key = $3 AND expires_at <= now()`, id);
  const inserted = await c.query(
    `INSERT INTO idempotency_keys (user_id, operation, idempotency_key, request_fingerprint, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))
     ON CONFLICT DO NOTHING`,
    [...id, opts.requestFingerprint, TTL_HOURS],
  );
  if (inserted.rowCount === 0) {
    const { rows } = await c.query<{ request_fingerprint: string; response_status: number; response_body: T }>(
      `SELECT request_fingerprint, response_status, response_body FROM idempotency_keys
        WHERE user_id = $1 AND operation = $2 AND idempotency_key = $3`,
      id,
    );
    const existing = rows[0];
    if (!existing) throw new AppError(409, 'IDEMPOTENCY_RETRY', 'Please retry the request.');
    if (existing.request_fingerprint !== opts.requestFingerprint) {
      throw unprocessable('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request.');
    }
    return { status: existing.response_status, body: existing.response_body, replayed: true };
  }
  const result = await fn();
  await c.query(
    `UPDATE idempotency_keys SET response_status = $4, response_body = $5
      WHERE user_id = $1 AND operation = $2 AND idempotency_key = $3`,
    [...id, result.status, JSON.stringify(result.body)],
  );
  return { ...result, replayed: false };
}
