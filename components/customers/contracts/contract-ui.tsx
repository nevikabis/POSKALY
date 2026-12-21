"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import type { components } from "@/lib/contracts/wave3/client";
import { StatusBadge } from "@/components/common/status-badge";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError } from "@/lib/api/client";

/**
 * CG-43 (D-496): the contract screens' shared pieces: the contract's shapes (decimals arrive as strings), the status
 * badge and its words, and what a line prices.
 */

export type CustomerContract = components["schemas"]["CustomerContract"];
export type CustomerContractLine = components["schemas"]["CustomerContractLine"];
export type ContractStatus = CustomerContract["status"];

/** A row of Customers → Contracts (`GET /api/v1/customer-contracts`). */
export interface ContractListRow {
  id: string;
  name: string;
  status: ContractStatus;
  lines: number;
  customers: number;
  validFrom: string | null;
  validTo: string | null;
  updatedAt: string;
}

/** A contract a customer is on (`GET /api/v1/customers/{id}/contracts`). */
export interface CustomerContractRow {
  id: string;
  name: string;
  status: ContractStatus;
  lines: number;
  linesInForce: number;
  validFrom: string | null;
  validTo: string | null;
}

/** An item a line may name (`GET /api/v1/customer-contracts/items`), decimals as strings. */
export interface ContractItemOption {
  id: string;
  name: string;
  sku: string | null;
  kind: string;
  price: string;
  variants: Array<{ id: string; name: string; price: string }>;
  packs: Array<{ id: string; variantId: string | null; name: string; symbol: string; factor: string; price: string | null }>;
}

export const CONTRACT_STATUSES: readonly ContractStatus[] = ["draft", "active", "expired", "archived"];

/** A decimal string (or number) off the wire as a number; null stays null. */
export const decimal = (value: string | number | null | undefined): number | null => (value === null || value === undefined || value === "" ? null : Number(value));

/** A write refused because the contract changed since it was read (412). */
export const changedSinceRead = (error: unknown): boolean => error instanceof ApiClientError && error.status === 412;

export function useContractStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: ContractStatus) =>
      ({
        draft: tSafe("customers.contracts.status.draft", "Draft"),
        active: tSafe("customers.contracts.status.active", "Active"),
        expired: tSafe("customers.contracts.status.expired", "Expired"),
        archived: tSafe("customers.contracts.status.archived", "Archived"),
      })[status],
    [tSafe],
  );
}

export function ContractStatusBadge({ status }: { status: ContractStatus }) {
  const label = useContractStatusLabel();
  return <StatusBadge domain="contract" state={status} label={label(status)} />;
}

/** "1 Jan 2027 – 31 Dec 2027", "from 1 Jan 2027", or "—". */
export function useContractDates() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (from: string | null, to: string | null, format: (day: string) => string) => {
      if (!from) return "—";
      return to ? `${format(from)} – ${format(to)}` : tSafe("customers.contracts.fromOnly", "from {day}", { day: format(from) });
    },
    [tSafe],
  );
}

/** A business day (YYYY-MM-DD) in the reader's words, without moving it across a time zone. */
export function formatDay(day: string, locale?: string): string {
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  return new Date(Date.UTC(year, month - 1, date)).toLocaleDateString(locale, { dateStyle: "medium", timeZone: "UTC" });
}

/** Today in the reader's own clock, as a business day (the form's first day by default). */
export function todayDay(): string {
  return new Date().toLocaleDateString("en-CA");
}
