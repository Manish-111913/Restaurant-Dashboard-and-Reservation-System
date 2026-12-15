import request from 'supertest';
import { DateTime } from 'luxon';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bearer, loginAs, makeTestApp } from '../helpers/app.js';
import { createUser, insertReservation, local, standardFixture, TZ } from '../helpers/fixtures.js';
import { levelFor, turnsFor } from '../../src/modules/insights/forecast.js';
import { runFlow } from '../../src/modules/automation/flows.js';
import { capture, planFor } from '../../src/modules/insights/plan.js';
import type { BriefingInput } from '../../src/modules/insights/briefing.js';

const briefings: BriefingInput[] = [];
const ctx = makeTestApp(new Date(), {
  briefing: async (input) => {
    briefings.push(input);
    return 'Watch\n- Friday dinner is the busiest service.';
  },
});
const plain = makeTestApp(); // no AI configured
afterAll(() => Promise.all([ctx.close(), plain.close()]));

let f: Awaited<ReturnType<typeof standardFixture>>;
let admin: string;

/**
 * Today is Monday 14 Dec 2026. History: every Friday for 8 weeks (23 Oct … 11 Dec) has
 * exactly 4 dinner reservations of 2 guests, so the baseline for Friday dinner is 4 and the
 * trend is flat (16 parties in each 28-day window).
 */
async function buildHistory() {
  const guests = await Promise.all([1, 2, 3, 4].map((i) => createUser(ctx.pool, 'CUSTOMER', { fullName: `History Guest ${i}` })));
  let friday = DateTime.fromISO('2026-12-11', { zone: TZ });
  for (let w = 0; w < 8; w++, friday = friday.minus({ weeks: 1 })) {
    const d = friday.toISODate();
    const slots: Array<[number, string, number]> = [
      [f.t2, '16:00', 0],
      [f.t4, '16:00', 1],
      [f.t2, '18:00', 2],
      [f.t4, '18:00', 3],
    ];
    for (const [tableId, time, g] of slots) {
      const start = local(`${d}T${time}`);
      await insertReservation(ctx.pool, {
        customerId: guests[g]!.id,
        tableId,
        start,
        end: new Date(start.getTime() + 2 * 3600_000),
        partySize: 2,
      });
    }
  }
  return guests;
}

beforeEach(async () => {
  ctx.clock.now = local('2026-12-14T12:00');
  plain.clock.now = ctx.clock.now;
  f = await standardFixture(ctx.pool);
  admin = await loginAs(ctx.app, f.admin.email);
  briefings.length = 0;
});

const getForecast = async () => {
  const res = await request(ctx.app).get('/api/admin/forecast').set(bearer(admin));
  expect(res.status).toBe(200);
  return res.body.forecast;
};
const slot = (fc: { slots: Array<{ date: string; shift: string }> }, date: string, shift: string) =>
  fc.slots.find((s) => s.date === date && s.shift === shift) as Record<string, unknown>;

describe('forecast model', () => {
  it('applies local factors to the selected service only and removes them on zero', async () => {
    const adjust = (parties: number) =>
      request(ctx.app)
        .put('/api/admin/forecast/adjustment')
        .set(bearer(admin))
        .send({ date: '2026-12-18', shift: 'DINNER', reason: 'Festival', parties });
    await adjust(101).expect(400);
    await adjust(5).expect(200);
    const fc = await getForecast();
    expect(slot(fc, '2026-12-18', 'DINNER')).toMatchObject({ expectedWalkIns: 5, confidence: 'low' });
    expect(fc.totals.expectedParties).toBe(5);
    await adjust(0).expect(200);
    expect((await getForecast()).totals.expectedParties).toBe(0);
  });
  it('keeps the first seven-day estimate and compares it only after service ends', async () => {
    const fc = await getForecast();
    fc.days[6].expectedParties = 4;
    await capture(ctx.pool, fc);
    fc.days[6].expectedParties = 9;
    await capture(ctx.pool, fc);
    expect((await planFor(ctx.pool, fc)).accuracy).toEqual([]);
    ctx.clock.now = local('2026-12-22T12:00');
    const later = await getForecast();
    expect((await planFor(ctx.pool, later)).accuracy).toEqual([{ week: '2026-12-21', predicted: 4, actual: 0, days: 1, meanError: 4 }]);
  });

  it('limits action tracking to admins and persists changes without sending reminders', async () => {
    await buildHistory();
    const get = () => request(ctx.app).get('/api/admin/forecast').set(bearer(admin)).expect(200);
    const id = (await get()).body.plan.actions[0].id;
    const url = '/api/admin/forecast/actions/' + id;
    const waiter = await loginAs(ctx.app, f.waiter1.email);
    await request(ctx.app).patch(url).set(bearer(waiter)).send({ status: 'accepted' }).expect(403);
    for (const status of ['accepted', 'completed', 'dismissed', 'open']) {
      await request(ctx.app).patch(url).set(bearer(admin)).send({ status }).expect(200);
      expect((await get()).body.plan.actions[0].status).toBe(status);
    }
    expect((await ctx.pool.query('SELECT * FROM notifications')).rowCount).toBe(0);
  });
  it('includes paid walk-ins without any reservations and reports sales without guest data', async () => {
    ctx.clock.now = local('2026-12-11T20:00');
    const created = await request(ctx.app)
      .post('/api/admin/bills')
      .set(bearer(admin))
      .send({ tableId: f.t4, items: [{ name: 'Rice', quantity: 2, unitPrice: '120.00' }] })
      .expect(201);
    await request(ctx.app).post(`/api/admin/bills/${created.body.bill.id}/pay`).set(bearer(admin)).send({}).expect(200);
    ctx.clock.now = local('2026-12-14T12:00');
    const fc = await getForecast();
    expect(slot(fc, '2026-12-18', 'DINNER')).toMatchObject({ expectedWalkIns: 1, expectedNetSales: '240.00' });
    const result = await request(ctx.app).get('/api/admin/intelligence').set(bearer(admin)).expect(200);
    expect(result.body.panels).toHaveLength(7);
    expect(result.text).toContain('Rice');
    expect(result.text).not.toContain(f.alice.email);
    const customer = bearer(await loginAs(ctx.app, f.alice.email));
    await request(ctx.app).get('/api/admin/intelligence').set(customer).expect(403);
    await request(ctx.app).post('/api/admin/copilot').set(customer).send({ question: 'What sold?' }).expect(403);
    await request(ctx.app).post('/api/admin/copilot').set(bearer(admin)).send({ question: 'What sold?' }).expect(503);
  });

  it('computes turns and load levels from settings and thresholds', () => {
    const settings = {
      openingTime: '12:00',
      closingTime: '23:00',
      slotMinutes: 30,
      defaultDurationMinutes: 120,
      minLeadMinutes: 30,
      maxAdvanceDays: 60,
      taxRatePercent: '5.00',
    };
    expect(turnsFor(settings)).toEqual({ LUNCH: 2, DINNER: 3 });
    expect(turnsFor({ ...settings, defaultDurationMinutes: 90 })).toEqual({ LUNCH: 2, DINNER: 4 });
    expect([levelFor(10, 80), levelFor(30, 80), levelFor(60, 80), levelFor(80, 80)]).toEqual(['QUIET', 'NORMAL', 'BUSY', 'HIGH']);
  });

  it('avoids advising a lighter roster when there is no demand history or booking', async () => {
    const fc = await getForecast();
    expect(fc.totals.expectedParties).toBe(0);
    expect(fc.recommendations[0].title).toBe('No demand projected yet');
    expect(JSON.stringify(fc.recommendations)).not.toContain('lighter roster');
  });

  it('forecasts the weekday baseline with a flat trend, deterministically', async () => {
    await buildHistory();
    const fc = await getForecast();
    expect(fc.window).toEqual({ from: '2026-12-15', to: '2026-12-21', days: 7 });
    expect(fc.trend).toMatchObject({ ratio: 1, last28Parties: 16, previous28Parties: 16 });
    expect(fc.slots).toHaveLength(14);
    expect(slot(fc, '2026-12-18', 'DINNER')).toMatchObject({
      weekday: 'Friday',
      onBooks: 0,
      expectedReservations: 4,
      expectedParties: 4,
      expectedCovers: 8,
      capacity: 9, // 3 tables × 3 dinner turns
      utilizationPercent: 44,
      level: 'NORMAL',
      waitersNeeded: 1,
      historyWeeks: 8,
      confidence: 'high',
    });
    expect(slot(fc, '2026-12-18', 'LUNCH')).toMatchObject({ expectedParties: 0, level: 'QUIET' });
    expect(slot(fc, '2026-12-16', 'DINNER')).toMatchObject({ expectedParties: 0 });
    expect(await getForecast()).toEqual({ ...fc, generatedAt: fc.generatedAt });
  });

  it('never forecasts below what is already booked', async () => {
    const guests = await buildHistory();
    const booked: Array<[number, string, number]> = [
      [f.t2, '16:00', 0],
      [f.t4, '16:00', 1],
      [f.t6, '16:00', 2],
      [f.t2, '18:00', 3],
      [f.t4, '18:30', 0],
      [f.t6, '18:30', 1],
    ];
    for (const [tableId, time, g] of booked) {
      const start = local(`2026-12-18T${time}`);
      await insertReservation(ctx.pool, {
        customerId: guests[g]!.id,
        tableId,
        start,
        end: new Date(start.getTime() + 2 * 3600_000),
        partySize: 3,
      });
    }
    const fc = await getForecast();
    expect(slot(fc, '2026-12-18', 'DINNER')).toMatchObject({
      onBooks: 6,
      onBooksCovers: 18,
      expectedReservations: 6,
      peakBooked: 3,
      peakTime: '16:00',
      utilizationPercent: 100,
      level: 'HIGH',
    });
  });

  it('feeds the high-load alert, which fires once per service with a webhook', async () => {
    await buildHistory();
    await request(ctx.app)
      .post('/api/admin/webhooks')
      .set(bearer(admin))
      .send({ name: 'Ops', url: 'http://ops.test/hook', events: ['forecast.high_load'] });
    const patch = await request(ctx.app)
      .patch('/api/admin/automations/HIGH_LOAD_ALERT')
      .set(bearer(admin))
      .send({ config: { utilizationPercent: 40 } });
    expect(patch.status).toBe(200);
    const fc = await getForecast();
    expect(fc.thresholdPercent).toBe(40);
    expect(slot(fc, '2026-12-18', 'DINNER').level).toBe('HIGH');
    expect(fc.recommendations[0]).toMatchObject({ severity: 'critical' });

    expect((await runFlow(ctx.deps, 'HIGH_LOAD_ALERT', 'SCHEDULE')).actions).toBe(1);
    expect((await runFlow(ctx.deps, 'HIGH_LOAD_ALERT', 'SCHEDULE')).actions).toBe(0);
    const hook = await ctx.pool.query(`SELECT payload FROM webhook_deliveries WHERE event_type = 'forecast.high_load'`);
    expect(hook.rows).toHaveLength(1);
    expect(hook.rows[0].payload.data).toMatchObject({ date: '2026-12-18', shift: 'DINNER', utilizationPercent: 44 });
  });

  it('is admin-only', async () => {
    const waiter = await loginAs(ctx.app, f.waiter1.email);
    expect((await request(ctx.app).get('/api/admin/forecast').set(bearer(waiter))).status).toBe(403);
  });
});

describe('AI briefing', () => {
  it('calls Gemini server-side, saves only the final answer and handles quota errors', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    vi.stubEnv('AI_MODEL', 'gemini-3.1-flash-lite');
    const gemini = makeTestApp(ctx.clock.now);
    try {
      const auth = bearer(await loginAs(gemini.app, f.admin.email));
      const generate = () => request(gemini.app).post('/api/admin/forecast/briefing').set(auth);
      const parts = [{ thought: true, text: 'hidden' }, { text: 'Watch Friday dinner.' }];
      fetchMock.mockResolvedValueOnce(Response.json({ candidates: [{ finishReason: 'STOP', content: { parts } }] }));
      const result = await generate().expect(201);
      expect(result.body.briefing).toMatchObject({ model: 'gemini-3.1-flash-lite', content: 'Watch Friday dinner.' });
      expect(fetchMock).toHaveBeenCalledWith(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
        expect.objectContaining({ headers: expect.objectContaining({ 'x-goog-api-key': 'test-key' }) }),
      );
      fetchMock.mockResolvedValueOnce(new Response('private provider details', { status: 429 }));
      const error = await generate().expect(503);
      expect(error.body.error.code).toBe('AI_BUSY');
      expect(error.text).not.toContain('private provider details');
      const saved = await request(gemini.app).get('/api/admin/forecast').set(auth).expect(200);
      expect(saved.body.ai.briefing.content).toBe('Watch Friday dinner.');
      expect(saved.text).not.toContain('test-key');
    } finally {
      fetchMock.mockRestore();
      vi.unstubAllEnvs();
      await gemini.close();
    }
  });

  it('reports that AI is off without a credential, while the forecast still works', async () => {
    const token = await loginAs(plain.app, f.admin.email);
    const fc = await request(plain.app).get('/api/admin/forecast').set(bearer(token));
    expect(fc.status).toBe(200);
    expect(fc.body.ai).toMatchObject({ enabled: false, briefing: null });
    const res = await request(plain.app).post('/api/admin/forecast/briefing').set(bearer(token));
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_NOT_CONFIGURED');
  });

  it('sends only aggregated numbers, and caches the briefing for the same forecast', async () => {
    const guests = await buildHistory();
    const res = await request(ctx.app).post('/api/admin/forecast/briefing').set(bearer(admin));
    expect(res.status).toBe(201);
    expect(res.body.briefing.content).toContain('Friday dinner');
    const sent = JSON.stringify(briefings[0]);
    for (const g of guests) {
      expect(sent).not.toContain(g.email);
      expect(sent).not.toContain('History Guest');
    }
    expect(sent).not.toContain('@');
    const again = await request(ctx.app).get('/api/admin/forecast').set(bearer(admin));
    expect(again.body.ai.briefing).toMatchObject({ cached: true, content: res.body.briefing.content });
  });
});
