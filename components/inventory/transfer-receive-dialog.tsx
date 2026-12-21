"use client";

import * as React from "react";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { SerialPickField } from "@/components/inventory/serials/serial-pick-field";
import { useSerialItems } from "@/components/inventory/serials/use-serial-items";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { roundToDecimals } from "@/lib/inventory/stock-edit";
import type { TransferView } from "@/lib/inventory/transfers";

interface Entry {
  accepted: number;
  rejected: number;
  /** CRM 2 P35: an item with serial numbers names its accepted and rejected units, unless every unit on its way is accepted. */
  serials?: string[];
  rejectedSerials?: string[];
}

const keyOf = (item: { productId: string; variantId: string | null }) => `${item.productId}|${item.variantId ?? ""}`;

/**
 * Receiving: what arrived at the destination. Accepted units are added to its
 * stock; rejected ones (damaged, missing) are written off as an adjustment.
 * Whatever is left over stays outstanding for a later receipt. One key per
 * dialog opening, so a double click or a retried request records one receipt.
 */
export function TransferReceiveDialog({
  transfer,
  open,
  onOpenChange,
  onReceived,
}: {
  transfer: TransferView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReceived: (completed: boolean) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const t = useTranslations();
  const formatQuantity = useFormatQuantity();
  const outstandingItems = useMemo(() => transfer.items.filter((item) => item.outstanding > 0), [transfer.items]);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [receiptKey, setReceiptKey] = useState("");

  useEffect(() => {
    if (!open) return;
    setEntries({});
    setNote("");
    setReceiptKey(`transfer-receipt-${crypto.randomUUID()}`);
  }, [open]);

  const entryOf = (item: { productId: string; variantId: string | null }): Entry => entries[keyOf(item)] ?? { accepted: 0, rejected: 0 };
  const set = (item: { productId: string; variantId: string | null }, patch: Partial<Entry>) =>
    setEntries((current) => ({ ...current, [keyOf(item)]: { ...entryOf(item), ...patch } }));

  const acceptedTotal = outstandingItems.reduce((sum, item) => sum + entryOf(item).accepted, 0);
  const rejectedTotal = outstandingItems.reduce((sum, item) => sum + entryOf(item).rejected, 0);
  const tooMany = outstandingItems.some((item) => roundToDecimals(entryOf(item).accepted + entryOf(item).rejected, 6) > item.outstanding);
  const nothing = acceptedTotal + rejectedTotal <= 0;
  const serialItems = useSerialItems(useMemo(() => outstandingItems.map((item) => item.productId), [outstandingItems]));
  // Every unit on its way arrives accepted: the server knows which ones, so none is named.
  const namesSerials = (item: (typeof outstandingItems)[number]) => {
    const entry = entryOf(item);
    return serialItems.has(item.productId) && entry.accepted + entry.rejected > 0 && !(entry.rejected === 0 && entry.accepted === item.outstanding);
  };
  const unnamed = outstandingItems.some(
    (item) => namesSerials(item) && ((entryOf(item).serials?.length ?? 0) !== entryOf(item).accepted || (entryOf(item).rejectedSerials?.length ?? 0) !== entryOf(item).rejected),
  );

  const submit = async () => {
    setSaving(true);
    try {
      const lines = outstandingItems
        .map((item) => ({
          productId: item.productId,
          variantId: item.variantId,
          accepted: entryOf(item).accepted,
          rejected: entryOf(item).rejected,
          ...(namesSerials(item) ? { serials: entryOf(item).serials ?? [], rejectedSerials: entryOf(item).rejectedSerials ?? [] } : {}),
        }))
        .filter((line) => line.accepted > 0 || line.rejected > 0);
      const { transfer: updated } = await apiClient.post<{ transfer: TransferView }>(
        `/api/inventory/transfers/${transfer.id}/receive`,
        { lines, note: note.trim() || undefined },
        { headers: { "Idempotency-Key": receiptKey } },
      );
      toast.success(
        updated.status === "completed"
          ? tSafe("inventory.transfers.receive.completed", "All items received, so the transfer is completed")
          : tSafe("inventory.transfers.receive.success", "Items received"),
      );
      onOpenChange(false);
      onReceived(updated.status === "completed");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("inventory.transfers.receive.error", "The items were not received")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{tSafe("inventory.transfers.receive.title", "Receive items")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "inventory.transfers.receive.description",
              "Enter what arrived at {destination}. Accepted units are added to its stock. Rejected units (damaged or missing) are written off.",
              { destination: transfer.to.name },
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() =>
              setEntries(Object.fromEntries(outstandingItems.map((item) => [keyOf(item), { accepted: item.outstanding, rejected: 0 }])))
            }
          >
            {tSafe("inventory.transfers.receive.acceptAll", "Accept all outstanding")}
          </Button>
        </div>

        <TableFrame data-testid="receive-table">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("inventory.transfers.receive.item", "Item")}</TableHead>
                <TableHead className="text-end">{tSafe("inventory.transfers.receive.outstanding", "Outstanding")}</TableHead>
                <TableHead className="text-center">{tSafe("inventory.transfers.receive.accept", "Accept")}</TableHead>
                <TableHead className="text-center">{tSafe("inventory.transfers.receive.reject", "Reject")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {outstandingItems.map((item) => {
                const entry = entryOf(item);
                const step = item.unit && item.unit.decimals > 0 ? 1 / 10 ** item.unit.decimals : 1;
                const label = item.variantName ? `${item.name} / ${item.variantName}` : item.name;
                return (
                  <React.Fragment key={keyOf(item)}>
                  <TableRow className={namesSerials(item) ? "border-b-0" : undefined}>
                    <TableCell>
                      <p className="font-medium">{label}</p>
                      {item.sku ? <p className="font-mono text-caption text-ink-3">{item.sku}</p> : null}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">{formatQuantity(item.outstanding)}</TableCell>
                    <TableCell className="text-center">
                      <NumberInput
                        min={0}
                        step={step}
                        value={entry.accepted}
                        whenEmpty={0}
                        onValueChange={(next) => set(item, { accepted: roundToDecimals(next ?? 0, item.unit?.decimals ?? 0) })}
                        aria-label={tSafe("inventory.transfers.receive.acceptFor", "Accept: {name}", { name: label })}
                        className="mx-auto h-8 w-24 text-center"
                        disabled={saving}
                      />
                    </TableCell>
                    <TableCell className="text-center">
                      <NumberInput
                        min={0}
                        step={step}
                        value={entry.rejected}
                        whenEmpty={0}
                        onValueChange={(next) => set(item, { rejected: roundToDecimals(next ?? 0, item.unit?.decimals ?? 0) })}
                        aria-label={tSafe("inventory.transfers.receive.rejectFor", "Reject: {name}", { name: label })}
                        className="mx-auto h-8 w-24 text-center"
                        disabled={saving}
                      />
                    </TableCell>
                  </TableRow>
                  {namesSerials(item) ? (
                    <TableRow>
                      <TableCell colSpan={4} className="space-y-2 pb-2">
                        {entry.accepted > 0 ? (
                          <SerialPickField
                            idPrefix={`arrive-${item.productId}`}
                            name={label}
                            quantity={entry.accepted}
                            value={entry.serials ?? []}
                            exclude={entry.rejectedSerials}
                            shelf={{ productId: item.productId, variantId: item.variantId, locationId: transfer.to.id, transferId: transfer.id }}
                            disabled={saving}
                            onChange={(serials) => set(item, { serials })}
                          />
                        ) : null}
                        {entry.rejected > 0 ? (
                          <div className="space-y-1">
                            <p className="text-xs font-medium text-status-danger-ink">{t("inventory.serials.transfer.rejected")}</p>
                            <SerialPickField
                              idPrefix={`reject-${item.productId}`}
                              name={label}
                              quantity={entry.rejected}
                              value={entry.rejectedSerials ?? []}
                              exclude={entry.serials}
                              shelf={{ productId: item.productId, variantId: item.variantId, locationId: transfer.to.id, transferId: transfer.id }}
                              disabled={saving}
                              onChange={(rejectedSerials) => set(item, { rejectedSerials })}
                            />
                          </div>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ) : null}
                  </React.Fragment>
                );
              })}
            </TableBody>
          </TableFrame>

        <p className="text-small text-ink-2" data-testid="receive-summary">
          {tSafe(
            "inventory.transfers.receive.summary",
            "{accepted} to accept, {rejected} to reject. Anything left over stays outstanding for a later receipt.",
            { accepted: formatQuantity(acceptedTotal), rejected: formatQuantity(rejectedTotal) },
          )}
        </p>
        {tooMany ? (
          <p className="text-sm font-medium text-status-danger-ink">
            {tSafe("inventory.transfers.receive.tooMany", "A line has more units entered than are still outstanding.")}
          </p>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="receive-note">{tSafe("inventory.adjustments.note", "Note")}</Label>
          <Textarea
            id="receive-note"
            value={note}
            maxLength={2000}
            rows={2}
            onChange={(event) => setNote(event.target.value)}
            placeholder={tSafe("inventory.transfers.receive.notePlaceholder", "Optional, e.g. 2 boxes crushed in transit")}
            disabled={saving}
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={saving || nothing || tooMany || unnamed} onClick={() => void submit()}>
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("inventory.transfers.receive.confirm", "Confirm receipt")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
