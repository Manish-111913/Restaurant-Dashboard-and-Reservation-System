/**
 * Explicit local demo reset (D10 rule 7): drops ALL data, re-applies migrations and the seed.
 * Never runs automatically. Requires --yes. Add --empty to start with no data at all (first-run setup).
 *   npm run db:reset -- --yes [--empty]
 *   docker compose run --rm app node apps/api/dist/scripts/reset.js --yes
 */
import pg from 'pg';
import { runMigrations } from '../db/migrate.js';
import { createPool } from '../db/pool.js';
import { seedDemoData } from '../seed/seed.js';
import { seedDemoExtras } from '../seed/extras.js';
import { seedDemoDineIn } from '../seed/dinein.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
if (!process.argv.includes('--yes')) {
  console.error('This deletes ALL data in the database. Re-run with --yes to confirm.');
  process.exit(1);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
await client.end();
await runMigrations(url, (m) => console.log(m));
if (process.argv.includes('--empty')) {
  console.log('Database is empty. Open the app and create the first admin at /setup (code in the server log).');
} else {
  const pool = createPool(url, 2);
  await seedDemoData(pool, { log: (m) => console.log(m) });
  await seedDemoExtras(pool, { log: (m) => console.log(m), webhookUrl: process.env.DEMO_WEBHOOK_URL || undefined });
  await seedDemoDineIn(pool, { log: (m) => console.log(m) });
  await pool.end();
  console.log('Demo data reset complete.');
}
