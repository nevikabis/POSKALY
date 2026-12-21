"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Send } from "@/components/icons/i/send";
import { Trash2 } from "@/components/icons/i/trash-2";
import { UserCheck } from "@/components/icons/i/user-check";
import { X } from "@/components/icons/i/x";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { dayToDate } from "@/components/accounting/owner-loans-shared";
import { toTillCustomer } from "@/components/pos/pos-terminal";
import { Notice } from "@/components/purchasing/purchasing-ui";
import { SalespersonPicker, type SalespersonChoice } from "@/components/sales/salesperson-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { ApiClientError, apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { customerPricingOf, repriceLines } from "@/lib/customers/group-pricing";
import { LineUnitPicker } from "@/components/pack-units/line-unit-picker";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { POSCustomer, POSProduct, POSVariant } from "@/lib/pos/pos-types";
import { quotationLabel, revisionAfterEdit } from "@/lib/sales/quotations/quotation-rules";
import {
  quotationBody,
  quotationLineFromProduct,
  quotationLineInPack,
  quotationLinesBody,
  type QuotationFormDiscount,
  type QuotationFormLine,
  type QuotationFormState,
} from "@/lib/sales/quotations/quotation-screens";
import type { QuotationView } from "@/lib/sales/quotations/quotations";
import type { BranchOption } from "@/lib/sales/sale-screens";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * A quotation written or edited (docs/QUOTATION_PLAN.md §4.7): the back-office
 * sale form's parts — the branch, a customer from the list or a walk-in named
 * by hand (P2), the salesperson, the branch's catalogue and the lines — with
 * no money taken. Instead: its last day, a note for the customer, a staff-only
 * note and the terms. The totals are the server's (POST /api/sales/quote, the
 * engine a sale is priced with, discounts included); the server prices every
 * line again on save and refuses a discount past the writer's limits (P7).
 * What the branch holds is shown beside a line for information only (P3).
 *
 * "Save draft" keeps it to send later; "Save and send" marks it sent at once.
 * Editing a sent or accepted quotation puts it back to draft with its revision
 * raised (P9), which the form says before it is saved.
 */

interface QuotationFormProps {
  branches: BranchOption[];
  currency: string;
  /** The business's today: the first day a quotation may end. */
  today: string;
  defaultValidUntil: string;
  defaultTerms: string;
  salespersonMode: "off" | "optional" | "required";
  can: { overridePrice: boolean; discount: boolean };
  /** The customer it is for, when one is chosen already (an edit, or a start from their page). */
  customer?: CustomerSaleView | null;
  editing?: {
    quotation: QuotationView;
    lines: QuotationFormLine[];
    missing: number;
  } | null;
}

interface Totals {
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
}

type Saving = "draft" | "send" | null;

const EMPTY_WALK_IN = { name: "", phone: "", email: "", address: "" };

export function QuotationForm({ branches, currency, today, defaultValidUntil, defaultTerms, salespersonMode, can, customer: initialCustomer = null, editing = null }: QuotationFormProps) {
  const t = useTranslations("quotations.screens.form");
  const ts = useTranslations("quotations.screens");
  const tn = useTranslations("sales.new");
  const tc = useTranslations("common");
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const fp = useCurrencyFormatter(currency);
  const quotation = editing?.quotation ?? null;
  const requestIdRef = React.useRef<string>(crypto.randomUUID());

  const [locationId, setLocationId] = React.useState(quotation?.locationId ?? branches[0]?._id ?? "");
  const [customer, setCustomer] = React.useState<POSCustomer | null>(initialCustomer ? toTillCustomer(initialCustomer) : null);
  const [walkInMode, setWalkInMode] = React.useState(Boolean(quotation && !initialCustomer));
  const [walkIn, setWalkIn] = React.useState(
    quotation && !initialCustomer
      ? { name: quotation.customerName, phone: quotation.customerPhone ?? "", email: quotation.customerEmail ?? "", address: quotation.customerAddress ?? "" }
      : EMPTY_WALK_IN,
  );
  const [salesperson, setSalesperson] = React.useState<SalespersonChoice | null>(quotation?.salesperson ?? null);
  const [customerSearch, setCustomerSearch] = React.useState("");
  const [customerResults, setCustomerResults] = React.useState<POSCustomer[]>([]);
  const [productSearch, setProductSearch] = React.useState("");
  const [productResults, setProductResults] = React.useState<POSProduct[]>([]);
  const [searching, setSearching] = React.useState(false);
  const [lines, setLines] = React.useState<QuotationFormLine[]>(editing?.lines ?? []);
  const [discount, setDiscount] = React.useState<(QuotationFormDiscount & { reason: string }) | null>(
    quotation?.discount ? { type: quotation.discount.type, value: quotation.discount.value, reason: quotation.discount.reason ?? "" } : null,
  );
  const [validUntil, setValidUntil] = React.useState(quotation?.validUntil ?? defaultValidUntil);
  const [note, setNote] = React.useState(quotation?.note ?? "");
  const [internalNote, setInternalNote] = React.useState(quotation?.internalNote ?? "");
  const [terms, setTerms] = React.useState(quotation ? (quotation.terms ?? "") : defaultTerms);
  const [saving, setSaving] = React.useState<Saving>(null);

  const chooseCustomer = (next: POSCustomer | null) => {
    setCustomer(next);
    // Their group's prices, as the server will quote them; a typed price stays.
    setLines((prev) => repriceLines(prev, customerPricingOf(next), currency));
  };

  React.useEffect(() => {
    if (customerSearch.trim().length < 2) {
      setCustomerResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/customers/search?q=${encodeURIComponent(customerSearch.trim())}`, { signal: controller.signal })
        .then((res) => res.json())
        .then((json) => {
          if (json?.success) setCustomerResults((json.data.customers as Parameters<typeof toTillCustomer>[0][]).map(toTillCustomer));
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [customerSearch]);

  React.useEffect(() => {
    if (!locationId || productSearch.trim().length < 2) {
      setProductResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      fetch(`/api/sales/products?${new URLSearchParams({ locationId, search: productSearch.trim() }).toString()}`, { signal: controller.signal })
        .then((res) => res.json())
        .then((json) => {
          // A gift card is sold at the POS on its own, never quoted (P13).
          if (json?.success) setProductResults((json.data.products as POSProduct[]).filter((product) => product.kind !== "gift_card"));
        })
        .catch(() => undefined)
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 300);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [locationId, productSearch]);

  const addLine = (product: POSProduct, variant?: POSVariant) => {
    const next = quotationLineFromProduct(product, variant, customerPricingOf(customer), currency);
    setLines((prev) => (prev.some((line) => line.id === next.id) ? prev.map((line) => (line.id === next.id ? { ...line, qty: line.qty + 1 } : line)) : [...prev, next]));
    setProductSearch("");
    setProductResults([]);
  };

  const setLine = (id: string, patch: Partial<QuotationFormLine>) => setLines((prev) => prev.map((line) => (line.id === id ? { ...line, ...patch } : line)));

  // The server's totals for the lines on the form now: tax, group prices, combos and the discounts.
  const quoteBody =
    locationId && lines.length > 0 && lines.every((line) => line.qty > 0)
      ? JSON.stringify({
          locationId,
          customerId: walkInMode ? null : (customer?._id ?? null),
          lines: quotationLinesBody(lines),
          discount: discount && discount.value > 0 ? { type: discount.type, value: discount.value } : null,
        })
      : null;
  const [quote, setQuote] = React.useState<{ body: string; totals: Totals | null } | null>(null);
  React.useEffect(() => {
    if (!quoteBody) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      apiClient
        .post<Totals>("/api/sales/quote", JSON.parse(quoteBody))
        .then((data) => {
          if (!cancelled) setQuote({ body: quoteBody, totals: { subtotal: data.subtotal, discount: data.discount, tax: data.tax, total: data.total } });
        })
        .catch(() => {
          if (!cancelled) setQuote({ body: quoteBody, totals: null });
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [quoteBody]);
  const answered = quote && quote.body === quoteBody ? quote : null;
  const totals = answered?.totals ?? null;
  const shelfSubtotal = quantizeToCurrency(lines.reduce((sum, line) => sum + line.price * line.qty, 0), currency);

  const state = (): QuotationFormState => ({
    locationId,
    customerId: walkInMode ? null : (customer?._id ?? null),
    walkIn,
    salespersonId: salespersonMode !== "off" ? (salesperson?.id ?? null) : null,
    validUntil,
    discount,
    note,
    internalNote,
    terms,
    lines,
  });

  const save = async (mode: "draft" | "send") => {
    if (!locationId) return toast.error(tn("branchRequired"));
    if (lines.length === 0) return toast.error(tn("linesRequired"));
    if (lines.some((line) => !(line.qty > 0))) return toast.error(t("qtyRequired"));
    if (walkInMode ? !walkIn.name.trim() || (!walkIn.phone.trim() && !walkIn.email.trim()) : !customer) return toast.error(t("customerRequired"));
    if (salespersonMode === "required" && !salesperson) return toast.error(tSafe("sales.salesperson.required", "Choose the salesperson for this sale"));
    if (!validUntil) return toast.error(t("validUntilRequired"));
    setSaving(mode);
    const body = quotationBody(state());
    try {
      let id: string;
      if (quotation) {
        const answer = await apiClient.patch<{ quotation: { _id: string } }>(`/api/sales/quotations/${quotation._id}`, body, {
          headers: { "Idempotency-Key": `quotation-edit-${requestIdRef.current}` },
        });
        id = answer.quotation._id;
        if (mode === "send") {
          await apiClient.post(`/api/sales/quotations/${id}/send`, {}, { headers: { "Idempotency-Key": `quotation-send-${crypto.randomUUID()}` } });
        }
      } else {
        const answer = await apiClient.post<{ quotation: { _id: string; number: string } }>(
          "/api/sales/quotations",
          { ...body, send: mode === "send" },
          { headers: { "Idempotency-Key": `quotation-${requestIdRef.current}` } },
        );
        id = answer.quotation._id;
      }
      toast.success(mode === "send" ? t("savedSent") : t("savedDraft"));
      router.push(`/sales/quotations/${id}`);
      router.refresh();
    } catch (error) {
      const reused = error instanceof ApiClientError && error.code === "IDEMPOTENCY_KEY_REUSED";
      toast.error(reused ? t("maybeSaved") : describeApiError(error, t("saveFailed")));
      if (reused || isKeptRefusal(error)) requestIdRef.current = crypto.randomUUID();
      setSaving(null);
    }
  };

  const raisesRevision = quotation !== null && quotation.status !== "draft";
  const title = quotation ? t("editTitle", { label: quotationLabel(quotation, ts("revWord")) }) : t("newTitle");

  return (
    <div className="space-y-4" data-testid="quotation-form">
      <PageHeader
        title={title}
        description={t("description")}
        secondary={[
          <Button key="cancel" variant="secondary" asChild>
            <Link href={quotation ? `/sales/quotations/${quotation._id}` : "/sales/quotations"}>{tc("cancel")}</Link>
          </Button>,
          <Button key="draft" variant="secondary" onClick={() => void save("draft")} disabled={saving !== null || lines.length === 0} data-action="save-draft">
            {saving === "draft" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {t("saveDraft")}
          </Button>,
        ]}
        primary={
          <Button onClick={() => void save("send")} disabled={saving !== null || lines.length === 0} data-action="save-send">
            {saving === "send" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Send className="me-1.5 h-4 w-4" />}
            {t("saveSend")}
          </Button>
        }
      />

      {raisesRevision ? (
        <Notice testId="quotation-revision-notice">{t("revisionNotice", { status: ts(`status.${quotation!.status}`), revision: revisionAfterEdit(quotation!) })}</Notice>
      ) : null}
      {editing && editing.missing > 0 ? <Notice tone="rose">{t("missingLines", { count: editing.missing })}</Notice> : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{tn("linesTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="relative">
                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
                <Input value={productSearch} onChange={(event) => setProductSearch(event.target.value)} placeholder={tn("productSearch")} className="ps-9" disabled={!locationId} aria-label={tn("productSearch")} />
                {searching ? <Loader2 className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-ink-3" /> : null}
                {productResults.length > 0 ? (
                  <div className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-control border border-border bg-card shadow-e2">
                    {productResults.map((product) =>
                      product.variants.length > 0 ? (
                        product.variants.map((variant) => (
                          <button key={variant._id} type="button" className="flex w-full items-center justify-between px-3 py-2 text-start text-small hover:bg-muted" onClick={() => addLine(product, variant)}>
                            <span>
                              {product.name} · {variant.name}
                              <span className="ms-2 text-caption text-ink-3">{tn("onHand", { qty: variant.stock })}</span>
                            </span>
                            <span className="tabular-nums">{fp(variant.price)}</span>
                          </button>
                        ))
                      ) : (
                        <button key={product._id} type="button" className="flex w-full items-center justify-between px-3 py-2 text-start text-small hover:bg-muted" onClick={() => addLine(product)}>
                          <span className="min-w-0">
                            {product.name}
                            {product.combo ? (
                              <span className="ms-2 rounded-full bg-action-soft px-1.5 py-0.5 text-micro font-medium text-action-ink">{tSafe("catalog.productForm.kindCombo", "Combo")}</span>
                            ) : (
                              <span className="ms-2 text-caption text-ink-3">{tn("onHand", { qty: product.stock })}</span>
                            )}
                          </span>
                          <span className="tabular-nums">{fp(product.price)}</span>
                        </button>
                      ),
                    )}
                  </div>
                ) : null}
              </div>

              {lines.length === 0 ? (
                <p className="text-small text-ink-2">{tn("noLines")}</p>
              ) : (
                <div className="divide-y divide-border" data-testid="quotation-form-lines">
                  {lines.map((line) => (
                    <div key={line.id} className="flex flex-wrap items-center gap-3 py-2" data-line={line.id}>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-small font-medium">
                          {line.name}
                          {line.combo ? <span className="ms-2 rounded-full bg-action-soft px-1.5 py-0.5 text-micro font-medium text-action-ink">{tSafe("catalog.productForm.kindCombo", "Combo")}</span> : null}
                        </div>
                        {line.combo ? <div className="truncate text-caption text-ink-3">{line.combo.parts}</div> : null}
                        {/* BT Wholesale QA (posmic D-804): quoted in a pack (a carton of 24), kept in the item's own unit. */}
                        {line.packing ? (
                          <LineUnitPicker
                            className="mt-1 h-7 w-44 text-xs"
                            baseUnit={line.packing.unit}
                            choices={line.packing.choices}
                            value={line.pack?.id ?? null}
                            onChange={(packUnitId) => setLines((prev) => prev.map((entry) => (entry.id === line.id ? quotationLineInPack(entry, packUnitId, customerPricingOf(customer), currency) : entry)))}
                          />
                        ) : null}
                        {line.price !== line.listPrice ? <div className="text-caption text-ink-3 line-through">{fp(line.listPrice)}</div> : null}
                        {line.onHand !== null ? (
                          <div className={line.onHand < line.qty ? "text-caption text-status-warning-ink " : "text-caption text-ink-3"} data-testid="quotation-line-stock">
                            {line.onHand < line.qty ? t("stockShort", { qty: line.onHand, unit: line.unit }) : t("stock", { qty: line.onHand, unit: line.unit })}
                          </div>
                        ) : null}
                      </div>
                      <div className="flex items-center rounded-full border px-1">
                        <button type="button" className="p-1" onClick={() => setLine(line.id, { qty: Math.max(line.decimals > 0 ? 0.001 : 1, line.qty - 1) })} aria-label={tn("less")}>
                          <Minus className="h-3 w-3" />
                        </button>
                        <input
                          type="number"
                          inputMode="decimal"
                          step={line.decimals > 0 ? 1 / 10 ** line.decimals : 1}
                          min={0}
                          value={line.qty}
                          onChange={(event) => setLine(line.id, { qty: Math.max(0, Number(event.target.value) || 0) })}
                          className="w-16 bg-transparent text-center text-small tabular-nums outline-none"
                          aria-label={tn("qty")}
                        />
                        <button type="button" className="p-1" onClick={() => setLine(line.id, { qty: line.qty + 1 })} aria-label={tn("more")}>
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      <Input
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min={0}
                        value={line.price}
                        // A combo is quoted at its own price.
                        disabled={!can.overridePrice || Boolean(line.combo)}
                        title={line.combo ? tn("comboOwnPrice") : undefined}
                        onChange={(event) => setLine(line.id, { price: Math.max(0, Number(event.target.value) || 0) })}
                        className="w-28 text-end tabular-nums"
                        aria-label={tn("price")}
                      />
                      {can.discount ? (
                        <DiscountInput
                          value={line.discount}
                          onChange={(next) => setLine(line.id, { discount: next })}
                          currency={currency}
                          label={t("lineDiscount")}
                          compact
                        />
                      ) : null}
                      <div className="w-24 text-end text-small font-semibold tabular-nums">{fp(quantizeToCurrency(line.price * line.qty, currency))}</div>
                      <Button variant="quiet" size="icon" className="h-8 w-8" onClick={() => setLines((prev) => prev.filter((row) => row.id !== line.id))} aria-label={tc("delete")}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <p className="text-caption text-ink-3">{t("stockHint")}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("totalsTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {can.discount ? (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <Label>{t("discount")}</Label>
                    <DiscountInput
                      value={discount}
                      onChange={(next) => setDiscount(next ? { ...next, reason: discount?.reason ?? "" } : null)}
                      currency={currency}
                      label={t("discount")}
                    />
                  </div>
                  {discount && discount.value > 0 ? (
                    <div className="min-w-[12rem] flex-1 space-y-1">
                      <Label htmlFor="quotation-discount-reason">{t("discountReason")}</Label>
                      <Input id="quotation-discount-reason" value={discount.reason} maxLength={500} onChange={(event) => setDiscount({ ...discount, reason: event.target.value })} />
                    </div>
                  ) : null}
                </div>
              ) : null}
              <dl className="ms-auto grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-small" data-testid="quotation-form-totals">
                <dt className="text-ink-3">{tn("subtotal")}</dt>
                <dd className="text-end tabular-nums">{fp(totals?.subtotal ?? shelfSubtotal)}</dd>
                <dt className="text-ink-3">{t("discountTotal")}</dt>
                <dd className="text-end tabular-nums">{totals ? fp(totals.discount) : "—"}</dd>
                <dt className="text-ink-3">{t("tax")}</dt>
                <dd className="text-end tabular-nums">{totals ? fp(totals.tax) : "—"}</dd>
                <dt className="font-medium">{t("total")}</dt>
                <dd className="text-end font-medium tabular-nums" data-testid="quotation-form-total">
                  {totals ? fp(totals.total) : quoteBody && !answered ? <Loader2 className="ms-auto h-4 w-4 animate-spin" aria-label={t("working")} /> : "—"}
                </dd>
              </dl>
              {answered && !answered.totals ? <p className="text-caption text-status-danger-ink">{t("totalsFailed")}</p> : null}
              <p className="text-caption text-ink-3">{t("totalsHint")}</p>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{tn("branchTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <NativeSelect
                value={locationId}
                onChange={(event) => {
                  setLocationId(event.target.value);
                  setLines([]);
                  setSalesperson(null);
                }}
                aria-label={tn("branchTitle")}
              >
                {branches.map((branch) => (
                  <option key={branch._id} value={branch._id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
              <p className="text-caption text-ink-3">{t("branchHint")}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base">{tn("customerTitle")}</CardTitle>
              <Button variant="link" size="sm" className="h-auto p-0 text-caption" onClick={() => setWalkInMode((on) => !on)} data-action="walk-in-toggle">
                {walkInMode ? t("pickCustomer") : t("walkIn")}
              </Button>
            </CardHeader>
            <CardContent className="space-y-2">
              {walkInMode ? (
                <div className="space-y-2" data-testid="quotation-walk-in">
                  <Input value={walkIn.name} onChange={(event) => setWalkIn({ ...walkIn, name: event.target.value })} placeholder={t("walkInName")} aria-label={t("walkInName")} maxLength={200} />
                  <Input value={walkIn.phone} onChange={(event) => setWalkIn({ ...walkIn, phone: event.target.value })} placeholder={t("walkInPhone")} aria-label={t("walkInPhone")} maxLength={40} inputMode="tel" />
                  <Input value={walkIn.email} onChange={(event) => setWalkIn({ ...walkIn, email: event.target.value })} placeholder={t("walkInEmail")} aria-label={t("walkInEmail")} maxLength={320} type="email" />
                  <Textarea value={walkIn.address} onChange={(event) => setWalkIn({ ...walkIn, address: event.target.value })} placeholder={t("walkInAddress")} aria-label={t("walkInAddress")} rows={2} maxLength={1000} />
                  <p className="text-caption text-ink-3">{t("walkInHint")}</p>
                </div>
              ) : customer ? (
                <div className="flex items-center gap-2 rounded-control border border-border px-3 py-2">
                  <UserCheck className="h-4 w-4 text-action-ink" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-small font-medium">{customer.name}</div>
                    <div className="truncate text-caption text-ink-3">
                      {customer.phone || customer.email}
                      {customer.groupId && customer.groupName
                        ? ` · ${
                            (customer.groupDiscountPercent ?? 0) > 0
                              ? tSafe("pos.customer.groupDiscountBadge", "{group} −{percent}%", { group: customer.groupName, percent: customer.groupDiscountPercent ?? 0 })
                              : tSafe("pos.customer.groupPriceBadge", "{group} price", { group: customer.groupName })
                          }`
                        : ""}
                    </div>
                  </div>
                  <Button variant="quiet" size="icon" className="h-7 w-7" onClick={() => chooseCustomer(null)} aria-label={tc("remove")}>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ) : (
                <div className="relative">
                  <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
                  <Input value={customerSearch} onChange={(event) => setCustomerSearch(event.target.value)} placeholder={tn("customerSearch")} className="ps-9" aria-label={tn("customerSearch")} />
                  {customerResults.length > 0 ? (
                    <div className="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-control border border-border bg-card shadow-e2">
                      {customerResults.map((row) => (
                        <button
                          key={row._id}
                          type="button"
                          className="block w-full px-3 py-2 text-start text-small hover:bg-muted"
                          onClick={() => {
                            chooseCustomer(row);
                            setCustomerSearch("");
                            setCustomerResults([]);
                          }}
                        >
                          <div className="font-medium">{row.name}</div>
                          <div className="text-caption text-ink-3">{row.phone || row.email}</div>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
              {salespersonMode !== "off" && locationId ? (
                <SalespersonPicker key={locationId} className="pt-2" locationId={locationId} value={salesperson} onChange={setSalesperson} required={salespersonMode === "required"} />
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("validityTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Label htmlFor="quotation-valid-until">{t("validUntil")}</Label>
              <DateField id="quotation-valid-until" value={validUntil} onChange={setValidUntil} disableBefore={dayToDate(today)} disabled={saving !== null} />
              <p className="text-caption text-ink-3">{t("validityHint")}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("notesTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <Label htmlFor="quotation-note">{t("note")}</Label>
                <Textarea id="quotation-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={2000} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="quotation-internal-note">{t("internalNote")}</Label>
                <Textarea id="quotation-internal-note" value={internalNote} onChange={(event) => setInternalNote(event.target.value)} rows={2} maxLength={2000} />
                <p className="text-caption text-ink-3">{t("internalNoteHint")}</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="quotation-terms">{t("terms")}</Label>
                <Textarea id="quotation-terms" value={terms} onChange={(event) => setTerms(event.target.value)} rows={4} maxLength={4000} />
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

/** A discount as a percent or an amount: the value and its kind side by side; 0 or empty is none. */
function DiscountInput({
  value,
  onChange,
  currency,
  label,
  compact = false,
}: {
  value: QuotationFormDiscount | null;
  onChange: (next: QuotationFormDiscount | null) => void;
  currency: string;
  label: string;
  compact?: boolean;
}) {
  // The kind is kept while the value is empty, so "amount" can be picked before typing it.
  const [picked, setPicked] = React.useState<QuotationFormDiscount["type"]>(value?.type ?? "percent");
  const type = value?.type ?? picked;
  return (
    <div className="flex items-center gap-1" data-testid={compact ? "quotation-line-discount" : "quotation-discount"}>
      <Input
        type="number"
        inputMode="decimal"
        step="any"
        min={0}
        max={type === "percent" ? 100 : undefined}
        value={value?.value ?? ""}
        placeholder="0"
        onChange={(event) => {
          const amount = Math.max(0, Number(event.target.value) || 0);
          onChange(amount > 0 ? { type, value: amount } : null);
        }}
        className={compact ? "w-20 text-end tabular-nums" : "w-28 text-end tabular-nums"}
        aria-label={label}
      />
      <NativeSelect
        value={type}
        onChange={(event) => {
          const next = event.target.value as QuotationFormDiscount["type"];
          setPicked(next);
          if (value) onChange({ ...value, type: next });
        }}
        aria-label={label}
        className="w-16"
      >
        <option value="percent">%</option>
        <option value="amount">{currency}</option>
      </NativeSelect>
    </div>
  );
}
