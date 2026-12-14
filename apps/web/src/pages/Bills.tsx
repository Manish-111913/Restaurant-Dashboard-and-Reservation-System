import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useConfig } from '@/lib/config';
import { formatDateTime, formatMoney, todayIn } from '@/lib/format';
import type { AdminTable, Bill, StaffMember, WaiterTable } from '@/lib/types';
import { BillComposer, BillDialog, PAYMENT_LABEL } from '@/components/billing';
import { Button, Card, ErrorAlert, Field, Input, Loading, PageHeader, Select, StatusBadge, Table, Td } from '@/components/ui';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function BillsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const config = useConfig().data;
  const tz = config?.timezone ?? 'Asia/Kolkata';
  // Demo data is centred on November 2026; a real restaurant opens on the current month.
  const [filters, setFilters] = useState(() => {
    const [y, m] = (config && !config.demoAccounts ? todayIn(tz) : '2026-11').split('-').map(Number);
    return { year: y!, month: m!, status: '', tableId: '', waiterId: '' };
  });
  const [openId, setOpenId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);

  const bills = useQuery({
    queryKey: ['bills', filters],
    queryFn: () => api<{ bills: Bill[] }>('/bills', { query: { ...filters, limit: 500 } }),
  });
  const tables = useQuery({ queryKey: ['admin-tables'], queryFn: () => api<{ tables: AdminTable[] }>('/admin/tables'), enabled: isAdmin });
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api<{ staff: StaffMember[] }>('/admin/staff'), enabled: isAdmin });
  const mine = useQuery({
    queryKey: ['waiter-tables'],
    queryFn: () => api<{ current: WaiterTable[] }>('/waiter/tables'),
    enabled: !isAdmin,
  });
  // Tables this user can bill: any active table for admins, their current tables for waiters.
  const billable = isAdmin
    ? (tables.data?.tables ?? []).filter((t) => t.isActive).map((t) => ({ id: t.id, name: t.name, waiterName: t.currentWaiter?.fullName }))
    : (mine.data?.current ?? []).map((t) => ({ id: t.tableId, name: t.tableName }));
  const list = bills.data?.bills ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Bills"
        description={
          isAdmin
            ? 'Every bill records the table and the waiter assigned to it when it was issued.'
            : 'Bills for your tables. Open one to show the guest its QR code or to record a cash or card payment.'
        }
        action={
          <Button onClick={() => setCreating(true)} disabled={billable.length === 0}>
            New bill
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Month" htmlFor="b-month">
          <Select id="b-month" value={filters.month} onChange={(e) => setFilters({ ...filters, month: Number(e.target.value) })}>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Year" htmlFor="b-year">
          <Input
            id="b-year"
            type="number"
            className="w-24"
            value={filters.year}
            onChange={(e) => setFilters({ ...filters, year: Number(e.target.value) })}
          />
        </Field>
        <Field label="Status" htmlFor="b-status">
          <Select id="b-status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
            <option value="">All</option>
            <option value="PAID">Paid</option>
            <option value="UNPAID">Unpaid</option>
            <option value="VOIDED">Voided</option>
          </Select>
        </Field>
        {isAdmin && (
          <>
            <Field label="Table" htmlFor="b-table">
              <Select id="b-table" value={filters.tableId} onChange={(e) => setFilters({ ...filters, tableId: e.target.value })}>
                <option value="">All tables</option>
                {tables.data?.tables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Waiter" htmlFor="b-waiter">
              <Select id="b-waiter" value={filters.waiterId} onChange={(e) => setFilters({ ...filters, waiterId: e.target.value })}>
                <option value="">All waiters</option>
                {staff.data?.staff
                  .filter((s) => s.role === 'WAITER')
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName}
                    </option>
                  ))}
              </Select>
            </Field>
          </>
        )}
        <p className="pb-2 text-sm text-slate-500">{list.length} bills</p>
      </div>
      <Card>
        {bills.isLoading ? (
          <Loading />
        ) : bills.error ? (
          <ErrorAlert error={bills.error} />
        ) : (
          <Table
            head={['Bill #', 'Issued', 'Table', 'Waiter', 'Subtotal', 'Tax', 'Total', 'Status', 'Paid by', '']}
            empty={list.length === 0}
          >
            {list.map((b) => (
              <tr key={b.id} className="hover:bg-slate-50">
                <Td className="font-medium">{b.billNumber}</Td>
                <Td>{formatDateTime(b.issuedAt, tz)}</Td>
                <Td>{b.table.name}</Td>
                <Td>{b.waiter.fullName}</Td>
                <Td className="text-right tabular-nums">{formatMoney(b.subtotal)}</Td>
                <Td className="text-right tabular-nums">{formatMoney(b.taxAmount)}</Td>
                <Td className="text-right font-medium tabular-nums">{formatMoney(b.totalAmount)}</Td>
                <Td>
                  <StatusBadge status={b.status} />
                </Td>
                <Td className="text-slate-500">{b.paymentMethod ? PAYMENT_LABEL[b.paymentMethod].split(' ')[0] : ''}</Td>
                <Td>
                  <Button size="sm" variant="ghost" onClick={() => setOpenId(b.id)}>
                    View
                  </Button>
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <BillDialog billId={openId} onClose={() => setOpenId(null)} />
      {creating && <BillComposer onClose={() => setCreating(false)} onCreated={(b) => setOpenId(b.id)} tables={billable} />}
    </div>
  );
}
