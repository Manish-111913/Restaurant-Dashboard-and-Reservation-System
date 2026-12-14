import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Alert, Button, Card, CardBody, CardHeader, ErrorAlert, Field, Input, Loading, PageHeader } from '@/components/ui';

interface Settings {
  openingTime: string;
  closingTime: string;
  slotMinutes: number;
  defaultDurationMinutes: number;
  minLeadMinutes: number;
  maxAdvanceDays: number;
  taxRatePercent: string;
}

export function SettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/admin/settings') });
  const [v, setV] = useState({ defaultDurationMinutes: 120, taxRatePercent: '5.00' });
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (q.data) setV({ defaultDurationMinutes: q.data.defaultDurationMinutes, taxRatePercent: q.data.taxRatePercent });
  }, [q.data]);
  const m = useMutation({
    mutationFn: () => api<Settings>('/admin/settings', { method: 'PATCH', body: v }),
    onSuccess: () => {
      setSaved(true);
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['config'] });
    },
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorAlert error={q.error} />;
  const s = q.data!;
  return (
    <div className="max-w-2xl space-y-4">
      <PageHeader title="Settings" />
      <Card>
        <CardHeader title="Booking rules" description="Fixed for this version; enforced on the server." />
        <CardBody>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-slate-500">Opening hours</dt>
            <dd>
              {s.openingTime}–{s.closingTime} daily
            </dd>
            <dt className="text-slate-500">Slot interval</dt>
            <dd>{s.slotMinutes} minutes</dd>
            <dt className="text-slate-500">Minimum notice</dt>
            <dd>{s.minLeadMinutes} minutes</dd>
            <dt className="text-slate-500">Book ahead up to</dt>
            <dd>{s.maxAdvanceDays} days</dd>
          </dl>
        </CardBody>
      </Card>
      <Card>
        <CardHeader
          title="Adjustable settings"
          description="Changes apply to new reservations and new bills only. Existing ones keep their stored values."
        />
        <CardBody className="space-y-4">
          {saved && <Alert tone="green">Settings saved.</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Reservation length (minutes, multiple of 15)" htmlFor="s-dur">
              <Input
                id="s-dur"
                type="number"
                min={30}
                max={360}
                step={15}
                value={v.defaultDurationMinutes}
                onChange={(e) => {
                  setSaved(false);
                  setV({ ...v, defaultDurationMinutes: Number(e.target.value) });
                }}
              />
            </Field>
            <Field label="GST rate (%)" htmlFor="s-tax">
              <Input
                id="s-tax"
                inputMode="decimal"
                value={v.taxRatePercent}
                onChange={(e) => {
                  setSaved(false);
                  setV({ ...v, taxRatePercent: e.target.value });
                }}
              />
            </Field>
          </div>
          <ErrorAlert error={m.error} />
          <Button onClick={() => m.mutate()} loading={m.isPending}>
            Save settings
          </Button>
        </CardBody>
      </Card>
    </div>
  );
}
