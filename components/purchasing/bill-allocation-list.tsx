"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { DateCell } from "@/components/ui/data-table";
import { BillStatusBadge } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { OpeningDueView } from "@/lib/accounting/opening-dues";
import type { OpenBill } from "@/lib/purchasing/payment-allocation";
import type { SupplierBillListRow } from "@/lib/purchasing/supplier-bills";
import { useCurrency } from "@/providers/currency-provider";

/**
 * A supplier's open bills, oldest due first, and (G2) their opening dues, each
 * with what this payment puts on it. Shared by the payment form and the
 * advance's allocate dialog.
 */
export function BillAllocationList({
  bills,
  openingDues = [],
  allocations,
  onChange,
  disabled = false,
}: {
  bills: SupplierBillListRow[];
  /** G2: the supplier's opening dues still owed (carried over from the old system), paid like a bill. */
  openingDues?: OpeningDueView[];
  allocations: Record<string, number>;
  /** By the bill's or opening due's id. */
  onChange: (billId: string, amount: number) => void;
  disabled?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { formatPrice } = useCurrency();
  return (
    <ul className="divide-y rounded-control border border-border" data-testid="bill-allocations">
      {bills.map((bill) => {
        const amount = allocations[bill.id] ?? 0;
        return (
          <li key={bill.id} className="grid gap-2 px-3 py-2 sm:grid-cols-[minmax(10rem,1fr)_auto] sm:items-center">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono font-medium">{bill.number}</span>
                {bill.supplierReference ? <span className="text-muted-foreground">{bill.supplierReference}</span> : null}
                <BillStatusBadge status={bill.status} overdue={bill.overdue} />
              </p>
              <p className="text-xs text-muted-foreground">
                {bill.location.name} · {tSafe("purchasing.payments.dueOn", "due")} <DateCell date={bill.dueDate} format="medium" /> ·{" "}
                {tSafe("purchasing.payments.owes", "owes {amount}", { amount: formatPrice(bill.dueAmount) })}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Label className="sr-only" htmlFor={`allocate-${bill.id}`}>
                {tSafe("purchasing.payments.allocateTo", "Pay on {number}", { number: bill.number })}
              </Label>
              <NumberInput
                id={`allocate-${bill.id}`}
                value={amount}
                min={0}
                max={bill.dueAmount}
                step={0.01}
                whenEmpty={0}
                onValueChange={(next) => onChange(bill.id, next ?? 0)}
                className={`h-9 w-32 ${amount > bill.dueAmount ? "border-status-danger" : ""}`}
                disabled={disabled}
              />
            </div>
          </li>
        );
      })}
      {openingDues.map((due) => {
        const amount = allocations[due.id] ?? 0;
        return (
          <li key={due.id} className="grid gap-2 px-3 py-2 sm:grid-cols-[minmax(10rem,1fr)_auto] sm:items-center" data-kind="opening_due">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono font-medium">{due.number}</span>
                {due.reference ? <span className="text-muted-foreground">{due.reference}</span> : null}
                <Badge variant="neutral">
                  {tSafe("payables.statement.kind.opening", "Opening due")}
                </Badge>
              </p>
              <p className="text-xs text-muted-foreground">
                {due.location.name} · {tSafe("purchasing.payments.dueOn", "due")} <DateCell date={`${due.dueDay}T12:00:00`} format="medium" /> ·{" "}
                {tSafe("purchasing.payments.owes", "owes {amount}", { amount: formatPrice(due.due) })}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Label className="sr-only" htmlFor={`allocate-${due.id}`}>
                {tSafe("purchasing.payments.allocateTo", "Pay on {number}", { number: due.number })}
              </Label>
              <NumberInput
                id={`allocate-${due.id}`}
                value={amount}
                min={0}
                max={due.due}
                step={0.01}
                whenEmpty={0}
                onValueChange={(next) => onChange(due.id, next ?? 0)}
                className={`h-9 w-32 ${amount > due.due ? "border-status-danger" : ""}`}
                disabled={disabled}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The supplier's open bills and opening dues (G2) as the allocation rules read them. */
export function openPayablesOf(bills: readonly SupplierBillListRow[], openingDues: readonly OpeningDueView[]): OpenBill[] {
  return [
    ...bills.map((bill): OpenBill => ({ id: bill.id, supplierId: bill.supplier.id, dueAmount: bill.dueAmount, dueDate: bill.dueDate, billDate: bill.billDate, number: bill.number })),
    ...openingDues.map(
      (due): OpenBill => ({ id: due.id, kind: "opening_due", supplierId: due.party.id, dueAmount: due.due, dueDate: `${due.dueDay}T12:00:00`, billDate: `${due.day}T12:00:00`, number: due.number }),
    ),
  ];
}

/** What the form put on each bill or opening due (by id), as the API takes it. */
export function payableAllocations(amounts: Record<string, number>, openingDues: readonly OpeningDueView[]): Array<{ billId?: string; openingDueId?: string; amount: number }> {
  const opening = new Set(openingDues.map((due) => due.id));
  return Object.entries(amounts)
    .filter(([, value]) => value > 0)
    .map(([id, amount]) => (opening.has(id) ? { openingDueId: id, amount } : { billId: id, amount }));
}
