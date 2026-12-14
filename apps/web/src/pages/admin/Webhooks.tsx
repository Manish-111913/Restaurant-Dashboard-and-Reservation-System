import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDateTime } from '@/lib/format';
import type { WebhookDelivery, WebhookEndpoint } from '@/lib/types';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Dialog,
  Empty,
  ErrorAlert,
  Field,
  Input,
  Loading,
  PageHeader,
  StatusBadge,
  Switch,
  Table,
  Tabs,
  Td,
} from '@/components/ui';
import { IconExternal, IconKey, IconPlus, IconSend, IconWebhook } from '@/components/icons';

const INSPECTOR_URL = 'http://localhost:8090/s/5af7f0a8-7ab1-4d2e-9c3a-5e1f00d1ab1e';
type Filter = '' | 'PENDING' | 'SENT' | 'FAILED';

export function WebhooksPage() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const endpoints = useQuery({
    queryKey: ['webhooks'],
    queryFn: () => api<{ events: string[]; endpoints: WebhookEndpoint[] }>('/admin/webhooks'),
    refetchInterval: 10_000,
  });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Integrations"
        title="Webhooks"
        description="Send reservation, bill and forecast events to other systems. Events are saved in the same transaction as the change, then delivered in the background, signed with HMAC-SHA256 and retried (30 s, 1, 2, 4 min) before being marked failed."
        action={
          <>
            <a href={INSPECTOR_URL} target="_blank" rel="noreferrer">
              <Button variant="outline" size="sm">
                <IconExternal className="h-4 w-4" /> Demo inspector
              </Button>
            </a>
            <Button size="sm" onClick={() => setCreating(true)}>
              <IconPlus className="h-4 w-4" /> Add endpoint
            </Button>
          </>
        }
      />

      {endpoints.isLoading ? (
        <Loading />
      ) : endpoints.error ? (
        <ErrorAlert error={endpoints.error} />
      ) : endpoints.data!.endpoints.length === 0 ? (
        <Empty>No endpoints yet. Add one to start receiving events.</Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {endpoints.data!.endpoints.map((e) => (
            <EndpointCard key={e.id} endpoint={e} tz={tz} onSecret={(value) => setSecret({ name: e.name, value })} />
          ))}
        </div>
      )}

      <SignatureHelp />
      <Deliveries tz={tz} />

      {creating && endpoints.data && (
        <CreateDialog
          events={endpoints.data.events}
          onClose={() => setCreating(false)}
          onCreated={(name, value) => {
            setCreating(false);
            setSecret({ name, value });
          }}
        />
      )}
      <Dialog
        open={!!secret}
        onClose={() => setSecret(null)}
        title="Signing secret"
        footer={<Button onClick={() => setSecret(null)}>Done</Button>}
      >
        <Alert tone="amber" title="Copy it now">
          This is the only time the full secret for “{secret?.name}” is shown. The receiver uses it to verify the X-Saffron-Signature
          header.
        </Alert>
        <code className="block break-all rounded-lg bg-slate-900 px-3 py-2 font-mono text-sm text-emerald-300">{secret?.value}</code>
      </Dialog>
    </div>
  );
}

function EndpointCard({ endpoint: e, tz, onSecret }: { endpoint: WebhookEndpoint; tz: string; onSecret: (s: string) => void }) {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['webhooks'] });
    qc.invalidateQueries({ queryKey: ['webhook-deliveries'] });
  };
  const toggle = useMutation({
    mutationFn: (isActive: boolean) => api(`/admin/webhooks/${e.id}`, { method: 'PATCH', body: { isActive } }),
    onSuccess: refresh,
  });
  const test = useMutation({
    mutationFn: () => api(`/admin/webhooks/${e.id}/test`, { method: 'POST' }),
    onSuccess: () => {
      setNotice('Test event queued. It appears in the delivery log within a few seconds.');
      refresh();
    },
  });
  const rotate = useMutation({
    mutationFn: () => api<{ secret: string }>(`/admin/webhooks/${e.id}/rotate-secret`, { method: 'POST' }),
    onSuccess: (r) => {
      onSecret(r.secret);
      refresh();
    },
  });
  return (
    <Card>
      <div className="flex items-start gap-3 p-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
          <IconWebhook className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3">
            <h3 className="truncate font-semibold text-slate-900">{e.name}</h3>
            <Switch checked={e.isActive} label={`${e.isActive ? 'Disable' : 'Enable'} ${e.name}`} onChange={(v) => toggle.mutate(v)} />
          </div>
          <p className="mt-0.5 truncate font-mono text-xs text-slate-500" title={e.url}>
            {e.url}
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {e.events.map((ev) => (
              <Badge key={ev} tone="brand">
                {ev}
              </Badge>
            ))}
          </div>
        </div>
      </div>
      <div className="grid grid-cols-3 divide-x divide-slate-100 border-y border-slate-100 text-center">
        {(
          [
            ['Delivered', e.stats.sent, 'text-emerald-700'],
            ['Pending', e.stats.pending, 'text-amber-700'],
            ['Failed', e.stats.failed, 'text-red-700'],
          ] as const
        ).map(([label, n, color]) => (
          <div key={label} className="py-3">
            <p className={`text-lg font-bold tabular-nums ${color}`}>{n}</p>
            <p className="text-xs text-slate-500">{label}</p>
          </div>
        ))}
      </div>
      <div className="space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => test.mutate()} loading={test.isPending} disabled={!e.isActive}>
            <IconSend className="h-3.5 w-3.5" /> Send test
          </Button>
          <Button size="sm" variant="ghost" onClick={() => rotate.mutate()} loading={rotate.isPending}>
            <IconKey className="h-3.5 w-3.5" /> Rotate secret
          </Button>
          <span className="ml-auto text-xs text-slate-500">
            Secret {e.secretPreview} · last delivery {e.lastDeliveryAt ? formatDateTime(e.lastDeliveryAt, tz) : 'never'}
          </span>
        </div>
        <ErrorAlert error={toggle.error ?? test.error ?? rotate.error} />
        {notice && <Alert tone="green">{notice}</Alert>}
      </div>
    </Card>
  );
}

function CreateDialog({
  events,
  onClose,
  onCreated,
}: {
  events: string[];
  onClose: () => void;
  onCreated: (name: string, secret: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [selected, setSelected] = useState<string[]>(events.filter((e) => e.startsWith('reservation.')));
  const create = useMutation({
    mutationFn: () => api<{ secret: string }>('/admin/webhooks', { method: 'POST', body: { name, url, events: selected } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['webhooks'] });
      onCreated(name, r.secret);
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add webhook endpoint"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!name || !url || !selected.length}>
            Create
          </Button>
        </>
      }
    >
      <Field label="Name" htmlFor="wh-name">
        <Input id="wh-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Kitchen display" />
      </Field>
      <Field label="URL" htmlFor="wh-url">
        <Input id="wh-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/saffron" />
      </Field>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-700">Events</legend>
        <div className="grid grid-cols-2 gap-2">
          {events.map((ev) => (
            <label key={ev} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50">
              <input
                type="checkbox"
                className="accent-brand-600"
                checked={selected.includes(ev)}
                onChange={(e) => setSelected(e.target.checked ? [...selected, ev] : selected.filter((x) => x !== ev))}
              />
              <span className="font-mono text-xs">{ev}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className="text-xs text-slate-500">Only admins can add endpoints. The server will call this URL, so use systems you trust.</p>
      <ErrorAlert error={create.error} />
    </Dialog>
  );
}

function SignatureHelp() {
  return (
    <Card>
      <CardHeader title="Verifying a delivery" description="Every request is a JSON POST with these headers" />
      <div className="grid gap-4 px-5 pb-5 lg:grid-cols-2">
        <ul className="space-y-1.5 font-mono text-xs text-slate-700">
          <li>X-Saffron-Event: reservation.confirmed</li>
          <li>X-Saffron-Event-Id: &lt;uuid, same on every retry&gt;</li>
          <li>X-Saffron-Delivery: &lt;delivery id&gt;</li>
          <li>X-Saffron-Timestamp: &lt;unix seconds&gt;</li>
          <li>X-Saffron-Signature: sha256=&lt;hex&gt;</li>
        </ul>
        <pre className="overflow-x-auto rounded-xl bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">{`expected = HMAC_SHA256(secret, timestamp + "." + rawBody)
accept if  signature == "sha256=" + hex(expected)
       and |now - timestamp| < 5 minutes
dedupe on  X-Saffron-Event-Id`}</pre>
      </div>
    </Card>
  );
}

function Deliveries({ tz }: { tz: string }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Filter>('');
  const [open, setOpen] = useState<WebhookDelivery | null>(null);
  const q = useQuery({
    queryKey: ['webhook-deliveries', status],
    queryFn: () =>
      api<{ counts: Record<string, number>; deliveries: WebhookDelivery[] }>('/admin/webhook-deliveries', { query: { status } }),
    refetchInterval: 5_000,
  });
  const retry = useMutation({
    mutationFn: (id: number) => api(`/admin/webhook-deliveries/${id}/retry`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['webhook-deliveries'] });
      qc.invalidateQueries({ queryKey: ['webhooks'] });
    },
  });
  const c = q.data?.counts ?? {};
  return (
    <Card>
      <CardHeader
        title="Delivery log"
        description="The latest 200 deliveries"
        action={
          <Tabs
            value={status}
            onChange={setStatus}
            tabs={[
              { value: '', label: 'All' },
              { value: 'PENDING', label: `Pending (${c.PENDING ?? 0})` },
              { value: 'SENT', label: `Sent (${c.SENT ?? 0})` },
              { value: 'FAILED', label: `Failed (${c.FAILED ?? 0})` },
            ]}
          />
        }
      />
      <ErrorAlert error={retry.error} />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorAlert error={q.error} />
      ) : (
        <Table head={['#', 'Created', 'Event', 'Endpoint', 'Status', 'Attempts', 'Last response', '']} empty={!q.data?.deliveries.length}>
          {q.data?.deliveries.map((d) => (
            <tr key={d.id}>
              <Td className="text-slate-400">{d.id}</Td>
              <Td>{formatDateTime(d.createdAt, tz)}</Td>
              <Td className="font-mono text-xs">{d.eventType}</Td>
              <Td>{d.endpointName}</Td>
              <Td>
                <StatusBadge status={d.status} />
              </Td>
              <Td className="tabular-nums">
                {d.attempts}/5{d.manualRetryCount > 0 && <span className="text-xs text-slate-500"> · {d.manualRetryCount} manual</span>}
              </Td>
              <Td className="max-w-xs truncate text-xs">
                {d.lastStatusCode ? `HTTP ${d.lastStatusCode}` : ''} {d.lastError ?? ''}
                {!d.lastStatusCode && !d.lastError && '—'}
              </Td>
              <Td>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(d)}>
                    Details
                  </Button>
                  {d.status === 'FAILED' && (
                    <Button
                      size="sm"
                      variant="outline"
                      loading={retry.isPending && retry.variables === d.id}
                      onClick={() => retry.mutate(d.id)}
                    >
                      Retry
                    </Button>
                  )}
                </div>
              </Td>
            </tr>
          ))}
        </Table>
      )}
      <Dialog open={!!open} onClose={() => setOpen(null)} title={open ? `Delivery #${open.id} · ${open.eventType}` : ''} wide>
        {open && (
          <>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-slate-500">Status</dt>
                <dd>
                  <StatusBadge status={open.status} />
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Endpoint</dt>
                <dd>{open.endpointName}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Delivered</dt>
                <dd>{open.deliveredAt ? formatDateTime(open.deliveredAt, tz) : '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Next attempt</dt>
                <dd>{open.status === 'PENDING' ? formatDateTime(open.nextAttemptAt, tz) : '—'}</dd>
              </div>
            </dl>
            <div>
              <p className="mb-1 text-xs font-medium text-slate-500">Event id {open.eventId}</p>
              <pre className="max-h-72 overflow-auto rounded-xl bg-slate-900 p-3 text-xs text-slate-100">
                {JSON.stringify(open.payload, null, 2)}
              </pre>
            </div>
            <div>
              <p className="mb-1 text-xs font-medium text-slate-500">Attempts</p>
              {open.history.length === 0 ? (
                <p className="text-sm text-slate-500">Not attempted yet.</p>
              ) : (
                <ul className="space-y-1 text-xs">
                  {open.history.map((h) => (
                    <li key={h.attemptNo} className={h.succeeded ? 'text-emerald-700' : 'text-red-700'}>
                      Attempt {h.attemptNo} · {formatDateTime(h.finishedAt, tz)} · {h.statusCode ? `HTTP ${h.statusCode}` : ''}{' '}
                      {h.succeeded ? 'delivered' : h.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </Dialog>
    </Card>
  );
}
