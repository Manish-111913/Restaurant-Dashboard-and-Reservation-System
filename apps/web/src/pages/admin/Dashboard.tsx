import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDate, formatMoney, formatMoneyShort, todayIn } from '@/lib/format';
import type { AdminTable, Bill, MenuItem, MonthlyReport, ReportExtras, Reservation, StaffMember } from '@/lib/types';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  ErrorAlert,
  Field,
  Input,
  KpiCard,
  Loading,
  Meter,
  PageHeader,
  Select,
  StatusBadge,
  Table,
  Td,
  changePercent,
  cn,
} from '@/components/ui';
import {
  IconCalendar,
  IconChart,
  IconCheck,
  IconSettings,
  IconTable,
  IconUser,
  IconUtensils,
  IconChevronRight,
  IconFloor,
  IconReceipt,
  IconSparkles,
  IconUsers,
  IconX,
} from '@/components/icons';

// Categorical slots 1–2 of the app palette (teal / orange), checked with the dataviz validator.
const SERIES_1 = 'var(--color-series-1)';
const SERIES_2 = 'var(--color-series-2)';
const GRID = '#e2e8f0';
const AXIS = { fontSize: 12, fill: '#64748b' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Sequential ramp (one hue, light → dark) for the heatmap.
const HEAT = ['#f1f5f9', '#cbf5ec', '#98eadb', '#5dd5c3', '#2cb9a8', '#0d9488', '#0e645d'];

type Report = MonthlyReport & ReportExtras;

export function DashboardPage() {
  const config = useConfig().data;
  // Demo data is centred on November 2026 (the brief's report month); a real restaurant opens on the current month.
  const [period, setPeriod] = useState(() => {
    if (!config || config.demoAccounts) return { year: 2026, month: 11 };
    const [y, m] = todayIn(config.timezone).split('-').map(Number);
    return { year: y!, month: m! };
  });
  const report = useQuery({
    queryKey: ['report', period],
    queryFn: () => api<Report>('/admin/reports/monthly', { query: period }),
  });
  const bills = useQuery({
    queryKey: ['bills', 'dashboard', period],
    queryFn: () => api<{ bills: Bill[] }>('/bills', { query: { ...period, limit: 10 } }),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Overview"
        title="Dashboard"
        description="Monthly sales, bills and reservations. All dates are restaurant dates (IST)."
        action={
          <div className="flex items-end gap-2">
            <Field label="Month" htmlFor="d-month">
              <Select id="d-month" value={period.month} onChange={(e) => setPeriod({ ...period, month: Number(e.target.value) })}>
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Year" htmlFor="d-year">
              <Input
                id="d-year"
                type="number"
                min={2000}
                max={2100}
                className="w-24"
                value={period.year}
                onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) })}
              />
            </Field>
          </div>
        }
      />
      <GettingStarted />
      {report.isLoading ? (
        <Loading label="Building report…" />
      ) : report.error ? (
        <ErrorAlert error={report.error} />
      ) : (
        report.data && <ReportView r={report.data} recentBills={bills.data?.bills} />
      )}
    </div>
  );
}

function ReportView({ r, recentBills }: { r: Report; recentBills?: Bill[] }) {
  const k = r.kpis;
  const p = r.previous;
  const prevName = MONTHS[p.month - 1];
  const daily = r.dailySales.map((d) => ({ ...d, day: Number(d.date.slice(8)), net: Number(d.netSales) }));
  const resDaily = r.dailyReservations.map((d) => ({ ...d, day: Number(d.date.slice(8)) }));
  const maxWeekday = Math.max(...r.weekdayReservations.map((w) => Number(w.avgPerDay)), 0);
  const avgBill = k.bills.PAID.count ? Number(k.netSales) / k.bills.PAID.count : 0;
  const totalRes = k.confirmedReservations + k.cancelledReservations;
  const prevTotalRes = p.confirmedReservations + p.cancelledReservations;
  const cancelRate = totalRes ? (k.cancelledReservations / totalRes) * 100 : 0;
  const prevCancelRate = prevTotalRes ? (p.cancelledReservations / prevTotalRes) * 100 : 0;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Net sales"
          value={formatMoneyShort(k.netSales)}
          icon={<IconChart className="h-5 w-5" />}
          change={changePercent(Number(k.netSales), Number(p.netSales))}
          changeLabel={`vs ${prevName}`}
          hint={formatMoney(k.netSales)}
        />
        <KpiCard
          label="Paid bills"
          value={k.bills.PAID.count}
          icon={<IconReceipt className="h-5 w-5" />}
          tone="accent"
          change={changePercent(k.bills.PAID.count, p.paidBills)}
          changeLabel={`vs ${prevName}`}
          hint={`avg ${formatMoney(avgBill.toFixed(2))}`}
        />
        <KpiCard
          label="Confirmed reservations"
          value={k.confirmedReservations}
          icon={<IconCalendar className="h-5 w-5" />}
          change={changePercent(k.confirmedReservations, p.confirmedReservations)}
          changeLabel={`vs ${prevName}`}
        />
        <KpiCard
          label="Cancellation rate"
          value={`${cancelRate.toFixed(1)}%`}
          icon={<IconX className="h-5 w-5" />}
          tone="slate"
          hint={`${k.cancelledReservations} cancelled · ${prevName} ${prevCancelRate.toFixed(1)}%`}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <Card className="p-4">
          <p className="text-sm font-medium text-slate-500">Tax collected (GST)</p>
          <p className="mt-1 text-xl font-semibold tabular-nums">{formatMoney(k.taxCollected)}</p>
          <p className="text-xs text-slate-500">On PAID bills</p>
        </Card>
        <Card className="p-4">
          <p className="text-sm font-medium text-slate-500">Gross collections</p>
          <p className="mt-1 text-xl font-semibold tabular-nums">{formatMoney(k.grossCollections)}</p>
          <p className="text-xs text-slate-500">Net sales + tax</p>
        </Card>
        {(['PAID', 'UNPAID', 'VOIDED'] as const).map((s) => (
          <Card key={s} className="p-4">
            <div className="flex items-center justify-between">
              <StatusBadge status={s} />
              <span className="text-sm text-slate-500">{k.bills[s].count} bills</span>
            </div>
            <p className="mt-2 text-xl font-semibold tabular-nums">{formatMoney(k.bills[s].value)}</p>
            <p className="text-xs text-slate-500">gross value (incl. tax)</p>
          </Card>
        ))}
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <ChartCard
            title="Net sales by day"
            description="PAID bills by issue date. Days with no sales show as zero."
            table={
              <Table head={['Date', 'Net sales', 'Tax', 'Gross', 'Paid bills', 'All bills']}>
                {r.dailySales.map((d) => (
                  <tr key={d.date}>
                    <Td>{formatDate(d.date)}</Td>
                    <Td className="tabular-nums">{formatMoney(d.netSales)}</Td>
                    <Td className="tabular-nums">{formatMoney(d.tax)}</Td>
                    <Td className="tabular-nums">{formatMoney(d.gross)}</Td>
                    <Td>{d.paidBills}</Td>
                    <Td>{d.bills}</Td>
                  </tr>
                ))}
              </Table>
            }
          >
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={daily} margin={{ top: 8, right: 8, left: 8, bottom: 0 }} barCategoryGap={2}>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="day" tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} interval={1} />
                <YAxis tick={AXIS} tickLine={false} axisLine={false} tickFormatter={(v: number) => formatMoneyShort(v)} width={64} />
                <Tooltip
                  cursor={{ fill: '#f1f5f9' }}
                  formatter={(v) => [formatMoney(Number(v)), 'Net sales']}
                  labelFormatter={(_, p) => (p?.[0] ? formatDate((p[0].payload as { date: string }).date) : '')}
                />
                <Bar dataKey="net" name="Net sales" fill={SERIES_1} radius={[4, 4, 0, 0]} maxBarSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>
        </div>
        <TopItems items={r.topItems} />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="xl:col-span-2">
          <Heatmap heat={r.heatmap} />
        </div>
        <TodayPanel />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="Net sales by week"
            description="Weeks run Monday–Sunday and are clipped to the month. Partial weeks are flagged."
          />
          <Table head={['Week', 'Days', 'Net sales', 'Avg / day', 'Paid bills']}>
            {r.weeklySales.map((w) => (
              <tr key={w.firstDay}>
                <Td className="font-medium">
                  {w.label} {w.partial && <Badge tone="amber">partial</Badge>}
                </Td>
                <Td>{w.days}</Td>
                <Td className="tabular-nums">{formatMoney(w.netSales)}</Td>
                <Td className="tabular-nums">{formatMoney(w.avgDailyNetSales)}</Td>
                <Td>{w.paidBills}</Td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card>
          <CardHeader title="Net sales by waiter" description="Credited to the waiter stored on each bill when it was issued." />
          <Table head={['Waiter', 'Net sales', 'Paid bills', 'All bills']}>
            {r.waiterSales.map((w) => (
              <tr key={w.waiterId}>
                <Td className="font-medium">
                  {w.fullName} {!w.isActive && <Badge>inactive</Badge>}
                </Td>
                <Td className="tabular-nums">{formatMoney(w.netSales)}</Td>
                <Td>{w.paidBills}</Td>
                <Td>{w.bills}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>

      <ChartCard
        title="Reservations by day"
        description="By the reservation's current date and status. Cancelled bookings are shown separately."
        table={
          <Table head={['Date', 'Confirmed', 'Cancelled', 'Total']}>
            {r.dailyReservations.map((d) => (
              <tr key={d.date}>
                <Td>{formatDate(d.date)}</Td>
                <Td>{d.confirmed}</Td>
                <Td>{d.cancelled}</Td>
                <Td>{d.total}</Td>
              </tr>
            ))}
          </Table>
        }
      >
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={resDaily} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="day" tick={AXIS} tickLine={false} axisLine={{ stroke: GRID }} interval={1} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} allowDecimals={false} width={32} />
            <Tooltip
              cursor={{ fill: '#f1f5f9' }}
              labelFormatter={(_, p) => (p?.[0] ? formatDate((p[0].payload as { date: string }).date) : '')}
            />
            <Legend
              content={() => (
                <SeriesLegend
                  items={[
                    { label: 'Confirmed', color: SERIES_1 },
                    { label: 'Cancelled', color: SERIES_2 },
                  ]}
                />
              )}
            />
            <Bar dataKey="confirmed" name="Confirmed" stackId="r" fill={SERIES_1} stroke="#fff" strokeWidth={1} maxBarSize={18} />
            <Bar
              dataKey="cancelled"
              name="Cancelled"
              stackId="r"
              fill={SERIES_2}
              stroke="#fff"
              strokeWidth={1}
              radius={[4, 4, 0, 0]}
              maxBarSize={18}
            />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Busiest weekdays" description="Average confirmed bookings per day, for each weekday this month." />
          {r.weekdayReservations.every((w) => w.confirmed === 0) ? (
            <p className="px-5 pb-5 text-sm text-slate-500">No confirmed bookings this month yet.</p>
          ) : (
            <ul className="space-y-3 px-5 pb-5">
              {r.weekdayReservations.map((w) => {
                const avg = Number(w.avgPerDay);
                const busiest = maxWeekday > 0 && avg === maxWeekday;
                return (
                  <li key={w.isoWeekday} className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-3">
                    <span className="flex items-center gap-1.5 text-sm font-medium text-slate-800">{w.weekday}</span>
                    <div className="h-2.5 rounded-full bg-slate-100">
                      <div
                        className="h-2.5 rounded-full"
                        style={{ width: `${maxWeekday ? (avg / maxWeekday) * 100 : 0}%`, background: SERIES_1 }}
                      />
                    </div>
                    <span className="min-w-[150px] text-right text-sm leading-tight">
                      <span className="font-semibold tabular-nums text-slate-900">{formatAvg(avg)}</span>
                      <span className="text-slate-500"> a day</span>
                      {busiest && (
                        <Badge tone="brand" className="ml-1.5">
                          Busiest
                        </Badge>
                      )}
                      <span className="block text-xs text-slate-400">
                        {w.confirmed} booking{w.confirmed === 1 ? '' : 's'} over {w.occurrences} {w.weekday}s
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Net sales by table" />
          <div className="max-h-[420px] overflow-y-auto">
            <Table head={['Table', 'Seats', 'Net sales', 'Paid bills', 'All bills']}>
              {r.tableSales.map((t) => (
                <tr key={t.tableId}>
                  <Td className="font-medium">
                    {t.name} {!t.isActive && <Badge>inactive</Badge>}
                  </Td>
                  <Td>{t.capacity}</Td>
                  <Td className="tabular-nums">{formatMoney(t.netSales)}</Td>
                  <Td>{t.paidBills}</Td>
                  <Td>{t.bills}</Td>
                </tr>
              ))}
            </Table>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Latest bills this month"
          description="Each bill shows its table and the waiter who served it. See Bills for the full list."
        />
        <Table head={['Bill #', 'Table', 'Waiter', 'Total', 'Status']} empty={recentBills?.length === 0}>
          {recentBills?.map((b) => (
            <tr key={b.id}>
              <Td className="font-medium">{b.billNumber}</Td>
              <Td>{b.table.name}</Td>
              <Td>{b.waiter.fullName}</Td>
              <Td className="tabular-nums">{formatMoney(b.totalAmount)}</Td>
              <Td>
                <StatusBadge status={b.status} />
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

/** 0.25 → "0.25", 2.00 → "2": averages read as plain numbers. */
const formatAvg = (n: number) => String(Number(n.toFixed(2)));

function ChartCard({ title, description, table, children }: { title: string; description: string; table: ReactNode; children: ReactNode }) {
  const [showTable, setShowTable] = useState(false);
  return (
    <Card>
      <CardHeader
        title={title}
        description={description}
        action={
          <Button size="sm" variant="outline" onClick={() => setShowTable((s) => !s)}>
            {showTable ? 'Show chart' : 'Show table'}
          </Button>
        }
      />
      {showTable ? <div className="max-h-[360px] overflow-y-auto">{table}</div> : <CardBody>{children}</CardBody>}
    </Card>
  );
}

/** Legend text stays in the text colour; the swatch carries the series identity. */
function SeriesLegend({ items }: { items: Array<{ label: string; color: string }> }) {
  return (
    <div className="mt-2 flex justify-center gap-4 text-xs text-slate-700">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

function TopItems({ items }: { items: ReportExtras['topItems'] }) {
  const max = Math.max(...items.map((i) => Number(i.netSales)), 0);
  return (
    <Card className="h-full">
      <CardHeader title="Top-selling dishes" description="By net sales on PAID bills this month" />
      {items.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-slate-500">No paid bills in this month.</p>
      ) : (
        <ol className="space-y-3 px-5 pb-5">
          {items.map((it, i) => (
            <li key={it.name} className="flex items-center gap-3">
              <span
                className={cn(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold',
                  i === 0 ? 'bg-accent-100 text-accent-700' : 'bg-slate-100 text-slate-600',
                )}
              >
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                  <span className="truncate font-medium text-slate-800">
                    {it.name} <span className="text-xs font-normal text-slate-500">· {it.quantity} sold</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-slate-900">{formatMoneyShort(it.netSales)}</span>
                </div>
                <Meter value={Number(it.netSales)} max={max} label={`${it.name} net sales`} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function Heatmap({ heat }: { heat: ReportExtras['heatmap'] }) {
  const max = Math.max(...heat.cells.map((c) => Number(c.avgPerDay)), 0);
  const cell = (dow: number, band: number) => heat.cells.find((c) => c.isoWeekday === dow && c.band === band);
  const step = (v: number) => (v <= 0 || max === 0 ? 0 : Math.min(HEAT.length - 1, 1 + Math.floor((v / max) * (HEAT.length - 2))));
  return (
    <Card>
      <CardHeader
        title="When guests come"
        description="Average confirmed reservations per day, by weekday and start time. Darker means busier."
      />
      <div className="overflow-x-auto px-5 pb-5">
        <table className="w-full min-w-[520px] border-separate border-spacing-1 text-xs">
          <thead>
            <tr>
              <th className="w-14" />
              {WEEKDAYS.map((d) => (
                <th key={d} className="pb-1 text-center font-semibold text-slate-500">
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {heat.bands.map((b, bi) => (
              <tr key={b}>
                <th className="pr-2 text-right font-medium text-slate-500">{b}</th>
                {WEEKDAYS.map((d, di) => {
                  const c = cell(di + 1, bi);
                  const v = Number(c?.avgPerDay ?? 0);
                  const s = step(v);
                  return (
                    <td
                      key={d}
                      className={cn('h-10 rounded-lg text-center tabular-nums', s >= 5 ? 'text-white' : 'text-slate-700')}
                      style={{ background: HEAT[s] }}
                      title={`${d} ${b}: ${c?.confirmed ?? 0} confirmed, ${v} per day`}
                    >
                      {v > 0 ? v : ''}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
          Quieter
          {HEAT.slice(1).map((c) => (
            <span key={c} className="h-2.5 w-5 rounded-sm" style={{ background: c }} />
          ))}
          Busier
        </div>
      </div>
    </Card>
  );
}

function TodayPanel() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const today = todayIn(tz);
  const q = useQuery({
    queryKey: ['reservations', 'dashboard-today', today],
    queryFn: () => api<{ reservations: Reservation[] }>('/reservations', { query: { from: today, to: today, status: 'CONFIRMED' } }),
    refetchInterval: 60_000,
  });
  const list = (q.data?.reservations ?? []).filter((r) => r.displayState !== 'PAST');
  const guests = (q.data?.reservations ?? []).reduce((n, r) => n + r.partySize, 0);
  return (
    <Card className="flex h-full flex-col">
      <CardHeader
        title="Today"
        description={`${q.data?.reservations.length ?? 0} reservations · ${guests} guests`}
        action={
          <Link to="/admin/floor">
            <Button size="sm" variant="outline">
              <IconFloor className="h-4 w-4" /> Floor
            </Button>
          </Link>
        }
      />
      <div className="scroll-thin max-h-[232px] flex-1 space-y-2 overflow-y-auto px-5">
        {q.isLoading ? (
          <Loading />
        ) : list.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">No more reservations today.</p>
        ) : (
          list.slice(0, 8).map((r) => (
            <div key={r.id} className="flex items-center gap-3 rounded-xl border border-slate-100 p-2.5">
              <Avatar name={r.customer?.fullName ?? 'Guest'} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-900">{r.customer?.fullName ?? 'Guest'}</p>
                <p className="flex items-center gap-1 text-xs text-slate-500">
                  <IconUsers className="h-3 w-3" /> {r.partySize} · {r.tableName}
                </p>
              </div>
              <Badge tone={r.displayState === 'IN_PROGRESS' ? 'violet' : 'brand'}>{r.time}</Badge>
            </div>
          ))
        )}
      </div>
      <Link
        to="/admin/insights"
        className="m-4 flex items-center gap-3 rounded-xl bg-gradient-to-r from-brand-700 to-brand-600 p-3 text-white hover:from-brand-800"
      >
        <IconSparkles className="h-5 w-5 shrink-0" />
        <span className="flex-1 text-sm">
          <span className="block font-semibold">Next week&apos;s load forecast</span>
          <span className="text-white/80">Staffing, prep and alerts</span>
        </span>
        <IconChevronRight className="h-4 w-4" />
      </Link>
    </Card>
  );
}

/** Onboarding checklist for a new restaurant. Disappears once waiters and tables exist. */
function GettingStarted() {
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api<{ staff: StaffMember[] }>('/admin/staff') });
  const tables = useQuery({ queryKey: ['admin-tables'], queryFn: () => api<{ tables: AdminTable[] }>('/admin/tables') });
  const menu = useQuery({ queryKey: ['menu'], queryFn: () => api<{ items: MenuItem[] }>('/menu') });
  if (!staff.data || !tables.data || !menu.data) return null;
  const waiters = staff.data.staff.filter((s) => s.role === 'WAITER' && s.isActive).length;
  const activeTables = tables.data.tables.filter((t) => t.isActive).length;
  const dishes = menu.data.items.filter((m) => m.isActive).length;
  if (waiters > 0 && activeTables > 0 && dishes > 0) return null;
  const registerUrl = `${window.location.origin}/register`;
  const steps = [
    {
      done: waiters > 0,
      icon: IconUser,
      title: 'Add your waiters',
      text: 'Create an account for each waiter. They sign in with the email and password you set.',
      to: '/admin/staff',
      cta: 'Open Staff',
    },
    {
      done: activeTables > 0,
      icon: IconTable,
      title: 'Add tables and assign a waiter to each',
      text: 'Give each table a number, seats and an area (Main Hall, Terrace, Garden…). Every active table needs a waiter.',
      to: '/admin/tables',
      cta: 'Open Tables & waiters',
    },
    {
      done: dishes > 0,
      icon: IconUtensils,
      title: 'Add your menu',
      text: 'Dishes, categories and prices. Waiters build bills by tapping dishes, and guests pay by scanning the bill QR code.',
      to: '/admin/menu',
      cta: 'Open Menu',
    },
    {
      done: false,
      icon: IconSettings,
      title: 'Check booking rules and GST',
      text: 'Reservation length and GST rate. Opening hours are 12:00–23:00.',
      to: '/admin/settings',
      cta: 'Open Settings',
      optional: true,
    },
  ];
  return (
    <Card className="overflow-hidden">
      <div className="bg-gradient-to-r from-brand-700 to-brand-600 px-5 py-4 text-white">
        <p className="text-xs font-semibold uppercase tracking-wider text-white/70">Getting started</p>
        <h2 className="mt-1 text-lg font-semibold">Welcome! Set up your restaurant in a few steps</h2>
      </div>
      <ol className="divide-y divide-slate-100">
        {steps.map((s, i) => (
          <li key={s.title} className="flex flex-wrap items-center gap-4 px-5 py-4">
            <span
              className={cn(
                'flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold',
                s.done ? 'bg-emerald-100 text-emerald-700' : 'bg-brand-50 text-brand-700',
              )}
            >
              {s.done ? <IconCheck className="h-4 w-4" /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={cn('font-medium', s.done ? 'text-slate-500 line-through' : 'text-slate-900')}>
                {s.title} {s.optional && <span className="text-xs font-normal text-slate-500">(optional)</span>}
              </p>
              <p className="text-sm text-slate-500">{s.text}</p>
            </div>
            {!s.done && (
              <Link to={s.to}>
                <Button size="sm" variant={i === 0 || steps[i - 1]!.done ? 'primary' : 'outline'}>
                  <s.icon className="h-4 w-4" /> {s.cta}
                </Button>
              </Link>
            )}
          </li>
        ))}
        <li className="flex flex-wrap items-center gap-4 px-5 py-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-50 text-sm font-semibold text-brand-700">
            {steps.length + 1}
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-medium text-slate-900">Invite customers</p>
            <p className="text-sm text-slate-500">
              Customers create their own account and book online at <code className="rounded bg-slate-100 px-1">{registerUrl}</code>
            </p>
          </div>
        </li>
      </ol>
    </Card>
  );
}
