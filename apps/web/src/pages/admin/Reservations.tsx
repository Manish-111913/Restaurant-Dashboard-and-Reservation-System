import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { addDays, formatDate, todayIn } from '@/lib/format';
import type { AdminTable, Reservation } from '@/lib/types';
import { Button, Card, ErrorAlert, Field, Input, Loading, PageHeader, Select, StatusBadge, Table, Td } from '@/components/ui';
import { ServiceBadge } from '@/components/service';
import { CancelReservationDialog, ModifyReservationDialog } from '@/components/ModifyReservationDialog';

export function AdminReservationsPage() {
  const config = useConfig().data;
  const tz = config?.timezone ?? 'Asia/Kolkata';
  const today = todayIn(tz);
  const [f, setF] = useState({ from: today, to: addDays(today, 14), status: '', tableId: '' });
  const [editing, setEditing] = useState<Reservation | null>(null);
  const [cancelling, setCancelling] = useState<Reservation | null>(null);
  const q = useQuery({
    queryKey: ['reservations', 'admin', f],
    queryFn: () => api<{ reservations: Reservation[] }>('/reservations', { query: f }),
  });
  const tables = useQuery({ queryKey: ['admin-tables'], queryFn: () => api<{ tables: AdminTable[] }>('/admin/tables') });
  const list = q.data?.reservations ?? [];

  return (
    <div className="space-y-4">
      <PageHeader title="Reservations" description="All bookings. Administrators can change or cancel a booking; customers create them." />
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From" htmlFor="ar-from">
          <Input id="ar-from" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </Field>
        <Field label="To" htmlFor="ar-to">
          <Input id="ar-to" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </Field>
        <Field label="Status" htmlFor="ar-status">
          <Select id="ar-status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="">All</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="CANCELLED">Cancelled</option>
          </Select>
        </Field>
        <Field label="Table" htmlFor="ar-table">
          <Select id="ar-table" value={f.tableId} onChange={(e) => setF({ ...f, tableId: e.target.value })}>
            <option value="">All tables</option>
            {tables.data?.tables.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        {config?.demoAccounts && (
          <Button variant="outline" onClick={() => setF({ ...f, from: '2026-11-01', to: '2026-11-30' })}>
            November 2026
          </Button>
        )}
        <p className="pb-2 text-sm text-slate-500">{list.length} reservations</p>
      </div>
      <Card>
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorAlert error={q.error} />
        ) : (
          <Table head={['#', 'Date', 'Time', 'Table', 'Guest', 'Contact', 'Party', 'Status', '']} empty={list.length === 0}>
            {list.map((r) => (
              <tr key={r.id}>
                <Td className="text-slate-400">{r.id}</Td>
                <Td>{formatDate(r.date)}</Td>
                <Td>
                  {r.time}–{r.endTime}
                </Td>
                <Td className="font-medium">{r.tableName}</Td>
                <Td>{r.customer?.fullName}</Td>
                <Td className="text-xs text-slate-500">
                  {r.customer?.email}
                  {r.customer?.phone && <div>{r.customer.phone}</div>}
                </Td>
                <Td>{r.partySize}</Td>
                <Td>
                  {r.status === 'CONFIRMED' && r.serviceState !== 'BOOKED' ? (
                    <ServiceBadge state={r.serviceState} />
                  ) : (
                    <StatusBadge status={r.displayState} />
                  )}
                </Td>
                <Td>
                  {r.displayState === 'UPCOMING' && r.serviceState === 'BOOKED' && (
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
                        Change
                      </Button>
                      <Button size="sm" variant="dangerGhost" onClick={() => setCancelling(r)}>
                        Cancel
                      </Button>
                    </div>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <ModifyReservationDialog reservation={editing} onClose={() => setEditing(null)} />
      <CancelReservationDialog reservation={cancelling} onClose={() => setCancelling(null)} />
    </div>
  );
}
