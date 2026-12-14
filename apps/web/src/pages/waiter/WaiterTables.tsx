import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDateTime } from '@/lib/format';
import type { WaiterTable } from '@/lib/types';
import { Link } from 'react-router';
import { IconFloor, IconTable } from '@/components/icons';
import { Button, Card, CardBody, CardHeader, Empty, ErrorAlert, Loading, PageHeader, Table, Td } from '@/components/ui';

export function WaiterTablesPage() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const q = useQuery({
    queryKey: ['waiter-tables'],
    queryFn: () => api<{ current: WaiterTable[]; upcoming: WaiterTable[]; history: WaiterTable[] }>('/waiter/tables'),
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorAlert error={q.error} />;
  const d = q.data!;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Service"
        title="My tables"
        description="Tables you are responsible for right now, upcoming changes and your assignment history."
        action={
          <Link to="/waiter/floor">
            <Button variant="outline">
              <IconFloor className="h-4 w-4" /> Live floor
            </Button>
          </Link>
        }
      />
      {d.current.length === 0 ? (
        <Empty>You have no tables assigned right now.</Empty>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {d.current.map((t) => (
            <Card key={t.assignmentId} className="p-4">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                  <IconTable className="h-5 w-5" />
                </span>
                <div>
                  <p className="text-lg font-semibold leading-tight">{t.tableName}</p>
                  <p className="text-sm text-slate-500">{t.capacity} seats</p>
                </div>
              </div>
              <p className="mt-2 text-xs text-slate-400">
                Since {formatDateTime(t.effectiveFrom, tz)}
                {t.effectiveTo && <> · until {formatDateTime(t.effectiveTo, tz)}</>}
              </p>
            </Card>
          ))}
        </div>
      )}
      {d.upcoming.length > 0 && (
        <Card>
          <CardHeader title="Scheduled assignments" description="Tables you will take over at the time shown." />
          <AssignmentTable rows={d.upcoming} tz={tz} />
        </Card>
      )}
      <Card>
        <CardHeader title="Assignment history" />
        <CardBody className="p-0">
          <AssignmentTable rows={d.history} tz={tz} />
        </CardBody>
      </Card>
    </div>
  );
}

function AssignmentTable({ rows, tz }: { rows: WaiterTable[]; tz: string }) {
  return (
    <Table head={['Table', 'Seats', 'From', 'To']} empty={rows.length === 0}>
      {rows.map((r) => (
        <tr key={r.assignmentId}>
          <Td className="font-medium">{r.tableName}</Td>
          <Td>{r.capacity}</Td>
          <Td>{formatDateTime(r.effectiveFrom, tz)}</Td>
          <Td>{r.effectiveTo ? formatDateTime(r.effectiveTo, tz) : 'Open-ended'}</Td>
        </tr>
      ))}
    </Table>
  );
}
