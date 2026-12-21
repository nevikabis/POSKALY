"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Send } from "@/components/icons/i/send";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { ActionBar } from "@/components/common/action-bar";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormLayout, FormPair, FormSection, SettingsCard } from "@/components/common/form-layout";
import { ToggleRow } from "@/components/common/toggle-row";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { PurchaseItemPicker, purchaseItemKey } from "@/components/purchasing/purchase-item-picker";
import { SizeRatioDialog } from "@/components/fashion/size-ratio-dialog";
import type { PurchasableItemRow } from "@/lib/purchasing/purchasable-items";
// Posmic CG-37 (D-490): a line ordered in a pack (a carton of 24).
import { LineUnitPicker } from "@/components/pack-units/line-unit-picker";
import { amountInPack, startingPack, switchLinePack, type PackedPurchaseLine } from "@/lib/pack-units/purchase-line-packs";

/**
 * A picked item as an order line (BT port wave 1: shared by the picker and the size-ratio dialog). Posmic CG-37 (D-490): a
 * picked line starts in the pack scanned, else the item's default buying pack; the size ratio's lines in the item's own unit.
 */
function ratioLineOf(item: PurchasableItemRow, quantity: number, inPack = false): Line {
  const pack = inPack ? startingPack(item) : null;
  return {
    key: purchaseItemKey(item),
    productId: item.productId,
    variantId: item.variantId,
    name: item.name,
    sku: item.sku,
    baseUnit: item.unit,
    packs: item.packs ?? [],
    packUnitId: pack?.id ?? null,
    unit: pack ? { symbol: pack.symbol, decimals: pack.decimals } : { symbol: item.unit.symbol, decimals: item.unit.decimals },
    quantity,
    unitCost: amountInPack(item.unitCost ?? 0, null, pack),
    taxGroupId: item.taxGroup?.id ?? null,
    onHand: item.onHand,
  };
}
import { newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { SupplierPicker, type PickedSupplier } from "@/components/purchasing/supplier-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { roundToDecimals } from "@/lib/inventory/stock-edit";
import type { PurchaseOrderView } from "@/lib/purchasing/purchase-orders";
import type { PurchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { purchaseDocumentAmounts } from "@/lib/purchasing/purchase-totals";
import { useCurrency } from "@/providers/currency-provider";

interface Line extends PackedPurchaseLine {
  key: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku?: string;
  unit: { symbol: string; decimals: number };
  quantity: number;
  /** Per the line's unit (a pack's when it is in one). */
  unitCost: number;
  /** null: no tax. */
  taxGroupId: string | null;
  onHand?: number;
}

const today = () => new Date().toISOString().slice(0, 10);
const dayOf = (iso?: string) => (iso ? iso.slice(0, 10) : "");

/**
 * Purchasing → Orders → New (and the edit of a draft): who from, for which
 * branch, what and at what cost. Each line carries the tax group it will be
 * charged (the product's at the branch to start with); the totals are worked
 * out here with the same engine the server uses. Saved as a draft, or sent at
 * once by someone who may approve orders.
 */
export function PurchaseOrderForm({
  options,
  canSend,
  initial,
  defaultSupplier,
  fashionSizing = false,
}: {
  options: PurchasingFormOptions;
  canSend: boolean;
  initial?: PurchaseOrderView;
  defaultSupplier?: PickedSupplier | null;
  /** BT port wave 1 (fashion): buy a style by size ratio. */
  fashionSizing?: boolean;
}) {
  const [byRatio, setByRatio] = useState(false);
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const editing = initial !== undefined;
  const stocking = options.branches.filter((branch) => branch.holdsStock);

  const [supplier, setSupplier] = useState<PickedSupplier | null>(
    initial ? { id: initial.supplier.id, name: initial.supplier.name, paymentTermsDays: 0 } : (defaultSupplier ?? null),
  );
  const [locationId, setLocationId] = useState(initial?.location.id ?? stocking.find((branch) => branch.isDefault)?.id ?? stocking[0]?.id ?? "");
  const [orderDate, setOrderDate] = useState(dayOf(initial?.orderDate) || today());
  const [expectedDate, setExpectedDate] = useState(dayOf(initial?.expectedDate));
  const [pricesIncludeTax, setPricesIncludeTax] = useState(initial?.pricesIncludeTax ?? false);
  const [reference, setReference] = useState(initial?.supplierReference ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [lines, setLines] = useState<Line[]>(
    () =>
      initial?.lines.map((line) => ({
        key: purchaseItemKey(line),
        productId: line.productId,
        variantId: line.variantId,
        name: line.name,
        sku: line.sku,
        // Posmic CG-37 (D-490): a draft's line in a pack reads back in it (its quantity and cost the pack's).
        baseUnit: { name: line.unit.name, symbol: line.unit.symbol, decimals: line.unit.decimals },
        packs: line.pack ? [{ id: line.pack.packUnitId, name: line.pack.name, symbol: line.pack.symbol, decimals: 6, factor: line.pack.factor, defaultBuy: false }] : [],
        packUnitId: line.pack?.packUnitId ?? null,
        unit: line.pack ? { symbol: line.pack.symbol, decimals: 6 } : { symbol: line.unit.symbol, decimals: line.unit.decimals },
        quantity: line.pack ? line.pack.qty : line.quantity,
        unitCost: line.pack ? amountInPack(line.unitCost, null, line.pack) : line.unitCost,
        taxGroupId: line.tax.groupId,
      })) ?? [],
  );
  const [saving, setSaving] = useState<"draft" | "send" | null>(null);
  const [requestKey] = useState(() => newIdempotencyKey("purchase-order"));

  const groups = useMemo(() => new Map(options.taxGroups.map((group) => [group.id, group])), [options.taxGroups]);
  const taken = useMemo(() => new Set(lines.map((line) => line.key)), [lines]);
  const amounts = useMemo(
    () =>
      purchaseDocumentAmounts(
        lines.map((line) => ({ quantity: line.quantity, unitPrice: line.unitCost, group: line.taxGroupId ? (groups.get(line.taxGroupId) ?? null) : null })),
        { inclusive: pricesIncludeTax, rounding: options.rounding, currency: options.currency },
      ),
    [groups, lines, options.currency, options.rounding, pricesIncludeTax],
  );

  const update = (key: string, patch: Partial<Line>) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const submit = async (event: FormEvent | null, send: boolean) => {
    event?.preventDefault();
    if (!supplier) return toast.error(tSafe("purchasing.orders.form.chooseSupplier", "Choose the supplier"));
    if (!locationId) return toast.error(tSafe("purchasing.orders.form.chooseBranch", "Choose the branch the goods are for"));
    const ordered = lines.filter((line) => line.quantity > 0);
    if (ordered.length === 0) return toast.error(tSafe("purchasing.orders.form.addLines", "Add at least one product with a quantity"));
    setSaving(send ? "send" : "draft");
    const body = {
      supplierId: supplier.id,
      locationId,
      orderDate,
      expectedDate: expectedDate || null,
      pricesIncludeTax,
      supplierReference: reference.trim() || undefined,
      note: note.trim() || undefined,
      lines: ordered.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        packUnitId: line.packUnitId,
        quantity: roundToDecimals(line.quantity, line.unit.decimals),
        unitCost: line.unitCost,
        taxGroupId: line.taxGroupId,
      })),
    };
    try {
      const { order } = editing
        ? await apiClient.put<{ order: PurchaseOrderView }>(`/api/purchases/orders/${initial.id}`, body, { headers: { "Idempotency-Key": requestKey } })
        : await apiClient.post<{ order: PurchaseOrderView }>("/api/purchases/orders", { ...body, send }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(
        editing
          ? tSafe("purchasing.orders.form.updated", "Order {number} saved", { number: order.number })
          : send
            ? tSafe("purchasing.orders.form.sent", "Order {number} created and sent", { number: order.number })
            : tSafe("purchasing.orders.form.created", "Order {number} saved as a draft", { number: order.number }),
      );
      router.push(`/purchases/orders/${order.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.orders.form.failed", "The order was not saved")));
      setSaving(null);
    }
  };

  const groupOptions = (
    <>
      <option value="">{tSafe("purchasing.tax.none", "No tax")}</option>
      {options.taxGroups.map((group) => (
        <option key={group.id} value={group.id}>
          {group.name}
        </option>
      ))}
    </>
  );

  return (
    <form onSubmit={(event) => void submit(event, false)} className="space-y-4" data-testid="purchase-order-form">
      <AdminFormStickyHeader
        title={editing ? tSafe("purchasing.orders.form.editTitle", "Edit {number}", { number: initial.number }) : tSafe("purchasing.orders.form.title", "New purchase order")}
      />

      <FormLayout
        side={
          <>
            <SettingsCard title={tSafe("purchasing.form.settings", "Settings")}>
              <ToggleRow
                title={tSafe("purchasing.fields.pricesIncludeTax", "Prices include tax")}
                description={tSafe("purchasing.fields.pricesIncludeTaxHint", "On when the supplier's prices already have the tax inside them.")}
                checked={pricesIncludeTax}
                onCheckedChange={setPricesIncludeTax}
                disabled={saving !== null}
              />
            </SettingsCard>
            {lines.length > 0 ? (
              <Card>
                <CardHeader>
                  <CardTitle>{tSafe("purchasing.form.total", "Total")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <dl className="grid w-full grid-cols-2 gap-x-6 gap-y-1 text-small" data-testid="purchase-order-totals">
                    <dt className="text-ink-2">{tSafe("purchasing.totals.subtotal", "Subtotal")}</dt>
                    <dd className="text-end tabular-nums">{formatPrice(amounts.subtotal)}</dd>
                    <dt className="text-ink-2">{tSafe("purchasing.totals.tax", "Tax")}</dt>
                    <dd className="text-end tabular-nums">{formatPrice(amounts.taxTotal)}</dd>
                    <dt className="font-semibold">{tSafe("purchasing.totals.total", "Total")}</dt>
                    <dd className="text-end font-semibold tabular-nums">{formatPrice(amounts.total)}</dd>
                  </dl>
                </CardContent>
              </Card>
            ) : null}
          </>
        }
        actionBar={
          <ActionBar note={lines.length === 0 ? tSafe("purchasing.orders.form.addProduct", "Add a product to continue") : undefined}>
            <Button type="button" variant="ghost" disabled={saving !== null} onClick={() => router.push(editing ? `/purchases/orders/${initial.id}` : "/purchases/orders")}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant={canSend && !editing ? "secondary" : "primary"} disabled={saving !== null || lines.length === 0} loading={saving === "draft"}>
              {editing ? tSafe("purchasing.orders.form.save", "Save changes") : tSafe("purchasing.orders.form.saveDraft", "Save as draft")}
            </Button>
            {canSend && !editing ? (
              <Button type="button" variant="primary" disabled={saving !== null || lines.length === 0} loading={saving === "send"} onClick={() => void submit(null, true)}>
                <Send className="me-1.5 h-4 w-4" />
                {tSafe("purchasing.orders.form.saveSend", "Save and send")}
              </Button>
            ) : null}
          </ActionBar>
        }
      >
        <FormSection title={tSafe("purchasing.orders.form.orderTitle", "Order")}>
          <div className="space-y-2">
            <Label htmlFor="purchase-supplier" required>{tSafe("purchasing.fields.supplier", "Supplier")}</Label>
            <SupplierPicker value={supplier} onChange={setSupplier} disabled={saving !== null} />
          </div>
          <FormPair>
            <div className="space-y-2">
              <Label htmlFor="purchase-branch">{tSafe("purchasing.fields.branch", "Branch")}</Label>
              <NativeSelect id="purchase-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled={saving !== null}>
                {stocking.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="purchase-reference">{tSafe("purchasing.fields.supplierQuote", "Supplier's quote or reference")}</Label>
              <Input id="purchase-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving !== null} />
            </div>
          </FormPair>
          <FormPair>
            <div className="space-y-2">
              <Label htmlFor="purchase-date">{tSafe("purchasing.fields.orderDate", "Order date")}</Label>
              <DateField id="purchase-date" value={orderDate} onChange={setOrderDate} disabled={saving !== null} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="purchase-expected">{tSafe("purchasing.fields.expectedDate", "Expected by")}</Label>
              <DateField id="purchase-expected" value={expectedDate} disableBefore={orderDate ? dayToLocalDate(orderDate) : undefined} onChange={setExpectedDate} clearable disabled={saving !== null} />
            </div>
          </FormPair>
          <div className="space-y-2">
            <Label htmlFor="purchase-note">{tSafe("purchasing.fields.note", "Note")}</Label>
            <Textarea id="purchase-note" value={note} maxLength={2000} rows={2} onChange={(event) => setNote(event.target.value)} disabled={saving !== null} />
          </div>
        </FormSection>

        <FormSection title={tSafe("purchasing.fields.lines", "Products")} fullWidth>
        <PurchaseItemPicker
          locationId={locationId}
          taken={taken}
          onPick={(item) => setLines((current) => [...current, ratioLineOf(item, 1, true)])}
        />
        {fashionSizing ? (
          <div className="flex justify-end">
            <Button type="button" variant="secondary" size="sm" onClick={() => setByRatio(true)} data-buy-by-ratio="">
              {tSafe("fashion.ratio.open", "Buy by size ratio")}
            </Button>
          </div>
        ) : null}
        {byRatio ? (
          <SizeRatioDialog
            locationId={locationId}
            onClose={() => setByRatio(false)}
            onAdd={(picked) =>
              setLines((current) => {
                const next = [...current];
                for (const { item, quantity } of picked) {
                  const at = next.findIndex((line) => line.key === purchaseItemKey(item));
                  if (at >= 0) next[at] = { ...next[at]!, quantity: next[at]!.quantity + quantity };
                  else next.push(ratioLineOf(item, quantity));
                }
                return next;
              })
            }
          />
        ) : null}
        {lines.length === 0 ? (
          <p className="rounded-control border border-dashed border-border-strong px-3 py-6 text-center text-small text-ink-3">
            {tSafe("purchasing.orders.form.empty", "No products yet. Search for one above.")}
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-control border border-border" data-testid="purchase-order-lines">
            {lines.map((line, index) => (
              <li key={line.key} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(10rem,1fr)_auto_auto_auto_auto] sm:items-end">
                <div className="min-w-0">
                  <p className="break-words text-small font-medium">{line.name}</p>
                  <p className="truncate font-mono text-caption text-ink-3">
                    {line.sku || "—"}
                    {line.onHand !== undefined ? ` · ${tSafe("purchasing.picker.onHand", "{count} {unit} on hand", { count: formatQuantity(line.onHand), unit: line.baseUnit.symbol })}` : ""}
                  </p>
                  <LineUnitPicker
                    className="mt-1 h-8 w-44"
                    baseUnit={line.baseUnit}
                    choices={line.packs}
                    value={line.packUnitId}
                    disabled={saving !== null}
                    onChange={(packUnitId) => setLines((current) => current.map((entry) => (entry.key === line.key ? switchLinePack(entry, packUnitId, "unitCost") : entry)))}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-caption text-ink-3" htmlFor={`po-qty-${index}`}>
                    {tSafe("purchasing.fields.quantity", "Quantity")} ({line.unit.symbol})
                  </Label>
                  <NumberInput
                    id={`po-qty-${index}`}
                    value={line.quantity}
                    min={0}
                    step={line.unit.decimals > 0 ? 1 / 10 ** line.unit.decimals : 1}
                    whenEmpty={0}
                    onValueChange={(next) => update(line.key, { quantity: next ?? 0 })}
                    aria-label={tSafe("purchasing.fields.quantityFor", "Quantity of {name}", { name: line.name })}
                    className="h-9 w-24"
                    disabled={saving !== null}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-caption text-ink-3" htmlFor={`po-cost-${index}`}>
                    {tSafe("purchasing.fields.unitCost", "Unit cost")}
                  </Label>
                  <NumberInput
                    id={`po-cost-${index}`}
                    value={line.unitCost}
                    min={0}
                    step={0.01}
                    whenEmpty={0}
                    onValueChange={(next) => update(line.key, { unitCost: next ?? 0 })}
                    aria-label={tSafe("purchasing.fields.unitCostFor", "Unit cost of {name}", { name: line.name })}
                    className="h-9 w-28"
                    disabled={saving !== null}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-caption text-ink-3" htmlFor={`po-tax-${index}`}>
                    {tSafe("purchasing.fields.tax", "Tax")}
                  </Label>
                  <NativeSelect
                    id={`po-tax-${index}`}
                    value={line.taxGroupId ?? ""}
                    onChange={(event) => update(line.key, { taxGroupId: event.target.value || null })}
                    className="h-9 w-36"
                    disabled={saving !== null}
                  >
                    {groupOptions}
                  </NativeSelect>
                </div>
                <div className="flex items-center justify-between gap-2 sm:justify-end">
                  <span className="text-small font-medium tabular-nums" data-testid="po-line-total">
                    {formatPrice(amounts.lines[index]?.total ?? 0)}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={saving !== null}
                    onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))}
                    aria-label={tSafe("purchasing.fields.removeLine", "Remove {name}", { name: line.name })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        </FormSection>
      </FormLayout>
    </form>
  );
}
