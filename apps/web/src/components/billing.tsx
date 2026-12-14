import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import qrcode from 'qrcode-generator';
import type { PaymentMethod } from '@rr/shared';
import { api, newIdempotencyKey } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useConfig } from '@/lib/config';
import { formatDateTime, formatMoney } from '@/lib/format';
import type { Bill, MenuItem } from '@/lib/types';
import { Alert, Badge, Button, Dialog, ErrorAlert, Field, Input, Loading, Select, StatusBadge, cn } from './ui';
import { IconExternal, IconMinus, IconPlus } from './icons';

export const PAYMENT_LABEL: Record<PaymentMethod, string> = { CASH: 'Cash', CARD: 'Card', QR: 'QR (guest paid online)' };

export const payUrlFor = (token: string) => `${window.location.origin}/pay/${token}`;

/** QR code drawn as SVG paths (no images, no external service). */
export function QrCode({ value, size = 200, className }: { value: string; size?: number; className?: string }) {
  const path = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { d, n: n + 8 };
  }, [value]);
  return (
    <svg
      viewBox={`0 0 ${path.n} ${path.n}`}
      width={size}
      height={size}
      className={className}
      role="img"
      aria-label="QR code for the payment link"
      shapeRendering="crispEdges"
    >
      <rect width={path.n} height={path.n} fill="#fff" />
      <path d={path.d} fill="#0f172a" />
    </svg>
  );
}

/** The guest scans this to open the pay page on their phone. */
export function PayQr({ token, total }: { token: string; total: string }) {
  const url = payUrlFor(token);
  const local = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-center sm:flex-row sm:items-start sm:text-left">
      <QrCode value={url} size={168} className="shrink-0 rounded-xl border border-slate-200" />
      <div className="min-w-0 space-y-2 text-sm">
        <p className="font-semibold text-slate-900">Scan to pay {formatMoney(total)}</p>
        <p className="text-slate-600">The guest scans this with their phone camera and pays on the page that opens.</p>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"
        >
          Open pay page <IconExternal className="h-3.5 w-3.5" />
        </a>
        {local && (
          <p className="text-xs text-slate-500">
            Phones can't open "localhost". To scan with a phone on the same Wi-Fi, open this app using this computer's network address (for
            example http://192.168.x.x:8080).
          </p>
        )}
      </div>
    </div>
  );
}

interface BillTotals {
  items?: Array<{ name: string; quantity: number; unitPrice: string; lineTotal: string }>;
  subtotal: string;
  taxRatePercent: string;
  taxAmount: string;
  totalAmount: string;
}

export function BillLines({ bill }: { bill: BillTotals }) {
  return (
    <div className="space-y-3">
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {bill.items?.map((i, idx) => (
          <li key={idx} className="flex items-baseline justify-between gap-3 px-3 py-2 text-sm">
            <span className="min-w-0">
              <span className="font-medium text-slate-900">{i.name}</span>
              <span className="text-slate-500">
                {' '}
                × {i.quantity} @ {formatMoney(i.unitPrice)}
              </span>
            </span>
            <span className="tabular-nums text-slate-700">{formatMoney(i.lineTotal)}</span>
          </li>
        ))}
      </ul>
      <dl className="ml-auto grid w-64 max-w-full grid-cols-2 gap-1 text-sm">
        <dt className="text-slate-500">Subtotal</dt>
        <dd className="text-right tabular-nums">{formatMoney(bill.subtotal)}</dd>
        <dt className="text-slate-500">GST {Number(bill.taxRatePercent)}%</dt>
        <dd className="text-right tabular-nums">{formatMoney(bill.taxAmount)}</dd>
        <dt className="font-semibold">Total</dt>
        <dd className="text-right font-semibold tabular-nums">{formatMoney(bill.totalAmount)}</dd>
      </dl>
    </div>
  );
}

const Info = ({ label, value }: { label: string; value: ReactNode }) => (
  <div>
    <p className="text-xs uppercase tracking-wide text-slate-500">{label}</p>
    <div className="mt-0.5 font-medium">{value}</div>
  </div>
);

/**
 * One bill: lines, totals and, while it is unpaid, the QR code plus the staff payment actions.
 * Refreshes every few seconds while unpaid, so a payment made on the guest's phone shows up here.
 */
export function BillDialog({ billId, onClose }: { billId: number | null; onClose: () => void }) {
  const { user } = useAuth();
  const tz = useConfig().data?.timezone ?? 'Asia/Kolkata';
  const qc = useQueryClient();
  const isAdmin = user?.role === 'ADMIN';
  const isStaff = isAdmin || user?.role === 'WAITER';
  const [voiding, setVoiding] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const q = useQuery({
    queryKey: ['bill', billId],
    queryFn: () => api<{ bill: Bill }>(`/bills/${billId}`),
    enabled: billId !== null,
    refetchInterval: (query) => (query.state.data?.bill.status === 'UNPAID' ? 3000 : false),
  });
  // When the guest pays by QR while this dialog is open, refresh the lists behind it too.
  const status = q.data?.bill.status;
  const lastStatus = useRef(status);
  useEffect(() => {
    if (lastStatus.current === 'UNPAID' && status && status !== 'UNPAID') {
      for (const key of ['bills', 'report', 'floor', 'reservations']) qc.invalidateQueries({ queryKey: [key] });
    }
    lastStatus.current = status;
  }, [status, qc]);
  const done = () => {
    for (const key of ['bills', 'bill', 'report', 'floor', 'reservations']) qc.invalidateQueries({ queryKey: [key] });
    setVoiding(false);
    setVoidReason('');
  };
  const pay = useMutation({
    mutationFn: (method: 'CASH' | 'CARD') => api(`/bills/${billId}/pay`, { method: 'POST', body: { method } }),
    onSuccess: done,
  });
  const voidBill = useMutation({
    mutationFn: () => api(`/admin/bills/${billId}/void`, { method: 'POST', body: { reason: voidReason } }),
    onSuccess: done,
  });
  const b = q.data?.bill;
  const close = () => {
    setVoiding(false);
    pay.reset();
    voidBill.reset();
    onClose();
  };

  return (
    <Dialog
      open={billId !== null}
      onClose={close}
      title={b ? `Bill ${b.billNumber}` : 'Bill'}
      wide
      footer={
        isStaff && b?.status === 'UNPAID' ? (
          voiding ? (
            <>
              <Button variant="outline" onClick={() => setVoiding(false)}>
                Back
              </Button>
              <Button
                variant="danger"
                disabled={voidReason.trim().length < 3}
                loading={voidBill.isPending}
                onClick={() => voidBill.mutate()}
              >
                Confirm void
              </Button>
            </>
          ) : (
            <>
              {isAdmin && (
                <Button variant="dangerGhost" className="mr-auto" onClick={() => setVoiding(true)}>
                  Void bill
                </Button>
              )}
              <Button variant="outline" onClick={() => pay.mutate('CARD')} loading={pay.isPending && pay.variables === 'CARD'}>
                Paid by card
              </Button>
              <Button onClick={() => pay.mutate('CASH')} loading={pay.isPending && pay.variables === 'CASH'}>
                Paid in cash
              </Button>
            </>
          )
        ) : undefined
      }
    >
      {!b ? (
        q.error ? (
          <ErrorAlert error={q.error} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <Info label="Table" value={b.table.name} />
            <Info label="Waiter" value={b.waiter.fullName} />
            <Info label="Status" value={<StatusBadge status={b.status} />} />
            <Info label="Issued" value={formatDateTime(b.issuedAt, tz)} />
            {b.paidAt && <Info label="Paid" value={formatDateTime(b.paidAt, tz)} />}
            {b.paymentMethod && <Info label="Paid by" value={PAYMENT_LABEL[b.paymentMethod]} />}
            {b.voidedAt && <Info label="Voided" value={formatDateTime(b.voidedAt, tz)} />}
            {b.reservationId && <Info label="Reservation" value={`#${b.reservationId}`} />}
          </div>
          {b.voidReason && (
            <Alert tone="amber" title="Void reason">
              {b.voidReason}
            </Alert>
          )}
          <BillLines bill={b} />
          {b.status === 'UNPAID' && b.payToken && <PayQr token={b.payToken} total={b.totalAmount} />}
          {b.status === 'PAID' && (
            <Alert tone="green" title="Paid">
              {formatMoney(b.totalAmount)} received{b.paymentMethod ? ` · ${PAYMENT_LABEL[b.paymentMethod]}` : ''}.
            </Alert>
          )}
          {voiding && (
            <Field label="Reason for voiding (required)" htmlFor="void-reason">
              <Input
                id="void-reason"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="e.g. Entered on the wrong table"
              />
            </Field>
          )}
          <ErrorAlert error={pay.error ?? voidBill.error} />
        </>
      )}
    </Dialog>
  );
}

/** Exact preview arithmetic in paise (integers); the server's figures are authoritative. */
export function toPaise(v: string): number | null {
  const m = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(v.trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

interface TableOption {
  id: number;
  name: string;
  waiterName?: string | null;
}
interface CustomLine {
  name: string;
  quantity: number;
  unitPrice: string;
}

/**
 * New bill from the menu: tap dishes to add them. Waiters bill their own tables from the menu;
 * admins can also type a line that isn't on the menu.
 */
export function BillComposer({
  onClose,
  onCreated,
  tables,
  tableId: fixedTableId,
  reservationId,
  guestName,
}: {
  onClose: () => void;
  onCreated: (bill: Bill) => void;
  tables: TableOption[];
  tableId?: number;
  reservationId?: number;
  guestName?: string;
}) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const config = useConfig().data;
  const qc = useQueryClient();
  const [tableId, setTableId] = useState<number>(fixedTableId ?? tables[0]?.id ?? 0);
  const [qty, setQty] = useState<Record<number, number>>({});
  const [custom, setCustom] = useState<CustomLine[]>([]);
  const [category, setCategory] = useState('ALL');
  const [search, setSearch] = useState('');
  const [idemKey] = useState(newIdempotencyKey);
  const menu = useQuery({ queryKey: ['menu'], queryFn: () => api<{ items: MenuItem[] }>('/menu') });
  const dishes = (menu.data?.items ?? []).filter((m) => m.isActive);
  const categories = [...new Set(dishes.map((d) => d.category))];
  const shown = dishes.filter(
    (d) => (category === 'ALL' || d.category === category) && d.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const picked = dishes.filter((d) => qty[d.id]);
  const change = (id: number, delta: number) => setQty((q) => ({ ...q, [id]: Math.max(0, Math.min(99, (q[id] ?? 0) + delta)) }));

  const customValid = custom.every((c) => c.name.trim() && c.quantity > 0 && (toPaise(c.unitPrice) ?? 0) > 0);
  const subtotal =
    picked.reduce((a, d) => a + toPaise(d.price)! * qty[d.id]!, 0) +
    custom.reduce((a, c) => a + (toPaise(c.unitPrice) ?? 0) * c.quantity, 0);
  const rateBp = config ? toPaise(config.taxRatePercent) : null;
  const tax = rateBp !== null ? Math.floor((subtotal * rateBp + 5000) / 10000) : 0;
  const lineCount = picked.length + custom.length;

  const create = useMutation({
    mutationFn: () =>
      api<{ bill: Bill }>('/bills', {
        method: 'POST',
        idempotencyKey: idemKey,
        body: {
          tableId,
          ...(reservationId ? { reservationId } : {}),
          items: [
            ...picked.map((d) => ({ menuItemId: d.id, quantity: qty[d.id]! })),
            ...custom.map((c) => ({ name: c.name.trim(), quantity: c.quantity, unitPrice: c.unitPrice.trim() })),
          ],
        },
      }),
    onSuccess: (res) => {
      for (const key of ['bills', 'report', 'floor', 'reservations']) qc.invalidateQueries({ queryKey: [key] });
      onClose();
      onCreated(res.bill);
    },
  });
  const table = tables.find((t) => t.id === tableId);

  return (
    <Dialog
      open
      onClose={onClose}
      title={guestName ? `New bill · ${guestName}` : 'New bill'}
      wide
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!tableId || lineCount === 0 || !customValid} loading={create.isPending} onClick={() => create.mutate()}>
            Issue bill{subtotal > 0 ? ` · ${formatMoney((subtotal + tax) / 100)}` : ''}
          </Button>
        </>
      }
    >
      {fixedTableId ? (
        <p className="text-sm text-slate-600">
          Table <span className="font-semibold text-slate-900">{table?.name ?? `#${fixedTableId}`}</span>
          {reservationId && <> · booking #{reservationId}</>}
        </p>
      ) : (
        <Field label="Table" htmlFor="nb-table">
          <Select id="nb-table" value={tableId} onChange={(e) => setTableId(Number(e.target.value))}>
            {tables.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.waiterName ? ` · ${t.waiterName}` : ''}
              </option>
            ))}
          </Select>
        </Field>
      )}

      {menu.isLoading ? (
        <Loading />
      ) : menu.error ? (
        <ErrorAlert error={menu.error} />
      ) : dishes.length === 0 ? (
        <Alert tone="amber" title="The menu is empty">
          {isAdmin ? 'Add dishes on the Menu page, or type a line below.' : 'Ask an admin to add dishes to the menu.'}
        </Alert>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_260px]">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input placeholder="Search dishes" value={search} onChange={(e) => setSearch(e.target.value)} className="w-full sm:w-48" />
              {['ALL', ...categories].map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCategory(c)}
                  className={cn(
                    'rounded-full px-3 py-1 text-xs font-medium',
                    category === c ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                  )}
                >
                  {c === 'ALL' ? 'All' : c}
                </button>
              ))}
            </div>
            <ul className="scroll-thin grid max-h-80 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
              {shown.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => change(d.id, 1)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm transition-colors',
                      qty[d.id] ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:border-brand-300 hover:bg-slate-50',
                    )}
                    aria-label={`Add ${d.name}`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-slate-900">{d.name}</span>
                      <span className="text-xs text-slate-500">{formatMoney(d.price)}</span>
                    </span>
                    {qty[d.id] ? <Badge tone="brand">× {qty[d.id]}</Badge> : <IconPlus className="h-4 w-4 text-slate-400" />}
                  </button>
                </li>
              ))}
              {shown.length === 0 && <li className="text-sm text-slate-500">No dishes match.</li>}
            </ul>
          </div>
          <div className="rounded-xl border border-slate-200 p-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Order</p>
            {picked.length === 0 && custom.length === 0 && <p className="text-sm text-slate-500">Tap dishes to add them.</p>}
            <ul className="space-y-2">
              {picked.map((d) => (
                <li key={d.id} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{d.name}</span>
                  <button
                    type="button"
                    className="rounded-md border border-slate-200 p-0.5"
                    onClick={() => change(d.id, -1)}
                    aria-label={`One less ${d.name}`}
                  >
                    <IconMinus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-5 text-center tabular-nums">{qty[d.id]}</span>
                  <button
                    type="button"
                    className="rounded-md border border-slate-200 p-0.5"
                    onClick={() => change(d.id, 1)}
                    aria-label={`One more ${d.name}`}
                  >
                    <IconPlus className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
            {subtotal > 0 && (
              <p className="mt-3 border-t border-slate-100 pt-2 text-right text-sm text-slate-600">
                {formatMoney(subtotal / 100)} + GST {formatMoney(tax / 100)} ={' '}
                <span className="font-semibold text-slate-900">{formatMoney((subtotal + tax) / 100)}</span>
              </p>
            )}
          </div>
        </div>
      )}

      {isAdmin && (
        <div className="space-y-2">
          {custom.map((c, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2">
              <Input
                className="col-span-6"
                placeholder="Item not on the menu"
                value={c.name}
                onChange={(e) => setCustom(custom.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
              />
              <Input
                className="col-span-2"
                type="number"
                min={1}
                aria-label="Quantity"
                value={c.quantity}
                onChange={(e) =>
                  setCustom(custom.map((x, i) => (i === idx ? { ...x, quantity: Math.max(1, Number(e.target.value) || 1) } : x)))
                }
              />
              <Input
                className="col-span-3"
                inputMode="decimal"
                placeholder="Unit price"
                value={c.unitPrice}
                onChange={(e) => setCustom(custom.map((x, i) => (i === idx ? { ...x, unitPrice: e.target.value } : x)))}
              />
              <Button
                className="col-span-1"
                variant="ghost"
                onClick={() => setCustom(custom.filter((_, i) => i !== idx))}
                aria-label="Remove item"
              >
                ✕
              </Button>
            </div>
          ))}
          <Button size="sm" variant="outline" onClick={() => setCustom([...custom, { name: '', quantity: 1, unitPrice: '' }])}>
            Add item not on the menu
          </Button>
        </div>
      )}
      <ErrorAlert error={create.error} />
    </Dialog>
  );
}
