import { Decimal } from 'decimal.js';
import { unprocessable } from './errors.js';

/** Exact decimal arithmetic for money (D8 rules 11–14). Never JS floating point. */
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

/** Largest value that fits NUMERIC(12,2). */
const MAX_AMOUNT = new D('9999999999.99');

export interface BillItemInput {
  name: string;
  quantity: number;
  unitPrice: string;
}

export interface ComputedBill {
  items: Array<{ lineNo: number; name: string; quantity: number; unitPrice: string; lineTotal: string }>;
  subtotal: string;
  taxRatePercent: string;
  taxAmount: string;
  totalAmount: string;
}

/**
 * line = qty × unit price → subtotal = Σ lines → tax = round_half_up(subtotal × rate / 100, 2)
 * → total = subtotal + tax. Tax is rounded once per bill.
 */
export function computeBill(items: BillItemInput[], taxRatePercent: string): ComputedBill {
  const rate = new D(taxRatePercent);
  const lines = items.map((it, i) => {
    const unit = new D(it.unitPrice);
    return { lineNo: i + 1, name: it.name, quantity: it.quantity, unit, total: unit.times(it.quantity) };
  });
  const subtotal = lines.reduce((acc, l) => acc.plus(l.total), new D(0));
  const tax = subtotal.times(rate).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const total = subtotal.plus(tax);
  if ([...lines.map((l) => l.total), subtotal, total].some((v) => v.greaterThan(MAX_AMOUNT))) {
    throw unprocessable('AMOUNT_TOO_LARGE', 'The bill amount is too large.');
  }
  return {
    items: lines.map((l) => ({
      lineNo: l.lineNo,
      name: l.name,
      quantity: l.quantity,
      unitPrice: l.unit.toFixed(2),
      lineTotal: l.total.toFixed(2),
    })),
    subtotal: subtotal.toFixed(2),
    taxRatePercent: rate.toFixed(2),
    taxAmount: tax.toFixed(2),
    totalAmount: total.toFixed(2),
  };
}
