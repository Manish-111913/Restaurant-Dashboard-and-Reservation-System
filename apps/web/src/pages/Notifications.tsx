import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDateTime } from '@/lib/format';
import type { Notification } from '@/lib/types';
import { Button, Card, Empty, ErrorAlert, Loading, PageHeader, cn } from '@/components/ui';

export function NotificationsPage() {
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ unreadCount: number; notifications: Notification[] }>('/notifications'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] });
  const readOne = useMutation({ mutationFn: (id: number) => api(`/notifications/${id}/read`, { method: 'POST' }), onSuccess: refresh });
  const readAll = useMutation({ mutationFn: () => api('/notifications/read-all', { method: 'POST' }), onSuccess: refresh });

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Notifications"
        description="Booking confirmations, changes and cancellations. The same messages are also emailed to you."
        action={
          !!q.data?.unreadCount && (
            <Button variant="outline" size="sm" onClick={() => readAll.mutate()} loading={readAll.isPending}>
              Mark all as read
            </Button>
          )
        }
      />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorAlert error={q.error} />
      ) : !q.data?.notifications.length ? (
        <Empty>No notifications yet.</Empty>
      ) : (
        <div className="space-y-2">
          {q.data.notifications.map((n) => (
            <Card key={n.id} className={cn('p-4', !n.read && 'border-brand-200 bg-brand-50/40')}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-medium">
                    {!n.read && <span className="mr-2 inline-block h-2 w-2 rounded-full bg-brand-600 align-middle" aria-label="Unread" />}
                    {n.title}
                  </p>
                  <p className="mt-1 text-sm text-slate-600">{n.body}</p>
                  <p className="mt-1 text-xs text-slate-400">{formatDateTime(n.createdAt, tz)}</p>
                </div>
                {!n.read && (
                  <Button size="sm" variant="ghost" onClick={() => readOne.mutate(n.id)}>
                    Mark read
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
