import type pg from 'pg';
import { DateTime } from 'luxon';

export type ReservationEvent = 'RESERVATION_CONFIRMED' | 'RESERVATION_CHANGED' | 'RESERVATION_CANCELLED';

export interface ReservationSnapshot {
  id: number;
  tableName: string;
  partySize: number;
  startsAt: Date;
  endsAt: Date;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** e.g. "Sun, 20 Dec 2026, 19:00–21:00 IST" in the restaurant's timezone. */
export function describeSlot(startsAt: Date, endsAt: Date, zone: string): string {
  const s = DateTime.fromJSDate(startsAt, { zone }).setLocale('en-IN');
  const e = DateTime.fromJSDate(endsAt, { zone });
  return `${s.toFormat('ccc, d LLL yyyy, HH:mm')}–${e.toFormat('HH:mm')} ${s.offsetNameShort}`;
}

function compose(event: ReservationEvent, r: ReservationSnapshot, before: ReservationSnapshot | undefined, zone: string) {
  const when = describeSlot(r.startsAt, r.endsAt, zone);
  const guests = `${r.partySize} guest${r.partySize === 1 ? '' : 's'}`;
  switch (event) {
    case 'RESERVATION_CONFIRMED':
      return {
        title: 'Reservation confirmed',
        body: `Your reservation #${r.id} for ${guests} at table ${r.tableName} on ${when} is confirmed.`,
      };
    case 'RESERVATION_CHANGED':
      return {
        title: 'Reservation updated',
        body:
          `Your reservation #${r.id} has been updated: ${guests} at table ${r.tableName} on ${when}.` +
          (before
            ? ` (Previously ${before.partySize} at ${before.tableName} on ${describeSlot(before.startsAt, before.endsAt, zone)}.)`
            : ''),
      };
    case 'RESERVATION_CANCELLED':
      return {
        title: 'Reservation cancelled',
        body: `Your reservation #${r.id} for ${guests} at table ${r.tableName} on ${when} has been cancelled.`,
      };
  }
}

/**
 * Writes the in-app notification AND the email outbox row inside the caller's
 * transaction (transactional outbox, D13 rules 2–3). Content is snapshotted now.
 */
export async function notifyReservationEvent(
  c: pg.PoolClient,
  opts: {
    event: ReservationEvent;
    reservation: ReservationSnapshot;
    before?: ReservationSnapshot;
    customer: { id: number; email: string; fullName: string };
    zone: string;
  },
) {
  const { title, body } = compose(opts.event, opts.reservation, opts.before, opts.zone);
  const { rows } = await c.query<{ id: number }>(
    `INSERT INTO notifications (user_id, reservation_id, event_type, title, body)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [opts.customer.id, opts.reservation.id, opts.event, title, body],
  );
  const greeting = `Hello ${opts.customer.fullName},`;
  const text = `${greeting}\n\n${body}\n\nSaffron Table`;
  const html = `<p>${escapeHtml(greeting)}</p><p>${escapeHtml(body)}</p><p>Saffron Table</p>`;
  await c.query(
    `INSERT INTO email_outbox (notification_id, event_type, recipient, subject, body_text, body_html)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [rows[0]!.id, opts.event, opts.customer.email, `Saffron Table: ${title}`, text, html],
  );
}

/**
 * Generic notification for one user: in-app row + email outbox row, in the caller's transaction.
 * Used by automation flows (reminders to guests, digests and alerts to admins).
 */
export async function notifyUser(
  c: pg.PoolClient,
  opts: {
    user: { id: number; email: string; fullName: string };
    eventType: string;
    title: string;
    body: string;
    reservationId?: number;
  },
) {
  const { rows } = await c.query<{ id: number }>(
    `INSERT INTO notifications (user_id, reservation_id, event_type, title, body)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [opts.user.id, opts.reservationId ?? null, opts.eventType, opts.title, opts.body],
  );
  const greeting = `Hello ${opts.user.fullName},`;
  const paragraphs = opts.body.split('\n').filter(Boolean);
  const text = `${greeting}\n\n${opts.body}\n\nSaffron Table`;
  const html = `<p>${escapeHtml(greeting)}</p>${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}<p>Saffron Table</p>`;
  await c.query(
    `INSERT INTO email_outbox (notification_id, event_type, recipient, subject, body_text, body_html)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [rows[0]!.id, opts.eventType, opts.user.email, `Saffron Table: ${opts.title}`, text, html],
  );
}

/** Notifies every active admin (alerts and digests). */
export async function notifyAdmins(c: pg.PoolClient, opts: { eventType: string; title: string; body: string }): Promise<number> {
  const { rows } = await c.query<{ id: number; email: string; full_name: string }>(
    `SELECT id, email, full_name FROM users WHERE role = 'ADMIN' AND is_active ORDER BY id`,
  );
  for (const a of rows) await notifyUser(c, { user: { id: a.id, email: a.email, fullName: a.full_name }, ...opts });
  return rows.length;
}
