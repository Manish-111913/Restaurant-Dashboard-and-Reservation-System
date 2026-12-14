import crypto from 'node:crypto';
import { z } from 'zod';
import { DateTime, IANAZone } from 'luxon';

/**
 * Server configuration, validated once at startup (D8 rule 6).
 * Invalid configuration stops the process instead of failing later at runtime.
 */
const DEMO_SECRET_MARKER = 'change-me';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8080),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  REFRESH_TOKEN_PEPPER: z.string().min(32, 'REFRESH_TOKEN_PEPPER must be at least 32 characters'),
  ALLOW_INSECURE_DEMO_SECRETS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(15 * 60),
  REFRESH_SESSION_TTL_DAYS: z.coerce.number().int().positive().default(7),
  APP_ORIGIN: z.string().default('http://localhost:5173'),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  RESTAURANT_TIMEZONE: z.string().default('Asia/Kolkata'),
  RESTAURANT_CURRENCY: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('INR'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_FROM: z.string().default('Saffron Table <reservations@saffron-table.test>'),
  SMTP_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  // Optional, for a real provider: implicit TLS (port 465) and authentication.
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  OUTBOX_WORKER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(2000),
  OUTBOX_LEASE_MS: z.coerce.number().int().positive().default(60_000),
  WEBHOOK_WORKER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  AUTOMATION_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  AUTOMATION_TICK_MS: z.coerce.number().int().min(5000).default(60_000),
  // Optional AI briefing. Without a credential the forecast still works fully (local model).
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_AUTH_TOKEN: z.string().optional(),
  AI_MODEL: z.string().default('claude-opus-5-5'),
  // First-run setup code for creating the first admin. If unset, a random one is generated per process and logged.
  SETUP_CODE: z.string().trim().optional(),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  WEB_DIST_DIR: z.string().optional(),
});

export type AppConfig = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const c = parsed.data;
  if (!IANAZone.isValidZone(c.RESTAURANT_TIMEZONE)) {
    throw new Error(`Invalid configuration: RESTAURANT_TIMEZONE "${c.RESTAURANT_TIMEZONE}" is not an IANA zone`);
  }
  if (c.SMTP_TIMEOUT_MS >= c.OUTBOX_LEASE_MS) {
    throw new Error('Invalid configuration: SMTP_TIMEOUT_MS must be shorter than OUTBOX_LEASE_MS (D13 rule 4)');
  }
  if (c.WEBHOOK_TIMEOUT_MS >= c.OUTBOX_LEASE_MS) {
    throw new Error('Invalid configuration: WEBHOOK_TIMEOUT_MS must be shorter than OUTBOX_LEASE_MS');
  }
  if (c.SETUP_CODE && c.SETUP_CODE.length < 8) {
    throw new Error('Invalid configuration: SETUP_CODE must be at least 8 characters (or leave it empty to generate one)');
  }
  const usesDemoSecrets = [c.JWT_ACCESS_SECRET, c.REFRESH_TOKEN_PEPPER].some((s) => s.includes(DEMO_SECRET_MARKER));
  if (c.NODE_ENV === 'production' && usesDemoSecrets && !c.ALLOW_INSECURE_DEMO_SECRETS) {
    throw new Error('Invalid configuration: demo secrets are not allowed in production (set real secrets)');
  }
  // Sanity check that the zone actually resolves.
  DateTime.now().setZone(c.RESTAURANT_TIMEZONE);
  return {
    env: c.NODE_ENV,
    port: c.PORT,
    databaseUrl: c.DATABASE_URL,
    jwtAccessSecret: c.JWT_ACCESS_SECRET,
    refreshTokenPepper: c.REFRESH_TOKEN_PEPPER,
    accessTokenTtlSeconds: c.ACCESS_TOKEN_TTL_SECONDS,
    refreshSessionTtlDays: c.REFRESH_SESSION_TTL_DAYS,
    appOrigins: c.APP_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    cookieSecure: c.COOKIE_SECURE,
    timezone: c.RESTAURANT_TIMEZONE,
    currency: c.RESTAURANT_CURRENCY,
    smtp: {
      host: c.SMTP_HOST,
      port: c.SMTP_PORT,
      from: c.SMTP_FROM,
      timeoutMs: c.SMTP_TIMEOUT_MS,
      secure: c.SMTP_SECURE,
      auth: c.SMTP_USER ? { user: c.SMTP_USER, pass: c.SMTP_PASS ?? '' } : undefined,
    },
    outbox: { enabled: c.OUTBOX_WORKER_ENABLED, pollMs: c.OUTBOX_POLL_MS, leaseMs: c.OUTBOX_LEASE_MS },
    webhooks: { enabled: c.WEBHOOK_WORKER_ENABLED, timeoutMs: c.WEBHOOK_TIMEOUT_MS },
    automation: { enabled: c.AUTOMATION_ENABLED, tickMs: c.AUTOMATION_TICK_MS },
    ai: { configured: Boolean(c.ANTHROPIC_API_KEY || c.ANTHROPIC_AUTH_TOKEN), model: c.AI_MODEL },
    authRateLimitMax: c.AUTH_RATE_LIMIT_MAX,
    setupCode: c.SETUP_CODE || generateSetupCode(),
    logLevel: c.LOG_LEVEL,
    webDistDir: c.WEB_DIST_DIR,
  };
}

/** e.g. "7F3A-91C2-D04E": 48 random bits, easy to read from a log line and type. */
function generateSetupCode(): string {
  return (crypto.randomBytes(6).toString('hex').toUpperCase().match(/.{4}/g) ?? []).join('-');
}
