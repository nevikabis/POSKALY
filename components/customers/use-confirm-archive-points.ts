"use client";

import { useCallback } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { archiveWarning, type ArchiveBalances } from "@/lib/customers/customer-duplicates";

/** Archiving them leaves points behind (Loyalty audit G13): only a positive balance warns. */
export function holdsLoyaltyPoints(customer: { balances?: { loyaltyPoints?: number } }): boolean {
  return Number(customer.balances?.loyaltyPoints ?? 0) > 0;
}

type ArchiveCustomer = { name: string } & ArchiveBalances;

/**
 * Asks before archiving customers who leave something behind (G13, and gap B
 * of the Customers audit): loyalty points, store credit, or money they owe.
 * It warns, never blocks: all of it is kept, but while archived they cannot be
 * put on a sale to spend or pay it, and points cannot be adjusted by hand.
 *
 * One customer: asked only when they hold or owe something. Several (the
 * list's bulk archive): always asked. `duesReadable: false` (someone who may
 * not read every customer's dues, `customerDuesReadable`): what is owed is
 * never named, a generic line stands in for it.
 *
 * Resolves true when there is nothing to warn about, or the user agrees.
 */
export function useConfirmArchive() {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const { formatPrice } = useCurrency();
  const { confirm } = useConfirmation();

  return useCallback(
    async (customers: readonly ArchiveCustomer[], options: { duesReadable: boolean }): Promise<boolean> => {
      if (customers.length === 0) return false;
      const warning = archiveWarning(customers, options);
      const single = customers.length === 1 ? customers[0]! : null;
      if (single && !warning.warn) return true;
      const lines: string[] = [];
      if (single) {
        if (warning.points.count > 0) {
          lines.push(
            tSafe("customers.archiveWarn.onePoints", "{name} holds {points} loyalty points.", {
              name: single.name,
              points: format.number(warning.points.total),
            }),
          );
        }
        if (warning.storeCredit.count > 0) {
          lines.push(
            tSafe("customers.archiveWarn.oneCredit", "{name} holds {amount} in store credit.", {
              name: single.name,
              amount: formatPrice(warning.storeCredit.total),
            }),
          );
        }
        if (warning.due && warning.due.count > 0) {
          lines.push(
            tSafe("customers.archiveWarn.oneDue", "{name} owes {amount}.", { name: single.name, amount: formatPrice(warning.due.total) }),
          );
        }
      } else {
        if (warning.points.count > 0) {
          lines.push(
            tSafe("customers.archiveWarn.manyPoints", "{count} of them hold loyalty points ({points} in all).", {
              count: warning.points.count,
              points: format.number(warning.points.total),
            }),
          );
        }
        if (warning.storeCredit.count > 0) {
          lines.push(
            tSafe("customers.archiveWarn.manyCredit", "{count} of them hold store credit ({amount} in all).", {
              count: warning.storeCredit.count,
              amount: formatPrice(warning.storeCredit.total),
            }),
          );
        }
        if (warning.due && warning.due.count > 0) {
          lines.push(
            tSafe("customers.archiveWarn.manyDue", "{count} of them owe money ({amount} in all).", {
              count: warning.due.count,
              amount: formatPrice(warning.due.total),
            }),
          );
        }
      }
      if (!warning.due) {
        lines.push(tSafe("customers.archiveWarn.duesHidden", "Anything they owe stays owed: archiving does not clear it."));
      }
      lines.push(
        tSafe(
          "customers.archiveWarn.kept",
          "Everything is kept, but while archived they cannot be put on a sale to spend or pay it. Restore them to use it again.",
        ),
      );
      return confirm({
        type: "warning",
        title: single
          ? tSafe("customers.archivePoints.title", "Archive {name}?", { name: single.name })
          : tSafe("customers.archiveWarn.manyTitle", "Archive {count} customers?", { count: customers.length }),
        description: lines.join(" "),
        confirmText: tSafe("customers.archive", "Archive"),
        cancelText: tSafe("common.cancel", "Cancel"),
      });
    },
    [confirm, format, formatPrice, tSafe],
  );
}

/**
 * One customer (the list's row action, the customer's page). Kept under its
 * first name (Loyalty audit G13); it now also warns of store credit and of
 * what they owe.
 */
export function useConfirmArchivePoints(options: { duesReadable?: boolean } = {}) {
  const confirmArchive = useConfirmArchive();
  const duesReadable = options.duesReadable ?? true;
  return useCallback(
    (customer: ArchiveCustomer): Promise<boolean> => confirmArchive([customer], { duesReadable }),
    [confirmArchive, duesReadable],
  );
}
