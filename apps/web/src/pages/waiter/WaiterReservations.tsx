import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { addDays, formatDate, todayIn } from '@/lib/format';
import type { Reservation } from '@/lib/types';
import { Card, ErrorAlert, Field, Input, Loading, PageHeader, StatusBadge, Table, Td } from '@/components/ui';
import { ServiceBadge } from '@/components/service';

export function WaiterReservationsPage() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const today = todayIn(tz);
  const [range, setRange] = useState({ from: today, to: addDays(today, 7) });
  const q = useQuery({
    queryKey: ['reservations', 'waiter', range],
    queryFn: () => api<{ reservations: Reservation[] }>('/reservations', { query: range }),
  });

  return (
    <div className="space-y-4">
      <PageHeader
        title="Reservations"
        description="Bookings at your tables during your assignment periods. Guest contact details are not shown to waiters."
      />
      <div className="flex flex-wrap gap-3">
        <Field label="From" htmlFor="from">
          <Input id="from" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        </Field>
        <Field label="To" htmlFor="to">
          <Input id="to" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        </Field>
      </div>
      <Card>
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorAlert error={q.error} />
        ) : (
          <Table head={['Date', 'Time', 'Table', 'Guest', 'Party', 'Status']} empty={!q.data?.reservations.length}>
            {q.data?.reservations.map((r) => (
              <tr key={r.id}>
                <Td>{formatDate(r.date)}</Td>
                <Td>
                  {r.time}–{r.endTime}
                </Td>
                <Td className="font-medium">{r.tableName}</Td>
                <Td>{r.customer?.fullName}</Td>
                <Td>{r.partySize}</Td>
                <Td>
                  {r.status === 'CONFIRMED' && r.serviceState !== 'BOOKED' ? (
                    <ServiceBadge state={r.serviceState} />
                  ) : (
                    <StatusBadge status={r.displayState} />
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
