import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Button, ErrorAlert } from '@/components/ui';
import { IconSparkles, IconX } from '@/components/icons';

type Turn = { question: string; answer: string };
export function Copilot() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const launch = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const ask = useMutation({
    mutationFn: (question: string) =>
      api<{ answer: string }>('/admin/copilot', {
        method: 'POST',
        body: { question, history: turns.slice(-4).map((t) => ({ ...t, answer: t.answer.slice(0, 1500) })) },
      }),
    onSuccess: ({ answer }, question) => setTurns((old) => [...old, { question, answer }]),
    onError: (_, question) => setDraft(question),
  });
  useEffect(() => {
    if (open) {
      field.current?.focus();
      if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
    }
  }, [open, turns, ask.isPending]);
  const send = (text: string) => {
    if (text.trim().length < 3 || ask.isPending) return;
    setDraft('');
    ask.mutate(text.trim());
  };
  const close = () => {
    setOpen(false);
    launch.current?.focus();
  };
  return (
    <div
      className="fixed bottom-4 left-4 z-40 lg:bottom-24"
      onKeyDown={(e) => {
        if (e.key === 'Escape') close();
      }}
    >
      {open && (
        <section
          role="dialog"
          id="saffron-chat"
          aria-label="Saffron Copilot"
          className="absolute bottom-16 left-0 flex h-[30rem] max-h-[calc(100dvh-6rem)] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl lg:max-h-[calc(100dvh-11rem)]"
        >
          <header className="flex items-center gap-2 bg-brand-800 px-4 py-3 text-white">
            <IconSparkles className="h-5 w-5" />
            <strong className="mr-auto">Saffron Copilot</strong>
            <button
              className="text-xs"
              disabled={ask.isPending}
              onClick={() => {
                setTurns([]);
                setDraft('');
                ask.reset();
              }}
            >
              Clear
            </button>
            <button aria-label="Close chat" onClick={close}>
              <IconX className="h-5 w-5" />
            </button>
          </header>
          <div
            ref={thread}
            role="log"
            className="flex-1 space-y-3 overflow-y-auto bg-slate-50 p-4 text-sm leading-relaxed [overflow-wrap:anywhere]"
          >
            {!turns.length && !ask.isPending && (
              <>
                <p className="font-medium">What would you like to check?</p>
                {['Give me a daily briefing', 'Which dishes sell together?', 'How many waiters this weekend?'].map((q) => (
                  <button
                    key={q}
                    className="block rounded-xl border border-brand-200 bg-white px-3 py-2 text-left text-brand-800"
                    onClick={() => send(q)}
                  >
                    {q}
                  </button>
                ))}
              </>
            )}
            {turns.map((t, i) => (
              <div key={i} className="space-y-2">
                <p className="ml-auto w-fit max-w-[90%] rounded-xl bg-brand-700 px-3 py-2 text-white">{t.question}</p>
                <p className="whitespace-pre-line rounded-xl bg-white p-3">{t.answer}</p>
              </div>
            ))}
            {ask.isPending && (
              <>
                <p className="text-right">{ask.variables}</p>
                <p>Checking reports…</p>
              </>
            )}
            {ask.error && <ErrorAlert error={ask.error} />}
          </div>
          <form
            className="border-t border-slate-100 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              send(draft);
            }}
          >
            <div className="flex gap-2">
              <input
                ref={field}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                readOnly={ask.isPending}
                aria-label="Restaurant question"
                placeholder="Ask about your restaurant…"
                maxLength={400}
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2 text-sm"
              />
              <Button type="submit" disabled={draft.trim().length < 3 || ask.isPending}>
                Send
              </Button>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Gemini receives summaries and recent chat. Omit personal details and verify estimates.
            </p>
          </form>
        </section>
      )}
      <button
        ref={launch}
        aria-expanded={open}
        aria-controls="saffron-chat"
        aria-label="Saffron Copilot"
        title="Saffron Copilot"
        onClick={() => (open ? close() : setOpen(true))}
        className="grid h-13 w-13 place-items-center rounded-full bg-brand-700 text-white shadow-lg ring-4 ring-white hover:bg-brand-800"
      >
        {open ? (
          <IconX className="h-6 w-6" />
        ) : (
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
            <path d="M12 3H7a5 5 0 0 0-5 5v6a5 5 0 0 0 5 5v3l5-3h4a5 5 0 0 0 5-5v-3M7 10h5m-5 4h9" />
            <path fill="currentColor" d="M18 2l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" />
          </svg>
        )}
      </button>
    </div>
  );
}
