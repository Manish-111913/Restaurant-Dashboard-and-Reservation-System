import { pino } from 'pino';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { createApp } from './app.js';
import { OutboxWorker, createSmtpMailer } from './modules/notifications/outbox.js';
import { WebhookWorker, fetchSender } from './modules/webhooks/worker.js';
import { AutomationScheduler } from './modules/automation/scheduler.js';
import { announceSetup, setupRequired } from './auth/setup.js';

const config = loadConfig();
const logger = pino({ level: config.logLevel });
const pool = createPool(config.databaseUrl);
pool.on('error', (err) => logger.error({ err }, 'Idle database client error'));

// Readiness: don't serve until the database answers (D10 rule 5).
for (let attempt = 1; ; attempt++) {
  try {
    await pool.query('SELECT 1');
    break;
  } catch (err) {
    if (attempt >= 30) {
      logger.fatal({ err }, 'Database not reachable; exiting');
      process.exit(1);
    }
    logger.warn({ attempt }, 'Waiting for database…');
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const deps = { config, pool, logger, now: () => new Date() };
const app = createApp(deps);
const server = app.listen(config.port, () => logger.info({ port: config.port }, 'API listening'));

// First run: no admin yet. Print the one-time setup code so the operator can create the first admin.
if (await setupRequired(pool)) announceSetup(deps);

const worker = new OutboxWorker({
  pool,
  mailer: createSmtpMailer(config),
  logger: logger.child({ component: 'outbox' }),
  from: config.smtp.from,
  leaseMs: config.outbox.leaseMs,
  pollMs: config.outbox.pollMs,
});
if (config.outbox.enabled) worker.start();

const webhooks = new WebhookWorker({
  pool,
  send: fetchSender,
  logger: logger.child({ component: 'webhooks' }),
  leaseMs: config.outbox.leaseMs,
  pollMs: config.outbox.pollMs,
  timeoutMs: config.webhooks.timeoutMs,
});
if (config.webhooks.enabled) webhooks.start();

const scheduler = new AutomationScheduler({ ...deps, logger: logger.child({ component: 'automation' }) }, config.automation.tickMs);
if (config.automation.enabled) scheduler.start();
if (!config.ai.configured) logger.info('AI briefing disabled (no ANTHROPIC_API_KEY); the local forecast is always available');

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  server.close();
  // Finish in-flight batches/runs, claim nothing new.
  await Promise.all([worker.stop(), webhooks.stop(), scheduler.stop()]);
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
