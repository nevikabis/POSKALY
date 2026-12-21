"use client";

import { Fragment, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Printer } from "@/components/icons/i/printer";
import { Snowflake } from "@/components/icons/i/snowflake";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordCell, RecordEnd, RecordGroup, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { MedicineBadges } from "@/components/pharmacy/medicine-badges";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import type { FridgeList } from "@/lib/pharmacy/medicine-view";
import type { LocationRow } from "@/lib/locations/locations";

/**
 * BT T3 Pharmacy (D-759): Products → Fridge list, what must be kept cold at a branch (`pharmacy.fridge.read`): the
 * refrigerator's medicines, then the freezer's, each with its units on hand and its batches there, soonest expiry first
 * (across the medicines of the group, not within each medicine) and the expired said, so the pharmacist checks the fridge against it. "Print" prints the list for the fridge door (the
 * page's controls stay off the paper). A pharmacy's alone (PAGE_FEATURES).
 *
 * POS-107 1D: on screen a `RecordList` grouped by place, one row per batch, the expired said in a word beside the date; the
 * paper is its own plain table, black on white and every batch, whatever the width of the sheet (a list that folds on a narrow
 * page would not be complete). What is listed and what is expired stay the server's: `expired` of each batch.
 */

type Item = FridgeList["products"][number];

export type FridgeRow = { item: Item; key: string; number: string; expiry: string | null; onHand: number; expired: boolean; unbatched?: boolean };

/** The group's batches in one run, the earliest expiry first, a batch with no date last; equal days keep the server's order. */
export function fridgeRows(items: readonly Item[]): FridgeRow[] {
  const rows = items.flatMap((item) => batchRows(item).map((row) => ({ ...row, item })));
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      if (a.row.expiry === b.row.expiry) return a.index - b.index;
      if (a.row.expiry === null) return 1;
      if (b.row.expiry === null) return -1;
      return a.row.expiry < b.row.expiry ? -1 : 1;
    })
    .map(({ row }) => row);
}

export function fridgeGroups(products: readonly Item[], onlyInStock: boolean): Array<{ storage: Item["storage"]; items: Item[]; rows: FridgeRow[] }> {
  const shown = onlyInStock ? products.filter((item) => Number(item.onHand) > 0) : [...products];
  return (["refrigerated", "frozen"] as const)
    .map((storage) => {
      const items = shown.filter((item) => item.storage === storage);
      return { storage, items, rows: fridgeRows(items) };
    })
    .filter((group) => group.items.length > 0);
}

export function FridgeListPage({ initialBranchId }: { initialBranchId?: string | null }) {
  const t = useTranslations("pharmacy.fridge");
  const tf = useTranslations("pharmacy.medicine.forms");
  const formatQuantity = useFormatQuantity();
  // D-800: a batch's expiry and the list's day as the rest of the app writes a day ("Dec 20, 2026").
  const locale = useLocale();
  const formatDay = (day: string | null) => formatCalendarDay(day, locale);
  const [branches, setBranches] = useState<Array<{ id: string; name: string }> | null>(null);
  const [branchId, setBranchId] = useState("");
  const [list, setList] = useState<FridgeList | null>(null);
  const [failed, setFailed] = useState<{ message: string; failure: unknown } | null>(null);
  const [onlyInStock, setOnlyInStock] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ locations: LocationRow[] }>("/api/v1/locations")
      .then((answer) => {
        if (!live) return;
        const stocking = answer.locations.filter((row) => row.isActive && row.stocksInventory).map((row) => ({ id: row.id, name: row.name, isDefault: row.isDefault }));
        setBranches(stocking);
        setBranchId(stocking.find((row) => row.id === initialBranchId)?.id ?? stocking.find((row) => row.isDefault)?.id ?? stocking[0]?.id ?? "");
      })
      .catch(() => live && setBranches([]));
    return () => {
      live = false;
    };
  }, [initialBranchId]);

  useEffect(() => {
    if (!branchId) return;
    let live = true;
    setList(null);
    setFailed(null);
    native(api.GET("/api/v1/pharmacy/fridge-list", { params: { query: { locationId: branchId } } }))
      .then((answer) => live && setList(answer))
      .catch((error) => live && setFailed({ message: describeApiError(error, t("loadFailed")), failure: error }));
    return () => {
      live = false;
    };
  }, [branchId, attempt, t]);

  const groups = list ? fridgeGroups(list.products, onlyInStock) : [];
  const columns: RecordColumn[] = [
    { key: "medicine", head: t("product"), width: "minmax(0,1fr)" },
    { key: "batch", head: t("batch"), width: "9rem" },
    { key: "stock", head: t("inStock"), width: "7rem", end: true },
    { key: "expiry", head: t("expiry"), width: "11rem" },
  ];
  const oneBranch = branches !== null && branches.length === 1;

  return (
    <PageShell data-fridge-list="">
      <div className="print:hidden">
        <PageHeader
          title={t("title")}
          description={t("shortDescription")}
          secondary={[
            <Button key="print" type="button" variant="secondary" disabled={!list} onClick={() => window.print()} data-print-fridge="">
              <Printer className="size-4" aria-hidden />
              {t("print")}
            </Button>,
          ]}
        />
      </div>

      <FiltersBar className="print:hidden" end={list && list.products.length > 0 ? t("asOf", { branch: list.location.name, day: formatDay(list.today) }) : undefined}>
        {oneBranch ? null : (
          <NativeSelect aria-label={t("branch")} value={branchId} onChange={(event) => setBranchId(event.target.value)} disabled={!branches || branches.length === 0}>
            {(branches ?? []).map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
        )}
        <div className="flex items-center gap-2">
          <Checkbox id="fridge-in-stock" checked={onlyInStock} onCheckedChange={setOnlyInStock} data-only-in-stock="" />
          <Label htmlFor="fridge-in-stock" className="text-small text-ink-2">{t("onlyInStock")}</Label>
        </div>
      </FiltersBar>

      {branches && branches.length === 0 ? (
        <EmptyState kind="empty" icon={<Snowflake />} title={t("noBranch")} />
      ) : failed ? (
        <EmptyState kind="error" title={failed.message} failure={failed.failure} onRetry={() => setAttempt((count) => count + 1)} retryLabel={t("retry")} />
      ) : branchId && !list ? (
        <RecordList columns={columns} aria-busy="true" className="print:hidden">
          <RecordLoading rows={6} face />
        </RecordList>
      ) : list && list.products.length === 0 ? (
        <EmptyState kind="empty" icon={<Snowflake />} title={t("emptyTitle")} description={t("empty")} />
      ) : list && groups.length === 0 ? (
        <EmptyState kind="empty" icon={<Snowflake />} title={t("emptyInStock")} />
      ) : null}

      {list && groups.length > 0 ? (
        <>
          <RecordList columns={columns} className="print:hidden">
            {groups.map((group) => (
              <section key={group.storage} data-fridge-group={group.storage}>
                <RecordGroup icon={Snowflake} count={group.items.length}>{t(group.storage)}</RecordGroup>
                <RecordRows>
                  {group.rows.map((row, index) => {
                    const item = row.item;
                    return (
                      <li key={`${item.productId}:${row.key}`} className={RECORD_ROW} data-fridge-item={group.rows.findIndex((other) => other.item === item) === index ? item.productId : undefined}>
                        <RecordLead>
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-body font-semibold text-ink">{item.name}</span>
                            <MedicineBadges medicine={{ ...item, storage: null }} />
                          </span>
                          <span className="block truncate text-caption text-ink-3">{[item.label, item.dosageForm ? tf(item.dosageForm) : "", item.sku ?? ""].filter(Boolean).join(" · ")}</span>
                          <span className="block text-caption text-ink-2 @3xl/records:hidden">
                            {row.unbatched ? t("noBatch") : row.number || "—"} · {row.expiry ? formatDay(row.expiry) : row.unbatched ? "" : t("noExpiry")}
                          </span>
                        </RecordLead>
                        <RecordCell data-fridge-batch={row.number}>{row.unbatched ? <span className="text-ink-3">{t("noBatch")}</span> : row.number || "—"}</RecordCell>
                        <RecordCell end className="text-ink">{formatQuantity(row.onHand)}</RecordCell>
                        <RecordCell data-expired={row.expired || undefined}>
                          {row.expiry ? formatDay(row.expiry) : row.unbatched ? "" : t("noExpiry")}
                          {row.expired ? <span className="ms-2 rounded-badge border border-status-danger-line bg-status-danger-soft px-1.5 text-caption font-semibold text-status-danger-ink">{t("expired")}</span> : null}
                        </RecordCell>
                        <RecordEnd className="@3xl/records:hidden">
                          <span className="text-body font-medium tabular-nums text-ink">{formatQuantity(row.onHand)}</span>
                          {row.expired ? <span className="rounded-badge border border-status-danger-line bg-status-danger-soft px-1.5 text-caption font-semibold text-status-danger-ink">{t("expired")}</span> : null}
                        </RecordEnd>
                      </li>
                    );
                  })}
                </RecordRows>
              </section>
            ))}
          </RecordList>

          {/* The paper: plain, black on white, every batch, the sheet's width whatever it is. */}
          <div className="hidden space-y-4 text-black print:block" data-fridge-paper="">
            <h1 className="text-xl font-semibold">{t("title")}</h1>
            <p className="text-sm">{t("asOf", { branch: list.location.name, day: formatDay(list.today) })}</p>
            {groups.map((group) => (
              <section key={group.storage} className="space-y-2 break-inside-avoid">
                <h2 className="text-sm font-semibold">{t(group.storage)}</h2>
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-black text-start">
                      <th className="py-1.5 pe-3 text-start font-medium">{t("product")}</th>
                      <th className="py-1.5 pe-3 text-start font-medium">{t("batch")}</th>
                      <th className="py-1.5 pe-3 text-end font-medium">{t("inStock")}</th>
                      <th className="py-1.5 text-start font-medium">{t("expiry")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map((row) => {
                      const item = row.item;
                      return (
                        <tr key={`${item.productId}:${row.key}`} className="border-b border-black align-top">
                          <td className="py-1.5 pe-3">
                            <span className="font-medium">{item.name}</span>
                            <span className="block text-xs">{[item.label, item.dosageForm ? tf(item.dosageForm) : "", item.sku ?? ""].filter(Boolean).join(" · ")}</span>
                          </td>
                          <td className="py-1.5 pe-3">{row.unbatched ? t("noBatch") : row.number || "—"}</td>
                          <td className="py-1.5 pe-3 text-end tabular-nums">{formatQuantity(row.onHand)}</td>
                          <td className={row.expired ? "py-1.5 font-semibold" : "py-1.5"}>
                            {row.expiry ? formatDay(row.expiry) : row.unbatched ? "" : t("noExpiry")}
                            {row.expired ? ` · ${t("expired")}` : ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            ))}
            <p className="pt-6 text-sm">{t("checked")}: ____________________</p>
          </div>
        </>
      ) : null}
    </PageShell>
  );
}

/** One row per batch; the units without a batch are a row of their own; a medicine with neither still has its one row. */
function batchRows(item: Item) {
  const rows: Array<Omit<FridgeRow, "item">> = [
    ...item.batches.map((batch) => ({ key: `${batch.number}:${batch.expiry}`, number: batch.number, expiry: batch.expiry, onHand: Number(batch.onHand), expired: batch.expired })),
    ...(Number(item.withoutBatch) > 0 ? [{ key: "none", number: "", expiry: null, onHand: Number(item.withoutBatch), expired: false, unbatched: true }] : []),
  ];
  return rows.length > 0 ? rows : [{ key: "none", number: "", expiry: null, onHand: Number(item.onHand), expired: false, unbatched: false }];
}
