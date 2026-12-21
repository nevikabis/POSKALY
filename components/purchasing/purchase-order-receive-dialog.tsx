"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { BatchFields } from "@/components/inventory/batch-fields";
import { batchDatesIssue, expiryProblem, settleBatchDates } from "@/lib/inventory/batch-number";
import { SerialEntryField } from "@/components/inventory/serials/serial-entry-field";
import { useSerialItems } from "@/components/inventory/serials/use-serial-items";
import { serialEntriesPayload } from "@/lib/inventory/serial-entry";
import type { SerialEntry } from "@/lib/inventory/serial-rules";
import { ColdChainBanner, ReceivingLineMarks, useMedicineMarks } from "@/components/pharmacy/receiving-marks";
import { newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { roundToDecimals } from "@/lib/inventory/stock-edit";
// Posmic CG-37 (D-490): a line received in the order's pack or in the item's own unit, converted on the server.
import { LineUnitPicker } from "@/components/pack-units/line-unit-picker";
import { amountInPack, quantityInPack } from "@/lib/pack-units/purchase-line-packs";
import type { GoodsReceiptView } from "@/lib/purchasing/goods-receipts";
import type { PurchaseOrderView } from "@/lib/purchasing/purchase-orders";

/** The order line's cost per unit net of tax: what stock takes in at by default. */
const netCost = (line: PurchaseOrderView["lines"][number]) => (line.quantity > 0 ? Math.round((line.taxable / line.quantity) * 1e6) / 1e6 : line.unitCost);

/**
 * Receiving against an order: how much of each line arrived and what one unit
 * cost net of tax (the order's, unless the delivery was costed differently).
 * The units go into the branch's stock with the receipt; nothing can take a
 * line past what was ordered. One key per opening, so a double click records
 * one receipt.
 */
export function PurchaseOrderReceiveDialog({
  order,
  open,
  onOpenChange,
  today,
}: {
  order: PurchaseOrderView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  today: string;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const waiting = useMemo(() => order.lines.filter((line) => line.receivableQuantity > 0), [order.lines]);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [costs, setCosts] = useState<Record<string, number>>({});
  // Posmic CG-37 (D-490): the unit each line is received in: the order's pack (its id) or null, the item's own.
  const [packOf, setPackOf] = useState<Record<string, string | null>>({});
  const packFor = (line: (typeof waiting)[number]) => (line.pack && packOf[line.id] !== null ? line.pack : null);
  const baseQuantity = (line: (typeof waiting)[number]) => {
    const pack = packFor(line);
    return Math.round((quantities[line.id] ?? 0) * (pack ? pack.factor : 1) * 1e6) / 1e6;
  };
  // G11: a batch number and expiry per line, for items kept by batch (the server asks for it on those).
  const [batches, setBatches] = useState<Record<string, { batchNumber: string; expiryDate: string; manufacturedDate: string }>>({});
  // A line's batch days as they are sent: an expiry not typed comes from the made day and the shelf life.
  const settled = (line: PurchaseOrderView["lines"][number]) =>
    settleBatchDates({ expiry: batches[line.id]?.expiryDate, manufactured: batches[line.id]?.manufacturedDate }, line.shelfLifeDays);
  // CRM 2 P35: one serial per arriving unit of an item with serial numbers.
  const [serials, setSerials] = useState<Record<string, SerialEntry[]>>({});
  const waitingProducts = useMemo(() => waiting.map((line) => line.productId), [waiting]);
  const serialItems = useSerialItems(waitingProducts);
  const medicineMarks = useMedicineMarks(waitingProducts);
  const [receivedAt, setReceivedAt] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState("");

  useEffect(() => {
    if (!open) return;
    setQuantities({});
    setBatches({});
    setSerials({});
    setPackOf(Object.fromEntries(waiting.map((line) => [line.id, line.pack ? line.pack.packUnitId : null])));
    setCosts(Object.fromEntries(waiting.map((line) => [line.id, amountInPack(netCost(line), null, line.pack ?? null)])));
    setReceivedAt(today);
    setReference("");
    setNote("");
    setKey(newIdempotencyKey("goods-receipt"));
  }, [open, today, waiting]);

  const over = waiting.some((line) => baseQuantity(line) > line.receivableQuantity + 1e-9);
  // G11: an arriving item kept by batch needs its batch number, or at least its expiry date.
  const unnamedBatch = waiting.some(
    (line) => line.trackBatches && (quantities[line.id] ?? 0) > 0 && !batches[line.id]?.batchNumber.trim() && !settled(line).expiry,
  );
  const misdatedBatch = waiting.some((line) => line.trackBatches && (quantities[line.id] ?? 0) > 0 && batchDatesIssue(settled(line), today) !== null);
  const expiredBatch = waiting.some((line) => line.trackBatches && (quantities[line.id] ?? 0) > 0 && expiryProblem(settled(line).expiry, receivedAt));
  const nothing = waiting.every((line) => !((quantities[line.id] ?? 0) > 0));
  const unscanned = waiting.some((line) => serialItems.has(line.productId) && (serials[line.id]?.length ?? 0) !== (quantities[line.id] ?? 0));

  const submit = async () => {
    if (expiredBatch) return;
    setSaving(true);
    try {
      const lines = waiting
        .filter((line) => (quantities[line.id] ?? 0) > 0)
        .map((line) => ({
          purchaseOrderLineId: line.id,
          ...(packFor(line) ? { packUnitId: packFor(line)!.packUnitId } : {}),
          quantity: roundToDecimals(quantities[line.id]!, packFor(line) ? 6 : line.unit.decimals),
          unitCost: costs[line.id] ?? amountInPack(netCost(line), null, packFor(line)),
          ...(batches[line.id]?.batchNumber.trim() || settled(line).expiry
            ? {
                ...(batches[line.id]!.batchNumber.trim() ? { batchNumber: batches[line.id]!.batchNumber.trim() } : {}),
                expiryDate: settled(line).expiry,
                ...(batches[line.id]!.manufacturedDate ? { manufacturedDate: batches[line.id]!.manufacturedDate } : {}),
              }
            : {}),
          ...(serialItems.has(line.productId) ? { serials: serialEntriesPayload(serials[line.id] ?? []) } : {}),
        }));
      const { receipt } = await apiClient.post<{ receipt: GoodsReceiptView }>(
        "/api/purchases/receipts",
        { purchaseOrderId: order.id, receivedAt, supplierReference: reference.trim() || undefined, note: note.trim() || undefined, lines },
        { headers: { "Idempotency-Key": key } },
      );
      toast.success(tSafe("purchasing.receive.done", "{number} recorded: the goods are in stock", { number: receipt.number }));
      onOpenChange(false);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.receive.failed", "The goods were not received")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-testid="po-receive-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("purchasing.receive.title", "Receive goods on {number}", { number: order.number })}</DialogTitle>
          <DialogDescription>
            {tSafe("purchasing.receive.description", "Enter what arrived at {branch}. It goes into stock at the unit cost shown, net of tax.", { branch: order.location.name })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => {
                // Posmic CG-37 (D-490): what is left, in whole packs when it is, else in the item's own unit.
                const whole = (line: (typeof waiting)[number]) => Boolean(line.pack && Number.isInteger(quantityInPack(line.receivableQuantity, line.pack)));
                setPackOf(Object.fromEntries(waiting.map((line) => [line.id, whole(line) ? line.pack!.packUnitId : null])));
                setCosts(Object.fromEntries(waiting.map((line) => [line.id, amountInPack(netCost(line), null, whole(line) ? line.pack! : null)])));
                setQuantities(Object.fromEntries(waiting.map((line) => [line.id, whole(line) ? quantityInPack(line.receivableQuantity, line.pack!) : line.receivableQuantity])));
              }}
            >
              {tSafe("purchasing.receive.all", "Everything still to come")}
            </Button>
          </div>
          <ColdChainBanner marks={medicineMarks} productIds={waitingProducts} />
          <ul className="divide-y divide-border rounded-control border border-border">
            {waiting.map((line) => (
              <li key={line.id} className="grid gap-2 px-3 py-2 sm:grid-cols-[minmax(10rem,1fr)_auto_auto] sm:items-end">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{line.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {tSafe("purchasing.receive.toCome", "{count} {unit} still to come", {
                      count: formatQuantity(quantityInPack(line.receivableQuantity, packFor(line))),
                      unit: packFor(line)?.symbol ?? line.unit.symbol,
                    })}
                  </p>
                  {line.pack ? (
                    <LineUnitPicker
                      className="mt-1 h-8 w-44"
                      baseUnit={line.unit}
                      choices={[{ id: line.pack.packUnitId, name: line.pack.name, symbol: line.pack.symbol, factor: line.pack.factor }]}
                      value={packFor(line)?.packUnitId ?? null}
                      disabled={saving}
                      onChange={(packUnitId) => {
                        const from = packFor(line);
                        const to = packUnitId ? line.pack! : null;
                        setPackOf((current) => ({ ...current, [line.id]: packUnitId }));
                        setCosts((current) => ({ ...current, [line.id]: amountInPack(current[line.id] ?? netCost(line), from, to) }));
                      }}
                    />
                  ) : null}
                  <ReceivingLineMarks mark={medicineMarks.get(line.productId)} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground" htmlFor={`receive-qty-${line.id}`}>
                    {tSafe("purchasing.receive.arrived", "Arrived")}
                  </Label>
                  <NumberInput
                    id={`receive-qty-${line.id}`}
                    value={quantities[line.id] ?? 0}
                    min={0}
                    step={packFor(line) ? 1 : line.unit.decimals > 0 ? 1 / 10 ** line.unit.decimals : 1}
                    whenEmpty={0}
                    onValueChange={(next) => setQuantities((current) => ({ ...current, [line.id]: next ?? 0 }))}
                    aria-label={tSafe("purchasing.receive.arrivedFor", "Arrived of {name}", { name: line.name })}
                    className={`h-9 w-24 ${baseQuantity(line) > line.receivableQuantity + 1e-9 ? "border-status-danger" : ""}`}
                    disabled={saving}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground" htmlFor={`receive-cost-${line.id}`}>
                    {tSafe("purchasing.receive.netCost", "Unit cost, net of tax")}
                  </Label>
                  <NumberInput
                    id={`receive-cost-${line.id}`}
                    value={costs[line.id] ?? amountInPack(netCost(line), null, packFor(line))}
                    min={0}
                    step={0.01}
                    whenEmpty={0}
                    onValueChange={(next) => setCosts((current) => ({ ...current, [line.id]: next ?? 0 }))}
                    aria-label={tSafe("purchasing.receive.netCostFor", "Unit cost of {name}", { name: line.name })}
                    className="h-9 w-28"
                    disabled={saving}
                  />
                </div>
                {line.trackBatches && (quantities[line.id] ?? 0) > 0 ? (
                  <BatchFields
                    idPrefix={`receive-${line.id}`}
                    batchNumber={batches[line.id]?.batchNumber ?? ""}
                    expiryDate={batches[line.id]?.expiryDate ?? ""}
                    manufacturedDate={batches[line.id]?.manufacturedDate ?? ""}
                    shelfLifeDays={line.shelfLifeDays}
                    today={today}
                    receivedOn={receivedAt}
                    disabled={saving}
                    onChange={(patch) =>
                      setBatches((current) => ({
                        ...current,
                        [line.id]: { ...(current[line.id] ?? { batchNumber: "", expiryDate: "", manufacturedDate: "" }), ...patch },
                      }))
                    }
                  />
                ) : null}
                {serialItems.has(line.productId) && (quantities[line.id] ?? 0) > 0 ? (
                  <SerialEntryField
                    idPrefix={`receive-${line.id}`}
                    name={line.name}
                    entries={serials[line.id] ?? []}
                    quantity={quantities[line.id] ?? 0}
                    disabled={saving}
                    onChange={(next) => setSerials((current) => ({ ...current, [line.id]: next }))}
                  />
                ) : null}
              </li>
            ))}
          </ul>
          {over ? <p className="text-sm text-status-danger-ink">{tSafe("purchasing.receive.over", "A line cannot receive more than is still to come.")}</p> : null}
          {unnamedBatch ? <p className="text-sm text-status-danger-ink">{tSafe("purchasing.receive.batchMissing", "Type the batch number for each item kept by batch.")}</p> : null}
          {misdatedBatch ? (
            <p className="text-sm text-status-danger-ink">{tSafe("purchasing.receive.batchDatesMissing", "Check the manufacture and expiry dates of each batch.")}</p>
          ) : null}
          {unscanned ? <p className="text-sm text-status-danger-ink">{t("inventory.serials.entry.missing")}</p> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="receive-date">{tSafe("purchasing.fields.receivedAt", "Received on")}</Label>
              <Input id="receive-date" type="date" value={receivedAt} max={today} onChange={(event) => setReceivedAt(event.target.value)} disabled={saving} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="receive-reference">{tSafe("purchasing.fields.deliveryNote", "Delivery note or invoice number")}</Label>
              <Input id="receive-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="receive-note">{tSafe("purchasing.fields.note", "Note")}</Label>
              <Textarea id="receive-note" rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} />
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={saving || !receivedAt || receivedAt > today || over || nothing || unnamedBatch || misdatedBatch || expiredBatch || unscanned} onClick={() => void submit()} data-testid="po-receive-submit">
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("purchasing.receive.submit", "Receive into stock")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
