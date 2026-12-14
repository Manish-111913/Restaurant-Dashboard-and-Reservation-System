import { DateTime } from 'luxon';
import type { RestaurantSettings } from '../modules/settings.js';
import { unprocessable } from './errors.js';

/**
 * All restaurant time maths uses an explicit IANA zone via Luxon (D8 rule 3).
 * Never the machine timezone, never a hardcoded offset.
 */

/** ISO 8601 with the restaurant's explicit offset, e.g. 2026-12-20T19:00:00.000+05:30. */
export const toZonedIso = (d: Date | null | undefined, zone: string): string | null =>
  d ? DateTime.fromJSDate(d, { zone }).toISO() : null;

/** Parse restaurant-local date + time strictly. Throws 422 on impossible dates (e.g. 2026-02-30). */
export function parseLocalDateTime(date: string, time: string, zone: string): DateTime {
  const dt = DateTime.fromISO(`${date}T${time}`, { zone });
  // Round-trip check rejects invalid calendar dates and DST-gap times.
  if (!dt.isValid || dt.toFormat('yyyy-MM-dd') !== date || dt.toFormat('HH:mm') !== time) {
    throw unprocessable('INVALID_DATE_TIME', `${date} ${time} is not a valid date and time`);
  }
  return dt;
}

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
};

/** Latest valid start = closing − duration (computed, never hardcoded; D2 rule 4). */
export const latestStartMinutes = (s: RestaurantSettings, durationMinutes: number) => minutesOf(s.closingTime) - durationMinutes;

export const formatMinutes = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Validates a booking start against D2: slot boundary, opening hours, closing time
 * (using this reservation's own duration), minimum notice, and maximum advance window.
 * Returns [start, end) as JS Dates.
 */
export function validateBookingWindow(
  start: DateTime,
  durationMinutes: number,
  s: RestaurantSettings,
  now: Date,
): { startsAt: Date; endsAt: Date } {
  const startMin = start.hour * 60 + start.minute;
  if (start.second !== 0 || startMin % s.slotMinutes !== 0) {
    throw unprocessable('INVALID_SLOT', `Bookings start on ${s.slotMinutes}-minute slots`);
  }
  const latest = latestStartMinutes(s, durationMinutes);
  if (startMin < minutesOf(s.openingTime) || startMin > latest) {
    throw unprocessable(
      'OUTSIDE_OPENING_HOURS',
      `Bookings must start between ${s.openingTime} and ${formatMinutes(latest)} so they end by ${s.closingTime}`,
    );
  }
  const nowDt = DateTime.fromJSDate(now);
  if (start < nowDt.plus({ minutes: s.minLeadMinutes })) {
    throw unprocessable('TOO_SOON', `Bookings need at least ${s.minLeadMinutes} minutes' notice`);
  }
  if (start > nowDt.plus({ days: s.maxAdvanceDays })) {
    throw unprocessable('TOO_FAR_AHEAD', `Bookings can be made at most ${s.maxAdvanceDays} days ahead`);
  }
  return { startsAt: start.toJSDate(), endsAt: start.plus({ minutes: durationMinutes }).toJSDate() };
}

/** Half-open [start, end) UTC instants of a restaurant-local calendar month (D6 rule 2). */
export function monthBounds(year: number, month: number, zone: string) {
  const start = DateTime.fromObject({ year, month, day: 1 }, { zone });
  const end = start.plus({ months: 1 });
  return {
    start: start.toJSDate(),
    end: end.toJSDate(),
    firstDay: start.toISODate()!,
    lastDay: end.minus({ days: 1 }).toISODate()!,
    daysInMonth: start.daysInMonth!,
  };
}
