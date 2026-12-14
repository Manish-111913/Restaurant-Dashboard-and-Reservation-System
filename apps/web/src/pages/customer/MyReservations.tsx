import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/format';
import type { Bill, Reservation } from '@/lib/types';
import { Badge, Button, Card, Dialog, Empty, ErrorAlert, Loading, PageHeader, StatusBadge, Tabs, cn } from '@/components/ui';
import { BillLines, PAYMENT_LABEL } from '@/components/billing';
import { ServiceBadge } from '@/components/service';
import { IconClock, IconPlus, IconTable, IconUsers } from '@/components/icons';
import { CancelReservationDialog, ModifyReservationDialog } from '@/components/ModifyReservationDialog';

type Filter = 'upcoming' | 'past' | 'cancelled' | 'all';

export function MyReservationsPage() {
  const [filter, setFilter] = useState<Filter>('upcoming');
  const [editing, setEditing] = useState<Reservation | null>(null);
  const [cancelling, setCancelling] = useState<Reservation | null>(null);
  const [billId, setBillId] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['reservations', 'mine'], queryFn: () => api<{ reservations: Reservation[] }>('/reservations') });
  // Bills the restaurant issued for my bookings; refreshed so a new bill shows up while I'm at the table.
  const bills = useQuery({ queryKey: ['bills', 'mine'], queryFn: () => api<{ bills: Bill[] }>('/bills'), refetchInterval: 15_000 });
  const billFor = (r: Reservation) =>
    (bills.data?.bills ?? []).filter((b) => b.reservationId === r.id && b.status !== 'VOIDED').sort((a, b) => b.id - a.id)[0];

  const all = q.data?.reservations ?? [];
  const shown = all
    .filter((r) =>
      filter === 'all'
        ? true
        : filter === 'upcoming'
          ? r.displayState === 'UPCOMING' || r.displayState === 'IN_PROGRESS'
          : filter === 'past'
            ? r.displayState === 'PAST'
            : r.displayState === 'CANCELLED',
    )
    .sort((a, b) => (filter === 'upcoming' ? a.startsAt.localeCompare(b.startsAt) : b.startsAt.localeCompare(a.startsAt)));

  return (
    <div>
      <PageHeader
        eyebrow="Your bookings"
        title="My reservations"
        description="Change or cancel a booking before it starts. Your bill appears here when the restaurant issues it."
        action={
          <Link to="/book">
            <Button>
              <IconPlus className="h-4 w-4" /> New booking
            </Button>
          </Link>
        }
      />
      <div className="mb-4">
        <Tabs
          value={filter}
          onChange={setFilter}
          tabs={[
            { value: 'upcoming', label: 'Upcoming' },
            { value: 'past', label: 'Past' },
            { value: 'cancelled', label: 'Cancelled' },
            { value: 'all', label: 'All' },
          ]}
        />
      </div>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorAlert error={q.error} />
      ) : shown.length === 0 ? (
        <Empty>No reservations here yet.</Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {shown.map((r) => (
            <Card key={r.id} className="p-4">
              <div className="flex items-start gap-4">
                <DateTile date={r.date} muted={r.displayState === 'CANCELLED' || r.displayState === 'PAST'} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <p className="font-semibold text-slate-900">{formatDate(r.date)}</p>
                    {r.status === 'CONFIRMED' && r.serviceState !== 'BOOKED' ? (
                      <ServiceBadge state={r.serviceState} />
                    ) : (
                      <StatusBadge status={r.displayState} />
                    )}
                  </div>
                  <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <IconClock className="h-3.5 w-3.5" /> {r.time}–{r.endTime}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <IconTable className="h-3.5 w-3.5" /> {r.tableName}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <IconUsers className="h-3.5 w-3.5" /> {r.partySize} {r.partySize === 1 ? 'guest' : 'guests'}
                    </span>
                  </p>
                  <p className="mt-1 text-xs text-slate-400">Ref #{r.id}</p>
                </div>
              </div>
              {billFor(r) && <BillRow bill={billFor(r)!} onOpen={() => setBillId(billFor(r)!.id)} />}
              {r.displayState === 'UPCOMING' && r.serviceState === 'BOOKED' && (
                <div className="mt-3 flex justify-end gap-2 border-t border-slate-100 pt-3">
                  <Button size="sm" variant="outline" onClick={() => setEditing(r)}>
                    Change
                  </Button>
                  <Button size="sm" variant="dangerGhost" onClick={() => setCancelling(r)}>
                    Cancel
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      <ModifyReservationDialog reservation={editing} onClose={() => setEditing(null)} />
      <CancelReservationDialog reservation={cancelling} onClose={() => setCancelling(null)} />
      <MyBillDialog bill={(bills.data?.bills ?? []).find((b) => b.id === billId) ?? null} onClose={() => setBillId(null)} />
    </div>
  );
}

function BillRow({ bill, onOpen }: { bill: Bill; onOpen: () => void }) {
  return (
    <div
      className={cn(
        'mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm',
        bill.status === 'UNPAID' ? 'bg-accent-50 text-accent-700' : 'bg-emerald-50 text-emerald-800',
      )}
    >
      <span>
        Bill {bill.billNumber} · <span className="font-semibold tabular-nums">{formatMoney(bill.totalAmount)}</span>
        {bill.status === 'PAID' && (
          <> · paid{bill.paymentMethod ? ` (${PAYMENT_LABEL[bill.paymentMethod].split(' ')[0].toLowerCase()})` : ''}</>
        )}
      </span>
      {bill.status === 'UNPAID' ? (
        <Button size="sm" variant="accent" onClick={onOpen}>
          View & pay
        </Button>
      ) : (
        <Button size="sm" variant="ghost" onClick={onOpen}>
          View bill
        </Button>
      )}
    </div>
  );
}

/** The guest's own copy of the bill; paying opens the same pay page the table QR code leads to. */
function MyBillDialog({ bill, onClose }: { bill: Bill | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['bill', bill?.id],
    queryFn: () => api<{ bill: Bill }>(`/bills/${bill!.id}`),
    enabled: !!bill,
  });
  const b = q.data?.bill ?? bill;
  return (
    <Dialog open={!!bill} onClose={onClose} title={b ? `Bill ${b.billNumber}` : 'Bill'}>
      {!b ? null : (
        <>
          <p className="text-sm text-slate-600">
            Table {b.table.name} · served by {b.waiter.fullName.split(' ')[0]}{' '}
            {b.status === 'PAID' ? <Badge tone="green">Paid</Badge> : <Badge tone="amber">Unpaid</Badge>}
          </p>
          {q.isLoading ? <Loading /> : <BillLines bill={b} />}
          {b.status === 'UNPAID' && b.payToken && (
            <Link to={`/pay/${b.payToken}`} className="block">
              <Button className="h-11 w-full">Pay {formatMoney(b.totalAmount)} now</Button>
            </Link>
          )}
        </>
      )}
    </Dialog>
  );
}

function DateTile({ date, muted }: { date: string; muted?: boolean }) {
  const [y, m, d] = date.split('-').map(Number);
  const month = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y!, m! - 1, d!)));
  return (
    <div
      className={cn(
        'flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-xl',
        muted ? 'bg-slate-100 text-slate-500' : 'bg-brand-50 text-brand-700',
      )}
    >
      <span className="text-[11px] font-semibold uppercase">{month}</span>
      <span className="text-xl font-bold leading-none">{d}</span>
    </div>
  );
}
