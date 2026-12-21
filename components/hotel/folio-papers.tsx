"use client";

import { PrintInvoiceButton } from "@/components/invoice-templates/print/print-invoice-button";
import { POSReceiptSender } from "@/components/pos/pos-receipt-sender";
import { useSalePapers } from "./use-sale-papers";

/**
 * Posmic POS-181 (ef28f4c0d): what a closed bill's final sale gives the guest besides the bill's own print: its receipt as the
 * till prints it, its standard invoice, and either sent by email to the guest's address. Nothing shows until the sale and its
 * print kits are read, or when they cannot be (the bill's print stays). A print that cannot draw falls back to the bill's own print.
 */
export function FolioPapers({ saleId, onPrintBill }: { saleId: string; onPrintBill: () => void }) {
  const papers = useSalePapers(saleId);
  if (!papers) return null;
  const { sale, receipt, invoice } = papers;
  return (
    <>
      {receipt ? <PrintInvoiceButton category="receipt" sale={sale} kit={receipt} onLegacyPrint={onPrintBill} /> : null}
      {invoice ? <PrintInvoiceButton sale={sale} kit={invoice} onLegacyPrint={onPrintBill} /> : null}
      <POSReceiptSender saleId={sale.id} defaultEmail={sale.customerEmail || undefined} receiptChannels={{ email: true, sms: false }} />
    </>
  );
}
