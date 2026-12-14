import { useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatMoney, formatTime, todayIn } from '@/lib/format';
import type { Bill, Floor, FloorStatus, Reservation } from '@/lib/types';
import { BillComposer, BillDialog } from '@/components/billing';
import { GuestActions, ServiceBadge } from '@/components/service';
import { Badge, Button, Card, CardHeader, Empty, ErrorAlert, Loading, PageHeader, cn } from '@/components/ui';
import { IconFloor, IconPlus, IconUsers } from '@/components/icons';

const TABLE_LABEL: Record<FloorStatus, { label: string; tone: 'slate' | 'blue' | 'brand' | 'amber' | 'accent' }> = {
  AVAILABLE: { label: 'Free', tone: 'slate' },
  RESERVED: { label: 'Guest expected', tone: 'blue' },
  OCCUPIED: { label: 'Seated', tone: 'brand' },
  AVAILABLE_SOON: { label: 'Finishing', tone: 'amber' },
  BILLED: { label: 'Bill open', tone: 'accent' },
};

interface Compose {
  tableId?: number;
  reservationId?: number;
  guestName?: string;
}

/** The waiter's shift screen: today's guests on their tables, from arrival to payment. */
export function ServicePage() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const today = todayIn(tz);
  const [y, m] = today.split('-').map(Number);
  const [compose, setCompose] = useState<Compose | null>(null);
  const [billId, setBillId] = useState<number | null>(null);

  const floor = useQuery({ queryKey: ['floor'], queryFn: () => api<Floor>('/floor'), refetchInterval: 15_000 });
  const reservations = useQuery({
    queryKey: ['reservations', 'service', today],
    queryFn: () => api<{ reservations: Reservation[] }>('/reservations', { query: { from: today, to: today, status: 'CONFIRMED' } }),
    refetchInterval: 20_000,
  });
  const bills = useQuery({
    queryKey: ['bills', 'service', y, m],
    queryFn: () => api<{ bills: Bill[] }>('/bills', { query: { year: y, month: m, limit: 500 } }),
    refetchInterval: 10_000,
  });

  if (floor.isLoading || reservations.isLoading) return <Loading />;
  const error = floor.error ?? reservations.error ?? bills.error;
  const myTables = floor.data?.tables ?? [];
  const myTableIds = new Set(myTables.map((t) => t.id));
  // Today's guests on the tables this waiter has right now.
  const guests = (reservations.data?.reservations ?? []).filter((r) => myTableIds.has(r.tableId));
  const billsByReservation = new Map<number, Bill[]>();
  for (const b of bills.data?.bills ?? []) {
    if (b.reservationId && b.status !== 'VOIDED')
      billsByReservation.set(b.reservationId, [...(billsByReservation.get(b.reservationId) ?? []), b]);
  }
  // Today's open bills; older unpaid bills are followed up on the Bills page.
  const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));
  const openBills = (bills.data?.bills ?? []).filter((b) => b.status === 'UNPAID' && dayOf(b.issuedAt) === today);
  const count = (s: string) => guests.filter((g) => g.serviceState === s).length;
  const tableOptions = myTables.map((t) => ({ id: t.id, name: t.name }));

  const billSlot = (r: Reservation) => {
    const list = billsByReservation.get(r.id) ?? [];
    const open = list.find((b) => b.status === 'UNPAID');
    if (open) {
      return (
        <Button size="sm" variant="accent" onClick={() => setBillId(open.id)}>
          Bill {formatMoney(open.totalAmount)} · show QR
        </Button>
      );
    }
    const paid = list.find((b) => b.status === 'PAID');
    if (paid) {
      return (
        <button type="button" onClick={() => setBillId(paid.id)}>
          <Badge tone="green">Paid {formatMoney(paid.totalAmount)}</Badge>
        </button>
      );
    }
    return r.serviceState === 'SEATED' ? (
      <Button
        size="sm"
        variant="outline"
        onClick={() => setCompose({ tableId: r.tableId, reservationId: r.id, guestName: r.customer?.fullName })}
      >
        New bill
      </Button>
    ) : null;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Today"
        title="Service"
        description="Check guests in as they arrive, bill them from the menu, and show the QR code so they can pay from their phone."
        action={
          <>
            <Link to="/waiter/floor">
              <Button variant="outline">
                <IconFloor className="h-4 w-4" /> Floor plan
              </Button>
            </Link>
            <Button onClick={() => setCompose({})} disabled={myTables.length === 0}>
              <IconPlus className="h-4 w-4" /> Walk-in bill
            </Button>
          </>
        }
      />
      {error && <ErrorAlert error={error} />}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ['Expected', count('BOOKED')],
          ['Seated now', count('SEATED')],
          ['Open bills', openBills.length],
          ['Left today', count('COMPLETED')],
        ].map(([label, n]) => (
          <Card key={label} className="p-4">
            <p className="text-xs font-medium text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{n}</p>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader title="Today's guests" description="Bookings on your tables. Times are restaurant time." />
        {myTables.length === 0 ? (
          <div className="p-5">
            <Empty>You have no tables assigned right now. Ask an admin to assign you tables.</Empty>
          </div>
        ) : guests.length === 0 ? (
          <div className="p-5">
            <Empty>No bookings on your tables today. Walk-in guests can be billed with "Walk-in bill".</Empty>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {guests.map((r) => (
              <li key={r.id} className={cn('flex flex-wrap items-center gap-3 px-5 py-3', r.serviceState === 'NO_SHOW' && 'opacity-60')}>
                <span className="w-14 shrink-0 rounded-lg bg-slate-100 py-1.5 text-center text-sm font-semibold tabular-nums text-slate-700">
                  {r.time}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                    {r.customer?.fullName ?? 'Guest'} <ServiceBadge state={r.serviceState} startsAt={r.startsAt} />
                  </p>
                  <p className="flex items-center gap-1 text-sm text-slate-500">
                    Table {r.tableName} · <IconUsers className="h-3.5 w-3.5" /> {r.partySize} · until {r.endTime}
                    {r.seatedAt && <> · arrived {formatTime(r.seatedAt, tz)}</>}
                  </p>
                </div>
                <GuestActions reservation={r} tz={tz} billSlot={billSlot(r)} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      {myTables.length > 0 && (
        <Card>
          <CardHeader title="My tables now" />
          <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
            {myTables.map((t) => (
              <div key={t.id} className="rounded-xl border border-slate-200 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-lg font-semibold">{t.name}</p>
                  <Badge tone={TABLE_LABEL[t.status].tone}>{TABLE_LABEL[t.status].label}</Badge>
                </div>
                <p className="text-sm text-slate-500">
                  {t.capacity} seats · {t.area}
                </p>
                <p className="mt-1 truncate text-sm text-slate-700">
                  {t.current
                    ? `${t.current.guestName} (${t.current.partySize})`
                    : t.next
                      ? `Next: ${formatTime(t.next.startsAt, tz)}`
                      : 'No one booked now'}
                </p>
                <div className="mt-3 flex gap-2">
                  {t.unpaidBill ? (
                    <Button size="sm" variant="accent" onClick={() => setBillId(t.unpaidBill!.id)}>
                      Bill {formatMoney(t.unpaidBill.totalAmount)}
                    </Button>
                  ) : (
                    !t.current && (
                      <Button size="sm" variant="outline" onClick={() => setCompose({ tableId: t.id })}>
                        Walk-in bill
                      </Button>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {compose && (
        <BillComposer
          onClose={() => setCompose(null)}
          onCreated={(b) => setBillId(b.id)}
          tables={tableOptions}
          tableId={compose.tableId}
          reservationId={compose.reservationId}
          guestName={compose.guestName}
        />
      )}
      <BillDialog billId={billId} onClose={() => setBillId(null)} />
    </div>
  );
}
