"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Layers } from "@/components/icons/i/layers";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, hPut, MEAL_PLANS, num, RATE_KINDS, type RatePlan, type RoomType } from "@/lib/hotel/hotel-api";
import { fieldProblemsOf, moneyTyped } from "@/lib/hotel/hotel-booking-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { DayRatePanel } from "./day-rate-panel";

/**
 * BT H1 Hotel (D-781): rate plans per room type: kind (standard, corporate, agent, long stay, promo), meal plan, weekday and
 * weekend prices, extra adult/child/bed, minimum nights, the nights it sells, a company or agent, default; and its dated
 * and season prices (a row each: label, first and last night, price, weekend price).
 */

interface PriceRow {
  key: number;
  label: string;
  fromDate: string;
  toDate: string;
  price: string;
  weekendPrice: string;
}

interface Draft {
  id: string | null;
  roomTypeId: string;
  name: string;
  kind: (typeof RATE_KINDS)[number];
  mealPlan: (typeof MEAL_PLANS)[number];
  customer: PickedCustomer | null;
  minNights: string;
  weekdayPrice: string;
  weekendPrice: string;
  extraAdultPrice: string;
  extraChildPrice: string;
  extraBedPrice: string;
  validFrom: string;
  validTo: string;
  isDefault: boolean;
  prices: PriceRow[];
}

// HC lane C (D-812, L-01): a minus sign stays as typed so the form refuses it (it used to be dropped: -100 saved as 100).
const decimal = (value: string) => value.replace(/[^\d.-]/g, "");

export function RatesSection({ can }: { can: HotelCan }) {
  const t = useTranslations("hotel.rates");
  const tl = useTranslations("hotel.bookingForm");
  const tc = useTranslations("common");
  const format = useCurrencyFormatter();
  const [types, setTypes] = useState<RoomType[]>([]);
  const [plans, setPlans] = useState<RatePlan[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      setTypes((await hGet<{ roomTypes: RoomType[] }>("/room-types")).roomTypes);
      setPlans((await hGet<{ ratePlans: RatePlan[] }>("/rate-plans")).ratePlans);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const edit = (plan: RatePlan | null) =>
    setDraft(
      plan
        ? {
            id: plan.id,
            roomTypeId: plan.roomType.id,
            name: plan.name,
            kind: plan.kind,
            mealPlan: plan.mealPlan,
            customer: plan.customer ? { id: plan.customer.id, name: plan.customer.name, phone: null } : null,
            minNights: String(plan.minNights),
            weekdayPrice: plan.weekdayPrice,
            weekendPrice: plan.weekendPrice ?? "",
            extraAdultPrice: plan.extraAdultPrice,
            extraChildPrice: plan.extraChildPrice,
            extraBedPrice: plan.extraBedPrice,
            validFrom: plan.validFrom ?? "",
            validTo: plan.validTo ?? "",
            isDefault: plan.isDefault,
            prices: plan.prices.map((price, index) => ({ key: index, label: price.label ?? "", fromDate: price.fromDate, toDate: price.toDate, price: price.price, weekendPrice: price.weekendPrice ?? "" })),
          }
        : { id: null, roomTypeId: types[0]?.id ?? "", name: "", kind: "standard", mealPlan: "room_only", customer: null, minNights: "1", weekdayPrice: "", weekendPrice: "", extraAdultPrice: "0", extraChildPrice: "0", extraBedPrice: "0", validFrom: "", validTo: "", isDefault: !plans.some((entry) => entry.roomType.id === types[0]?.id && entry.isDefault), prices: [] },
    );

  const save = async () => {
    if (!draft) return;
    // L-01: every price is a plain amount of 0 or more; a wrong one is shown by its field, nothing is saved.
    const problems: Record<string, string> = {};
    for (const key of ["weekdayPrice", "weekendPrice", "extraAdultPrice", "extraChildPrice", "extraBedPrice"] as const) {
      const typed = moneyTyped(draft[key]);
      if (!typed.ok) problems[key] = tl(`rate.${typed.problem}`);
    }
    draft.prices.forEach((row, index) => {
      for (const key of ["price", "weekendPrice"] as const) {
        const typed = moneyTyped(row[key]);
        if (!typed.ok) problems[`prices.${index}.${key}`] = tl(`rate.${typed.problem}`);
      }
    });
    if (!/^\d+$/.test(draft.minNights || "1") || Number(draft.minNights || 1) < 1) problems.minNights = tl("minNights");
    setErrors(problems);
    if (Object.keys(problems).length) return;
    const body = {
      roomTypeId: draft.roomTypeId,
      name: draft.name.trim(),
      kind: draft.kind,
      mealPlan: draft.mealPlan,
      customerId: draft.customer?.id ?? null,
      minNights: Number(draft.minNights || 1),
      weekdayPrice: draft.weekdayPrice || "0",
      weekendPrice: draft.weekendPrice || null,
      extraAdultPrice: draft.extraAdultPrice || "0",
      extraChildPrice: draft.extraChildPrice || "0",
      extraBedPrice: draft.extraBedPrice || "0",
      validFrom: draft.validFrom || null,
      validTo: draft.validTo || null,
      isDefault: draft.isDefault,
      prices: draft.prices.filter((row) => row.fromDate && row.toDate && row.price).map((row) => ({ label: row.label.trim() || null, fromDate: row.fromDate, toDate: row.toDate, price: row.price, weekendPrice: row.weekendPrice || null })),
    };
    try {
      if (draft.id) await hPut(`/rate-plans/${draft.id}`, body);
      else await hPost("/rate-plans", body);
      setDraft(null);
      toast.success(t("saved"));
      await load();
    } catch (error) {
      setErrors(fieldProblemsOf(error));
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const priceField = (key: "weekdayPrice" | "weekendPrice" | "extraAdultPrice" | "extraChildPrice" | "extraBedPrice") =>
    draft ? (
      <FormField key={key} id={`hotel-rate-${key}`} label={t(key)} error={errors[key]}>
        <Input id={`hotel-rate-${key}`} inputMode="decimal" aria-invalid={Boolean(errors[key])} value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: decimal(event.target.value) })} />
      </FormField>
    ) : null;

  const columns: RecordColumn[] = [
    { key: "plan", head: t("heads.plan"), width: "minmax(0,1fr)" },
    { key: "terms", head: t("heads.terms"), width: "minmax(0,18rem)" },
    { key: "prices", head: t("heads.prices"), width: "minmax(0,16rem)" },
    ...(can.setup ? [{ key: "actions", width: "11rem" }] : []),
  ];

  return (
    <div className="space-y-4" data-testid="hotel-rates">
      {can.setup && types.length ? (
        <div className="flex justify-end">
          <Button onClick={() => edit(null)}>{t("add")}</Button>
        </div>
      ) : null}
      {types.length === 0 ? (
        <EmptyState kind="empty" icon={<Layers />} title={t("noTypesTitle")} description={t("noTypes")} />
      ) : plans.length === 0 ? (
        <EmptyState kind="empty" icon={<Layers />} title={t("empty")} description={t("emptyText")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {plans.map((plan) => {
              const terms = [t(`kinds.${plan.kind}`), t(`meals.${plan.mealPlan}`), plan.minNights > 1 ? t("minNightsShort", { count: plan.minNights }) : null, plan.customer?.name, plan.prices.length ? t("datedCount", { count: plan.prices.length }) : null].filter(Boolean).join(" · ");
              const prices = t("prices", { weekday: format(num(plan.weekdayPrice)), weekend: format(num(plan.weekendPrice ?? plan.weekdayPrice)) });
              return (
                <li key={plan.id}>
                  <div className={cn(RECORD_ROW, "hover:bg-card")}>
                    <RecordLead>
                      <span className="block truncate"><span className="text-body font-semibold text-ink">{plan.roomType.name} · {plan.name}</span> {plan.isDefault ? <Badge variant="info">{t("default")}</Badge> : null}</span>
                      <RecordFold className="text-caption">{terms} · {prices}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-ink-2">{terms}</RecordCell>
                    <RecordCell className="text-ink-2">{prices}</RecordCell>
                    {can.setup ? (
                      <RecordEnd>
                        <span className="flex gap-1">
                          <Button variant="secondary" onClick={() => edit(plan)}>{t("edit")}</Button>
                          <Button variant="ghost" onClick={() => void hPost(`/rate-plans/${plan.id}/status`, { status: "archived" }).then(load).catch((error: unknown) => toast.error(describeApiError(error, t("saveFailed"))))}>{t("archive")}</Button>
                        </span>
                      </RecordEnd>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </RecordRows>
        </RecordList>
      )}
      {draft ? (
        <FormDialog
          size="lg"
          title={draft.id ? t("edit") : t("add")}
          onClose={() => setDraft(null)}
          testId="hotel-rate-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setDraft(null)}>{tc("cancel")}</Button>
              <Button disabled={!draft.name.trim() || !draft.roomTypeId || !draft.weekdayPrice} onClick={() => void save()}>{t("save")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="hotel-rate-type" label={t("roomType")}>
                <NativeSelect id="hotel-rate-type" value={draft.roomTypeId} onChange={(event) => setDraft({ ...draft, roomTypeId: event.target.value })}>
                  {types.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="hotel-rate-name" label={t("name")}>
                <Input id="hotel-rate-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </FormField>
              <FormField id="hotel-rate-kind" label={t("kind")}>
                <NativeSelect id="hotel-rate-kind" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as Draft["kind"] })}>
                  {RATE_KINDS.map((value) => <option key={value} value={value}>{t(`kinds.${value}`)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="hotel-rate-meal" label={t("mealPlan")}>
                <NativeSelect id="hotel-rate-meal" value={draft.mealPlan} onChange={(event) => setDraft({ ...draft, mealPlan: event.target.value as Draft["mealPlan"] })}>
                  {MEAL_PLANS.map((value) => <option key={value} value={value}>{t(`meals.${value}`)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="hotel-rate-min-nights" label={t("minNights")} error={errors.minNights}>
                <Input id="hotel-rate-min-nights" className="w-24" inputMode="numeric" value={draft.minNights} onChange={(event) => setDraft({ ...draft, minNights: event.target.value.replace(/\D/g, "") })} />
              </FormField>
              <label className="flex items-center gap-2 self-end pb-2 text-small">
                <Checkbox checked={draft.isDefault} onCheckedChange={(checked) => setDraft({ ...draft, isDefault: checked })} />
                {t("isDefault")}
              </label>
            </div>
            {draft.kind === "corporate" || draft.kind === "agent" ? <CustomerPicker value={draft.customer} onChange={(customer) => setDraft({ ...draft, customer })} /> : null}
          </FormSection>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-3">{(["weekdayPrice", "weekendPrice", "extraAdultPrice", "extraChildPrice", "extraBedPrice"] as const).map(priceField)}</div>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="hotel-rate-from" label={t("validFrom")}>
                <DateField id="hotel-rate-from" clearable value={draft.validFrom} onChange={(value) => setDraft({ ...draft, validFrom: value })} />
              </FormField>
              <FormField id="hotel-rate-to" label={t("validTo")}>
                <DateField id="hotel-rate-to" clearable value={draft.validTo} onChange={(value) => setDraft({ ...draft, validTo: value })} />
              </FormField>
            </div>
          </FormSection>
          <FormSection title={t("datedPrices")} action={<Button variant="secondary" onClick={() => setDraft({ ...draft, prices: [...draft.prices, { key: Date.now(), label: "", fromDate: "", toDate: "", price: "", weekendPrice: "" }] })}>{t("addPrice")}</Button>}>
            {draft.prices.map((row, index) => {
              const set = (patch: Partial<PriceRow>) => setDraft({ ...draft, prices: draft.prices.map((entry) => (entry.key === row.key ? { ...entry, ...patch } : entry)) });
              return (
                <div key={row.key} className="space-y-2 rounded-card border border-border p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormField id={`hotel-rate-label-${row.key}`} label={t("label")} className="sm:col-span-2">
                      <Input id={`hotel-rate-label-${row.key}`} value={row.label} onChange={(event) => set({ label: event.target.value })} />
                    </FormField>
                    <FormField id={`hotel-rate-first-${row.key}`} label={t("fromDate")}>
                      <DateField id={`hotel-rate-first-${row.key}`} value={row.fromDate} onChange={(value) => set({ fromDate: value })} />
                    </FormField>
                    <FormField id={`hotel-rate-last-${row.key}`} label={t("toDate")}>
                      <DateField id={`hotel-rate-last-${row.key}`} value={row.toDate} onChange={(value) => set({ toDate: value })} />
                    </FormField>
                    <FormField id={`hotel-rate-price-${row.key}`} label={t("price")} error={errors[`prices.${index}.price`]}>
                      <Input id={`hotel-rate-price-${row.key}`} inputMode="decimal" value={row.price} onChange={(event) => set({ price: decimal(event.target.value) })} />
                    </FormField>
                    <FormField id={`hotel-rate-weekend-${row.key}`} label={t("weekendPrice")} error={errors[`prices.${index}.weekendPrice`]}>
                      <Input id={`hotel-rate-weekend-${row.key}`} inputMode="decimal" value={row.weekendPrice} onChange={(event) => set({ weekendPrice: decimal(event.target.value) })} />
                    </FormField>
                  </div>
                  <Button variant="ghost" onClick={() => setDraft({ ...draft, prices: draft.prices.filter((entry) => entry.key !== row.key) })}>{t("remove")}</Button>
                </div>
              );
            })}
          </FormSection>
        </FormDialog>
      ) : null}
      {/* BT H6 (D-790): each plan's day rate (a day-use stay's price). */}
      <DayRatePanel plans={plans} canSetup={can.setup} />
    </div>
  );
}
