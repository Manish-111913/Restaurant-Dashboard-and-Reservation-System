import { runMigrations } from '../db/migrate.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
try {
  const applied = await runMigrations(url, (m) => console.log(m));
  console.log(`Migrations complete (${applied.length} applied this run).`);
} catch (err) {
  console.error('Migration failed:', err);
  process.exit(1);
}
