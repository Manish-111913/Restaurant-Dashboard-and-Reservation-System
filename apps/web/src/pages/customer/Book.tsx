import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PublicConfig } from '@rr/shared';
import { api, ApiError, newIdempotencyKey } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useConfig } from '@/lib/config';
import { addDays, formatDate, todayIn, tzLabel } from '@/lib/format';
import type { Availability, AvailableTable, DayAvailability, DaySlot, Reservation } from '@/lib/types';
import { Alert, Badge, Button, Card, Chip, ErrorAlert, Label, Loading, PageHeader, Select, Stepper, cn } from '@/components/ui';
import { IconCalendar, IconCheck, IconChevronLeft, IconClock, IconLeaf, IconTable, IconUsers } from '@/components/icons';

export function BookPage() {
  const config = useConfig();
  if (!config.data) return config.error ? <ErrorAlert error={config.error} /> : <Loading />;
  return <BookFlow config={config.data} />;
}

const SHIFT_LABEL = { LUNCH: 'Lunch', DINNER: 'Dinner' } as const;

function StepIndicator({ step }: { step: 1 | 2 }) {
  const steps = ['Find a table', 'Your details'];
  return (
    <ol className="flex items-center gap-3" aria-label="Booking steps">
      {steps.map((label, i) => {
        const n = (i + 1) as 1 | 2;
        const done = step > n;
        const active = step === n;
        return (
          <li key={label} className="flex items-center gap-3">
            <span
              className={cn(
                'flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold',
                done ? 'bg-brand-600 text-white' : active ? 'bg-brand-600 text-white ring-4 ring-brand-100' : 'bg-slate-200 text-slate-500',
              )}
              aria-current={active ? 'step' : undefined}
            >
              {done ? <IconCheck className="h-4 w-4" /> : n}
            </span>
            <span className={cn('text-sm font-medium', active || done ? 'text-slate-900' : 'text-slate-400')}>{label}</span>
            {i < steps.length - 1 && <span className={cn('h-px w-8 sm:w-16', done ? 'bg-brand-600' : 'bg-slate-200')} />}
          </li>
        );
      })}
    </ol>
  );
}

function dayLabel(date: string, today: string) {
  if (date === today) return 'Today';
  if (date === addDays(today, 1)) return 'Tomorrow';
  return formatDate(date).split(',')[0]!; // "Sun"
}

function BookFlow({ config }: { config: PublicConfig }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const today = todayIn(config.timezone);
  const [step, setStep] = useState<1 | 2>(1);
  const [date, setDate] = useState(today);
  const [partySize, setPartySize] = useState(2);
  const [area, setArea] = useState('ANY');
  const [time, setTime] = useState<string | null>(null);
  const [table, setTable] = useState<AvailableTable | null>(null);
  const [idemKey, setIdemKey] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [booked, setBooked] = useState<Reservation | null>(null);
  const maxDate = addDays(today, config.maxAdvanceDays);
  const quickDates = Array.from({ length: 14 }, (_, i) => addDays(today, i));

  const day = useQuery({
    queryKey: ['availability-day', date, partySize],
    queryFn: () => api<DayAvailability>('/availability/day', { query: { date, partySize } }),
    placeholderData: keepPreviousData,
  });
  const tables = useQuery({
    queryKey: ['availability', date, time, partySize],
    queryFn: () => api<Availability>('/availability', { query: { date, time: time!, partySize } }),
    enabled: !!time,
  });

  const areas = useMemo(() => [...new Set((day.data?.slots ?? []).flatMap((s) => s.areas))].sort(), [day.data]);
  const inArea = (s: DaySlot) => s.bookable && (area === 'ANY' || s.areas.includes(area));
  const groups = (['LUNCH', 'DINNER'] as const).map((shift) => ({
    shift,
    slots: (day.data?.slots ?? []).filter((s) => s.shift === shift),
  }));
  const visibleTables = (tables.data?.tables ?? []).filter((t) => area === 'ANY' || t.area === area);

  const reset = (next: Partial<{ date: string; partySize: number; area: string }>) => {
    if (next.date !== undefined) setDate(next.date);
    if (next.partySize !== undefined) setPartySize(next.partySize);
    if (next.area !== undefined) setArea(next.area);
    setTime(null);
    setTable(null);
    setNotice(null);
  };

  const book = useMutation({
    mutationFn: () =>
      api<{ reservation: Reservation }>('/reservations', {
        method: 'POST',
        // One key per confirmation: a double-click or a network retry can never book twice.
        idempotencyKey: idemKey,
        body: { tableId: table!.id, date, time: time!, partySize },
      }),
    onSuccess: (res) => {
      setBooked(res.reservation);
      qc.invalidateQueries({ queryKey: ['reservations'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
      qc.invalidateQueries({ queryKey: ['availability'] });
      qc.invalidateQueries({ queryKey: ['availability-day'] });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) {
        // Someone else took the table first (or the guest already has an overlapping booking).
        setNotice(e.message);
        setTable(null);
        setStep(1);
        tables.refetch();
        day.refetch();
      }
    },
  });

  if (booked) {
    return (
      <div className="mx-auto max-w-xl py-6">
        <Card className="p-8 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-50 text-brand-600">
            <IconCheck className="h-7 w-7" />
          </span>
          <h1 className="mt-4 text-xl font-semibold">Your table is booked</h1>
          <p className="mt-1 text-sm text-slate-500">A confirmation is in your notifications and on its way by email.</p>
          <dl className="mt-6 grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4 text-left text-sm">
            <Summary label="Date" value={formatDate(booked.date)} />
            <Summary label="Time" value={`${booked.time}–${booked.endTime}`} />
            <Summary label="Guests" value={String(booked.partySize)} />
            <Summary label="Table" value={booked.tableName} />
          </dl>
          <div className="mt-6 flex justify-center gap-2">
            <Link to="/my-reservations">
              <Button>View my reservations</Button>
            </Link>
            <Button
              variant="outline"
              onClick={() => {
                setBooked(null);
                setStep(1);
                reset({});
              }}
            >
              Book another
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  // A brand-new restaurant has no tables yet.
  if (config.maxPartySize === 0) {
    return (
      <div>
        <PageHeader eyebrow="Reservations" title="Book a table" />
        <Card className="p-8 text-center">
          <p className="text-lg font-semibold text-slate-900">Online booking opens soon</p>
          <p className="mt-1 text-sm text-slate-500">The restaurant hasn't added its tables yet. Please check back shortly.</p>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow="Reservations"
        title="Book a table"
        description={`Open ${config.openingTime}–${config.closingTime} daily · each booking lasts ${config.defaultDurationMinutes} minutes · times in ${tzLabel(config.timezone)}`}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="overflow-hidden">
          <div className="border-b border-slate-100 px-5 py-4 sm:px-6">
            <StepIndicator step={step} />
          </div>

          {step === 1 ? (
            <div className="space-y-7 p-5 sm:p-6">
              {notice && (
                <Alert tone="amber" title="That table was just taken">
                  {notice} Availability has been refreshed: please pick another table or time.
                </Alert>
              )}

              <section>
                <div className="mb-2 flex items-end justify-between gap-3">
                  <Label>Date</Label>
                  <input
                    type="date"
                    aria-label="Pick another date"
                    className="h-9 rounded-lg border border-slate-200 px-2 text-sm text-slate-700"
                    min={today}
                    max={maxDate}
                    value={date}
                    onChange={(e) => e.target.value && reset({ date: e.target.value })}
                  />
                </div>
                <div className="scroll-thin -mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                  {quickDates.map((d) => (
                    <Chip key={d} selected={d === date} onClick={() => reset({ date: d })} className="min-w-[4.5rem] shrink-0 text-center">
                      <span className="block text-[11px] font-medium opacity-80">{dayLabel(d, today)}</span>
                      <span className="block text-base font-semibold">{Number(d.slice(8, 10))}</span>
                    </Chip>
                  ))}
                </div>
              </section>

              <section className="grid gap-6 sm:grid-cols-2">
                <div>
                  <Label>Guests</Label>
                  <Stepper
                    label="Number of guests"
                    value={partySize}
                    min={1}
                    max={config.maxPartySize}
                    onChange={(v) => reset({ partySize: v })}
                  />
                  <p className="mt-1 text-xs text-slate-500">Up to {config.maxPartySize} guests per table.</p>
                </div>
                <div>
                  <Label htmlFor="area">Service area</Label>
                  <Select id="area" value={area} onChange={(e) => reset({ area: e.target.value })}>
                    <option value="ANY">Any area</option>
                    {areas.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </Select>
                </div>
              </section>

              <section aria-live="polite">
                <Label>Time</Label>
                {day.isLoading ? (
                  <Loading label="Checking the day…" />
                ) : day.error ? (
                  <ErrorAlert error={day.error} />
                ) : (
                  <div className="space-y-4">
                    {groups.map(({ shift, slots }) => (
                      <div key={shift}>
                        <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">{SHIFT_LABEL[shift]}</p>
                        {slots.length === 0 ? (
                          <p className="text-sm text-slate-400">No {SHIFT_LABEL[shift].toLowerCase()} slots.</p>
                        ) : (
                          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 xl:grid-cols-6">
                            {slots.map((s) => (
                              <Chip
                                key={s.time}
                                selected={time === s.time}
                                disabled={!inArea(s)}
                                onClick={() => {
                                  setTime(s.time);
                                  setTable(null);
                                  setNotice(null);
                                }}
                                title={
                                  s.reason === 'TOO_SOON'
                                    ? 'Too soon to book'
                                    : s.reason === 'FULLY_BOOKED'
                                      ? 'Fully booked'
                                      : `${s.available} table${s.available === 1 ? '' : 's'} free`
                                }
                              >
                                <span className="block tabular-nums">{s.time}</span>
                                <span className={cn('block text-[11px] font-normal', time === s.time ? 'text-white/80' : 'text-slate-400')}>
                                  {s.reason === 'TOO_SOON' ? 'Past' : s.reason === 'FULLY_BOOKED' ? 'Full' : `${s.available} free`}
                                </span>
                              </Chip>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {time && (
                <section>
                  <Label>Choose your table</Label>
                  {tables.isLoading ? (
                    <Loading label="Finding tables…" />
                  ) : tables.error ? (
                    <ErrorAlert error={tables.error} />
                  ) : visibleTables.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">
                      No table in this area at {time}. Try another time or any area.
                    </p>
                  ) : (
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                      {visibleTables.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setTable(t)}
                          aria-pressed={table?.id === t.id}
                          className={cn(
                            'rounded-2xl border p-4 text-left transition-colors',
                            table?.id === t.id
                              ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-600/20'
                              : 'border-slate-200 hover:border-brand-300 hover:bg-brand-50/40',
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold">Table {t.name}</span>
                            {t.recommended && <Badge tone="accent">Best fit</Badge>}
                          </div>
                          <p className="mt-1 text-sm text-slate-500">
                            {t.area} · seats {t.capacity}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )}

              <div className="flex justify-end border-t border-slate-100 pt-5">
                <Button
                  disabled={!table}
                  onClick={() => {
                    setIdemKey(newIdempotencyKey());
                    book.reset();
                    setStep(2);
                  }}
                >
                  Continue
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-6 p-5 sm:p-6">
              <div>
                <h2 className="text-lg font-semibold">Confirm your details</h2>
                <p className="text-sm text-slate-500">The confirmation and a reminder the day before go to this account.</p>
              </div>
              <dl className="grid gap-4 rounded-2xl border border-slate-200 p-4 sm:grid-cols-2">
                <Summary label="Name" value={user?.fullName ?? ''} />
                <Summary label="Email" value={user?.email ?? ''} />
              </dl>
              <dl className="grid grid-cols-2 gap-4 rounded-2xl bg-slate-50 p-4 sm:grid-cols-4">
                <Summary label="Date" value={formatDate(date)} />
                <Summary label="Time" value={time ?? ''} />
                <Summary label="Guests" value={String(partySize)} />
                <Summary label="Table" value={`${table?.name} · ${table?.area}`} />
              </dl>
              {book.error && !(book.error instanceof ApiError && book.error.status === 409) && <ErrorAlert error={book.error} />}
              <div className="flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-5">
                <Button variant="ghost" onClick={() => setStep(1)} disabled={book.isPending}>
                  <IconChevronLeft className="h-4 w-4" /> Back
                </Button>
                <Button variant="accent" onClick={() => book.mutate()} loading={book.isPending}>
                  Confirm reservation
                </Button>
              </div>
            </div>
          )}
        </Card>

        <aside className="space-y-4">
          <Card className="overflow-hidden">
            <div className="bg-gradient-to-br from-brand-700 to-brand-900 p-5 text-white">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15">
                <IconLeaf className="h-5 w-5" />
              </span>
              <p className="mt-3 text-lg font-semibold">Saffron Table</p>
              <p className="text-sm text-white/75">Modern Indian kitchen · Main Hall, Terrace and Garden seating</p>
            </div>
            <ul className="space-y-3 p-5 text-sm text-slate-600">
              <Fact icon={<IconCalendar className="h-4 w-4" />}>{time ? `${formatDate(date)} at ${time}` : formatDate(date)}</Fact>
              <Fact icon={<IconUsers className="h-4 w-4" />}>
                {partySize} guest{partySize === 1 ? '' : 's'}
              </Fact>
              <Fact icon={<IconTable className="h-4 w-4" />}>
                {table ? `Table ${table.name} · ${table.area}` : 'Choose a time, then a table'}
              </Fact>
              <Fact icon={<IconClock className="h-4 w-4" />}>
                {config.defaultDurationMinutes} minutes · book {config.minLeadMinutes} min to {config.maxAdvanceDays} days ahead
              </Fact>
            </ul>
          </Card>
          <p className="px-1 text-xs leading-relaxed text-slate-500">
            You can change or cancel from{' '}
            <Link to="/my-reservations" className="font-medium text-brand-700 hover:underline">
              My reservations
            </Link>{' '}
            until your booking starts. Cancelled bookings free the table immediately.
          </p>
        </aside>
      </div>
    </div>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-0.5 truncate font-semibold text-slate-900">{value}</dd>
    </div>
  );
}

function Fact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600">{icon}</span>
      <span className="pt-1">{children}</span>
    </li>
  );
}
