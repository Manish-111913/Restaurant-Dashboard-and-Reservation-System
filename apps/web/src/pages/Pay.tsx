import { useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useConfig } from '@/lib/config';
import { formatDateTime, formatMoney } from '@/lib/format';
import type { PublicBill } from '@/lib/types';
import { BillLines } from '@/components/billing';
import { Alert, Button, ErrorAlert, Loading } from '@/components/ui';
import { IconCheck, IconLeaf } from '@/components/icons';

/**
 * The page a guest's phone opens after scanning the bill's QR code. No sign-in: the link is the key.
 * The payment is SIMULATED for this demo: no money moves and no payment app is involved.
 */
export function PayPage() {
  const { token = '' } = useParams();
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['pay', token],
    queryFn: () => api<{ bill: PublicBill }>(`/pay/${encodeURIComponent(token)}`),
    retry: false,
  });
  const pay = useMutation({
    mutationFn: () => api<{ bill: PublicBill; alreadyPaid: boolean }>(`/pay/${encodeURIComponent(token)}`, { method: 'POST' }),
    onSuccess: (res) => qc.setQueryData(['pay', token], { bill: res.bill }),
  });
  const b = q.data?.bill;

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-6 sm:py-12">
      <div className="mx-auto max-w-md space-y-4">
        <div className="flex items-center justify-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white">
            <IconLeaf className="h-5 w-5" />
          </span>
          <span className="text-lg font-bold tracking-tight text-slate-900">Saffron Table</span>
        </div>

        <div className="rounded-2xl bg-white p-5 shadow-sm">
          {q.isLoading ? (
            <Loading />
          ) : q.error || !b ? (
            <Alert title="This payment link isn't valid">Ask your waiter to show the QR code again.</Alert>
          ) : b.status === 'PAID' ? (
            <div className="space-y-3 py-4 text-center">
              <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                <IconCheck className="h-7 w-7" />
              </span>
              <h1 className="text-xl font-semibold text-slate-900">Payment successful</h1>
              <p className="text-3xl font-bold tabular-nums text-slate-900">{formatMoney(b.totalAmount)}</p>
              <p className="text-sm text-slate-500">
                Bill {b.billNumber} · table {b.tableName}
                {b.paidAt && <> · {formatDateTime(b.paidAt, tz)}</>}
              </p>
              <p className="text-sm text-slate-600">Thank you for dining with us. You can show this screen to your waiter.</p>
            </div>
          ) : b.status === 'VOIDED' ? (
            <Alert tone="amber" title="This bill was cancelled">
              Please ask your waiter for the current bill.
            </Alert>
          ) : (
            <div className="space-y-4">
              <div>
                <p className="text-sm text-slate-500">
                  Bill {b.billNumber} · table {b.tableName}
                </p>
                <p className="mt-1 text-3xl font-bold tabular-nums text-slate-900">{formatMoney(b.totalAmount)}</p>
                <p className="text-xs text-slate-500">incl. GST {Number(b.taxRatePercent)}%</p>
              </div>
              <BillLines bill={b} />
              <Alert tone="amber" title="Demo payment">
                This is a simulated payment for demonstration. No money is charged and no payment app is used.
              </Alert>
              <ErrorAlert error={pay.error} />
              <Button className="h-12 w-full text-base" loading={pay.isPending} onClick={() => pay.mutate()}>
                Pay {formatMoney(b.totalAmount)}
              </Button>
            </div>
          )}
        </div>
        <p className="text-center text-xs text-slate-400">Fictional restaurant · demo build</p>
      </div>
    </div>
  );
}
