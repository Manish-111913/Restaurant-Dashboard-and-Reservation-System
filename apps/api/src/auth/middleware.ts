import type { RequestHandler } from 'express';
import type { Role } from '@rr/shared';
import type { AppDeps, AuthUser } from '../types.js';
import { forbidden, unauthorized } from '../lib/errors.js';
import { verifyAccessToken } from './tokens.js';

/**
 * Verifies the bearer token, then reloads the user from the database on EVERY request,
 * so a deactivated account loses access immediately and the role always comes from
 * the database, never from the token (D7 rule 16).
 */
export function authenticate({ config, pool }: AppDeps): RequestHandler {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    const { userId } = verifyAccessToken(config, header.slice(7));
    const { rows } = await pool.query<{ id: number; email: string; full_name: string; role: Role; is_active: boolean }>(
      `SELECT id, email, full_name, role, is_active FROM users WHERE id = $1`,
      [userId],
    );
    const u = rows[0];
    if (!u || !u.is_active) throw unauthorized('Account is not active');
    req.user = { id: u.id, email: u.email, fullName: u.full_name, role: u.role };
    next();
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw unauthorized();
    if (!roles.includes(req.user.role)) throw forbidden();
    next();
  };
}

export const currentUser = (req: { user?: AuthUser }): AuthUser => {
  if (!req.user) throw unauthorized();
  return req.user;
};
