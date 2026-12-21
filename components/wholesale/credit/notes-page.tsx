"use client";

import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { creditGet, creditPost, money, NOTE_REASONS, useCreditT, type NoteReason, type WholesaleNote } from "./credit-api";

/**
 * BT W2 Wholesale (D-764; 04-wholesale.md "Credit note / Debit note"): Sales → Credit and debit notes. Two tabs:
 *
 * - Customers: a credit note takes off what a sale still owes (a wrong price, a short supply, an allowance), a debit note
 *   adds to it; no stock moves. `customers.manage_credit` issues and voids.
 * - Suppliers: the business's debit note (a price difference, a short supply) or the supplier's own credit note, both
 *   taking off what a bill owes. `purchasing.bill` issues and voids.
 *
 * A note is numbered when it is issued (CN-, DN-, SDN-, SCN-), posted to the books, and voided, never deleted.
 */
type Party = "customer" | "supplier";

const newKey = () => `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function CreditNotesPage({ viewCustomer, viewSupplier, canCustomer, canSupplier }: { viewCustomer: boolean; viewSupplier: boolean; canCustomer: boolean; canSupplier: boolean }) {
  const t = useCreditT();
  const [party, setParty] = useState<Party>(viewCustomer ? "customer" : "supplier");
  const [items, setItems] = useState<WholesaleNote[] | null>(null);
  const [kind, setKind] = useState<"credit" | "debit">("credit");
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState<NoteReason>("wrong_price");
  const [note, setNote] = useState("");
  const [requestKey, setRequestKey] = useState(newKey());
  const path = party === "customer" ? "/customer-notes" : "/supplier-notes";
  const canWrite = party === "customer" ? canCustomer : canSupplier;

  const load = useCallback(async () => {
    setItems(null);
    try {
      setItems((await creditGet<{ items: WholesaleNote[] }>(path)).items);
    } catch (error) {
      setItems([]);
      toast.error(describeApiError(error, t("wholesale.notes.loadFailed", "The notes could not be loaded")));
    }
  }, [path, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const issue = async () => {
    try {
      const saved = await creditPost<WholesaleNote>(path, { kind, invoiceId: invoiceId.trim(), amount, reason, note: note.trim() || null, requestKey });
      toast.success(t("wholesale.notes.issued", "{number} issued", { number: saved.number }));
      setInvoiceId("");
      setAmount("");
      setNote("");
      setRequestKey(newKey());
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.notes.issueFailed", "The note was not issued")));
    }
  };

  const voidNote = async (row: WholesaleNote) => {
    const why = window.prompt(t("wholesale.notes.voidReason", "Why is {number} voided?", { number: row.number })) ?? "";
    if (!why.trim()) return;
    try {
      await creditPost(`${path}/${row.id}/void`, { reason: why });
      toast.success(t("wholesale.notes.voided", "Voided"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.notes.voidFailed", "The note was not voided")));
    }
  };

  const kindLabel = (value: "credit" | "debit") =>
    party === "customer"
      ? value === "credit"
        ? t("wholesale.notes.customerCredit", "Credit note (owes less)")
        : t("wholesale.notes.customerDebit", "Debit note (owes more)")
      : value === "credit"
        ? t("wholesale.notes.supplierCredit", "Supplier's credit note")
        : t("wholesale.notes.supplierDebit", "Our debit note (claim)");

  return (
    <div className="mx-auto w-full max-w-[1100px] space-y-6 px-4 py-6 sm:px-6" data-testid="credit-notes-page">
      <PageHeader title={t("wholesale.notes.pageTitle", "Credit and debit notes")} description={t("wholesale.notes.pageDescription", "Correct an invoice's money after it was issued: a wrong price, a short supply, an allowance. No stock moves.")} />
      <div className="flex gap-2" role="tablist">
        {viewCustomer ? (
          <Button size="sm" variant={party === "customer" ? "default" : "secondary"} role="tab" aria-selected={party === "customer"} onClick={() => setParty("customer")}>
            {t("wholesale.notes.customers", "Customers")}
          </Button>
        ) : null}
        {viewSupplier ? (
          <Button size="sm" variant={party === "supplier" ? "default" : "secondary"} role="tab" aria-selected={party === "supplier"} onClick={() => setParty("supplier")}>
            {t("wholesale.notes.suppliers", "Suppliers")}
          </Button>
        ) : null}
      </div>
      {canWrite ? (
        <section className="flex flex-wrap items-end gap-2" data-testid="note-form">
          <NativeSelect aria-label={t("wholesale.notes.kind", "Kind")} value={kind} onChange={(event) => setKind(event.target.value as "credit" | "debit")}>
            <option value="credit">{kindLabel("credit")}</option>
            <option value="debit">{kindLabel("debit")}</option>
          </NativeSelect>
          <Input aria-label={party === "customer" ? t("wholesale.notes.saleId", "Sale id") : t("wholesale.notes.billId", "Bill id")} placeholder={party === "customer" ? t("wholesale.notes.saleId", "Sale id") : t("wholesale.notes.billId", "Bill id")} className="h-9 w-[240px]" value={invoiceId} onChange={(event) => setInvoiceId(event.target.value)} />
          <Input aria-label={t("wholesale.notes.amount", "Amount")} placeholder={t("wholesale.notes.amount", "Amount")} inputMode="decimal" className="h-9 w-[120px]" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <NativeSelect aria-label={t("wholesale.notes.reason", "Reason")} value={reason} onChange={(event) => setReason(event.target.value as NoteReason)}>
            {NOTE_REASONS.map((value) => (
              <option key={value} value={value}>
                {t(`wholesale.notes.reasons.${value}`, value.replace("_", " "))}
              </option>
            ))}
          </NativeSelect>
          <Input aria-label={t("wholesale.notes.note", "Note")} placeholder={t("wholesale.notes.note", "Note")} className="h-9 w-[240px]" value={note} onChange={(event) => setNote(event.target.value)} />
          <Button size="sm" disabled={!invoiceId.trim() || !(Number(amount) > 0)} onClick={() => void issue()}>
            {t("wholesale.notes.issue", "Issue")}
          </Button>
        </section>
      ) : null}
      {items === null ? (
        <Skeleton className="h-40 w-full" />
      ) : items.length === 0 ? (
        <p className="text-small text-ink-2">{t("wholesale.notes.none", "No note yet.")}</p>
      ) : (
        <table className="w-full text-small" data-testid="notes-table">
          <thead className="text-start text-ink-3">
            <tr>
              <th className="py-1">{t("wholesale.notes.number", "Number")}</th>
              <th className="py-1">{t("wholesale.notes.day", "Day")}</th>
              <th className="py-1">{party === "customer" ? t("wholesale.notes.customer", "Customer") : t("wholesale.notes.supplier", "Supplier")}</th>
              <th className="py-1">{t("wholesale.notes.invoice", "Invoice")}</th>
              <th className="py-1">{t("wholesale.notes.reason", "Reason")}</th>
              <th className="py-1 text-end">{t("wholesale.notes.amount", "Amount")}</th>
              <th className="py-1" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {items.map((row) => (
              <tr key={row.id} data-note-status={row.status}>
                <td className="py-1 font-medium">{row.number}</td>
                <td className="py-1">{row.day}</td>
                <td className="py-1">{row.partyName}</td>
                <td className="py-1">{row.invoiceNumber}</td>
                <td className="py-1">{t(`wholesale.notes.reasons.${row.reason}`, row.reason.replace("_", " "))}</td>
                <td className="py-1 text-end">{money(row.amount)}</td>
                <td className="py-1 text-end">
                  {row.status === "void" ? (
                    <span className="text-ink-3">{t("wholesale.notes.void", "Void")}</span>
                  ) : canWrite ? (
                    <Button size="sm" variant="secondary" onClick={() => void voidNote(row)}>
                      {t("wholesale.notes.voidAction", "Void")}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
