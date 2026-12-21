"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { ActionBar } from "@/components/common/action-bar";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { InventoryItemPicker, type PickedItem } from "@/components/inventory/inventory-item-picker";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { mayHaveSaved, useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { roundToDecimals } from "@/lib/inventory/stock-edit";

interface Line extends PickedItem {
  quantity: number;
}

export interface TransferFormInitial {
  id: string;
  fromLocationId: string;
  toLocationId: string;
  reference: string;
  note: string;
  lines: Array<{
    productId: string;
    variantId: string | null;
    name: string;
    variantName?: string;
    sku?: string;
    quantity: number;
    unit: { symbol: string; decimals: number } | null;
    availableAtSource: number;
  }>;
}

/**
 * Inventory → Transfers → New (and the edit of a draft): where from, where to,
 * and which items. The picker searches the source branch's stock, so every
 * line shows what the source holds and warns when the quantity asks for more
 * (shipping would be refused then). Created as a draft, or ready to ship.
 *
 * `mode="request"` (Inventory → Transfers → Request stock, branch scope
 * audit): the other way round. The stock comes to a branch the person works
 * at, from any branch that holds stock, which approves or declines it. The
 * picker searches the person's own branch (another branch's list is not
 * theirs to read), and each line shows what that branch holds now.
 */
export function TransferForm({
  sources,
  destinations,
  defaultFromId,
  initial,
  mode = "send",
}: {
  /** The branches the person works at: a transfer is sent from one of them (a request comes to one of them). */
  sources: Array<{ _id: string; name: string }>;
  /** Every branch that holds stock. */
  destinations: Array<{ _id: string; name: string }>;
  defaultFromId: string;
  initial?: TransferFormInitial;
  mode?: "send" | "request";
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const editing = initial !== undefined;
  const requesting = mode === "request";

  const [fromId, setFromId] = useState(
    initial?.fromLocationId ?? (requesting ? (destinations.find((entry) => entry._id !== defaultFromId)?._id ?? "") : defaultFromId),
  );
  const [toId, setToId] = useState(
    initial?.toLocationId ?? (requesting ? defaultFromId : (destinations.find((entry) => entry._id !== defaultFromId)?._id ?? "")),
  );
  // The branch whose list the picker reads: the source when sending, the asker's own when requesting.
  const pickAt = requesting ? toId : fromId;
  const pickAtName = [...sources, ...destinations].find((entry) => entry._id === pickAt)?.name ?? "";
  const [reference, setReference] = useState(initial?.reference ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [lines, setLines] = useState<Line[]>(
    () =>
      initial?.lines.map((line) => ({
        id: `${line.productId}-${line.variantId ?? "main"}`,
        productId: line.productId,
        variantId: line.variantId,
        productName: line.name,
        variantName: line.variantName ?? null,
        sku: line.sku ?? "",
        barcode: "",
        available: line.availableAtSource,
        // Already less what other ready transfers promised (lib/inventory/transfers.ts viewTransfer).
        committed: 0,
        unit: line.unit,
        allowsOversell: false,
        quantity: line.quantity,
      })) ?? [],
  );
  const [saving, setSaving] = useState(false);
  const createKey = useRequestKey("transfer");

  const taken = useMemo(() => new Set(lines.map((line) => line.id)), [lines]);
  const over = requesting ? [] : lines.filter((line) => line.quantity > line.available);
  const totalUnits = lines.reduce((sum, line) => sum + (line.quantity || 0), 0);

  const changeFrom = (next: string) => {
    if (next === fromId) return;
    setFromId(next);
    // A request's lines read the asker's branch, not the source's: they stay.
    if (requesting) return;
    // What the source holds belongs to the source: start the lines again.
    setLines([]);
    if (toId === next) setToId(destinations.find((entry) => entry._id !== next)?._id ?? "");
  };

  const swap = () => {
    // Only a branch the person works at can be the source.
    if (!sources.some((entry) => entry._id === toId)) {
      toast.error(tSafe("inventory.transfers.swapNotAllowed", "You can only send from a branch you work at"));
      return;
    }
    const previousFrom = fromId;
    setFromId(toId);
    setToId(previousFrom);
    setLines([]);
  };

  /** A request: to the asker's branch, from the branch asked; that branch approves or declines it. */
  const sendRequest = async (sendable: Line[]) => {
    setSaving(true);
    try {
      const { transfer } = await apiClient.post<{ transfer: { id: string; number: string } }>(
        "/api/inventory/transfers/requests",
        {
          fromLocationId: fromId,
          toLocationId: toId,
          reference: reference.trim() || undefined,
          note: note.trim() || undefined,
          items: sendable.map((line) => ({
            productId: line.productId,
            variantId: line.variantId,
            quantity: roundToDecimals(line.quantity, line.unit?.decimals ?? 0),
          })),
        },
        { headers: { "Idempotency-Key": createKey.current() } },
      );
      createKey.settle();
      toast.success(tSafe("inventory.transfers.request.sentToast", "Request {number} sent", { number: transfer.number }));
      router.push(`/inventory/transfers/${transfer.id}`);
    } catch (error) {
      toast.error(
        mayHaveSaved(error)
          ? tSafe("inventory.maybeSaved", "An earlier try may have gone through. Check the list before saving again.")
          : describeApiError(error, tSafe("inventory.transfers.request.sendFailed", "The request was not sent")),
      );
      createKey.settle(error);
      setSaving(false);
    }
  };

  const submit = async (event: FormEvent, status: "draft" | "ready_to_ship") => {
    event.preventDefault();
    if (!fromId || !toId) return toast.error(tSafe("inventory.transfers.selectBothLocations", "Select both source and destination branches"));
    if (fromId === toId) return toast.error(tSafe("inventory.transfers.locationsMustDiffer", "Source and destination must be different"));
    const sendable = lines.filter((line) => line.quantity > 0);
    if (sendable.length === 0) return toast.error(tSafe("inventory.transfers.selectItems", "Add at least one item to transfer"));
    if (requesting) return sendRequest(sendable);

    setSaving(true);
    const body = {
      fromLocationId: fromId,
      toLocationId: toId,
      reference: reference.trim() || undefined,
      note: note.trim() || undefined,
      items: sendable.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        quantity: roundToDecimals(line.quantity, line.unit?.decimals ?? 0),
      })),
    };
    try {
      const { transfer } = editing
        ? await apiClient.patch<{ transfer: { id: string } }>(`/api/inventory/transfers/${initial.id}`, body)
        : await apiClient.post<{ transfer: { id: string; number: string } }>(
            "/api/inventory/transfers",
            { ...body, status },
            { headers: { "Idempotency-Key": createKey.current() } },
          );
      createKey.settle();
      toast.success(editing ? tSafe("inventory.transfers.updated", "Transfer updated") : tSafe("inventory.transfers.created", "Transfer created"));
      router.push(`/inventory/transfers/${transfer.id}`);
    } catch (error) {
      toast.error(
        mayHaveSaved(error)
          ? tSafe("inventory.maybeSaved", "An earlier try may have gone through. Check the list before saving again.")
          : describeApiError(error, tSafe("inventory.transfers.saveFailed", "The transfer was not saved")),
      );
      // A create whose answer was lost keeps its key: Save again gets that transfer back, not a second one.
      createKey.settle(error);
      setSaving(false);
    }
  };

  const title = requesting
    ? tSafe("inventory.transfers.request.formTitle", "Request stock")
    : editing
      ? tSafe("inventory.transfers.editTitle", "Edit transfer")
      : tSafe("inventory.transfers.createTitle", "Create transfer");
  const canSave = lines.length > 0;
  const saveLabel = requesting ? tSafe("inventory.transfers.request.send", "Send request") : editing ? tSafe("inventory.transfers.saveChanges", "Save changes") : tSafe("inventory.transfers.createReady", "Create, ready to ship");

  return (
    <PageShell width="form">
      <PageHeader title={title} />
      <form onSubmit={(event) => void submit(event, "draft")} data-testid="transfer-form">
        <FormLayout
          actionBar={
            // B3: one bar, one Primary. A new transfer can also be kept as a draft: that is its Secondary, beside Cancel.
            <ActionBar note={canSave ? undefined : tSafe("inventory.transfers.itemsToContinue", "Add an item to continue")}>
              <Button type="button" variant="ghost" disabled={saving} onClick={() => router.push(editing ? `/inventory/transfers/${initial.id}` : "/inventory/transfers")}>
                {t("common.cancel")}
              </Button>
              {!requesting && !editing ? (
                <Button type="submit" variant="secondary" disabled={saving || !canSave}>
                  {tSafe("inventory.transfers.saveDraft", "Save as draft")}
                </Button>
              ) : null}
              {!requesting && !editing ? (
                <Button type="button" variant="primary" loading={saving} disabled={!canSave} onClick={(event) => void submit(event, "ready_to_ship")}>
                  {saveLabel}
                </Button>
              ) : (
                <Button type="submit" variant="primary" loading={saving} disabled={!canSave}>
                  {saveLabel}
                </Button>
              )}
            </ActionBar>
          }
        >
          {/* The items are picked from the source branch's shelf, so the route comes first, as a short section. */}
          <FormSection title={tSafe("inventory.transfers.routeTitle", "Route")}>
            <div className="grid gap-4 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
          <div className="space-y-2">
            <Label htmlFor="transfer-from">{tSafe("inventory.transfers.fromLocation", "From branch")}</Label>
            <NativeSelect id="transfer-from" className="min-w-40" value={fromId} onChange={(event) => changeFrom(event.target.value)} disabled={saving}>
              <option value="" disabled>
                {tSafe("inventory.transfers.pickBranch", "Pick a branch")}
              </option>
              {(requesting ? destinations.filter((entry) => entry._id !== toId) : sources).map((entry) => (
                <option key={entry._id} value={entry._id}>
                  {entry.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          {requesting ? (
            <span aria-hidden />
          ) : (
            <Button type="button" variant="ghost" size="icon" onClick={swap} disabled={saving} aria-label={tSafe("inventory.transfers.swap", "Swap branches")}>
              <ArrowLeftRight className="h-4 w-4" />
            </Button>
          )}
          <div className="space-y-2">
            <Label htmlFor="transfer-to">{tSafe("inventory.transfers.toLocation", "To branch")}</Label>
            <NativeSelect
              id="transfer-to"
              className="min-w-40"
              value={toId}
              onChange={(event) => {
                setToId(event.target.value);
                // A request's lines show what the asker's branch holds: another branch, new lines.
                if (requesting) setLines([]);
              }}
              disabled={saving}
            >
              <option value="" disabled>
                {tSafe("inventory.transfers.pickBranch", "Pick a branch")}
              </option>
              {(requesting ? sources : destinations)
                .filter((entry) => entry._id !== fromId)
                .map((entry) => (
                  <option key={entry._id} value={entry._id}>
                    {entry.name}
                  </option>
                ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="transfer-reference">{tSafe("inventory.transfers.reference", "Reference")}</Label>
            <Input
              id="transfer-reference"
              value={reference}
              maxLength={120}
              onChange={(event) => setReference(event.target.value)}
              placeholder={tSafe("inventory.transfers.referencePlaceholder", "PO, batch or internal reference")}
              disabled={saving}
            />
          </div>
          <div className="space-y-2 sm:col-span-3">
            <Label htmlFor="transfer-note">{tSafe("inventory.transfers.internalNote", "Internal note")}</Label>
            <Textarea
              id="transfer-note"
              value={note}
              maxLength={2000}
              rows={2}
              onChange={(event) => setNote(event.target.value)}
              placeholder={tSafe("inventory.transfers.internalNotePlaceholder", "Optional notes for your team")}
              disabled={saving}
            />
          </div>
            </div>
          </FormSection>

          <FormSection title={tSafe("inventory.adjustments.itemsTitle", "Items")} fullWidth>
          <InventoryItemPicker
            locationId={pickAt}
            taken={taken}
            onPick={(item) => {
              // G5: what other transfers ready to ship from this branch promised is not free to send again.
              // A request reads the asking branch's own shelf, shown as it is.
              const free = requesting ? item.available : Math.round((item.available - (item.committed ?? 0)) * 1e6) / 1e6;
              setLines((current) => [...current, { ...item, available: free, quantity: requesting || free >= 1 ? 1 : 0 }]);
            }}
          />

          {lines.length === 0 ? (
            <p className="rounded-control border border-dashed border-border-strong px-3 py-6 text-center text-small text-ink-2">
              {requesting
                ? tSafe("inventory.transfers.request.noItems", "No items yet. Search the items above.")
                : tSafe("inventory.transfers.noSelectedItems", "No items yet. Search the source branch's stock above.")}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-control border border-border" data-testid="transfer-lines">
              {lines.map((line) => (
                <li key={line.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <div className="min-w-[12rem] flex-1">
                    <p className="truncate text-sm font-medium">{line.variantName ? `${line.productName} / ${line.variantName}` : line.productName}</p>
                    <p className="truncate font-mono text-xs text-muted-foreground">{line.sku || line.barcode || "—"}</p>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {requesting
                      ? tSafe("inventory.transfers.request.holdsNow", "{branch} holds {count}", { branch: pickAtName, count: formatQuantity(line.available) })
                      : tSafe("inventory.transfers.availableAtSource", "Available: {count}", { count: formatQuantity(line.available) })}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <NumberInput
                      value={line.quantity}
                      min={0}
                      step={line.unit && line.unit.decimals > 0 ? 1 / 10 ** line.unit.decimals : 1}
                      whenEmpty={0}
                      onValueChange={(next) => setLines((current) => current.map((entry) => (entry.id === line.id ? { ...entry, quantity: next ?? 0 } : entry)))}
                      aria-label={tSafe("inventory.transfers.qtyFor", "Transfer quantity for {sku}", { sku: line.sku || line.productName })}
                      className={`h-8 w-24 text-center ${!requesting && line.quantity > line.available ? "border-status-danger" : ""}`}
                      disabled={saving}
                    />
                    {line.unit ? <span className="text-xs text-muted-foreground">{line.unit.symbol}</span> : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={requesting ? "hidden" : undefined}
                      disabled={saving || line.available <= 0}
                      onClick={() => setLines((current) => current.map((entry) => (entry.id === line.id ? { ...entry, quantity: Math.max(0, entry.available) } : entry)))}
                    >
                      {tSafe("inventory.transfers.max", "Max")}
                    </Button>
                  </div>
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
                  {!requesting && line.quantity > line.available ? (
                    <p className="w-full text-xs text-status-danger-ink">
                      {tSafe("inventory.transfers.overStock", "Only {available} available", { available: formatQuantity(Math.max(0, line.available)) })}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {lines.length > 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="transfer-summary">
              {tSafe("inventory.transfers.selectionInline", "{lines, plural, one {# item} other {# items}} · {units} units", {
                lines: lines.length,
                units: formatQuantity(totalUnits),
              })}
              {over.length > 0 ? (
                <span className="ms-2 font-medium text-status-danger-ink">
                  {tSafe("inventory.transfers.overStockCount", "{count} over stock", { count: over.length })}
                </span>
              ) : null}
            </p>
          ) : null}
          </FormSection>
        </FormLayout>
      </form>
    </PageShell>
  );
}
