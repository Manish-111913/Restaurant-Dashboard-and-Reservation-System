import { useState } from 'react';
import { Intelligence } from './Intelligence';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, Area, AreaChart } from 'recharts';
import { api } from '@/lib/api';
import { formatDayShort, formatMoney, formatMoneyShort } from '@/lib/format';
import type { Forecast, ForecastResponse, ForecastSlot, LoadLevel } from '@/lib/types';
import { Badge, Button, Card, CardHeader, ErrorAlert, KpiCard, Loading, PageHeader, Table, Td, Tabs, cn } from '@/components/ui';
import { IconBolt, IconChart, IconRefresh, IconSparkles, IconTrendUp, IconUsers, IconUtensils } from '@/components/icons';

const SERIES_1 = 'var(--color-series-1)';
const SERIES_2 = 'var(--color-series-2)';

const LEVEL: Record<LoadLevel, { label: string; cell: string; tone: 'slate' | 'brand' | 'amber' | 'accent' }> = {
  QUIET: { label: 'Quiet', cell: 'bg-slate-50 text-slate-600 border-slate-200', tone: 'slate' },
  NORMAL: { label: 'Normal', cell: 'bg-brand-50 text-brand-800 border-brand-100', tone: 'brand' },
  BUSY: { label: 'Busy', cell: 'bg-brand-200 text-brand-900 border-brand-300', tone: 'amber' },
  HIGH: { label: 'High', cell: 'bg-accent-500 text-white border-accent-600', tone: 'accent' },
};

import { Copilot } from './Copilot';
import { Actions, Accuracy, Kitchen, LocalFactors, Planner } from './Planner';

const views = ['Weekly outlook', 'Demand', 'Staff', 'Kitchen', 'Revenue', 'AI Action Centre'];
export function InsightsPage() {
  const [view, setView] = useState('Weekly outlook');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['forecast'], queryFn: () => api<ForecastResponse>('/admin/forecast'), refetchInterval: 60000 });
  if (q.isLoading) return <Loading label="Preparing outlook..." />;
  if (!q.data) return <ErrorAlert error={q.error} />;
  const { forecast: f, plan, today, ai } = q.data;
  const hasDemand = f.totals.expectedParties > 0;
  const sparse = !hasDemand && !f.trend.last28Parties && !f.trend.previous28Parties;
  const peak = [...f.slots].sort((a, b) => b.utilizationPercent - a.utilizationPercent || b.expectedParties - a.expectedParties)[0];
  const gap = Math.max(0, ...f.slots.map((s) => s.waitersNeeded - s.assigned));
  const salesKnown = Number(f.totals.expectedNetSales) > 0;
  const partial = f.slots.some((s) => s.expectedParties && !s.salesEvidence);
  const expected = f.slots.reduce((a, s) => a + s.arrivalEstimate, 0);
  const weekly = view === 'Weekly outlook';
  const demand = view === 'Demand';
  const open = plan.actions.filter((a) => a.status === 'open' || a.status === 'accepted');
  return (
    <div className="space-y-5 pb-16">
      <PageHeader
        eyebrow="Saffron Intelligence"
        title={weekly ? "Next week's load" : view}
        description={
          weekly || demand
            ? formatDayShort(f.window.from) +
              ' – ' +
              formatDayShort(f.window.to) +
              ' · ' +
              (f.demo ? 'Demo data · Low confidence' : !peak || !hasDemand ? 'Limited history' : peak.confidence + ' confidence at peak')
            : undefined
        }
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void q.refetch();
              void qc.invalidateQueries({ queryKey: ['intelligence'] });
            }}
            loading={q.isFetching}
          >
            <IconRefresh className="h-4 w-4" />
            Recalculate
          </Button>
        }
      />
      <nav aria-label="Insight sections" className="flex flex-wrap gap-1 rounded-2xl border border-slate-200 bg-white p-1.5">
        {views.map((v) => (
          <button
            key={v}
            aria-pressed={v === view}
            onClick={() => setView(v)}
            className={cn(
              'grow rounded-xl px-3 py-2 text-sm font-semibold',
              v === view ? 'bg-brand-700 text-white' : 'text-slate-600 hover:bg-brand-50',
            )}
          >
            {v}
            {v === 'AI Action Centre' && open.length > 0 ? ' (' + open.length + ')' : ''}
          </button>
        ))}
      </nav>
      {q.error && <ErrorAlert error={q.error} />}
      {weekly && (
        <>
          {sparse ? (
            <Card className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-sm text-slate-500">Today's net sales</p>
                  <p className="text-3xl font-semibold">{formatMoney(today.sales)}</p>
                  <p className="text-sm text-slate-500">{today.bills} paid bills</p>
                </div>
                <div className="max-w-lg text-sm">
                  <h2 className="mb-1 font-semibold">Your first forecast</h2>
                  <p>New bookings appear on refresh. Today's completed sales enter the historical baseline tomorrow.</p>
                </div>
                <Button variant="outline" onClick={() => setView('Revenue')}>
                  View sales
                </Button>
              </div>
            </Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <KpiCard
                label="Expected guests"
                value={f.totals.expectedCovers}
                icon={<IconUsers className="h-5 w-5" />}
                hint={f.totals.expectedParties + ' parties · ' + f.totals.onBooks + ' booked'}
              />
              <KpiCard
                label="Forecast net sales"
                value={salesKnown ? formatMoneyShort(f.totals.expectedNetSales) : '—'}
                icon={<IconChart className="h-5 w-5" />}
                hint={
                  !salesKnown
                    ? 'Needs paid bill history'
                    : partial
                      ? 'Partial · missing shift data'
                      : formatMoney(f.totals.expectedNetSales)
                }
              />
              <KpiCard
                label="Peak table load"
                value={peak ? peak.utilizationPercent + '%' : '—'}
                icon={<IconTrendUp className="h-5 w-5" />}
                hint={peak ? formatDayShort(peak.date) + ' ' + peak.shift.toLowerCase() : ''}
              />
              <KpiCard label="Extra waiters" value={gap} icon={<IconUtensils className="h-5 w-5" />} hint="Largest assignment gap" />
            </div>
          )}
          {!sparse && (
            <div className="grid gap-5 xl:grid-cols-3">
              <Card className="xl:col-span-2 min-w-0">
                <LoadChart f={f} />
              </Card>
              <Card>
                <CardHeader title="Recommendations" />
                <div className="space-y-3 px-5 pb-5">
                  {open.slice(0, 2).map((a) => (
                    <div key={a.id} className="rounded-xl bg-slate-50 p-3 text-sm">
                      <strong>{a.title}</strong>
                      <p className="mt-1 text-slate-600">{a.detail}</p>
                    </div>
                  ))}
                  {!open.length && <p className="text-sm">No pending actions.</p>}
                  <Button size="sm" variant="outline" onClick={() => setView('AI Action Centre')}>
                    Review actions
                  </Button>
                </div>
              </Card>
            </div>
          )}
          {hasDemand && (
            <Card>
              <CardHeader
                title="Service grid"
                description="Expected table use by service"
                action={
                  hasDemand && (
                    <ul className="flex flex-wrap gap-2 text-xs" aria-label="Load levels">
                      {(Object.keys(LEVEL) as LoadLevel[]).map((l) => (
                        <li key={l} className={cn('rounded-md border px-2 py-0.5', LEVEL[l].cell)}>
                          {LEVEL[l].label}
                        </li>
                      ))}
                    </ul>
                  )
                }
              />
              <div className="overflow-x-auto px-5 pb-5">
                {!hasDemand ? (
                  <p className="text-sm text-slate-600">No demand projected yet. This grid fills in as bookings and sales come in.</p>
                ) : (
                  <table className="w-full min-w-[720px] border-separate border-spacing-1.5 text-sm">
                    <thead>
                      <tr>
                        <th className="w-20" />
                        {f.days.map((d) => (
                          <th key={d.date} className="text-center text-xs font-semibold text-slate-500">
                            {formatDayShort(d.date)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(['LUNCH', 'DINNER'] as const).map((shift) => (
                        <tr key={shift}>
                          <th className="pr-2 text-left text-xs font-semibold text-slate-500">{shift === 'LUNCH' ? 'Lunch' : 'Dinner'}</th>
                          {f.days.map((d) => {
                            const s = f.slots.find((x) => x.date === d.date && x.shift === shift);
                            return <td key={d.date}>{s ? <GridCell s={s} /> : null}</td>;
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {peak && peak.utilizationPercent > 0 && (
                  <p className="mt-3 text-sm text-slate-600">
                    Busiest:{' '}
                    <strong>
                      {formatDayShort(peak.date)} {peak.shift.toLowerCase()}
                    </strong>{' '}
                    at {peak.utilizationPercent}% ({peak.expectedParties} parties, {peak.waitersNeeded} waiters needed, {peak.assigned}{' '}
                    assigned).
                  </p>
                )}
              </div>
            </Card>
          )}
          {ai.enabled && !sparse && <BriefingCard briefing={ai.briefing} />}
        </>
      )}
      {demand && (
        <>
          <Card>
            <CardHeader
              title="Service estimates"
              description={
                'Planning for ' +
                f.totals.expectedParties +
                ' parties · ' +
                expected +
                ' estimated arrivals after historical losses. Bookings stay protected.'
              }
            />
            <div className="overflow-auto px-4 pb-4">
              <Table head={['Service', 'Baseline', 'Booked', 'Walk-ins', 'Load', 'Peak bookings', 'Weeks', 'Error¹', 'Confidence']}>
                {f.slots.map((s) => (
                  <tr key={s.date + s.shift}>
                    <Td>
                      {formatDayShort(s.date)} {s.shift.toLowerCase()}
                    </Td>
                    <Td>{s.historyWeeks ? s.baseline : '—'}</Td>
                    <Td>{s.onBooks}</Td>
                    <Td>{s.expectedWalkIns}</Td>
                    <Td>{s.utilizationPercent}%</Td>
                    <Td>{s.peakBooked ? s.peakBooked + ' at ' + s.peakTime : '—'}</Td>
                    <Td>{s.historyWeeks}</Td>
                    <Td>{s.validationError ?? '—'}</Td>
                    <Td>{s.confidence}</Td>
                  </tr>
                ))}
              </Table>
            </div>
            <p className="px-5 pb-4 text-xs text-slate-500">
              ¹ Average error in parties when testing earlier weeks against the following week. Attendance estimates use cancellation and
              no-show rates separately once each has ten observations.
            </p>
          </Card>
          <LocalFactors f={f} />
          <Accuracy plan={plan} />
          <Intelligence key="demand" sections={['attendance', 'guests']} />
          <details className="rounded-xl bg-white p-4 text-sm">
            <summary className="cursor-pointer">Forecast inputs</summary>
            <ul className="mt-3 list-disc space-y-1 pl-5">
              {f.method.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
            <p className="mt-2">
              {f.durationSamples} completed dining times · {f.diningMinutes} minutes per turn (
              {f.durationSamples >= 10 ? 'historical median' : 'configured duration'}) · {f.cancellationRatePercent}% cancelled ·{' '}
              {f.noShowPercent === null ? 'no recorded outcomes' : f.noShowPercent + '% no-shows'}
            </p>
          </details>
        </>
      )}
      {view === 'Staff' && (
        <>
          <Planner f={f} />
          <Card>
            <CardHeader
              title="Coverage by service"
              description="Assignment counts at the busiest booked time, or the service midpoint when unbooked."
            />
            <Table head={['Day', 'Service', 'Time', 'Assigned', 'Required', 'Gap']}>
              {f.slots.map((s) => (
                <tr key={s.date + s.shift}>
                  <Td>{formatDayShort(s.date)}</Td>
                  <Td>{s.shift}</Td>
                  <Td>{s.peakTime}</Td>
                  <Td>{s.assigned}</Td>
                  <Td>{s.waitersNeeded}</Td>
                  <Td>{Math.max(0, s.waitersNeeded - s.assigned)}</Td>
                </tr>
              ))}
            </Table>
          </Card>
          <Intelligence key="staff" sections={['staff', 'tables']} />
        </>
      )}
      {view === 'Kitchen' && (
        <>
          {f.trend.last28Parties > 0 && f.topItems.length > 0 && <Kitchen f={f} />}
          <Intelligence key="menu" sections={['menu']} />
        </>
      )}
      {view === 'Revenue' && <Intelligence key="sales" sections={['sales', 'days']} />}
      {view === 'AI Action Centre' && (
        <>
          <Actions plan={plan} />
          <Link to="/admin/settings/automations" className="inline-flex items-center gap-2 text-sm font-semibold text-brand-700">
            <IconBolt className="h-4 w-4" />
            High-load alert settings
          </Link>
        </>
      )}
      {ai.enabled && <Copilot />}
    </div>
  );
}
function GridCell({ s }: { s: ForecastSlot }) {
  const l = LEVEL[s.level];
  return (
    <div
      className={cn('rounded-xl border px-2 py-2 text-center', l.cell)}
      title={`${s.expectedParties} parties (${s.onBooks} booked) of ${s.capacity} table-turns · ${s.waitersNeeded} waiters · confidence ${s.confidence}`}
    >
      <p className="text-base font-bold tabular-nums">{s.utilizationPercent}%</p>
      <p className="text-[11px] opacity-80">
        {s.expectedParties} parties · {l.label}
      </p>
    </div>
  );
}

function LoadChart({ f }: { f: Forecast }) {
  const [view, setView] = useState<'chart' | 'history' | 'table'>('chart');
  const rows = f.days.map((d) => {
    const lunch = f.slots.find((s) => s.date === d.date && s.shift === 'LUNCH');
    const dinner = f.slots.find((s) => s.date === d.date && s.shift === 'DINNER');
    return {
      day: formatDayShort(d.date),
      lunch: lunch?.utilizationPercent ?? 0,
      dinner: dinner?.utilizationPercent ?? 0,
      lunchS: lunch,
      dinnerS: dinner,
    };
  });
  const history = [
    ...f.history.map((h) => ({ day: formatDayShort(h.date), actual: h.parties, forecast: null as number | null })),
    ...f.days.map((d) => ({ day: formatDayShort(d.date), actual: null as number | null, forecast: d.expectedParties })),
  ];
  return (
    <>
      <CardHeader
        title={view === 'history' ? 'Parties per day: last 4 weeks and next week' : 'Service load vs capacity'}
        description={
          view === 'history'
            ? 'Actual (reservations + walk-ins) then forecast'
            : `Estimated table load · dashed line at ${f.thresholdPercent}% alert threshold`
        }
        action={
          <Tabs
            value={view}
            onChange={setView}
            tabs={[
              { value: 'chart', label: 'Load' },
              { value: 'history', label: 'Trend' },
              { value: 'table', label: 'Table' },
            ]}
          />
        }
      />
      <div className="px-3 pb-4">
        {view !== 'table' && (
          <ul className="mb-2 flex gap-4 px-2 text-xs text-slate-600" aria-hidden>
            <li className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SERIES_1 }} />
              {view === 'history' ? 'Actual' : 'Lunch'}
            </li>
            <li className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SERIES_2 }} />
              {view === 'history' ? 'Forecast' : 'Dinner'}
            </li>
          </ul>
        )}
        {view === 'chart' && (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} barGap={2} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="day" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis
                  tick={{ fontSize: 12, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  unit="%"
                  domain={[0, (max: number) => Math.max(100, max)]}
                />
                <Tooltip
                  cursor={{ fill: '#f1f5f9' }}
                  formatter={(v, name) => [`${v}%`, name === 'lunch' ? 'Lunch' : 'Dinner']}
                  contentStyle={{ borderRadius: 12, borderColor: '#e2e8f0', fontSize: 12 }}
                />
                <ReferenceLine y={f.thresholdPercent} stroke="#334155" strokeDasharray="4 4" />
                <Bar dataKey="lunch" fill={SERIES_1} radius={[4, 4, 0, 0]} maxBarSize={28} />
                <Bar dataKey="dinner" fill={SERIES_2} radius={[4, 4, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
        {view === 'history' && (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={history} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} interval={4} />
                <YAxis tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip contentStyle={{ borderRadius: 12, borderColor: '#e2e8f0', fontSize: 12 }} />
                <Area
                  type="monotone"
                  dataKey="actual"
                  name="Actual"
                  stroke={SERIES_1}
                  strokeWidth={2}
                  fill={SERIES_1}
                  fillOpacity={0.12}
                  connectNulls={false}
                />
                <Area
                  type="monotone"
                  dataKey="forecast"
                  name="Forecast"
                  stroke={SERIES_2}
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  fill={SERIES_2}
                  fillOpacity={0.1}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
        {view === 'table' && (
          <div className="px-2">
            <Table head={['Day', 'Service', 'On books', 'Expected', 'Guests', 'Capacity', 'Load', 'Waiters', 'Net sales', 'Confidence']}>
              {f.slots.map((s) => (
                <tr key={s.date + s.shift}>
                  <Td>{formatDayShort(s.date)}</Td>
                  <Td>{s.shift === 'LUNCH' ? 'Lunch' : 'Dinner'}</Td>
                  <Td className="tabular-nums">{s.onBooks}</Td>
                  <Td className="tabular-nums">
                    {s.expectedReservations} + {s.expectedWalkIns} walk-in
                  </Td>
                  <Td className="tabular-nums">{s.expectedCovers}</Td>
                  <Td className="tabular-nums">{s.capacity}</Td>
                  <Td>
                    <Badge tone={LEVEL[s.level].tone}>
                      {s.utilizationPercent}% · {LEVEL[s.level].label}
                    </Badge>
                  </Td>
                  <Td className="tabular-nums">{s.waitersNeeded}</Td>
                  <Td className="tabular-nums">{s.salesEvidence ? formatMoney(s.expectedNetSales) : '—'}</Td>
                  <Td>{s.confidence}</Td>
                </tr>
              ))}
            </Table>
          </div>
        )}
      </div>
    </>
  );
}

function BriefingCard({ briefing }: { briefing: ForecastResponse['ai']['briefing'] }) {
  const qc = useQueryClient();
  const gen = useMutation({
    mutationFn: () => api<{ briefing: NonNullable<typeof briefing> }>('/admin/forecast/briefing', { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['forecast'] }),
  });
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 bg-gradient-to-br from-brand-700 to-brand-900 px-5 py-4 text-white">
        <div>
          <h2 className="flex items-center gap-2 font-semibold">
            <IconSparkles className="h-5 w-5" /> Weekly briefing
          </h2>
          <p className="mt-1 text-sm text-white/90">Gemini suggests staffing, kitchen prep and ways to fill quieter shifts.</p>
        </div>
        <Button variant="accent" onClick={() => gen.mutate()} loading={gen.isPending}>
          {briefing ? 'Regenerate' : 'Generate briefing'}
        </Button>
      </div>
      {gen.error && (
        <div className="p-4">
          <ErrorAlert error={gen.error} />
        </div>
      )}
      {briefing && (
        <div className="space-y-2 px-5 py-4 text-sm leading-relaxed text-slate-700">
          {briefing.content.split('\n').map((line, i) => {
            const label = line.trim().replace(/[*#:]/g, '').trim();
            if (!label) return null;
            return /^(Priorities|Staffing|Kitchen prep|Quiet shifts)$/i.test(label) ? (
              <h3 key={i} className="pt-2 font-semibold text-brand-800 first:pt-0">
                {label}
              </h3>
            ) : (
              <p key={i}>{line}</p>
            );
          })}
        </div>
      )}
    </Card>
  );
}
