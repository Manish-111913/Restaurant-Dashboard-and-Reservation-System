import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end smoke tests and README screenshots.
 * Runs against an already running app: `E2E_BASE_URL=http://localhost:8080` for Docker Compose,
 * default is the Vite dev server. The database must be seeded (`npm run db:seed`).
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    viewport: { width: 1366, height: 860 },
    timezoneId: 'America/New_York', // deliberately not IST: the UI must still show restaurant time
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } }],
});
