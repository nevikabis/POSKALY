"use client";

import * as React from "react";
import { Lock } from "@/components/icons/i/lock";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { cn } from "@/lib/utils";
import { Button } from "@/components/restaurant/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { CurrencyInput } from "@/components/ui/currency-input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useKitText } from "./kit-text";
import type { PatternState } from "./types";

export interface TierColumn {
  id: string;
  /** "Wholesale". */
  label: string;
  currency: string;
  symbol: string;
  /** Decimals the currency allows; the pattern does not round, it only limits what can be typed. */
  decimals: number;
}

export interface Tier {
  id: string;
  /** A decimal string; compared only to order the tiers. */
  minQty: string;
  /** Decimal strings by column id; null or missing inherits the tier above. */
  prices: Record<string, string | null>;
}

const MAX_TIERS = 10;
const MAX_COLUMNS = 6;
const newId = () => `tier_${Math.random().toString(36).slice(2, 10)}`;

/** K7 TierMatrix: quantity breaks against prices (price lists, wholesale tiers, usage plans, supplier breaks). */
export function TierMatrix({
  columns,
  tiers,
  unit,
  onChange,
  errors = {},
  warnings = {},
  maxTiers = MAX_TIERS,
  onAddColumn,
  readOnly = false,
  state = "ready",
  title,
  description,
  onPasted,
  empty,
}: {
  columns: TierColumn[];
  tiers: Tier[];
  /** "pcs". */
  unit?: string;
  onChange: (tiers: Tier[]) => void;
  /** Keyed `tierId` (quantity) or `tierId:columnId` (price), as the server answers. */
  errors?: Record<string, string>;
  warnings?: Record<string, string>;
  maxTiers?: number;
  /** Shows the Quiet "Add column" when the page can add one (a price list, a currency). */
  onAddColumn?: () => void;
  readOnly?: boolean;
  state?: PatternState;
  title?: string;
  description?: string;
  /** Called after a spreadsheet paste so the page can toast "Pasted 12 prices". */
  onPasted?: (count: number) => void;
  /** Replaces the matrix when `state="forbidden"`. */
  empty?: React.ReactNode;
}) {
  const k = useKitText();
  const [editing, setEditing] = React.useState(columns[0]?.id ?? "");
  const cap = Math.min(maxTiers, MAX_TIERS);

  if (state === "forbidden") return <div data-slot="tier-matrix" data-state="forbidden">{empty}</div>;
  if (state === "loading") {
    return (
      <div data-slot="tier-matrix" data-state="loading" className="space-y-2 rounded-card border border-border bg-card p-4 shadow-card">
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-[52px] w-full" />
        ))}
      </div>
    );
  }

  const update = (id: string, patch: (tier: Tier) => Tier) => onChange(tiers.map((tier) => (tier.id === id ? patch(tier) : tier)));
  const sorted = tiers;

  // Ordering is checked here (quantities only); everything else comes from the server through `errors`.
  const orderError = (tier: Tier, position: number): string | undefined => {
    if (position === 0) return undefined;
    const before = Number(sorted[position - 1]?.minQty);
    return Number(tier.minQty) <= before ? k("tiers.mustBeMore", { qty: sorted[position - 1]?.minQty ?? "" }) : undefined;
  };

  /** The quantity of the nearest tier above that sets a price, for the "Same as 1+" placeholder. */
  const inherited = (position: number, columnId: string): string | null => {
    for (let i = position - 1; i >= 0; i -= 1) {
      if (sorted[i]?.prices[columnId]) return sorted[i]!.minQty;
    }
    return null;
  };

  const pasteInto = (event: React.ClipboardEvent, tierPosition: number, columnPosition: number | "qty") => {
    const text = event.clipboardData.getData("text");
    if (!text.includes("\t") && !text.includes("\n")) return;
    event.preventDefault();
    const rows = text.trim().split(/\r?\n/).map((line) => line.split("\t"));
    const next = tiers.map((tier) => ({ ...tier, prices: { ...tier.prices } }));
    let count = 0;
    rows.forEach((cells, rowOffset) => {
      const position = tierPosition + rowOffset;
      if (position >= cap) return;
      while (next.length <= position) next.push({ id: newId(), minQty: String(Number(next[next.length - 1]?.minQty ?? 0) + 1), prices: {} });
      cells.forEach((cell, cellOffset) => {
        const value = cell.trim().replace(/[^\d.,-]/g, "").replace(/,/g, "");
        if (columnPosition === "qty") {
          if (cellOffset === 0) next[position]!.minQty = value;
          else {
            const column = columns[cellOffset - 1];
            if (column) {
              next[position]!.prices[column.id] = value;
              count += 1;
            }
          }
        } else {
          const column = columns[columnPosition + cellOffset];
          if (column) {
            next[position]!.prices[column.id] = value;
            count += 1;
          }
        }
      });
    });
    onChange(next);
    onPasted?.(count);
  };

  const addTier = () => {
    if (tiers.length >= cap) return;
    const last = tiers[tiers.length - 1];
    onChange([...tiers, { id: newId(), minQty: String(Math.floor(Number(last?.minQty ?? 0)) + 10), prices: {} }]);
  };

  const onlyBase = tiers.length <= 1;

  return (
    <section data-slot="tier-matrix" data-state={state} data-readonly={readOnly || undefined} className="rounded-card border border-border bg-card shadow-card">
      <header className="flex items-start justify-between gap-3 p-4">
        <div>
          <h3 className="text-title-3">{title ?? k("tiers.title")}</h3>
          <p className="text-small text-ink-2">{description ?? k("tiers.description")}</p>
        </div>
        {!readOnly && onAddColumn && columns.length < MAX_COLUMNS ? (
          <Button variant="quiet" size="sm" onClick={onAddColumn}>
            {k("tiers.addColumn")}
          </Button>
        ) : null}
      </header>

      {columns.length > 1 ? (
        <div className="px-4 pb-3 md:hidden">
          <NativeSelect aria-label={k("tiers.editingLabel")} value={editing} onChange={(event) => setEditing(event.target.value)}>
            {columns.map((column) => (
              <option key={column.id} value={column.id}>
                {k("tiers.editing", { column: column.label })}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : null}

      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-subtle">
              <TableHead className="sticky start-0 z-10 w-40 bg-subtle text-caption text-ink-3">{k("tiers.fromQuantity")}</TableHead>
              {columns.map((column) => (
                <TableHead key={column.id} className={cn("text-end text-caption text-ink-3", column.id !== editing && "max-md:hidden")}>
                  {column.label}
                  <span className="ms-1 text-ink-3">{column.currency}</span>
                </TableHead>
              ))}
              {!readOnly ? <TableHead className="w-10" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((tier, position) => {
              const first = position === 0;
              const qtyError = errors[tier.id] ?? orderError(tier, position);
              return (
                <TableRow key={tier.id} data-tier={tier.id} className="h-[52px] align-top">
                  <TableCell className="sticky start-0 z-10 bg-card">
                    {readOnly ? (
                      <span className="tabular-nums">
                        {tier.minQty}+ {unit}
                      </span>
                    ) : (
                      <div>
                        <div className="flex items-center gap-1.5">
                          <Input
                            aria-label={k("tiers.fromQuantity")}
                            aria-invalid={qtyError ? true : undefined}
                            inputMode="decimal"
                            className="w-[120px] tabular-nums"
                            value={tier.minQty}
                            disabled={first}
                            onPaste={(event) => pasteInto(event, position, "qty")}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && event.ctrlKey) {
                                event.preventDefault();
                                addTier();
                              }
                            }}
                            onChange={(event) => update(tier.id, (current) => ({ ...current, minQty: event.target.value }))}
                          />
                          {unit ? <span className="text-small text-ink-3">{unit}</span> : null}
                          {first ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span tabIndex={0} aria-label={k("tiers.firstFixed")}>
                                  <Lock aria-hidden className="size-4 text-ink-3" />
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>{k("tiers.firstFixed")}</TooltipContent>
                            </Tooltip>
                          ) : null}
                        </div>
                        {qtyError ? <p className="mt-1 text-caption text-status-danger-ink">{qtyError}</p> : null}
                      </div>
                    )}
                  </TableCell>
                  {columns.map((column) => {
                    const price = tier.prices[column.id] ?? "";
                    const up = inherited(position, column.id);
                    const error = errors[`${tier.id}:${column.id}`];
                    const warning = warnings[`${tier.id}:${column.id}`];
                    return (
                      <TableCell key={column.id} className={cn("text-end", column.id !== editing && "max-md:hidden")}>
                        {readOnly ? (
                          <span className="tabular-nums">{price || (up ? k("tiers.same", { tier: `${up}+` }) : "")}</span>
                        ) : (
                          <div>
                            <CurrencyInput
                              type="text"
                              inputMode="decimal"
                              aria-label={`${column.label} ${column.currency}`}
                              aria-invalid={error ? true : undefined}
                              currencySymbol={column.symbol}
                              placeholder={up ? k("tiers.same", { tier: `${up}+` }) : ""}
                              className="text-end tabular-nums"
                              value={price}
                              onPaste={(event) => pasteInto(event, position, columns.indexOf(column))}
                              onChange={(event) => update(tier.id, (current) => ({ ...current, prices: { ...current.prices, [column.id]: event.target.value === "" ? null : event.target.value } }))}
                            />
                            {error ? <p className="mt-1 text-caption text-status-danger-ink">{error}</p> : warning ? <p className="mt-1 text-caption text-status-warning-ink">{warning}</p> : null}
                          </div>
                        )}
                      </TableCell>
                    );
                  })}
                  {!readOnly ? (
                    <TableCell>
                      {!first ? (
                        <IconButton label={k("tiers.removeTier")} onClick={() => onChange(tiers.filter((candidate) => candidate.id !== tier.id))}>
                          <X aria-hidden />
                        </IconButton>
                      ) : null}
                    </TableCell>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {onlyBase ? <p className="px-4 pt-3 text-small text-ink-3">{k("tiers.onePrice")}</p> : null}
      {!readOnly ? (
        <footer className="p-2">
          <Button variant="quiet" size="sm" disabled={tiers.length >= cap} onClick={addTier}>
            <Plus aria-hidden /> {k("tiers.addTier")}
          </Button>
        </footer>
      ) : null}
    </section>
  );
}
