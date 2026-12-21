"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { ActionBar } from "@/components/common/action-bar";
import { FormLayout, FormPair, FormSection, SettingsCard } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { ToggleRow } from "@/components/common/toggle-row";
import { Button, PlainButton } from "@/components/restaurant/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { askCreditOverride, creditHoldOf, CreditOverrideHost } from "@/components/wholesale/credit/credit-override-dialog";
import { QuantityStepper } from "@/components/patterns/quantity-stepper";
import { money, newRequestKey, num, qtyText, so, query, type OrderDetail } from "./so-api";
import { useSoText } from "./so-text";

interface FormOptions {
  currency: string;
  branches: Array<{ id: string; name: string }>;
  places: Array<{ id: string; name: string; kind: string; parentName: string | null }>;
  reps: Array<{ id: string; name: string }>;
}
interface CustomerOption {
  id: string;
  name: string;
  company: string | null;
  phone: string | null;
  accountRepId: string | null;
  creditLimit: string;
  balanceDue: string;
}
interface ProductOption {
  id: string;
  name: string;
  sku: string | null;
  price: string;
  variants: Array<{ id: string; name: string }>;
  /** BT Wholesale QA (D-804): the packs it is sold in. */
  packs?: Array<{ id: string; name: string; symbol: string; factor: number }>;
}
interface FormLine {
  key: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  qty: number;
  /** A typed price over the list's; "" keeps the server's. */
  price: string;
  /** BT Wholesale QA (D-804): ordered in this pack ("" the item's own unit); its packs to choose from. */
  packUnitId?: string;
  packs?: Array<{ id: string; name: string; symbol: string; factor: number }>;
}
interface Preview {
  currency: string;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
  overCreditBy: string;
  lines: Array<{ unitPrice: string; amount: string; taxAmount: string; priceSource: string; stock: { tracked: boolean; available: string; willHold: string; backordered: string } }>;
}

let counter = 0;
const lineKey = () => `l${(counter += 1)}`;

/**
 * CG3 W3-T9 (COM-SO2, A3): take an order at the customer's prices, see stock now, promise a date. Main column 760:
 * customer, lines, notes; side column 320: summary (the server's totals), fulfilment, sales. Nothing is held or moved
 * until the order is confirmed.
 */
export function OrderForm({ initial, canConfirm }: { initial?: OrderDetail; canConfirm: boolean }) {
  const st = useSoText();
  const locale = useLocale();
  const router = useRouter();
  const requestKey = useRef(newRequestKey());
  const [options, setOptions] = useState<FormOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [locationId, setLocationId] = useState(initial?.locationId ?? "");
  const [shipFrom, setShipFrom] = useState(initial?.shipFromLocationId ?? "");
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(initial ? { id: initial.customerId, name: initial.customerName } : null);
  const [customerPo, setCustomerPo] = useState(initial?.customerPo ?? "");
  const [address, setAddress] = useState(initial?.deliveryAddress ?? "");
  const [promisedOn, setPromisedOn] = useState(initial?.promisedOn ?? "");
  const [invoiceMode, setInvoiceMode] = useState<"per_delivery" | "at_end">(initial?.invoiceMode ?? "per_delivery");
  const [reserve, setReserve] = useState(initial?.reserveStock ?? true);
  const [repId, setRepId] = useState(initial?.accountRepId ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [internalNote, setInternalNote] = useState(initial?.internalNote ?? "");
  const [lines, setLines] = useState<FormLine[]>(() => (initial?.lines ?? []).map((line) => ({ key: lineKey(), productId: line.productId, variantId: line.variantId, name: line.name, sku: line.sku, qty: num(line.ordered), price: "" })));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pricing, setPricing] = useState(false);
  const [saving, setSaving] = useState<"draft" | "confirm" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    so<FormOptions>("/api/v1/sales-orders-form")
      .then((data) => {
        setOptions(data);
        setLocationId((current) => current || data.branches[0]?.id || "");
      })
      .catch((failure) => setLoadError(describeApiError(failure, st("common.loadFailed", "This did not load."))));
  }, [st]);

  // The server prices the lines (price lists, tax, offers); the page only shows what it answers.
  const priced = useMemo(() => JSON.stringify(lines.map((line) => [line.productId, line.variantId, line.qty, line.price, line.packUnitId ?? ""])), [lines]);
  useEffect(() => {
    if (!customer || !locationId || lines.length === 0) {
      setPreview(null);
      return;
    }
    let live = true;
    setPricing(true);
    const timer = setTimeout(() => {
      so<Preview>("/api/v1/sales-orders-form/preview", {
        method: "POST",
        body: { locationId, shipFromLocationId: shipFrom || null, customerId: customer.id, lines: lines.map(lineBody) },
      })
        .then((data) => live && setPreview(data))
        .catch((failure) => live && (setPreview(null), setError(describeApiError(failure, ""))))
        .finally(() => live && setPricing(false));
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id, locationId, shipFrom, priced]);

  const currency = preview?.currency ?? initial?.currency ?? options?.currency ?? "USD";
  const body = () => ({
    locationId,
    shipFromLocationId: shipFrom || null,
    customerId: customer!.id,
    contactId: initial?.contactId ?? null,
    customerPo: customerPo.trim() || null,
    deliveryAddress: address.trim() || null,
    promisedOn: promisedOn || null,
    invoiceMode,
    reserveStock: reserve,
    accountRepId: repId || null,
    note: note.trim() || null,
    internalNote: internalNote.trim() || null,
    lines: lines.map(lineBody),
    ...(initial ? { version: initial.version } : { requestKey: requestKey.current }),
  });

  // BT Wholesale (D-791): a held customer's confirm (409 `details.creditHold`): a reason lifts it, only /confirm again.
  async function confirmLiftingHold(id: string) {
    let body: Record<string, unknown> = {};
    for (let tries = 0; ; tries += 1) {
      try {
        return await so(`/api/v1/sales-orders/${id}/confirm`, { method: "POST", body });
      } catch (failure) {
        const hold = tries < 3 ? creditHoldOf(failure) : null;
        const reason = hold ? await askCreditOverride(hold) : null;
        if (!reason) throw failure;
        body = { creditOverride: { reason } };
      }
    }
  }

  async function save(confirm: boolean) {
    setError(null);
    if (!customer) return setError(st("form.customerRequired", "Choose a customer."));
    if (!locationId) return setError(st("form.branchRequired", "Choose a branch."));
    if (lines.length === 0) return setError(st("form.linesRequired", "Add at least one item."));
    setSaving(confirm ? "confirm" : "draft");
    try {
      const saved = initial
        ? await so<{ id: string }>(`/api/v1/sales-orders/${initial.id}`, { method: "PUT", body: body() })
        : await so<{ id: string }>("/api/v1/sales-orders", { method: "POST", body: body() });
      if (confirm) {
        await confirmLiftingHold(saved.id);
        toast.success(st("form.confirmed", "Order confirmed"));
      } else {
        toast.success(st("form.saved", "Draft saved"));
      }
      router.push(`/sales/orders/${saved.id}`);
    } catch (failure) {
      setError(describeApiError(failure, st("form.saveFailed", "The order was not saved. Your changes are still here.")));
      setSaving(null);
    }
  }

  const overCredit = preview ? num(preview.overCreditBy) : 0;
  // A create page keeps its bar and says what is missing until the order can be saved (B3).
  const missing = !customer ? st("form.customerRequired", "Choose a customer.") : !locationId ? st("form.branchRequired", "Choose a branch.") : lines.length === 0 ? st("form.linesRequired", "Add at least one item.") : null;

  const side = (
    <>
      <SettingsCard title={st("form.fulfilment", "Fulfilment")}>
        <div className="flex flex-col gap-1.5 py-3 first:pt-0">
          <Label htmlFor="so-ship">{st("form.shipFrom", "Ship from")}</Label>
          <NativeSelect id="so-ship" value={shipFrom} onChange={(event) => setShipFrom(event.target.value)}>
            <option value="">{st("form.sameAsBranch", "The order's branch")}</option>
            {(options?.places ?? []).map((place) => (
              <option key={place.id} value={place.id}>
                {place.parentName ? `${place.parentName} · ${place.name}` : place.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <fieldset className="flex flex-col gap-1.5 py-3">
          <legend className="text-small font-medium text-ink">{st("form.invoice", "Invoice")}</legend>
          <div role="radiogroup" className="grid grid-cols-2 gap-1 rounded-control border border-border p-1">
            {(["per_delivery", "at_end"] as const).map((mode) => (
              <PlainButton key={mode} type="button" role="radio" aria-checked={invoiceMode === mode} onClick={() => setInvoiceMode(mode)} className={`rounded-sm px-2 py-1.5 text-small font-medium ${invoiceMode === mode ? "bg-action-soft text-action-ink" : "text-ink-2 hover:bg-muted"}`}>
                {mode === "per_delivery" ? st("form.perDelivery", "Per delivery") : st("form.atEnd", "At the end")}
              </PlainButton>
            ))}
          </div>
        </fieldset>
        <ToggleRow id="so-reserve" title={st("form.reserveStock", "Reserve stock")} description={st("form.reserveHelp", "Holds stock for this order once confirmed")} checked={reserve} onCheckedChange={setReserve} />
        <div className="flex flex-col gap-1.5 py-3">
          <Label htmlFor="so-rep">{st("form.accountRep", "Account rep")}</Label>
          <NativeSelect id="so-rep" value={repId} onChange={(event) => setRepId(event.target.value)}>
            <option value="">{st("form.noRep", "No rep")}</option>
            {(options?.reps ?? []).map((rep) => (
              <option key={rep.id} value={rep.id}>
                {rep.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1.5 py-3 last:pb-0">
          <Label htmlFor="so-branch">{st("form.branch", "Branch")}</Label>
          <NativeSelect id="so-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled={Boolean(initial)}>
            {(options?.branches ?? []).map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      </SettingsCard>

      <Card aria-busy={pricing} className="gap-3">
        <CardHeader>
          <CardTitle>{st("form.summary", "Summary")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {pricing ? <p className="text-caption text-ink-3">{st("form.updating", "Updating…")}</p> : null}
          <dl className="flex flex-col gap-1.5 text-body">
            <Row label={st("form.subtotal", "Subtotal")} value={preview ? money(preview.subtotal, currency, locale) : "—"} />
            <Row label={st("form.discount", "Discount")} value={preview ? money(preview.discountTotal, currency, locale) : "—"} />
            <Row label={st("form.tax", "Tax")} value={preview ? money(preview.taxTotal, currency, locale) : "—"} />
            <div className="mt-1 flex items-baseline justify-between border-t border-border pt-2">
              <dt className="text-title-3 text-ink">{st("form.total", "Total")}</dt>
              <dd className="text-title-2 font-semibold tabular-nums text-ink">{preview ? money(preview.total, currency, locale) : "—"}</dd>
            </div>
          </dl>
          {overCredit > 0 ? (
            <p role="status" className="rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-small text-status-warning-ink">
              {st("form.overCredit", "Over the credit limit by {amount}", { amount: money(overCredit, currency, locale) })}
            </p>
          ) : null}
        </CardContent>
      </Card>
    </>
  );

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && canConfirm) {
          event.preventDefault();
          void save(true);
        }
      }}
      data-testid="sales-order-form"
    >
      <PageHeader
        className="mx-auto w-full max-w-[760px] xl:max-w-[1104px]"
        title={initial ? initial.number : st("form.newTitle", "New sales order")}
        status={initial ? undefined : <span className="rounded-full border border-border px-2 py-0.5 text-caption text-ink-2">{st("status.draft", "Draft")}</span>}
        description={initial?.quotationNumber ? st("form.fromQuotation", "From quotation {number}", { number: initial.quotationNumber }) : undefined}
      />
      {loadError ? (
        <div role="alert" className="mx-auto w-full max-w-[760px] rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-body text-status-danger-ink xl:max-w-[1104px]">
          {loadError}
        </div>
      ) : null}
      <FormLayout
        side={side}
        actionBar={
          <ActionBar
            note={
              error ? (
                <span role="alert" className="text-status-danger-ink">
                  {error}
                </span>
              ) : (
                missing
              )
            }
          >
            <Button type="button" variant="ghost" onClick={() => router.push(initial ? `/sales/orders/${initial.id}` : "/sales/orders")}>
              {st("common.cancel", "Cancel")}
            </Button>
            <Button type="submit" variant="secondary" loading={saving === "draft"} disabled={saving !== null || missing !== null}>
              {st("form.saveDraft", "Save draft")}
            </Button>
            {canConfirm ? (
              <Button type="button" loading={saving === "confirm"} disabled={saving !== null || missing !== null || (initial !== undefined && initial.status !== "draft")} onClick={() => void save(true)}>
                {st("form.confirmOrder", "Confirm order")}
              </Button>
            ) : null}
          </ActionBar>
        }
      >
        <FormSection title={st("form.customer", "Customer")}>
          <CustomerPicker value={customer} onChange={(picked) => { setCustomer(picked ? { id: picked.id, name: picked.name } : null); if (picked?.accountRepId && !repId) setRepId(picked.accountRepId); }} />
          <FormPair>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="so-po">{st("form.customerPo", "Customer PO number")}</Label>
              <Input id="so-po" value={customerPo} maxLength={40} onChange={(event) => setCustomerPo(event.target.value)} placeholder={st("common.optional", "Optional")} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="so-promised">{st("form.promisedDate", "Promised date")}</Label>
              <DateField id="so-promised" value={promisedOn} onChange={setPromisedOn} />
            </div>
          </FormPair>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="so-address">{st("form.deliveryAddress", "Delivery address")}</Label>
            <Textarea id="so-address" value={address} rows={2} maxLength={1000} onChange={(event) => setAddress(event.target.value)} />
          </div>
        </FormSection>

        <FormSection title={st("form.lines", "Items")} fullWidth>
          <ProductPicker onPick={(product, variantId, variantName) => setLines((current) => [...current, { key: lineKey(), productId: product.id, variantId, name: variantName ? `${product.name} · ${variantName}` : product.name, sku: product.sku, qty: 1, price: "", packUnitId: "", packs: product.packs ?? [] }])} />
          {lines.length === 0 ? <p className="text-body text-ink-3">{st("form.noLines", "Search for a product to add it.")}</p> : null}
          <ul className="flex flex-col divide-y divide-border">
            {lines.map((line, index) => {
              const priceOf = preview?.lines[index];
              const stock = priceOf?.stock;
              return (
                <li key={line.key} className="flex flex-col gap-2 py-3" data-testid="order-line">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-48">
                      <div className="truncate font-medium text-ink">{line.name}</div>
                      {line.sku ? <div className="font-mono text-caption text-ink-3">{line.sku}</div> : null}
                    </div>
                    <QuantityStepper value={line.qty} min={0.000001} step={1} onChange={(value) => setLines((current) => current.map((entry) => (entry.key === line.key ? { ...entry, qty: value } : entry)))} label={st("form.qtyOf", "Quantity of {name}", { name: line.name })} />
                    {line.packs && line.packs.length > 0 ? (
                      <select
                        aria-label={st("form.unit", "Unit")}
                        className="h-9 rounded-control border border-border bg-card px-2 text-body"
                        value={line.packUnitId ?? ""}
                        onChange={(event) => setLines((current) => current.map((entry) => (entry.key === line.key ? { ...entry, packUnitId: event.target.value, price: "" } : entry)))}
                      >
                        <option value="">{st("form.baseUnit", "Item")}</option>
                        {line.packs.map((pack) => (
                          <option key={pack.id} value={pack.id}>{`${pack.name} (${pack.factor})`}</option>
                        ))}
                      </select>
                    ) : null}
                    <div className="w-28">
                      <Input aria-label={st("form.unitPrice", "Unit price")} inputMode="decimal" value={line.price} placeholder={priceOf ? qtyText(priceOf.unitPrice) : ""} onChange={(event) => setLines((current) => current.map((entry) => (entry.key === line.key ? { ...entry, price: event.target.value.replace(/[^0-9.]/g, "") } : entry)))} className="text-end tabular-nums" />
                    </div>
                    <div className="w-28 text-end text-body font-medium tabular-nums">{priceOf ? money(num(priceOf.amount) + num(priceOf.taxAmount), currency, locale) : ""}</div>
                    <Button type="button" variant="quiet" size="icon" aria-label={st("form.removeLine", "Remove {name}", { name: line.name })} onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))}>
                      <X aria-hidden className="size-4" />
                    </Button>
                  </div>
                  {stock?.tracked ? (
                    <p className={`text-caption ${num(stock.backordered) > 0 ? "text-status-warning-ink" : "text-status-success-ink"}`}>
                      {num(stock.backordered) > 0
                        ? st("form.partlyBackordered", "{held} here · {back} will be back-ordered", { held: qtyText(stock.willHold), back: qtyText(stock.backordered) })
                        : st("form.inStock", "In stock")}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </FormSection>

        <FormSection title={st("form.notes", "Notes")}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="so-note">{st("form.noteToCustomer", "Note to the customer")}</Label>
            <Textarea id="so-note" rows={2} value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="so-internal">{st("form.internalNote", "Internal note")}</Label>
            <Textarea id="so-internal" rows={2} value={internalNote} maxLength={2000} onChange={(event) => setInternalNote(event.target.value)} />
          </div>
        </FormSection>
      </FormLayout>
      <CreditOverrideHost />
    </form>
  );
}

const lineBody = (line: FormLine) => ({ productId: line.productId, variantId: line.variantId, ...(line.packUnitId ? { packUnitId: line.packUnitId } : {}), qty: line.qty, ...(line.price.trim() ? { price: line.price.trim() } : {}) });

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between">
      <dt className="text-ink-2">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function useDebounced(value: string, ms = 250): string {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return out;
}

function CustomerPicker({ value, onChange }: { value: { id: string; name: string } | null; onChange: (customer: CustomerOption | null) => void }) {
  const st = useSoText();
  const [text, setText] = useState("");
  const term = useDebounced(text.trim());
  const [results, setResults] = useState<CustomerOption[]>([]);
  useEffect(() => {
    if (!term) return setResults([]);
    let live = true;
    so<{ items: CustomerOption[] }>(`/api/v1/sales-orders-form/customers${query({ q: term })}`)
      .then((data) => live && setResults(data.items))
      .catch(() => live && setResults([]));
    return () => {
      live = false;
    };
  }, [term]);
  if (value) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-control border border-border px-3 py-2">
        <span className="font-medium text-ink">{value.name}</span>
        <Button type="button" variant="quiet" size="sm" onClick={() => onChange(null)}>
          {st("form.change", "Change")}
        </Button>
      </div>
    );
  }
  return (
    <div className="relative flex flex-col gap-1.5">
      <Label htmlFor="so-customer-search" required>{st("form.customerSearch", "Find a customer")}</Label>
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
        <Input id="so-customer-search" className="ps-9" value={text} onChange={(event) => setText(event.target.value)} autoComplete="off" />
      </div>
      {results.length > 0 ? (
        <ul role="listbox" className="absolute top-full z-10 mt-1 max-h-64 w-full overflow-auto rounded-card border border-border bg-card shadow-e2">
          {results.map((customer) => (
            <li key={customer.id} role="option" aria-selected={false}>
              <PlainButton type="button" className="flex w-full flex-col items-start px-3 py-2 text-start hover:bg-muted" onClick={() => { onChange(customer); setText(""); setResults([]); }}>
                <span className="font-medium text-ink">{customer.name}</span>
                {customer.company || customer.phone ? <span className="text-caption text-ink-3">{[customer.company, customer.phone].filter(Boolean).join(" · ")}</span> : null}
              </PlainButton>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ProductPicker({ onPick }: { onPick: (product: ProductOption, variantId: string | null, variantName: string | null) => void }) {
  const st = useSoText();
  const [text, setText] = useState("");
  const term = useDebounced(text.trim());
  const [results, setResults] = useState<ProductOption[]>([]);
  useEffect(() => {
    if (!term) return setResults([]);
    let live = true;
    so<{ items: ProductOption[] }>(`/api/v1/sales-orders-form/products${query({ q: term })}`)
      .then((data) => live && setResults(data.items))
      .catch(() => live && setResults([]));
    return () => {
      live = false;
    };
  }, [term]);
  const pick = (product: ProductOption, variantId: string | null, variantName: string | null) => {
    onPick(product, variantId, variantName);
    setText("");
    setResults([]);
  };
  return (
    <div className="relative">
      <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
      <Input className="ps-9" value={text} onChange={(event) => setText(event.target.value)} placeholder={st("form.productSearch", "Search or scan a product")} aria-label={st("form.productSearch", "Search or scan a product")} autoComplete="off" />
      {results.length > 0 ? (
        <ul role="listbox" className="absolute top-full z-10 mt-1 max-h-72 w-full overflow-auto rounded-card border border-border bg-card shadow-e2">
          {results.map((product) =>
            product.variants.length > 0 ? (
              product.variants.map((variant) => (
                <li key={variant.id} role="option" aria-selected={false}>
                  <PlainButton type="button" className="flex w-full items-baseline justify-between gap-3 px-3 py-2 text-start hover:bg-muted" onClick={() => pick(product, variant.id, variant.name)}>
                    <span className="truncate">{product.name} · {variant.name}</span>
                    {product.sku ? <span className="font-mono text-caption text-ink-3">{product.sku}</span> : null}
                  </PlainButton>
                </li>
              ))
            ) : (
              <li key={product.id} role="option" aria-selected={false}>
                <PlainButton type="button" className="flex w-full items-baseline justify-between gap-3 px-3 py-2 text-start hover:bg-muted" onClick={() => pick(product, null, null)}>
                  <span className="truncate">{product.name}</span>
                  {product.sku ? <span className="font-mono text-caption text-ink-3">{product.sku}</span> : null}
                </PlainButton>
              </li>
            ),
          )}
        </ul>
      ) : null}
    </div>
  );
}
