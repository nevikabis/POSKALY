"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { ReturnSerialPicker } from "@/components/inventory/return-serial-picker";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { ActionBar } from "@/components/common/action-bar";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { Notice, localDay, newIdempotencyKey, useReturnReasonLabel } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import { roundToDecimals } from "@/lib/inventory/stock-edit";
import { billableQuantity } from "@/lib/purchasing/bill-rules";
import type { GoodsReceiptView } from "@/lib/purchasing/goods-receipts";
import type { PurchaseReturnView } from "@/lib/purchasing/purchase-returns";
import { PURCHASE_RETURN_REASONS, type PurchaseReturnReason } from "@/lib/purchasing/purchase-statuses";
import { useCurrency } from "@/providers/currency-provider";
// Posmic CG-37 (D-490): a line sent back in the pack it arrived in, or in the item's own unit.
import { LineUnitPicker } from "@/components/pack-units/line-unit-picker";
import { amountInPack, quantityInPack } from "@/lib/pack-units/purchase-line-packs";

/**
 * Purchasing → Returns → New, against one goods receipt: how much of each line
 * goes back, and why. The units leave the branch's stock with the return.
 * Units not billed yet simply will not be billed; units already billed are
 * credited against their bill (the debit note).
 */
/** A line and reason to start from (the batch report's "Return to supplier"); a quantity is capped at what can go back. */
export interface PurchaseReturnStart {
  lineId?: string;
  quantity?: number;
  reason?: PurchaseReturnReason;
}

export function PurchaseReturnForm({ receipt, initial }: { receipt: GoodsReceiptView; initial?: PurchaseReturnStart }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const reasonLabel = useReturnReasonLabel();
  const returnable = receipt.lines.filter((line) => line.returnableQuantity > 0);

  const [quantities, setQuantities] = useState<Record<string, number>>(() => {
    const line = initial?.lineId ? returnable.find((entry) => entry.id === initial.lineId) : undefined;
    return line && initial?.quantity ? { [line.id]: Math.min(initial.quantity, line.returnableQuantity) } : {};
  });
  const [reason, setReason] = useState<PurchaseReturnReason>(initial?.reason ?? "damaged");
  const [returnedAt, setReturnedAt] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(() => newIdempotencyKey("purchase-return"));
  // CRM 2 P35: the units going back of an item with serial numbers, each one this receipt line brought.
  const [serials, setSerials] = useState<Record<string, string[]>>({});
  // Posmic CG-37 (D-490): the lines sent back in the pack they arrived in (by id); absent: the item's own unit.
  const [inPack, setInPack] = useState<Record<string, boolean>>({});
  const packFor = (line: (typeof returnable)[number]) => (line.pack && inPack[line.id] ? line.pack : null);
  const baseQuantity = (line: (typeof returnable)[number]) => Math.round((quantities[line.id] ?? 0) * (packFor(line)?.factor ?? 1) * 1e6) / 1e6;

  const over = returnable.some((line) => baseQuantity(line) > line.returnableQuantity + 1e-9);
  const chosen = returnable.filter((line) => (quantities[line.id] ?? 0) > 0);
  const serialsFor = (id: string, quantity: number) => (serials[id] ?? []).slice(0, Math.floor(quantity));
  const serialsReady = chosen.every((line) => !line.returnSerials || serialsFor(line.id, (quantities[line.id] ?? 0)).length === (quantities[line.id] ?? 0));
  const billedUnits = chosen.reduce((sum, line) => sum + Math.max(0, baseQuantity(line) - billableQuantity(line)), 0);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (chosen.length === 0) return toast.error(tSafe("purchasing.returns.form.nothing", "Enter how much goes back"));
    if (over || !serialsReady) return;
    setSaving(true);
    try {
      const { return: saved } = await apiClient.post<{ return: PurchaseReturnView }>(
        "/api/purchases/returns",
        {
          goodsReceiptId: receipt.id,
          returnedAt,
          reason,
          note: note.trim() || undefined,
          lines: chosen.map((line) => ({
            goodsReceiptLineId: line.id,
            ...(packFor(line) ? { packUnitId: packFor(line)!.packUnitId } : {}),
            quantity: roundToDecimals(quantities[line.id]!, packFor(line) ? 6 : line.unit.decimals),
            ...(line.returnSerials ? { serials: serialsFor(line.id, quantities[line.id]!) } : {}),
          })),
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("purchasing.returns.form.created", "Return {number} recorded: the goods left stock", { number: saved.number }));
      router.push(`/purchases/returns/${saved.id}`);
    } catch (error) {
      // A 409 says the branch no longer holds the units.
      toast.error(describeApiError(error, tSafe("purchasing.returns.form.failed", "The return was not recorded")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4" data-testid="purchase-return-form">
      <AdminFormStickyHeader
        title={tSafe("purchasing.returns.form.title", "Return goods from {number}", { number: receipt.number })}
        description={`${receipt.supplier.name} · ${receipt.location.name}`}
      />

      <FormLayout
        actionBar={
          <ActionBar>
            <Button type="button" variant="ghost" disabled={saving} onClick={() => router.push(`/purchases/receipts/${receipt.id}`)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={saving || over || !serialsReady || chosen.length === 0} loading={saving}>
              {tSafe("purchasing.returns.form.submit", "Return goods")}
            </Button>
          </ActionBar>
        }
      >
        <FormSection title={tSafe("purchasing.returns.form.returnTitle", "Return")} fullWidth>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="return-reason">{tSafe("purchasing.returns.reason", "Reason")}</Label>
              <NativeSelect id="return-reason" value={reason} onChange={(event) => setReason(event.target.value as PurchaseReturnReason)} disabled={saving}>
                {PURCHASE_RETURN_REASONS.map((entry) => (
                  <option key={entry} value={entry}>
                    {reasonLabel(entry)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="return-date">{tSafe("purchasing.returns.returnedAt", "Returned on")}</Label>
              <DateField id="return-date" value={returnedAt} disableBefore={dayToLocalDate(receipt.receivedAt.slice(0, 10))} disableAfter={dayToLocalDate(localDay())} onChange={setReturnedAt} disabled={saving} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="return-note">{tSafe("purchasing.fields.note", "Note")}</Label>
              <Textarea id="return-note" rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} />
            </div>
          </div>
        </FormSection>

        <FormSection title={tSafe("purchasing.fields.lines", "Products")} fullWidth description={<>{tSafe("purchasing.returns.form.linesHint", "What arrived on this receipt and has not gone back yet.")}</>}>
          <div className="space-y-3">
            {returnable.length === 0 ? (
              <p className="text-sm text-muted-foreground">{tSafe("purchasing.returns.form.allBack", "Everything on this receipt has gone back already.")}</p>
            ) : (
              <ul className="divide-y divide-border rounded-control border border-border" data-testid="return-lines">
                {returnable.map((line) => (
                  <li key={line.id} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(10rem,1fr)_auto] sm:items-end">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">{line.name}</p>
                      {/* G11: the batch the units arrived in, as it goes back. */}
                      {line.batchNumber ? (
                        <p className="text-xs text-muted-foreground" data-testid="return-line-batch">
                          {[
                            shownBatchNumber(line.batchNumber, line.expiryDate) ? tSafe("purchasing.returns.form.batch", "Batch {number}", { number: line.batchNumber }) : "",
                            line.manufacturedDate ? tSafe("sales.batches.manufactured", "made {day}", { day: line.manufacturedDate }) : "",
                            line.expiryDate ? tSafe("sales.batches.expires", "expires {day}", { day: line.expiryDate }) : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      ) : null}
                      <p className="text-xs text-muted-foreground">
                        {tSafe("purchasing.returns.form.lineFacts", "{returnable} {unit} can go back · {billed} billed · at {cost}", {
                          returnable: formatQuantity(quantityInPack(line.returnableQuantity, packFor(line))),
                          unit: packFor(line)?.symbol ?? line.unit.symbol,
                          billed: formatQuantity(quantityInPack(line.billedQuantity, packFor(line))),
                          cost: formatPrice(amountInPack(line.unitCost, null, packFor(line))),
                        })}
                      </p>
                      {line.pack ? (
                        <LineUnitPicker
                          className="mt-1 h-8 w-44"
                          baseUnit={line.unit}
                          choices={[{ id: line.pack.packUnitId, name: line.pack.name, symbol: line.pack.symbol, factor: line.pack.factor }]}
                          value={packFor(line)?.packUnitId ?? null}
                          disabled={saving}
                          onChange={(packUnitId) => setInPack((current) => ({ ...current, [line.id]: Boolean(packUnitId) }))}
                        />
                      ) : null}
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground" htmlFor={`return-qty-${line.id}`}>
                        {tSafe("purchasing.returns.goesBack", "Goes back")}
                      </Label>
                      <NumberInput
                        id={`return-qty-${line.id}`}
                        value={quantities[line.id] ?? 0}
                        min={0}
                        step={packFor(line) ? 1 : line.unit.decimals > 0 ? 1 / 10 ** line.unit.decimals : 1}
                        whenEmpty={0}
                        onValueChange={(next) => setQuantities((current) => ({ ...current, [line.id]: next ?? 0 }))}
                        aria-label={tSafe("purchasing.returns.goesBackFor", "Goes back of {name}", { name: line.name })}
                        className={`h-9 w-24 ${baseQuantity(line) > line.returnableQuantity + 1e-9 ? "border-status-danger" : ""}`}
                        disabled={saving}
                      />
                    </div>
                    {line.returnSerials && (quantities[line.id] ?? 0) > 0 ? <div className="sm:col-span-2">
                      <ReturnSerialPicker units={line.returnSerials} count={(quantities[line.id] ?? 0)} selected={serialsFor(line.id, (quantities[line.id] ?? 0))}
                        onChange={(serials) => setSerials((current) => ({ ...current, [line.id]: serials }))} />
                    </div> : null}
                  </li>
                ))}
              </ul>
            )}
            {over ? <Notice tone="rose">{tSafe("purchasing.returns.form.over", "A line cannot send back more than arrived and has not gone back yet.")}</Notice> : null}
            {billedUnits > 0 ? (
              <Notice tone="sky" testId="return-billed-note">
                {tSafe("purchasing.returns.form.billedNote", "{count} of these units are billed already: they are credited against their bill and what is owed comes down.", {
                  count: formatQuantity(billedUnits),
                })}
              </Notice>
            ) : null}
          </div>
        </FormSection>
      </FormLayout>
    </form>
  );
}
