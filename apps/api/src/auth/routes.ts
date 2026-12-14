import { Router, type CookieOptions, type Request, type Response } from 'express';
import argon2 from 'argon2';
import { rateLimit } from 'express-rate-limit';
import { loginSchema, registerSchema, setupSchema, type Role } from '@rr/shared';
import type { AppDeps } from '../types.js';
import { withTransaction } from '../db/tx.js';
import { AppError, unauthorized } from '../lib/errors.js';
import { authenticate, currentUser } from './middleware.js';
import { setupCodeMatches, setupCompleted } from './setup.js';
import {
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
  createRefreshSession,
  hashRefreshToken,
  revokeAllSessions,
  signAccessToken,
} from './tokens.js';

const ARGON_OPTIONS = { type: argon2.argon2id } as const;
// Verified when the email is unknown, so response time doesn't reveal which emails exist.
const dummyHash = argon2.hash('timing-equaliser-password', ARGON_OPTIONS);

interface UserRow {
  id: number;
  email: string;
  full_name: string;
  role: Role;
  is_active: boolean;
  password_hash: string;
}
const publicUser = (u: Pick<UserRow, 'id' | 'email' | 'full_name' | 'role'>) => ({
  id: u.id,
  email: u.email,
  fullName: u.full_name,
  role: u.role,
});

export function authRoutes(deps: AppDeps): Router {
  const { config, pool, now } = deps;
  const router = Router();

  const limiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: config.authRateLimitMax,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait and try again.' } }),
  });

  const cookieOptions = (expires?: Date): CookieOptions => ({
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
    ...(expires ? { expires } : {}),
  });

  /** CSRF guard for cookie-authenticated endpoints: browsers always send Origin on POST. */
  const checkOrigin = (req: Request) => {
    const origin = req.headers.origin;
    if (origin && !config.appOrigins.includes(origin)) {
      throw new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed');
    }
  };

  const startSession = async (res: Response, user: Pick<UserRow, 'id' | 'role'>) => {
    const session = await createRefreshSession(pool, config, user.id, now());
    res.cookie(REFRESH_COOKIE, session.token, cookieOptions(session.expiresAt));
    return signAccessToken(config, user);
  };

  /**
   * First-run setup: creates the first admin. Accepted only while no admin exists and only with the
   * server's setup code (printed in the server log, or SETUP_CODE). An advisory lock makes concurrent
   * attempts safe: exactly one can create the first admin.
   */
  router.post('/setup', limiter, async (req, res) => {
    checkOrigin(req);
    const input = setupSchema.parse(req.body);
    if (!setupCodeMatches(config.setupCode, input.setupCode)) {
      throw new AppError(403, 'INVALID_SETUP_CODE', 'The setup code is not correct. Find it in the server log.');
    }
    const passwordHash = await argon2.hash(input.password, ARGON_OPTIONS);
    const user = await withTransaction(pool, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('first-admin-setup'))`);
      const existing = await c.query(`SELECT 1 FROM users WHERE role = 'ADMIN' LIMIT 1`);
      if (existing.rows.length) return null;
      const { rows } = await c.query<UserRow>(
        `INSERT INTO users (email, full_name, password_hash, role)
         VALUES ($1, $2, $3, 'ADMIN') RETURNING id, email, full_name, role`,
        [input.email, input.fullName, passwordHash],
      );
      return rows[0]!;
    });
    if (!user) throw new AppError(409, 'SETUP_COMPLETE', 'Setup is already complete. Sign in instead.');
    setupCompleted();
    deps.logger.info({ userId: user.id }, 'First admin created via setup');
    const accessToken = await startSession(res, user);
    res.status(201).json({ accessToken, user: publicUser(user) });
  });

  router.post('/register', limiter, async (req, res) => {
    const input = registerSchema.parse(req.body);
    const passwordHash = await argon2.hash(input.password, ARGON_OPTIONS);
    // Role is fixed server-side; the strict schema already rejected any client-sent role (D7 rule 9).
    const { rows } = await pool.query<UserRow>(
      `INSERT INTO users (email, full_name, phone, password_hash, role)
       VALUES ($1, $2, $3, $4, 'CUSTOMER') RETURNING id, email, full_name, role`,
      [input.email, input.fullName, input.phone ?? null, passwordHash],
    );
    const user = rows[0]!;
    const accessToken = await startSession(res, user);
    res.status(201).json({ accessToken, user: publicUser(user) });
  });

  router.post('/login', limiter, async (req, res) => {
    const input = loginSchema.parse(req.body);
    const { rows } = await pool.query<UserRow>(
      `SELECT id, email, full_name, role, is_active, password_hash FROM users WHERE lower(email) = $1`,
      [input.email],
    );
    const user = rows[0];
    const valid = await argon2.verify(user?.password_hash ?? (await dummyHash), input.password);
    if (!user || !valid) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    if (!user.is_active) throw new AppError(401, 'ACCOUNT_DISABLED', 'This account has been deactivated');
    const accessToken = await startSession(res, user);
    res.json({ accessToken, user: publicUser(user) });
  });

  router.post('/refresh', limiter, async (req, res) => {
    checkOrigin(req);
    const token: unknown = req.cookies?.[REFRESH_COOKIE];
    if (typeof token !== 'string' || !token) throw unauthorized('No session');
    const result = await withTransaction(pool, async (c) => {
      const { rows } = await c.query<{
        id: string;
        user_id: number;
        expires_at: Date;
        revoked_at: Date | null;
        role: Role;
        is_active: boolean;
      }>(
        `SELECT s.id, s.user_id, s.expires_at, s.revoked_at, u.role, u.is_active
           FROM refresh_sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1 FOR UPDATE OF s`,
        [hashRefreshToken(config, token)],
      );
      const s = rows[0];
      if (!s) return { error: 'No session' } as const;
      if (s.revoked_at) {
        // A rotated-out token was replayed: treat as theft and revoke every session.
        await revokeAllSessions(c, s.user_id);
        return { error: 'Session revoked' } as const;
      }
      if (s.expires_at <= now() || !s.is_active) return { error: 'Session expired' } as const;
      const next = await createRefreshSession(c, config, s.user_id, now());
      await c.query(`UPDATE refresh_sessions SET revoked_at = now(), replaced_by = $2 WHERE id = $1`, [s.id, next.id]);
      return { next, user: { id: s.user_id, role: s.role } } as const;
    });
    if ('error' in result) {
      res.clearCookie(REFRESH_COOKIE, cookieOptions());
      throw unauthorized(result.error);
    }
    res.cookie(REFRESH_COOKIE, result.next.token, cookieOptions(result.next.expiresAt));
    res.json({ accessToken: signAccessToken(config, result.user) });
  });

  router.post('/logout', async (req, res) => {
    checkOrigin(req);
    const token: unknown = req.cookies?.[REFRESH_COOKIE];
    if (typeof token === 'string' && token) {
      await pool.query(`UPDATE refresh_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [
        hashRefreshToken(config, token),
      ]);
    }
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
    res.status(204).end();
  });

  router.get('/me', authenticate(deps), (req, res) => {
    res.json({ user: currentUser(req) });
  });

  return router;
}
