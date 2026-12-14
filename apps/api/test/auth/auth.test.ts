import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { standardFixture } from '../helpers/fixtures.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());
let f: Awaited<ReturnType<typeof standardFixture>>;
beforeEach(async () => {
  f = await standardFixture(ctx.pool);
});

const refreshCookie = (res: request.Response) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('rr_refresh='));

describe('registration', () => {
  it('always creates a CUSTOMER and starts a session', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'New.Person@Example.test', password: 'secret-pass-1', fullName: 'New Person' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'new.person@example.test', role: 'CUSTOMER' });
    expect(res.body.accessToken).toBeTypeOf('string');
    const cookie = refreshCookie(res)!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/auth/i);
  });

  it('rejects unexpected fields such as role (privilege escalation attempt)', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'sneaky@example.test', password: 'secret-pass-1', fullName: 'Sneaky', role: 'ADMIN' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const { rowCount } = await ctx.pool.query(`SELECT 1 FROM users WHERE email = 'sneaky@example.test'`);
    expect(rowCount).toBe(0);
  });

  it('treats emails case-insensitively', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: f.alice.email.toUpperCase(), password: 'secret-pass-1', fullName: 'Alice Again' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });
});

describe('login and access tokens', () => {
  it('rejects a wrong password with a generic 401', async () => {
    const res = await request(ctx.app).post('/api/auth/login').send({ email: f.alice.email, password: 'wrong-password' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('returns the current user for a valid token and 401 otherwise', async () => {
    const token = await loginAs(ctx.app, f.alice.email.toUpperCase());
    const me = await request(ctx.app).get('/api/auth/me').set(bearer(token));
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ id: f.alice.id, role: 'CUSTOMER' });
    expect((await request(ctx.app).get('/api/auth/me')).status).toBe(401);
    expect((await request(ctx.app).get('/api/auth/me').set(bearer('garbage'))).status).toBe(401);
  });

  it('cuts off a deactivated account immediately, even with an unexpired token', async () => {
    const token = await loginAs(ctx.app, f.alice.email);
    await ctx.pool.query(`UPDATE users SET is_active = false, deactivated_at = now() WHERE id = $1`, [f.alice.id]);
    const res = await request(ctx.app).get('/api/auth/me').set(bearer(token));
    expect(res.status).toBe(401);
    const login = await request(ctx.app).post('/api/auth/login').send({ email: f.alice.email, password: 'Password@123' });
    expect(login.status).toBe(401);
  });

  it('returns 403 when a role is not allowed', async () => {
    const token = await loginAs(ctx.app, f.alice.email);
    const res = await request(ctx.app).get('/api/admin/settings').set(bearer(token));
    expect(res.status).toBe(403);
  });
});

describe('refresh sessions', () => {
  it('rotates the refresh token and detects reuse of an old one', async () => {
    const login = await request(ctx.app).post('/api/auth/login').send({ email: f.bob.email, password: 'Password@123' });
    const first = refreshCookie(login)!.split(';')[0]!;

    const r1 = await request(ctx.app).post('/api/auth/refresh').set('Cookie', first);
    expect(r1.status).toBe(200);
    expect(r1.body.accessToken).toBeTypeOf('string');
    const second = refreshCookie(r1)!.split(';')[0]!;
    expect(second).not.toBe(first);

    // Replaying the rotated-out token = possible theft: reject and revoke every session.
    const reuse = await request(ctx.app).post('/api/auth/refresh').set('Cookie', first);
    expect(reuse.status).toBe(401);
    const afterReuse = await request(ctx.app).post('/api/auth/refresh').set('Cookie', second);
    expect(afterReuse.status).toBe(401);
  });

  it('rejects refresh requests from a foreign origin (CSRF guard)', async () => {
    const login = await request(ctx.app).post('/api/auth/login').send({ email: f.bob.email, password: 'Password@123' });
    const cookie = refreshCookie(login)!.split(';')[0]!;
    const res = await request(ctx.app).post('/api/auth/refresh').set('Cookie', cookie).set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
  });

  it('logout revokes the session', async () => {
    const login = await request(ctx.app).post('/api/auth/login').send({ email: f.bob.email, password: 'Password@123' });
    const cookie = refreshCookie(login)!.split(';')[0]!;
    expect((await request(ctx.app).post('/api/auth/logout').set('Cookie', cookie)).status).toBe(204);
    expect((await request(ctx.app).post('/api/auth/refresh').set('Cookie', cookie)).status).toBe(401);
  });
});
