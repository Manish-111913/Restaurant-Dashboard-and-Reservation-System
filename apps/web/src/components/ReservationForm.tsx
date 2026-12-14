import { useMemo } from 'react';
import type { PublicConfig } from '@rr/shared';
import { addDays, timeSlots, todayIn } from '@/lib/format';
import { Field, Input, Select } from './ui';

export interface SlotQuery {
  date: string;
  time: string;
  partySize: number;
}

/** Date / time / party-size pickers bounded by the restaurant's rules (the server re-validates all of them). */
export function SlotPicker({
  config,
  value,
  onChange,
  durationMinutes,
}: {
  config: PublicConfig;
  value: SlotQuery;
  onChange: (v: SlotQuery) => void;
  durationMinutes?: number;
}) {
  const today = todayIn(config.timezone);
  const slots = useMemo(
    () => timeSlots(config.openingTime, config.closingTime, durationMinutes ?? config.defaultDurationMinutes, config.slotMinutes),
    [config, durationMinutes],
  );
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <Field label="Date" htmlFor="slot-date">
        <Input
          id="slot-date"
          type="date"
          min={today}
          max={addDays(today, config.maxAdvanceDays)}
          value={value.date}
          onChange={(e) => onChange({ ...value, date: e.target.value })}
        />
      </Field>
      <Field label="Time" htmlFor="slot-time">
        <Select id="slot-time" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })}>
          {slots.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Guests" htmlFor="slot-party">
        <Select id="slot-party" value={value.partySize} onChange={(e) => onChange({ ...value, partySize: Number(e.target.value) })}>
          {Array.from({ length: Math.max(config.maxPartySize, 1) }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n} {n === 1 ? 'guest' : 'guests'}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

/** First bookable slot: today at the next slot after the minimum notice, else tomorrow at opening. */
export function defaultSlot(config: PublicConfig): SlotQuery {
  const today = todayIn(config.timezone);
  const slots = timeSlots(config.openingTime, config.closingTime, config.defaultDurationMinutes, config.slotMinutes);
  const nowLocal = new Intl.DateTimeFormat('en-GB', {
    timeZone: config.timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date());
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const next = slots.find((s) => toMin(s) >= toMin(nowLocal) + config.minLeadMinutes);
  const fallback = slots.find((s) => s >= '19:00') ?? slots[0] ?? '19:00';
  return next ? { date: today, time: next, partySize: 2 } : { date: addDays(today, 1), time: fallback, partySize: 2 };
}
