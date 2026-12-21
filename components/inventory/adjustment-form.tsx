"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Info } from "@/components/icons/i/info";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, FormPair, FormSection } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { InventoryItemPicker, type PickedItem } from "@/components/inventory/inventory-item-picker";
import { useAdjustmentReasonLabel, useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { mayHaveSaved, useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { MANUAL_ADJUSTMENT_REASONS, REASON_DIRECTION, type ManualAdjustmentReason } from "@/lib/inventory/adjustment-reasons";
import { roundToDecimals } from "@/lib/inventory/stock-edit";
import { BatchFields } from "@/components/inventory/batch-fields";
import { localDay } from "@/components/purchasing/purchasing-ui";
import { batchDatesIssue } from "@/lib/inventory/batch-number";
import { SerialEntryField } from "@/components/inventory/serials/serial-entry-field";
import { SerialPickField } from "@/components/inventory/serials/serial-pick-field";
import { useSerialItems } from "@/components/inventory/serials/use-serial-items";
import { serialEntriesPayload } from "@/lib/inventory/serial-entry";
import type { SerialEntry } from "@/lib/inventory/serial-rules";

interface Line extends PickedItem {
  /** CRM 2 P35: an item with serial numbers: the units coming in, or the ones written off. */
  serialsIn?: SerialEntry[];
  serialsOut?: string[];
  /** What the person typed: units, unsigned when the reason fixes the direction; null while the box is empty. */
  amount: number | null;
  /** G11: a batch named for the line (an item kept by batch); shown on request. */
  showBatch?: boolean;
  batchNumber?: string;
  expiryDate?: string;
  /** The day the batch was made (MFG). */
  manufacturedDate?: string;
}

/**
 * Inventory → Adjustments → New: signed changes at one branch with a reason.
 * A reason that only goes one way (damaged, theft, found…) takes an unsigned
 * quantity and applies its direction; correction and other take a signed one.
 * The ledger refuses to take more out than the branch holds (unless the
 * business allows negative stock), and says which line was short.
 */
export function AdjustmentForm({
  locations,
  defaultLocationId,
  approvalRequired,
}: {
  locations: Array<{ _id: string; name: string }>;
  defaultLocationId: string;
  /** Settings → Inventory asks for approval and the viewer cannot give it. */
  approvalRequired: boolean;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const reasonLabel = useAdjustmentReasonLabel();

  const [locationId, setLocationId] = useState(defaultLocationId);
  const [reason, setReason] = useState<ManualAdjustmentReason>("correction");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [saving, setSaving] = useState(false);
  const requestKey = useRequestKey("adjust");

  const direction = REASON_DIRECTION[reason];
  const taken = useMemo(() => new Set(lines.map((line) => line.id)), [lines]);

  const signed = (line: Line) => (direction ? direction * Math.abs(line.amount ?? 0) : (line.amount ?? 0));
  // A reason with a direction takes a plain number; a minus typed there is said, not dropped silently.
  const wrongSign = (line: Line) => direction !== undefined && (line.amount ?? 0) < 0;
  // CRM 2 P35: an adjustment that applies at once names the units now; one sent for approval names them at the approval.
  const serialItems = useSerialItems(useMemo(() => lines.map((line) => line.productId), [lines]));
  const namesSerials = (line: Line) => !approvalRequired && serialItems.has(line.productId) && signed(line) !== 0;
  const serialsNamed = (line: Line) => (signed(line) > 0 ? (line.serialsIn?.length ?? 0) : (line.serialsOut?.length ?? 0)) === Math.abs(signed(line));
  const patchLine = (id: string, patch: Partial<Line>) => setLines((current) => current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));

  const changeLocation = (next: string) => {
    if (next === locationId) return;
    setLocationId(next);
    // The on-hand figures belong to the branch: start the lines again.
    setLines([]);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (lines.some(wrongSign)) {
      toast.error(
        direction === -1
          ? tSafe("inventory.adjustments.noMinusOut", "This reason takes stock out: type how many, without a minus")
          : tSafe("inventory.adjustments.noMinusIn", "This reason brings stock in: type how many, without a minus"),
      );
      return;
    }
    const sendable = lines.filter((line) => signed(line) !== 0);
    if (sendable.length === 0) {
      toast.error(tSafe("inventory.adjustments.noLines", "Add at least one item with a quantity"));
      return;
    }
    const misdated = sendable.find((line) => batchDatesIssue({ expiry: line.expiryDate, manufactured: line.manufacturedDate }, localDay()));
    if (misdated) {
      toast.error(tSafe("inventory.batches.checkDates", "Check the manufacture and expiry dates of {name}", { name: misdated.productName }));
      return;
    }
    const unnamed = sendable.find((line) => namesSerials(line) && !serialsNamed(line));
    if (unnamed) {
      toast.error(t("inventory.serials.entry.needed", { name: unnamed.productName, count: Math.abs(signed(unnamed)) }));
      return;
    }
    setSaving(true);
    try {
      const { adjustment } = await apiClient.post<{ adjustment: { id: string; status: string; number: string } }>(
        "/api/inventory/adjustments",
        {
          locationId,
          reason,
          note: note.trim() || undefined,
          origin: "manual",
          lines: sendable.map((line) => ({
            productId: line.productId,
            variantId: line.variantId,
            qtyChange: roundToDecimals(signed(line), line.unit?.decimals ?? 0),
            ...(line.batchNumber?.trim() || line.expiryDate
              ? {
                  ...(line.batchNumber?.trim() ? { batchNumber: line.batchNumber.trim() } : {}),
                  expiryDate: line.expiryDate || null,
                  ...(line.manufacturedDate ? { manufacturedDate: line.manufacturedDate } : {}),
                }
              : {}),
            ...(namesSerials(line) ? { serials: signed(line) > 0 ? serialEntriesPayload(line.serialsIn ?? []) : (line.serialsOut ?? []) } : {}),
          })),
        },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(
        adjustment.status === "pending"
          ? tSafe("inventory.adjustments.sentForApproval", "{number} is waiting for approval", { number: adjustment.number })
          : tSafe("inventory.adjustments.applied", "{number} was applied", { number: adjustment.number }),
      );
      router.push(`/inventory/adjustments/${adjustment.id}`);
    } catch (error) {
      toast.error(
        mayHaveSaved(error)
          ? tSafe("inventory.maybeSaved", "An earlier try may have gone through. Check the list before saving again.")
          : describeApiError(error, tSafe("inventory.adjustments.failed", "The adjustment was not saved")),
      );
      // A dropped line keeps the key: Apply again is answered with the first try, never a second adjustment.
      requestKey.settle(error);
      setSaving(false);
    }
  };

  return (
    <PageShell width="form">
      <PageHeader title={tSafe("inventory.adjustments.newTitle", "New stock adjustment")} />
      <form onSubmit={(event) => void submit(event)} data-testid="adjustment-form">
        <FormLayout
          actionBar={
            <FormActionBar
              mode="create"
              saving={saving}
              canSave={lines.length > 0}
              reason={tSafe("inventory.adjustments.itemsToContinue", "Add an item to continue")}
              saveLabel={approvalRequired ? tSafe("inventory.adjustments.submitForApproval", "Send for approval") : tSafe("inventory.adjustments.apply", "Apply adjustment")}
              cancelLabel={t("common.cancel")}
              onCancel={() => router.push("/inventory/adjustments")}
            />
          }
        >
          {approvalRequired ? (
            <div className="flex items-start gap-2 rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-sm text-status-warning-ink">
              <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p>{tSafe("inventory.adjustments.approvalNotice", "This business approves adjustments first. Stock changes once a manager approves it.")}</p>
            </div>
          ) : null}

          {/* The items are picked from one branch's shelf, so the branch and the reason come first, as a short row. */}
          <FormSection title={tSafe("inventory.adjustments.detailsTitle", "Details")}>
            <FormPair>
              <div className="space-y-2">
                <Label htmlFor="adjustment-location">{tSafe("inventory.list.branch", "Branch")}</Label>
                <NativeSelect id="adjustment-location" value={locationId} onChange={(event) => changeLocation(event.target.value)} disabled={saving}>
                  {locations.map((location) => (
                    <option key={location._id} value={location._id}>
                      {location.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-2">
                <Label htmlFor="adjustment-reason">{tSafe("inventory.adjustments.reason", "Reason")}</Label>
                <NativeSelect id="adjustment-reason" value={reason} onChange={(event) => setReason(event.target.value as ManualAdjustmentReason)} disabled={saving}>
                  {MANUAL_ADJUSTMENT_REASONS.map((value) => (
                    <option key={value} value={value}>
                      {reasonLabel(value)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </FormPair>
            <div className="space-y-2">
              <Label htmlFor="adjustment-note">{tSafe("inventory.adjustments.note", "Note")}</Label>
              <Textarea
                id="adjustment-note"
                value={note}
                maxLength={500}
                rows={2}
                onChange={(event) => setNote(event.target.value)}
                placeholder={tSafe("inventory.adjustments.notePlaceholder", "What happened? Shown in the stock history.")}
                disabled={saving}
              />
            </div>
          </FormSection>

          <FormSection
            title={tSafe("inventory.adjustments.itemsTitle", "Items")}
            fullWidth
            description={
              direction === -1
                ? tSafe("inventory.adjustments.outHint", "This reason takes stock out: enter how many units.")
                : direction === 1
                  ? tSafe("inventory.adjustments.inHint", "This reason brings stock in: enter how many units.")
                  : tSafe("inventory.adjustments.signedHint", "Enter the change: a plus brings units in, a minus takes them out.")
            }
          >
          <InventoryItemPicker
            locationId={locationId}
            taken={taken}
            // The box starts empty, so "After" always shows what the box says (it read the on-hand figure beside a "1").
            onPick={(item) => setLines((current) => [...current, { ...item, amount: null }])}
          />

          {lines.length === 0 ? (
            <p className="rounded-control border border-dashed border-border-strong px-3 py-6 text-center text-small text-ink-2">
              {tSafe("inventory.adjustments.noItems", "Search above and pick the items to adjust.")}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-control border border-border" data-testid="adjustment-lines">
              {lines.map((line) => {
                const change = signed(line);
                const after = line.available + change;
                const minusTyped = wrongSign(line);
                return (
                  <li key={line.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <div className="min-w-[12rem] flex-1">
                      <p className="truncate text-sm font-medium">{line.variantName ? `${line.productName} / ${line.variantName}` : line.productName}</p>
                      <p className="truncate font-mono text-xs text-muted-foreground">{line.sku || line.barcode || "—"}</p>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {tSafe("inventory.adjustments.onHandNow", "On hand: {count}", { count: formatQuantity(line.available) })}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <NumberInput
                        value={line.amount}
                        placeholder="0"
                        step={line.unit && line.unit.decimals > 0 ? 1 / 10 ** line.unit.decimals : 1}
                        aria-invalid={minusTyped || undefined}
                        onValueChange={(next) =>
                          setLines((current) => current.map((entry) => (entry.id === line.id ? { ...entry, amount: next ?? null } : entry)))
                        }
                        aria-label={tSafe("inventory.adjustments.quantityOf", "Quantity: {name}", { name: line.productName })}
                        className="h-8 w-24 text-center"
                        disabled={saving}
                      />
                      {line.unit ? <span className="text-xs text-muted-foreground">{line.unit.symbol}</span> : null}
                    </div>
                    <div className={`w-24 text-end text-xs ${after < 0 && !line.allowsOversell ? "font-medium text-status-danger-ink" : "text-muted-foreground"}`}>
                      {tSafe("inventory.adjustments.after", "After: {count}", { count: formatQuantity(after) })}
                    </div>
                    {minusTyped ? (
                      <p role="alert" className="basis-full text-xs font-medium text-status-danger-ink" data-adjustment-minus="">
                        {direction === -1
                          ? tSafe("inventory.adjustments.noMinusOut", "This reason takes stock out: type how many, without a minus")
                          : tSafe("inventory.adjustments.noMinusIn", "This reason brings stock in: type how many, without a minus")}
                      </p>
                    ) : null}
                    {!line.showBatch ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 text-xs"
                        disabled={saving}
                        onClick={() => setLines((current) => current.map((entry) => (entry.id === line.id ? { ...entry, showBatch: true } : entry)))}
                      >
                        {tSafe("inventory.batches.add", "+ Batch")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={saving}
                      onClick={() => setLines((current) => current.filter((entry) => entry.id !== line.id))}
                      aria-label={tSafe("inventory.adjustments.removeLine", "Remove {name}", { name: line.productName })}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                    {line.showBatch ? (
                      <BatchFields
                        className="basis-full"
                        idPrefix={`adjustment-${line.id}`}
                        optional
                        batchNumber={line.batchNumber ?? ""}
                        expiryDate={line.expiryDate ?? ""}
                        manufacturedDate={line.manufacturedDate ?? ""}
                        today={localDay()}
                        disabled={saving}
                        onChange={(patch) => setLines((current) => current.map((entry) => (entry.id === line.id ? { ...entry, ...patch } : entry)))}
                      />
                    ) : null}
                    {namesSerials(line) && change > 0 ? (
                      <SerialEntryField
                        className="basis-full"
                        idPrefix={`adjustment-${line.id}`}
                        name={line.productName}
                        entries={line.serialsIn ?? []}
                        quantity={change}
                        disabled={saving}
                        onChange={(serialsIn) => patchLine(line.id, { serialsIn })}
                      />
                    ) : null}
                    {namesSerials(line) && change < 0 ? (
                      <SerialPickField
                        className="basis-full"
                        idPrefix={`adjustment-${line.id}`}
                        name={line.productName}
                        quantity={-change}
                        value={line.serialsOut ?? []}
                        shelf={{ productId: line.productId, variantId: line.variantId, locationId }}
                        disabled={saving}
                        onChange={(serialsOut) => patchLine(line.id, { serialsOut })}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          </FormSection>
        </FormLayout>
      </form>
    </PageShell>
  );
}
