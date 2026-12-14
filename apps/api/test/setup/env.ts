import { TEST_DATABASE_URL, assertTestDatabase } from './test-db.js';

assertTestDatabase(TEST_DATABASE_URL);
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-0123456789-0123456789';
process.env.REFRESH_TOKEN_PEPPER ??= 'test-refresh-pepper-0123456789-0123456789';
process.env.OUTBOX_WORKER_ENABLED = 'false';
process.env.AUTH_RATE_LIMIT_MAX = '10000';
process.env.LOG_LEVEL = 'silent';
process.env.APP_ORIGIN = 'http://localhost:5173';
process.env.WEBHOOK_WORKER_ENABLED = 'false';
process.env.AUTOMATION_ENABLED = 'false';
// Tests never call a real AI provider; a fake briefing generator is injected where needed.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
