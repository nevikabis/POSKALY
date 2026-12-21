"use client";

import { useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { Printer } from "@/components/icons/i/printer";
import { Button } from "@/components/restaurant/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { describeApiError } from "@/lib/api/client";
import { dayText, qtyText, so } from "./so-api";
import { useSoText } from "./so-text";
import type { DeliveryDetail } from "./delivery-detail";

/**
 * CG3 W3-T9 (COM-SO6): the delivery note, A4 or 80 mm: no prices (the invoice carries them), a signature box, and what is
 * still to come. Printed from the delivery by anyone who can see it. The business's legal header is its name until
 * companies (COM-CO2) give the logo, legal name and TIN.
 */
export function DeliveryNote({ id }: { id: string }) {
  const st = useSoText();
  const locale = useLocale();
  const [delivery, setDelivery] = useState<DeliveryDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    so<DeliveryDetail>(`/api/v1/deliveries/${id}`).then(setDelivery).catch((failure) => setError(describeApiError(failure, st("common.loadFailed", "This did not load."))));
  }, [id, st]);

  if (error) return <p role="alert" className="p-8 text-body text-status-danger-ink">{error}</p>;
  if (!delivery) return <div className="p-8" aria-busy="true"><Skeleton className="h-64 w-full max-w-[760px]" /></div>;
  const units = delivery.lines.reduce((sum, line) => sum + Number(line.qty), 0);

  return (
    <div className="flex flex-col items-center gap-4 p-4 print:p-0">
      <style>{`@media print { @page { size: ${narrow ? "80mm auto" : "A4"}; margin: ${narrow ? "4mm" : "14mm"}; } body { background: #fff !important; } }`}</style>
      <div className="flex gap-2 print:hidden">
        <Button variant={narrow ? "secondary" : "primary"} size="sm" onClick={() => setNarrow(false)}>A4</Button>
        <Button variant={narrow ? "primary" : "secondary"} size="sm" onClick={() => setNarrow(true)}>80 mm</Button>
        <Button size="sm" onClick={() => window.print()}>
          <Printer aria-hidden className="size-4" />
          {st("delivery.print", "Print")}
        </Button>
      </div>
      <article className={`bg-white text-black ${narrow ? "w-[72mm] text-micro" : "w-full max-w-[760px] p-8 text-small"} print:shadow-none`} data-testid="delivery-note">
        <header className="mb-4 border-b border-black pb-2">
          <div className="text-base font-semibold">{delivery.businessName}</div>
          <h1 className="mt-1 text-lg font-bold">{st("note.title", "Delivery note")} {delivery.number}</h1>
        </header>
        <dl className={`mb-4 grid gap-x-6 gap-y-1 ${narrow ? "grid-cols-1" : "grid-cols-2"}`}>
          <Field label={st("note.customer", "Customer")} value={delivery.customerName} />
          <Field label={st("note.deliverTo", "Deliver to")} value={delivery.deliverTo ?? ""} />
          <Field label={st("note.yourPo", "Your PO")} value={delivery.customerPo ?? ""} />
          <Field label={st("note.order", "Order")} value={delivery.orderNumber} />
          <Field label={st("note.date", "Date")} value={dayText(delivery.deliveryOn ?? delivery.createdAt, locale)} />
          <Field label={st("note.driver", "Driver")} value={delivery.driverName ?? ""} />
        </dl>
        <table className="mb-3 w-full border-collapse">
          <thead>
            <tr className="border-b border-black text-start">
              <th className="py-1 text-start font-semibold">{st("sheet.product", "Product")}</th>
              {narrow ? null : <th className="py-1 text-start font-semibold">SKU</th>}
              <th className="py-1 text-end font-semibold">{st("note.quantity", "Quantity")}</th>
            </tr>
          </thead>
          <tbody>
            {delivery.lines.map((line) => (
              <tr key={line.id} className="border-b border-neutral-300">
                <td className="py-1">{line.name}</td>
                {narrow ? null : <td className="py-1 font-mono">{line.sku ?? ""}</td>}
                <td className="py-1 text-end tabular-nums">{qtyText(line.qty)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mb-6">{st("note.unitsInLines", "{units} units in {lines} lines", { units: qtyText(units), lines: delivery.lines.length })}</p>
        <div className={`mb-4 grid gap-6 ${narrow ? "grid-cols-1" : "grid-cols-3"}`}>
          <SignLine label={st("delivery.receivedBy", "Received by")} />
          <SignLine label={st("note.signature", "Signature")} />
          <SignLine label={st("note.date", "Date")} />
        </div>
        {delivery.stillToCome.length > 0 ? <footer className="border-t border-neutral-400 pt-2 text-neutral-700">{st("note.stillToCome", "Still to come")}: {delivery.stillToCome.map((entry) => `${qtyText(entry.qty)} × ${entry.name}`).join(", ")}</footer> : null}
      </article>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-24 shrink-0 font-semibold">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
}

function SignLine({ label }: { label: string }) {
  return (
    <div className="pt-8">
      <div className="border-t border-black pt-1 text-xs">{label}</div>
    </div>
  );
}
