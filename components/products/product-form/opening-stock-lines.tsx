"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Loader2 } from "@/components/icons/i/loader-2";
import { PackagePlus } from "@/components/icons/i/package-plus";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import { generateId } from "@/components/products/variants-manager/helpers";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type {
  ProductOpeningContext,
  ProductOpeningLineInput,
  ProductOpeningSlot,
  ProductOpeningStockInput,
  ProductOpeningSummary,
} from "@/lib/inventory/product-opening-input";
import { batchDatesProblem, settleBatchDates, withShelfLifeExpiry } from "@/lib/inventory/batch-number";
import { useCurrency } from "@/providers/currency-provider";
import { cn } from "@/lib/utils";

/**
 * Opening stock on the product screen (lib/inventory/product-opening-input.ts):
 * what is already on the shelves, per branch (and variant), with its cost and
 * the day it is counted as of. A card on a new product, saved with it; a
 * dialog on the edit page for the branches where the item has no stock
 * history yet.
 */

export interface OpeningDraftLine {
  key: string;
  locationId: string;
  /** The variant's client key; "" for a product without variants. */
  variantKey: string;
  qty?: number;
  unitCost?: number;
  batch: string;
  expiry: string;
  /** The day the batch was made (MFG); "" when not known. */
  manufactured: string;
}

export interface OpeningDraft {
  asOf: string;
  lines: OpeningDraftLine[];
}

export interface OpeningVariantOption {
  key: string;
  name: string;
  cost?: number;
}

export interface OpeningErrors {
  /** By line key. */
  lines: Record<string, string>;
  asOf?: string;
  general?: string;
}

export const NO_OPENING_ERRORS: OpeningErrors = { lines: {} };

export function newOpeningLine(locationId: string, variantKey = ""): OpeningDraftLine {
  return { key: generateId(), locationId, variantKey, batch: "", expiry: "", manufactured: "" };
}

export function emptyOpeningDraft(context: ProductOpeningContext): OpeningDraft {
  return { asOf: context.today, lines: [newOpeningLine(context.branches[0]?._id ?? "")] };
}

/** A line someone filled in: it has a quantity. Empty lines are left out. */
const filled = (line: OpeningDraftLine) => line.qty !== undefined && line.qty !== 0;

/**
 * The request body from the draft: the filled lines, and their keys in the
 * order sent (the server names a bad line by its position). Null when nothing
 * is filled; `problems` when a filled line is incomplete.
 */
export function openingPayload(
  draft: OpeningDraft,
  variantRef: (variantKey: string) => Pick<ProductOpeningLineInput, "variantId" | "variantIndex"> | null,
  hasVariants: boolean,
  trackBatches: boolean,
  /** The product's shelf life: a made day alone then gives the expiry. */
  shelfLifeDays?: number | null,
  /** The business's today: a made day may not come after it. */
  today?: string,
): { payload: ProductOpeningStockInput; keys: string[] } | { problems: Record<string, string> } | null {
  const lines = draft.lines.filter(filled);
  if (lines.length === 0) return null;
  const problems: Record<string, string> = {};
  const sent: ProductOpeningLineInput[] = [];
  for (const line of lines) {
    const { expiry, manufactured } = settleBatchDates({ expiry: line.expiry, manufactured: line.manufactured }, shelfLifeDays);
    const datesProblem = trackBatches ? batchDatesProblem({ expiry, manufactured }, today) : null;
    if (!line.locationId) problems[line.key] = "Choose a branch";
    else if ((line.qty ?? 0) < 0) problems[line.key] = "The quantity must be above 0";
    else if (trackBatches && !line.batch.trim() && !expiry) problems[line.key] = "This item is kept by batch: add its batch number or expiry date";
    else if (datesProblem) problems[line.key] = datesProblem;
    const ref = hasVariants ? variantRef(line.variantKey) : {};
    if (hasVariants && !ref) problems[line.key] ??= "Choose a variant";
    sent.push({
      locationId: line.locationId,
      ...(ref ?? {}),
      qty: line.qty ?? 0,
      ...(line.unitCost !== undefined ? { unitCost: line.unitCost } : {}),
      ...(trackBatches
        ? { batch: line.batch.trim(), ...(expiry ? { expiry } : {}), ...(manufactured ? { manufactured } : {}) }
        : {}),
    });
  }
  if (Object.keys(problems).length > 0) return { problems };
  return { payload: { asOf: draft.asOf, lines: sent }, keys: lines.map((line) => line.key) };
}

/** The server's answer, per line: `openingStock.lines.3` (or `lines.3.qty`) names the 4th line sent. */
export function openingErrorsFrom(errors: Record<string, string[]> | undefined, keys: readonly string[]): OpeningErrors | null {
  if (!errors) return null;
  const found: OpeningErrors = { lines: {} };
  let any = false;
  for (const [field, messages] of Object.entries(errors)) {
    // The create route names its fields under `openingStock`; the edit route's own body is the opening.
    const nested = field === "openingStock" || field.startsWith("openingStock.");
    if (!nested && !/^(lines|asOf)(\.|$)/.test(field)) continue;
    const path = nested ? field.slice("openingStock".length).replace(/^\./, "") : field;
    any = true;
    const line = /^lines\.(\d+)/.exec(path);
    if (line) {
      const key = keys[Number(line[1])];
      if (key) found.lines[key] = messages.join(" ");
      else found.general = messages.join(" ");
    } else if (path === "asOf") found.asOf = messages.join(" ");
    else found.general = messages.join(" ");
  }
  return any ? found : null;
}

/** A calendar day as a Date at local midnight, for the date picker's limits. */
function dayToDate(day: string | null | undefined): Date | undefined {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
}

interface OpeningStockLinesProps {
  context: ProductOpeningContext;
  draft: OpeningDraft;
  onChange: (draft: OpeningDraft) => void;
  variants: OpeningVariantOption[];
  trackBatches: boolean;
  /** The product's shelf life in days: a made day fills the expiry. */
  shelfLifeDays?: number;
  decimals: number;
  unitSymbol?: string;
  canViewCost: boolean;
  /** The product's own cost: a line without one is valued at it. */
  defaultCost?: number;
  errors: OpeningErrors;
  disabled?: boolean;
  /** The edit page: only an item with no stock history at a branch may open there. */
  isOpen?: (locationId: string, variantKey: string) => boolean;
}

export function OpeningStockLines({
  context,
  draft,
  onChange,
  variants,
  trackBatches,
  shelfLifeDays,
  decimals,
  unitSymbol,
  canViewCost,
  defaultCost,
  errors,
  disabled,
  isOpen,
}: OpeningStockLinesProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { formatPrice } = useCurrency();
  const formatQuantity = useFormatQuantity();
  const hasVariants = variants.length > 0;
  const variantCost = (key: string) => variants.find((variant) => variant.key === key)?.cost;
  const costOf = (line: OpeningDraftLine) => line.unitCost ?? (hasVariants ? (variantCost(line.variantKey) ?? defaultCost) : defaultCost);

  const update = (key: string, patch: Partial<OpeningDraftLine>) =>
    onChange({ ...draft, lines: draft.lines.map((line) => (line.key === key ? { ...line, ...patch } : line)) });
  const remove = (key: string) => onChange({ ...draft, lines: draft.lines.filter((line) => line.key !== key) });
  const add = () => {
    // The next branch not used yet (for this variant), so a second line is rarely a duplicate.
    const used = new Set(draft.lines.map((line) => `${line.locationId}|${line.variantKey}`));
    const variantKey = hasVariants ? (variants[0]?.key ?? "") : "";
    const pairs = context.branches.flatMap((branch) => (hasVariants ? variants.map((variant) => [branch._id, variant.key]) : [[branch._id, ""]]));
    const next = pairs.find(([locationId, key]) => !used.has(`${locationId}|${key}`) && (!isOpen || isOpen(locationId, key)));
    onChange({ ...draft, lines: [...draft.lines, newOpeningLine(next?.[0] ?? context.branches[0]?._id ?? "", next?.[1] ?? variantKey)] });
  };

  const lines = draft.lines.filter(filled);
  const units = lines.reduce((sum, line) => sum + (line.qty ?? 0), 0);
  const value = lines.reduce((sum, line) => {
    const cost = costOf(line);
    return cost !== undefined ? sum + (line.qty ?? 0) * cost : sum;
  }, 0);
  const unknownCost = lines.filter((line) => costOf(line) === undefined).length;
  const unit = unitSymbol ? ` ${unitSymbol}` : "";
  const step = decimals > 0 ? 1 / 10 ** decimals : 1;
  const branches = isOpen ? context.branches.filter((branch) => (hasVariants ? variants : [{ key: "" }]).some((variant) => isOpen(branch._id, variant.key))) : context.branches;

  return (
    <div className="space-y-3" data-testid="opening-stock-lines">
      {draft.lines.map((line, index) => {
        const error = errors.lines[line.key] ?? (isOpen && line.locationId && filled(line) && !isOpen(line.locationId, line.variantKey)
          ? tSafe("catalog.productForm.opening.hasHistory", "This item already has stock history at this branch: change it with an adjustment or a stock count.")
          : undefined);
        const placeholderCost = hasVariants ? (variantCost(line.variantKey) ?? defaultCost) : defaultCost;
        return (
          <div key={line.key} className={cn("rounded-lg border p-3", error && "border-destructive/60")} data-testid="opening-line">
            <div className={cn("grid grid-cols-2 gap-2", hasVariants ? "sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto]" : "sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_auto]")}>
              <div className="col-span-2 space-y-1 sm:col-span-1">
                <Label htmlFor={`opening-branch-${line.key}`} className="text-xs text-muted-foreground">
                  {tSafe("catalog.productForm.opening.branch", "Branch")}
                </Label>
                <NativeSelect
                  id={`opening-branch-${line.key}`}
                  className="w-full"
                  value={line.locationId}
                  disabled={disabled}
                  onChange={(event) => update(line.key, { locationId: event.target.value })}
                >
                  {branches.map((branch) => (
                    <option key={branch._id} value={branch._id}>
                      {branch.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              {hasVariants ? (
                <div className="col-span-2 space-y-1 sm:col-span-1">
                  <Label htmlFor={`opening-variant-${line.key}`} className="text-xs text-muted-foreground">
                    {tSafe("catalog.productForm.opening.variant", "Variant")}
                  </Label>
                  <NativeSelect
                    id={`opening-variant-${line.key}`}
                    className="w-full"
                    value={line.variantKey}
                    disabled={disabled}
                    onChange={(event) => update(line.key, { variantKey: event.target.value })}
                  >
                    <option value="">{tSafe("catalog.productForm.opening.chooseVariant", "Choose a variant")}</option>
                    {variants
                      .filter((variant) => !isOpen || variant.key === line.variantKey || isOpen(line.locationId, variant.key))
                      .map((variant) => (
                        <option key={variant.key} value={variant.key}>
                          {variant.name}
                        </option>
                      ))}
                  </NativeSelect>
                </div>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor={`opening-qty-${line.key}`} className="text-xs text-muted-foreground">
                  {tSafe("catalog.productForm.opening.qty", "Quantity")}
                  {unit}
                </Label>
                <NumberInput
                  id={`opening-qty-${line.key}`}
                  inputMode={decimals > 0 ? "decimal" : "numeric"}
                  value={line.qty}
                  min={0}
                  step={step}
                  disabled={disabled}
                  onValueChange={(qty) => update(line.key, { qty })}
                  data-testid="opening-qty"
                />
              </div>
              {canViewCost ? (
                <div className="space-y-1">
                  <Label htmlFor={`opening-cost-${line.key}`} className="text-xs text-muted-foreground">
                    {tSafe("catalog.productForm.opening.unitCost", "Cost per unit")}
                  </Label>
                  <NumberInput
                    id={`opening-cost-${line.key}`}
                    inputMode="decimal"
                    value={line.unitCost}
                    min={0}
                    step={0.01}
                    disabled={disabled}
                    placeholder={placeholderCost !== undefined ? String(placeholderCost) : tSafe("catalog.productForm.opening.costUnknown", "Unknown")}
                    onValueChange={(unitCost) => update(line.key, { unitCost })}
                  />
                </div>
              ) : (
                <div className="hidden sm:block" />
              )}
              <div className="col-span-2 flex items-end justify-end sm:col-span-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={disabled || draft.lines.length === 1}
                  onClick={() => remove(line.key)}
                  aria-label={tSafe("catalog.productForm.opening.removeLine", "Remove line {number}", { number: index + 1 })}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
            {trackBatches ? (
              <div className="mt-2 grid grid-cols-2 gap-2 sm:max-w-2xl sm:grid-cols-3">
                <div className="col-span-2 space-y-1 sm:col-span-1">
                  <Label htmlFor={`opening-batch-${line.key}`} className="text-xs text-muted-foreground">
                    {tSafe("catalog.productForm.opening.batch", "Batch number")}
                  </Label>
                  <Input
                    id={`opening-batch-${line.key}`}
                    value={line.batch}
                    maxLength={60}
                    disabled={disabled}
                    onChange={(event) => update(line.key, { batch: event.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`opening-manufactured-${line.key}`} className="text-xs text-muted-foreground">
                    {tSafe("inventory.batches.manufactured", "Manufacture date")}
                  </Label>
                  <DateField
                    id={`opening-manufactured-${line.key}`}
                    value={line.manufactured}
                    onChange={(manufactured) => update(line.key, withShelfLifeExpiry(line, { manufactured }, shelfLifeDays))}
                    disabled={disabled}
                    disableAfter={dayToDate(context.today)}
                    yearPicker
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`opening-expiry-${line.key}`} className="text-xs text-muted-foreground">
                    {tSafe("catalog.productForm.opening.expiry", "Expiry date")}
                  </Label>
                  <DateField id={`opening-expiry-${line.key}`} value={line.expiry} onChange={(expiry) => update(line.key, { expiry })} disabled={disabled} yearPicker />
                </div>
                <p className="col-span-2 text-xs text-muted-foreground sm:col-span-3">
                  {shelfLifeDays
                    ? tSafe("inventory.batches.orExpiryShelfLife", "No number on the pack? The expiry date alone is enough. A manufacture date fills the expiry: {days, plural, one {# day} other {# days}} later.", { days: shelfLifeDays })
                    : tSafe("inventory.batches.orExpiry", "No number on the pack? The expiry date alone is enough.")}
                </p>
              </div>
            ) : null}
            {error ? <p className="mt-2 text-xs text-destructive">{error}</p> : null}
          </div>
        );
      })}

      <Button type="button" variant="outline" size="sm" onClick={add} disabled={disabled}>
        <Plus className="me-1.5 h-4 w-4" />
        {tSafe("catalog.productForm.opening.addLine", "Add a line")}
      </Button>

      <div className="grid gap-3 rounded-lg bg-muted/50 p-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="opening-as-of" className="text-xs text-muted-foreground">
            {tSafe("catalog.productForm.opening.asOf", "Counted as of")}
          </Label>
          <DateField
            id="opening-as-of"
            value={draft.asOf}
            onChange={(asOf) => onChange({ ...draft, asOf })}
            disabled={disabled}
            disableAfter={dayToDate(context.today)}
            disableBefore={context.closedThrough ? dayToDate(context.closedThrough) : undefined}
            invalid={Boolean(errors.asOf)}
            yearPicker
          />
          {errors.asOf ? (
            <p className="text-xs text-destructive">{errors.asOf}</p>
          ) : context.closedThrough ? (
            <p className="text-xs text-muted-foreground">
              {tSafe("catalog.productForm.opening.closedThrough", "The books are closed through {day}: a later day only.", { day: context.closedThrough })}
            </p>
          ) : null}
        </div>
        <div className="space-y-1 sm:text-end" data-testid="opening-total">
          <p className="text-xs text-muted-foreground">{tSafe("catalog.productForm.opening.total", "Total")}</p>
          <p className="font-medium tabular-nums">
            {formatQuantity(Number(units.toFixed(6)))}
            {unit}
            {canViewCost ? ` · ${formatPrice(Math.round(value * 100) / 100)}` : ""}
          </p>
        </div>
      </div>

      {canViewCost && unknownCost > 0 ? (
        <p className="flex items-start gap-2 rounded-md border border-status-warning-line bg-status-warning-soft px-3 py-2 text-sm text-status-warning-ink">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {tSafe(
            "catalog.productForm.opening.unknownCostWarning",
            "{count, plural, one {# line has} other {# lines have}} no cost. Stock without a cost is not valued in the books, and profit on it will read too high.",
            { count: unknownCost },
          )}
        </p>
      ) : null}
      {errors.general ? <p className="text-sm text-destructive">{errors.general}</p> : null}
    </div>
  );
}

/** The card on a new product: saved with it, both or neither. */
export function OpeningStockCard(props: OpeningStockLinesProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <Card className="gap-2" data-testid="opening-stock-card">
      <CardHeader>
        <CardTitle>{tSafe("catalog.productForm.opening.title", "Opening stock")}</CardTitle>
        <CardDescription>
          {tSafe(
            "catalog.productForm.opening.hint",
            "Optional. What is already on your shelves when you start, branch by branch. Goods you buy from now on come in through a purchase.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <OpeningStockLines {...props} />
      </CardContent>
    </Card>
  );
}

interface OpeningStockButtonProps {
  productId: string;
  context: ProductOpeningContext;
  slots: ProductOpeningSlot[];
  variants: Array<{ _id: string; name: string; cost?: number | null }>;
  trackBatches: boolean;
  shelfLifeDays?: number;
  decimals: number;
  unitSymbol?: string;
  canViewCost: boolean;
  defaultCost?: number;
}

/**
 * The edit page: "Add opening stock" for the items with no stock history at
 * a branch yet. Hidden once every item has history everywhere.
 */
export function OpeningStockButtonCard({ productId, context, slots, variants, trackBatches, shelfLifeDays, decimals, unitSymbol, canViewCost, defaultCost }: OpeningStockButtonProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<OpeningDraft>(() => emptyOpeningDraft(context));
  const [errors, setErrors] = useState<OpeningErrors>(NO_OPENING_ERRORS);
  const [requestKey, setRequestKey] = useState(generateId);

  const openSlots = new Set(slots.filter((slot) => slot.open).map((slot) => `${slot.locationId}|${slot.variantId ?? ""}`));
  const isOpen = (locationId: string, variantKey: string) => openSlots.has(`${locationId}|${variantKey}`);
  if (openSlots.size === 0) return null;
  const options = variants.map((variant) => ({ key: variant._id, name: variant.name, cost: variant.cost ?? undefined }));
  const openBranchCount = new Set(slots.filter((slot) => slot.open).map((slot) => slot.locationId)).size;

  const start = () => {
    const first = slots.find((slot) => slot.open)!;
    setDraft({ asOf: context.today, lines: [newOpeningLine(first.locationId, first.variantId ?? "")] });
    setErrors(NO_OPENING_ERRORS);
    setRequestKey(generateId());
    setOpen(true);
  };

  const save = async () => {
    const built = openingPayload(
      draft,
      (key) => (options.some((variant) => variant.key === key) ? { variantId: key } : null),
      options.length > 0,
      trackBatches,
      shelfLifeDays,
      context.today,
    );
    if (!built) {
      setErrors({ lines: {}, general: tSafe("catalog.productForm.opening.nothing", "Enter a quantity on at least one line.") });
      return;
    }
    if ("problems" in built) {
      setErrors({ lines: built.problems });
      return;
    }
    setSaving(true);
    setErrors(NO_OPENING_ERRORS);
    try {
      const { openingStock } = await apiClient.post<{ openingStock: ProductOpeningSummary }>(`/api/products/${productId}/opening-stock`, built.payload, {
        headers: { "Idempotency-Key": requestKey },
      });
      toast.success(tSafe("catalog.productForm.opening.saved", "Opening stock saved: {count, plural, one {# line} other {# lines}}", { count: openingStock.rows }));
      setOpen(false);
      router.refresh();
    } catch (error) {
      const mapped = error instanceof ApiClientError ? openingErrorsFrom(error.errors, built.keys) : null;
      if (mapped) setErrors(mapped);
      toast.error(describeApiError(error, tSafe("catalog.productForm.opening.saveFailed", "The opening stock was not saved")));
      // A changed request is a new one; the same request again keeps its key.
      setRequestKey(generateId());
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="gap-2" data-testid="opening-stock-entry">
      <CardHeader>
        <CardTitle>{tSafe("catalog.productForm.opening.title", "Opening stock")}</CardTitle>
        <CardDescription>
          {tSafe(
            "catalog.productForm.opening.editHint",
            "Stock that was already on the shelves before you started, at a branch where this item has no stock history yet ({count, plural, one {# branch} other {# branches}}).",
            { count: openBranchCount },
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button type="button" variant="outline" size="sm" onClick={start}>
          <PackagePlus className="me-1.5 h-4 w-4" />
          {tSafe("catalog.productForm.opening.add", "Add opening stock")}
        </Button>
      </CardContent>

      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{tSafe("catalog.productForm.opening.add", "Add opening stock")}</DialogTitle>
            <DialogDescription>
              {tSafe(
                "catalog.productForm.opening.dialogHint",
                "Saved once per item and branch, as of the day you choose. A mistake later is corrected with an adjustment.",
              )}
            </DialogDescription>
          </DialogHeader>
          <OpeningStockLines
            context={context}
            draft={draft}
            onChange={setDraft}
            variants={options}
            trackBatches={trackBatches}
            shelfLifeDays={shelfLifeDays}
            decimals={decimals}
            unitSymbol={unitSymbol}
            canViewCost={canViewCost}
            defaultCost={defaultCost}
            errors={errors}
            disabled={saving}
            isOpen={isOpen}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" onClick={() => void save()} disabled={saving}>
              {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("catalog.productForm.opening.save", "Save opening stock")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
