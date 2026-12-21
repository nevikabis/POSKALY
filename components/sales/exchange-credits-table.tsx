"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Banknote } from "@/components/icons/i/banknote";
import { Eye } from "@/components/icons/i/eye";
import { Gift } from "@/components/icons/i/gift";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { DataTable, DateCell, TextCell, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { generateId } from "@/components/catalog/option-helpers";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ExchangeCreditRow, OpenDrawer } from "@/lib/sales/exchange-credit";
import { useCurrencyFormatter } from "@/providers/currency-provider";

interface ExchangeCreditsTableProps {
  rows: ExchangeCreditRow[];
  drawers: OpenDrawer[];
  canStoreCredit: boolean;
  canPayCash: boolean;
  /** The business's timezone, for the times shown. */
  timeZone?: string;
}

/**
 * Sales → Returns → Exchange credit not spent (Q1): what a return refunded as
 * an exchange still owes, and the two ways to settle it — the customer's
 * store credit, or cash out of an open drawer at the return's branch. A list
 * like Returns beside it: a row opens its sale, the ⋯ menu settles it.
 */
export function ExchangeCreditsTable({ rows, drawers, canStoreCredit, canPayCash, timeZone }: ExchangeCreditsTableProps) {
  const t = useTranslations();
  const ts = useTranslations("sales");
  const tx = useTranslations("sales.exchangeCredits");
  const locale = useLocale();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const { confirm } = useConfirmation();
  const fp = useCurrencyFormatter(rows[0]?.currency);
  const [busy, setBusy] = useState<string | null>(null);
  const [cashFor, setCashFor] = useState<ExchangeCreditRow | null>(null);
  const [drawerId, setDrawerId] = useState("");

  const drawersAt = (locationId: string) => drawers.filter((drawer) => drawer.locationId === locationId);

  const settle = async (row: ExchangeCreditRow, body: { kind: "store_credit" | "cash"; registerSessionId?: string }) => {
    setBusy(row.returnId);
    try {
      await apiClient.post(`/api/sales/returns/${row.returnId}/exchange-credit`, body, {
        headers: { "Idempotency-Key": `exchange-credit-${generateId()}` },
      });
      toast.success(
        body.kind === "cash"
          ? tx("doneCash", { amount: fp(row.unspent) })
          : tx("doneStoreCredit", { amount: fp(row.unspent), name: row.customer?.name ?? "" }),
      );
      setCashFor(null);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tx("failed")));
    } finally {
      setBusy(null);
    }
  };

  const toStoreCredit = async (row: ExchangeCreditRow) => {
    if (!row.customer) return;
    const confirmed = await confirm({
      title: tx("storeCreditTitle", { amount: fp(row.unspent), name: row.customer.name }),
      description: tx("storeCreditBody", { number: row.number, name: row.customer.name }),
      confirmText: tx("toStoreCredit"),
      cancelText: t("common.cancel"),
    });
    if (confirmed) await settle(row, { kind: "store_credit" });
  };

  const openCash = (row: ExchangeCreditRow) => {
    setDrawerId(drawersAt(row.locationId)[0]?.sessionId ?? "");
    setCashFor(row);
  };

  const exchangeOf = (row: ExchangeCreditRow) =>
    row.exchangeSaleNumber
      ? row.exchangeSaleVoided
        ? tx("exchangeSaleVoided", { number: row.exchangeSaleNumber })
        : tx("exchangeSale", { number: row.exchangeSaleNumber })
      : "";

  const columns: DataTableColumn<ExchangeCreditRow>[] = [
    {
      id: "number",
      header: ts("columns.number"),
      cell: (row) => (
        <div>
          <span className="font-mono text-small font-medium text-foreground">{row.number}</span>
          <div className="text-caption text-ink-3 max-sm:hidden">
            {ts("returns.sale")} {row.saleNumber}
            {row.exchangeSaleNumber ? ` · ${exchangeOf(row)}` : ""}
          </div>
        </div>
      ),
      className: "w-[200px]",
      phone: "sub",
    },
    { id: "returnedAt", header: ts("columns.date"), cell: (row) => <DateCell date={row.returnedAt} format="datetime" timeZone={timeZone} />, className: "w-[170px] hidden md:table-cell", headerClassName: "hidden md:table-cell", phone: "sub" },
    { id: "customer", header: ts("columns.customer"), cell: (row) => <TextCell value={row.customer?.name || ts("walkIn")} />, className: "min-w-[140px]", phone: "title" },
    { id: "branch", header: ts("columns.branch"), cell: (row) => <TextCell value={row.locationName} />, className: "hidden lg:table-cell", headerClassName: "hidden lg:table-cell" },
    {
      id: "owed",
      header: tx("owed"),
      cell: (row) => (
        <div className="text-end tabular-nums">
          <div className="font-semibold">{fp(row.unspent)}</div>
          <div className="text-caption text-ink-3 max-sm:hidden">
            {tx("refunded", { amount: fp(row.refunded) })}
            {row.spent > 0 ? ` · ${tx("spent", { amount: fp(row.spent) })}` : ""}
          </div>
        </div>
      ),
      className: "w-[160px] text-end",
      headerClassName: "text-end",
      phone: "end",
    },
  ];

  // Every credit still owed is on the page, so the search runs here.
  const term = search.trim().toLocaleLowerCase(locale);
  const shown = term
    ? rows.filter((row) =>
        [row.number, row.saleNumber, row.exchangeSaleNumber ?? "", row.customer?.name ?? "", row.locationName].some((text) => text.toLocaleLowerCase(locale).includes(term)),
      )
    : rows;

  // The row's next step is the way it is settled, drawn beside the ⋯ (B4): the cash pay-out, else the store credit.
  const rowActions = (row: ExchangeCreditRow): DataTableAction[] => [
    { id: "open", label: ts("returns.openSale"), icon: <Eye className="h-4 w-4" />, href: `/sales/${row.saleId}` },
    ...(canStoreCredit && row.customer
      ? [{ id: "storeCredit", label: tx("toStoreCredit"), icon: busy === row.returnId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />, disabled: busy !== null, next: !canPayCash, onClick: () => void toStoreCredit(row) }]
      : []),
    ...(canPayCash ? [{ id: "cash", label: tx("payCash"), icon: <Banknote className="h-4 w-4" />, disabled: busy !== null, next: true, onClick: () => openCash(row) }] : []),
  ];

  const tableHeader = buildAdminCommerceTableHeader({ title: tx("title") });

  return (
    <>
      <DataTable
        data={shown}
        columns={columns}
        keyField="returnId"
        title={tableHeader.title}
        description={tx("description")}
        actions={tableHeader.actions}
        toolbarActions={tableHeader.toolbarActions}
        searchable
        searchPlaceholder={tx("searchPlaceholder")}
        searchValue={search}
        searchDebounceMs={0}
        onSearchChange={setSearch}
        toolbarLayout={tableHeader.toolbarLayout}
        tabsVariant={tableHeader.tabsVariant}
        filtersVariant={tableHeader.filtersVariant}
        appearance={tableHeader.appearance}
        stackedTopControls={tableHeader.stackedTopControls}
        showToolbarSortButton={tableHeader.showToolbarSortButton}
        rowHref={(row) => `/sales/${row.saleId}`}
        rowActions={rowActions}
        rowActionsHeader={t("common.actions")}
        rowActionsVariant="dropdown"
        emptyMessage={tx("empty")}
      />

      <Dialog open={cashFor !== null} onOpenChange={(open) => (open ? undefined : setCashFor(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{cashFor ? tx("cashTitle", { amount: fp(cashFor.unspent) }) : ""}</DialogTitle>
            <DialogDescription>{cashFor ? tx("cashBody", { branch: cashFor.locationName }) : ""}</DialogDescription>
          </DialogHeader>
          {cashFor && drawersAt(cashFor.locationId).length === 0 ? (
            <p className="text-small text-ink-2">{tx("noDrawer", { branch: cashFor.locationName })}</p>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="exchange-drawer">{tx("drawer")}</Label>
              <NativeSelect id="exchange-drawer" value={drawerId} onChange={(event) => setDrawerId(event.target.value)}>
                {(cashFor ? drawersAt(cashFor.locationId) : []).map((drawer) => (
                  <option key={drawer.sessionId} value={drawer.sessionId}>
                    {drawer.registerName} · {drawer.number}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setCashFor(null)} disabled={busy !== null}>
              {t("common.cancel")}
            </Button>
            <Button
              disabled={busy !== null || !drawerId || !cashFor || drawersAt(cashFor.locationId).length === 0}
              onClick={() => (cashFor ? void settle(cashFor, { kind: "cash", registerSessionId: drawerId }) : undefined)}
            >
              {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Banknote className="me-2 h-4 w-4" />}
              {tx("pay")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
