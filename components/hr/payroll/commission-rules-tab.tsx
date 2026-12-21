"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { TableFrame } from "@/components/common/table-frame";
import { formatCalendarDay } from "@/components/staff/commission-history";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CommissionRuleOptions, CommissionRuleView } from "@/lib/hr/commission-rule-store";
import type { CommissionAppliesTo, CommissionPeriod, CommissionRuleKind, CommissionScope } from "@/lib/hr/hr-values";
import { useCurrency } from "@/providers/currency-provider";

type Translate = ReturnType<typeof useFallbackTranslator>;

/** A rule's audience and reach as words: "Everyone · Brand: Own brand". */
export function ruleReach(rule: Pick<CommissionRuleView, "appliesTo" | "roleName" | "userName" | "scope" | "scopeName">, tSafe: Translate): string {
  const who =
    rule.appliesTo === "everyone"
      ? tSafe("hr.commission.appliesTo.everyone", "Everyone")
      : rule.appliesTo === "role"
        ? tSafe("hr.commission.reach.role", "Role: {name}", { name: rule.roleName ?? "—" })
        : (rule.userName ?? "—");
  const what =
    rule.scope === "all"
      ? tSafe("hr.commission.scope.all", "Every sale")
      : rule.scope === "category"
        ? tSafe("hr.commission.reach.category", "Category: {name}", { name: rule.scopeName ?? "—" })
        : rule.scope === "brand"
          ? tSafe("hr.commission.reach.brand", "Brand: {name}", { name: rule.scopeName ?? "—" })
          : tSafe("hr.commission.reach.product", "Product: {name}", { name: rule.scopeName ?? "—" });
  return `${who} · ${what}`;
}

/** What a rule pays: "5%", or "1,000 + 1% when the month reaches its target". */
export function ruleEarns(rule: CommissionRuleView, tSafe: Translate, money: (value: number) => string): string {
  const percent = (value: number) => `${Number(value.toFixed(2))}%`;
  if (rule.kind === "rate") return percent(rule.rate ?? 0);
  // BT port wave 5: a share of each service the person did through an appointment.
  if (rule.kind === "service") {
    return rule.rate !== null
      ? tSafe("hr.commission.servicePercent", "{rate} of each service done", { rate: percent(rule.rate) })
      : tSafe("hr.commission.serviceAmount", "{amount} per service done", { amount: money(rule.bonusAmount ?? 0) });
  }
  const parts = [rule.bonusAmount ? money(rule.bonusAmount) : "", rule.bonusRate ? percent(rule.bonusRate) : ""].filter(Boolean).join(" + ");
  const target = rule.threshold === null ? tSafe("hr.commission.ownTarget", "their own target") : money(rule.threshold);
  return rule.period === "week"
    ? tSafe("hr.commission.bonusWeek", "{bonus} when a week reaches {target}", { bonus: parts, target })
    : tSafe("hr.commission.bonusMonth", "{bonus} when a month reaches {target}", { bonus: parts, target });
}

/** The days a rule is in force: "from 1 Jan 2027", "1 Jan – 31 Mar 2027". */
function ruleDays(rule: Pick<CommissionRuleView, "effectiveFrom" | "effectiveTo">, locale: string, tSafe: Translate): string {
  const from = formatCalendarDay(rule.effectiveFrom, locale);
  return rule.effectiveTo
    ? `${from} – ${formatCalendarDay(rule.effectiveTo, locale)}`
    : tSafe("team.commissionHistory.since", "from {day}", { day: from });
}

interface Draft {
  id: string | null;
  name: string;
  kind: CommissionRuleKind;
  appliesTo: CommissionAppliesTo;
  roleId: string;
  userId: string;
  scope: CommissionScope;
  scopeId: string;
  scopeName: string;
  rate: number | null;
  period: CommissionPeriod;
  threshold: number | null;
  bonusAmount: number | null;
  bonusRate: number | null;
  effectiveFrom: string;
  effectiveTo: string;
  isActive: boolean;
}

const todayLocal = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

function draftOf(rule: CommissionRuleView | null): Draft {
  return {
    id: rule?.id ?? null,
    name: rule?.name ?? "",
    kind: rule?.kind ?? "rate",
    appliesTo: rule?.appliesTo ?? "everyone",
    roleId: rule?.roleId ?? "",
    userId: rule?.userId ?? "",
    scope: rule?.scope ?? "all",
    scopeId: rule?.scopeId ?? "",
    scopeName: rule?.scopeName ?? "",
    rate: rule?.rate ?? null,
    period: rule?.period ?? "month",
    threshold: rule?.threshold ?? null,
    bonusAmount: rule?.bonusAmount ?? null,
    bonusRate: rule?.bonusRate ?? null,
    effectiveFrom: rule?.effectiveFrom ?? todayLocal(),
    effectiveTo: rule?.effectiveTo ?? "",
    isActive: rule?.isActive ?? true,
  };
}

function bodyOf(draft: Draft) {
  return {
    name: draft.name.trim(),
    kind: draft.kind,
    appliesTo: draft.appliesTo,
    roleId: draft.appliesTo === "role" ? draft.roleId : null,
    userId: draft.appliesTo === "person" ? draft.userId : null,
    scope: draft.scope,
    scopeId: draft.scope === "all" ? null : draft.scopeId,
    rate: draft.kind === "rate" || draft.kind === "service" ? draft.rate : null,
    period: draft.kind === "target_bonus" ? draft.period : null,
    threshold: draft.kind === "target_bonus" ? draft.threshold : null,
    bonusAmount: draft.kind === "target_bonus" || (draft.kind === "service" && draft.rate === null) ? draft.bonusAmount : null,
    bonusRate: draft.kind === "target_bonus" ? draft.bonusRate : null,
    effectiveFrom: draft.effectiveFrom,
    effectiveTo: draft.effectiveTo || null,
    isActive: draft.isActive,
  };
}

function draftReady(draft: Draft): boolean {
  if (!draft.name.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(draft.effectiveFrom)) return false;
  if (draft.effectiveTo && draft.effectiveTo < draft.effectiveFrom) return false;
  if (draft.appliesTo === "role" && !draft.roleId) return false;
  if (draft.appliesTo === "person" && !draft.userId) return false;
  if (draft.scope !== "all" && !draft.scopeId) return false;
  if (draft.kind === "rate") return draft.rate !== null;
  if (draft.kind === "service") return draft.rate !== null || Boolean(draft.bonusAmount);
  return Boolean(draft.bonusAmount || draft.bonusRate);
}

/**
 * HR → Payroll → Commission rules (docs/HRM_PLAN.md P28 b, §4.9): a percent on
 * a category, brand or product (or everything), or a bonus for reaching a
 * target, for everyone, a role or one person. The most specific rule wins;
 * the person's own rate on the Staff page applies where no rule does. Read
 * with `hr.view_pay`, changed with `hr.run_payroll`.
 */
export function CommissionRulesTab({ permissions }: HrContentProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { formatPrice } = useCurrency();
  const { confirm } = useConfirmation();
  const canEdit = hasPermission(permissions, "hr.run_payroll");
  const [rules, setRules] = useState<CommissionRuleView[] | null>(null);
  const [options, setOptions] = useState<CommissionRuleOptions | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [products, setProducts] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const saveKey = useRequestKey("commission-rule");

  const load = useCallback(() => {
    void apiClient
      .get<{ rules: CommissionRuleView[] }>("/api/hr/commission-rules")
      .then((data) => setRules(data.rules))
      .catch((error) => {
        setRules([]);
        toast.error(describeApiError(error, tSafe("hr.commission.loadFailed", "The commission rules could not be loaded")));
      });
  }, [tSafe]);

  useEffect(load, [load]);

  const open = async (rule: CommissionRuleView | null) => {
    saveKey.reset();
    setDraft(draftOf(rule));
    setProducts(rule?.scope === "product" && rule.scopeId ? [{ id: rule.scopeId, name: rule.scopeName ?? rule.scopeId }] : []);
    if (!options) {
      try {
        setOptions(await apiClient.get<CommissionRuleOptions>("/api/hr/commission-rules/options"));
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.commission.loadFailed", "The commission rules could not be loaded")));
      }
    }
  };

  const searchProducts = useCallback((text: string) => {
    if (!text.trim()) return;
    void apiClient
      .get<{ products: Array<{ id: string; name: string }> }>(`/api/hr/commission-rules/options?product=${encodeURIComponent(text)}`)
      .then((data) => setProducts(data.products))
      .catch(() => setProducts([]));
  }, []);

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const headers = { "Idempotency-Key": saveKey.current() };
      if (draft.id) await apiClient.patch(`/api/hr/commission-rules/${draft.id}`, bodyOf(draft), { headers });
      else await apiClient.post("/api/hr/commission-rules", bodyOf(draft), { headers });
      saveKey.settle();
      toast.success(tSafe("hr.commission.saved", "Commission rule saved"));
      setDraft(null);
      load();
    } catch (error) {
      saveKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.commission.saveFailed", "The commission rule was not saved")));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (rule: CommissionRuleView) => {
    const confirmed = await confirm({
      title: tSafe("hr.commission.deleteTitle", "Delete {name}?", { name: rule.name }),
      description: tSafe(
        "hr.commission.deleteBody",
        "The reports work the commission out again without it, for every day it covered. Pay runs already approved keep what they paid. To stop it from a day on instead, give it a last day.",
      ),
      confirmText: tSafe("hr.commission.delete", "Delete"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    try {
      await apiClient.delete(`/api/hr/commission-rules/${rule.id}`);
      toast.success(tSafe("hr.commission.deleted", "Commission rule deleted"));
      load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.commission.saveFailed", "The commission rule was not saved")));
    }
  };

  const productOptions = useMemo(() => products.map((product) => ({ value: product.id, label: product.name })), [products]);
  const set = (patch: Partial<Draft>) => setDraft((current) => (current ? { ...current, ...patch } : current));
  const today = todayLocal();

  return (
    <Card data-testid="hr-commission-rules">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>{tSafe("hr.common.tabs.commissionRules", "Commission rules")}</CardTitle>
          <CardDescription className="max-w-2xl">
            {tSafe(
              "hr.commission.description",
              "A percent on a category, brand or product, or a bonus for reaching a sales target. The most specific rule wins: product, then brand, then category, then every sale; one person, then a role, then everyone. Where no rule applies, the person's own Commission % on the Staff page does. A sale keeps the rules of the day it was sold.",
            )}
          </CardDescription>
        </div>
        {canEdit ? (
          <Button type="button" onClick={() => void open(null)}>
            <Plus className="me-2 h-4 w-4" />
            {tSafe("hr.commission.add", "Add rule")}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        {rules === null ? (
          <Loader2 className="mx-auto my-8 h-5 w-5 animate-spin text-muted-foreground" />
        ) : rules.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{tSafe("hr.commission.empty", "No commission rules yet: everyone earns their own rate from the Staff page.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.commission.columns.name", "Rule")}</TableHead>
                <TableHead>{tSafe("hr.commission.columns.reach", "For")}</TableHead>
                <TableHead>{tSafe("hr.commission.columns.earns", "Earns")}</TableHead>
                <TableHead>{tSafe("hr.commission.columns.days", "Days")}</TableHead>
                {canEdit ? <TableHead className="w-24" /> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rules.map((rule) => {
                const ended = rule.effectiveTo !== null && rule.effectiveTo < today;
                return (
                  <TableRow key={rule.id} className={!rule.isActive || ended ? "text-muted-foreground" : undefined}>
                    <TableCell className="font-medium">
                      {rule.name}
                      {!rule.isActive ? (
                        <Badge variant="outline" className="ms-2">
                          {tSafe("hr.commission.off", "Off")}
                        </Badge>
                      ) : ended ? (
                        <Badge variant="outline" className="ms-2">
                          {tSafe("hr.commission.ended", "Ended")}
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>{ruleReach(rule, tSafe)}</TableCell>
                    <TableCell className="tabular-nums">{ruleEarns(rule, tSafe, formatPrice)}</TableCell>
                    <TableCell>{ruleDays(rule, locale, tSafe)}</TableCell>
                    {canEdit ? (
                      <TableCell className="text-right">
                        <Button type="button" variant="ghost" size="icon" aria-label={tSafe("hr.commission.edit", "Edit")} onClick={() => void open(rule)}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" aria-label={tSafe("hr.commission.delete", "Delete")} onClick={() => void remove(rule)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </TableFrame>
        )}
      </CardContent>

      <Dialog open={draft !== null} onOpenChange={(next) => (!next && !busy ? setDraft(null) : undefined)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{draft?.id ? tSafe("hr.commission.editTitle", "Edit commission rule") : tSafe("hr.commission.addTitle", "New commission rule")}</DialogTitle>
            <DialogDescription>{tSafe("hr.commission.dialogHint", "Commission is worked out on net sales: after discounts and returns, before tax.")}</DialogDescription>
          </DialogHeader>
          {draft ? (
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="rule-name" required>{tSafe("hr.commission.fields.name", "Name")}</Label>
                <Input id="rule-name" value={draft.name} maxLength={80} onChange={(event) => set({ name: event.target.value })} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="rule-kind">{tSafe("hr.commission.fields.kind", "Kind")}</Label>
                <Select value={draft.kind} onValueChange={(value) => set({ kind: value as CommissionRuleKind })}>
                  <SelectTrigger id="rule-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="rate">{tSafe("hr.commission.kind.rate", "A percent of sales")}</SelectItem>
                    <SelectItem value="target_bonus">{tSafe("hr.commission.kind.targetBonus", "A bonus for reaching a target")}</SelectItem>
                    {options?.serviceKind || draft.kind === "service" ? (
                      <SelectItem value="service">{tSafe("hr.commission.kind.service", "A share of each service done")}</SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-applies">{tSafe("hr.commission.columns.reach", "For")}</Label>
                  <Select value={draft.appliesTo} onValueChange={(value) => set({ appliesTo: value as CommissionAppliesTo })}>
                    <SelectTrigger id="rule-applies">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="everyone">{tSafe("hr.commission.appliesTo.everyone", "Everyone")}</SelectItem>
                      <SelectItem value="role">{tSafe("hr.commission.appliesTo.role", "A role")}</SelectItem>
                      <SelectItem value="person">{tSafe("hr.commission.appliesTo.person", "One person")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {draft.appliesTo === "role" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="rule-role" required>{tSafe("hr.commission.fields.role", "Role")}</Label>
                    <SearchableSelect
                      id="rule-role"
                      modal
                      options={(options?.roles ?? []).map((role) => ({ value: role.id, label: role.name }))}
                      value={draft.roleId}
                      onValueChange={(value) => set({ roleId: value })}
                      placeholder={tSafe("hr.commission.pick", "Pick…")}
                      searchPlaceholder={tSafe("hr.commission.search", "Search…")}
                    />
                  </div>
                ) : draft.appliesTo === "person" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="rule-person" required>{tSafe("hr.commission.fields.person", "Person")}</Label>
                    <SearchableSelect
                      id="rule-person"
                      modal
                      options={(options?.people ?? []).map((person) => ({ value: person.id, label: person.name }))}
                      value={draft.userId}
                      onValueChange={(value) => set({ userId: value })}
                      placeholder={tSafe("hr.commission.pick", "Pick…")}
                      searchPlaceholder={tSafe("hr.commission.search", "Search…")}
                    />
                  </div>
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-scope">{tSafe("hr.commission.fields.scope", "On")}</Label>
                  <Select value={draft.scope} onValueChange={(value) => set({ scope: value as CommissionScope, scopeId: "", scopeName: "" })}>
                    <SelectTrigger id="rule-scope">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{tSafe("hr.commission.scope.all", "Every sale")}</SelectItem>
                      <SelectItem value="category">{tSafe("hr.commission.scope.category", "A category")}</SelectItem>
                      <SelectItem value="brand">{tSafe("hr.commission.scope.brand", "A brand")}</SelectItem>
                      <SelectItem value="product">{tSafe("hr.commission.scope.product", "A product")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {draft.scope !== "all" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="rule-scope-id" required>
                      {draft.scope === "category"
                        ? tSafe("hr.commission.fields.category", "Category")
                        : draft.scope === "brand"
                          ? tSafe("hr.commission.fields.brand", "Brand")
                          : tSafe("hr.commission.fields.product", "Product")}
                    </Label>
                    <SearchableSelect
                      id="rule-scope-id"
                      modal
                      options={
                        draft.scope === "product"
                          ? productOptions
                          : ((draft.scope === "category" ? options?.categories : options?.brands) ?? []).map((item) => ({ value: item.id, label: item.name }))
                      }
                      onSearch={draft.scope === "product" ? searchProducts : undefined}
                      value={draft.scopeId}
                      onValueChange={(value) => set({ scopeId: value })}
                      placeholder={tSafe("hr.commission.pick", "Pick…")}
                      searchPlaceholder={tSafe("hr.commission.search", "Search…")}
                    />
                  </div>
                ) : null}
              </div>
              {draft.kind === "service" ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor="rule-service-rate">{tSafe("hr.commission.fields.serviceRate", "% of each service")}</Label>
                      <NumberInput id="rule-service-rate" dir="ltr" min={0} max={100} value={draft.rate} onValueChange={(value) => set({ rate: value })} />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="rule-service-amount">{tSafe("hr.commission.fields.serviceAmount", "Or an amount per service")}</Label>
                      <NumberInput id="rule-service-amount" dir="ltr" min={0} value={draft.bonusAmount} disabled={draft.rate !== null} onValueChange={(value) => set({ bonusAmount: value })} />
                    </div>
                  </div>
                  <p className="-mt-2 text-xs text-muted-foreground">
                    {tSafe("hr.commission.serviceHint", "Paid to the staff member who did the service, for each completed appointment in the pay period. A percent wins over an amount.")}
                  </p>
                </>
              ) : draft.kind === "rate" ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-rate">{tSafe("hr.commission.fields.rate", "Commission %")}</Label>
                  <NumberInput id="rule-rate" dir="ltr" className="w-32" min={0} max={100} value={draft.rate} onValueChange={(value) => set({ rate: value })} />
                </div>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor="rule-period">{tSafe("hr.commission.fields.period", "Each")}</Label>
                      <Select value={draft.period} onValueChange={(value) => set({ period: value as CommissionPeriod })}>
                        <SelectTrigger id="rule-period">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="week">{tSafe("hr.commission.period.week", "Week")}</SelectItem>
                          <SelectItem value="month">{tSafe("hr.commission.period.month", "Month")}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="rule-threshold">{tSafe("hr.commission.fields.threshold", "Target (net sales)")}</Label>
                      <NumberInput
                        id="rule-threshold"
                        dir="ltr"
                        min={0}
                        value={draft.threshold}
                        placeholder={tSafe("hr.commission.ownTarget", "their own target")}
                        onValueChange={(value) => set({ threshold: value })}
                      />
                    </div>
                  </div>
                  <p className="-mt-2 text-xs text-muted-foreground">
                    {tSafe("hr.commission.thresholdHint", "Leave the target empty to use each person's own weekly or monthly target from the Staff page.")}
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor="rule-bonus">{tSafe("hr.commission.fields.bonusAmount", "Bonus amount")}</Label>
                      <NumberInput id="rule-bonus" dir="ltr" min={0} value={draft.bonusAmount} onValueChange={(value) => set({ bonusAmount: value })} />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="rule-bonus-rate">{tSafe("hr.commission.fields.bonusRate", "Bonus % of the period's sales")}</Label>
                      <NumberInput id="rule-bonus-rate" dir="ltr" min={0} max={100} value={draft.bonusRate} onValueChange={(value) => set({ bonusRate: value })} />
                    </div>
                  </div>
                </>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-from" required>{tSafe("team.commissionHistory.from", "From")}</Label>
                  <DateField id="rule-from" value={draft.effectiveFrom} onChange={(value) => set({ effectiveFrom: value })} yearPicker />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="rule-to">{tSafe("hr.commission.fields.to", "Last day (optional)")}</Label>
                  <DateField id="rule-to" value={draft.effectiveTo} onChange={(value) => set({ effectiveTo: value })} yearPicker />
                </div>
              </div>
              <label className="flex items-center gap-3 text-sm">
                <Switch checked={draft.isActive} onCheckedChange={(checked) => set({ isActive: checked })} />
                {tSafe("hr.commission.fields.active", "On")}
              </label>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setDraft(null)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={busy || !draft || !draftReady(draft)} onClick={() => void save()}>
              {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
