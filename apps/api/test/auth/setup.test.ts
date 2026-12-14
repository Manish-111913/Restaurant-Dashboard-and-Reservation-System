import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bearer, makeTestApp } from '../helpers/app.js';
import { createUser, resetDb } from '../helpers/fixtures.js';

const ctx = makeTestApp();
afterAll(() => ctx.close());
beforeEach(() => resetDb(ctx.pool)); // empty database: no users at all

const code = () => ctx.deps.config.setupCode;
const admin = (over: Record<string, unknown> = {}) => ({
  setupCode: code(),
  email: 'Owner@Saffron.test',
  password: 'owner-pass-123',
  fullName: 'Restaurant Owner',
  ...over,
});

describe('first-run setup', () => {
  it('reports that setup is required while no admin exists, and no demo accounts', async () => {
    const res = await request(ctx.app).get('/api/config');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ setupRequired: true, demoAccounts: false });
  });

  it('creates the first admin with the setup code and signs them in', async () => {
    const res = await request(ctx.app).post('/api/auth/setup').send(admin());
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'owner@saffron.test', role: 'ADMIN', fullName: 'Restaurant Owner' });
    // The returned session works on an admin-only endpoint.
    const staff = await request(ctx.app).get('/api/admin/staff').set(bearer(res.body.accessToken));
    expect(staff.status).toBe(200);
    expect((await request(ctx.app).get('/api/config')).body.setupRequired).toBe(false);
    // And the account can sign in normally.
    const login = await request(ctx.app).post('/api/auth/login').send({ email: 'owner@saffron.test', password: 'owner-pass-123' });
    expect(login.status).toBe(200);
  });

  it('accepts the code in any case and with or without dashes', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/setup')
      .send(admin({ setupCode: ` ${code().replace(/-/g, '').toLowerCase()} ` }));
    expect(res.status).toBe(201);
  });

  it('rejects a wrong setup code and creates nothing', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/setup')
      .send(admin({ setupCode: 'AAAA-BBBB-CCCC' }));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('INVALID_SETUP_CODE');
    const { rowCount } = await ctx.pool.query(`SELECT 1 FROM users`);
    expect(rowCount).toBe(0);
  });

  it('is closed once an admin exists, even with the right code', async () => {
    await createUser(ctx.pool, 'ADMIN');
    const res = await request(ctx.app).post('/api/auth/setup').send(admin());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SETUP_COMPLETE');
    const { rows } = await ctx.pool.query(`SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN'`);
    expect(rows[0].n).toBe(1);
  });

  it('lets exactly one of several simultaneous attempts create the first admin', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        request(ctx.app)
          .post('/api/auth/setup')
          .send(admin({ email: `owner${i}@saffron.test` })),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
    const { rows } = await ctx.pool.query(`SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN'`);
    expect(rows[0].n).toBe(1);
  });

  it('rejects unexpected fields such as role, and weak passwords', async () => {
    expect(
      (
        await request(ctx.app)
          .post('/api/auth/setup')
          .send(admin({ role: 'ADMIN' }))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(ctx.app)
          .post('/api/auth/setup')
          .send(admin({ password: 'short' }))
      ).status,
    ).toBe(400);
  });

  it('still never lets public registration create an admin', async () => {
    const res = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'guest@example.test', password: 'guest-pass-123', fullName: 'Guest', role: 'ADMIN' });
    expect(res.status).toBe(400);
    expect((await request(ctx.app).get('/api/config')).body.setupRequired).toBe(true);
  });
});

describe('a brand-new restaurant (no tables, staff, bookings or bills)', () => {
  it('serves every screen without errors', async () => {
    const res = await request(ctx.app).post('/api/auth/setup').send(admin());
    const auth = bearer(res.body.accessToken);
    const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 86_400_000));
    const paths = [
      '/api/admin/reports/monthly?year=2026&month=11',
      '/api/admin/forecast',
      '/api/admin/automations',
      '/api/admin/webhooks',
      '/api/admin/webhook-deliveries',
      '/api/admin/tables',
      '/api/admin/staff',
      '/api/admin/outbox',
      '/api/admin/settings',
      '/api/floor',
      '/api/bills?year=2026&month=11',
      '/api/reservations',
      '/api/notifications',
    ];
    for (const p of paths) {
      const r = await request(ctx.app).get(p).set(auth);
      expect(r.status, `${p}: ${JSON.stringify(r.body)}`).toBe(200);
    }
    const forecast = (await request(ctx.app).get('/api/admin/forecast').set(auth)).body.forecast;
    expect(forecast.totals.expectedParties).toBe(0);
    // A customer can register and sees no bookable slots yet (no tables).
    const cust = await request(ctx.app)
      .post('/api/auth/register')
      .send({ email: 'first@example.test', password: 'guest-pass-123', fullName: 'First Guest' });
    const day = await request(ctx.app).get(`/api/availability/day?date=${tomorrow}&partySize=2`).set(bearer(cust.body.accessToken));
    expect(day.status, JSON.stringify(day.body)).toBeLessThan(500);
    // Each automation runs cleanly on empty data.
    for (const key of ['GUEST_REMINDER', 'DAILY_DIGEST', 'HIGH_LOAD_ALERT', 'UNPAID_BILL_ALERT']) {
      const run = await request(ctx.app).post(`/api/admin/automations/${key}/run`).set(auth);
      expect(run.body.run.status, `${key}: ${JSON.stringify(run.body)}`).not.toBe('FAILED');
    }
  });
});
