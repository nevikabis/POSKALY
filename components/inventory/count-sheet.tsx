"use client";

import { Fragment, useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { ClipboardCheck } from "@/components/icons/i/clipboard-check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ScanLine } from "@/components/icons/i/scan-line";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { toast } from "@/components/ui/toast-notification";
import type { HeaderMoreItem, HeaderSecondary } from "@/components/common/header-actions";
import { IconTile } from "@/components/common/icon-tile";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { InventoryItemPicker } from "@/components/inventory/inventory-item-picker";
import { CountBatchRows, type BatchCountEntry } from "@/components/inventory/count-batch-rows";
import { CountStatusBadge, useFormatQuantity, useFormatSigned } from "@/components/inventory/inventory-ui";
import { CountSerialMissing } from "@/components/inventory/serials/count-serial-missing";
import { useSerialItems } from "@/components/inventory/serials/use-serial-items";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { StockCountLineView, StockCountView } from "@/lib/inventory/counts";
import type { InventoryListResult } from "@/lib/inventory/inventory-list";
import { compareBins } from "@/lib/inventory/bins";
import { useCurrency } from "@/providers/currency-provider";

type Filter = "all" | "uncounted" | "differences";
const keyOf = (line: { productId: string; variantId: string | null }) => `${line.productId}|${line.variantId ?? ""}`;

/**
 * The count sheet: scan or type a code to count one more unit, or type the
 * figure found on a line; then finish. Lines are saved one at a time, so
 * several people can count the same sheet. The scan box is a plain input a
 * barcode scanner types into (it presses Enter) — T1 ports F1's scanner hook,
 * which this box can adopt then.
 */
export function CountSheet({ initial }: { initial: StockCountView }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { confirm } = useConfirmation();
  const { formatPrice } = useCurrency();
  const formatQuantity = useFormatQuantity();
  const formatSigned = useFormatSigned();

  const [count, setCount] = useState(initial);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [code, setCode] = useState("");
  const [scanning, setScanning] = useState(false);
  const [lastScan, setLastScan] = useState<string | null>(null);
  const [busy, setBusy] = useState<"finish" | "approve" | "cancel" | null>(null);

  const editable = count.can.count;
  const taken = useMemo(() => new Set(count.lines.map((line) => `${line.productId}-${line.variantId ?? "main"}`)), [count.lines]);
  const showCost = count.lines.some((line) => line.unitCost !== undefined);
  // CRM 2 P35: an item with serial numbers is counted by scanning each unit's number.
  const serialItems = useSerialItems(useMemo(() => count.lines.map((line) => line.productId), [count.lines]));
  const showMissing = (line: StockCountLineView) => serialItems.has(line.productId) && (count.status === "counting" || count.status === "submitted");

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return count.lines
      .filter((line) => {
        if (filter === "uncounted" && line.counted !== null) return false;
        if (filter === "differences" && (line.variance === null || line.variance === 0)) return false;
        if (!term) return true;
        return [line.name, line.variantName, line.sku, line.barcode, line.bin].some((value) => value?.toLowerCase().includes(term));
      })
      // Shelf by shelf: the lines with a bin in its order, then the rest as they were added.
      .map((line, index) => ({ line, index }))
      .sort((a, b) => compareBins(a.line.bin, b.line.bin) || a.index - b.index)
      .map(({ line }) => line);
  }, [count.lines, filter, search]);

  const failed = (error: unknown, fallback: string) => toast.error(describeApiError(error, fallback));

  const scan = async (event: FormEvent) => {
    event.preventDefault();
    const value = code.trim();
    if (!value || scanning) return;
    setScanning(true);
    try {
      const found = await apiClient.get<InventoryListResult>("/api/inventory", { query: { search: value, location: count.location.id, limit: 10 } });
      const lower = value.toLowerCase();
      const item =
        found.items.find((row) => row.barcode.toLowerCase() === lower || row.sku.toLowerCase() === lower) ??
        (found.items.length === 1 ? found.items[0] : undefined);
      // CRM 2 P35: a code no item has may be a unit's serial number (IMEI).
      if (!item && found.items.length === 0) {
        const { count: next } = await apiClient.post<{ count: StockCountView }>(`/api/inventory/counts/${count.id}/scan`, { serial: value });
        setCount(next);
        setLastScan(t("inventory.serials.count.scanned", { serial: value.toUpperCase() }));
        setCode("");
        return;
      }
      if (item && serialItems.has(item.productId)) {
        toast.error(t("inventory.serials.count.scanSerial", { name: item.productName }));
        return;
      }
      if (!item) {
        toast.error(
          found.items.length > 1
            ? tSafe("inventory.counts.scanSeveral", "Several items match; add the right one with the search below")
            : tSafe("inventory.counts.scanNone", "No stocked item has this code"),
        );
        return;
      }
      const { count: next } = await apiClient.post<{ count: StockCountView }>(`/api/inventory/counts/${count.id}/scan`, {
        productId: item.productId,
        variantId: item.variantId,
      });
      setCount(next);
      const line = next.lines.find((entry) => entry.productId === item.productId && entry.variantId === item.variantId);
      setLastScan(
        tSafe("inventory.counts.scanned", "{name}: {count} counted", {
          name: item.variantName ? `${item.productName} / ${item.variantName}` : item.productName,
          count: formatQuantity(line?.counted ?? 0),
        }),
      );
      setCode("");
    } catch (error) {
      failed(error, tSafe("inventory.counts.scanFailed", "The scan was not saved"));
    } finally {
      setScanning(false);
    }
  };

  const saveLine = async (line: StockCountLineView, counted: number | null) => {
    if (counted === line.counted) return;
    try {
      const { count: next } = await apiClient.patch<{ count: StockCountView }>(`/api/inventory/counts/${count.id}/lines`, {
        lines: [{ productId: line.productId, variantId: line.variantId, counted }],
      });
      setCount(next);
    } catch (error) {
      failed(error, tSafe("inventory.counts.saveFailed", "The figure was not saved"));
    }
  };

  // G11: an item kept by batch, counted batch by batch; the line's figure becomes their sum.
  const saveBatches = async (line: StockCountLineView, batches: BatchCountEntry[], noBatch: number) => {
    try {
      const counted = batches.reduce((sum, row) => sum + row.counted, 0) + noBatch;
      const { count: next } = await apiClient.patch<{ count: StockCountView }>(`/api/inventory/counts/${count.id}/lines`, {
        lines: [{ productId: line.productId, variantId: line.variantId, counted, batches, noBatch }],
      });
      setCount(next);
    } catch (error) {
      failed(error, tSafe("inventory.counts.saveFailed", "The figure was not saved"));
      throw error;
    }
  };

  const addItem = async (productId: string, variantId: string | null) => {
    try {
      const { count: next } = await apiClient.post<{ count: StockCountView }>(`/api/inventory/counts/${count.id}/items`, {
        items: [{ productId, variantId }],
      });
      setCount(next);
    } catch (error) {
      failed(error, tSafe("inventory.counts.addFailed", "The item was not added"));
    }
  };

  const act = async (action: "finish" | "approve" | "cancel") => {
    if (action === "cancel") {
      const confirmed = await confirm({
        title: tSafe("inventory.counts.cancelTitle", "Cancel this count?"),
        description: tSafe("inventory.counts.cancelDescription", "Nothing on the shelves changes. A cancelled count cannot be reopened."),
        confirmText: tSafe("inventory.counts.cancel", "Cancel count"),
        cancelText: t("common.cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
    }
    if (action === "finish" && count.summary.countedLines < count.summary.lines) {
      const confirmed = await confirm({
        title: tSafe("inventory.counts.finishTitle", "Finish with uncounted lines?"),
        description: tSafe(
          "inventory.counts.finishDescription",
          "{uncounted} lines were not counted. They keep the stock the system has; only counted lines are corrected.",
          { uncounted: count.summary.lines - count.summary.countedLines },
        ),
        confirmText: tSafe("inventory.counts.finish", "Finish count"),
        cancelText: t("common.cancel"),
      });
      if (!confirmed) return;
    }
    setBusy(action);
    try {
      const { count: next } = await apiClient.post<{ count: StockCountView }>(
        `/api/inventory/counts/${count.id}/${action}`,
        {},
        { headers: { "Idempotency-Key": `count-${action}-${count.id}-${crypto.randomUUID()}` } },
      );
      setCount(next);
      toast.success(
        next.status === "approved"
          ? tSafe("inventory.counts.applied", "The count was applied to the stock")
          : next.status === "submitted"
            ? tSafe("inventory.counts.submitted", "The count is waiting for approval")
            : tSafe("inventory.counts.cancelled", "The count was cancelled"),
      );
    } catch (error) {
      failed(error, tSafe("inventory.counts.actionFailed", "The count was not updated"));
    } finally {
      setBusy(null);
    }
  };

  const finishLabel =
    count.approvalRequired && !count.can.approve
      ? tSafe("inventory.counts.submitForApproval", "Send for approval")
      : tSafe("inventory.counts.finishApply", "Finish and apply");

  // B1/B2: the next step is the one Primary; the adjustment link is the Secondary; cancelling waits in the menu.
  const spin = (action: string) => (busy === action ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="me-1.5 h-4 w-4" />);
  const approveButton = count.can.approve ? (
    <Button disabled={busy !== null} onClick={() => void act("approve")}>
      {spin("approve")}
      {tSafe("inventory.counts.approve", "Approve and apply")}
    </Button>
  ) : null;
  const primary = count.can.finish ? (
    <Button disabled={busy !== null || count.summary.countedLines === 0} onClick={() => void act("finish")}>
      {spin("finish")}
      {finishLabel}
    </Button>
  ) : (
    approveButton
  );
  const secondary: HeaderSecondary = [
    count.adjustmentId ? (
      <Button variant="secondary" asChild>
        <Link href={`/inventory/adjustments/${count.adjustmentId}`}>{tSafe("inventory.counts.viewAdjustment", "View the adjustment")}</Link>
      </Button>
    ) : null,
    count.can.finish ? approveButton : null,
  ];
  const more: HeaderMoreItem[] = count.can.cancel
    ? [{ key: "cancel", label: tSafe("inventory.counts.cancel", "Cancel count"), icon: <XCircle />, destructive: true, disabled: busy !== null, onSelect: () => void act("cancel") }]
    : [];
  return (
    <PageShell width="record" data-testid="count-sheet">
      <RecordHeader
        thumb={<IconTile icon={<ClipboardCheck aria-hidden />} size="lg" />}
        title={count.number}
        status={<CountStatusBadge status={count.status} />}
        meta={[count.location.name, count.scope === "full" ? tSafe("inventory.counts.scopeFull", "Full count") : tSafe("inventory.counts.scopePartial", "Partial count")]}
        secondary={secondary}
        more={more}
        primary={primary ?? undefined}
      >
        <StatStrip data-testid="count-summary">
          <StatStripCell label={tSafe("inventory.counts.progress", "Counted")} value={tSafe("inventory.counts.progressOf", "{counted} of {lines}", { counted: count.summary.countedLines, lines: count.summary.lines })} />
          <StatStripCell label={tSafe("inventory.counts.differences", "Differences")} value={String(count.summary.varianceLines)} />
          <StatStripCell
            label={tSafe("inventory.counts.netVariance", "Net units")}
            value={
              count.summary.netVariance > 0 ? (
                <span className="text-status-success-ink">{formatSigned(count.summary.netVariance)}</span>
              ) : (
                formatSigned(count.summary.netVariance)
              )
            }
            tone={count.summary.netVariance < 0 ? "rose" : undefined}
          />
        </StatStrip>
      </RecordHeader>

      {editable ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ScanLine className="h-5 w-5" aria-hidden />
              {tSafe("inventory.counts.scanTitle", "Scan")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <form onSubmit={(event) => void scan(event)} className="flex gap-2">
              <Input
                value={code}
                autoFocus
                onChange={(event) => setCode(event.target.value)}
                placeholder={tSafe("inventory.counts.scanPlaceholder", "Scan a barcode or type a SKU, then Enter: one more unit")}
                aria-label={tSafe("inventory.counts.scanLabel", "Barcode or SKU")}
                disabled={scanning}
                data-testid="count-scan-input"
              />
              <Button type="submit" disabled={scanning || !code.trim()}>
                {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : tSafe("inventory.counts.count", "Count")}
              </Button>
            </form>
            {lastScan ? <p className="text-sm text-status-success-ink" data-testid="count-last-scan">{lastScan}</p> : null}
            <InventoryItemPicker
              locationId={count.location.id}
              taken={taken}
              placeholder={tSafe("inventory.counts.addPlaceholder", "Add an item to the sheet without counting it yet")}
              onPick={(item) => void addItem(item.productId, item.variantId)}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>{tSafe("inventory.adjustments.itemsTitle", "Items")}</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Tabs value={filter} onValueChange={(value) => setFilter(value as Filter)}>
              <TabsList>
                {(["all", "uncounted", "differences"] as const).map((value) => (
                  <TabsTrigger key={value} value={value}>
                    {value === "all"
                      ? t("common.all")
                      : value === "uncounted"
                        ? tSafe("inventory.counts.filterUncounted", "Not counted")
                        : tSafe("inventory.counts.differences", "Differences")}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tSafe("inventory.counts.findLine", "Find a line")}
              className="h-9 w-44"
              aria-label={tSafe("inventory.counts.findLine", "Find a line")}
            />
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <TableFrame bare tableClassName="min-w-[560px]" data-testid="count-lines">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("inventory.list.product", "Product")}</TableHead>
                <TableHead className="text-end">{tSafe("inventory.counts.expected", "Expected")}</TableHead>
                <TableHead className="text-center">{tSafe("inventory.counts.counted", "Counted")}</TableHead>
                <TableHead className="text-end">{tSafe("inventory.counts.variance", "Difference")}</TableHead>
                {showCost ? <TableHead className="text-end">{tSafe("inventory.list.value", "Value")}</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-ink-2">
                    {count.lines.length === 0
                      ? tSafe("inventory.counts.noLines", "Nothing on the sheet yet: scan an item or add one above.")
                      : tSafe("inventory.counts.noMatch", "No line matches")}
                  </TableCell>
                </TableRow>
              ) : (
                visible.map((line) => (
                  <Fragment key={keyOf(line)}>
                  <TableRow className={(line.trackBatches && (editable || line.noBatchCounted !== null)) || showMissing(line) ? "border-b-0" : undefined}>
                    <TableCell>
                      <div className="font-medium">{line.variantName ? `${line.name} / ${line.variantName}` : line.name}</div>
                      <div className="font-mono text-caption text-ink-3">
                        {line.sku || line.barcode || "—"}
                        {line.bin ? <span className="ms-2 rounded-control bg-muted px-1.5 py-0.5 font-sans text-ink-2">{tSafe("inventory.bin.inline", "Bin {bin}", { bin: line.bin })}</span> : null}
                      </div>
                      {line.supersededBy ? (
                        <div className="mt-0.5 text-caption text-status-warning-ink">
                          {tSafe("inventory.counts.superseded", "Not applied: {number} corrected this item after it was counted here", { number: line.supersededBy })}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-end tabular-nums">{formatQuantity(line.expected)}</TableCell>
                    <TableCell className="text-center">
                      {editable ? (
                        <CountedInput line={line} onCommit={(value) => void saveLine(line, value)} label={tSafe("inventory.counts.countedFor", "Counted: {name}", { name: line.name })} />
                      ) : (
                        <span>{line.counted === null ? "—" : formatQuantity(line.counted)}</span>
                      )}
                    </TableCell>
                    <TableCell className={`text-end font-medium tabular-nums ${line.variance === null || line.variance === 0 ? "text-ink-3" : line.variance < 0 ? "text-status-danger-ink" : "text-status-success-ink"}`}>
                      {line.variance === null ? "—" : line.variance === 0 ? "0" : formatSigned(line.variance)}
                    </TableCell>
                    {showCost ? (
                      <TableCell className="text-end tabular-nums text-ink-3">{line.varianceValue !== undefined ? formatPrice(line.varianceValue) : "—"}</TableCell>
                    ) : null}
                  </TableRow>
                  {line.trackBatches && (editable || line.noBatchCounted !== null) ? (
                    <CountBatchRows
                      key={`${keyOf(line)}:${line.counted ?? ""}`}
                      line={line}
                      colSpan={showCost ? 5 : 4}
                      disabled={!editable}
                      onSave={(batches, noBatch) => saveBatches(line, batches, noBatch)}
                    />
                  ) : null}
                  {showMissing(line) ? (
                    <CountSerialMissing
                      countId={count.id}
                      locationId={count.location.id}
                      productId={line.productId}
                      variantId={line.variantId}
                      version={String(line.counted ?? "")}
                      colSpan={showCost ? 5 : 4}
                    />
                  ) : null}
                  </Fragment>
                ))
              )}
            </TableBody>
          </TableFrame>
        </CardContent>
      </Card>
    </PageShell>
  );
}

/** The counted figure of one line: saved when the field is left, cleared to "not counted" when emptied. */
function CountedInput({ line, onCommit, label }: { line: StockCountLineView; onCommit: (value: number | null) => void; label: string }) {
  const [value, setValue] = useState<number | undefined>(line.counted ?? undefined);
  const [seen, setSeen] = useState(line.counted);
  if (seen !== line.counted) {
    setSeen(line.counted);
    setValue(line.counted ?? undefined);
  }
  return (
    <NumberInput
      value={value}
      min={0}
      step={line.unit && line.unit.decimals > 0 ? 1 / 10 ** line.unit.decimals : 1}
      onValueChange={setValue}
      onBlur={() => onCommit(value === undefined ? null : value)}
      aria-label={label}
      className="mx-auto h-8 w-24 text-center"
    />
  );
}
