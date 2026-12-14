import { createPool } from '../db/pool.js';
import { seedDemoData } from './seed.js';
import { seedDemoExtras } from './extras.js';
import { seedDemoDineIn } from './dinein.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
if (process.env.SEED_DEMO === 'false') {
  console.log('Demo data not loaded (SEED_DEMO=false). Open the app and create the first admin at /setup.');
  process.exit(0);
}
const pool = createPool(url, 2);
try {
  await seedDemoData(pool, { log: (m) => console.log(m) });
  await seedDemoExtras(pool, { log: (m) => console.log(m), webhookUrl: process.env.DEMO_WEBHOOK_URL || undefined });
  await seedDemoDineIn(pool, { log: (m) => console.log(m) });
} catch (err) {
  console.error('Seeding failed:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
