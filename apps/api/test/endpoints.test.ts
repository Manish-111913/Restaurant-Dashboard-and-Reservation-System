import request from 'supertest';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { bearer, loginAs, makeTestApp } from './helpers/app.js';
import { createUser, resetDb } from './helpers/fixtures.js';

const ctx = makeTestApp();
const api = request(ctx.app);
afterAll(() => ctx.close());
beforeEach(async () => resetDb(ctx.pool));

it('reports both server liveness and database readiness', async () => {
  await api.get('/api/health/live').expect(200, { status: 'ok' });
  await api.get('/api/health/ready').expect(200, { status: 'ready' });
});

it('allows a reactivated waiter to log in again', async () => {
  const admin = await createUser(ctx.pool, 'ADMIN');
  const waiter = await createUser(ctx.pool, 'WAITER');
  const auth = bearer(await loginAs(ctx.app, admin.email));
  const path = `/api/admin/staff/${waiter.id}`;
  await api.post(path + '/deactivate').set(auth).expect(200);
  await api.post(path + '/activate').set(auth).expect(200);
  await loginAs(ctx.app, waiter.email);
});

it('marks all notifications read only for the signed-in customer', async () => {
  const alice = await createUser(ctx.pool, 'CUSTOMER');
  const bob = await createUser(ctx.pool, 'CUSTOMER');
  await ctx.pool.query(
    `INSERT INTO notifications (user_id, event_type, title, body)
     SELECT id, 'RESERVATION_REMINDER', 'Reminder', 'Today' FROM unnest($1::bigint[]) AS ids(id)`,
    [[alice.id, alice.id, bob.id]],
  );
  const auth = bearer(await loginAs(ctx.app, alice.email));
  await api.post('/api/notifications/read-all').set(auth).expect(200);
  expect((await api.get('/api/notifications').set(auth)).body.unreadCount).toBe(0);
  expect((await api.get('/api/notifications').set(bearer(await loginAs(ctx.app, bob.email)))).body.unreadCount).toBe(1);
});

it('replaces the stored webhook secret when an admin rotates it', async () => {
  const admin = await createUser(ctx.pool, 'ADMIN');
  const auth = bearer(await loginAs(ctx.app, admin.email));
  const { body } = await api
    .post('/api/admin/webhooks')
    .set(auth)
    .send({ name: 'CRM', url: 'http://receiver.test/hook', events: ['reservation.confirmed'] })
    .expect(201);
  const rotated = await api.post(`/api/admin/webhooks/${body.endpoint.id}/rotate-secret`).set(auth).expect(200);
  expect(rotated.body.secret).not.toBe(body.secret);
  const stored = await ctx.pool.query('SELECT secret FROM webhook_endpoints WHERE id = $1', [body.endpoint.id]);
  expect(stored.rows[0].secret).toBe(rotated.body.secret);
});
