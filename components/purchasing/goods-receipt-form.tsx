"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { ActionBar } from "@/components/common/action-bar";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { PurchaseItemPicker, purchaseItemKey } from "@/components/purchasing/purchase-item-picker";
import { newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { SupplierPicker, type PickedSupplier } from "@/components/purchasing/supplier-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { roundToDecimals } from "@/lib/inventory/stock-edit";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { GoodsReceiptView } from "@/lib/purchasing/goods-receipts";
import type { PurchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { useCurrency } from "@/providers/currency-provider";
import { BatchFields } from "@/components/inventory/batch-fields";
// Posmic CG-37 (D-490): a line received in a pack (a carton of 24).
import { LineUnitPicker } from "@/components/pack-units/line-unit-picker";
import { amountInPack, startingPack, switchLinePack, type PackedPurchaseLine } from "@/lib/pack-units/purchase-line-packs";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { batchDatesIssue, expiryProblem, settleBatchDates } from "@/lib/inventory/batch-number";
import { SerialEntryField } from "@/components/inventory/serials/serial-entry-field";
import { useSerialItems } from "@/components/inventory/serials/use-serial-items";
import { serialEntriesPayload } from "@/lib/inventory/serial-entry";
import type { SerialEntry } from "@/lib/inventory/serial-rules";
import { ColdChainBanner, ReceivingLineMarks, useMedicineMarks } from "@/components/pharmacy/receiving-marks";

interface Line extends PackedPurchaseLine {
  key: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku?: string;
  unit: { symbol: string; decimals: number };
  quantity: number;
  unitCost: number;
  onHand: number;
  /** G11: received with a batch number and expiry. */
  trackBatches: boolean;
  batchNumber: string;
  expiryDate: string;
  /** The day the batch was made (MFG); "" when not known. */
  manufacturedDate: string;
  /** The item's shelf life in days: a made day fills the expiry. */
  shelfLifeDays?: number;
  /** CRM 2 P35: one serial per unit, for an item with serial numbers. */
  serials: SerialEntry[];
}

/** A line's batch days as they are sent: an expiry not typed comes from the made day and the shelf life. */
const settledDates = (line: Pick<Line, "expiryDate" | "manufacturedDate" | "shelfLifeDays">) =>
  settleBatchDates({ expiry: line.expiryDate, manufactured: line.manufacturedDate }, line.shelfLifeDays);

/**
 * Purchasing → Goods received → Receive without an order (the owner's
 * decision: goods may come in without one). Who from, at which branch, what
 * arrived and what one unit cost net of tax; the units go into stock at once.
 */
export function GoodsReceiptForm({ options, defaultSupplier }: { options: PurchasingFormOptions; defaultSupplier?: PickedSupplier | null }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const stocking = options.branches.filter((branch) => branch.holdsStock);

  const [supplier, setSupplier] = useState<PickedSupplier | null>(defaultSupplier ?? null);
  const [locationId, setLocationId] = useState(stocking.find((branch) => branch.isDefault)?.id ?? stocking[0]?.id ?? "");
  const [receivedAt, setReceivedAt] = useState(options.today);
  const locale = useLocale();
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(() => newIdempotencyKey("goods-receipt"));

  const taken = useMemo(() => new Set(lines.map((line) => line.key)), [lines]);
  const lineProducts = useMemo(() => lines.map((line) => line.productId), [lines]);
  const serialItems = useSerialItems(lineProducts);
  const medicineMarks = useMedicineMarks(lineProducts);
  const total = quantizeToCurrency(lines.reduce((sum, line) => sum + line.quantity * line.unitCost, 0), options.currency);
  const update = (key: string, patch: Partial<Line>) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const expiredIndex = lines.findIndex((line) => line.quantity > 0 && line.trackBatches && expiryProblem(settledDates(line).expiry, receivedAt));
  const expired = lines[expiredIndex];
  const reportExpiredBatch = (line: Line) =>
    toast.error(tSafe("purchasing.receive.batchExpired", "{name}: this batch expired on {date}, before it was received. Take it off the receipt or change its expiry.", {
      name: line.name,
      date: formatCalendarDay(settledDates(line).expiry, locale),
    }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!supplier) return toast.error(tSafe("purchasing.orders.form.chooseSupplier", "Choose the supplier"));
    const arrived = lines.filter((line) => line.quantity > 0);
    if (arrived.length === 0) return toast.error(tSafe("purchasing.orders.form.addLines", "Add at least one product with a quantity"));
    // G11: a batch number, or at least the expiry date (fresh goods often carry no lot number).
    const unnamed = arrived.find((line) => line.trackBatches && !line.batchNumber.trim() && !settledDates(line).expiry);
    if (unnamed) return toast.error(tSafe("purchasing.receive.batchRequired", "Type the batch number or the expiry date for {name}", { name: unnamed.name }));
    const misdated = arrived.find((line) => line.trackBatches && batchDatesIssue(settledDates(line), options.today));
    if (misdated) return toast.error(tSafe("purchasing.receive.batchDates", "Check the manufacture and expiry dates of {name}", { name: misdated.name }));
    if (expired) return reportExpiredBatch(expired);
    // CRM 2 P35: one serial per unit of an item with serial numbers.
    const unscanned = arrived.find((line) => serialItems.has(line.productId) && line.serials.length !== line.quantity);
    if (unscanned) return toast.error(t("inventory.serials.entry.needed", { name: unscanned.name, count: unscanned.quantity }));
    setSaving(true);
    try {
      const { receipt } = await apiClient.post<{ receipt: GoodsReceiptView }>(
        "/api/purchases/receipts",
        {
          supplierId: supplier.id,
          locationId,
          receivedAt,
          supplierReference: reference.trim() || undefined,
          note: note.trim() || undefined,
          lines: arrived.map((line) => ({
            productId: line.productId,
            variantId: line.variantId,
            packUnitId: line.packUnitId,
            quantity: roundToDecimals(line.quantity, line.unit.decimals),
            unitCost: line.unitCost,
            ...(line.trackBatches && (line.batchNumber.trim() || settledDates(line).expiry)
              ? {
                  ...(line.batchNumber.trim() ? { batchNumber: line.batchNumber.trim() } : {}),
                  expiryDate: settledDates(line).expiry,
                  ...(line.manufacturedDate ? { manufacturedDate: line.manufacturedDate } : {}),
                }
              : {}),
            ...(serialItems.has(line.productId) ? { serials: serialEntriesPayload(line.serials) } : {}),
          })),
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("purchasing.receive.done", "{number} recorded: the goods are in stock", { number: receipt.number }));
      router.push(`/purchases/receipts/${receipt.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.receive.failed", "The goods were not received")));
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      onInvalid={(event) => {
        if (expired && (event.target as HTMLInputElement).id === `grn-${expiredIndex}-expiry`) reportExpiredBatch(expired);
      }}
      className="space-y-4"
      data-testid="goods-receipt-form"
    >
      <AdminFormStickyHeader
        title={tSafe("purchasing.receipts.formTitle", "Receive goods without an order")}
      />

      <FormLayout
        actionBar={
          <ActionBar>
            <Button type="button" variant="ghost" disabled={saving} onClick={() => router.push("/purchases/receipts")}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={saving || lines.length === 0} loading={saving}>
              {tSafe("purchasing.receive.submit", "Receive into stock")}
            </Button>
          </ActionBar>
        }
      >
        <FormSection title={tSafe("purchasing.receipts.receiptTitle", "Receipt")} fullWidth>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="purchase-supplier">{tSafe("purchasing.fields.supplier", "Supplier")}</Label>
              <SupplierPicker value={supplier} onChange={setSupplier} disabled={saving} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="receipt-branch">{tSafe("purchasing.fields.branch", "Branch")}</Label>
              <NativeSelect
                id="receipt-branch"
                value={locationId}
                onChange={(event) => {
                  setLocationId(event.target.value);
                  setLines([]);
                }}
                disabled={saving}
              >
                {stocking.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="receipt-date">{tSafe("purchasing.fields.receivedAt", "Received on")}</Label>
              <DateField id="receipt-date" value={receivedAt} disableAfter={dayToLocalDate(options.today)} onChange={setReceivedAt} disabled={saving} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="receipt-reference">{tSafe("purchasing.fields.deliveryNote", "Delivery note or invoice number")}</Label>
              <Input id="receipt-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="receipt-note">{tSafe("purchasing.fields.note", "Note")}</Label>
              <Textarea id="receipt-note" rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} />
            </div>
          </div>
        </FormSection>

        <FormSection title={tSafe("purchasing.fields.lines", "Products")} fullWidth>
          <div className="space-y-4">
            <PurchaseItemPicker
              locationId={locationId}
              taken={taken}
            onPick={(item) => {
              // Posmic CG-37 (D-490): a line starts in the pack scanned, else the item's default buying pack.
              const pack = startingPack(item);
                setLines((current) => [
                  ...current,
                  {
                    key: purchaseItemKey(item),
                    productId: item.productId,
                    variantId: item.variantId,
                    name: item.name,
                    sku: item.sku,
                    baseUnit: item.unit,
                    packs: item.packs ?? [],
                    packUnitId: pack?.id ?? null,
                    unit: pack ? { symbol: pack.symbol, decimals: pack.decimals } : { symbol: item.unit.symbol, decimals: item.unit.decimals },
                    quantity: 1,
                    unitCost: amountInPack(item.unitCost ?? 0, null, pack),
                    onHand: item.onHand,
                    trackBatches: item.trackBatches === true,
                    batchNumber: "",
                    expiryDate: "",
                    manufacturedDate: "",
                    ...(item.shelfLifeDays ? { shelfLifeDays: item.shelfLifeDays } : {}),
                    serials: [],
                  },
                ]);
              }}
            />
            {lines.length === 0 ? (
              <p className="rounded-control border border-dashed border-border-strong px-3 py-6 text-center text-sm text-muted-foreground">
                {tSafe("purchasing.orders.form.empty", "No products yet. Search for one above.")}
              </p>
            ) : (
              <>
              <ColdChainBanner marks={medicineMarks} productIds={lineProducts} />
              <ul className="divide-y divide-border rounded-control border border-border" data-testid="goods-receipt-lines">
                {lines.map((line, index) => (
                  <li key={line.key} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(10rem,1fr)_auto_auto_auto] sm:items-end">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium">{line.name}</p>
                      <p className="truncate font-mono text-xs text-muted-foreground">
                        {line.sku || "—"} · {tSafe("purchasing.picker.onHand", "{count} {unit} on hand", { count: formatQuantity(line.onHand), unit: line.baseUnit.symbol })}
                      </p>
                      <LineUnitPicker
                        className="mt-1 h-8 w-44"
                        baseUnit={line.baseUnit}
                        choices={line.packs}
                        value={line.packUnitId}
                        onChange={(packUnitId) => setLines((current) => current.map((entry) => (entry.key === line.key ? switchLinePack(entry, packUnitId, "unitCost") : entry)))}
                      />
                      <ReceivingLineMarks mark={medicineMarks.get(line.productId)} />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground" htmlFor={`grn-qty-${index}`}>
                        {tSafe("purchasing.receive.arrived", "Arrived")} ({line.unit.symbol})
                      </Label>
                      <NumberInput
                        id={`grn-qty-${index}`}
                        value={line.quantity}
                        min={0}
                        step={line.unit.decimals > 0 ? 1 / 10 ** line.unit.decimals : 1}
                        whenEmpty={0}
                        onValueChange={(next) => update(line.key, { quantity: next ?? 0 })}
                        aria-label={tSafe("purchasing.receive.arrivedFor", "Arrived of {name}", { name: line.name })}
                        className="h-9 w-24"
                        disabled={saving}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground" htmlFor={`grn-cost-${index}`}>
                        {tSafe("purchasing.receive.netCost", "Unit cost, net of tax")}
                      </Label>
                      <NumberInput
                        id={`grn-cost-${index}`}
                        value={line.unitCost}
                        min={0}
                        step={0.01}
                        whenEmpty={0}
                        onValueChange={(next) => update(line.key, { unitCost: next ?? 0 })}
                        aria-label={tSafe("purchasing.receive.netCostFor", "Unit cost of {name}", { name: line.name })}
                        className="h-9 w-28"
                        disabled={saving}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 sm:justify-end">
                      <span className="text-sm tabular-nums">{formatPrice(quantizeToCurrency(line.quantity * line.unitCost, options.currency))}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={saving}
                        onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))}
                        aria-label={tSafe("purchasing.fields.removeLine", "Remove {name}", { name: line.name })}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    {line.trackBatches ? (
                      <BatchFields
                        idPrefix={`grn-${index}`}
                        batchNumber={line.batchNumber}
                        expiryDate={line.expiryDate}
                        manufacturedDate={line.manufacturedDate}
                        shelfLifeDays={line.shelfLifeDays}
                        today={options.today}
                        receivedOn={line.quantity > 0 ? receivedAt : undefined}
                        disabled={saving}
                        onChange={(patch) => update(line.key, patch)}
                      />
                    ) : null}
                    {serialItems.has(line.productId) ? (
                      <SerialEntryField
                        idPrefix={`grn-${index}`}
                        name={line.name}
                        entries={line.serials}
                        quantity={line.quantity}
                        disabled={saving}
                        onChange={(serials) => update(line.key, { serials })}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
              </>
            )}
            {lines.length > 0 ? (
              <p className="text-end text-sm" data-testid="goods-receipt-total">
                {tSafe("purchasing.receipts.stockValue", "Stock value in: {value}", { value: formatPrice(total) })}
              </p>
            ) : null}
          </div>
        </FormSection>
      </FormLayout>
    </form>
  );
}
