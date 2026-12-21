/**
 * BT Lane H Hardware (D-776; 08-hardware.md "Actual weight billing ও weigh slip", 00-shared "weights"): the quoted weight
 * against the actual weighment, and the printed slip's lines. Pure and client-safe.
 *
 * The sale line already holds the reading (D-768): gross, tare, and the net as its quantity, priced as any line. The slip
 * says what the customer was quoted (a quotation's weight, or typed), what the scale read, and what that changed in the
 * price: the line is charged on the actual net, never the quote.
 */

export interface WeightAdjustment {
  quotedQty: number | null;
  netQty: number;
  /** Net − quoted (positive: heavier than quoted). */
  qtyDifference: number | null;
  quotedAmount: number | null;
  actualAmount: number;
  /** Actual − quoted amount (positive: the customer pays more than quoted). */
  amountDifference: number | null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const round6 = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

export function weightAdjustment(input: { quotedQty?: number | null; netQty: number; unitPrice: number; actualAmount?: number | null }): WeightAdjustment {
  const net = round6(Number(input.netQty));
  const actualAmount = input.actualAmount === undefined || input.actualAmount === null ? round2(net * Number(input.unitPrice)) : round2(Number(input.actualAmount));
  const quoted = input.quotedQty === undefined || input.quotedQty === null || !(Number(input.quotedQty) > 0) ? null : round6(Number(input.quotedQty));
  const quotedAmount = quoted === null ? null : round2(quoted * Number(input.unitPrice));
  return {
    quotedQty: quoted,
    netQty: net,
    qtyDifference: quoted === null ? null : round6(net - quoted),
    quotedAmount,
    actualAmount,
    amountDifference: quotedAmount === null ? null : round2(actualAmount - quotedAmount),
  };
}

export interface WeighSlipPrintable {
  number: string;
  saleNumber: string;
  issuedAt: string;
  customerName: string | null;
  itemName: string;
  unitSymbol: string;
  grossQty: number;
  tareQty: number;
  netQty: number;
  quotedQty: number | null;
  unitPrice: number;
  actualAmount: number;
  quotedAmount: number | null;
  vehicleNumber: string | null;
  note: string | null;
  printCount: number;
}

/** The slip as label/value rows, in print order (the web prints them; a reprint says so). */
export function weighSlipRows(slip: WeighSlipPrintable, money: (value: number) => string = (value) => value.toFixed(2)): Array<{ label: string; value: string }> {
  const qty = (value: number) => `${value} ${slip.unitSymbol}`.trim();
  const adjustment = weightAdjustment({ quotedQty: slip.quotedQty, netQty: slip.netQty, unitPrice: slip.unitPrice, actualAmount: slip.actualAmount });
  const rows: Array<{ label: string; value: string }> = [
    { label: "Weigh slip", value: slip.number },
    { label: "Sale", value: slip.saleNumber },
    { label: "Date", value: slip.issuedAt },
  ];
  if (slip.customerName) rows.push({ label: "Customer", value: slip.customerName });
  if (slip.vehicleNumber) rows.push({ label: "Vehicle", value: slip.vehicleNumber });
  rows.push(
    { label: "Item", value: slip.itemName },
    { label: "Gross", value: qty(slip.grossQty) },
    { label: "Tare", value: qty(slip.tareQty) },
    { label: "Net", value: qty(slip.netQty) },
  );
  if (adjustment.quotedQty !== null) {
    rows.push({ label: "Quoted", value: qty(adjustment.quotedQty) }, { label: "Difference", value: qty(adjustment.qtyDifference ?? 0) });
  }
  rows.push({ label: "Rate", value: money(slip.unitPrice) }, { label: "Amount", value: money(adjustment.actualAmount) });
  if (adjustment.quotedAmount !== null) rows.push({ label: "Quoted amount", value: money(adjustment.quotedAmount) }, { label: "Adjusted by", value: money(adjustment.amountDifference ?? 0) });
  if (slip.note) rows.push({ label: "Note", value: slip.note });
  if (slip.printCount > 1) rows.push({ label: "Copy", value: String(slip.printCount) });
  return rows;
}
