import { Router } from 'express';
import { z } from 'zod';
import { AUTOMATION_KEYS, automationConfigSchemas, updateAutomationSchema, type AutomationKey } from '@rr/shared';
import type { AppDeps } from '../../types.js';
import { notFound, unprocessable } from '../../lib/errors.js';
import { toZonedIso } from '../../lib/time.js';
import { currentUser, requireRole } from '../../auth/middleware.js';
import { FLOW_INFO, runFlow } from './flows.js';

const keyParam = z.enum(AUTOMATION_KEYS);

export function automationRoutes(deps: AppDeps): Router {
  const { pool, config } = deps;
  const tz = config.timezone;
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/automations', async (_req, res) => {
    const [flows, runs] = await Promise.all([
      pool.query(
        `SELECT f.key, f.enabled, f.config, f.updated_at,
                (SELECT count(*)::int FROM automation_actions a WHERE a.flow_key = f.key) AS total_actions,
                (SELECT row_to_json(x) FROM (SELECT r.status, r.summary, r.finished_at FROM automation_runs r
                  WHERE r.flow_key = f.key ORDER BY r.id DESC LIMIT 1) x) AS last_run
           FROM automation_flows f ORDER BY array_position($1::text[], f.key)`,
        [AUTOMATION_KEYS],
      ),
      pool.query(
        `SELECT r.id, r.flow_key, r.trigger, r.status, r.actions, r.summary, r.error, r.started_at, r.finished_at,
                u.full_name AS triggered_by
           FROM automation_runs r LEFT JOIN users u ON u.id = r.triggered_by
          ORDER BY r.id DESC LIMIT 50`,
      ),
    ]);
    res.json({
      schedulerEnabled: config.automation.enabled,
      tickSeconds: Math.round(config.automation.tickMs / 1000),
      flows: flows.rows.map((f) => ({
        key: f.key,
        ...FLOW_INFO[f.key as AutomationKey],
        enabled: f.enabled,
        config: f.config,
        updatedAt: toZonedIso(f.updated_at, tz),
        totalActions: f.total_actions,
        lastRun: f.last_run
          ? { status: f.last_run.status, summary: f.last_run.summary, finishedAt: toZonedIso(new Date(f.last_run.finished_at), tz) }
          : null,
      })),
      runs: runs.rows.map((r) => ({
        id: r.id,
        flowKey: r.flow_key,
        flowName: FLOW_INFO[r.flow_key as AutomationKey].name,
        trigger: r.trigger,
        status: r.status,
        actions: r.actions,
        summary: r.summary,
        error: r.error,
        triggeredBy: r.triggered_by,
        startedAt: toZonedIso(r.started_at, tz),
        finishedAt: toZonedIso(r.finished_at, tz),
      })),
    });
  });

  router.patch('/automations/:key', async (req, res) => {
    const key = keyParam.parse(req.params.key);
    const input = updateAutomationSchema.parse(req.body);
    const current = await pool.query<{ config: Record<string, unknown> }>(`SELECT config FROM automation_flows WHERE key = $1`, [key]);
    if (!current.rows[0]) throw notFound('Automation');
    let nextConfig = current.rows[0].config;
    if (input.config) {
      const parsed = automationConfigSchemas[key].safeParse({ ...nextConfig, ...input.config });
      if (!parsed.success) {
        throw unprocessable('INVALID_CONFIG', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      }
      nextConfig = parsed.data;
    }
    await pool.query(
      `UPDATE automation_flows SET enabled = coalesce($2, enabled), config = $3, updated_by = $4, updated_at = now() WHERE key = $1`,
      [key, input.enabled ?? null, JSON.stringify(nextConfig), currentUser(req).id],
    );
    res.json({ ok: true });
  });

  router.post('/automations/:key/run', async (req, res) => {
    const key = keyParam.parse(req.params.key);
    const outcome = await runFlow(deps, key, 'MANUAL', currentUser(req).id);
    // A failed run is a normal outcome here (it is logged); the response says so in `run.status`.
    res.json({ run: outcome });
  });

  return router;
}
