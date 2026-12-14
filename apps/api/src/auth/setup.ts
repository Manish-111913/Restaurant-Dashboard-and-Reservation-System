import crypto from 'node:crypto';
import type { Queryable } from '../db/pool.js';
import type { AppDeps } from '../types.js';

/** True while no admin account exists (active or not): the app then offers first-run setup. */
export async function setupRequired(db: Queryable): Promise<boolean> {
  const { rows } = await db.query(`SELECT 1 FROM users WHERE role = 'ADMIN' LIMIT 1`);
  return rows.length === 0;
}

/** True when the demo seed has been loaded. */
export async function demoAccountsLoaded(db: Queryable): Promise<boolean> {
  const { rows } = await db.query(`SELECT 1 FROM seed_runs WHERE name = 'demo-v1'`);
  return rows.length > 0;
}

const normalise = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();

/** Constant-time comparison that ignores case, spaces and dashes. */
export function setupCodeMatches(expected: string, given: string): boolean {
  const a = crypto.createHash('sha256').update(normalise(expected)).digest();
  const b = crypto.createHash('sha256').update(normalise(given)).digest();
  return crypto.timingSafeEqual(a, b);
}

let announced = false;
/**
 * Prints the setup code once per process, the first time the server sees that no admin exists
 * (at startup, or later if the database was emptied while the app was running).
 */
export function announceSetup(deps: Pick<AppDeps, 'logger' | 'config'>): void {
  if (announced) return;
  announced = true;
  deps.logger.warn(
    `FIRST-RUN SETUP: no admin account exists. Open /setup in the app and enter the setup code: ${deps.config.setupCode}` +
      (process.env.SETUP_CODE ? ' (from SETUP_CODE)' : ' (generated for this process; set SETUP_CODE to fix it)'),
  );
}

/** Called when the first admin is created, so a later wipe announces the code again. */
export function setupCompleted(): void {
  announced = false;
}
