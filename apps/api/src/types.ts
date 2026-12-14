import type pg from 'pg';
import type { Logger } from 'pino';
import type { Role } from '@rr/shared';
import type { AppConfig } from './config.js';

export interface AuthUser {
  id: number;
  email: string;
  fullName: string;
  role: Role;
}

export interface AppDeps {
  config: AppConfig;
  pool: pg.Pool;
  logger: Logger;
  /** Server-controlled current time (D8 rule 8). Injectable for tests. */
  now: () => Date;
  /** Optional AI briefing generator; tests inject a fake. Defaults to Claude when configured. */
  briefing?: (input: import('./modules/insights/briefing.js').BriefingInput) => Promise<string>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}
