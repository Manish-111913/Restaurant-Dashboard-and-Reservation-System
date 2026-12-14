import type { ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ServiceState } from '@rr/shared';
import { api } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { Badge, Button, ErrorAlert } from './ui';

/** Matches the server rule: a guest can be checked in from 3 hours before the booking. */
const CHECK_IN_EARLY_MS = 3 * 60 * 60_000;

const STATE: Record<ServiceState, { label: string; tone: 'blue' | 'brand' | 'slate' | 'red' }> = {
  BOOKED: { label: 'Expected', tone: 'blue' },
  SEATED: { label: 'Seated', tone: 'brand' },
  COMPLETED: { label: 'Left', tone: 'slate' },
  NO_SHOW: { label: 'No-show', tone: 'red' },
};

export function ServiceBadge({ state, startsAt }: { state: ServiceState; startsAt?: string }) {
  const late = state === 'BOOKED' && startsAt && new Date(startsAt).getTime() < Date.now() - 15 * 60_000;
  return <Badge tone={late ? 'red' : STATE[state].tone}>{late ? 'Late' : STATE[state].label}</Badge>;
}

export function useServiceAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: number; action: 'check-in' | 'no-show' | 'complete' }) =>
      api(`/reservations/${id}/${action}`, { method: 'POST' }),
    onSuccess: () => {
      for (const key of ['reservations', 'floor']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

/**
 * The buttons a waiter (or admin) uses as a party arrives, eats and leaves.
 * `bill` slot: the caller renders the bill button, because it knows about open bills.
 */
export function GuestActions({
  reservation,
  tz,
  billSlot,
}: {
  reservation: { id: number; serviceState: ServiceState; startsAt: string; endsAt: string; leftAt?: string | null };
  tz: string;
  billSlot?: ReactNode;
}) {
  const action = useServiceAction();
  const r = reservation;
  const now = Date.now();
  const start = new Date(r.startsAt).getTime();
  const end = new Date(r.endsAt).getTime();
  const busy = (a: string) => action.isPending && action.variables?.id === r.id && action.variables.action === a;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {r.serviceState === 'BOOKED' && (
        <>
          {now >= start && (
            <Button
              size="sm"
              variant="dangerGhost"
              loading={busy('no-show')}
              onClick={() => action.mutate({ id: r.id, action: 'no-show' })}
            >
              No-show
            </Button>
          )}
          <Button
            size="sm"
            disabled={now < start - CHECK_IN_EARLY_MS || now >= end}
            title={now < start - CHECK_IN_EARLY_MS ? 'Available from 3 hours before the booking' : undefined}
            loading={busy('check-in')}
            onClick={() => action.mutate({ id: r.id, action: 'check-in' })}
          >
            Check in
          </Button>
        </>
      )}
      {r.serviceState === 'SEATED' && (
        <>
          {billSlot}
          <Button size="sm" variant="outline" loading={busy('complete')} onClick={() => action.mutate({ id: r.id, action: 'complete' })}>
            Guests left
          </Button>
        </>
      )}
      {r.serviceState === 'COMPLETED' && (
        <>
          {billSlot}
          {r.leftAt && <span className="text-xs text-slate-500">Left {formatTime(r.leftAt, tz)}</span>}
        </>
      )}
      {action.error && action.variables?.id === r.id && (
        <div className="w-full">
          <ErrorAlert error={action.error} />
        </div>
      )}
    </div>
  );
}
