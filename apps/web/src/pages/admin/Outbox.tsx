import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDateTime } from '@/lib/format';
import type { OutboxEmail } from '@/lib/types';
import { Alert, Button, Card, ErrorAlert, Loading, PageHeader, StatusBadge, Table, Tabs, Td } from '@/components/ui';

type Filter = '' | 'PENDING' | 'SENT' | 'FAILED';

export function OutboxPage() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const qc = useQueryClient();
  const [status, setStatus] = useState<Filter>('');
  const [expanded, setExpanded] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ['outbox', status],
    queryFn: () => api<{ counts: Record<string, number>; emails: OutboxEmail[] }>('/admin/outbox', { query: { status } }),
    refetchInterval: 10_000,
  });
  const retry = useMutation({
    mutationFn: (id: number) => api(`/admin/outbox/${id}/retry`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['outbox'] }),
  });
  const c = q.data?.counts ?? {};

  return (
    <div className="space-y-4">
      <PageHeader
        title="Email outbox"
        description="Emails are saved in the same transaction as the booking change and sent in the background. A failed send is retried automatically (5 attempts: after 30 s, 1, 2 and 4 min) and never undoes the booking."
      />
      {!!c.FAILED && (
        <Alert tone="red" title={`${c.FAILED} email(s) failed after all automatic attempts`}>
          Check the mail server, then retry. The in-app notification was already delivered to the customer.
        </Alert>
      )}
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
      <ErrorAlert error={retry.error} />
      <Card>
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorAlert error={q.error} />
        ) : (
          <Table
            head={['#', 'Created', 'Recipient', 'Subject', 'Status', 'Attempts', 'Next attempt / sent', '']}
            empty={!q.data?.emails.length}
          >
            {q.data?.emails.map((e) => (
              <Fragment key={e.id}>
                <tr>
                  <Td className="text-slate-400">{e.id}</Td>
                  <Td>{formatDateTime(e.createdAt, tz)}</Td>
                  <Td>{e.recipient}</Td>
                  <Td className="max-w-xs truncate">{e.subject}</Td>
                  <Td>
                    <StatusBadge status={e.status} />
                  </Td>
                  <Td>
                    {e.attempts}/5{e.manualRetryCount > 0 && <span className="text-xs text-slate-500"> · {e.manualRetryCount} manual</span>}
                  </Td>
                  <Td>
                    {e.status === 'SENT'
                      ? formatDateTime(e.sentAt, tz)
                      : e.status === 'PENDING'
                        ? formatDateTime(e.nextAttemptAt, tz)
                        : '—'}
                  </Td>
                  <Td>
                    <div className="flex gap-1">
                      {e.history.length > 0 && (
                        <Button size="sm" variant="ghost" onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
                          {expanded === e.id ? 'Hide' : 'Log'}
                        </Button>
                      )}
                      {e.status === 'FAILED' && (
                        <Button
                          size="sm"
                          variant="outline"
                          loading={retry.isPending && retry.variables === e.id}
                          onClick={() => retry.mutate(e.id)}
                        >
                          Retry
                        </Button>
                      )}
                    </div>
                  </Td>
                </tr>
                {expanded === e.id && (
                  <tr>
                    <td colSpan={8} className="bg-slate-50 px-4 py-3">
                      <ul className="space-y-1 text-xs">
                        {e.history.map((h, i) => (
                          <li key={i} className={h.succeeded ? 'text-emerald-700' : 'text-red-700'}>
                            Attempt {h.attemptNo} · {formatDateTime(h.finishedAt, tz)} · {h.succeeded ? 'delivered' : h.error}
                          </li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
