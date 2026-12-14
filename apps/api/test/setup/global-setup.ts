import pg from 'pg';
import { runMigrations } from '../../src/db/migrate.js';
import { TEST_DATABASE_URL, assertTestDatabase } from './test-db.js';

/** Fresh schema once per test run: drop everything, then apply all migrations. */
export default async function setup() {
  assertTestDatabase(TEST_DATABASE_URL);
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  } finally {
    await client.end();
  }
  await runMigrations(TEST_DATABASE_URL);
}
