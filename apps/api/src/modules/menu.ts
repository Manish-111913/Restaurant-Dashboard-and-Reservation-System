import { Router } from 'express';
import { idParam, menuItemSchema, updateMenuItemSchema } from '@rr/shared';
import type { AppDeps } from '../types.js';
import { notFound } from '../lib/errors.js';
import { currentUser, requireRole } from '../auth/middleware.js';

interface MenuRow {
  id: number;
  name: string;
  category: string;
  price: string;
  is_active: boolean;
}

const serialize = (r: MenuRow) => ({ id: r.id, name: r.name, category: r.category, price: r.price, isActive: r.is_active });

/**
 * Food menu (D16). Admins manage it; waiters read the active dishes to build bills.
 * Bills snapshot name and price, so edits here never change an issued bill.
 */
export function menuRoutes(deps: AppDeps): Router {
  const { pool } = deps;
  const router = Router();

  router.get('/menu', requireRole('ADMIN', 'WAITER'), async (req, res) => {
    const all = currentUser(req).role === 'ADMIN';
    const { rows } = await pool.query<MenuRow>(
      `SELECT id, name, category, price, is_active FROM menu_items
        WHERE $1 OR is_active ORDER BY lower(category), lower(name)`,
      [all],
    );
    res.json({ items: rows.map(serialize) });
  });

  router.post('/admin/menu', requireRole('ADMIN'), async (req, res) => {
    const input = menuItemSchema.parse(req.body);
    const { rows } = await pool.query<MenuRow>(
      `INSERT INTO menu_items (name, category, price) VALUES ($1, $2, $3)
       RETURNING id, name, category, price, is_active`,
      [input.name, input.category, input.price],
    );
    res.status(201).json({ item: serialize(rows[0]!) });
  });

  router.patch('/admin/menu/:id', requireRole('ADMIN'), async (req, res) => {
    const id = idParam.parse(req.params.id);
    const input = updateMenuItemSchema.parse(req.body);
    const { rows } = await pool.query<MenuRow>(
      `UPDATE menu_items
          SET name = coalesce($2, name), category = coalesce($3, category), price = coalesce($4, price),
              is_active = coalesce($5, is_active), updated_at = now()
        WHERE id = $1
        RETURNING id, name, category, price, is_active`,
      [id, input.name ?? null, input.category ?? null, input.price ?? null, input.isActive ?? null],
    );
    if (!rows[0]) throw notFound('Menu item');
    res.json({ item: serialize(rows[0]) });
  });

  return router;
}
