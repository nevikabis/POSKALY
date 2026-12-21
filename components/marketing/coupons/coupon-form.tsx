"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Wand2 } from "@/components/icons/i/wand-2";
import { ChoiceChips as Chips } from "@/components/common/choice-chips";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { normalizeCouponCode, SHARED_CODE_LENGTH } from "@/lib/marketing/coupons/coupon-rules";
import type { CouponView } from "@/lib/marketing/coupons/coupons";
import type { CouponEligibility } from "@/lib/marketing/marketing-values";
import { dayEndIso, dayStartIso, describeEligibility, lastDayOf, startDayOf, suggestCouponCode, type CouponOptions } from "./coupon-summary";

type WhoKind = "everyone" | "tiers" | "groups" | "segmentId" | "campaignId";

interface Draft {
  name: string;
  code: string;
  type: "percent" | "amount";
  value: number | undefined;
  maxDiscount: number | undefined;
  minSpend: number | undefined;
  startDay: string;
  lastDay: string;
  totalLimit: number | undefined;
  perCustomerLimit: number | undefined;
  who: WhoKind;
  tiers: string[];
  groups: string[];
  segmentId: string;
  isActive: boolean;
}

function draftOf(coupon: CouponView | null): Draft {
  const eligibility = coupon?.eligibility ?? { everyone: true };
  return {
    name: coupon?.name ?? "",
    code: coupon?.code ?? "",
    type: coupon?.type ?? "percent",
    value: coupon?.value,
    maxDiscount: coupon?.maxDiscount ?? undefined,
    minSpend: coupon?.minSpend || undefined,
    startDay: startDayOf(coupon?.startsAt ?? null),
    lastDay: lastDayOf(coupon?.endsAt ?? null),
    totalLimit: coupon?.totalLimit ?? undefined,
    perCustomerLimit: coupon?.perCustomerLimit ?? undefined,
    who: (Object.keys(eligibility)[0] as WhoKind) ?? "everyone",
    tiers: "tiers" in eligibility ? eligibility.tiers : [],
    groups: "groups" in eligibility ? eligibility.groups : [],
    segmentId: "segmentId" in eligibility ? eligibility.segmentId : "",
    isActive: coupon?.isActive ?? true,
  };
}

function eligibilityOf(draft: Draft, current: CouponEligibility | undefined): CouponEligibility {
  switch (draft.who) {
    case "tiers":
      return { tiers: draft.tiers };
    case "groups":
      return { groups: draft.groups };
    case "segmentId":
      return { segmentId: draft.segmentId };
    case "campaignId":
      // Made by a campaign: kept as it is.
      return current ?? { everyone: true };
    default:
      return { everyone: true };
  }
}

/**
 * Making or changing a coupon (docs/CRM_PLAN.md §4.10): its name and shared
 * code, a percent or an amount off the sale, the dates it runs, its minimum,
 * its limits and who may use it. The server checks it as a whole
 * (lib/marketing/coupons/coupon-rules.ts) and says what to fix.
 */
export function CouponForm({
  coupon,
  options,
  currencySymbol,
  onClose,
  onSaved,
}: {
  coupon: CouponView | null;
  options: CouponOptions;
  currencySymbol: string;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [draft, setDraft] = useState<Draft>(() => draftOf(coupon));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const keyRef = useRef(crypto.randomUUID());
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));

  const codeLength = normalizeCouponCode(draft.code).length;
  const codeProblem =
    draft.code.trim() && (codeLength < SHARED_CODE_LENGTH.min || codeLength > SHARED_CODE_LENGTH.max)
      ? tSafe("marketing.coupons.form.codeLength", "Use {min} to {max} letters and digits", SHARED_CODE_LENGTH)
      : null;
  const whoMissing =
    (draft.who === "tiers" && draft.tiers.length === 0) ||
    (draft.who === "groups" && draft.groups.length === 0) ||
    (draft.who === "segmentId" && !draft.segmentId);
  const ready = Boolean(draft.name.trim()) && (draft.value ?? 0) > 0 && !codeProblem && !whoMissing;

  const save = async () => {
    if (!ready) return;
    setSaving(true);
    setErrors({});
    const body = {
      name: draft.name.trim(),
      code: draft.code.trim() ? draft.code : null,
      type: draft.type,
      value: draft.value,
      maxDiscount: draft.type === "percent" ? (draft.maxDiscount ?? null) : null,
      minSpend: draft.minSpend ?? 0,
      startsAt: draft.startDay ? dayStartIso(draft.startDay) : null,
      endsAt: draft.lastDay ? dayEndIso(draft.lastDay) : null,
      totalLimit: draft.totalLimit ?? null,
      perCustomerLimit: draft.perCustomerLimit ?? null,
      eligibility: eligibilityOf(draft, coupon?.eligibility),
      isActive: draft.isActive,
    };
    const headers = { "Idempotency-Key": `coupon-${keyRef.current}` };
    try {
      if (coupon) await apiClient.patch(`/api/marketing/coupons/${coupon.id}`, body, { headers });
      else await apiClient.post("/api/marketing/coupons", body, { headers });
      toast.success(tSafe("marketing.coupons.saved", "Coupon saved"));
      await onSaved();
    } catch (error) {
      if (isKeptRefusal(error)) keyRef.current = crypto.randomUUID();
      const fields = error instanceof ApiClientError ? (error.errors as Record<string, string[]> | undefined) : undefined;
      if (fields) setErrors(Object.fromEntries(Object.entries(fields).map(([key, list]) => [key.split(".")[0]!, list[0] ?? ""])));
      toast.error(describeApiError(error, tSafe("marketing.coupons.saveFailed", "The coupon was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const fieldError = (key: string) => (errors[key] ? <p className="text-status-danger-ink text-xs">{errors[key]}</p> : null);
  const whoChoices: { value: WhoKind; label: string }[] = [
    { value: "everyone", label: tSafe("marketing.coupons.who.everyone", "Everyone") },
    ...(options.tiers.length > 0 ? [{ value: "tiers" as const, label: tSafe("marketing.coupons.form.whoTiers", "Customers of some tiers") }] : []),
    ...(options.groups.length > 0 ? [{ value: "groups" as const, label: tSafe("marketing.coupons.form.whoGroups", "Customers of some groups") }] : []),
    ...(options.segments.length > 0 ? [{ value: "segmentId" as const, label: tSafe("marketing.coupons.form.whoSegment", "Customers of a segment") }] : []),
    ...(draft.who === "campaignId" ? [{ value: "campaignId" as const, label: tSafe("marketing.coupons.who.campaign", "Customers a campaign went to") }] : []),
  ];

  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-h-[90vh] grid-cols-1 overflow-y-auto sm:max-w-2xl" data-testid="coupon-form">
        <DialogHeader>
          <DialogTitle>{coupon ? tSafe("marketing.coupons.editTitle", "Edit coupon") : tSafe("marketing.coupons.add", "New coupon")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "marketing.coupons.form.hint",
              "A coupon is a discount on the whole sale that the customer gets with its code, at the till or on an invoice. It never comes off a gift card.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="coupon-name" required>{tSafe("marketing.coupons.form.name", "Name")}</Label>
            <Input id="coupon-name" value={draft.name} maxLength={120} onChange={(event) => set("name", event.target.value)} placeholder={tSafe("marketing.coupons.form.namePlaceholder", "Platinum weekend")} />
            {fieldError("name")}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="coupon-code">{tSafe("marketing.coupons.form.code", "Code")}</Label>
            <div className="flex gap-2">
              <Input
                id="coupon-code"
                value={draft.code}
                maxLength={30}
                className="font-mono uppercase"
                onChange={(event) => set("code", event.target.value.toUpperCase())}
                placeholder="PLAT10"
              />
              <Button type="button" variant="secondary" size="icon" onClick={() => set("code", suggestCouponCode())} aria-label={tSafe("marketing.coupons.form.makeCode", "Make a code")} title={tSafe("marketing.coupons.form.makeCode", "Make a code")}>
                <Wand2 className="size-4" aria-hidden />
              </Button>
            </div>
            {codeProblem ? <p className="text-status-danger-ink text-xs">{codeProblem}</p> : fieldError("code")}
            <p className="text-muted-foreground text-xs">
              {tSafe("marketing.coupons.form.codeHint", "Letters and digits; spaces and dashes are dropped. Empty: only the codes a campaign makes for each person work.")}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="coupon-type">{tSafe("marketing.coupons.form.type", "Discount")}</Label>
            <NativeSelect id="coupon-type" value={draft.type} onChange={(event) => set("type", event.target.value as Draft["type"])}>
              <option value="percent">{tSafe("marketing.coupons.form.typePercent", "Percent off the sale")}</option>
              <option value="amount">{tSafe("marketing.coupons.form.typeAmount", "Amount off the sale")}</option>
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="coupon-value" required>{draft.type === "percent" ? tSafe("marketing.coupons.form.percent", "Percent") : tSafe("marketing.coupons.form.amount", "Amount ({symbol})", { symbol: currencySymbol })}</Label>
            <NumberInput id="coupon-value" value={draft.value} min={0} max={draft.type === "percent" ? 100 : undefined} onValueChange={(value) => set("value", value)} />
            {fieldError("value")}
          </div>
          {draft.type === "percent" ? (
            <div className="space-y-1.5">
              <Label htmlFor="coupon-most">{tSafe("marketing.coupons.form.maxDiscount", "At most ({symbol}, optional)", { symbol: currencySymbol })}</Label>
              <NumberInput id="coupon-most" value={draft.maxDiscount} min={0} onValueChange={(value) => set("maxDiscount", value)} />
              {fieldError("maxDiscount")}
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="coupon-min">{tSafe("marketing.coupons.form.minSpend", "Smallest sale ({symbol}, optional)", { symbol: currencySymbol })}</Label>
            <NumberInput id="coupon-min" value={draft.minSpend} min={0} onValueChange={(value) => set("minSpend", value)} />
            <p className="text-muted-foreground text-xs">{tSafe("marketing.coupons.form.minSpendHint", "After the lines' own discounts, before tax; gift cards do not count.")}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="coupon-start">{tSafe("marketing.coupons.form.startDay", "First day (optional)")}</Label>
            <DateField id="coupon-start" value={draft.startDay} onChange={(value) => set("startDay", value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="coupon-end">{tSafe("marketing.coupons.form.lastDay", "Last day (optional)")}</Label>
            <DateField id="coupon-end" value={draft.lastDay} onChange={(value) => set("lastDay", value)} />
            {fieldError("endsAt")}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="coupon-total">{tSafe("marketing.coupons.form.totalLimit", "Uses in all (optional)")}</Label>
            <NumberInput id="coupon-total" value={draft.totalLimit} min={1} normalize={Math.trunc} onValueChange={(value) => set("totalLimit", value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="coupon-each">{tSafe("marketing.coupons.form.perCustomerLimit", "Uses per customer (optional)")}</Label>
            <NumberInput id="coupon-each" value={draft.perCustomerLimit} min={1} normalize={Math.trunc} onValueChange={(value) => set("perCustomerLimit", value)} />
            <p className="text-muted-foreground text-xs">{tSafe("marketing.coupons.form.perCustomerHint", "With a limit per customer, the sale needs a customer.")}</p>
          </div>

          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="coupon-who">{tSafe("marketing.coupons.form.who", "Who may use it")}</Label>
            <NativeSelect id="coupon-who" value={draft.who} onChange={(event) => set("who", event.target.value as WhoKind)}>
              {whoChoices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </NativeSelect>
            {draft.who === "tiers" ? (
              <>
                <Chips label={tSafe("marketing.coupons.form.whoTiers", "Customers of some tiers")} choices={options.tiers.map((name) => ({ value: name, label: name }))} value={draft.tiers} onChange={(next) => set("tiers", next)} />
                {!options.loyaltyEnabled ? (
                  <p className="text-xs text-status-warning-ink">{tSafe("marketing.coupons.form.loyaltyOff", "Loyalty is switched off: nobody has a tier, so nobody can use this coupon until it is on.")}</p>
                ) : null}
              </>
            ) : null}
            {draft.who === "groups" ? (
              <Chips label={tSafe("marketing.coupons.form.whoGroups", "Customers of some groups")} choices={options.groups.map((group) => ({ value: group.id, label: group.name }))} value={draft.groups} onChange={(next) => set("groups", next)} />
            ) : null}
            {draft.who === "segmentId" ? (
              <>
                <NativeSelect aria-label={tSafe("marketing.coupons.form.whoSegment", "Customers of a segment")} value={draft.segmentId} onChange={(event) => set("segmentId", event.target.value)}>
                  <option value="">{tSafe("marketing.coupons.form.chooseSegment", "Choose a segment")}</option>
                  {options.segments.map((segment) => (
                    <option key={segment.id} value={segment.id}>
                      {segment.name}
                    </option>
                  ))}
                </NativeSelect>
                <p className="text-muted-foreground text-xs">
                  {tSafe("marketing.coupons.form.segmentHint", "Checked at the sale: whoever the segment's rules hold that day, with every branch's purchases counted.")}
                </p>
              </>
            ) : null}
            {draft.who === "campaignId" && coupon ? <p className="text-muted-foreground text-xs">{describeEligibility(coupon.eligibility, tSafe, options)}</p> : null}
            {draft.who !== "everyone" ? <p className="text-muted-foreground text-xs">{tSafe("marketing.coupons.form.needsCustomer", "The sale needs the customer chosen before the code is applied.")}</p> : null}
            {fieldError("eligibility")}
          </div>

          <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 sm:col-span-2">
            <span className="text-sm">
              <span className="font-medium">{tSafe("marketing.coupons.form.active", "On")}</span>
              <span className="text-muted-foreground block text-xs">{tSafe("marketing.coupons.form.activeHint", "Off, the code is refused; its past uses stay.")}</span>
            </span>
            <Switch checked={draft.isActive} onCheckedChange={(checked) => set("isActive", checked)} />
          </label>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={!ready || saving} data-testid="coupon-save">
            {saving ? <Loader2 className="me-1.5 size-4 animate-spin" aria-hidden /> : null}
            {tSafe("marketing.coupons.save", "Save coupon")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
