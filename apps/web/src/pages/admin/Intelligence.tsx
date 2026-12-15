import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RestaurantIntelligence } from '@rr/shared';
import { api } from '@/lib/api';
import { Card, CardHeader, ErrorAlert, Loading, Table, Td, cn } from '@/components/ui';

export function Intelligence({ sections }: { sections: string[] }) {
  const [section, setSection] = useState(sections[0]!);

  const data = useQuery({
    queryKey: ['intelligence'],
    queryFn: () => api<RestaurantIntelligence>('/admin/intelligence'),
    refetchInterval: 60000,
  });

  if (data.error) return <ErrorAlert error={data.error} />;
  if (!data.data) return <Loading label="Reading sales and reservations…" />;
  const { panels, alerts, asOf } = data.data;
  const panel = panels.find((p) => p.key === section)!;
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title={panel.title}
          description={`As of ${asOf} · Last 28 complete days compared with the previous 28 unless marked otherwise`}
        />
        <div className="flex flex-wrap gap-2 px-5 pb-4">
          {panels
            .filter((p) => sections.includes(p.key))
            .map((p) => (
              <button
                key={p.key}
                type="button"
                aria-pressed={p.key === section}
                onClick={() => setSection(p.key)}
                className={cn(
                  'rounded-lg px-3 py-2 text-sm font-medium',
                  p.key === section ? 'bg-brand-700 text-white' : 'bg-slate-100 text-slate-700 hover:bg-brand-50',
                )}
              >
                {p.title}
              </button>
            ))}
        </div>
        <div className="px-5 pb-5">
          <p className="mb-4 rounded-xl bg-brand-50 p-3 text-sm text-brand-900">{panel.summary}</p>
          {panel.rows.length > 0 ? (
            <div className="max-h-80 overflow-auto">
              <Table head={panel.columns}>
                {panel.rows
                  .filter((row, i) => panel.key !== 'sales' || i < 4 || row[2] !== '0' || row[5] !== '0' || /[1-9]/.test(row[4] ?? ''))
                  .map((row, i) => (
                    <tr key={i}>
                      {row.map((v, j) => (
                        <Td key={j} className={j ? 'tabular-nums' : 'font-medium'}>
                          {v}
                        </Td>
                      ))}
                    </tr>
                  ))}
              </Table>
            </div>
          ) : (
            <p className="text-sm text-slate-500">No matching records for this period.</p>
          )}
          {section === 'sales' && alerts.length > 0 && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <h3 className="font-semibold">Worth reviewing</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {alerts.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
