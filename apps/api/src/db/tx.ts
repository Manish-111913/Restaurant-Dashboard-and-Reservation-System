import type pg from 'pg';
import { isRetryablePgError } from '../lib/errors.js';

export interface TxOptions {
  /** Extra attempts after the first for deadlock / serialization failures (D13 rule 12). */
  retries?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `fn` in a transaction. Any error rolls back everything (D13 rule 10).
 * Deadlocks and serialization failures retry the WHOLE transaction, up to 3 times,
 * with bounded random jitter.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
  { retries = 3 }: TxOptions = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    let released = false;
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Connection is broken: discard it instead of returning it to the pool.
        client.release(true);
        released = true;
      }
      if (isRetryablePgError(err) && attempt < retries) {
        await sleep(10 + Math.floor(Math.random() * 40 * (attempt + 1)));
        continue;
      }
      throw err;
    } finally {
      if (!released) client.release();
    }
  }
}
