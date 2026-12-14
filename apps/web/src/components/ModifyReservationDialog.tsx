import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, newIdempotencyKey } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDate } from '@/lib/format';
import type { Availability, Reservation } from '@/lib/types';
import { Alert, Badge, Button, Dialog, ErrorAlert, Loading, cn } from './ui';
import { SlotPicker, type SlotQuery } from './ReservationForm';

/** Change date / time / party size / table in one atomic request (D3 rule 11). Used by customers and admins. */
export function ModifyReservationDialog({ reservation, onClose }: { reservation: Reservation | null; onClose: () => void }) {
  const config = useConfig().data;
  const qc = useQueryClient();
  const [slot, setSlot] = useState<SlotQuery>({ date: '', time: '', partySize: 2 });
  const [tableId, setTableId] = useState<number | null>(null);
  const [idemKey, setIdemKey] = useState('');

  useEffect(() => {
    if (reservation) {
      setSlot({ date: reservation.date, time: reservation.time, partySize: reservation.partySize });
      setTableId(reservation.tableId);
      setIdemKey(newIdempotencyKey());
    }
  }, [reservation]);

  const availability = useQuery({
    queryKey: ['availability', 'modify', reservation?.id, slot],
    // The reservation's own slot is excluded so it doesn't block itself; its original duration is kept.
    queryFn: () => api<Availability>('/availability', { query: { ...slot, excludeReservationId: reservation!.id } }),
    enabled: !!reservation && !!slot.date,
  });
  const tables = availability.data?.tables ?? [];
  const chosen = tables.find((t) => t.id === tableId) ? tableId : null;

  const changes = reservation
    ? {
        ...(slot.date !== reservation.date || slot.time !== reservation.time ? { date: slot.date, time: slot.time } : {}),
        ...(slot.partySize !== reservation.partySize ? { partySize: slot.partySize } : {}),
        ...(chosen && chosen !== reservation.tableId ? { tableId: chosen } : {}),
      }
    : {};
  const hasChanges = Object.keys(changes).length > 0;

  const save = useMutation({
    mutationFn: () =>
      api<{ reservation: Reservation }>(`/reservations/${reservation!.id}`, { method: 'PATCH', body: changes, idempotencyKey: idemKey }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reservations'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) availability.refetch();
      setIdemKey(newIdempotencyKey()); // the failed attempt left nothing behind; a corrected request is a new operation
    },
  });

  return (
    <Dialog
      open={!!reservation}
      onClose={() => !save.isPending && onClose()}
      title="Change reservation"
      wide
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Keep as is
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!hasChanges || !chosen}>
            Save changes
          </Button>
        </>
      }
    >
      {!config || !reservation ? (
        <Loading />
      ) : (
        <>
          <p className="text-sm text-slate-600">
            Currently: {reservation.tableName}, {formatDate(reservation.date)} {reservation.time}–{reservation.endTime},{' '}
            {reservation.partySize} guests. The booking keeps its {reservation.durationMinutes}-minute duration.
          </p>
          <SlotPicker config={config} value={slot} onChange={setSlot} durationMinutes={reservation.durationMinutes} />
          {save.error && <ErrorAlert error={save.error} />}
          {availability.isLoading ? (
            <Loading label="Checking availability…" />
          ) : availability.error ? (
            <ErrorAlert error={availability.error} />
          ) : tables.length === 0 ? (
            <Alert tone="amber">No table is free for this time and party size.</Alert>
          ) : (
            <div className="grid gap-2 sm:grid-cols-3">
              {tables.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTableId(t.id)}
                  className={cn(
                    'rounded-lg border p-3 text-left text-sm',
                    chosen === t.id ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/30' : 'border-slate-200 hover:border-slate-400',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{t.name}</span>
                    {t.id === reservation.tableId ? <Badge>Current</Badge> : t.recommended ? <Badge tone="green">Recommended</Badge> : null}
                  </div>
                  <span className="text-slate-500">Seats {t.capacity}</span>
                </button>
              ))}
            </div>
          )}
          {!chosen && tables.length > 0 && <p className="text-sm text-amber-700">Select a table to continue.</p>}
        </>
      )}
    </Dialog>
  );
}

export function CancelReservationDialog({ reservation, onClose }: { reservation: Reservation | null; onClose: () => void }) {
  const qc = useQueryClient();
  const cancel = useMutation({
    mutationFn: () => api(`/reservations/${reservation!.id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['reservations'] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
      onClose();
    },
  });
  return (
    <Dialog
      open={!!reservation}
      onClose={() => !cancel.isPending && onClose()}
      title="Cancel reservation?"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={cancel.isPending}>
            Keep reservation
          </Button>
          <Button variant="danger" onClick={() => cancel.mutate()} loading={cancel.isPending}>
            Cancel reservation
          </Button>
        </>
      }
    >
      {reservation && (
        <p className="text-sm text-slate-600">
          {reservation.tableName} on {formatDate(reservation.date)} at {reservation.time} for {reservation.partySize} guests. The table will
          be released immediately and a cancellation notice sent.
        </p>
      )}
      {cancel.error && <ErrorAlert error={cancel.error} />}
    </Dialog>
  );
}
