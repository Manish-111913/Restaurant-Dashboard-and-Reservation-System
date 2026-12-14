import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

const here = path.dirname(fileURLToPath(import.meta.url));
/** <repo>/db/migrations — same relative depth from src/db and dist/db. */
export const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR ?? path.resolve(here, '../../../../db/migrations');

export async function runMigrations(databaseUrl: string, log: (msg: string) => void = () => {}) {
  return runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    log,
    // Each migration file runs in its own transaction; a failure leaves the schema unchanged.
    singleTransaction: true,
  });
}
