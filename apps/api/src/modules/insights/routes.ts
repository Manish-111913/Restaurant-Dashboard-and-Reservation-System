import { Router } from 'express';
import type { AppDeps } from '../../types.js';
import type { Queryable } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import { toZonedIso } from '../../lib/time.js';
import { currentUser, requireRole } from '../../auth/middleware.js';
import { getSettings } from '../settings.js';
import { computeForecast } from './forecast.js';
import { briefingInput, generateBriefing, hashInput } from './briefing.js';

/** Alert threshold shared with the HIGH_LOAD_ALERT automation, so the page and the alert agree. */
export async function loadThreshold(db: Queryable): Promise<{ thresholdPercent: number; daysAhead: number }> {
  const { rows } = await db.query<{ config: { utilizationPercent?: number; daysAhead?: number } }>(
    `SELECT config FROM automation_flows WHERE key = 'HIGH_LOAD_ALERT'`,
  );
  return { thresholdPercent: rows[0]?.config.utilizationPercent ?? 80, daysAhead: rows[0]?.config.daysAhead ?? 7 };
}

export async function forecastFor(deps: AppDeps, db: Queryable = deps.pool) {
  const settings = await getSettings(db);
  const { thresholdPercent } = await loadThreshold(db);
  return computeForecast(db, { now: deps.now(), zone: deps.config.timezone, settings, thresholdPercent });
}

export function insightRoutes(deps: AppDeps): Router {
  const { pool, config } = deps;
  const router = Router();
  router.use(requireRole('ADMIN'));
  const model = deps.briefing ? 'test-double' : config.ai.model;
  const aiEnabled = () => Boolean(deps.briefing) || config.ai.configured;

  router.get('/forecast', async (_req, res) => {
    const forecast = await forecastFor(deps);
    const hash = hashInput(briefingInput(forecast, config.currency));
    const cached = await pool.query(
      `SELECT content, model, created_at FROM ai_briefings WHERE input_hash = $1 AND model = $2 ORDER BY created_at DESC LIMIT 1`,
      [hash, model],
    );
    const b = cached.rows[0];
    res.json({
      forecast,
      ai: {
        enabled: aiEnabled(),
        model: config.ai.model,
        briefing: b ? { content: b.content, model: b.model, createdAt: toZonedIso(b.created_at, config.timezone), cached: true } : null,
      },
    });
  });

  router.post('/forecast/briefing', async (req, res) => {
    if (!aiEnabled()) {
      throw new AppError(
        503,
        'AI_NOT_CONFIGURED',
        'AI briefings are off. Set GEMINI_API_KEY on the server to enable them; the forecast itself works without it.',
      );
    }
    const forecast = await forecastFor(deps);
    const input = briefingInput(forecast, config.currency);
    const hash = hashInput(input);
    let content: string;
    try {
      content = deps.briefing ? await deps.briefing(input) : await generateBriefing(input, config.ai.model, config.ai.apiKey!);
    } catch (err) {
      if (err instanceof AppError) throw err;
      deps.logger.warn('Gemini briefing failed');
      throw new AppError(502, 'AI_UNAVAILABLE', 'The AI briefing could not be generated. The local forecast is unaffected.');
    }
    const { rows } = await pool.query(
      `INSERT INTO ai_briefings (week_start, input_hash, model, content, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING created_at`,
      [forecast.window.from, hash, model, content, currentUser(req).id],
    );
    res.status(201).json({ briefing: { content, model, createdAt: toZonedIso(rows[0].created_at, config.timezone), cached: false } });
  });

  return router;
}
