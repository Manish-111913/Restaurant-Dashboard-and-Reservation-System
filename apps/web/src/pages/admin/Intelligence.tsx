import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { RestaurantIntelligence } from '@rr/shared';
import { api } from '@/lib/api';
import { Button, Card, CardHeader, ErrorAlert, Loading, Table, Td, cn } from '@/components/ui';
import { IconSparkles } from '@/components/icons';

export function Intelligence({ enabled }: { enabled: boolean }) {
  const [section, setSection] = useState('sales');
  const [question, setQuestion] = useState('');
  const data = useQuery({ queryKey: ['intelligence'], queryFn: () => api<RestaurantIntelligence>('/admin/intelligence') });
  const ask = useMutation({
    mutationFn: (text: string) => api<{ answer: string; asOf: string }>('/admin/copilot', { method: 'POST', body: { question: text } }),
  });
  if (data.error) return <ErrorAlert error={data.error} />;
  if (!data.data) return <Loading label="Reading sales and reservations…" />;
  const { panels, alerts, asOf } = data.data;
  const panel = panels.find((p) => p.key === section)!;
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="Restaurant performance"
          description={`As of ${asOf} · Last 28 complete days compared with the previous 28 unless marked otherwise`}
        />
        <div className="flex flex-wrap gap-2 px-5 pb-4">
          {panels.map((p) => (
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
                {panel.rows.map((row, i) => (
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
          {alerts.length > 0 && (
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
      {enabled && (
        <Card>
          <CardHeader
            title="Saffron Copilot"
            description="Ask about your reports or plan the next service. Gemini receives your question and summarized data. Leave out personal details."
          />
          <div className="space-y-3 px-5 pb-5">
            <div className="flex flex-wrap gap-2">
              {['Give me a daily briefing', 'What changed in sales?', 'Which dishes sell together?', 'How many waiters this weekend?'].map(
                (q) => (
                  <button
                    type="button"
                    disabled={ask.isPending}
                    className="rounded-full border border-brand-200 px-3 py-1.5 text-sm text-brand-800 hover:bg-brand-50"
                    key={q}
                    onClick={() => {
                      setQuestion(q);
                      ask.mutate(q);
                    }}
                  >
                    {q}
                  </button>
                ),
              )}
            </div>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!ask.isPending && question.trim().length >= 3) ask.mutate(question.trim());
              }}
            >
              <input
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                aria-label="Restaurant question"
                placeholder="Ask about sales, demand or staffing…"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={400}
              />
              <Button type="submit" disabled={question.trim().length < 3} loading={ask.isPending}>
                <IconSparkles className="h-4 w-4" /> Ask
              </Button>
            </form>
            {ask.error && <ErrorAlert error={ask.error} />}
            {ask.data && (
              <div aria-live="polite" className="rounded-xl bg-slate-50 p-4 text-sm">
                <p className="mb-2 font-semibold">{ask.variables}</p>
                <p className="whitespace-pre-line leading-relaxed text-slate-700">{ask.data.answer}</p>
                <p className="mt-3 text-xs text-slate-500">
                  Gemini · {ask.data.asOf} · Verify estimates against the reports. No records were changed.
                </p>
              </div>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
