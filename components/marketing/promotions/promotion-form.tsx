"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { X } from "@/components/icons/i/x";
import { ChoiceChips as Chips } from "@/components/common/choice-chips";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { PROMOTION_TYPES, type PromotionEligibility, type PromotionItems, type PromotionType } from "@/lib/marketing/marketing-values";
import { promotionErrorKey } from "@/lib/marketing/promotions/promotion-rules";
import type { PromotionView } from "@/lib/marketing/promotions/promotions";
import { dayEndIso, dayStartIso, lastDayOf, startDayOf } from "@/components/marketing/coupons/coupon-summary";
import { promotionTypeLabel, weekdayName, type PromotionOptions } from "./promotion-summary";

type WhoKind = "everyone" | "tiers" | "groups";
type OffType = "percent" | "amount";
type ItemKey = "productIds" | "categoryIds" | "brandIds";

interface Draft {
  name: string;
  receiptLabel: string;
  type: PromotionType;
  buyQty: number | undefined;
  getQty: number | undefined;
  getPercent: number | undefined;
  minQty: number | undefined;
  minSpend: number | undefined;
  offType: OffType;
  offValue: number | undefined;
  priceMode: "price" | "percent";
  price: number | undefined;
  percentOff: number | undefined;
  targets: Required<PromotionItems>;
  excludes: Required<PromotionItems>;
  locationIds: string[];
  who: WhoKind;
  tiers: string[];
  groups: string[];
  startDay: string;
  lastDay: string;
  /** Empty: every day. */
  days: number[];
  from: string;
  to: string;
  isActive: boolean;
}

const items = (value: PromotionItems | undefined): Required<PromotionItems> => ({
  productIds: value?.productIds ?? [],
  categoryIds: value?.categoryIds ?? [],
  brandIds: value?.brandIds ?? [],
});

function draftOf(promotion: PromotionView | null): Draft {
  const rules = (promotion?.rules ?? {}) as Record<string, unknown>;
  const off = (rules.off ?? {}) as { type?: OffType; value?: number };
  const num = (value: unknown) => (typeof value === "number" ? value : undefined);
  const eligibility = promotion?.eligibility ?? { everyone: true };
  return {
    name: promotion?.name ?? "",
    receiptLabel: promotion && promotion.receiptLabel !== promotion.name ? promotion.receiptLabel : "",
    type: promotion?.type ?? "price",
    buyQty: num(rules.buyQty) ?? 2,
    getQty: num(rules.getQty) ?? 1,
    getPercent: num(rules.percentOff) ?? 100,
    minQty: num(rules.minQty),
    minSpend: num(rules.minSpend),
    offType: off.type ?? "percent",
    offValue: num(off.value),
    priceMode: num(rules.price) !== undefined ? "price" : "percent",
    price: num(rules.price),
    percentOff: num(rules.percentOff),
    targets: items(promotion?.targets),
    excludes: items(promotion?.excludes),
    locationIds: promotion?.locationIds ?? [],
    who: "tiers" in eligibility ? "tiers" : "groups" in eligibility ? "groups" : "everyone",
    tiers: "tiers" in eligibility ? eligibility.tiers : [],
    groups: "groups" in eligibility ? eligibility.groups : [],
    startDay: startDayOf(promotion?.startsAt ?? null),
    lastDay: lastDayOf(promotion?.endsAt ?? null),
    days: promotion?.schedule?.days ?? [],
    from: promotion?.schedule?.from ?? "",
    to: promotion?.schedule?.to ?? "",
    isActive: promotion?.isActive ?? true,
  };
}

function rulesOf(draft: Draft): Record<string, unknown> {
  const off = { type: draft.offType, value: draft.offValue };
  switch (draft.type) {
    case "buy_x_get_y":
      return { buyQty: draft.buyQty, getQty: draft.getQty, percentOff: draft.getPercent ?? 100 };
    case "quantity":
      return { minQty: draft.minQty, off };
    case "spend":
      return { minSpend: draft.minSpend, off };
    case "price":
      return draft.priceMode === "price" ? { price: draft.price } : { percentOff: draft.percentOff };
  }
}

function eligibilityOf(draft: Draft): PromotionEligibility {
  if (draft.who === "tiers") return { tiers: draft.tiers };
  if (draft.who === "groups") return { groups: draft.groups };
  return { everyone: true };
}

function ruleReady(draft: Draft): boolean {
  const positive = (value: number | undefined) => (value ?? 0) > 0;
  switch (draft.type) {
    case "buy_x_get_y":
      return positive(draft.buyQty) && positive(draft.getQty) && positive(draft.getPercent);
    case "quantity":
      return positive(draft.minQty) && positive(draft.offValue);
    case "spend":
      return positive(draft.minSpend) && positive(draft.offValue);
    case "price":
      return draft.priceMode === "price" ? draft.price !== undefined && draft.price >= 0 : positive(draft.percentOff);
  }
}

/** Picked names as removable chips, and a searchable list to add one more. */
function PickList({
  label,
  placeholder,
  ids,
  nameOf,
  choices,
  onChange,
  onSearch,
  emptyText,
  testId,
}: {
  label: string;
  placeholder: string;
  ids: string[];
  nameOf: (id: string) => string;
  choices: { value: string; label: string }[];
  onChange: (next: string[]) => void;
  onSearch?: (query: string) => void;
  emptyText: string;
  testId: string;
}) {
  return (
    <div className="space-y-1.5" data-testid={testId}>
      <SearchableSelect
        ariaLabel={label}
        modal
        options={choices.filter((choice) => !ids.includes(choice.value))}
        value=""
        onValueChange={(value) => {
          if (value && !ids.includes(value)) onChange([...ids, value]);
        }}
        placeholder={placeholder}
        searchPlaceholder={placeholder}
        emptyText={emptyText}
        onSearch={onSearch}
      />
      {ids.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {ids.map((id) => (
            <span key={id} className="bg-muted inline-flex max-w-full items-center gap-1 rounded-full py-0.5 ps-2.5 pe-1 text-xs">
              <span className="truncate">{nameOf(id)}</span>
              <button type="button" className="text-muted-foreground hover:text-foreground rounded-full p-0.5" onClick={() => onChange(ids.filter((entry) => entry !== id))} aria-label={`${label}: ${nameOf(id)}`}>
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Making or changing an automatic offer (docs/CRM_PLAN.md P38): its type and
 * rule, the items it covers and leaves out, who and which branches it is
 * for, its dates, days and hours, and what the receipt calls it. The server
 * checks it as a whole (lib/marketing/promotions/promotion-rules.ts) and says
 * what to fix.
 */
export function PromotionForm({
  promotion,
  options,
  currencySymbol,
  onClose,
  onSaved,
}: {
  promotion: PromotionView | null;
  options: PromotionOptions;
  currencySymbol: string;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [draft, setDraft] = useState<Draft>(() => draftOf(promotion));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const keyRef = useRef(crypto.randomUUID());
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const setItems = (side: "targets" | "excludes", key: ItemKey, ids: string[]) => setDraft((current) => ({ ...current, [side]: { ...current[side], [key]: ids } }));

  // The products by name: those the offer names, and those a search found.
  const [productNames, setProductNames] = useState<Record<string, string>>({});
  const [productChoices, setProductChoices] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    const named = [...(promotion?.targets.productIds ?? []), ...(promotion?.excludes.productIds ?? [])];
    if (named.length === 0) return;
    void apiClient
      .get<{ items: { id: string; name: string; sku: string | null }[] }>("/api/marketing/promotions/products", { query: { ids: named.join(",") } })
      .then((answer) => setProductNames((current) => ({ ...current, ...Object.fromEntries(answer.items.map((item) => [item.id, item.name])) })))
      .catch(() => undefined);
  }, [promotion]);
  const searchId = useRef(0);
  const searchProducts = useCallback((query: string) => {
    const id = ++searchId.current;
    if (!query.trim()) {
      setProductChoices([]);
      return;
    }
    void apiClient
      .get<{ items: { id: string; name: string; sku: string | null }[] }>("/api/marketing/promotions/products", { query: { search: query.trim() } })
      .then((answer) => {
        if (id !== searchId.current) return;
        setProductNames((current) => ({ ...current, ...Object.fromEntries(answer.items.map((item) => [item.id, item.name])) }));
        setProductChoices(answer.items.map((item) => ({ value: item.id, label: item.sku ? `${item.name} · ${item.sku}` : item.name })));
      })
      .catch(() => undefined);
  }, []);

  const gone = tSafe("marketing.promotions.gone", "(deleted)");
  const nameIn = (list: Array<{ id: string; name: string }>) => (id: string) => list.find((entry) => entry.id === id)?.name ?? gone;
  const whoMissing = (draft.who === "tiers" && draft.tiers.length === 0) || (draft.who === "groups" && draft.groups.length === 0);
  const hoursHalf = Boolean(draft.from) !== Boolean(draft.to);
  const ready = Boolean(draft.name.trim()) && ruleReady(draft) && !whoMissing && !hoursHalf;

  const save = async () => {
    if (!ready) return;
    setSaving(true);
    setErrors({});
    const pick = (value: Required<PromotionItems>) => Object.fromEntries(Object.entries(value).filter(([, ids]) => ids.length > 0));
    const schedule = draft.days.length > 0 || (draft.from && draft.to) ? { ...(draft.days.length > 0 ? { days: draft.days } : {}), ...(draft.from && draft.to ? { from: draft.from, to: draft.to } : {}) } : null;
    const body = {
      name: draft.name.trim(),
      receiptLabel: draft.receiptLabel.trim() || null,
      type: draft.type,
      rules: rulesOf(draft),
      targets: pick(draft.targets),
      excludes: pick(draft.excludes),
      locationIds: draft.locationIds.length > 0 ? draft.locationIds : null,
      eligibility: eligibilityOf(draft),
      startsAt: draft.startDay ? dayStartIso(draft.startDay) : null,
      endsAt: draft.lastDay ? dayEndIso(draft.lastDay) : null,
      schedule,
      isActive: draft.isActive,
    };
    const headers = { "Idempotency-Key": `promotion-${keyRef.current}` };
    try {
      if (promotion) await apiClient.patch(`/api/marketing/promotions/${promotion.id}`, body, { headers });
      else await apiClient.post("/api/marketing/promotions", body, { headers });
      toast.success(tSafe("marketing.promotions.saved", "Promotion saved"));
      await onSaved();
    } catch (error) {
      if (isKeptRefusal(error)) keyRef.current = crypto.randomUUID();
      const fields = error instanceof ApiClientError ? (error.errors as Record<string, string[]> | undefined) : undefined;
      if (fields) {
        setErrors(
          Object.fromEntries(
            Object.entries(fields).map(([key, list]) => {
              const message = list[0] ?? "";
              const wordKey = promotionErrorKey(message);
              return [key.split(".")[0]!, wordKey ? tSafe(wordKey, message) : message];
            }),
          ),
        );
      }
      toast.error(describeApiError(error, tSafe("marketing.promotions.saveFailed", "The promotion was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const fieldError = (key: string) => (errors[key] ? <p className="text-status-danger-ink text-xs">{errors[key]}</p> : null);
  const offFields = (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="promotion-off-type">{tSafe("marketing.promotions.form.offType", "What comes off")}</Label>
        <NativeSelect id="promotion-off-type" value={draft.offType} onChange={(event) => set("offType", event.target.value as OffType)}>
          <option value="percent">{tSafe("marketing.promotions.form.offPercent", "A percentage")}</option>
          <option value="amount">{tSafe("marketing.promotions.form.offAmount", "An amount")}</option>
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="promotion-off-value">
          {draft.offType === "percent"
            ? tSafe("marketing.promotions.form.percent", "Percent")
            : draft.type === "quantity"
              ? tSafe("marketing.promotions.form.amountEach", "Amount off each ({symbol})", { symbol: currencySymbol })
              : tSafe("marketing.promotions.form.amount", "Amount ({symbol})", { symbol: currencySymbol })}
        </Label>
        <NumberInput id="promotion-off-value" value={draft.offValue} min={0} max={draft.offType === "percent" ? 100 : undefined} onValueChange={(value) => set("offValue", value)} />
      </div>
    </>
  );
  const itemPickers = (side: "targets" | "excludes") => (
    <div className="grid gap-3 sm:grid-cols-3">
      <PickList
        testId={`promotion-${side}-products`}
        label={tSafe("marketing.promotions.form.products", "Products")}
        placeholder={tSafe("marketing.promotions.form.findProduct", "Find a product")}
        emptyText={tSafe("marketing.promotions.form.typeToFind", "Type a name, SKU or barcode")}
        ids={draft[side].productIds}
        nameOf={(id) => productNames[id] ?? "…"}
        choices={productChoices}
        onSearch={searchProducts}
        onChange={(ids) => setItems(side, "productIds", ids)}
      />
      <PickList
        testId={`promotion-${side}-categories`}
        label={tSafe("marketing.promotions.form.categories", "Categories")}
        placeholder={tSafe("marketing.promotions.form.addCategory", "Add a category")}
        emptyText={tSafe("marketing.promotions.form.noMatch", "Nothing matches")}
        ids={draft[side].categoryIds}
        nameOf={nameIn(options.categories)}
        choices={options.categories.map((entry) => ({ value: entry.id, label: entry.name }))}
        onChange={(ids) => setItems(side, "categoryIds", ids)}
      />
      <PickList
        testId={`promotion-${side}-brands`}
        label={tSafe("marketing.promotions.form.brands", "Brands")}
        placeholder={tSafe("marketing.promotions.form.addBrand", "Add a brand")}
        emptyText={tSafe("marketing.promotions.form.noMatch", "Nothing matches")}
        ids={draft[side].brandIds}
        nameOf={nameIn(options.brands)}
        choices={options.brands.map((entry) => ({ value: entry.id, label: entry.name }))}
        onChange={(ids) => setItems(side, "brandIds", ids)}
      />
    </div>
  );

  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-h-[90vh] grid-cols-1 overflow-y-auto sm:max-w-3xl" data-testid="promotion-form">
        <DialogHeader>
          <DialogTitle>{promotion ? tSafe("marketing.promotions.editTitle", "Edit promotion") : tSafe("marketing.promotions.add", "New promotion")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "marketing.promotions.form.hint",
              "The till applies it by itself, offline too, when its items are in the cart. A line takes one offer, the better one for the customer; never a gift card, a combo or a line the cashier discounted.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="promotion-name">{tSafe("marketing.promotions.form.name", "Name")}</Label>
            <Input id="promotion-name" value={draft.name} maxLength={120} onChange={(event) => set("name", event.target.value)} placeholder={tSafe("marketing.promotions.form.namePlaceholder", "Friday happy hour")} />
            {fieldError("name")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="promotion-label">{tSafe("marketing.promotions.form.receiptLabel", "Name on the receipt (optional)")}</Label>
            <Input id="promotion-label" value={draft.receiptLabel} maxLength={60} onChange={(event) => set("receiptLabel", event.target.value)} placeholder={draft.name || tSafe("marketing.promotions.form.receiptLabelPlaceholder", "Happy hour")} />
            <p className="text-muted-foreground text-xs">{tSafe("marketing.promotions.form.receiptLabelHint", "What the receipt and the customer's screen call it. Empty: its name.")}</p>
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="promotion-type">{tSafe("marketing.promotions.form.type", "Kind of offer")}</Label>
            <NativeSelect id="promotion-type" value={draft.type} onChange={(event) => set("type", event.target.value as PromotionType)}>
              {PROMOTION_TYPES.map((type) => (
                <option key={type} value={type}>
                  {promotionTypeLabel(type, tSafe)}
                </option>
              ))}
            </NativeSelect>
          </div>

          {draft.type === "buy_x_get_y" ? (
            <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="promotion-buy">{tSafe("marketing.promotions.form.buyQty", "Buy")}</Label>
                <NumberInput id="promotion-buy" value={draft.buyQty} min={1} max={100} normalize={Math.trunc} onValueChange={(value) => set("buyQty", value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="promotion-get">{tSafe("marketing.promotions.form.getQty", "Get")}</Label>
                <NumberInput id="promotion-get" value={draft.getQty} min={1} max={100} normalize={Math.trunc} onValueChange={(value) => set("getQty", value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="promotion-get-percent">{tSafe("marketing.promotions.form.getPercent", "Off those (%)")}</Label>
                <NumberInput id="promotion-get-percent" value={draft.getPercent} min={1} max={100} onValueChange={(value) => set("getPercent", value)} />
                <p className="text-muted-foreground text-xs">{tSafe("marketing.promotions.form.getPercentHint", "100: free. The cheapest items in the deal are the ones that come off.")}</p>
              </div>
            </div>
          ) : null}
          {draft.type === "quantity" ? (
            <>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="promotion-min-qty">{tSafe("marketing.promotions.form.minQty", "When they buy at least")}</Label>
                <NumberInput id="promotion-min-qty" value={draft.minQty} min={0} onValueChange={(value) => set("minQty", value)} />
                <p className="text-muted-foreground text-xs">{tSafe("marketing.promotions.form.minQtyHint", "Of the offer's items together; then each of them gets the discount.")}</p>
              </div>
              {offFields}
            </>
          ) : null}
          {draft.type === "spend" ? (
            <>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="promotion-min-spend">{tSafe("marketing.promotions.form.minSpend", "When the items come to at least ({symbol})", { symbol: currencySymbol })}</Label>
                <NumberInput id="promotion-min-spend" value={draft.minSpend} min={0} onValueChange={(value) => set("minSpend", value)} />
              </div>
              {offFields}
            </>
          ) : null}
          {draft.type === "price" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="promotion-price-mode">{tSafe("marketing.promotions.form.priceMode", "Sale price")}</Label>
                <NativeSelect id="promotion-price-mode" value={draft.priceMode} onChange={(event) => set("priceMode", event.target.value as Draft["priceMode"])}>
                  <option value="price">{tSafe("marketing.promotions.form.priceFixed", "A price each")}</option>
                  <option value="percent">{tSafe("marketing.promotions.form.pricePercent", "A percentage off")}</option>
                </NativeSelect>
              </div>
              <div className="space-y-1.5">
                {draft.priceMode === "price" ? (
                  <>
                    <Label htmlFor="promotion-price">{tSafe("marketing.promotions.form.price", "Price ({symbol})", { symbol: currencySymbol })}</Label>
                    <NumberInput id="promotion-price" value={draft.price} min={0} onValueChange={(value) => set("price", value)} />
                  </>
                ) : (
                  <>
                    <Label htmlFor="promotion-percent">{tSafe("marketing.promotions.form.percent", "Percent")}</Label>
                    <NumberInput id="promotion-percent" value={draft.percentOff} min={0} max={100} onValueChange={(value) => set("percentOff", value)} />
                  </>
                )}
              </div>
            </>
          ) : null}
          {errors.rules ? <div className="sm:col-span-2">{fieldError("rules")}</div> : null}

          <div className="space-y-2 sm:col-span-2">
            <Label>{tSafe("marketing.promotions.form.items", "Items it covers")}</Label>
            <p className="text-muted-foreground text-xs">{tSafe("marketing.promotions.form.itemsHint", "Nothing chosen: every item. A category takes in the ones under it.")}</p>
            {itemPickers("targets")}
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label>{tSafe("marketing.promotions.form.excludes", "Items it leaves out (optional)")}</Label>
            {itemPickers("excludes")}
          </div>

          <div className="space-y-2">
            <Label htmlFor="promotion-who">{tSafe("marketing.promotions.form.who", "Who gets it")}</Label>
            <NativeSelect id="promotion-who" value={draft.who} onChange={(event) => set("who", event.target.value as WhoKind)}>
              <option value="everyone">{tSafe("marketing.promotions.who.everyone", "Everyone")}</option>
              {options.tiers.length > 0 ? <option value="tiers">{tSafe("marketing.promotions.form.whoTiers", "Customers of some tiers")}</option> : null}
              {options.groups.length > 0 ? <option value="groups">{tSafe("marketing.promotions.form.whoGroups", "Customers of some groups")}</option> : null}
            </NativeSelect>
            {draft.who === "tiers" ? (
              <>
                <Chips label={tSafe("marketing.promotions.form.whoTiers", "Customers of some tiers")} choices={options.tiers.map((name) => ({ value: name, label: name }))} value={draft.tiers} onChange={(next) => set("tiers", next)} />
                {!options.loyaltyEnabled ? (
                  <p className="text-xs text-status-warning-ink">{tSafe("marketing.promotions.form.loyaltyOff", "Loyalty is switched off: nobody has a tier, so nobody gets this offer until it is on.")}</p>
                ) : null}
              </>
            ) : null}
            {draft.who === "groups" ? (
              <Chips label={tSafe("marketing.promotions.form.whoGroups", "Customers of some groups")} choices={options.groups.map((group) => ({ value: group.id, label: group.name }))} value={draft.groups} onChange={(next) => set("groups", next)} />
            ) : null}
            {draft.who !== "everyone" ? <p className="text-muted-foreground text-xs">{tSafe("marketing.promotions.form.needsCustomer", "The till applies it once the customer is on the sale.")}</p> : null}
            {fieldError("eligibility")}
          </div>
          <div className="space-y-2">
            <Label>{tSafe("marketing.promotions.form.branches", "Branches")}</Label>
            <Chips
              label={tSafe("marketing.promotions.form.branches", "Branches")}
              choices={options.locations.map((entry) => ({ value: entry.id, label: entry.name }))}
              value={draft.locationIds}
              onChange={(next) => set("locationIds", next)}
            />
            <p className="text-muted-foreground text-xs">{tSafe("marketing.promotions.form.branchesHint", "None chosen: every branch.")}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="promotion-start">{tSafe("marketing.promotions.form.startDay", "First day (optional)")}</Label>
            <DateField id="promotion-start" value={draft.startDay} onChange={(value) => set("startDay", value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="promotion-end">{tSafe("marketing.promotions.form.lastDay", "Last day (optional)")}</Label>
            <DateField id="promotion-end" value={draft.lastDay} onChange={(value) => set("lastDay", value)} />
            {fieldError("endsAt")}
          </div>

          <div className="space-y-2 sm:col-span-2">
            <Label>{tSafe("marketing.promotions.form.days", "Days of the week (optional)")}</Label>
            <Chips
              label={tSafe("marketing.promotions.form.days", "Days of the week (optional)")}
              choices={[0, 1, 2, 3, 4, 5, 6].map((day) => ({ value: String(day), label: weekdayName(day, locale) }))}
              value={draft.days.map(String)}
              onChange={(next) => set("days", next.map(Number).sort((a, b) => a - b))}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="promotion-from" className="text-muted-foreground font-normal">
                {tSafe("marketing.promotions.form.from", "From")}
              </Label>
              <Input id="promotion-from" type="time" className="w-32" value={draft.from} onChange={(event) => set("from", event.target.value)} data-testid="promotion-from" />
              <Label htmlFor="promotion-to" className="text-muted-foreground font-normal">
                {tSafe("marketing.promotions.form.to", "to")}
              </Label>
              <Input id="promotion-to" type="time" className="w-32" value={draft.to} onChange={(event) => set("to", event.target.value)} data-testid="promotion-to" />
            </div>
            <p className="text-muted-foreground text-xs">
              {hoursHalf
                ? tSafe("marketing.promotions.form.hoursBoth", "Give both times, or neither.")
                : tSafe("marketing.promotions.form.daysHint", "In the business's time zone. Nothing chosen: every day, all day. A time past midnight (22:00 to 02:00) runs into the next day.")}
            </p>
            {fieldError("schedule")}
          </div>

          <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 sm:col-span-2">
            <span className="text-sm">
              <span className="font-medium">{tSafe("marketing.promotions.form.active", "On")}</span>
              <span className="text-muted-foreground block text-xs">{tSafe("marketing.promotions.form.activeHint", "Off, the till stops applying it; sales that had it keep it.")}</span>
            </span>
            <Switch checked={draft.isActive} onCheckedChange={(checked) => set("isActive", checked)} />
          </label>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={!ready || saving} data-testid="promotion-save">
            {saving ? <Loader2 className="me-1.5 size-4 animate-spin" aria-hidden /> : null}
            {tSafe("marketing.promotions.save", "Save promotion")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
