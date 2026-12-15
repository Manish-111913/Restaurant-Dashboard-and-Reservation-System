import { useState, type ReactNode } from 'react';
import { DINNER_STARTS_AT } from '@rr/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useConfig } from '@/lib/config';
import { formatMoney, formatTime, todayIn } from '@/lib/format';
import type { Floor, FloorStatus, FloorTable, Reservation } from '@/lib/types';
import { Button, Card, Dialog, ErrorAlert, Input, Loading, PageHeader, cn } from '@/components/ui';
import { BillComposer, BillDialog } from '@/components/billing';
import { GuestActions, ServiceBadge } from '@/components/service';
import { IconCalendar, IconChevronDown, IconChevronLeft, IconChevronRight, IconRefresh, IconUsers } from '@/components/icons';

/**
 * Status colours from the app palette. Every table also carries its status as text (caption and
 * accessible name), so colour is never the only signal.
 */
const STATUS: Record<FloorStatus, { label: string; top: string; stripe: string; pill: string; dot: string }> = {
  AVAILABLE: { label: 'Available', top: 'bg-white', stripe: 'border-b-slate-300', pill: 'bg-slate-500 text-white', dot: 'bg-slate-400' },
  RESERVED: { label: 'Reserved', top: 'bg-sky-50', stripe: 'border-b-sky-500', pill: 'bg-sky-600 text-white', dot: 'bg-sky-500' },
  OCCUPIED: { label: 'Seated', top: 'bg-brand-50', stripe: 'border-b-brand-600', pill: 'bg-brand-600 text-white', dot: 'bg-brand-600' },
  AVAILABLE_SOON: {
    label: 'Available soon',
    top: 'bg-amber-50',
    stripe: 'border-b-amber-400',
    pill: 'bg-amber-400 text-amber-950',
    dot: 'bg-amber-400',
  },
  BILLED: { label: 'Billed', top: 'bg-accent-50', stripe: 'border-b-accent-500', pill: 'bg-accent-500 text-white', dot: 'bg-accent-500' },
};
const ORDER: FloorStatus[] = ['AVAILABLE', 'RESERVED', 'OCCUPIED', 'AVAILABLE_SOON', 'BILLED'];

export function FloorPlanPage() {
  const config = useConfig();
  const { user } = useAuth();
  const tz = config.data?.timezone ?? 'Asia/Kolkata';
  const [area, setArea] = useState('ALL');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  const [billId, setBillId] = useState<number | null>(null);
  const [compose, setCompose] = useState<{ tableId: number; reservationId?: number; guestName?: string } | null>(null);
  const floor = useQuery({ queryKey: ['floor'], queryFn: () => api<Floor>('/floor'), refetchInterval: 30_000 });
  const today = todayIn(tz);
  const reservations = useQuery({
    queryKey: ['reservations', 'floor-today', today],
    queryFn: () => api<{ reservations: Reservation[] }>('/reservations', { query: { from: today, to: today, status: 'CONFIRMED' } }),
    refetchInterval: 60_000,
  });

  if (floor.isLoading) return <Loading />;
  if (floor.error) return <ErrorAlert error={floor.error} />;
  const data = floor.data!;
  const areas = ['ALL', ...data.areas];
  const visible = data.tables.filter((t) => area === 'ALL' || t.area === area);
  const isWaiter = user?.role === 'WAITER';
  // Look the table up in the latest data, so the dialog updates after a check-in or payment.
  const selected = data.tables.find((t) => t.id === selectedId) ?? null;
  const onFloor = new Set(data.tables.map((t) => t.id));
  const asReservation = (b: NonNullable<FloorTable['current']>) => ({
    id: b.reservationId,
    serviceState: b.seatedAt ? ('SEATED' as const) : ('BOOKED' as const),
    startsAt: b.startsAt,
    endsAt: b.endsAt,
  });
  const step = (by: number) => setArea(areas[(areas.indexOf(area) + by + areas.length) % areas.length]!);
  const areaCount = (a: string) => (a === 'ALL' ? data.tables.length : data.tables.filter((t) => t.area === a).length);

  return (
    <div>
      <PageHeader
        eyebrow="Live service"
        title="Floor plan"
        description={
          isWaiter
            ? 'Your tables right now. Tap a table to check guests in or bill them.'
            : 'Every active table right now: who is seated, who is next, and which tables are settling their bill.'
        }
        action={
          <>
            <span className="text-xs text-slate-500">Updated {formatTime(data.at, tz)}</span>
            <Button variant="outline" size="sm" onClick={() => floor.refetch()} loading={floor.isFetching}>
              <IconRefresh className="h-4 w-4" /> Refresh
            </Button>
          </>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="overflow-hidden">
          {/* Area filter */}
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3">
            {areas.length > 2 && (
              <button
                type="button"
                onClick={() => step(-1)}
                aria-label="Previous area"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50"
              >
                <IconChevronLeft className="h-4 w-4" />
              </button>
            )}
            {areas.map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={area === a}
                onClick={() => setArea(a)}
                className={cn(
                  'rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors',
                  area === a
                    ? 'border-brand-600 bg-brand-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900',
                )}
              >
                {a === 'ALL' ? 'All tables' : a} <span className={area === a ? 'text-white/75' : 'text-slate-400'}>{areaCount(a)}</span>
              </button>
            ))}
            {areas.length > 2 && (
              <button
                type="button"
                onClick={() => step(1)}
                aria-label="Next area"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-50"
              >
                <IconChevronRight className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Legend with live counts */}
          <ul className="flex flex-wrap gap-x-5 gap-y-2 px-5 pt-4 text-xs text-slate-600" aria-label="Legend">
            {ORDER.map((s) => (
              <li key={s} className="flex items-center gap-1.5">
                <span className={cn('h-2.5 w-2.5 rounded-full', STATUS[s].dot)} />
                {STATUS[s].label}
                <span className="font-semibold tabular-nums text-slate-900">{visible.filter((t) => t.status === s).length}</span>
              </li>
            ))}
          </ul>

          {/* The floor: one room per area */}
          <div className="space-y-5 p-3 sm:p-5">
            {(area === 'ALL' ? data.areas : [area]).map((a) => {
              const inArea = visible.filter((t) => t.area === a);
              if (!inArea.length) return null;
              return (
                <section key={a} aria-label={a}>
                  <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">{a}</h2>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-6 rounded-2xl border border-slate-100 bg-slate-50 bg-[radial-gradient(#e2e8f0_1px,transparent_1px)] p-3 [background-size:18px_18px] sm:gap-x-4 sm:p-5">
                    {inArea.map((t) => (
                      <TableShape key={t.id} t={t} tz={tz} highlighted={highlightId === t.id} onClick={() => setSelectedId(t.id)} />
                    ))}
                  </div>
                </section>
              );
            })}
            {visible.length === 0 && <p className="text-sm text-slate-500">No tables in this view.</p>}
          </div>
        </Card>

        <ReservationsPanel
          query={reservations}
          tz={tz}
          onFloor={onFloor}
          onOpen={(tableId) => setSelectedId(tableId)}
          onHover={setHighlightId}
        />
      </div>

      <Dialog open={!!selected} onClose={() => setSelectedId(null)} title={selected ? `Table ${selected.name}` : ''}>
        {selected && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn('h-2.5 w-2.5 rounded-full', STATUS[selected.status].dot)} />
              <span className="font-semibold">{STATUS[selected.status].label}</span>
              <span className="text-slate-500">
                · {selected.area} · seats {selected.capacity} · waiter {selected.waiter?.fullName ?? 'unassigned'}
              </span>
            </div>
            {selected.current && (
              <Booking title={selected.current.seatedAt ? 'At the table' : 'Expected now'} b={selected.current} tz={tz}>
                <GuestActions
                  reservation={asReservation(selected.current)}
                  tz={tz}
                  billSlot={
                    !selected.unpaidBill && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setCompose({
                            tableId: selected.id,
                            reservationId: selected.current!.reservationId,
                            guestName: selected.current!.guestName,
                          })
                        }
                      >
                        New bill
                      </Button>
                    )
                  }
                />
              </Booking>
            )}
            {selected.next && (
              <Booking title="Next booking today" b={selected.next} tz={tz}>
                <GuestActions reservation={asReservation(selected.next)} tz={tz} />
              </Booking>
            )}
            {selected.unpaidBill && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-200 bg-accent-50 p-3">
                <div>
                  <p className="font-medium text-accent-700">Unpaid bill {selected.unpaidBill.billNumber}</p>
                  <p className="text-accent-700/80">
                    {formatMoney(selected.unpaidBill.totalAmount)} · issued {formatTime(selected.unpaidBill.issuedAt, tz)}
                  </p>
                </div>
                <Button size="sm" variant="accent" onClick={() => setBillId(selected.unpaidBill!.id)}>
                  View bill & QR
                </Button>
              </div>
            )}
            {!selected.current && !selected.unpaidBill && (
              <div className="flex items-center justify-between gap-2">
                <p className="text-slate-500">{selected.next ? 'Free until the next booking.' : 'Free for the rest of today.'}</p>
                {selected.waiter && (
                  <Button size="sm" variant="outline" onClick={() => setCompose({ tableId: selected.id })}>
                    Walk-in bill
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </Dialog>
      {compose && selected && (
        <BillComposer
          onClose={() => setCompose(null)}
          onCreated={(b) => setBillId(b.id)}
          tables={[{ id: selected.id, name: selected.name }]}
          tableId={compose.tableId}
          reservationId={compose.reservationId}
          guestName={compose.guestName}
        />
      )}
      <BillDialog billId={billId} onClose={() => setBillId(null)} />
    </div>
  );
}

function Booking({ title, b, tz, children }: { title: string; b: NonNullable<FloorTable['current']>; tz: string; children?: ReactNode }) {
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 p-3">
      <div>
        <p className="text-xs font-medium text-slate-500">{title}</p>
        <p className="mt-0.5 font-semibold">{b.guestName}</p>
        <p className="text-slate-500">
          {b.partySize} guest{b.partySize === 1 ? '' : 's'} · {formatTime(b.startsAt, tz)}–{formatTime(b.endsAt, tz)} · #{b.reservationId}
          {b.seatedAt && <> · arrived {formatTime(b.seatedAt, tz)}</>}
        </p>
      </div>
      {children}
    </div>
  );
}

/** Chairs around the table: two seats sit at the ends, the rest along the long sides. */
function chairLayout(capacity: number) {
  if (capacity <= 2) return { top: 1, bottom: capacity - 1, left: 0, right: 0 };
  const sides = capacity >= 4 ? 2 : 1;
  const rest = capacity - sides;
  return { top: Math.ceil(rest / 2), bottom: Math.floor(rest / 2), left: 1, right: sides - 1 };
}

/** A table seen from above: chairs around a table top, status as a coloured edge and name tag. */
function TableShape({ t, tz, highlighted, onClick }: { t: FloorTable; tz: string; highlighted: boolean; onClick: () => void }) {
  const s = STATUS[t.status];
  const c = chairLayout(t.capacity);
  const round = t.capacity <= 2;
  // Each extra chair on the longer edge needs 28px plus a 12px gap.
  const topWidth = round ? 84 : 88 + (c.top - 1) * 40;
  const booking = t.current ?? t.next;
  const guest = booking?.guestName.split(' ')[0];
  const when = t.current ? `until ${formatTime(t.current.endsAt, tz)}` : t.next ? `at ${formatTime(t.next.startsAt, tz)}` : null;
  const info = t.current ? `${t.current.guestName}, ${when}` : t.next ? `next: ${t.next.guestName} ${when}` : 'free';
  const row = (n: number) => (
    <div className="flex h-2.5 w-full justify-center gap-[min(3%,12px)] px-3.5">
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="h-2.5 w-7 rounded-md border border-slate-300 bg-slate-200" />
      ))}
    </div>
  );
  const side = (n: number) => (
    <div className="flex w-2.5 flex-col justify-center gap-3">
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="h-7 w-2.5 rounded-md border border-slate-300 bg-slate-200" />
      ))}
    </div>
  );

  return (
    <div className="max-w-full min-w-0" style={{ width: topWidth + 40 }}>
      <button
        type="button"
        onClick={onClick}
        aria-label={`Table ${t.name}, ${s.label}, seats ${t.capacity}, ${info}`}
        className={cn(
          'group flex w-full flex-col items-center gap-1 rounded-2xl p-1.5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
          highlighted && 'bg-brand-100/60 ring-2 ring-brand-400',
        )}
      >
        {row(c.top)}
        <div className="flex w-full items-center gap-1">
          {side(c.left)}
          <div
            className={cn(
              'flex flex-col items-center justify-center gap-1 border-2 border-b-4 border-slate-200 px-2 text-center shadow-sm transition-transform group-hover:-translate-y-0.5',
              s.top,
              s.stripe,
              'min-w-0 flex-1',
              round ? 'h-[84px] rounded-full' : 'h-[88px] rounded-xl',
            )}
          >
            <span className={cn('max-w-full truncate rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums', s.pill)}>{t.name}</span>
            {guest ? (
              <span className="max-w-full leading-tight">
                <span className="block truncate text-xs font-semibold text-slate-800">{t.current ? guest : `Next: ${guest}`}</span>
                <span className="block text-[11px] tabular-nums text-slate-500">{when}</span>
              </span>
            ) : (
              <span className="flex items-center gap-1 text-[11px] text-slate-500">
                <IconUsers className="h-3 w-3" /> {t.capacity}
              </span>
            )}
          </div>
          {side(c.right)}
        </div>
        {row(c.bottom)}
        <span className="text-[11px] font-medium text-slate-500">{s.label}</span>
      </button>
    </div>
  );
}

type Filter = 'ALL' | 'EXPECTED' | 'SEATED';

/** Today's bookings beside the floor: search, filter by arrival, grouped by service. */
function ReservationsPanel({
  query,
  tz,
  onFloor,
  onOpen,
  onHover,
}: {
  query: { data?: { reservations: Reservation[] }; error: unknown };
  tz: string;
  onFloor: Set<number>;
  onOpen: (tableId: number) => void;
  onHover: (tableId: number | null) => void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');
  // Once dinner service starts, lunch is history: start with it folded away.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => ({
    LUNCH:
      new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()) >=
      DINNER_STARTS_AT,
  }));
  const all = query.data?.reservations ?? [];
  const is = (f: Filter) => (r: Reservation) =>
    f === 'ALL' || (f === 'EXPECTED' ? r.serviceState === 'BOOKED' : r.serviceState === 'SEATED');
  const q = search.trim().toLowerCase();
  const list = all
    .filter(is(filter))
    .filter((r) => !q || (r.customer?.fullName ?? '').toLowerCase().includes(q) || r.tableName.toLowerCase().includes(q));

  return (
    <Card className="flex max-h-[calc(100vh-9rem)] flex-col xl:sticky xl:top-20">
      <div className="space-y-3 border-b border-slate-100 p-4">
        <div>
          <h2 className="text-[15px] font-semibold">Today's reservations</h2>
          <p className="text-xs text-slate-500">Select a booking to open its table.</p>
        </div>
        <Input
          type="search"
          placeholder="Search guest or table…"
          aria-label="Search today's reservations"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['ALL', 'All'],
              ['EXPECTED', 'Expected'],
              ['SEATED', 'Seated'],
            ] as const
          ).map(([f, label]) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                filter === f ? 'border-slate-900 text-slate-900' : 'border-slate-200 text-slate-500 hover:text-slate-900',
              )}
            >
              {label}
              <span
                className={cn(
                  'rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums',
                  filter === f ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600',
                )}
              >
                {all.filter(is(f)).length}
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="scroll-thin flex-1 overflow-y-auto">
        {query.error ? (
          <div className="p-4">
            <ErrorAlert error={query.error} />
          </div>
        ) : !query.data ? (
          <Loading label="Loading bookings…" />
        ) : (
          (['LUNCH', 'DINNER'] as const).map((shift) => {
            const rows = list.filter((r) => (shift === 'LUNCH' ? r.time < DINNER_STARTS_AT : r.time >= DINNER_STARTS_AT));
            const guests = rows.reduce((n, r) => n + r.partySize, 0);
            const open = !collapsed[shift];
            return (
              <section key={shift}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setCollapsed({ ...collapsed, [shift]: open })}
                  className="flex w-full items-center justify-between bg-slate-50 px-4 py-2 text-left"
                >
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                    {shift === 'LUNCH' ? 'Lunch' : 'Dinner'}
                  </span>
                  <span className="flex items-center gap-3 text-xs tabular-nums text-slate-600">
                    <span className="flex items-center gap-1" title="Bookings">
                      <IconCalendar className="h-3.5 w-3.5" /> {rows.length}
                    </span>
                    <span className="flex items-center gap-1" title="Guests">
                      <IconUsers className="h-3.5 w-3.5" /> {guests}
                    </span>
                    <IconChevronDown className={cn('h-4 w-4 text-slate-400 transition-transform', !open && '-rotate-90')} />
                  </span>
                </button>
                {open &&
                  (rows.length === 0 ? (
                    <p className="px-4 py-3 text-sm text-slate-400">No bookings.</p>
                  ) : (
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-100 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          <th className="py-2 pl-4 pr-2 font-semibold">Guest</th>
                          <th className="px-2 py-2 font-semibold">Time</th>
                          <th className="px-2 py-2 font-semibold">Table</th>
                          <th className="py-2 pl-2 pr-4 text-right font-semibold">Guests</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {rows.map((r) => {
                          const clickable = onFloor.has(r.tableId);
                          return (
                            <tr
                              key={r.id}
                              className={cn(clickable && 'cursor-pointer hover:bg-slate-50')}
                              onClick={clickable ? () => onOpen(r.tableId) : undefined}
                              onMouseEnter={() => onHover(r.tableId)}
                              onMouseLeave={() => onHover(null)}
                            >
                              <td className="py-2.5 pl-4 pr-2">
                                {clickable ? (
                                  <button
                                    type="button"
                                    className="block max-w-[150px] truncate text-left font-medium text-slate-900 hover:text-brand-700"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpen(r.tableId);
                                    }}
                                    onFocus={() => onHover(r.tableId)}
                                    onBlur={() => onHover(null)}
                                  >
                                    {r.customer?.fullName ?? 'Guest'}
                                  </button>
                                ) : (
                                  <span className="block max-w-[150px] truncate font-medium text-slate-900">
                                    {r.customer?.fullName ?? 'Guest'}
                                  </span>
                                )}
                                <span className="mt-1 block">
                                  <ServiceBadge state={r.serviceState} startsAt={r.startsAt} />
                                </span>
                              </td>
                              <td className="px-2 py-2.5 tabular-nums text-slate-600">{r.time}</td>
                              <td className="px-2 py-2.5 font-medium tabular-nums text-slate-800">{r.tableName}</td>
                              <td className="py-2.5 pl-2 pr-4 text-right tabular-nums text-slate-800">
                                <span className="inline-flex items-center gap-1">
                                  <IconUsers className="h-3.5 w-3.5 text-slate-400" />
                                  {r.partySize}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  ))}
              </section>
            );
          })
        )}
      </div>
    </Card>
  );
}
