"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { BadgeCheck } from "@/components/icons/i/badge-check";
import { Plus } from "@/components/icons/i/plus";
import { Ticket } from "@/components/icons/i/ticket";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, SettingsCard } from "@/components/common/form-layout";
import { ToggleRow } from "@/components/common/toggle-row";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { ContractItemPicker } from "@/components/customers/contracts/contract-item-picker";
import { QuantityStepper } from "@/components/patterns/quantity-stepper";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, ApiClientError, describeApiError } from "@/lib/api/client";
import { createPlan, listPriceListOptions, setPlanSale, updatePlan, type BenefitKind, type DiscountScope, type MembershipPlan, type PlanBody, type PlanKind } from "@/lib/memberships/memberships-client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { num } from "./memberships-format";

interface Row {
  key: string;
  productId: string | null;
  name: string;
  uses: number;
  price: number;
}

let rowSeed = 0;
const nextKey = () => `row-${(rowSeed += 1)}`;
const MEMBERSHIP_LENGTHS = [1, 3, 6, 12] as const;
const POINTS = [1, 1.5, 2, 3] as const;

/** Gym & Club fixes (C15): the category a new plan starts in, by name (a gym's preset makes both): none when the shop lacks it. */
export const defaultPlanCategoryName = (kind: PlanKind): string => (kind === "membership" ? "memberships" : "day passes");

const rowsOf = (plan: MembershipPlan | null): Row[] => (plan ? plan.items.map((item) => ({ key: nextKey(), productId: item.productId, name: item.name, uses: item.uses, price: num(item.price) })) : []);

/**
 * SV25 Plan editor (`/customers/memberships/plans/new`, `…/plans/[id]`), archetype A3 (main 760, side 320) with a sticky action
 * bar. A package: its price, what it covers (each item with its uses), when it expires and when to remind. A membership: its
 * price, its period, member benefits (a price list or a discount, a points multiple) and the items it includes each period.
 * Changes apply to new sales only; the kind is fixed once the plan has been sold. The side column holds "On sale", "Sell in the
 * portal", the product the plan is sold as, and how its revenue is recognised. Needs `memberships.manage`.
 */
export function PlanEditor({ plan, kind: kindOnNew, canManage }: { plan: MembershipPlan | null; kind: PlanKind; canManage: boolean }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const kind: PlanKind = plan?.kind ?? kindOnNew;
  const [name, setName] = useState(plan?.name ?? "");
  const [description, setDescription] = useState(plan?.description ?? "");
  const [price, setPrice] = useState(plan ? String(num(plan.price)) : "");
  const [rows, setRows] = useState<Row[]>(() => rowsOf(plan));
  // Gym & Club fixes (C13): a package lasts months, days (a day pass: 1) or for ever.
  const [expires, setExpires] = useState<"after" | "days" | "never">(plan && plan.kind === "package" ? (plan.validDays ? "days" : plan.validMonths === null ? "never" : "after") : "after");
  const [validMonths, setValidMonths] = useState(plan?.validMonths ?? 6);
  const [validDays, setValidDays] = useState(plan?.validDays ?? 1);
  // Gym & Club fixes (C15): the category the plan's product is filed under; a new plan starts in "Memberships" or "Day passes".
  const [categoryId, setCategoryId] = useState(plan?.categoryId ?? "");
  const [categories, setCategories] = useState<Array<{ _id: string; name: string }>>([]);
  const [remind, setRemind] = useState<number | null>(plan?.remindDaysBefore ?? (kind === "package" ? 14 : 7));
  const [length, setLength] = useState(plan?.lengthMonths ?? 1);
  const [benefit, setBenefit] = useState<BenefitKind>(plan?.benefitKind ?? "none");
  const [priceListId, setPriceListId] = useState(plan?.priceListId ?? "");
  const [discountPercent, setDiscountPercent] = useState(plan?.discountPercent ? String(num(plan.discountPercent)) : "10");
  const [scope, setScope] = useState<DiscountScope>(plan?.discountScope ?? "services");
  const [points, setPoints] = useState(plan ? num(plan.pointsMultiplier) : 1);
  const [onSale, setOnSale] = useState(plan?.isOnSale ?? true);
  const [inPortal, setInPortal] = useState(plan?.sellInPortal ?? false);
  const [saving, setSaving] = useState(false);
  const [lists, setLists] = useState<Array<{ id: string; name: string }>>([]);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ categories: Array<{ _id: string; name: string }> }>("/api/categories")
      .then((answer) => {
        if (!live) return;
        const list = answer.categories ?? [];
        setCategories(list);
        if (!plan) {
          const wanted = defaultPlanCategoryName(kind);
          const found = list.find((category) => category.name.trim().toLowerCase() === wanted);
          if (found) setCategoryId((current) => current || found._id);
        }
      })
      .catch(() => live && setCategories([]));
    return () => {
      live = false;
    };
  }, [kind, plan]);

  useEffect(() => {
    if (kind !== "membership") return;
    listPriceListOptions()
      .then((page) => setLists(page.items.map((list) => ({ id: list.id, name: list.name }))))
      .catch(() => setLists([]));
  }, [kind]);

  const total = rows.reduce((sum, row) => sum + row.uses, 0);
  const full = rows.reduce((sum, row) => sum + row.uses * row.price, 0);
  const priceNumber = Number(price) || 0;
  const perVisit = total > 0 ? priceNumber / total : 0;
  const saving$ = full > priceNumber && full > 0 ? Math.round(((full - priceNumber) / full) * 1000) / 10 : 0;
  const locked = (plan?.soldCount ?? 0) > 0;
  const disabled = !canManage || saving;

  const filled = useMemo(() => rows.filter((row) => row.productId), [rows]);

  const body = (): PlanBody => ({
    kind,
    name: name.trim(),
    description: description.trim() || null,
    price: priceNumber,
    isOnSale: onSale,
    sellInPortal: inPortal,
    remindDaysBefore: remind,
    categoryId: categoryId || null,
    version: plan?.version ?? null,
    ...(kind === "package"
      ? { items: filled.map((row) => ({ productId: row.productId!, uses: row.uses })), validMonths: expires === "after" ? validMonths : null, validDays: expires === "days" ? validDays : null }
      : {
          lengthMonths: length,
          benefitKind: benefit,
          pointsMultiplier: points,
          includedItems: filled.map((row) => ({ productId: row.productId!, uses: row.uses })),
          ...(benefit === "price_list" ? { priceListId } : {}),
          ...(benefit === "discount" ? { discountPercent: Number(discountPercent) || 0, discountScope: scope } : {}),
        }),
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return toast.error(tSafe("cg3Memberships.editor.nameMissing", "Name the plan"));
    if (kind === "package" && filled.length === 0) return toast.error(tSafe("cg3Memberships.editor.itemsMissing", "Add at least one item"));
    if (kind === "membership" && benefit === "price_list" && !priceListId) return toast.error(tSafe("cg3Memberships.editor.listMissing", "Choose a price list"));
    setSaving(true);
    try {
      const saved = plan ? await updatePlan(plan.id, body()) : await createPlan(body());
      toast.success(tSafe("cg3Memberships.editor.saved", "{name} was saved", { name: saved.name }));
      if (plan) {
        setSaving(false);
        router.refresh();
      } else {
        router.push(`/customers/memberships/plans/${saved.id}`);
      }
    } catch (error) {
      setSaving(false);
      if (error instanceof ApiClientError && error.status === 412) {
        toast.error(tSafe("cg3Memberships.editor.changed", "This plan changed since you read it: it was read again"));
        router.refresh();
        return;
      }
      toast.error(describeApiError(error, tSafe("cg3Memberships.editor.saveFailed", "The plan was not saved")));
    }
  };

  const flip = async (patch: { isOnSale?: boolean; sellInPortal?: boolean }) => {
    if (!plan) return;
    try {
      const saved = await setPlanSale(plan.id, { ...patch, version: plan.version });
      setOnSale(saved.isOnSale);
      setInPortal(saved.sellInPortal);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Memberships.editor.saveFailed", "The plan was not saved")));
    }
  };

  const updateRow = (key: string, patch: Partial<Row>) => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const itemsCard = (
    <Card>
      <CardHeader>
        <CardTitle>{kind === "package" ? tSafe("cg3Memberships.editor.included", "What's included") : tSafe("cg3Memberships.editor.includedEach", "Included each period")}</CardTitle>
        {kind === "membership" ? <CardDescription>{tSafe("cg3Memberships.editor.optional", "Optional. Items the member can use in each period, such as 2 × Wash a month.")}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.map((row) => (
          <div key={row.key} className="flex flex-wrap items-center gap-2" data-testid="plan-item-row">
            <div className="min-w-0 flex-1 basis-60">
              <ContractItemPicker
                id={`plan-item-${row.key}`}
                value={row.productId ? { id: row.productId, name: row.name } : null}
                disabled={disabled}
                onChange={(item) => updateRow(row.key, item ? { productId: item.id, name: item.name, price: num(item.price) } : { productId: null, name: "", price: 0 })}
              />
            </div>
            <QuantityStepper value={row.uses} min={1} max={1000} removable onRemove={() => setRows((current) => current.filter((entry) => entry.key !== row.key))} onChange={(uses) => updateRow(row.key, { uses })} label={tSafe("cg3Memberships.editor.usesOf", "Uses of {name}", { name: row.name || "item" })} disabled={disabled} />
          </div>
        ))}
        <Button type="button" variant="ghost" size="sm" disabled={disabled || rows.length >= 30} onClick={() => setRows((current) => [...current, { key: nextKey(), productId: null, name: "", uses: 1, price: 0 }])}>
          <Plus className="me-1.5 size-4" aria-hidden />
          {tSafe("cg3Memberships.editor.addItem", "Add item")}
        </Button>
        {kind === "package" && total > 0 && priceNumber > 0 ? (
          <p className="text-small text-ink-2" data-testid="plan-visit-price">
            {saving$ > 0
              ? tSafe("cg3Memberships.editor.visitPriceSaves", "{price} a visit · saves {percent}% on {full}", { price: fp(perVisit), percent: saving$, full: fp(full) })
              : tSafe("cg3Memberships.editor.visitPrice", "{price} a visit", { price: fp(perVisit) })}
          </p>
        ) : null}
        {plan ? <p className="text-caption text-ink-3">{tSafe("cg3Memberships.editor.keepWhatBought", "Customers who hold it keep what they bought.")}</p> : null}
      </CardContent>
    </Card>
  );

  return (
    <form onSubmit={submit} className="space-y-6" data-testid="plan-editor">
      <AdminFormStickyHeader
        title={plan ? plan.name : kind === "package" ? tSafe("cg3Memberships.editor.newPackage", "New package") : tSafe("cg3Memberships.editor.newMembership", "New membership")}
        description={kind === "package" ? tSafe("cg3Memberships.packageHelp", "Visits or items, used over time") : tSafe("cg3Memberships.membershipHelp", "Member prices for a period")}
      />
      {!canManage ? <p className="text-small text-ink-2">{tSafe("cg3Memberships.editor.readOnly", "You can look at this plan. Ask an owner to change it.")}</p> : null}

      <FormLayout
        side={
          <SettingsCard
            title={tSafe("cg3Memberships.editor.status", "Status")}
            description={kind === "package" ? tSafe("cg3Memberships.editor.revenueByUse", "Recognised as visits are used.") : tSafe("cg3Memberships.editor.revenueByTime", "Recognised evenly over the period.")}
          >
            <ToggleRow
              id="plan-on-sale"
              title={tSafe("cg3Memberships.onSale", "On sale")}
              checked={onSale}
              disabled={disabled}
              onCheckedChange={(value) => (plan ? flip({ isOnSale: value }) : setOnSale(value))}
            />
            <ToggleRow
              id="plan-portal"
              title={tSafe("cg3Memberships.editor.sellInPortal", "Sell in the portal")}
              checked={inPortal}
              disabled={disabled}
              onCheckedChange={(value) => (plan ? flip({ sellInPortal: value }) : setInPortal(value))}
            />
            {plan?.productId ? (
              <p className="py-3 text-small text-ink-2">
                <Link href={`/products/${plan.productId}`} className="font-medium text-action-ink underline-offset-4 hover:underline">
                  {tSafe("cg3Memberships.editor.soldAs", "Sold as product {sku}", { sku: plan.sku ?? plan.name })}
                </Link>
              </p>
            ) : null}
          </SettingsCard>
        }
        actionBar={
          canManage ? (
            <FormActionBar
              mode={plan ? "edit" : "create"}
              alwaysShow
              saving={saving}
              canSave={name.trim() !== ""}
              reason={tSafe("cg3Memberships.editor.nameToContinue", "Add a name to continue")}
              saveLabel={tSafe("cg3Memberships.editor.save", "Save")}
              cancelLabel={tSafe("common.cancel", "Cancel")}
              onCancel={() => router.push("/customers/memberships")}
              saveTestId="plan-save"
            />
          ) : null
        }
      >
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {kind === "package" ? <Ticket className="size-4 text-cat-violet-ink" aria-hidden /> : <BadgeCheck className="size-4 text-cat-violet-ink" aria-hidden />}
              {tSafe("cg3Memberships.editor.plan", "Plan")}
            </CardTitle>
            {locked ? <CardDescription>{tSafe("cg3Memberships.editor.kindLocked", "Sold {n} times: the kind cannot change", { n: plan?.soldCount ?? 0 })}</CardDescription> : null}
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="plan-name">{tSafe("cg3Memberships.editor.name", "Name")}</Label>
              <Input id="plan-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} disabled={disabled} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="plan-description">{tSafe("cg3Memberships.editor.description", "Description")}</Label>
              <Textarea id="plan-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} rows={2} disabled={disabled} />
              <p className="text-caption text-ink-3">{tSafe("cg3Memberships.editor.descriptionHelp", "Shown on receipts and in the portal")}</p>
            </div>
            <div className="space-y-1.5 sm:max-w-[320px]">
              <Label htmlFor="plan-category">{tSafe("cg3Memberships.editor.category", "Category")}</Label>
              <NativeSelect id="plan-category" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} disabled={disabled}>
                <option value="">{tSafe("cg3Memberships.editor.noCategory", "No category")}</option>
                {categories.map((category) => <option key={category._id} value={category._id}>{category.name}</option>)}
              </NativeSelect>
            </div>
            <div className="space-y-1.5 sm:max-w-[240px]">
              <Label htmlFor="plan-price">{tSafe("cg3Memberships.editor.price", "Price")}</Label>
              <Input id="plan-price" type="number" inputMode="decimal" min={0} step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} className="text-end tabular-nums" disabled={disabled} />
            </div>
          </CardContent>
        </Card>

        {kind === "package" ? (
          <>
            {itemsCard}
            <Card>
              <CardHeader>
                <CardTitle>{tSafe("cg3Memberships.editor.expiry", "Expiry")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <OptionCardGroup value={expires} onValueChange={(value) => setExpires(value as "after" | "days" | "never")} className="gap-2" disabled={disabled}>
                  <OptionCard value="after" title={tSafe("cg3Memberships.editor.expiresAfter", "Expires {n} months after purchase", { n: validMonths })} />
                  <OptionCard value="days" title={tSafe("cg3Memberships.editor.expiresAfterDays", "{n, plural, one {Good for the day it is bought} other {Expires # days after purchase}}", { n: validDays })} />
                  <OptionCard value="never" title={tSafe("cg3Memberships.never", "Never expires")} />
                </OptionCardGroup>
                {expires === "after" ? (
                  <div className="space-y-1.5 sm:max-w-[200px]">
                    <Label htmlFor="plan-valid">{tSafe("cg3Memberships.editor.months", "Months")}</Label>
                    <Input id="plan-valid" type="number" min={1} max={120} value={validMonths} onChange={(event) => setValidMonths(Math.max(1, Math.min(120, Number(event.target.value) || 1)))} disabled={disabled} />
                  </div>
                ) : null}
                {expires === "days" ? (
                  <div className="space-y-1.5 sm:max-w-[200px]">
                    <Label htmlFor="plan-valid-days">{tSafe("cg3Memberships.editor.days", "Days")}</Label>
                    <Input id="plan-valid-days" type="number" min={1} max={3650} value={validDays} onChange={(event) => setValidDays(Math.max(1, Math.min(3650, Number(event.target.value) || 1)))} disabled={disabled} />
                  </div>
                ) : null}
                <RemindField value={remind} onChange={setRemind} disabled={disabled} label={tSafe("cg3Memberships.editor.remind", "Remind the customer {n} days before", { n: remind ?? 14 })} off={expires === "never"} />
              </CardContent>
            </Card>
          </>
        ) : (
          <>
            <Card>
              <CardHeader>
                <CardTitle>{tSafe("cg3Memberships.editor.period", "Period")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label={tSafe("cg3Memberships.editor.length", "Length")}>
                  {MEMBERSHIP_LENGTHS.map((months) => (
                    <Button key={months} type="button" size="sm" variant={length === months ? "default" : "outline"} aria-pressed={length === months} disabled={disabled} onClick={() => setLength(months)}>
                      {tSafe("cg3Memberships.months", "{n, plural, one {# month} other {# months}}", { n: months })}
                    </Button>
                  ))}
                  <Input type="number" min={1} max={120} value={length} onChange={(event) => setLength(Math.max(1, Math.min(120, Number(event.target.value) || 1)))} className="w-24" aria-label={tSafe("cg3Memberships.editor.customMonths", "Custom months")} disabled={disabled} />
                </div>
                <RemindField value={remind} onChange={setRemind} disabled={disabled} label={tSafe("cg3Memberships.editor.remind", "Remind the customer {n} days before", { n: remind ?? 7 })} off={false} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>{tSafe("cg3Memberships.editor.benefits", "Member benefits")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <OptionCardGroup value={benefit} onValueChange={(value) => setBenefit(value as BenefitKind)} className="gap-2" disabled={disabled}>
                  <OptionCard value="price_list" title={tSafe("cg3Memberships.editor.priceList", "A price list")} />
                  <OptionCard value="discount" title={tSafe("cg3Memberships.editor.discount", "A discount")} />
                  <OptionCard value="none" title={tSafe("cg3Memberships.editor.noPrices", "No member prices")} />
                </OptionCardGroup>
                {benefit === "price_list" ? (
                  <div className="space-y-1.5 sm:max-w-[360px]">
                    <Label htmlFor="plan-list">{tSafe("cg3Memberships.editor.priceList", "A price list")}</Label>
                    <NativeSelect id="plan-list" value={priceListId} onChange={(event) => setPriceListId(event.target.value)} disabled={disabled}>
                      <option value="">{tSafe("cg3Memberships.editor.chooseList", "Choose a price list")}</option>
                      {lists.map((list) => (
                        <option key={list.id} value={list.id}>
                          {list.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                ) : null}
                {benefit === "discount" ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="plan-percent">{tSafe("cg3Memberships.editor.percentOff", "{n}% off", { n: Number(discountPercent) || 0 })}</Label>
                      <Input id="plan-percent" type="number" min={1} max={100} step="0.5" value={discountPercent} onChange={(event) => setDiscountPercent(event.target.value)} className="w-28 text-end tabular-nums" disabled={disabled} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="plan-scope">{tSafe("cg3Memberships.editor.scope", "On")}</Label>
                      <NativeSelect id="plan-scope" value={scope} onChange={(event) => setScope(event.target.value as DiscountScope)} disabled={disabled}>
                        <option value="services">{tSafe("cg3Memberships.editor.allServices", "All services")}</option>
                        <option value="everything">{tSafe("cg3Memberships.editor.everything", "Everything")}</option>
                      </NativeSelect>
                    </div>
                  </div>
                ) : null}
                <div className="space-y-1.5">
                  <Label>{tSafe("cg3Memberships.editor.points", "Points")}</Label>
                  <div className="flex flex-wrap gap-2" role="group" aria-label={tSafe("cg3Memberships.editor.points", "Points")}>
                    {POINTS.map((multiple) => (
                      <Button key={multiple} type="button" size="sm" variant={points === multiple ? "default" : "outline"} aria-pressed={points === multiple} disabled={disabled} onClick={() => setPoints(multiple)}>
                        {multiple}×
                      </Button>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>
            {itemsCard}
          </>
        )}
      </FormLayout>
    </form>
  );
}

function RemindField({ value, onChange, disabled, label, off }: { value: number | null; onChange: (value: number | null) => void; disabled: boolean; label: string; off: boolean }) {
  if (off) return null;
  return (
    <div className="space-y-1.5 sm:max-w-[320px]">
      <Label htmlFor="plan-remind">{label}</Label>
      <Input id="plan-remind" type="number" min={1} max={365} value={value ?? ""} onChange={(event) => onChange(event.target.value ? Math.max(1, Math.min(365, Number(event.target.value) || 1)) : null)} className="w-28" disabled={disabled} />
    </div>
  );
}
