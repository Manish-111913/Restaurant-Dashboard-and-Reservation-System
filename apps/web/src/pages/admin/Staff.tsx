import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { StaffMember } from '@/lib/types';
import { Alert, Badge, Button, Card, Dialog, ErrorAlert, Field, Input, Loading, PageHeader, Select, Table, Td } from '@/components/ui';

export function StaffPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const q = useQuery({
    queryKey: ['staff'],
    queryFn: () => api<{ staff: StaffMember[]; tablesPerWaiterGuideline: number }>('/admin/staff'),
  });
  const toggle = useMutation({
    mutationFn: (s: StaffMember) => api(`/admin/staff/${s.id}/${s.isActive ? 'deactivate' : 'activate'}`, { method: 'POST' }),
    onMutate: () => setActionError(null),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['staff'] }),
    onError: setActionError,
  });
  const guideline = q.data?.tablesPerWaiterGuideline ?? 4;
  const warnings = q.data?.staff.filter((s) => s.workloadWarning) ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Staff"
        description="Waiter and administrator accounts. Accounts are deactivated, never deleted, so historical bills keep their waiter."
        action={<Button onClick={() => setCreating(true)}>Add staff member</Button>}
      />
      {warnings.length > 0 && (
        <Alert tone="amber" title="Workload check">
          The guideline is {guideline} tables per waiter. {warnings.map((w) => `${w.fullName} has ${w.currentTableCount}`).join('; ')}.
        </Alert>
      )}
      {actionError instanceof ApiError && actionError.code === 'WAITER_HAS_ASSIGNMENTS' ? (
        <Alert tone="red" title={actionError.message}>
          Use Tables &amp; waiters to move this waiter&apos;s tables to someone else, then try again.
        </Alert>
      ) : (
        <ErrorAlert error={actionError} />
      )}
      <Card>
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorAlert error={q.error} />
        ) : (
          <Table head={['Name', 'Email', 'Role', 'Tables now', 'Status', '']}>
            {q.data!.staff.map((s) => (
              <tr key={s.id}>
                <Td className="font-medium">{s.fullName}</Td>
                <Td>{s.email}</Td>
                <Td>
                  <Badge tone={s.role === 'ADMIN' ? 'violet' : 'blue'}>{s.role.toLowerCase()}</Badge>
                </Td>
                <Td>
                  {s.role === 'WAITER' ? (
                    <span className={s.workloadWarning ? 'font-medium text-amber-700' : ''}>
                      {s.currentTableCount}
                      {s.workloadWarning && ' ⚠'}
                    </span>
                  ) : (
                    '—'
                  )}
                </Td>
                <Td>{s.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                <Td>
                  {s.id !== user?.id && (
                    <Button
                      size="sm"
                      variant={s.isActive ? 'dangerGhost' : 'ghost'}
                      loading={toggle.isPending && toggle.variables?.id === s.id}
                      onClick={() => toggle.mutate(s)}
                    >
                      {s.isActive ? 'Deactivate' : 'Activate'}
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {creating && <CreateStaffDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function CreateStaffDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({ fullName: '', email: '', phone: '', password: '', role: 'WAITER' as 'WAITER' | 'ADMIN' });
  const m = useMutation({
    mutationFn: () => api('/admin/staff', { method: 'POST', body: { ...v, phone: v.phone || undefined } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['staff'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add staff member"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => m.mutate()} loading={m.isPending} disabled={!v.fullName || !v.email || v.password.length < 8}>
            Create account
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" htmlFor="st-name">
          <Input id="st-name" value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} />
        </Field>
        <Field label="Role" htmlFor="st-role">
          <Select id="st-role" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as 'WAITER' | 'ADMIN' })}>
            <option value="WAITER">Waiter</option>
            <option value="ADMIN">Administrator</option>
          </Select>
        </Field>
        <Field label="Email" htmlFor="st-email">
          <Input id="st-email" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
        </Field>
        <Field label="Phone (optional)" htmlFor="st-phone">
          <Input id="st-phone" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} />
        </Field>
        <Field label="Initial password (min. 8 characters)" htmlFor="st-pass">
          <Input
            id="st-pass"
            type="password"
            autoComplete="new-password"
            value={v.password}
            onChange={(e) => setV({ ...v, password: e.target.value })}
          />
        </Field>
      </div>
      <p className="text-xs text-slate-500">New waiters have no tables until you assign some under Tables &amp; waiters.</p>
      <ErrorAlert error={m.error} />
    </Dialog>
  );
}
