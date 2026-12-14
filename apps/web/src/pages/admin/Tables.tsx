import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDateTime, todayIn, tzLabel, zonedToIso } from '@/lib/format';
import type { AdminTable, Assignment, StaffMember } from '@/lib/types';
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  ErrorAlert,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
  StatusBadge,
  Table,
  Td,
  Tabs,
} from '@/components/ui';

type DialogState =
  | { kind: 'create' }
  | { kind: 'edit'; table: AdminTable }
  | { kind: 'assign'; table: AdminTable }
  | { kind: 'history'; table: AdminTable }
  | { kind: 'deactivate'; table: AdminTable }
  | { kind: 'activate'; table: AdminTable }
  | { kind: 'swap' }
  | null;

export function TablesPage() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const [dialog, setDialog] = useState<DialogState>(null);
  const tables = useQuery({ queryKey: ['admin-tables'], queryFn: () => api<{ tables: AdminTable[] }>('/admin/tables') });
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api<{ staff: StaffMember[] }>('/admin/staff') });
  const waiters = (staff.data?.staff ?? []).filter((s) => s.role === 'WAITER' && s.isActive);
  const list = tables.data?.tables ?? [];
  const close = () => setDialog(null);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Tables & waiters"
        description="Manage tables and who serves them. Assignment changes keep a full history; past bills keep their original waiter."
        action={
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setDialog({ kind: 'swap' })}>
              Swap waiters
            </Button>
            <Button onClick={() => setDialog({ kind: 'create' })}>Add table</Button>
          </div>
        }
      />
      <Card>
        {tables.isLoading ? (
          <Loading />
        ) : tables.error ? (
          <ErrorAlert error={tables.error} />
        ) : (
          <>
            <datalist id="table-areas">
              {[...new Set(['Main Hall', 'Terrace', 'Garden', ...list.map((t) => t.area)])].map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
            <Table head={['Table', 'Area', 'Seats', 'Status', 'Current waiter', 'Next change', 'Upcoming bookings', '']}>
              {list.map((t) => (
                <tr key={t.id} className={t.isActive ? '' : 'bg-slate-50 text-slate-400'}>
                  <Td className="font-medium">{t.name}</Td>
                  <Td>{t.area}</Td>
                  <Td>{t.capacity}</Td>
                  <Td>{t.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                  <Td>{t.currentWaiter?.fullName ?? '—'}</Td>
                  <Td>{t.nextChange ? `${t.nextChange.waiterName} from ${formatDateTime(t.nextChange.at, tz)}` : '—'}</Td>
                  <Td>{t.upcomingReservations}</Td>
                  <Td>
                    <div className="flex justify-end gap-1">
                      {t.isActive ? (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'assign', table: t })}>
                            Reassign
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'edit', table: t })}>
                            Edit
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'history', table: t })}>
                            History
                          </Button>
                          <Button size="sm" variant="dangerGhost" onClick={() => setDialog({ kind: 'deactivate', table: t })}>
                            Deactivate
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'history', table: t })}>
                            History
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setDialog({ kind: 'activate', table: t })}>
                            Activate
                          </Button>
                        </>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </Table>
          </>
        )}
      </Card>

      {dialog?.kind === 'create' && (
        <CreateTableDialog waiters={waiters} onClose={close} nextNumber={Math.max(0, ...list.map((t) => t.tableNumber)) + 1} />
      )}
      {dialog?.kind === 'edit' && <EditTableDialog table={dialog.table} onClose={close} />}
      {dialog?.kind === 'assign' && <AssignDialog table={dialog.table} waiters={waiters} tz={tz} onClose={close} />}
      {dialog?.kind === 'history' && <HistoryDialog table={dialog.table} tz={tz} onClose={close} />}
      {dialog?.kind === 'deactivate' && <DeactivateDialog table={dialog.table} tz={tz} onClose={close} />}
      {dialog?.kind === 'activate' && <ActivateDialog table={dialog.table} waiters={waiters} onClose={close} />}
      {dialog?.kind === 'swap' && <SwapDialog tables={list.filter((t) => t.isActive)} tz={tz} onClose={close} />}
    </div>
  );
}

function useTableMutation<T>(fn: (v: T) => Promise<unknown>, onClose: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-tables'] });
      qc.invalidateQueries({ queryKey: ['staff'] });
      qc.invalidateQueries({ queryKey: ['assignments'] });
      qc.invalidateQueries({ queryKey: ['config'] });
      onClose();
    },
    onError: (e) => {
      // Someone else changed the table meanwhile: reload so the next attempt uses the fresh version.
      if (e instanceof ApiError && e.code === 'STALE_VERSION') qc.invalidateQueries({ queryKey: ['admin-tables'] });
    },
  });
}

function Footer({
  onClose,
  onSubmit,
  pending,
  label,
  disabled,
  danger,
}: {
  onClose: () => void;
  onSubmit: () => void;
  pending: boolean;
  label: string;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <>
      <Button variant="outline" onClick={onClose} disabled={pending}>
        Cancel
      </Button>
      <Button variant={danger ? 'danger' : 'primary'} onClick={onSubmit} loading={pending} disabled={disabled}>
        {label}
      </Button>
    </>
  );
}

function WaiterSelect({
  waiters,
  value,
  onChange,
  id,
}: {
  waiters: StaffMember[];
  value: number;
  onChange: (v: number) => void;
  id: string;
}) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      <option value={0}>Select a waiter…</option>
      {waiters.map((w) => (
        <option key={w.id} value={w.id}>
          {w.fullName} ({w.currentTableCount ?? 0} tables now)
        </option>
      ))}
    </Select>
  );
}

function CreateTableDialog({ waiters, onClose, nextNumber }: { waiters: StaffMember[]; onClose: () => void; nextNumber: number }) {
  const [v, setV] = useState({
    tableNumber: nextNumber,
    name: `T${String(nextNumber).padStart(2, '0')}`,
    capacity: 4,
    area: 'Main Hall',
    waiterId: 0,
  });
  const m = useTableMutation(() => api('/admin/tables', { method: 'POST', body: v }), onClose);
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add table"
      footer={
        <Footer
          onClose={onClose}
          onSubmit={() => m.mutate(undefined)}
          pending={m.isPending}
          label="Add table"
          disabled={!v.waiterId || !v.name.trim() || !v.area.trim()}
        />
      }
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Number" htmlFor="ct-num">
          <Input
            id="ct-num"
            type="number"
            min={1}
            value={v.tableNumber}
            onChange={(e) => setV({ ...v, tableNumber: Number(e.target.value) })}
          />
        </Field>
        <Field label="Name" htmlFor="ct-name">
          <Input id="ct-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        </Field>
        <Field label="Seats" htmlFor="ct-cap">
          <Input
            id="ct-cap"
            type="number"
            min={1}
            max={20}
            value={v.capacity}
            onChange={(e) => setV({ ...v, capacity: Number(e.target.value) })}
          />
        </Field>
      </div>
      <Field label="Area" htmlFor="ct-area">
        <Input id="ct-area" list="table-areas" value={v.area} onChange={(e) => setV({ ...v, area: e.target.value })} />
      </Field>
      <Field label="Waiter (every active table needs one)" htmlFor="ct-waiter">
        <WaiterSelect id="ct-waiter" waiters={waiters} value={v.waiterId} onChange={(waiterId) => setV({ ...v, waiterId })} />
        {waiters.length === 0 && (
          <p className="mt-1 text-sm text-amber-700">
            No active waiters yet.{' '}
            <Link className="font-medium underline" to="/admin/staff">
              Add a waiter in Staff
            </Link>{' '}
            first.
          </p>
        )}
      </Field>
      <ErrorAlert error={m.error} />
    </Dialog>
  );
}

function EditTableDialog({ table, onClose }: { table: AdminTable; onClose: () => void }) {
  const [v, setV] = useState({ name: table.name, capacity: table.capacity, area: table.area });
  const body = {
    ...(v.name !== table.name ? { name: v.name } : {}),
    ...(v.capacity !== table.capacity ? { capacity: v.capacity } : {}),
    ...(v.area.trim() && v.area !== table.area ? { area: v.area } : {}),
  };
  const m = useTableMutation(() => api(`/admin/tables/${table.id}`, { method: 'PATCH', body }), onClose);
  const details =
    m.error instanceof ApiError && m.error.code === 'CAPACITY_CONFLICT'
      ? (m.error.details as { reservations: Array<{ id: number; partySize: number }> })
      : null;
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Edit ${table.name}`}
      footer={
        <Footer
          onClose={onClose}
          onSubmit={() => m.mutate(undefined)}
          pending={m.isPending}
          label="Save"
          disabled={!Object.keys(body).length}
        />
      }
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="et-name">
          <Input id="et-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        </Field>
        <Field label="Seats" htmlFor="et-cap">
          <Input
            id="et-cap"
            type="number"
            min={1}
            max={20}
            value={v.capacity}
            onChange={(e) => setV({ ...v, capacity: Number(e.target.value) })}
          />
        </Field>
        <Field label="Area" htmlFor="et-area">
          <Input id="et-area" list="table-areas" value={v.area} onChange={(e) => setV({ ...v, area: e.target.value })} />
        </Field>
      </div>
      <p className="text-xs text-slate-500">Capacity can only be reduced if no ongoing or future booking needs more seats.</p>
      {details ? (
        <Alert tone="red" title={m.error!.message}>
          Affected reservations: {details.reservations.map((r) => `#${r.id} (${r.partySize} guests)`).join(', ')}
        </Alert>
      ) : (
        <ErrorAlert error={m.error} />
      )}
    </Dialog>
  );
}

/** "Now" or a future restaurant-local date and time. */
function EffectivePicker({
  tz,
  value,
  onChange,
}: {
  tz: string;
  value: { mode: 'now' | 'later'; date: string; time: string };
  onChange: (v: { mode: 'now' | 'later'; date: string; time: string }) => void;
}) {
  return (
    <div className="space-y-3">
      <Tabs
        value={value.mode}
        onChange={(mode) => onChange({ ...value, mode })}
        tabs={[
          { value: 'now', label: 'Effective now' },
          { value: 'later', label: 'Schedule for later' },
        ]}
      />
      {value.mode === 'later' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date" htmlFor="eff-date">
            <Input
              id="eff-date"
              type="date"
              min={todayIn(tz)}
              value={value.date}
              onChange={(e) => onChange({ ...value, date: e.target.value })}
            />
          </Field>
          <Field label={`Time (${tzLabel(tz)})`} htmlFor="eff-time">
            <Input id="eff-time" type="time" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value })} />
          </Field>
        </div>
      )}
    </div>
  );
}
const effectiveFromOf = (v: { mode: 'now' | 'later'; date: string; time: string }, tz: string) =>
  v.mode === 'later' && v.date && v.time ? { effectiveFrom: zonedToIso(v.date, v.time, tz) } : {};

function AssignDialog({ table, waiters, tz, onClose }: { table: AdminTable; waiters: StaffMember[]; tz: string; onClose: () => void }) {
  const [waiterId, setWaiterId] = useState(0);
  const [eff, setEff] = useState({ mode: 'now' as 'now' | 'later', date: todayIn(tz), time: '17:00' });
  const m = useTableMutation(
    () =>
      api(`/admin/tables/${table.id}/assignments`, {
        method: 'POST',
        body: { waiterId, expectedVersion: table.version, ...effectiveFromOf(eff, tz) },
      }),
    onClose,
  );
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Reassign ${table.name}`}
      footer={
        <Footer onClose={onClose} onSubmit={() => m.mutate(undefined)} pending={m.isPending} label="Save assignment" disabled={!waiterId} />
      }
    >
      <p className="text-sm text-slate-600">
        Currently served by <span className="font-medium">{table.currentWaiter?.fullName ?? 'nobody'}</span>. Earlier history is never
        rewritten; bills already issued keep their waiter.
      </p>
      <Field label="New waiter" htmlFor="as-waiter">
        <WaiterSelect
          id="as-waiter"
          waiters={waiters.filter((w) => w.id !== table.currentWaiter?.id)}
          value={waiterId}
          onChange={setWaiterId}
        />
      </Field>
      <EffectivePicker tz={tz} value={eff} onChange={setEff} />
      <ErrorAlert error={m.error} />
    </Dialog>
  );
}

function HistoryDialog({ table, tz, onClose }: { table: AdminTable; tz: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['assignments', table.id],
    queryFn: () => api<{ assignments: Assignment[] }>(`/admin/tables/${table.id}/assignments`),
  });
  const m = useTableMutation(
    (id: number) => api(`/admin/assignments/${id}/cancel`, { method: 'POST', body: { expectedVersion: table.version } }),
    onClose,
  );
  return (
    <Dialog open onClose={onClose} title={`${table.name}: waiter history`} wide>
      {q.isLoading ? (
        <Loading />
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200">
          <Table head={['Waiter', 'From', 'To', 'State', '']}>
            {[...(q.data?.assignments ?? [])].reverse().map((a) => (
              <tr key={a.id}>
                <Td className="font-medium">
                  {a.waiterName} {!a.waiterActive && <Badge>inactive</Badge>}
                </Td>
                <Td>{formatDateTime(a.effectiveFrom, tz)}</Td>
                <Td>{a.effectiveTo ? formatDateTime(a.effectiveTo, tz) : 'Open-ended'}</Td>
                <Td>
                  <StatusBadge status={a.state} />
                </Td>
                <Td>
                  {a.state === 'SCHEDULED' && (
                    <Button size="sm" variant="dangerGhost" loading={m.isPending} onClick={() => m.mutate(a.id)}>
                      Cancel
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      <ErrorAlert error={m.error ?? q.error} />
    </Dialog>
  );
}

function DeactivateDialog({ table, tz, onClose }: { table: AdminTable; tz: string; onClose: () => void }) {
  const m = useTableMutation(
    () => api(`/admin/tables/${table.id}/deactivate`, { method: 'POST', body: { expectedVersion: table.version } }),
    onClose,
  );
  const blocked =
    m.error instanceof ApiError && m.error.code === 'TABLE_HAS_RESERVATIONS'
      ? (m.error.details as { reservations: Array<{ id: number; startsAt: string; partySize: number }> }).reservations
      : null;
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Deactivate ${table.name}?`}
      footer={<Footer onClose={onClose} onSubmit={() => m.mutate(undefined)} pending={m.isPending} label="Deactivate" danger />}
    >
      <p className="text-sm text-slate-600">
        The table will no longer be bookable and its waiter assignment ends now. It is never deleted, so its history and bills stay intact.
      </p>
      {blocked ? (
        <Alert tone="red" title={m.error!.message}>
          <ul className="list-disc pl-5">
            {blocked.map((r) => (
              <li key={r.id}>
                #{r.id}: {formatDateTime(r.startsAt, tz)} ({r.partySize} guests)
              </li>
            ))}
          </ul>
        </Alert>
      ) : (
        <ErrorAlert error={m.error} />
      )}
    </Dialog>
  );
}

function ActivateDialog({ table, waiters, onClose }: { table: AdminTable; waiters: StaffMember[]; onClose: () => void }) {
  const [waiterId, setWaiterId] = useState(0);
  const m = useTableMutation(() => api(`/admin/tables/${table.id}/activate`, { method: 'POST', body: { waiterId } }), onClose);
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Activate ${table.name}`}
      footer={<Footer onClose={onClose} onSubmit={() => m.mutate(undefined)} pending={m.isPending} label="Activate" disabled={!waiterId} />}
    >
      <Field label="Waiter from now on" htmlFor="ac-waiter">
        <WaiterSelect id="ac-waiter" waiters={waiters} value={waiterId} onChange={setWaiterId} />
      </Field>
      <ErrorAlert error={m.error} />
    </Dialog>
  );
}

function SwapDialog({ tables, tz, onClose }: { tables: AdminTable[]; tz: string; onClose: () => void }) {
  const [a, setA] = useState(tables[0]?.id ?? 0);
  const [b, setB] = useState(tables[1]?.id ?? 0);
  const [eff, setEff] = useState({ mode: 'now' as 'now' | 'later', date: todayIn(tz), time: '17:00' });
  const ta = tables.find((t) => t.id === a);
  const tb = tables.find((t) => t.id === b);
  const m = useTableMutation(
    () =>
      api('/admin/assignments/swap', {
        method: 'POST',
        body: { tableAId: a, tableBId: b, expectedVersionA: ta!.version, expectedVersionB: tb!.version, ...effectiveFromOf(eff, tz) },
      }),
    onClose,
  );
  const option = (t: AdminTable) => (
    <option key={t.id} value={t.id}>
      {t.name} ({t.currentWaiter?.fullName ?? 'no waiter'})
    </option>
  );
  return (
    <Dialog
      open
      onClose={onClose}
      title="Swap waiters between two tables"
      footer={
        <Footer
          onClose={onClose}
          onSubmit={() => m.mutate(undefined)}
          pending={m.isPending}
          label="Swap"
          disabled={!ta || !tb || a === b}
        />
      }
    >
      <p className="text-sm text-slate-600">Both changes are saved together, or neither is.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Table A" htmlFor="sw-a">
          <Select id="sw-a" value={a} onChange={(e) => setA(Number(e.target.value))}>
            {tables.map(option)}
          </Select>
        </Field>
        <Field label="Table B" htmlFor="sw-b">
          <Select id="sw-b" value={b} onChange={(e) => setB(Number(e.target.value))}>
            {tables.map(option)}
          </Select>
        </Field>
      </div>
      <EffectivePicker tz={tz} value={eff} onChange={setEff} />
      <ErrorAlert error={m.error} />
    </Dialog>
  );
}
