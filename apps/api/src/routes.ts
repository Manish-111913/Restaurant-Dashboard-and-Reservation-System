import type { Router } from 'express';
import type { AppDeps } from './types.js';
import { tableRoutes, waiterTableRoutes } from './modules/tables.js';
import { staffRoutes } from './modules/staff.js';
import { reservationRoutes } from './modules/reservations.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { billRoutes } from './modules/bills.js';
import { reportRoutes } from './modules/reports.js';
import { floorRoutes } from './modules/floor.js';
import { webhookRoutes } from './modules/webhooks/routes.js';
import { automationRoutes } from './modules/automation/routes.js';
import { insightRoutes } from './modules/insights/routes.js';
import { menuRoutes } from './modules/menu.js';

/** Feature modules register their authenticated routes here. */
export function registerFeatureRoutes(api: Router, deps: AppDeps): void {
  api.use(reservationRoutes(deps));
  api.use(notificationRoutes(deps));
  api.use(billRoutes(deps));
  api.use(floorRoutes(deps));
  api.use(menuRoutes(deps));
  api.use('/admin', reportRoutes(deps));
  api.use('/admin', insightRoutes(deps));
  api.use('/admin', webhookRoutes(deps));
  api.use('/admin', automationRoutes(deps));
  api.use('/admin', tableRoutes(deps));
  api.use('/admin', staffRoutes(deps));
  api.use('/waiter', waiterTableRoutes(deps));
}
