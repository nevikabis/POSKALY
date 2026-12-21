"use client";

import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { describeApiError } from "@/lib/api/client";
import { OrderForm } from "./order-form";
import { so, type OrderDetail } from "./so-api";
import { useSoText } from "./so-text";

/** CG3 W3-T9 (COM-SO2): the edit page's loader: reads the order, then hands it to the form (a draft, or a confirmed order nothing has left on). */
export function OrderEdit({ id, canConfirm }: { id: string; canConfirm: boolean }) {
  const st = useSoText();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    so<OrderDetail>(`/api/v1/sales-orders/${id}`)
      .then((data) => (data.actions.includes("edit") ? setOrder(data) : setError(st("detail.notEditable", "This order can no longer be edited."))))
      .catch((failure) => setError(describeApiError(failure, st("common.loadFailed", "This did not load."))));
  }, [id, st]);
  if (error) return <p role="alert" className="mx-auto max-w-[720px] px-4 py-12 text-center text-body text-ink-2">{error}</p>;
  if (!order) return <div className="mx-auto w-full max-w-[1120px] px-4 py-6" aria-busy="true"><Skeleton className="h-40 w-full" /></div>;
  return <OrderForm initial={order} canConfirm={canConfirm} />;
}
