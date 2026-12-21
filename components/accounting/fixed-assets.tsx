"use client";

import { useMemo, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { DataTable, DateCell, type DataTableColumn, type DataTableTab } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { generateId } from "@/components/catalog/option-helpers";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { MAX_USEFUL_LIFE_MONTHS, type FixedAssetFunding } from "@/lib/accounting/books-tools-schemas";
import { depreciationSchedule } from "@/lib/accounting/depreciation";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import type { FixedAssetFormOptions, FixedAssetList, FixedAssetView } from "@/lib/accounting/fixed-assets";
import { useCurrency } from "@/providers/currency-provider";

type StatusFilter = "all" | "active" | "disposed" | "voided";

export function useFixedAssetStatus() {
  const { tSafe } = useAccountingLabels();
  return (status: FixedAssetView["status"]) =>
    status === "active"
      ? tSafe("accounting.fixedAssets.statusActive", "In use")
      : status === "disposed"
        ? tSafe("accounting.fixedAssets.statusDisposed", "Sold or scrapped")
        : tSafe("accounting.fixedAssets.statusVoided", "Voided");
}

/**
 * Accounting → Fixed assets: what the business keeps for years, what each
 * cost, what has been written off and what it is still worth in the books.
 * Each month that ends writes a share off (the nightly books job).
 */
export function FixedAssetsView({ list, status, options }: { list: FixedAssetList; status: StatusFilter; options: FixedAssetFormOptions | null }) {
  const { tSafe } = useAccountingLabels();
  const money = useMoney();
  const [creating, setCreating] = useState(false);

  return (
    <PageShell data-testid="fixed-assets">
      <PageHeader
        title={tSafe("accounting.fixedAssets.title", "Fixed assets")}
        description={tSafe(
          "accounting.fixedAssets.description",
          "Things the business keeps for years, written off a share each month over their useful life instead of all at once.",
        )}
        primary={
          list.canCreate && options ? (
            <Button type="button" onClick={() => setCreating(true)}>
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("accounting.fixedAssets.new", "New asset")}
            </Button>
          ) : undefined
        }
      />

      <StatStrip>
        <StatStripCell label={tSafe("accounting.fixedAssets.totalCost", "Cost of assets in use")} value={money(list.totals.cost)} />
        <StatStripCell label={tSafe("accounting.fixedAssets.totalWrittenOff", "Written off so far")} value={money(list.totals.accumulated)} />
        <StatStripCell label={tSafe("accounting.fixedAssets.totalBookValue", "Worth in the books")} value={money(list.totals.bookValue)} strong />
      </StatStrip>

      <FixedAssetTable list={list} status={status} />

      {options ? <FixedAssetFormDialog open={creating} onOpenChange={setCreating} options={options} /> : null}
    </PageShell>
  );
}

/** The assets as every list is drawn (2026-10-27): the status as tabs (`?status=`), a search over what is on screen. */
function FixedAssetTable({ list, status }: { list: FixedAssetList; status: StatusFilter }) {
  const { t, tSafe } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const pathname = usePathname();
  const statusLabel = useFixedAssetStatus();
  const [search, setSearch] = useState("");

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return list.assets;
    return list.assets.filter((asset) => [asset.name, asset.number, asset.location?.name].some((value) => value?.toLowerCase().includes(term)));
  }, [list.assets, search]);

  const columns = useMemo<DataTableColumn<FixedAssetView>[]>(
    () => [
      {
        id: "asset",
        header: tSafe("accounting.fixedAssets.asset", "Asset"),
        cell: (asset) => (
          <div>
            <Link href={`/accounting/fixed-assets/${asset.id}`} className="font-medium text-action-ink hover:underline" onClick={(event) => event.stopPropagation()}>
              {asset.name}
            </Link>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span className="font-mono">{asset.number}</span>
              {asset.location ? <span>· {asset.location.name}</span> : null}
              {asset.status !== "active" ? <Badge variant="neutral">{statusLabel(asset.status)}</Badge> : null}
            </div>
          </div>
        ),
      },
      {
        id: "acquired",
        header: tSafe("accounting.fixedAssets.acquired", "Acquired"),
        cell: (asset) => <DateCell date={dayToLocalDate(asset.acquiredDay)} />,
        className: "hidden whitespace-nowrap md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "cost",
        header: tSafe("accounting.fixedAssets.cost", "Cost"),
        cell: (asset) => money(asset.cost),
        className: "text-end tabular-nums",
        headerClassName: "text-end",
      },
      {
        id: "writtenOff",
        header: tSafe("accounting.fixedAssets.writtenOff", "Written off"),
        cell: (asset) => (asset.status === "voided" ? "—" : money(asset.accumulated)),
        className: "hidden text-end tabular-nums sm:table-cell",
        headerClassName: "hidden text-end sm:table-cell",
      },
      {
        id: "bookValue",
        role: "money",
        header: tSafe("accounting.fixedAssets.bookValue", "Book value"),
        cell: (asset) => (asset.status === "active" ? money(asset.bookValue) : "—"),
        className: "text-end tabular-nums",
        headerClassName: "text-end",
      },
    ],
    [money, statusLabel, tSafe],
  );

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "all", label: tSafe("accounting.fixedAssets.showAll", "All") },
      { id: "active", label: statusLabel("active") },
      { id: "disposed", label: statusLabel("disposed") },
      { id: "voided", label: statusLabel("voided") },
    ],
    [statusLabel, tSafe],
  );
  const header = buildAdminCommerceTableHeader({ title: tSafe("accounting.fixedAssets.title", "Fixed assets") });

  return (
    <div data-testid="fixed-asset-list">
      <DataTable
        data={rows}
        columns={columns}
        keyField="id"
        tabs={tabs}
        activeTab={status}
        onTabChange={(tab) => router.push(tab === "all" ? pathname : `${pathname}?status=${tab}`)}
        searchable
        searchPlaceholder={t("common.search")}
        searchValue={search}
        onSearchChange={setSearch}
        toolbarLayout={header.toolbarLayout}
        tabsVariant={header.tabsVariant}
        filtersVariant={header.filtersVariant}
        appearance={header.appearance}
        stackedTopControls={header.stackedTopControls}
        showToolbarSortButton={header.showToolbarSortButton}
        onRowClick={(asset) => router.push(`/accounting/fixed-assets/${asset.id}`)}
        rowActions={(asset) => [{ id: "open", label: tSafe("accounting.fixedAssets.open", "Open"), href: `/accounting/fixed-assets/${asset.id}`, next: true }]}
        rowActionsHeader=""
        emptyMessage={tSafe("accounting.fixedAssets.empty", "No fixed assets yet: a fridge, a counter, an air conditioner or a van the business keeps for years goes here.")}
      />
    </div>
  );
}

function FixedAssetFormDialog({ open, onOpenChange, options }: { open: boolean; onOpenChange: (open: boolean) => void; options: FixedAssetFormOptions }) {
  const { t, tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const { currency } = useCurrency();
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [locationId, setLocationId] = useState("");
  const [acquiredDay, setAcquiredDay] = useState(options.today);
  const [cost, setCost] = useState<number | undefined>(undefined);
  const [salvageValue, setSalvageValue] = useState<number | undefined>(0);
  const [years, setYears] = useState<number | undefined>(5);
  const [funding, setFunding] = useState<FixedAssetFunding>("paid");
  const [paidAccountId, setPaidAccountId] = useState(options.moneyAccounts[0]?.id ?? "");
  const [assetAccountId, setAssetAccountId] = useState(options.assetAccounts.find((account) => account.systemKey === "fixed_assets")?.id ?? options.assetAccounts[0]?.id ?? "");
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(() => `fixed-asset-${generateId()}`);

  const months = Math.round((years ?? 0) * 12);
  const inClosed = Boolean(options.closedThrough && acquiredDay <= options.closedThrough);
  const salvageTooHigh = (salvageValue ?? 0) > 0 && (cost ?? 0) > 0 && (salvageValue ?? 0) >= (cost ?? 0);
  const monthly = useMemo(() => {
    if (!cost || months < 1) return null;
    return depreciationSchedule({ cost, salvageValue: salvageValue ?? 0, usefulLifeMonths: months, startMonth: acquiredDay.slice(0, 7), currency: currency.code })[0]?.amount ?? 0;
  }, [acquiredDay, cost, currency, months, salvageValue]);
  const ready =
    name.trim().length > 0 &&
    (cost ?? 0) > 0 &&
    months >= 1 &&
    months <= MAX_USEFUL_LIFE_MONTHS &&
    !salvageTooHigh &&
    !inClosed &&
    acquiredDay <= options.today &&
    (funding === "existing" || Boolean(paidAccountId));

  const submit = async () => {
    if (!ready) return;
    setSaving(true);
    try {
      const { asset } = await apiClient.post<{ asset: { id: string; number: string } }>(
        "/api/accounting/fixed-assets",
        {
          name: name.trim(),
          description: description.trim() || null,
          locationId: locationId || null,
          acquiredDay,
          cost,
          salvageValue: salvageValue ?? 0,
          usefulLifeMonths: months,
          funding,
          paidAccountId: funding === "paid" ? paidAccountId : null,
          assetAccountId: assetAccountId || null,
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("accounting.fixedAssets.created", "{number} was entered", { number: asset.number }));
      router.push(`/accounting/fixed-assets/${asset.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.fixedAssets.createFailed", "The asset was not entered")));
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? null : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{tSafe("accounting.fixedAssets.new", "New asset")}</DialogTitle>
          <DialogDescription>
            {tSafe("accounting.fixedAssets.newHint", "What it cost is written off in equal monthly shares over its useful life, from the month it was acquired.")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="asset-name" required>{tSafe("accounting.fixedAssets.name", "Name")}</Label>
            <Input id="asset-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder={tSafe("accounting.fixedAssets.namePlaceholder", "Display fridge, front counter…")} disabled={saving} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asset-day">{tSafe("accounting.fixedAssets.acquired", "Acquired")}</Label>
            <DateField id="asset-day" value={acquiredDay} onChange={setAcquiredDay} disabled={saving} invalid={inClosed || acquiredDay > options.today} yearPicker />
            {inClosed ? (
              <p className="text-xs text-destructive">
                {tSafe("accounting.manual.closedPeriod", "The books are closed through {day}: choose a later date.", { day: options.closedThrough ?? "" })}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asset-branch">{tSafe("accounting.journals.branch", "Branch")}</Label>
            <NativeSelect id="asset-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled={saving}>
              <option value="">{tSafe("accounting.manual.noBranch", "The whole business")}</option>
              {options.branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asset-cost" required>{tSafe("accounting.fixedAssets.cost", "Cost")}</Label>
            <NumberInput id="asset-cost" value={cost} min={0} step={0.01} whenEmpty="keep" onValueChange={setCost} disabled={saving} className="text-end" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asset-life" required>{tSafe("accounting.fixedAssets.lifeYears", "Useful life (years)")}</Label>
            <NumberInput id="asset-life" value={years} min={0} max={MAX_USEFUL_LIFE_MONTHS / 12} step={0.5} whenEmpty="keep" onValueChange={setYears} disabled={saving} className="text-end" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="asset-salvage">{tSafe("accounting.fixedAssets.salvage", "Worth at the end")}</Label>
            <NumberInput id="asset-salvage" value={salvageValue} min={0} step={0.01} whenEmpty={0} onValueChange={setSalvageValue} disabled={saving} className="text-end" />
            {salvageTooHigh ? (
              <p className="text-xs text-destructive">{tSafe("accounting.fixedAssets.salvageTooHigh", "Must be less than what it cost")}</p>
            ) : (
              <p className="text-xs text-muted-foreground">{tSafe("accounting.fixedAssets.salvageHint", "What it could be sold for when its life is over; usually 0.")}</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>{tSafe("accounting.fixedAssets.monthly", "Written off each month")}</Label>
            <p className="pt-2 text-sm font-medium tabular-nums">{monthly === null ? "—" : money(monthly)}</p>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="asset-funding">{tSafe("accounting.fixedAssets.funding", "How it came")}</Label>
            <NativeSelect id="asset-funding" value={funding} onChange={(event) => setFunding(event.target.value as FixedAssetFunding)} disabled={saving}>
              <option value="paid">{tSafe("accounting.fixedAssets.fundingPaid", "Bought: paid from a cash or bank account")}</option>
              <option value="existing">{tSafe("accounting.fixedAssets.fundingExisting", "Already owned when the books began")}</option>
            </NativeSelect>
            {funding === "existing" ? (
              <p className="text-xs text-muted-foreground">
                {tSafe("accounting.fixedAssets.fundingExistingHint", "Type what it is worth today as its cost, and the years it has left. It goes to opening balance equity; no money moves.")}
              </p>
            ) : null}
          </div>
          {funding === "paid" ? (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="asset-paid">{tSafe("accounting.fixedAssets.paidFrom", "Paid from")}</Label>
              <NativeSelect id="asset-paid" value={paidAccountId} onChange={(event) => setPaidAccountId(event.target.value)} disabled={saving}>
                {options.moneyAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} · {accountName(account)}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          {options.assetAccounts.length > 1 ? (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="asset-account">{tSafe("accounting.fixedAssets.assetAccount", "Asset account")}</Label>
              <NativeSelect id="asset-account" value={assetAccountId} onChange={(event) => setAssetAccountId(event.target.value)} disabled={saving}>
                {options.assetAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} · {accountName(account)}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="asset-description">{tSafe("accounting.fixedAssets.descriptionLabel", "Notes (optional)")}</Label>
            <Textarea id="asset-description" rows={2} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} disabled={saving} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={saving || !ready} onClick={() => void submit()}>
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("accounting.fixedAssets.enter", "Enter asset")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
