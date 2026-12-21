"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { StatusBadge } from "@/components/common/status-badge";
import type { SalePaymentStatus, SaleStatus } from "@/lib/sales/sale-types";

type BadgeLook = "pill" | "cell";

/** A sale's state as icon, word and colour from the status registry (P3): `cell` in table cells, `pill` in headers. */
export function SaleStatusBadge({ status, look = "pill" }: { status: SaleStatus; look?: BadgeLook }) {
  return <StatusBadge domain="sale" state={status} look={look} />;
}

/** A drawer's state, the same on its list, its page and Sales History. */
export function SessionStatusBadge({ status, look = "pill" }: { status: "open" | "closed"; look?: BadgeLook }) {
  return <StatusBadge domain="registerSession" state={status} look={look} />;
}

export function PaymentStatusBadge({ status, dueKind, look = "pill" }: { status: SalePaymentStatus; dueKind?: "credit" | "deposit" | null; look?: BadgeLook }) {
  return <StatusBadge domain="payment" state={status !== "paid" && dueKind === "credit" ? "on_account" : status} look={look} />;
}

/** A tender kind's name, or the raw kind for one no locale knows (a module's). */
export function useTenderLabel() {
  const t = useTranslations();
  return useCallback((method: string) => (t.has(`pos.tenders.${method}`) ? t(`pos.tenders.${method}`) : method), [t]);
}

export function useChannelLabel() {
  const t = useTranslations("sales.channel");
  return useCallback((channel: "pos" | "backoffice") => t(channel), [t]);
}
