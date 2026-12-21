"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Tag } from "@/components/icons/i/tag";
import { TicketPercent } from "@/components/icons/i/ticket-percent";
import { Trash2 } from "@/components/icons/i/trash-2";
import { UserCheck } from "@/components/icons/i/user-check";
import { X } from "@/components/icons/i/x";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, FormSection, SettingsCard } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { useTenderLabel } from "@/components/sales/sales-ui";
import { useRouter } from "@/hooks/use-locale-navigation";
import { ApiClientError, apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { quantizeToCurrency } from "@/lib/intl/money";
import { customerPriceOf, customerPricingOf, repriceLines, type ItemGroupPrice } from "@/lib/customers/group-pricing";
import type { POSProduct, POSVariant } from "@/lib/pos/pos-types";
import { CustomerBadges } from "@/components/customers/customer-badges";
import { toTillCustomer } from "@/lib/pos/till-customer";
import type { POSCustomer } from "@/lib/pos/pos-types";
import type { BranchOption } from "@/lib/sales/sale-screens";
import type { TenderKindMeta } from "@/lib/sales/tender-kinds";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { SalespersonPicker, type SalespersonChoice } from "@/components/sales/salesperson-picker";
import { BackofficeLoyaltyPayment, type InvoicePoints } from "@/components/sales/backoffice-loyalty-payment";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { CouponCodeForm, useCouponRecheck, type AppliedCoupon, type CouponCheckBody } from "@/components/pos/coupon-dialog";
import { comboPartsLine } from "@/lib/pos/combo-cart";
// Posmic CG-37 (D-490): a line sold in a pack (a carton of 24), priced as the server prices it.
import type { POSPack } from "@/lib/pos/pos-types";
import { packLinePrices, packsOf } from "@/lib/pack-units/pack-cart";
import { LineUnitPicker } from "@/components/pack-units/line-unit-picker";
import { WarningBanner } from "@/components/ui/warning-banner";
import { fetchQuotationForSale } from "@/components/pos/quotation-open-dialog";
import { quotedLineCartId, sharedDiscount } from "@/lib/pos/quotation-cart";
import type { QuotationForSale } from "@/lib/sales/quotations/quotation-convert";

/**
 * A back-office invoice: a sale typed in rather than rung up (POST
 * /api/sales, the same service as the till). The branch, a customer or a
 * walk-in, the lines from the branch's catalogue, the money taken now and
 * what is left on account or as a deposit. The server prices and taxes it;
 * this form shows the shelf prices and the server's total answers on save.
 *
 * Opened from a quotation (`?quotation=<id>`, docs/QUOTATION_PLAN.md §4.4):
 * filled from GET /api/sales/quotations/{id}/sale — its branch, customer,
 * salesperson, lines and discounts — with a banner saying so and the P4
 * warnings. A quoted line keeps its quoted price and may only sell less
 * (P8, P10): more is a line of its own at today's price. The server applies
 * the quoted discounts, so the form sends none of its own for them.
 */

interface Line {
  id: string;
  productId: string;
  variantId?: string;
  name: string;
  kind?: string;
  price: number;
  /** The catalogue's price for the chosen customer (their group's); `price` differs only when typed over. */
  listPrice: number;
  /** The branch's price before the customer's group price (lib/customers/group-pricing.ts). */
  shelfPrice?: number;
  groupPrices?: ItemGroupPrice[];
  qty: number;
  decimals: number;
  unit: string;
  /** A combo (docs/COMBO_PLAN.md §4.4): what one holds, shown under its name; sold at its own price. */
  combo?: { parts: string };
  /** Posmic CG-37 (D-490): sold in this pack: `qty`, `price` and `listPrice` are the pack's. */
  pack?: { id: string; factor: number; price?: number | null };
  /** Posmic CG-37 (D-490): the item's packs and its own unit and shelf price, for the line's unit picker. */
  packing?: { choices: POSPack[]; unit: { name: string; symbol: string; decimals: number }; shelfPrice: number };
  /** A quotation's line (docs/QUOTATION_PLAN.md §4.4): no more than its quantity, at its price while locked. */
  quotation?: { lineId: string; qty: number; amount: number; locked: boolean; discount: { type: "percent" | "amount"; value: number } | null };
}

interface TenderDraft {
  kind: TenderKind;
  amount: string;
  reference: string;
}

interface BackofficeSaleFormProps {
  branches: BranchOption[];
  tenderKinds: TenderKindMeta[];
  enabledTenders: TenderKind[];
  currency: string;
  can: { credit: boolean; overridePrice: boolean; deposit: boolean };
  /** G12: Settings → POS "Salesperson on each sale". */
  salespersonMode?: "off" | "optional" | "required";
  /** `?quotation=<id>`: the sale is made from this quotation (docs/QUOTATION_PLAN.md §4.4). */
  quotationId?: string | null;
  /** CRM §4.10: Settings → Marketing "Coupons": the invoice takes a coupon's code (never one from a quotation). */
  coupons?: boolean;
}

/** The form's lines from a quotation's cart (the server's prices: quoted while locked, else today's). */
function quotationLines(forSale: QuotationForSale): Line[] {
  return forSale.lines.map((line) => ({
    id: quotedLineCartId(line.quotationLineId),
    productId: line.productId,
    ...(line.variantId ? { variantId: line.variantId } : {}),
    name: line.name,
    kind: line.kind,
    price: line.price,
    listPrice: line.price,
    qty: line.qty,
    decimals: line.combo ? 0 : line.unitDecimals,
    unit: line.unitSymbol,
    ...(line.combo ? { combo: { parts: "" } } : {}),
    quotation: { lineId: line.quotationLineId, qty: line.qty, amount: line.amount, locked: line.priceLocked, discount: line.lineDiscount },
  }));
}

export function BackofficeSaleForm({ branches, tenderKinds, enabledTenders, currency, can, salespersonMode = "off", quotationId = null, coupons: couponsOn = false }: BackofficeSaleFormProps) {
  // A sale from a quotation sells at its prices and discounts: no coupon on top (createSale refuses one).
  const coupons = couponsOn && !quotationId;
  const t = useTranslations("sales.new");
  const tc = useTranslations("common");
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const tenderLabel = useTenderLabel();
  const fp = useCurrencyFormatter(currency);
  const requestIdRef = React.useRef<string>(crypto.randomUUID());

  const [locationId, setLocationId] = React.useState(branches[0]?._id ?? "");
  const [customer, setCustomer] = React.useState<POSCustomer | null>(null);
  const [salesperson, setSalesperson] = React.useState<SalespersonChoice | null>(null);
  const [customerSearch, setCustomerSearch] = React.useState("");
  const [customerResults, setCustomerResults] = React.useState<POSCustomer[]>([]);
  const [productSearch, setProductSearch] = React.useState("");
  const [productResults, setProductResults] = React.useState<POSProduct[]>([]);
  const [searching, setSearching] = React.useState(false);
  const [lines, setLines] = React.useState<Line[]>([]);
  const [tenders, setTenders] = React.useState<TenderDraft[]>([]);
  const [rest, setRest] = React.useState<"none" | "credit" | "deposit">("none");
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [points, setPoints] = React.useState<InvoicePoints | null>(null);
  // docs/QUOTATION_PLAN.md §4.4: the quotation the sale is made from, while it is read, or why it cannot be.
  const tq = useTranslations("quotations.pos");
  const [fromQuotation, setFromQuotation] = React.useState<QuotationForSale | null>(null);
  const [quotationLoading, setQuotationLoading] = React.useState(Boolean(quotationId));
  const [quotationProblem, setQuotationProblem] = React.useState<string | null>(null);
  const [walkIn, setWalkIn] = React.useState<{ name: string; phone: string | null; email: string | null } | null>(null);
  React.useEffect(() => {
    if (!quotationId) return;
    let live = true;
    fetchQuotationForSale(quotationId)
      .then((forSale) => {
        if (!live) return;
        if (!branches.some((branch) => branch._id === forSale.quotation.locationId)) {
          setQuotationProblem(tq("otherBranch", { number: forSale.quotation.number }));
          return;
        }
        setFromQuotation(forSale);
        setLocationId(forSale.quotation.locationId);
        setCustomer(forSale.customerRecord ? toTillCustomer(forSale.customerRecord) : null);
        setWalkIn(forSale.customer);
        setSalesperson(forSale.salespersonId ? { id: forSale.salespersonId, name: "" } : null);
        setLines(quotationLines(forSale));
      })
      .catch((error: unknown) => {
        if (live) setQuotationProblem(error instanceof Error && error.message ? error.message : tq("openFailed"));
      })
      .finally(() => {
        if (live) setQuotationLoading(false);
      });
    return () => {
      live = false;
    };
    // Read once per quotation (the page keys the form by it); the branches and words are the page's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quotationId]);
  // P8: a quoted line sells no more than was quoted.
  const capQuoted = (line: Line, qty: number): number => {
    if (!line.quotation || qty <= line.quotation.qty + 0.000001) return qty;
    toast.error(tq("moreThanQuoted", { qty: line.quotation.qty, unit: line.unit }));
    return line.quotation.qty;
  };
  const [coupon, setCoupon] = React.useState<AppliedCoupon | null>(null);

  // Points are paid through their own panel (they need the points, not just an amount).
  const kinds = tenderKinds.filter((kind) => enabledTenders.includes(kind.kind) && kind.kind !== "loyalty");
  const pointsOn = enabledTenders.includes("loyalty") && tenderKinds.some((kind) => kind.kind === "loyalty");
  const chooseCustomer = (next: POSCustomer | null) => {
    setCustomer(next);
    setPoints(null);
    // Their group's prices (lib/customers/group-pricing.ts), as the server will charge them; a typed price stays.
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
          if (json?.success) setProductResults(json.data.products as POSProduct[]);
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
    const id = variant ? `${product._id}-${variant._id}` : product._id;
    setLines((prev) => {
      const existing = prev.find((line) => line.id === id);
      if (existing) return prev.map((line) => (line.id === id ? { ...line, qty: line.qty + 1 } : line));
      const shelfPrice = variant ? variant.price : product.price;
      const groupPrices = variant ? variant.groupPrices : product.groupPrices;
      const price = customerPriceOf({ listPrice: shelfPrice, kind: product.kind, groupPrices, pricing: customerPricingOf(customer), currency }).price;
      return [
        ...prev,
        {
          id,
          productId: product._id,
          variantId: variant?._id,
          name: variant ? `${product.name} · ${variant.name}` : product.name,
          kind: product.kind,
          price,
          listPrice: price,
          shelfPrice,
          ...(groupPrices?.length ? { groupPrices } : {}),
          qty: 1,
          // Whole combos only.
          decimals: product.combo ? 0 : product.unit.decimals,
          unit: product.unit.symbol,
          ...(product.combo ? { combo: { parts: comboPartsLine(product.combo.items) } } : {}),
          ...(packsOf(product, variant).length ? { packing: { choices: packsOf(product, variant), unit: product.unit, shelfPrice } } : {}),
        },
      ];
    });
    setProductSearch("");
    setProductResults([]);
  };

  const setLine = (id: string, patch: Partial<Line>) => setLines((prev) => prev.map((line) => (line.id === id ? { ...line, ...patch } : line)));
  // Posmic CG-37 (D-490): the line in another unit, at one of it, priced again for the customer.
  const setLinePack = (id: string, packUnitId: string | null) =>
    setLines((prev) =>
      prev.map((line) => {
        if (line.id !== id || !line.packing) return line;
        const pack = packUnitId ? (line.packing.choices.find((choice) => choice.id === packUnitId) ?? null) : null;
        const prices = packLinePrices({ shelfPrice: line.packing.shelfPrice, kind: line.kind ?? "stock", groupPrices: line.groupPrices }, pack, customerPricingOf(customer), currency);
        const { pack: _old, ...rest } = line;
        return {
          ...rest,
          qty: 1,
          price: prices.listPrice,
          listPrice: prices.listPrice,
          shelfPrice: prices.shelfPrice,
          decimals: pack ? pack.decimals : line.packing.unit.decimals,
          unit: pack ? pack.symbol : line.packing.unit.symbol,
          ...(pack ? { pack: { id: pack.id, factor: pack.factor, ...(pack.price !== undefined ? { price: pack.price } : {}) } } : {}),
        };
      }),
    );
  const subtotal = quantizeToCurrency(lines.reduce((sum, line) => sum + line.price * line.qty, 0), currency);
  const tendersPaid = quantizeToCurrency(tenders.reduce((sum, tender) => sum + (Number(tender.amount) || 0), 0), currency);
  const paid = quantizeToCurrency(tendersPaid + (points?.value ?? 0), currency);

  // What the server will charge (tax, a tax-exempt customer, cash rounding): points are capped on
  // it, as lib/loyalty/tender.ts checks them on save, not on the shelf-price subtotal (review V2).
  // From a quotation the form shows it too: its discounts make the total no shelf-price sum.
  const quoteFor = (fromQuotation || (pointsOn && customer && (customer.loyaltyPoints ?? 0) > 0)) && locationId && lines.length > 0;
  // P10: the quoted amounts off shared by what is sold of each line, and of the whole, as the server shares them.
  const wholeAmount = fromQuotation ? fromQuotation.lines.reduce((sum, line) => sum + line.amount, 0) : 0;
  const soldAmount = lines.reduce((sum, line) => (line.quotation ? sum + line.quotation.amount * Math.min(1, line.qty / line.quotation.qty) : sum), 0);
  const quoteBody = quoteFor
    ? JSON.stringify({
        locationId,
        customerId: customer?._id ?? null,
        lines: lines.map((line) => ({
          productId: line.productId,
          variantId: line.variantId ?? null,
          ...(line.pack ? { packUnitId: line.pack.id } : {}),
          qty: line.qty,
          // A quoted price is no catalogue one: the preview takes it as typed (it checks no seat).
          price: line.price !== line.listPrice || line.quotation?.locked ? line.price : null,
          ...(line.quotation?.discount ? { lineDiscount: sharedDiscount(line.quotation.discount, Math.min(1, line.qty / line.quotation.qty), currency) } : {}),
        })),
        ...(fromQuotation?.discount ? { discount: sharedDiscount(fromQuotation.discount, wholeAmount > 0 ? Math.min(1, soldAmount / wholeAmount) : 1, currency) } : {}),
      })
    : null;
  const [quote, setQuote] = React.useState<{ body: string; payable: number; total: number; cashTotal: number } | null>(null);
  React.useEffect(() => {
    if (!quoteBody) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      apiClient
        .post<{ total: number; cashTotal?: number; lowestTotal: number; giftCardLines: number }>("/api/sales/quote", JSON.parse(quoteBody))
        .then((data) => {
          if (!cancelled) setQuote({ body: quoteBody, payable: quantizeToCurrency(Math.max(0, data.lowestTotal - data.giftCardLines), currency), total: data.total, cashTotal: data.cashTotal ?? data.total });
        })
        .catch(() => {
          if (!cancelled) setQuote(null);
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [quoteBody, currency]);
  // CRM §4.10: a coupon checked by the server against these lines and this customer, again when they change.
  const couponBody = React.useMemo<CouponCheckBody | null>(
    () =>
      coupons && locationId && lines.length > 0
        ? {
            locationId,
            customerId: customer?._id ?? null,
            lines: lines.map((line) => ({ productId: line.productId, variantId: line.variantId ?? null, ...(line.pack ? { packUnitId: line.pack.id } : {}), qty: line.qty, price: line.price !== line.listPrice ? line.price : null, lineDiscount: null })),
          }
        : null,
    [coupons, customer, lines, locationId],
  );
  useCouponRecheck({
    coupon,
    body: couponBody,
    onChecked: setCoupon,
    onRefused: (message) => {
      setCoupon(null);
      toast.error(tSafe("pos.coupon.removed", "Coupon taken off: {reason}", { reason: message }));
    },
  });
  React.useEffect(() => {
    if (coupon && !couponBody) setCoupon(null);
  }, [coupon, couponBody]);

  // Only the answer for the lines on the form now: while the next one is on its way there is none.
  // With a coupon on, its check is that answer (the quote knows no coupon).
  const pointsPayable = coupon
    ? quantizeToCurrency(Math.max(0, coupon.lowestTotal - coupon.giftCardLines), currency)
    : quote && quote.body === quoteBody
      ? quote.payable
      : null;
  // A sale from a quotation: what it comes to, which a payment starts from.
  const quotationQuote = fromQuotation && quote && quote.body === quoteBody ? quote : null;
  const quotationTotal = quotationQuote?.total ?? null;

  const submit = async (allowExpired = false): Promise<unknown> => {
    if (!locationId) return toast.error(t("branchRequired"));
    if (lines.length === 0) return toast.error(t("linesRequired"));
    if (rest !== "none" && !customer) return toast.error(t("customerRequired"));
    if (salespersonMode === "required" && !salesperson) return toast.error(tSafe("sales.salesperson.required", "Choose the salesperson for this sale"));
    if (points?.problem) return toast.error(points.problem);
    setSaving(true);
    try {
      const result = await apiClient.post<{ id: string; number: string }>(
        "/api/sales",
        {
          locationId,
          customerId: customer?._id ?? null,
          // A quotation's walk-in: found by phone or email, else made (P2).
          ...(!customer && walkIn ? { customer: walkIn } : {}),
          salespersonId: salespersonMode !== "off" ? (salesperson?.id ?? null) : null,
          // The quoted lines name their quotation line; their quoted prices and discounts are the server's (P8).
          lines: lines.map((line) => ({
            productId: line.productId,
            variantId: line.variantId ?? null,
            ...(line.pack ? { packUnitId: line.pack.id } : {}),
            qty: line.qty,
            price: line.price !== line.listPrice ? line.price : null,
            ...(line.quotation ? { quotationLineId: line.quotation.lineId } : {}),
          })),
          ...(fromQuotation ? { quotationId: fromQuotation.quotation._id, taxExempt: fromQuotation.taxExempt } : {}),
          tenders: [
            ...(points && points.value > 0 ? [{ kind: "loyalty" as const, amount: points.value, meta: { points: points.points } }] : []),
            ...tenders.filter((tender) => Number(tender.amount) > 0).map((tender) => ({ kind: tender.kind, amount: Number(tender.amount), reference: tender.reference || undefined })),
          ],
          onCredit: rest === "credit" || undefined,
          deposit: rest === "deposit" || undefined,
          note: note.trim() || null,
          ...(coupon ? { coupon: { code: coupon.code } } : {}),
          clientRequestId: requestIdRef.current,
          ...(allowExpired ? { allowExpired: true } : {}),
        },
        { headers: { "Idempotency-Key": `sale-${requestIdRef.current}` } },
      );
      toast.success(t("saved", { number: result.number }));
      router.push(`/sales/${result.id}`);
    } catch (error) {
      // The key used to change on every failure, so Save after a dropped line wrote the invoice
      // twice: it changes only after a refusal the server keeps for it. A key answered for another
      // body means the form changed after a try whose answer was lost: that try may have saved.
      const reused = error instanceof ApiClientError && error.code === "IDEMPOTENCY_KEY_REUSED";
      // G11: only expired batches are left for an item: ask, then try once more allowing them (the server checks `pos.sell_expired`).
      if (error instanceof ApiClientError && error.code === "EXPIRED_STOCK" && !allowExpired) {
        requestIdRef.current = crypto.randomUUID();
        setSaving(false);
        if (window.confirm(tSafe("pos.expired.confirmBackoffice", "Only expired stock is left for some items. Sell it anyway?"))) return submit(true);
        return toast.error(describeApiError(error, t("saveFailed")));
      }
      toast.error(reused ? t("maybeSaved") : describeApiError(error, t("saveFailed")));
      if (isKeptRefusal(error)) requestIdRef.current = crypto.randomUUID();
    } finally {
      setSaving(false);
    }
  };

  const side = (
    <SettingsCard title={tSafe("sales.new.detailsTitle", "Details")}>
          <div className="space-y-2 py-3 first:pt-0 last:pb-0">
            <p className="text-small font-medium text-ink">{t("branchTitle")}</p>
              <NativeSelect
                value={locationId}
                // A quotation sells at its own branch (P17).
                disabled={Boolean(fromQuotation)}
                onChange={(event) => {
                  setLocationId(event.target.value);
                  setLines([]);
                  setSalesperson(null);
                }}
                aria-label={t("branchTitle")}
              >
                {branches.map((branch) => (
                  <option key={branch._id} value={branch._id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
              <p className="text-caption text-ink-3">{t("branchHint")}</p>
          </div>

          <div className="space-y-2 py-3 first:pt-0 last:pb-0">
            <p className="text-small font-medium text-ink">{t("customerTitle")}</p>
              {customer ? (
                <div className="flex items-center gap-2 rounded-control border border-border px-3 py-2">
                  <UserCheck className="h-4 w-4 text-action-ink" />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <div className="truncate text-small font-medium">{customer.name}</div>
                      <CustomerBadges size="xs" tier={customer.tier} group={customer.groupName ? { name: customer.groupName, colour: customer.groupColour ?? null } : null} />
                    </div>
                    <div className="truncate text-caption text-ink-3">
                      {customer.phone || customer.email}
                      {customer.due && customer.due > 0 ? ` · ${t("owes", { amount: fp(customer.due) })}` : ""}
                      {customer.groupId && customer.groupName
                        ? ` · ${
                            (customer.groupDiscountPercent ?? 0) > 0
                              ? tSafe("pos.customer.groupDiscountBadge", "{group} −{percent}%", { group: customer.groupName, percent: customer.groupDiscountPercent ?? 0 })
                              : tSafe("pos.customer.groupPriceBadge", "{group} price", { group: customer.groupName })
                          }`
                        : ""}
                    </div>
                  </div>
                  {/* A quotation is sold to its own customer. */}
                  {fromQuotation ? null : (
                    <Button variant="quiet" size="icon" className="h-7 w-7" onClick={() => chooseCustomer(null)} aria-label={tc("remove")}>
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ) : walkIn ? (
                <div className="flex items-center gap-2 rounded-control border border-border px-3 py-2" data-testid="sale-quotation-walk-in">
                  <UserCheck className="h-4 w-4 text-action-ink" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-small font-medium">{walkIn.name}</div>
                    <div className="truncate text-caption text-ink-3">{[walkIn.phone, walkIn.email].filter(Boolean).join(" · ")}</div>
                  </div>
                </div>
              ) : fromQuotation?.quotation.customerId ? null : (
                <div className="relative">
                  <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
                  <Input value={customerSearch} onChange={(event) => setCustomerSearch(event.target.value)} placeholder={t("customerSearch")} className="ps-9" />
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
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-medium">{row.name}</span>
                            <CustomerBadges size="xs" tier={row.tier} group={row.groupName ? { name: row.groupName, colour: row.groupColour ?? null } : null} />
                          </div>
                          <div className="text-caption text-ink-3">{row.phone || row.email}</div>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
              <p className="text-caption text-ink-3">{t("customerHint")}</p>
              {salespersonMode !== "off" && locationId ? (
                <SalespersonPicker
                  key={locationId}
                  className="pt-2"
                  locationId={locationId}
                  value={salesperson}
                  onChange={setSalesperson}
                  required={salespersonMode === "required"}
                />
              ) : null}
          </div>

          {coupons ? (
            <div className="space-y-2 py-3 first:pt-0 last:pb-0" data-testid="backoffice-coupon">
              <p className="text-small font-medium text-ink">{tSafe("pos.coupon.cardTitle", "Coupon")}</p>
                {coupon ? (
                  <div className="flex items-center gap-2 rounded-control border border-status-success-line bg-status-success-soft px-3 py-2" data-testid="backoffice-coupon-applied">
                    <TicketPercent className="h-4 w-4 text-status-success-ink" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-small font-medium">{coupon.code}</div>
                      <div className="truncate text-caption text-ink-3">
                        {tSafe("pos.coupon.appliedTotal", "{name}: −{amount}, total {total}", { name: coupon.name, amount: fp(coupon.amount), total: fp(coupon.total) })}
                      </div>
                    </div>
                    <Button variant="quiet" size="icon" className="h-7 w-7" onClick={() => setCoupon(null)} aria-label={tSafe("pos.coupon.remove", "Remove coupon")}>
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : (
                  <CouponCodeForm compact body={couponBody} onApplied={setCoupon} />
                )}
                <p className="text-caption text-ink-3">{tSafe("pos.coupon.invoiceHint", "Add the lines and the customer first: the coupon is checked against them, and again when they change.")}</p>
            </div>
          ) : null}
    </SettingsCard>
  );

  return (
    <div className="space-y-6" data-testid="backoffice-sale-form">
      <PageHeader
        className="mx-auto w-full max-w-[760px] office:mx-0 xl:max-w-[1104px]"
        title={fromQuotation ? tq("formTitle", { number: fromQuotation.quotation.number }) : t("title")}
        description={t("description")}
      />

      <div className="mx-auto w-full max-w-[760px] space-y-4 office:mx-0 xl:max-w-[1104px] empty:hidden">
      {quotationId && quotationLoading ? (
        <div className="flex items-center gap-2 rounded-control border border-border px-4 py-3 text-small text-ink-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          {tq("loading")}
        </div>
      ) : null}
      {quotationProblem ? (
        <WarningBanner title={tq("cannotOpen")} data-testid="sale-quotation-problem">
          {quotationProblem}
        </WarningBanner>
      ) : null}
      {fromQuotation ? (
        <div className="rounded-control border border-status-info-line bg-status-info-soft px-4 py-3 text-small" data-testid="sale-quotation-banner">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 font-semibold text-status-info-ink">
              <FileText className="h-4 w-4" />
              {fromQuotation.quotation.revision > 1
                ? tq("bannerRevision", { number: fromQuotation.quotation.number, revision: fromQuotation.quotation.revision })
                : tq("banner", { number: fromQuotation.quotation.number })}
              <span className="font-normal text-ink-3">· {fromQuotation.quotation.customerName}</span>
            </p>
            <Link href={`/sales/quotations/${fromQuotation.quotation._id}`} className="text-caption text-action-ink underline-offset-2 hover:underline">
              {tq("viewQuotation")}
            </Link>
          </div>
          <p className="mt-1 text-caption text-ink-3">{fromQuotation.pricing === "quoted" ? tq("pricesQuoted") : tq("pricesToday")}</p>
          <p className="mt-0.5 text-caption text-ink-3">{tq("formHint")}</p>
          {fromQuotation.warnings.map((warning) => (
            <p key={warning} className="mt-1 text-caption text-status-warning-ink">
              {/* i18n-prefix: quotations.convert.warnings. */}
              {tSafe(`quotations.convert.warnings.${warning}`, warning, {
                date: fromQuotation.quotation.validUntil,
                quoted: fp(fromQuotation.quoted.total),
                today: fp(fromQuotation.today.total),
              })}
            </p>
          ))}
        </div>
      ) : null}
      </div>

      <FormLayout
        side={side}
        sideFirst
        actionBar={
          <FormActionBar
            mode="create"
            saving={saving}
            canSave={lines.length > 0 && !quotationLoading}
            reason={tSafe("sales.new.addItemToContinue", "Add an item to continue")}
            saveLabel={t("save")}
            cancelLabel={tc("cancel")}
            onSave={() => void submit()}
            onCancel={() => router.push("/sales")}
          />
        }
      >
          <FormSection title={t("linesTitle")} fullWidth>
              <div className="relative">
                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
                <Input value={productSearch} onChange={(event) => setProductSearch(event.target.value)} placeholder={t("productSearch")} className="ps-9" disabled={!locationId} />
                {searching ? <Loader2 className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-ink-3" /> : null}
                {productResults.length > 0 ? (
                  <div className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-control border border-border bg-card shadow-e2">
                    {productResults.map((product) =>
                      product.variants.length > 0 ? (
                        product.variants.map((variant) => (
                          <button key={variant._id} type="button" className="flex w-full items-center justify-between px-3 py-2 text-start text-small hover:bg-muted" onClick={() => addLine(product, variant)}>
                            <span>
                              {product.name} · {variant.name}
                              <span className="ms-2 text-caption text-ink-3">{t("onHand", { qty: variant.stock })}</span>
                            </span>
                            <span className="tabular-nums">{fp(variant.price)}</span>
                          </button>
                        ))
                      ) : (
                        <button key={product._id} type="button" className="flex w-full items-center justify-between px-3 py-2 text-start text-small hover:bg-muted" onClick={() => addLine(product)}>
                          <span className="min-w-0">
                            {product.name}
                            {product.combo ? (
                              <>
                                <span className="ms-2 rounded-full bg-action-soft px-1.5 py-0.5 text-micro font-medium text-action-ink">{tSafe("catalog.productForm.kindCombo", "Combo")}</span>
                                <span className="ms-2 text-caption text-ink-3">
                                  {product.combo.canMake === null ? tSafe("catalog.combo.noLimit", "No stock limit") : tSafe("catalog.combo.canMake", "{count} can be made", { count: product.combo.canMake })}
                                </span>
                                <span className="block truncate text-caption text-ink-3">{comboPartsLine(product.combo.items)}</span>
                              </>
                            ) : (
                              <span className="ms-2 text-caption text-ink-3">{t("onHand", { qty: product.stock })}</span>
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
                <p className="text-small text-ink-2">{t("noLines")}</p>
              ) : (
                <div className="divide-y divide-border">
                  {lines.map((line) => (
                    <div key={line.id} className="flex flex-wrap items-center gap-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-small font-medium">
                          {line.name}
                          {line.combo ? <span className="ms-2 rounded-full bg-action-soft px-1.5 py-0.5 text-micro font-medium text-action-ink">{tSafe("catalog.productForm.kindCombo", "Combo")}</span> : null}
                          {line.quotation ? (
                            <span className="ms-2 rounded-full bg-status-info-soft px-1.5 py-0.5 text-micro font-medium text-status-info-ink" title={tq("lineHint", { qty: line.quotation.qty, unit: line.unit })}>
                              {line.quotation.locked ? tq("lineQuoted") : tq("lineFromQuotation")}
                            </span>
                          ) : null}
                          {line.quotation?.discount ? (
                            <span className="ms-2 inline-flex items-center gap-1 rounded-full bg-status-success-soft px-1.5 py-0.5 text-micro font-medium text-status-success-ink">
                              <Tag className="h-2.5 w-2.5" />
                              {line.quotation.discount.type === "percent" ? tq("percentOff", { value: line.quotation.discount.value }) : tq("amountOff", { amount: fp(line.quotation.discount.value) })}
                            </span>
                          ) : null}
                        </div>
                        {line.combo?.parts ? <div className="truncate text-caption text-ink-3">{line.combo.parts}</div> : null}
                        {line.packing && !line.quotation ? (
                          <LineUnitPicker
                            className="mt-1 h-7 w-44 text-xs"
                            baseUnit={line.packing.unit}
                            choices={line.packing.choices}
                            value={line.pack?.id ?? null}
                            onChange={(packUnitId) => setLinePack(line.id, packUnitId)}
                          />
                        ) : null}
                        {line.price !== line.listPrice ? (
                          <div className="text-caption text-ink-3 line-through">{fp(line.listPrice)}</div>
                        ) : line.shelfPrice !== undefined && line.shelfPrice !== line.listPrice ? (
                          <div className="text-caption text-ink-3 line-through" title={tSafe("sales.new.shelfPrice", "Shelf price")}>
                            {fp(line.shelfPrice)}
                          </div>
                        ) : null}
                      </div>
                      <div className="flex items-center rounded-full border px-1">
                        <button type="button" className="p-1" onClick={() => setLine(line.id, { qty: Math.max(line.decimals > 0 ? 0.001 : 1, line.qty - 1) })} aria-label={t("less")}>
                          <Minus className="h-3 w-3" />
                        </button>
                        <input
                          type="number"
                          inputMode="decimal"
                          step={line.decimals > 0 ? 1 / 10 ** line.decimals : 1}
                          min={0}
                          value={line.qty}
                          max={line.quotation?.qty}
                          onChange={(event) => setLine(line.id, { qty: capQuoted(line, Math.max(0, Number(event.target.value) || 0)) })}
                          className="w-16 bg-transparent text-center text-small tabular-nums outline-none"
                          aria-label={t("qty")}
                        />
                        <button
                          type="button"
                          className="p-1 disabled:opacity-30"
                          onClick={() => setLine(line.id, { qty: capQuoted(line, line.qty + 1) })}
                          disabled={Boolean(line.quotation) && line.qty >= line.quotation!.qty}
                          aria-label={t("more")}
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      <Input
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min={0}
                        value={line.price}
                        // A combo sells at its own price (P7); a quoted line at its quoted one (quotation P1).
                        disabled={!can.overridePrice || Boolean(line.combo) || Boolean(line.quotation?.locked)}
                        title={line.combo ? t("comboOwnPrice") : line.quotation?.locked ? tq("priceLocked") : undefined}
                        onChange={(event) => setLine(line.id, { price: Math.max(0, Number(event.target.value) || 0) })}
                        className="w-28 text-end tabular-nums"
                        aria-label={t("price")}
                      />
                      <div className="w-24 text-end text-small font-semibold tabular-nums">{fp(quantizeToCurrency(line.price * line.qty, currency))}</div>
                      <Button variant="quiet" size="icon" className="h-8 w-8" onClick={() => setLines((prev) => prev.filter((row) => row.id !== line.id))} aria-label={tc("delete")}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex justify-end text-small">
                <span className="text-ink-3">{t("subtotal")}</span>
                <span className="ms-3 font-semibold tabular-nums">{fp(subtotal)}</span>
              </div>
              {fromQuotation?.discount ? (
                <div className="flex justify-end text-small">
                  <span className="text-ink-3">{tq("saleDiscount")}</span>
                  <span className="ms-3 tabular-nums text-status-success-ink">
                    {fromQuotation.discount.type === "percent" ? tq("percentOff", { value: fromQuotation.discount.value }) : tq("amountOff", { amount: fp(fromQuotation.discount.value) })}
                  </span>
                </div>
              ) : null}
              {fromQuotation ? (
                <div className="flex justify-end text-small">
                  <span className="text-ink-3">{tq("quotedTotal")}</span>
                  <span className="ms-3 tabular-nums">{fp(fromQuotation.quoted.total)}</span>
                </div>
              ) : null}
              {fromQuotation ? (
                <div className="flex justify-end text-small" data-testid="sale-quotation-total">
                  <span className="text-ink-3">{tq("saleTotal")}</span>
                  <span className="ms-3 font-semibold tabular-nums">{quotationTotal === null ? "…" : fp(quotationTotal)}</span>
                </div>
              ) : null}
              <p className="text-caption text-ink-3">{t("totalsHint")}</p>
          </FormSection>

          <FormSection title={t("paymentTitle")} fullWidth>
              {pointsOn && customer && (customer.loyaltyPoints ?? 0) > 0 ? (
                <BackofficeLoyaltyPayment key={customer._id} customerId={customer._id} payable={pointsPayable} otherPaid={tendersPaid} currency={currency} fp={fp} onChange={setPoints} />
              ) : null}
              {tenders.map((tender, index) => (
                <div key={index} className="flex flex-wrap items-center gap-2">
                  <NativeSelect value={tender.kind} onChange={(event) => setTenders((prev) => prev.map((row, i) => (i === index ? { ...row, kind: event.target.value as TenderKind } : row)))} aria-label={t("tenderKind")}>
                    {kinds.map((kind) => (
                      <option key={kind.kind} value={kind.kind}>
                        {tenderLabel(kind.kind)}
                      </option>
                    ))}
                  </NativeSelect>
                  <Input type="number" inputMode="decimal" step="any" min={0} value={tender.amount} onChange={(event) => setTenders((prev) => prev.map((row, i) => (i === index ? { ...row, amount: event.target.value } : row)))} className="w-32 text-end tabular-nums" placeholder={t("amount")} aria-label={t("amount")} />
                  {kinds.find((kind) => kind.kind === tender.kind)?.reference ? (
                    <Input value={tender.reference} onChange={(event) => setTenders((prev) => prev.map((row, i) => (i === index ? { ...row, reference: event.target.value } : row)))} className="w-40" placeholder={t("reference")} aria-label={t("reference")} />
                  ) : null}
                  <Button variant="quiet" size="icon" className="h-8 w-8" onClick={() => setTenders((prev) => prev.filter((_, i) => i !== index))} aria-label={tc("delete")}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button variant="secondary" size="sm" disabled={kinds.length === 0} onClick={() => setTenders((prev) => [...prev, { kind: kinds[0]!.kind, amount: String(Math.max(0, quantizeToCurrency((quotationQuote ? (kinds[0]!.cash ? quotationQuote.cashTotal : quotationQuote.total) : subtotal) - paid, currency))), reference: "" }])}>
                <Plus className="me-1 h-4 w-4" />
                {t("addTender")}
              </Button>
              <div className="flex justify-end text-small">
                <span className="text-ink-3">{t("paid")}</span>
                <span className="ms-3 font-semibold tabular-nums">{fp(paid)}</span>
              </div>
              <div className="space-y-1">
                <Label>{t("restLabel")}</Label>
                <NativeSelect value={rest} onChange={(event) => setRest(event.target.value as typeof rest)}>
                  <option value="none">{t("rest.none")}</option>
                  {can.credit ? <option value="credit">{t("rest.credit")}</option> : null}
                  {can.deposit ? <option value="deposit">{t("rest.deposit")}</option> : null}
                </NativeSelect>
                <p className="text-caption text-ink-3">{t("restHint")}</p>
              </div>
          </FormSection>

          <FormSection title={t("noteTitle")} fullWidth>
              <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} placeholder={t("notePlaceholder")} />
          </FormSection>
      </FormLayout>
    </div>
  );
}
