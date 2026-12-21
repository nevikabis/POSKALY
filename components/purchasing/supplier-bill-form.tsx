"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { ActionBar } from "@/components/common/action-bar";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { SupplierPicker, type PickedSupplier } from "@/components/purchasing/supplier-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { roundToDecimals } from "@/lib/inventory/stock-edit";
import { quantizeToCurrency } from "@/lib/intl/money";
import { billDueDate } from "@/lib/purchasing/bill-rules";
import type { BillableReceiptLineRow } from "@/lib/purchasing/goods-receipts";
import type { PurchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { purchaseDocumentAmounts } from "@/lib/purchasing/purchase-totals";
import type { SupplierBillView } from "@/lib/purchasing/supplier-bills";
import { useCurrency } from "@/providers/currency-provider";
// Posmic CG-37 (D-490): a goods line billed in a pack (a carton of 24), matched in the item's own unit.
import { LineUnitPicker } from "@/components/pack-units/line-unit-picker";
import { amountInPack, quantityInPack } from "@/lib/pack-units/purchase-line-packs";

interface GoodsEntry {
  /** In the line's unit (a pack's when `packUnitId`). */
  quantity: number;
  unitPrice: number;
  taxGroupId: string | null;
  /** Posmic CG-37 (D-490): the pack the line is billed in; null or absent: the item's own unit. */
  packUnitId?: string | null;
}

/** Posmic CG-37 (D-490): an entry's pack, and its quantity in the item's own unit. */
const entryPack = (row: BillableReceiptLineRow, entry: GoodsEntry | undefined) => (entry?.packUnitId ? (row.packs?.find((pack) => pack.id === entry.packUnitId) ?? null) : null);
const entryBaseQuantity = (row: BillableReceiptLineRow, entry: GoodsEntry | undefined) => {
  const pack = entryPack(row, entry);
  return Math.round((entry?.quantity ?? 0) * (pack ? pack.factor : 1) * 1e6) / 1e6;
};

interface ChargeLine {
  key: string;
  description: string;
  quantity: number;
  unitPrice: number;
  taxGroupId: string | null;
}

const day = (value: Date) => value.toISOString().slice(0, 10);

/**
 * Purchasing → Bills → New: the supplier's invoice. Goods come from what
 * arrived and is not billed yet (never more); the price is the invoice's, and
 * where it differs from what the goods came in at the difference shows as a
 * price variance. Charges (freight, a service, a fee) have no goods behind
 * them; a bill of charges only is a direct bill.
 */
export function SupplierBillForm({
  options,
  defaultSupplier,
  defaultLocationId,
  preselectReceiptId,
}: {
  options: PurchasingFormOptions;
  defaultSupplier?: PickedSupplier | null;
  defaultLocationId?: string;
  /** Bill everything still billable on this receipt to start with. */
  preselectReceiptId?: string;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();

  const [supplier, setSupplier] = useState<PickedSupplier | null>(defaultSupplier ?? null);
  const [locationId, setLocationId] = useState(
    (defaultLocationId && options.branches.some((branch) => branch.id === defaultLocationId) ? defaultLocationId : undefined) ??
      options.branches.find((branch) => branch.isDefault)?.id ??
      options.branches[0]?.id ??
      "",
  );
  const [billDate, setBillDate] = useState(day(new Date()));
  const [dueDate, setDueDate] = useState("");
  const [dueEdited, setDueEdited] = useState(false);
  const [reference, setReference] = useState("");
  const [pricesIncludeTax, setPricesIncludeTax] = useState(false);
  // G17: optional — the supplier charged no tax and the business accounts for it; starts as the supplier's own setting.
  const [reverseCharge, setReverseCharge] = useState(false);
  useEffect(() => {
    setReverseCharge(supplier?.reverseCharge === true);
  }, [supplier]);
  const [note, setNote] = useState("");
  const [billable, setBillable] = useState<BillableReceiptLineRow[]>([]);
  const [loadingGoods, setLoadingGoods] = useState(false);
  const [goods, setGoods] = useState<Record<string, GoodsEntry>>({});
  const [charges, setCharges] = useState<ChargeLine[]>([]);
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(() => newIdempotencyKey("supplier-bill"));

  // The due date follows the bill date and the supplier's terms until someone types one.
  useEffect(() => {
    if (dueEdited || !billDate) return;
    setDueDate(day(billDueDate(new Date(`${billDate}T00:00:00Z`), supplier?.paymentTermsDays ?? 0)));
  }, [billDate, dueEdited, supplier]);

  // What this supplier can still bill at this branch.
  useEffect(() => {
    setGoods({});
    if (!supplier || !locationId) {
      setBillable([]);
      return;
    }
    let live = true;
    setLoadingGoods(true);
    apiClient
      .get<{ lines: BillableReceiptLineRow[] }>("/api/purchases/receipts/billable", { query: { supplierId: supplier.id, locationId } })
      .then((data) => {
        if (!live) return;
        setBillable(data.lines);
        if (preselectReceiptId) {
          setGoods(
            Object.fromEntries(
              data.lines
                .filter((row) => row.goodsReceiptId === preselectReceiptId)
                .map((row) => [row.lineId, { quantity: row.billableQuantity, unitPrice: row.unitCost, taxGroupId: row.taxGroupId }]),
            ),
          );
        }
      })
      .catch(() => live && setBillable([]))
      .finally(() => live && setLoadingGoods(false));
    return () => {
      live = false;
    };
  }, [supplier, locationId, preselectReceiptId]);

  const groups = useMemo(() => new Map(options.taxGroups.map((group) => [group.id, group])), [options.taxGroups]);
  const chosen = billable.filter((row) => (goods[row.lineId]?.quantity ?? 0) > 0);
  const priced = useMemo(() => {
    const rows = [
      ...chosen.map((row) => ({ quantity: goods[row.lineId]!.quantity, unitPrice: goods[row.lineId]!.unitPrice, taxGroupId: goods[row.lineId]!.taxGroupId })),
      ...charges.map((line) => ({ quantity: line.quantity, unitPrice: line.unitPrice, taxGroupId: line.taxGroupId })),
    ];
    return purchaseDocumentAmounts(
      rows.map((row) => ({ quantity: row.quantity, unitPrice: row.unitPrice, group: row.taxGroupId ? (groups.get(row.taxGroupId) ?? null) : null })),
      { inclusive: pricesIncludeTax && !reverseCharge, rounding: options.rounding, currency: options.currency },
    );
  }, [charges, chosen, goods, groups, options.currency, options.rounding, pricesIncludeTax, reverseCharge]);
  const variance = quantizeToCurrency(
    chosen.reduce((sum, row, index) => sum + (priced.lines[index]?.taxable ?? 0) - entryBaseQuantity(row, goods[row.lineId]) * row.unitCost, 0),
    options.currency,
  );
  const over = billable.some((row) => entryBaseQuantity(row, goods[row.lineId]) > row.billableQuantity + 1e-9);

  const setGood = (row: BillableReceiptLineRow, patch: Partial<GoodsEntry>) =>
    setGoods((current) => ({
      ...current,
      [row.lineId]: { ...(current[row.lineId] ?? { quantity: 0, unitPrice: row.unitCost, taxGroupId: row.taxGroupId }), ...patch },
    }));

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

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!supplier) return toast.error(tSafe("purchasing.orders.form.chooseSupplier", "Choose the supplier"));
    const charged = charges.filter((line) => line.description.trim() && line.quantity > 0);
    if (chosen.length === 0 && charged.length === 0) return toast.error(tSafe("purchasing.bills.form.nothing", "Bill some goods or add a charge"));
    setSaving(true);
    try {
      const { bill } = await apiClient.post<{ bill: SupplierBillView }>(
        "/api/purchases/bills",
        {
          supplierId: supplier.id,
          locationId,
          billDate,
          dueDate: dueDate || undefined,
          supplierReference: reference.trim() || undefined,
          pricesIncludeTax: reverseCharge ? false : pricesIncludeTax,
          reverseCharge,
          note: note.trim() || undefined,
          lines: [
            ...chosen.map((row) => ({
              kind: "goods" as const,
              goodsReceiptLineId: row.lineId,
              ...(entryPack(row, goods[row.lineId]) ? { packUnitId: entryPack(row, goods[row.lineId])!.id } : {}),
              quantity: roundToDecimals(goods[row.lineId]!.quantity, entryPack(row, goods[row.lineId])?.decimals ?? row.unit.decimals),
              unitPrice: goods[row.lineId]!.unitPrice,
              taxGroupId: goods[row.lineId]!.taxGroupId,
            })),
            ...charged.map((line) => ({ kind: "charge" as const, description: line.description.trim(), quantity: line.quantity, unitPrice: line.unitPrice, taxGroupId: line.taxGroupId })),
          ],
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("purchasing.bills.form.created", "Bill {number} recorded", { number: bill.number }));
      router.push(`/purchases/bills/${bill.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.bills.form.failed", "The bill was not recorded")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4" data-testid="supplier-bill-form">
      <AdminFormStickyHeader
        title={tSafe("purchasing.bills.form.title", "Record a supplier bill")}
      />

      <FormLayout
        actionBar={
          <ActionBar>
            <Button type="button" variant="ghost" disabled={saving} onClick={() => router.push("/purchases/bills")}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={saving || over || (chosen.length === 0 && charges.length === 0)} loading={saving}>
              {tSafe("purchasing.bills.form.submit", "Record bill")}
            </Button>
          </ActionBar>
        }
      >
        <FormSection title={tSafe("purchasing.bills.form.billTitle", "Bill")} fullWidth>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="purchase-supplier">{tSafe("purchasing.fields.supplier", "Supplier")}</Label>
              <SupplierPicker value={supplier} onChange={setSupplier} disabled={saving} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="bill-branch">{tSafe("purchasing.fields.branch", "Branch")}</Label>
              <NativeSelect id="bill-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled={saving}>
                {options.branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="bill-reference">{tSafe("purchasing.fields.invoiceNumber", "Supplier's invoice number")}</Label>
              <Input id="bill-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="bill-date">{tSafe("purchasing.fields.billDate", "Bill date")}</Label>
              <DateField id="bill-date" value={billDate} disableAfter={dayToLocalDate(options.today)} onChange={setBillDate} disabled={saving} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="bill-due">{tSafe("purchasing.fields.dueDate", "Due date")}</Label>
              <DateField
                id="bill-due"
                value={dueDate}
                disableBefore={billDate ? dayToLocalDate(billDate) : undefined}
                onChange={(next) => {
                  setDueDate(next);
                  setDueEdited(true);
                }}
                clearable
                disabled={saving}
              />
            </div>
            <label className="flex items-center justify-between gap-3 rounded-control border border-border px-3 py-2 sm:col-span-2">
              <span className="text-sm">
                <span className="block font-medium">{tSafe("purchasing.fields.pricesIncludeTax", "Prices include tax")}</span>
                <span className="block text-xs text-muted-foreground">
                  {tSafe("purchasing.fields.pricesIncludeTaxHint", "On when the supplier's prices already have the tax inside them.")}
                </span>
              </span>
              <Switch
                checked={pricesIncludeTax && !reverseCharge}
                onCheckedChange={setPricesIncludeTax}
                disabled={saving || reverseCharge}
                aria-label={tSafe("purchasing.fields.pricesIncludeTax", "Prices include tax")}
              />
            </label>
            <label className="flex items-center justify-between gap-3 rounded-control border border-border px-3 py-2 sm:col-span-2">
              <span className="text-sm">
                <span className="block font-medium">{tSafe("purchasing.fields.reverseCharge", "Reverse charge")}</span>
                <span className="block text-xs text-muted-foreground">
                  {tSafe(
                    "purchasing.fields.reverseChargeHint",
                    "The supplier charged no tax and you account for it (services from abroad): the tax is your output and input tax at once, and the supplier is owed the price alone.",
                  )}
                </span>
              </span>
              <Switch checked={reverseCharge} onCheckedChange={setReverseCharge} disabled={saving} aria-label={tSafe("purchasing.fields.reverseCharge", "Reverse charge")} />
            </label>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="bill-note">{tSafe("purchasing.fields.note", "Note")}</Label>
              <Textarea id="bill-note" rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} />
            </div>
          </div>
        </FormSection>

        <FormSection title={tSafe("purchasing.bills.form.goodsTitle", "Goods received")} fullWidth description={<>{tSafe("purchasing.bills.form.goodsHint", "What arrived from this supplier at this branch and is not billed yet. Enter how much this invoice bills and at what price.")}</>}>
          <div>
            {!supplier ? (
              <p className="text-sm text-muted-foreground">{tSafe("purchasing.bills.form.pickSupplier", "Choose the supplier to see what can be billed.")}</p>
            ) : loadingGoods ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("purchasing.picker.searching", "Searching…")}
              </p>
            ) : billable.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="bill-no-goods">
                {tSafe("purchasing.bills.form.noGoods", "Nothing from this supplier is waiting to be billed here. A bill of charges only is a direct bill.")}
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-control border border-border" data-testid="bill-goods">
                <li className="flex justify-end px-3 py-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={saving}
                    onClick={() => billable.forEach((row) => setGood(row, { quantity: row.billableQuantity }))}
                  >
                    {tSafe("purchasing.bills.form.billEverything", "Bill everything still to bill")}
                  </Button>
                </li>
                {billable.map((row) => {
                  const entry = goods[row.lineId];
                  const index = chosen.findIndex((candidate) => candidate.lineId === row.lineId);
                const lineVariance = index >= 0 ? quantizeToCurrency((priced.lines[index]?.taxable ?? 0) - entryBaseQuantity(row, entry) * row.unitCost, options.currency) : 0;
                // Posmic CG-37 (D-490): what is left to bill and its cost, in the line's unit.
                const pack = entryPack(row, entry);
                  return (
                    <li key={row.lineId} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(10rem,1fr)_auto_auto_auto] sm:items-end">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium">{row.name}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          <span className="font-mono">{row.goodsReceiptNumber}</span>
                          {row.purchaseOrderNumber ? ` · ${row.purchaseOrderNumber}` : ""} ·{" "}
                          {tSafe("purchasing.bills.form.billable", "{count} {unit} to bill at {cost}", {
                            count: formatQuantity(quantityInPack(row.billableQuantity, pack)),
                            unit: pack?.symbol ?? row.unit.symbol,
                            cost: formatPrice(amountInPack(row.unitCost, null, pack)),
                          })}
                        </p>
                        {row.packs?.length ? (
                          <LineUnitPicker
                            className="mt-1 h-8 w-44"
                            baseUnit={row.unit}
                            choices={row.packs}
                            value={entry?.packUnitId ?? null}
                            disabled={saving}
                            onChange={(packUnitId) => {
                              const to = packUnitId ? (row.packs?.find((choice) => choice.id === packUnitId) ?? null) : null;
                              setGood(row, { packUnitId, unitPrice: amountInPack(entry?.unitPrice ?? row.unitCost, pack, to) });
                            }}
                          />
                        ) : null}
                        {index >= 0 && lineVariance !== 0 ? (
                          <p className="text-xs text-status-warning-ink">
                            {tSafe("purchasing.bills.form.variance", "Price variance {amount}", { amount: formatPrice(lineVariance) })}
                          </p>
                        ) : null}
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs text-muted-foreground" htmlFor={`bill-qty-${row.lineId}`}>
                          {tSafe("purchasing.fields.quantity", "Quantity")}
                        </Label>
                        <NumberInput
                          id={`bill-qty-${row.lineId}`}
                          value={entry?.quantity ?? 0}
                          min={0}
                          step={(pack?.decimals ?? row.unit.decimals) > 0 ? 1 / 10 ** (pack?.decimals ?? row.unit.decimals) : 1}
                          whenEmpty={0}
                          onValueChange={(next) => setGood(row, { quantity: next ?? 0 })}
                          aria-label={tSafe("purchasing.fields.quantityFor", "Quantity of {name}", { name: row.name })}
                          className={`h-9 w-24 ${entryBaseQuantity(row, entry) > row.billableQuantity + 1e-9 ? "border-status-danger" : ""}`}
                          disabled={saving}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs text-muted-foreground" htmlFor={`bill-price-${row.lineId}`}>
                          {tSafe("purchasing.fields.unitPrice", "Invoice price")}
                        </Label>
                        <NumberInput
                          id={`bill-price-${row.lineId}`}
                        value={entry?.unitPrice ?? amountInPack(row.unitCost, null, pack)}
                          min={0}
                          step={0.01}
                          whenEmpty={0}
                          onValueChange={(next) => setGood(row, { unitPrice: next ?? 0 })}
                          aria-label={tSafe("purchasing.fields.unitPriceFor", "Invoice price of {name}", { name: row.name })}
                          className="h-9 w-28"
                          disabled={saving}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs text-muted-foreground" htmlFor={`bill-tax-${row.lineId}`}>
                          {tSafe("purchasing.fields.tax", "Tax")}
                        </Label>
                        <NativeSelect
                          id={`bill-tax-${row.lineId}`}
                          value={(entry ? entry.taxGroupId : row.taxGroupId) ?? ""}
                          onChange={(event) => setGood(row, { taxGroupId: event.target.value || null })}
                          className="h-9 w-36"
                          disabled={saving}
                        >
                          {groupOptions}
                        </NativeSelect>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {over ? <p className="mt-2 text-sm text-status-danger-ink">{tSafe("purchasing.bills.form.over", "A line cannot bill more than arrived and is not billed yet.")}</p> : null}
          </div>
        </FormSection>

        <FormSection title={tSafe("purchasing.bills.form.chargesTitle", "Charges")} fullWidth description={<>{tSafe("purchasing.bills.form.chargesHint", "Freight, a service, a fee: anything on the invoice with no goods behind it.")}</>}>
          <div className="space-y-3">
            {charges.map((line, index) => (
              <div key={line.key} className="grid gap-2 rounded-control border border-border px-3 py-3 sm:grid-cols-[minmax(10rem,1fr)_auto_auto_auto_auto] sm:items-end">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground" htmlFor={`charge-desc-${index}`}>
                    {tSafe("purchasing.fields.description", "What for")}
                  </Label>
                  <Input
                    id={`charge-desc-${index}`}
                    value={line.description}
                    maxLength={300}
                    onChange={(event) => setCharges((current) => current.map((entry) => (entry.key === line.key ? { ...entry, description: event.target.value } : entry)))}
                    disabled={saving}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground" htmlFor={`charge-qty-${index}`}>
                    {tSafe("purchasing.fields.quantity", "Quantity")}
                  </Label>
                  <NumberInput
                    id={`charge-qty-${index}`}
                    value={line.quantity}
                    min={0}
                    whenEmpty={0}
                    onValueChange={(next) => setCharges((current) => current.map((entry) => (entry.key === line.key ? { ...entry, quantity: next ?? 0 } : entry)))}
                    className="h-9 w-20"
                    disabled={saving}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground" htmlFor={`charge-price-${index}`}>
                    {tSafe("purchasing.fields.unitPrice", "Invoice price")}
                  </Label>
                  <NumberInput
                    id={`charge-price-${index}`}
                    value={line.unitPrice}
                    min={0}
                    step={0.01}
                    whenEmpty={0}
                    onValueChange={(next) => setCharges((current) => current.map((entry) => (entry.key === line.key ? { ...entry, unitPrice: next ?? 0 } : entry)))}
                    className="h-9 w-28"
                    disabled={saving}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground" htmlFor={`charge-tax-${index}`}>
                    {tSafe("purchasing.fields.tax", "Tax")}
                  </Label>
                  <NativeSelect
                    id={`charge-tax-${index}`}
                    value={line.taxGroupId ?? ""}
                    onChange={(event) => setCharges((current) => current.map((entry) => (entry.key === line.key ? { ...entry, taxGroupId: event.target.value || null } : entry)))}
                    className="h-9 w-36"
                    disabled={saving}
                  >
                    {groupOptions}
                  </NativeSelect>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={saving}
                  onClick={() => setCharges((current) => current.filter((entry) => entry.key !== line.key))}
                  aria-label={tSafe("purchasing.bills.form.removeCharge", "Remove this charge")}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => setCharges((current) => [...current, { key: crypto.randomUUID(), description: "", quantity: 1, unitPrice: 0, taxGroupId: null }])}
            >
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("purchasing.bills.form.addCharge", "Add a charge")}
            </Button>

            <dl className="ms-auto grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 pt-2 text-sm" data-testid="bill-totals">
              <dt className="text-muted-foreground">{tSafe("purchasing.totals.subtotal", "Subtotal")}</dt>
              <dd className="text-end tabular-nums">{formatPrice(priced.subtotal)}</dd>
              <dt className="text-muted-foreground">{tSafe("purchasing.totals.tax", "Tax")}</dt>
              <dd className="text-end tabular-nums">{formatPrice(priced.taxTotal)}</dd>
              <dt className="font-medium">{tSafe("purchasing.totals.total", "Total")}</dt>
              <dd className="text-end font-medium tabular-nums">{formatPrice(reverseCharge ? priced.subtotal : priced.total)}</dd>
              {variance !== 0 ? (
                <>
                  <dt className="text-muted-foreground">{tSafe("purchasing.totals.variance", "Price variance")}</dt>
                  <dd className="text-end tabular-nums text-status-warning-ink">{formatPrice(variance)}</dd>
                </>
              ) : null}
            </dl>
          </div>
        </FormSection>
      </FormLayout>
    </form>
  );
}
