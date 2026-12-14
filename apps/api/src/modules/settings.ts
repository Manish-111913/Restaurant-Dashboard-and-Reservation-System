import { Router } from 'express';
import { updateSettingsSchema, type PublicConfig } from '@rr/shared';
import type { Queryable } from '../db/pool.js';
import type { AppDeps } from '../types.js';
import { announceSetup, demoAccountsLoaded, setupRequired } from '../auth/setup.js';
import { currentUser, requireRole } from '../auth/middleware.js';

export interface RestaurantSettings {
  openingTime: string; // HH:mm
  closingTime: string;
  slotMinutes: number;
  defaultDurationMinutes: number;
  minLeadMinutes: number;
  maxAdvanceDays: number;
  taxRatePercent: string; // decimal string
}

export async function getSettings(db: Queryable): Promise<RestaurantSettings> {
  const { rows } = await db.query(
    `SELECT to_char(opening_time, 'HH24:MI') AS opening_time, to_char(closing_time, 'HH24:MI') AS closing_time,
            slot_minutes, default_duration_minutes, min_lead_minutes, max_advance_days, tax_rate_percent
       FROM restaurant_settings WHERE id = 1`,
  );
  const r = rows[0];
  return {
    openingTime: r.opening_time,
    closingTime: r.closing_time,
    slotMinutes: r.slot_minutes,
    defaultDurationMinutes: r.default_duration_minutes,
    minLeadMinutes: r.min_lead_minutes,
    maxAdvanceDays: r.max_advance_days,
    taxRatePercent: r.tax_rate_percent,
  };
}

/** Largest capacity among active tables, computed at request time (D3 rule 3). */
export async function getMaxPartySize(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ max: number | null }>(`SELECT max(capacity)::int AS max FROM dining_tables WHERE is_active`);
  return rows[0]?.max ?? 0;
}

export function publicConfigRoutes(deps: AppDeps): Router {
  const router = Router();
  router.get('/', async (_req, res) => {
    const s = await getSettings(deps.pool);
    const needsSetup = await setupRequired(deps.pool);
    if (needsSetup) announceSetup(deps);
    const body: PublicConfig = {
      setupRequired: needsSetup,
      demoAccounts: await demoAccountsLoaded(deps.pool),
      timezone: deps.config.timezone,
      currency: deps.config.currency,
      openingTime: s.openingTime,
      closingTime: s.closingTime,
      slotMinutes: s.slotMinutes,
      defaultDurationMinutes: s.defaultDurationMinutes,
      minLeadMinutes: s.minLeadMinutes,
      maxAdvanceDays: s.maxAdvanceDays,
      maxPartySize: await getMaxPartySize(deps.pool),
      taxRatePercent: s.taxRatePercent,
    };
    res.json(body);
  });
  return router;
}

export function adminSettingsRoutes(deps: AppDeps): Router {
  const router = Router();
  router.use(requireRole('ADMIN'));
  router.get('/', async (_req, res) => {
    res.json(await getSettings(deps.pool));
  });
  // Changing the default duration only affects reservations created afterwards (D1 rule 6):
  // existing reservations store their own end time.
  router.patch('/', async (req, res) => {
    const input = updateSettingsSchema.parse(req.body);
    await deps.pool.query(
      `UPDATE restaurant_settings
          SET default_duration_minutes = coalesce($1, default_duration_minutes),
              tax_rate_percent = coalesce($2::numeric, tax_rate_percent),
              updated_by = $3, updated_at = now()
        WHERE id = 1`,
      [input.defaultDurationMinutes ?? null, input.taxRatePercent ?? null, currentUser(req).id],
    );
    res.json(await getSettings(deps.pool));
  });
  return router;
}
