"use client";

import { useState } from "react";
import { Button } from "@/components/restaurant/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { newRequestKey, so } from "./so-api";
import { useSoText } from "./so-text";

/**
 * CG3 W3-T9 (COM-SO8, G6.2): "Convert to sales order" on a quotation or pro forma invoice record. The order is a draft that
 * takes the quotation's frozen lines and prices; one order per quotation (a second tap opens the first). Shown to members
 * who hold `sales_orders.manage`, with the plan's `sales_orders` feature on, while the quotation is open (sent or accepted)
 * and has a customer. The call site is the quotation record's header (join note).
 */
export function ConvertToOrderButton({ quotationId, variant = "primary" }: { quotationId: string; variant?: "primary" | "secondary" }) {
  const st = useSoText();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [key] = useState(newRequestKey);
  return (
    <Button
      variant={variant}
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const made = await so<{ id: string; number: string }>(`/api/v1/sales-orders/from-quotation/${quotationId}`, { method: "POST", body: { requestKey: key } });
          toast.success(st("quote.orderMade", "Sales order {number} created", { number: made.number }));
          router.push(`/sales/orders/${made.id}/edit`);
        } catch (failure) {
          toast.error(describeApiError(failure, st("quote.orderFailed", "The quotation was not converted.")));
          setBusy(false);
        }
      }}
    >
      {st("quote.convertToOrder", "Convert to sales order")}
    </Button>
  );
}
