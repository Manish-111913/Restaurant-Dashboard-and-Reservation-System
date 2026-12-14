import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { billListQuerySchema, createBillSchema, idParam, payBillSchema, voidBillSchema, type PaymentMethod } from '@rr/shared';
import type { AppDeps, AuthUser } from '../types.js';
import type { Queryable } from '../db/pool.js';
import { withTransaction } from '../db/tx.js';
import { AppError, conflict, notFound, unprocessable } from '../lib/errors.js';
import { computeBill, type BillItemInput } from '../lib/money.js';
import { fingerprint, readIdempotencyKey, withIdempotency } from '../lib/idempotency.js';
import { monthBounds, toZonedIso } from '../lib/time.js';
import { currentUser, requireRole } from '../auth/middleware.js';
import { getSettings } from './settings.js';
import { enqueueWebhookEvent } from './webhooks/events.js';
import { notifyUser } from './notifications/notify.js';

const SELECT_BILL = `
  SELECT b.id, b.bill_number, b.table_id, t.name AS table_name, t.table_number,
         b.waiter_id, w.full_name AS waiter_name, b.reservation_id, b.issued_at,
         b.subtotal, b.tax_rate_percent, b.tax_amount, b.total_amount, b.status,
         b.paid_at, b.payment_method, b.voided_at, b.void_reason
    FROM bills b
    JOIN dining_tables t ON t.id = b.table_id
    JOIN users w ON w.id = b.waiter_id`;

interface BillRow {
  id: number;
  bill_number: string;
  table_id: number;
  table_name: string;
  table_number: number;
  waiter_id: number;
  waiter_name: string;
  reservation_id: number | null;
  issued_at: Date;
  subtotal: string;
  tax_rate_percent: string;
  tax_amount: string;
  total_amount: string;
  status: 'UNPAID' | 'PAID' | 'VOIDED';
  paid_at: Date | null;
  payment_method: PaymentMethod | null;
  voided_at: Date | null;
  void_reason: string | null;
}
interface BillItemRow {
  line_no: number;
  item_name: string;
  quantity: number;
  unit_price: string;
  line_total: string;
  menu_item_id: number | null;
}

/**
 * Admins see all bills; waiters see bills whose stored waiter is them (D7 rule 2);
 * customers see the bills linked to their own reservations (D16).
 */
const scope = (user: AuthUser, idx: number) => {
  switch (user.role) {
    case 'ADMIN':
      return { sql: 'TRUE', params: [] as unknown[] };
    case 'WAITER':
      return { sql: `b.waiter_id = $${idx}`, params: [user.id] as unknown[] };
    case 'CUSTOMER':
      return {
        sql: `EXISTS (SELECT 1 FROM reservations r WHERE r.id = b.reservation_id AND r.customer_id = $${idx})`,
        params: [user.id] as unknown[],
      };
  }
};

/**
 * Pay links (D16): "<billId>.<HMAC>" — unguessable, needs no storage, and can be shown as a
 * QR code again at any time. The key is derived from the access-token secret.
 */
export function payTokens(secret: string) {
  const key = crypto.createHmac('sha256', secret).update('bill-pay-link-v1').digest();
  const sign = (billId: number) => crypto.createHmac('sha256', key).update(`pay:${billId}`).digest('base64url').slice(0, 24);
  return {
    create: (billId: number) => `${billId}.${sign(billId)}`,
    /** Returns the bill id, or null for a malformed or forged token. */
    verify: (token: string): number | null => {
      const m = /^([1-9]\d{0,15})\.([A-Za-z0-9_-]{24})$/.exec(token);
      if (!m) return null;
      const id = Number(m[1]);
      const expected = Buffer.from(sign(id));
      const given = Buffer.from(m[2]!);
      return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? id : null;
    },
  };
}

const formatInr = (v: string) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Bill reading, serialisation and state changes shared by the staff routes and the public pay page. */
export function billService(deps: AppDeps) {
  const { pool, now, config } = deps;
  const tz = config.timezone;
  const tokens = payTokens(config.jwtAccessSecret);

  const serialize = (r: BillRow, items?: BillItemRow[]) => ({
    id: r.id,
    billNumber: r.bill_number,
    table: { id: r.table_id, name: r.table_name, tableNumber: r.table_number },
    waiter: { id: r.waiter_id, fullName: r.waiter_name },
    reservationId: r.reservation_id,
    issuedAt: toZonedIso(r.issued_at, tz),
    subtotal: r.subtotal,
    taxRatePercent: r.tax_rate_percent,
    taxAmount: r.tax_amount,
    totalAmount: r.total_amount,
    status: r.status,
    paidAt: toZonedIso(r.paid_at, tz),
    paymentMethod: r.payment_method,
    voidedAt: toZonedIso(r.voided_at, tz),
    voidReason: r.void_reason,
    // Only an open bill has a pay link (shown as a QR code to the guest).
    payToken: r.status === 'UNPAID' ? tokens.create(r.id) : null,
    ...(items
      ? {
          items: items.map((i) => ({
            lineNo: i.line_no,
            name: i.item_name,
            quantity: i.quantity,
            unitPrice: i.unit_price,
            lineTotal: i.line_total,
            menuItemId: i.menu_item_id,
          })),
        }
      : {}),
  });
  type Bill = ReturnType<typeof serialize>;

  /** Webhook payload: the bill without customer data; committed with the change itself. */
  const publish = (c: Queryable, type: 'bill.created' | 'bill.paid' | 'bill.voided', bill: Bill) => {
    const { payToken: _omit, ...safe } = bill;
    return enqueueWebhookEvent(c, type, { bill: safe }, { now: now() });
  };

  const loadBill = async (db: Queryable, user: AuthUser | null, id: number) => {
    const s = user ? scope(user, 2) : { sql: 'TRUE', params: [] };
    const { rows } = await db.query<BillRow>(`${SELECT_BILL} WHERE b.id = $1 AND ${s.sql}`, [id, ...s.params]);
    if (!rows[0]) throw notFound('Bill');
    const items = await db.query<BillItemRow>(`SELECT * FROM bill_items WHERE bill_id = $1 ORDER BY line_no`, [id]);
    return serialize(rows[0], items.rows);
  };

  /** The guest on the bill's reservation, if any (walk-in bills have none). */
  const guestOf = async (db: Queryable, reservationId: number | null) => {
    if (!reservationId) return null;
    const { rows } = await db.query<{ id: number; email: string; full_name: string }>(
      `SELECT u.id, u.email, u.full_name FROM reservations r JOIN users u ON u.id = r.customer_id WHERE r.id = $1`,
      [reservationId],
    );
    return rows[0] ? { id: rows[0].id, email: rows[0].email, fullName: rows[0].full_name } : null;
  };

  /** Atomic conditional update: only an UNPAID bill can change (D5 rule 12). */
  const transition = (user: AuthUser | null, id: number, event: 'bill.paid' | 'bill.voided', sql: string, params: unknown[]) =>
    withTransaction(pool, async (c) => {
      await loadBill(c, user, id); // 404 for a bill outside the caller's scope
      const { rowCount } = await c.query(sql, [id, ...params]);
      if (!rowCount) {
        const exists = await c.query(`SELECT status FROM bills WHERE id = $1`, [id]);
        throw conflict('INVALID_TRANSITION', `This bill is already ${exists.rows[0].status} and cannot be changed.`);
      }
      const bill = await loadBill(c, user, id);
      await publish(c, event, bill);
      if (event === 'bill.paid') {
        const guest = await guestOf(c, bill.reservationId);
        if (guest) {
          await notifyUser(c, {
            user: guest,
            eventType: 'BILL_PAID',
            reservationId: bill.reservationId!,
            title: 'Payment received',
            body: `Thank you! Bill ${bill.billNumber} (${formatInr(bill.totalAmount)}) is paid. We hope to see you again soon.`,
          });
        }
      }
      return bill;
    });

  return { serialize, publish, loadBill, guestOf, transition, tokens };
}

export function billRoutes(deps: AppDeps): Router {
  const { pool, now, config } = deps;
  const tz = config.timezone;
  const { serialize, publish, loadBill, guestOf, transition } = billService(deps);
  const router = Router();

  // ---------------- Read ----------------
  router.get('/bills', requireRole('ADMIN', 'WAITER', 'CUSTOMER'), async (req, res) => {
    const q = billListQuerySchema.parse(req.query);
    const user = currentUser(req);
    const s = scope(user, 1);
    const params = [...s.params];
    const where = [s.sql];
    if (q.year && q.month) {
      const m = monthBounds(q.year, q.month, tz);
      params.push(m.start, m.end);
      where.push(`b.issued_at >= $${params.length - 1} AND b.issued_at < $${params.length}`);
    }
    for (const [col, val] of [
      ['b.status', q.status],
      ['b.table_id', q.tableId],
      ['b.waiter_id', q.waiterId],
    ] as const) {
      if (val !== undefined) {
        params.push(val);
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(q.limit ?? 500);
    const { rows } = await pool.query<BillRow>(
      `${SELECT_BILL} WHERE ${where.join(' AND ')} ORDER BY b.issued_at DESC, b.id DESC LIMIT $${params.length}`,
      params,
    );
    res.json({ bills: rows.map((r) => serialize(r)) });
  });

  router.get('/bills/:id', requireRole('ADMIN', 'WAITER', 'CUSTOMER'), async (req, res) => {
    res.json({ bill: await loadBill(pool, currentUser(req), idParam.parse(req.params.id)) });
  });

  // ---------------- Issue ----------------
  // Admins bill any table; waiters bill the tables assigned to them right now (D16).
  const createBill = async (req: Request, res: import('express').Response) => {
    const user = currentUser(req);
    const input = createBillSchema.parse(req.body);
    const idemKey = readIdempotencyKey(req, false);
    const result = await withTransaction(pool, (c) =>
      withIdempotency(c, { userId: user.id, operation: 'bill.create', key: idemKey, requestFingerprint: fingerprint(input) }, async () => {
        // Shared table lock coordinates with reassignment (FOR UPDATE) so the waiter can't change mid-issue (D12 rule 13).
        const t = await c.query<{ is_active: boolean }>(`SELECT is_active FROM dining_tables WHERE id = $1 FOR SHARE`, [input.tableId]);
        if (!t.rows[0]) throw notFound('Table');
        if (!t.rows[0].is_active) throw conflict('TABLE_INACTIVE', 'Bills can only be issued for active tables.');
        const issuedAt = now();
        const w = await c.query<{ waiter_id: number }>(
          `SELECT waiter_id FROM waiter_assignments
            WHERE table_id = $1 AND effective_from <= $2 AND (effective_to IS NULL OR effective_to > $2)`,
          [input.tableId, issuedAt],
        );
        if (user.role === 'WAITER' && w.rows[0]?.waiter_id !== user.id) throw notFound('Table');
        if (!w.rows[0]) throw conflict('NO_WAITER_ASSIGNED', 'This table has no waiter assigned right now.');

        if (input.reservationId) {
          // Row lock: two people billing the same party at once can't both open a bill.
          const r = await c.query<{ table_id: number; status: string; no_show_at: Date | null }>(
            `SELECT table_id, status, no_show_at FROM reservations WHERE id = $1 FOR UPDATE`,
            [input.reservationId],
          );
          if (!r.rows[0]) throw unprocessable('RESERVATION_NOT_FOUND', 'The linked reservation does not exist.');
          if (r.rows[0].status !== 'CONFIRMED')
            throw unprocessable('RESERVATION_NOT_CONFIRMED', 'The linked reservation is not confirmed.');
          if (r.rows[0].no_show_at) throw unprocessable('RESERVATION_NO_SHOW', 'This guest was marked as a no-show.');
          if (r.rows[0].table_id !== input.tableId) {
            throw unprocessable('RESERVATION_TABLE_MISMATCH', 'The linked reservation is for a different table.');
          }
          const open = await c.query(`SELECT 1 FROM bills WHERE reservation_id = $1 AND status = 'UNPAID'`, [input.reservationId]);
          if (open.rowCount) throw conflict('BILL_ALREADY_OPEN', 'This party already has an unpaid bill. Settle or void it first.');
        }

        // Menu lines: the server's current name and price are snapshotted; the client sends only id + quantity.
        const menuIds = input.items.flatMap((i) => ('menuItemId' in i ? [i.menuItemId] : []));
        if (user.role === 'WAITER' && menuIds.length !== input.items.length) {
          throw new AppError(403, 'MENU_ITEMS_ONLY', 'Waiters bill from the menu. Ask an admin to add a missing dish.');
        }
        const menu = new Map<number, { name: string; price: string }>();
        if (menuIds.length) {
          const { rows } = await c.query<{ id: number; name: string; price: string }>(
            `SELECT id, name, price FROM menu_items WHERE id = ANY($1::bigint[]) AND is_active`,
            [menuIds],
          );
          for (const m of rows) menu.set(m.id, { name: m.name, price: m.price });
          const missing = menuIds.filter((id) => !menu.has(id));
          if (missing.length) {
            throw unprocessable('MENU_ITEM_UNAVAILABLE', 'A dish on this bill is no longer on the menu.', { menuItemIds: missing });
          }
        }
        const lines: Array<BillItemInput & { menuItemId: number | null }> = input.items.map((i) =>
          'menuItemId' in i
            ? {
                name: menu.get(i.menuItemId)!.name,
                quantity: i.quantity,
                unitPrice: menu.get(i.menuItemId)!.price,
                menuItemId: i.menuItemId,
              }
            : { ...i, menuItemId: null },
        );

        const settings = await getSettings(c);
        const calc = computeBill(lines, settings.taxRatePercent);
        const { rows } = await c.query<{ id: number }>(
          `INSERT INTO bills (table_id, waiter_id, reservation_id, issued_at, subtotal, tax_rate_percent, tax_amount, total_amount, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [
            input.tableId,
            w.rows[0].waiter_id,
            input.reservationId ?? null,
            issuedAt,
            calc.subtotal,
            calc.taxRatePercent,
            calc.taxAmount,
            calc.totalAmount,
            user.id,
          ],
        );
        const billId = rows[0]!.id;
        for (const it of calc.items) {
          await c.query(
            `INSERT INTO bill_items (bill_id, line_no, item_name, quantity, unit_price, line_total, menu_item_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [billId, it.lineNo, it.name, it.quantity, it.unitPrice, it.lineTotal, lines[it.lineNo - 1]!.menuItemId],
          );
        }
        const bill = await loadBill(c, user, billId);
        await publish(c, 'bill.created', bill);
        const guest = await guestOf(c, bill.reservationId);
        if (guest) {
          await notifyUser(c, {
            user: guest,
            eventType: 'BILL_ISSUED',
            reservationId: bill.reservationId!,
            title: 'Your bill is ready',
            body: `Bill ${bill.billNumber} for table ${bill.table.name}: ${formatInr(bill.totalAmount)} (incl. GST). Pay from My reservations or scan the QR code your waiter shows you.`,
          });
        }
        return { status: 201, body: { bill } };
      }),
    );
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  };
  router.post('/bills', requireRole('ADMIN', 'WAITER'), createBill);
  router.post('/admin/bills', requireRole('ADMIN'), createBill);

  // ---------------- Pay / void ----------------
  const PAY_SQL = `UPDATE bills SET status = 'PAID', paid_at = $2, payment_method = $3 WHERE id = $1 AND status = 'UNPAID'`;

  // Staff record a cash or card payment: admins for any bill, waiters for their own bills.
  const payByStaff = async (req: Request, res: import('express').Response) => {
    const { method } = payBillSchema.parse(req.body ?? {});
    const bill = await transition(currentUser(req), idParam.parse(req.params.id), 'bill.paid', PAY_SQL, [now(), method]);
    res.json({ bill });
  };
  router.post('/bills/:id/pay', requireRole('ADMIN', 'WAITER'), payByStaff);
  router.post('/admin/bills/:id/pay', requireRole('ADMIN'), payByStaff);

  router.post('/admin/bills/:id/void', requireRole('ADMIN'), async (req, res) => {
    const { reason } = voidBillSchema.parse(req.body);
    const bill = await transition(
      currentUser(req),
      idParam.parse(req.params.id),
      'bill.voided',
      `UPDATE bills SET status = 'VOIDED', voided_at = $2, void_reason = $3 WHERE id = $1 AND status = 'UNPAID'`,
      [now(), reason],
    );
    res.json({ bill });
  });

  return router;
}

/**
 * Public pay page API (D16), reached by scanning the bill's QR code: no sign-in, the link itself
 * is the credential. Shows only what is printed on a paper bill (no guest or contact details).
 * The payment is SIMULATED: no money moves; it records the bill as PAID by QR.
 */
export function payRoutes(deps: AppDeps): Router {
  const { now, config } = deps;
  const bills = billService(deps);
  const router = Router();
  router.use(
    rateLimit({
      windowMs: 15 * 60_000,
      limit: Math.max(60, config.authRateLimitMax * 4),
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (_req, res) =>
        res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait and try again.' } }),
    }),
  );

  const billIdFrom = (req: Request) => {
    const id = bills.tokens.verify(String(req.params.token ?? ''));
    if (id === null) throw notFound('Bill');
    return id;
  };
  const publicView = (b: Awaited<ReturnType<typeof bills.loadBill>>) => ({
    billNumber: b.billNumber,
    tableName: b.table.name,
    issuedAt: b.issuedAt,
    items: b.items?.map((i) => ({ name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, lineTotal: i.lineTotal })),
    subtotal: b.subtotal,
    taxRatePercent: b.taxRatePercent,
    taxAmount: b.taxAmount,
    totalAmount: b.totalAmount,
    status: b.status,
    paidAt: b.paidAt,
    paymentMethod: b.paymentMethod,
  });

  router.get('/:token', async (req, res) => {
    res.json({ bill: publicView(await bills.loadBill(deps.pool, null, billIdFrom(req))) });
  });

  router.post('/:token', async (req, res) => {
    const id = billIdFrom(req);
    const current = await bills.loadBill(deps.pool, null, id);
    // Paying twice (double tap, two phones) is harmless: the second call just reports PAID.
    if (current.status === 'PAID') return void res.json({ bill: publicView(current), alreadyPaid: true });
    if (current.status === 'VOIDED') throw conflict('BILL_VOIDED', 'This bill was cancelled by the restaurant.');
    try {
      const bill = await bills.transition(
        null,
        id,
        'bill.paid',
        `UPDATE bills SET status = 'PAID', paid_at = $2, payment_method = 'QR' WHERE id = $1 AND status = 'UNPAID'`,
        [now()],
      );
      res.json({ bill: publicView(bill), alreadyPaid: false });
    } catch (e) {
      // Lost a race with another payment: report the final state instead of an error.
      const after = await bills.loadBill(deps.pool, null, id);
      if (after.status === 'PAID') return void res.json({ bill: publicView(after), alreadyPaid: true });
      throw e;
    }
  });
  return router;
}
