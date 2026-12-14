import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDateTime } from '@/lib/format';
import type { AutomationFlow, AutomationRun, Automations } from '@/lib/types';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  ErrorAlert,
  Input,
  Loading,
  PageHeader,
  StatusBadge,
  Switch,
  Table,
  Td,
  cn,
} from '@/components/ui';
import { IconAlert, IconBell, IconChart, IconClock, IconMail, IconPlay, IconReceipt } from '@/components/icons';

type Key = AutomationFlow['key'];

const FIELDS: Record<Key, Array<{ name: string; label: string; type: 'number' | 'time'; unit?: string; min?: number; max?: number }>> = {
  GUEST_REMINDER: [{ name: 'hoursBefore', label: 'Remind guests', type: 'number', unit: 'hours before', min: 1, max: 72 }],
  DAILY_DIGEST: [{ name: 'sendAt', label: 'Send at', type: 'time', unit: 'restaurant time' }],
  HIGH_LOAD_ALERT: [
    { name: 'utilizationPercent', label: 'Alert when load reaches', type: 'number', unit: '% of capacity', min: 30, max: 150 },
    { name: 'daysAhead', label: 'Look ahead', type: 'number', unit: 'days', min: 1, max: 14 },
  ],
  UNPAID_BILL_ALERT: [{ name: 'afterHours', label: 'Alert after a bill is unpaid for', type: 'number', unit: 'hours', min: 1, max: 72 }],
};

const ICON: Record<Key, typeof IconBell> = {
  GUEST_REMINDER: IconMail,
  DAILY_DIGEST: IconChart,
  HIGH_LOAD_ALERT: IconAlert,
  UNPAID_BILL_ALERT: IconReceipt,
};

export function AutomationsPage() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const q = useQuery({ queryKey: ['automations'], queryFn: () => api<Automations>('/admin/automations'), refetchInterval: 15_000 });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorAlert error={q.error} />;
  const d = q.data!;
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operations"
        title="Automations"
        description="Preset flows run by the server's scheduler. Each run is one database transaction, and each action is recorded once, so a guest is never reminded twice and an alert never repeats, even with several app instances."
      />
      {!d.schedulerEnabled ? (
        <Alert tone="amber" title="The scheduler is off on this server">
          AUTOMATION_ENABLED=false. Flows still run when you press Run now.
        </Alert>
      ) : (
        <p className="flex items-center gap-2 text-sm text-slate-600">
          <span className="h-2 w-2 rounded-full bg-emerald-500" /> Scheduler running: checks every {d.tickSeconds} s.
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {d.flows.map((f) => (
          <FlowCard key={f.key} flow={f} tz={tz} />
        ))}
      </div>
      <Card>
        <CardHeader title="Run log" description="The last 50 runs. Scheduled checks that found nothing to do are not logged." />
        <RunTable runs={d.runs} tz={tz} />
      </Card>
    </div>
  );
}

function FlowCard({ flow, tz }: { flow: AutomationFlow; tz: string }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(flow.config).map(([k, v]) => [k, String(v)])),
  );
  const [result, setResult] = useState<{ status: string; summary: string } | null>(null);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['automations'] });
  const patch = useMutation({
    mutationFn: (body: { enabled?: boolean; config?: Record<string, number | string> }) =>
      api(`/admin/automations/${flow.key}`, { method: 'PATCH', body }),
    onSuccess: invalidate,
  });
  const run = useMutation({
    mutationFn: () => api<{ run: { status: string; summary: string } }>(`/admin/automations/${flow.key}/run`, { method: 'POST' }),
    onSuccess: (r) => {
      setResult(r.run);
      invalidate();
    },
  });
  const fields = FIELDS[flow.key];
  const dirty = fields.some((fd) => String(flow.config[fd.name]) !== draft[fd.name]);
  const save = () =>
    patch.mutate({
      config: Object.fromEntries(fields.map((fd) => [fd.name, fd.type === 'number' ? Number(draft[fd.name]) : draft[fd.name]!])),
    });
  const Icon = ICON[flow.key];

  return (
    <Card className={cn(!flow.enabled && 'opacity-90')}>
      <div className="flex items-start gap-3 p-5 pb-4">
        <span
          className={cn(
            'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
            flow.enabled ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-400',
          )}
        >
          <Icon className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-semibold text-slate-900">{flow.name}</h3>
            <Switch
              checked={flow.enabled}
              label={`${flow.enabled ? 'Disable' : 'Enable'} ${flow.name}`}
              disabled={patch.isPending}
              onChange={(enabled) => patch.mutate({ enabled })}
            />
          </div>
          <p className="mt-1 text-sm text-slate-600">{flow.description}</p>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-slate-500">
            <IconClock className="h-3.5 w-3.5" /> {flow.schedule}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3 border-t border-slate-100 px-5 py-4">
        {fields.map((fd) => (
          <label key={fd.name} className="text-sm">
            <span className="mb-1 block text-xs font-medium text-slate-600">{fd.label}</span>
            <span className="flex items-center gap-2">
              <span className={fd.type === 'number' ? 'w-24' : 'w-32'}>
                <Input
                  type={fd.type}
                  min={fd.min}
                  max={fd.max}
                  value={draft[fd.name] ?? ''}
                  onChange={(e) => setDraft({ ...draft, [fd.name]: e.target.value })}
                  aria-label={`${flow.name}: ${fd.label}`}
                />
              </span>
              {fd.unit && <span className="text-xs text-slate-500">{fd.unit}</span>}
            </span>
          </label>
        ))}
        <div className="ml-auto flex gap-2">
          {dirty && (
            <Button size="sm" onClick={save} loading={patch.isPending}>
              Save
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => run.mutate()} loading={run.isPending} disabled={!flow.enabled}>
            <IconPlay className="h-3.5 w-3.5" /> Run now
          </Button>
        </div>
      </div>
      <div className="space-y-2 px-5 pb-4">
        <ErrorAlert error={patch.error ?? run.error} />
        {result && (
          <Alert tone={result.status === 'FAILED' ? 'red' : 'green'}>
            {result.status === 'SKIPPED' ? 'Another run was in progress; nothing done.' : result.summary}
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
          <span>
            <strong className="text-slate-700">{flow.totalActions}</strong> actions so far
          </span>
          {flow.lastRun ? (
            <span className="flex items-center gap-1.5">
              Last run {formatDateTime(flow.lastRun.finishedAt, tz)} <StatusBadge status={flow.lastRun.status} />
            </span>
          ) : (
            <span>No runs yet</span>
          )}
        </div>
      </div>
    </Card>
  );
}

function RunTable({ runs, tz }: { runs: AutomationRun[]; tz: string }) {
  return (
    <Table head={['Finished', 'Flow', 'Trigger', 'Status', 'Actions', 'Summary']} empty={!runs.length}>
      {runs.map((r) => (
        <tr key={r.id}>
          <Td>{formatDateTime(r.finishedAt, tz)}</Td>
          <Td className="font-medium text-slate-900">{r.flowName}</Td>
          <Td>
            <Badge tone={r.trigger === 'MANUAL' ? 'violet' : 'slate'}>
              {r.trigger === 'MANUAL' ? `Manual · ${r.triggeredBy ?? ''}` : 'Scheduled'}
            </Badge>
          </Td>
          <Td>
            <StatusBadge status={r.status} />
          </Td>
          <Td className="tabular-nums">{r.actions}</Td>
          <Td className="max-w-md whitespace-normal text-slate-600">
            {r.error ? <span className="text-red-700">{r.error}</span> : r.summary}
          </Td>
        </tr>
      ))}
    </Table>
  );
}
