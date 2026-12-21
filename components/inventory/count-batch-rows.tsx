"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import type { StockCountLineView } from "@/lib/inventory/counts";

export interface BatchCountEntry {
  number: string;
  expiry: string | null;
  counted: number;
}

/**
 * G11: an item kept by batch, counted batch by batch under its line: each
 * batch the branch holds (with what it should hold), any batch found that it
 * does not, and units without a batch. Saving sends them all; the line's
 * counted figure becomes their sum, and the approval sets each batch to what
 * was found.
 */
export function CountBatchRows({
  line,
  colSpan,
  disabled,
  onSave,
}: {
  line: StockCountLineView;
  colSpan: number;
  disabled: boolean;
  onSave: (batches: BatchCountEntry[], noBatch: number) => Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const formatQuantity = useFormatQuantity();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Array<BatchCountEntry & { onHand: number; isNew?: boolean }>>(() =>
    (line.batches ?? []).map((batch) => ({ number: batch.number, expiry: batch.expiry, onHand: batch.onHand, counted: batch.counted ?? 0 })),
  );
  const [noBatch, setNoBatch] = useState(line.noBatchCounted ?? 0);
  const [saving, setSaving] = useState(false);
  const step = line.unit && line.unit.decimals > 0 ? 1 / 10 ** line.unit.decimals : 1;
  const total = rows.reduce((sum, row) => sum + row.counted, 0) + noBatch;

  if (!open) {
    return (
      <tr className="border-b last:border-0">
        <td colSpan={colSpan} className="pb-2 ps-3">
          <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setOpen(true)} data-testid="count-by-batch">
            {line.noBatchCounted !== null && line.noBatchCounted !== undefined
              ? tSafe("inventory.counts.byBatchCounted", "Counted by batch ({count} batches)", { count: (line.batches ?? []).length })
              : tSafe("inventory.counts.byBatch", "Count by batch")}
          </Button>
        </td>
      </tr>
    );
  }

  const save = async () => {
    setSaving(true);
    try {
      await onSave(
        rows.filter((row) => row.number.trim()).map((row) => ({ number: row.number.trim(), expiry: row.expiry || null, counted: row.counted })),
        noBatch,
      );
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <tr className="border-b bg-muted/30 last:border-0">
      <td colSpan={colSpan} className="px-3 py-2">
        <div className="space-y-2" data-testid="count-batch-rows">
          <div className="grid grid-cols-[minmax(8rem,1fr)_8rem_6rem_7rem] items-center gap-2 text-xs text-muted-foreground">
            <span>{tSafe("inventory.batches.number", "Batch number")}</span>
            <span>{tSafe("inventory.batches.expiry", "Expiry date")}</span>
            <span className="text-end">{tSafe("inventory.counts.expected", "Expected")}</span>
            <span className="text-center">{tSafe("inventory.counts.counted", "Counted")}</span>
          </div>
          {rows.map((row, index) => (
            <div key={`${row.number}-${index}`} className="grid grid-cols-[minmax(8rem,1fr)_8rem_6rem_7rem] items-center gap-2">
              {row.isNew ? (
                <Input
                  value={row.number}
                  maxLength={60}
                  className="h-8 font-mono uppercase"
                  aria-label={tSafe("inventory.batches.number", "Batch number")}
                  disabled={disabled || saving}
                  onChange={(event) => setRows((current) => current.map((entry, at) => (at === index ? { ...entry, number: event.target.value } : entry)))}
                />
              ) : (
                <span className="truncate font-mono text-sm">{shownBatchNumber(row.number, row.expiry) || "—"}</span>
              )}
              {row.isNew ? (
                <Input
                  type="date"
                  value={row.expiry ?? ""}
                  className="h-8"
                  aria-label={tSafe("inventory.batches.expiry", "Expiry date")}
                  disabled={disabled || saving}
                  onChange={(event) => setRows((current) => current.map((entry, at) => (at === index ? { ...entry, expiry: event.target.value || null } : entry)))}
                />
              ) : (
                <span className="text-sm text-muted-foreground">{row.expiry ?? "—"}</span>
              )}
              <span className="text-end text-sm tabular-nums">{row.isNew ? "—" : formatQuantity(row.onHand)}</span>
              <NumberInput
                value={row.counted}
                min={0}
                step={step}
                whenEmpty={0}
                className="h-8 w-24 justify-self-center text-center"
                aria-label={tSafe("inventory.counts.countedBatch", "Counted of batch {number}", { number: row.number || "—" })}
                disabled={disabled || saving}
                onValueChange={(next) => setRows((current) => current.map((entry, at) => (at === index ? { ...entry, counted: next ?? 0 } : entry)))}
              />
            </div>
          ))}
          <div className="grid grid-cols-[minmax(8rem,1fr)_8rem_6rem_7rem] items-center gap-2">
            <span className="text-sm">{tSafe("inventory.counts.noBatch", "Without a batch")}</span>
            <span />
            <span />
            <NumberInput
              value={noBatch}
              min={0}
              step={step}
              whenEmpty={0}
              className="h-8 w-24 justify-self-center text-center"
              aria-label={tSafe("inventory.counts.noBatch", "Without a batch")}
              disabled={disabled || saving}
              onValueChange={(next) => setNoBatch(next ?? 0)}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              disabled={disabled || saving}
              onClick={() => setRows((current) => [...current, { number: "", expiry: null, onHand: 0, counted: 0, isNew: true }])}
            >
              <Plus className="me-1 h-3.5 w-3.5" />
              {tSafe("inventory.counts.foundBatch", "A batch not listed")}
            </Button>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">{tSafe("inventory.counts.batchTotal", "Total {count}", { count: formatQuantity(total) })}</span>
              <Button type="button" variant="outline" size="sm" className="h-8" disabled={saving} onClick={() => setOpen(false)}>
                {tSafe("common.cancel", "Cancel")}
              </Button>
              <Button type="button" size="sm" className="h-8" disabled={disabled || saving} onClick={() => void save()} data-testid="count-batch-save">
                {tSafe("common.save", "Save")}
              </Button>
            </div>
          </div>
        </div>
      </td>
    </tr>
  );
}
