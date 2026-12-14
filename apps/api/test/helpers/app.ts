import request from 'supertest';
import type { Express } from 'express';
import pino from 'pino';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createPool } from '../../src/db/pool.js';
import { TEST_DATABASE_URL } from '../setup/test-db.js';
import { PASSWORD } from './fixtures.js';
import type { AppDeps } from '../../src/types.js';

export interface TestContext {
  app: Express;
  pool: ReturnType<typeof createPool>;
  /** Mutable clock so tests control "now" for business rules. */
  clock: { now: Date };
  /** The same dependencies the app uses (for calling workers and flows directly). */
  deps: AppDeps;
  close: () => Promise<void>;
}

export function makeTestApp(initialNow = new Date(), extra: Partial<AppDeps> = {}): TestContext {
  const config = loadConfig();
  const pool = createPool(TEST_DATABASE_URL, 20);
  const clock = { now: initialNow };
  const deps: AppDeps = { config, pool, logger: pino({ level: 'silent' }), now: () => clock.now, ...extra };
  const app = createApp(deps);
  return { app, pool, clock, deps, close: () => pool.end() };
}

export async function loginAs(app: Express, email: string, password = PASSWORD) {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.accessToken as string;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
