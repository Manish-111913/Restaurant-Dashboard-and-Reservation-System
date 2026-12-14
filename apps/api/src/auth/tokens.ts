import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type pg from 'pg';
import type { Role } from '@rr/shared';
import type { AppConfig } from '../config.js';
import { unauthorized } from '../lib/errors.js';

export const REFRESH_COOKIE = 'rr_refresh';
export const REFRESH_COOKIE_PATH = '/api/auth';

export function signAccessToken(config: AppConfig, user: { id: number; role: Role }): string {
  return jwt.sign({ role: user.role }, config.jwtAccessSecret, {
    subject: String(user.id),
    expiresIn: config.accessTokenTtlSeconds,
    algorithm: 'HS256',
  });
}

export function verifyAccessToken(config: AppConfig, token: string): { userId: number } {
  try {
    const payload = jwt.verify(token, config.jwtAccessSecret, { algorithms: ['HS256'] });
    const userId = Number(typeof payload === 'object' ? payload.sub : NaN);
    if (!Number.isInteger(userId) || userId <= 0) throw new Error('bad subject');
    return { userId };
  } catch {
    throw unauthorized('Invalid or expired access token');
  }
}

/** Refresh tokens are random; only an HMAC (with a server pepper) is stored. */
export const hashRefreshToken = (config: AppConfig, token: string) =>
  crypto.createHmac('sha256', config.refreshTokenPepper).update(token).digest('hex');

export async function createRefreshSession(
  db: pg.PoolClient | pg.Pool,
  config: AppConfig,
  userId: number,
  now: Date,
): Promise<{ id: string; token: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + config.refreshSessionTtlDays * 86_400_000);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO refresh_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING id`,
    [userId, hashRefreshToken(config, token), expiresAt],
  );
  return { id: rows[0]!.id, token, expiresAt };
}

export async function revokeAllSessions(db: pg.PoolClient | pg.Pool, userId: number) {
  await db.query(`UPDATE refresh_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
}
