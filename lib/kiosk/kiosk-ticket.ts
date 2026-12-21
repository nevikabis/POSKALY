/** A printer-neutral document. The kiosk page and the staff reprint use this exact model. */
export interface KioskTicketLine {
  name: string;
  variantLabel?: string | null;
  qty: number;
  lineTotal: number;
}

export interface KioskTicketLabels {
  estimatedTotal: string;
  payAtCounter: string;
  orderNumber: string;
}

export interface KioskTicketDocument {
  ticket: string;
  businessDate: string;
  branchName: string;
  number: string;
  lines: Array<{ description: string; qty: number; lineTotal: number }>;
  estimatedTotal: number;
  currency: string;
  footer: string;
  labels: KioskTicketLabels;
  barcodeValue: string;
}

/**
 * Pure on purpose: it owns the stable print model but none of the browser,
 * printer, locale or server decisions. Callers pass translated labels.
 */
export function renderKioskTicket(input: {
  ticket: string;
  businessDate: string;
  branchName: string;
  number: string;
  lines: readonly KioskTicketLine[];
  estimatedTotal: number;
  currency: string;
  footer?: string | null;
  labels: KioskTicketLabels;
}): KioskTicketDocument {
  return {
    ticket: input.ticket,
    businessDate: input.businessDate,
    branchName: input.branchName,
    number: input.number,
    lines: input.lines.map((line) => ({
      description: line.variantLabel ? `${line.name} — ${line.variantLabel}` : line.name,
      qty: line.qty,
      lineTotal: line.lineTotal,
    })),
    estimatedTotal: input.estimatedTotal,
    currency: input.currency,
    footer: input.footer?.trim() ?? "",
    labels: input.labels,
    barcodeValue: input.number,
  };
}
