import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OutlookPlan, PlanStatus } from '@rr/shared';
import type { Forecast } from '@/lib/types';
import { api } from '@/lib/api';
import { formatDayShort } from '@/lib/format';
import { Button, Card, CardHeader, ErrorAlert, Meter, Table, Td, cn } from '@/components/ui';

export function LocalFactors({ f }: { f: Forecast }) {
  const [index, setIndex] = useState(0);
  const client = useQueryClient();
  const service = f.slots[index] ?? f.slots[0];
  const update = useMutation({
    mutationFn: (body: unknown) => api('/admin/forecast/adjustment', { method: 'PUT', body }),
    onSuccess: async () => {
      await Promise.all(['forecast', 'intelligence'].map((key) => client.invalidateQueries({ queryKey: [key] })));
    },
  });
  if (!service) return null;
  return (
    <details className="rounded-xl border border-slate-200 bg-white p-5 text-sm">
      <summary className="cursor-pointer font-semibold">
        Local events, holidays and weather · {f.slots.filter((s) => s.adjustment).length} adjustments
      </summary>
      <p className="my-3 text-slate-600">
        Enter your own estimate of extra or fewer walk-in parties. This affects the shared forecast and alerts. Save zero to remove.
        Confirmed bookings stay unchanged.
      </p>
      <form
        key={service.date + service.shift + JSON.stringify(service.adjustment)}
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          update.mutate({ date: service.date, shift: service.shift, parties: Number(data.get('parties')), reason: data.get('reason') });
        }}
      >
        <label>
          Service
          <select
            className="mt-1 block rounded-lg border border-slate-300 p-2"
            value={index}
            onChange={(e) => {
              update.reset();
              setIndex(+e.target.value);
            }}
          >
            {f.slots.map((s, i) => (
              <option key={i} value={i}>
                {formatDayShort(s.date)} {s.shift.toLowerCase()}{' '}
                {s.adjustment ? '· ' + s.adjustment.reason + ' ' + s.adjustment.parties : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          Factor
          <select name="reason" className="mt-1 block rounded-lg border border-slate-300 p-2" defaultValue={service.adjustment?.reason}>
            {['Holiday', 'Festival', 'Local event', 'Weather'].map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label>
          Change in parties
          <input
            type="number"
            min={-100}
            max={100}
            required
            name="parties"
            defaultValue={service.adjustment?.parties ?? 0}
            className="mt-1 block rounded-lg border border-slate-300 px-3 py-2"
          />
        </label>
        <Button type="submit" loading={update.isPending}>
          Save adjustment
        </Button>
      </form>
      {update.error && <ErrorAlert error={update.error} />}
      {update.isSuccess && (
        <p role="status" className="mt-2 text-brand-700">
          Forecast updated.
        </p>
      )}
    </details>
  );
}

export function Kitchen({ f }: { f: Forecast }) {
  const [period, setPeriod] = useState('week');
  const slot = f.slots.find((s) => s.date + s.shift === period);
  const portions = (n: number) =>
    slot
      ? Math.round((n * slot.expectedParties) / Math.max(1, f.trend.last28Parties))
      : Math.round((n * f.totals.expectedParties) / Math.max(1, f.trend.last28Parties));
  return (
    <Card>
      <CardHeader
        title="Prep by service"
        description="Portions estimated from the last 28 days’ item mix and projected parties."
        action={
          <select
            className="rounded-lg border border-slate-200 p-2 text-sm"
            aria-label="Prep period"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          >
            <option value="week">Full week</option>
            {f.slots.map((s) => (
              <option key={s.date + s.shift} value={s.date + s.shift}>
                {formatDayShort(s.date)} {s.shift.toLowerCase()}
              </option>
            ))}
          </select>
        }
      />
      <div className="space-y-3 px-5 pb-5">
        {f.topItems.map((it) => (
          <div key={it.name}>
            <div className="mb-1 flex justify-between text-sm">
              <span>{it.name}</span>
              <strong>≈ {portions(it.last28Quantity)}</strong>
            </div>
            <Meter
              value={portions(it.last28Quantity)}
              max={Math.max(1, portions(f.topItems[0]!.last28Quantity))}
              label={it.name + ' estimated portions'}
            />
          </div>
        ))}
      </div>
    </Card>
  );
}

export function Planner({ f }: { f: Forecast }) {
  const peak = f.slots.reduce((best, s) => (s.utilizationPercent > best.utilizationPercent ? s : best), f.slots[0]!);
  const [idx, setIdx] = useState(f.slots.indexOf(peak));
  const s = f.slots[idx] ?? peak;
  const [extra, setExtra] = useState(0);
  const [staff, setStaff] = useState<number | null>(null);
  const [load, setLoad] = useState<number | null>(null);
  if (!s) return null;
  const available = staff ?? s.assigned;
  const adjusted = Math.round(s.expectedReservations * (1 + extra / 100)) + s.expectedWalkIns;
  const projected = Math.max(s.peakBooked, adjusted / f.turns[s.shift]);
  const pct = load ?? (f.activeTables ? Math.round((100 * projected) / f.activeTables) : 0);
  const tables = load === null ? Math.ceil(projected) : Math.ceil((f.activeTables * load) / 100);
  const needed = Math.ceil(tables / 4),
    gap = Math.max(0, needed - available);
  return (
    <Card>
      <CardHeader title="Staffing simulator" description="Test demand or staffing changes without changing the roster." />
      <div className="grid gap-5 px-5 pb-5 md:grid-cols-2">
        <div className="space-y-3 text-sm">
          <select
            aria-label="Service to simulate"
            className="w-full rounded-lg border border-slate-200 p-2"
            value={f.slots.indexOf(s)}
            onChange={(e) => {
              setIdx(Number(e.target.value));
              setStaff(null);
              setLoad(null);
              setExtra(0);
            }}
          >
            {f.slots.map((x, i) => (
              <option key={i} value={i}>
                {formatDayShort(x.date)} · {x.shift.toLowerCase()} · {x.utilizationPercent}%
              </option>
            ))}
          </select>
          <label className="block">
            Reservation increase · +{extra}%
            <input
              className="block w-full accent-brand-700"
              type="range"
              min={0}
              max={100}
              step={5}
              value={extra}
              onChange={(e) => {
                setExtra(Number(e.target.value));
                setLoad(null);
              }}
            />
          </label>
          <label className="block">
            Peak load · {pct}%
            <input
              className="block w-full accent-brand-700"
              type="range"
              min={0}
              max={Math.max(100, pct)}
              value={pct}
              onChange={(e) => {
                setExtra(0);
                setLoad(Number(e.target.value));
              }}
            />
          </label>
          <label className="block">
            Available waiters · {available}
            <input
              className="block w-full accent-brand-700"
              type="range"
              min={0}
              max={Math.max(5, f.activeWaiters, needed + 2)}
              value={available}
              onChange={(e) => setStaff(Number(e.target.value))}
            />
          </label>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setExtra(0);
              setStaff(null);
              setLoad(null);
            }}
          >
            Reset scenario
          </Button>
        </div>
        <div className="rounded-2xl bg-brand-50 p-5 text-sm text-brand-900">
          <p className="mb-4 font-semibold">
            {formatDayShort(s.date)} · {s.shift.toLowerCase()} · {f.activeTables} active tables
          </p>
          <div className="grid grid-cols-3 gap-2">
            {[
              ['Tables needed', tables],
              ['Waiters', needed],
              ['Shortfall', gap],
            ].map(([name, n]) => (
              <div key={name}>
                <strong className="block text-2xl">{n}</strong>
                {name}
              </div>
            ))}
          </div>
          <p className="mt-5">
            {tables > f.activeTables ? 'Demand exceeds table capacity. Stagger arrivals. ' : ''}
            {!tables
              ? 'Choose a peak load to test staffing.'
              : gap
                ? `Arrange ${gap} more waiter${gap === 1 ? '' : 's'}. Current coverage supports ${available * 4} tables.`
                : 'The simulated roster covers this load.'}
          </p>
          <p className="mt-3 text-xs">
            One waiter per four tables. Starting coverage uses assignments at {s.peakTime}. Confirm actual availability. Adjusting peak load
            overrides the booking scenario.
          </p>
        </div>
      </div>
    </Card>
  );
}

export function Actions({ plan }: { plan: OutlookPlan }) {
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: ({ id, status }: { id: string; status: PlanStatus }) =>
      api('/admin/forecast/actions/' + id, { method: 'PATCH', body: { status } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['forecast'] }),
  });
  return (
    <Card>
      <CardHeader
        title="AI Action Centre"
        description="Track this outlook’s recommendations. Updating a status does not change bookings, notify guests or schedule staff."
      />
      <div className="space-y-3 px-5 pb-5">
        {update.error && <ErrorAlert error={update.error} />}
        {!plan.actions.length && <p className="text-sm text-slate-500">No outstanding recommendations for this forecast.</p>}
        {plan.actions.map((a) => (
          <div
            key={a.id}
            className={cn(
              'flex flex-wrap items-center justify-between gap-3 rounded-xl border-l-4 bg-slate-50 p-4',
              a.severity === 'critical' ? 'border-orange-500' : a.severity === 'warning' ? 'border-amber-400' : 'border-brand-500',
            )}
          >
            <div className="min-w-[min(100%,16rem)] flex-1">
              <p className="font-semibold">{a.title}</p>
              <p className="mt-1 text-sm text-slate-600">{a.detail}</p>
            </div>
            <select
              aria-label={'Status for ' + a.title}
              disabled={update.isPending}
              value={a.status}
              onChange={(e) => update.mutate({ id: a.id, status: e.target.value as PlanStatus })}
              className="rounded-lg border border-slate-200 bg-white p-2 text-sm"
            >
              <option value="open">Open</option>
              <option value="accepted">Accepted</option>
              <option value="completed">Completed</option>
              <option value="dismissed">Dismissed</option>
            </select>
          </div>
        ))}
      </div>
    </Card>
  );
}

export function Accuracy({ plan }: { plan: OutlookPlan }) {
  return (
    <Card>
      <CardHeader
        title="Forecast accuracy"
        description="Seven-day-ahead party estimates compared with recorded demand. Only days with a saved forecast count."
      />
      {plan.accuracy.length ? (
        <Table head={['Week of', 'Days', 'Predicted', 'Recorded', 'Avg. absolute error per day']}>
          {plan.accuracy.map((w) => (
            <tr key={w.week}>
              <Td>{formatDayShort(w.week)}</Td>
              <Td>{w.days}</Td>
              <Td>{w.predicted}</Td>
              <Td>{w.actual}</Td>
              <Td>{w.meanError} parties</Td>
            </tr>
          ))}
        </Table>
      ) : (
        <p className="px-5 pb-5 text-sm text-slate-500">Comparisons start after the first seven-day forecast has elapsed.</p>
      )}
    </Card>
  );
}
