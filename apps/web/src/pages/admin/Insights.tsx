import { useState } from 'react';
import { Intelligence } from './Intelligence';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, Area, AreaChart } from 'recharts';
import { api } from '@/lib/api';
import { formatDayShort, formatMoney, formatMoneyShort } from '@/lib/format';
import type { Forecast, ForecastResponse, ForecastSlot, LoadLevel } from '@/lib/types';
import { Badge, Button, Card, CardHeader, ErrorAlert, KpiCard, Loading, Meter, PageHeader, Table, Td, Tabs, cn } from '@/components/ui';
import {
  IconAlert,
  IconBolt,
  IconChart,
  IconCheck,
  IconInfo,
  IconRefresh,
  IconSparkles,
  IconTrendUp,
  IconUsers,
  IconUtensils,
} from '@/components/icons';

const SERIES_1 = 'var(--color-series-1)';
const SERIES_2 = 'var(--color-series-2)';

const LEVEL: Record<LoadLevel, { label: string; cell: string; tone: 'slate' | 'brand' | 'amber' | 'accent' }> = {
  QUIET: { label: 'Quiet', cell: 'bg-slate-50 text-slate-600 border-slate-200', tone: 'slate' },
  NORMAL: { label: 'Normal', cell: 'bg-brand-50 text-brand-800 border-brand-100', tone: 'brand' },
  BUSY: { label: 'Busy', cell: 'bg-brand-200 text-brand-900 border-brand-300', tone: 'amber' },
  HIGH: { label: 'High', cell: 'bg-accent-500 text-white border-accent-600', tone: 'accent' },
};

export function InsightsPage() {
  const [view, setView] = useState<'forecast' | 'performance'>('forecast');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['forecast'], queryFn: () => api<ForecastResponse>('/admin/forecast') });
  if (q.isLoading) return <Loading label="Forecasting next week…" />;
  if (q.error) return <ErrorAlert error={q.error} />;
  const { forecast: f, ai } = q.data!;
  const trendPct = f.trend.rawRatio === null ? null : (f.trend.rawRatio - 1) * 100;
  const hasDemand = f.slots.some((s) => s.expectedParties > 0);
  const sparse = !hasDemand && !f.trend.last28Parties && !f.trend.previous28Parties;
  const salesKnown = Number(f.totals.expectedNetSales) > 0;
  const peak = [...f.slots].sort((a, b) => b.utilizationPercent - a.utilizationPercent)[0];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Insights"
        title={view === 'forecast' ? "Next week's load" : 'Operations and sales'}
        description={
          view === 'forecast'
            ? `Forecast for ${formatDayShort(f.window.from)} – ${formatDayShort(f.window.to)} · Alerts at ${f.thresholdPercent}% of table capacity`
            : 'Review completed sales, booking patterns and upcoming assignments.'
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
            <IconRefresh className="h-4 w-4" /> Recalculate
          </Button>
        }
      />

      <Tabs
        value={view}
        onChange={setView}
        tabs={[
          { value: 'forecast', label: 'Forecast' },
          { value: 'performance', label: ai.enabled ? 'Reports & Copilot' : 'Reports' },
        ]}
      />
      {view === 'performance' ? (
        <Intelligence enabled={ai.enabled} />
      ) : (
        <>
          {sparse && (
            <Card className="p-5">
              <h2 className="font-semibold">Waiting for booking history</h2>
              <p className="mt-1 text-sm text-slate-600">
                No bookings for the next seven days or recorded demand in the last eight complete weeks. Today’s activity appears in
                Reports. The forecast starts tomorrow and uses completed days for its baseline.
              </p>
            </Card>
          )}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="Expected parties"
              value={sparse ? '—' : f.totals.expectedParties}
              icon={<IconUsers className="h-5 w-5" />}
              hint={`${f.totals.onBooks} already booked`}
            />
            <KpiCard
              label="Expected guests"
              value={sparse ? '—' : f.totals.expectedCovers}
              icon={<IconUtensils className="h-5 w-5" />}
              tone="accent"
              hint={sparse ? 'Awaiting bookings' : `~${f.totals.expectedCancellations} cancellations likely`}
            />
            <KpiCard
              label="Forecast net sales"
              value={salesKnown ? formatMoneyShort(f.totals.expectedNetSales) : '—'}
              icon={<IconChart className="h-5 w-5" />}
              hint={salesKnown ? formatMoney(f.totals.expectedNetSales) : 'Needs demand and paid bills'}
            />
            <KpiCard
              label="Demand trend"
              value={trendPct === null ? '—' : `${trendPct >= 0 ? '+' : ''}${trendPct.toFixed(0)}%`}
              icon={<IconTrendUp className="h-5 w-5" />}
              tone="slate"
              hint={`${f.trend.last28Parties} parties in the last 28 days vs ${f.trend.previous28Parties}`}
            />
          </div>

          {ai.enabled && <BriefingCard briefing={ai.briefing} />}

          {!sparse && (
            <>
              <div className="grid gap-6 xl:grid-cols-3 xl:items-start">
                <Card className="xl:col-span-2">
                  <LoadChart f={f} />
                </Card>
                <Card>
                  <CardHeader title="Recommendations" />
                  <ul className="scroll-thin space-y-3 px-5 pb-5 xl:max-h-[352px] xl:overflow-y-auto">
                    {f.recommendations.map((r, i) => (
                      <li key={i} className="flex gap-3 rounded-xl border border-slate-100 p-3">
                        <span
                          className={cn(
                            'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
                            r.severity === 'critical'
                              ? 'bg-accent-100 text-accent-700'
                              : r.severity === 'warning'
                                ? 'bg-amber-100 text-amber-700'
                                : r.severity === 'success'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-brand-50 text-brand-700',
                          )}
                        >
                          {r.severity === 'critical' || r.severity === 'warning' ? (
                            <IconAlert className="h-4 w-4" />
                          ) : r.severity === 'success' ? (
                            <IconCheck className="h-4 w-4" />
                          ) : (
                            <IconInfo className="h-4 w-4" />
                          )}
                        </span>
                        <div>
                          <p className="text-sm font-semibold text-slate-900">{r.title}</p>
                          <p className="mt-0.5 text-sm text-slate-600">{r.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </Card>
              </div>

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
                            <th className="pr-2 text-left text-xs font-semibold text-slate-500">
                              {shift === 'LUNCH' ? 'Lunch' : 'Dinner'}
                            </th>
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
                      at {peak.utilizationPercent}% ({peak.expectedParties} parties, {peak.waitersNeeded} waiters needed; {f.activeWaiters}{' '}
                      active).
                    </p>
                  )}
                </div>
              </Card>
            </>
          )}
          {f.topItems.length > 0 && (
            <Card>
              <CardHeader title="Kitchen prep list" description="Expected portions next week, from the last 28 days' item mix" />
              <ul className="space-y-3 px-5 pb-5">
                {f.topItems.slice(0, 6).map((it) => (
                  <li key={it.name}>
                    <div className="mb-1 flex items-center justify-between text-sm">
                      <span className="font-medium text-slate-800">{it.name}</span>
                      <span className="tabular-nums text-slate-600">≈ {it.expectedQuantity}</span>
                    </div>
                    <Meter value={it.expectedQuantity} max={f.topItems[0]?.expectedQuantity ?? 1} label={`${it.name} expected portions`} />
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card>
            <details>
              <summary className="cursor-pointer px-5 py-4 text-sm font-semibold text-slate-700">How the forecast works</summary>
              <ul className="space-y-2 px-5 pb-5 text-sm text-slate-600">
                {f.method.map((m) => (
                  <li key={m} className="flex gap-2">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                    {m}
                  </li>
                ))}
                <li className="flex gap-2">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                  Cancellation rate over 8 weeks: {f.cancellationRatePercent}%. {f.activeTables} active tables, {f.turns.LUNCH} lunch and{' '}
                  {f.turns.DINNER} dinner turns.
                </li>
              </ul>
            </details>
            <div className="border-t border-slate-100 px-5 py-3 text-sm">
              <Link
                to="/admin/settings/automations"
                className="inline-flex items-center gap-1.5 font-medium text-brand-700 hover:underline"
              >
                <IconBolt className="h-4 w-4" /> High-load alert settings
              </Link>
            </div>
          </Card>
        </>
      )}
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
            : `Percentage of table-turns used; dashed line = ${f.thresholdPercent}% alert threshold`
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
                  <Td className="tabular-nums">{formatMoney(s.expectedNetSales)}</Td>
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
      <details className="px-5 py-3 text-xs text-slate-500">
        <summary className="cursor-pointer">What does Gemini receive?</summary>
        <p className="mt-2">
          Only forecast summaries, sales totals and menu items are shared when you generate a briefing. Guest names and contact details stay
          private.
        </p>
      </details>
    </Card>
  );
}
