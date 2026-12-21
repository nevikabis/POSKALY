"use client";

import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { tradeTypeChoices } from "@/components/customers/trade-type-card/trade-type-card";
import { DialogFoot, DialogProblem, RowMenu, UnitInput } from "@/components/gym/gym-ui";
import { Briefcase } from "@/components/icons/i/briefcase";
import { Coins } from "@/components/icons/i/coins";
import { Receipt } from "@/components/icons/i/receipt";
import { Tag } from "@/components/icons/i/tag";
import { useShell } from "@/components/shell/shell-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useMoney } from "@/lib/format/use-money";
import { useShopToday } from "@/lib/format/use-shop-today";
import { dec, tradeGet, tradePost, tradePut, type FloorPolicy, type TradePolicy, type TradeSalesRow } from "@/lib/hardware/trade-api";
import { useBranches, useHardwareT } from "./pickers";
import { useCurrency } from "@/providers/currency-provider";

/**
 * BT HP2 (D-750; 08-hardware.md "Contractor, Builder, Engineer", 10-auto-parts.md "Garage/Fleet/Taxi/Insurance"):
 * Sales → Trade types.
 *
 * - Sales by trade type between two days (a branch or all the viewer's): sales, total, returned, net, still owed; the
 *   customers without a trade and the walk-ins in rows of their own.
 * - Each trade's price floor policy: "Ask for approval" (the default) or "Allow below the floor" (an insurance claim, a
 *   fleet contract priced elsewhere). Who holds `settings.pos` changes it.
 * - "Apply terms": the trade's credit limit and payment terms (Customers › a customer's Trade type card sets the terms)
 *   written on its customers that have none of their own.
 *
 * POS-107 3E: two tabs, Sales (the report) and Rules (one row per trade, changed in one dialog); what is saved is as before.
 */

type Terms = { tradeType: string; label: string; priceListId: string | null; priceListName: string | null; creditLimit: string | null; paymentTermsDays: number | null };
type Tab = "sales" | "rules";

const monthStart = (day: string) => `${day.slice(0, 8)}01`;

export function TradeTypesPage({ canSetPolicy, canApply }: { canSetPolicy: boolean; canApply: boolean }) {
  const t = useHardwareT();
  const money = useMoney();
  const branches = useBranches();
  const shell = useShell();
  const priceListsOn = shell?.features?.includes("sales.price_lists") === true;
  const today = useShopToday();
  const [tab, setTab] = useState<Tab>("sales");
  const [fromDay, setFromDay] = useState(monthStart(today));
  const [toDay, setToDay] = useState(today);
  const [locationId, setLocationId] = useState("");
  const [rows, setRows] = useState<TradeSalesRow[] | null>(null);
  const [salesFailure, setSalesFailure] = useState<unknown>(null);
  const [policies, setPolicies] = useState<TradePolicy[]>([]);
  const [vocabulary, setVocabulary] = useState<Record<string, Array<{ key: string; label: string }>>>({});
  const [terms, setTerms] = useState<Terms[]>([]);
  const [rulesFailure, setRulesFailure] = useState<unknown>(null);
  const [rulesRead, setRulesRead] = useState(false);
  const [priceLists, setPriceLists] = useState<Array<{ id: string; name: string }>>([]);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await tradeGet<{ rows: TradeSalesRow[] }>("/sales", { fromDay, toDay, locationId: locationId || undefined })).rows);
      setSalesFailure(null);
    } catch (error) {
      setSalesFailure(error);
    }
  }, [fromDay, toDay, locationId]);
  useEffect(() => {
    void load();
  }, [load]);

  const loadRules = useCallback(async () => {
    try {
      const answer = await native(api.GET("/api/v1/trade-types"));
      setVocabulary(answer.vocabulary);
      setTerms(answer.terms);
      setRulesFailure(null);
    } catch (error) {
      setRulesFailure(error);
    } finally {
      setRulesRead(true);
    }
    tradeGet<{ policies: TradePolicy[] }>("/policies")
      .then((answer) => setPolicies(answer.policies))
      .catch(() => setPolicies([]));
  }, []);
  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  useEffect(() => {
    if (!canApply || !priceListsOn) return;
    void native(api.GET("/api/v1/price-lists", { params: { query: { limit: 200 } } }))
      .then((answer) => setPriceLists(answer.items))
      .catch(() => setPriceLists([]));
  }, [canApply, priceListsOn]);

  const policyOf = (key: string): FloorPolicy => policies.find((each) => each.tradeType === key)?.policy ?? "ask";
  const termsOf = (key: string) => terms.find((entry) => entry.tradeType === key);
  const choices = tradeTypeChoices({ vocabulary, terms: [...terms, ...policies] }, shell?.industry);
  const wordOf = (key: string, label: string) => t(`hardware.trade.words.${key}`, label);
  const canChange = canSetPolicy || canApply;

  const salesColumns: RecordColumn[] = [
    { key: "trade", head: t("hardware.trade.title", "Trade type"), icon: Briefcase, width: "minmax(0,1fr)" },
    { key: "customers", head: t("hardware.trade.customers", "Customers"), width: "6.5rem", end: true },
    { key: "sales", head: t("hardware.trade.sales", "Sales"), width: "5rem", end: true },
    { key: "total", head: t("hardware.trade.total", "Total"), width: "9rem", end: true },
    { key: "returned", head: t("hardware.trade.returned", "Returned"), width: "8rem", end: true },
    { key: "due", head: t("hardware.trade.due", "Owed"), width: "8rem", end: true },
    { key: "net", head: t("hardware.trade.net", "Net"), width: "9rem", end: true },
  ];
  const ruleColumns: RecordColumn[] = [
    { key: "trade", head: t("hardware.trade.title", "Trade type"), icon: Briefcase, width: "minmax(0,1fr)" },
    ...(priceListsOn ? [{ key: "list", head: t("hardware.trade.priceListField", "Price list"), icon: Tag, width: "10rem" }] : []),
    { key: "credit", head: t("hardware.trade.creditLimitField", "Credit limit"), icon: Coins, width: "9rem", end: true },
    { key: "days", head: t("hardware.trade.daysHead", "Days to pay"), width: "6.5rem", end: true },
    { key: "floor", head: t("hardware.trade.floorHead", "Below lowest price"), width: "10rem" },
    { key: "act", width: "4rem" },
  ];

  return (
    <PageShell data-testid="trade-types-page">
      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)} className="space-y-6">
      <PageHeader title={t("hardware.trade.pageTitle", "Trade types")} description={t("hardware.trade.shortDescription", "Sales by the customer's trade, and what each trade may do.")}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="sales">
            {t("hardware.trade.tabSales", "Sales")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="rules">
            {t("hardware.trade.tabRules", "Rules")}
          </UnderlineTabsTrigger>
        </UnderlineTabsList>
      </PageHeader>
        <TabsContent value="sales" className="space-y-4">
          <FiltersBar>
            <FilterField id="hardware-from-day" label={t("hardware.common.from", "From")}>
              <DateField id="hardware-from-day" value={fromDay} onChange={(value) => setFromDay(value)} />
            </FilterField>
            <FilterField id="hardware-to-day" label={t("hardware.common.to", "To")}>
              <DateField id="hardware-to-day" value={toDay} onChange={(value) => setToDay(value)} />
            </FilterField>
            {branches.length > 1 ? (
              <NativeSelect aria-label={t("hardware.common.branch", "Branch")} value={locationId} onChange={(event) => setLocationId(event.target.value)}>
                <option value="">{t("hardware.common.allBranches", "All branches")}</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
            ) : null}
          </FiltersBar>
          {salesFailure ? (
            <EmptyState kind="error" title={t("hardware.trade.loadFailed", "The report could not be loaded")} failure={salesFailure} onRetry={() => void load()} retryLabel={t("hardware.common.retry", "Try again")} />
          ) : rows && rows.length === 0 ? (
            <EmptyState kind="empty" icon={<Receipt />} title={t("hardware.trade.noSales", "No sale in these days")} description={t("hardware.trade.noSalesHelp", "Sales to customers with a trade type show here. Change the days to look further back.")} />
          ) : (
            <RecordList columns={salesColumns} aria-busy={!rows} data-testid="trade-sales-table">
              {rows ? (
                <RecordRows>
                  {rows.map((row) => (
                    <li key={row.tradeType} className={RECORD_ROW} data-trade-row={row.tradeType}>
                      <RecordLead>
                        <span className="block truncate text-body font-semibold text-ink">{row.tradeType === "walk_in" ? t("hardware.trade.walkIn", "Walk-in") : row.tradeType === "none" ? t("hardware.trade.none", "No trade type") : wordOf(row.tradeType, row.label)}</span>
                        <RecordFold className="truncate text-caption">{dec(row.due) !== 0 ? t("hardware.trade.foldLine", "{sales} sales, {owed} owed", { sales: row.sales, owed: money(dec(row.due)) }) : t("hardware.trade.foldSales", "{count, plural, one {# sale} other {# sales}}", { count: row.sales })}</RecordFold>
                      </RecordLead>
                      <RecordCell end>{row.customers}</RecordCell>
                      <RecordCell end>{row.sales}</RecordCell>
                      <RecordCell end>{money(dec(row.total))}</RecordCell>
                      <RecordCell end>{dec(row.returned) !== 0 ? money(dec(row.returned)) : ""}</RecordCell>
                      <RecordCell end>{dec(row.due) !== 0 ? money(dec(row.due)) : ""}</RecordCell>
                      <RecordEnd className="@3xl/records:justify-end">
                        <span className="text-body font-semibold tabular-nums text-ink">{money(dec(row.net))}</span>
                      </RecordEnd>
                    </li>
                  ))}
                </RecordRows>
              ) : (
                <RecordLoading rows={4} />
              )}
            </RecordList>
          )}
        </TabsContent>
        <TabsContent value="rules" className="space-y-4">
          <p className="text-small text-ink-2">{t("hardware.trade.rulesHelp", "Ask: a sale under an item's lowest price needs a manager's approval. Allow: this trade's customers may buy under it.")}</p>
          {rulesFailure ? (
            <EmptyState kind="error" title={t("hardware.trade.rulesFailed", "The rules could not be loaded")} failure={rulesFailure} onRetry={() => void loadRules()} retryLabel={t("hardware.common.retry", "Try again")} />
          ) : rulesRead && choices.length === 0 ? (
            <EmptyState kind="empty" icon={<Briefcase />} title={t("hardware.trade.noRulesTitle", "No trade types yet")} description={t("hardware.trade.noRulesHelp", "Give a customer a trade type on the customer's page, and its rules are set here.")} />
          ) : (
            <RecordList columns={ruleColumns} aria-busy={!rulesRead} data-testid="trade-rules">
              {rulesRead ? (
                <RecordRows>
                  {choices.map(({ key, label }) => {
                    const entry = termsOf(key);
                    const policy = policyOf(key);
                    return (
                      <li key={key} className={RECORD_ROW} data-trade-policy={key}>
                        <RecordLead>
                          <span className="block truncate text-body font-semibold text-ink">{wordOf(key, label)}</span>
                          <RecordFold className="truncate text-caption">
                            {[entry?.creditLimit && dec(entry.creditLimit) > 0 ? t("hardware.trade.creditLine", "Credit {amount}", { amount: money(dec(entry.creditLimit)) }) : "", entry?.paymentTermsDays ? t("hardware.trade.terms", "{days} days to pay", { days: entry.paymentTermsDays }) : "", policy === "allow" ? t("hardware.trade.belowFloorAllowed", "Below the lowest price allowed") : ""].filter(Boolean).join(" · ")}
                          </RecordFold>
                        </RecordLead>
                        {priceListsOn ? <RecordCell className="text-body text-ink-2"><span className="truncate">{entry?.priceListName}</span></RecordCell> : null}
                        <RecordCell end>{entry?.creditLimit && dec(entry.creditLimit) > 0 ? money(dec(entry.creditLimit)) : ""}</RecordCell>
                        <RecordCell end>{entry?.paymentTermsDays ?? ""}</RecordCell>
                        <RecordCell>
                          <Badge variant={policy === "allow" ? "warning" : "neutral"} dot>
                            {policy === "allow" ? t("hardware.trade.allowShort", "Allowed") : t("hardware.trade.askShort", "Ask first")}
                          </Badge>
                        </RecordCell>
                        <RecordEnd className="@3xl/records:justify-center">
                          {canChange ? <RowMenu label={t("hardware.trade.actionsFor", "More actions for {trade}", { trade: wordOf(key, label) })} actions={[{ label: t("hardware.common.edit", "Edit"), onSelect: () => setEditing(key) }]} /> : null}
                        </RecordEnd>
                      </li>
                    );
                  })}
                </RecordRows>
              ) : (
                <RecordLoading rows={4} />
              )}
            </RecordList>
          )}
        </TabsContent>
      </Tabs>
      {editing ? (
        <RulesDialog
          tradeType={editing}
          name={wordOf(editing, choices.find((choice) => choice.key === editing)?.label ?? editing)}
          policy={policyOf(editing)}
          entry={termsOf(editing)}
          priceListsOn={priceListsOn}
          priceLists={priceLists}
          canSetPolicy={canSetPolicy}
          canApply={canApply}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void loadRules();
          }}
        />
      ) : null}
    </PageShell>
  );
}

/** One trade's rules in a dialog: the floor policy (`settings.pos`), its price list, credit limit and days to pay, and whether to write them on its customers too. */
function RulesDialog({
  tradeType,
  name,
  policy: first,
  entry,
  priceListsOn,
  priceLists,
  canSetPolicy,
  canApply,
  onClose,
  onSaved,
}: {
  tradeType: string;
  name: string;
  policy: FloorPolicy;
  entry: Terms | undefined;
  priceListsOn: boolean;
  priceLists: Array<{ id: string; name: string }>;
  canSetPolicy: boolean;
  canApply: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useHardwareT();
  // POS-227: the credit limit is in the business's currency, not a fixed one.
  const { currency: shopCurrency } = useCurrency();
  const [policy, setPolicy] = useState<FloorPolicy>(first);
  const [priceListId, setPriceListId] = useState(entry?.priceListId ?? "");
  const [creditLimit, setCreditLimit] = useState(entry?.creditLimit && dec(entry.creditLimit) > 0 ? String(dec(entry.creditLimit)) : "");
  const [days, setDays] = useState(entry?.paymentTermsDays?.toString() ?? "");
  const [alsoCustomers, setAlsoCustomers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (canSetPolicy && policy !== first) await tradePut<TradePolicy>(`/policies/${tradeType}`, { policy });
      if (canApply) {
        await native(
          api.PUT("/api/v1/trade-types/terms/{tradeType}", {
            params: { path: { tradeType } },
            body: {
              ...(priceListsOn ? { priceListId: priceListId || null } : {}),
              creditLimit: creditLimit === "" ? null : Number(creditLimit),
              paymentTermsDays: days === "" ? null : Number(days),
            },
          }),
        );
        if (alsoCustomers) {
          const answer = await tradePost<{ creditLimitSet: number; paymentTermsSet: number }>(`/${tradeType}/apply`);
          toast.success(t("hardware.trade.applied", "Credit limit set on {credit}, payment terms on {terms} customers", { credit: answer.creditLimitSet, terms: answer.paymentTermsSet }));
        } else toast.success(t("hardware.trade.savedToast", "{trade} saved", { trade: name }));
      } else toast.success(t("hardware.trade.savedToast", "{trade} saved", { trade: name }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("hardware.trade.saveFailed", "Not saved")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="trade-rules-dialog"
      title={t("hardware.trade.editTitle", "Rules for {trade}", { trade: name })}
      description={t("hardware.trade.editText", "What this trade's customers get, and what they may do at the till.")}
      onClose={onClose}
      foot={<DialogFoot formId="trade-rules-form" cancel={t("hardware.common.cancel", "Cancel")} verb={t("hardware.trade.saveVerb", "Save rules")} onCancel={onClose} busy={busy} />}
    >
      <form
        id="trade-rules-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FormSection>
          <FormField id="trade-policy" label={t("hardware.trade.floorHead", "Below lowest price")} help={canSetPolicy ? undefined : t("hardware.trade.policyLocked", "Changing this needs the right to change POS settings.")}>
            <NativeSelect id="trade-policy" value={policy} disabled={!canSetPolicy} onChange={(event) => setPolicy(event.target.value as FloorPolicy)}>
              <option value="ask">{t("hardware.trade.ask", "Ask for approval")}</option>
              <option value="allow">{t("hardware.trade.allow", "Allow below the floor")}</option>
            </NativeSelect>
          </FormField>
          {canApply ? (
            <>
              {priceListsOn ? (
                <FormField id="trade-price-list" label={t("hardware.trade.priceListField", "Price list")}>
                  <NativeSelect id="trade-price-list" value={priceListId} onChange={(event) => setPriceListId(event.target.value)}>
                    <option value="">{t("hardware.trade.noPriceList", "No price list")}</option>
                    {entry?.priceListId && !priceLists.some((list) => list.id === entry.priceListId) ? <option value={entry.priceListId}>{entry.priceListName}</option> : null}
                    {priceLists.map((list) => (
                      <option key={list.id} value={list.id}>
                        {list.name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormField>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="trade-credit" label={t("hardware.trade.creditLimitField", "Credit limit")} help={t("hardware.trade.emptyMeansNone", "Leave empty for none.")}>
                  <UnitInput id="trade-credit" unit={shopCurrency.code} inputMode="decimal" value={creditLimit} onChange={(event) => setCreditLimit(event.target.value.replace(/[^\d.]/g, ""))} />
                </FormField>
                <FormField id="trade-days" label={t("hardware.trade.paymentDaysField", "Payment terms")} help={t("hardware.trade.emptyMeansNone", "Leave empty for none.")}>
                  <UnitInput id="trade-days" unit={t("hardware.trade.daysUnit", "days")} inputMode="numeric" value={days} onChange={(event) => setDays(event.target.value.replace(/\D/g, "").slice(0, 4))} />
                </FormField>
              </div>
              <div className="flex items-start gap-2">
                <Checkbox id="trade-also" checked={alsoCustomers} onCheckedChange={(checked) => setAlsoCustomers(checked === true)} />
                <Label htmlFor="trade-also" className="text-small text-ink">
                  {t("hardware.trade.alsoCustomers", "Also set these terms on this trade's customers who have none of their own")}
                </Label>
              </div>
            </>
          ) : null}
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}
