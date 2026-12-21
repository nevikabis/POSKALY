"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { FileText } from "@/components/icons/i/file-text";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { BillStatusBadge, Notice, PurchaseOrderStatusBadge } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { PurchaseOrderStatus, SupplierBillStatus } from "@/lib/purchasing/purchase-statuses";
import type { SupplierPurchaseSummary, SupplierStatementRow } from "@/lib/purchasing/supplier-ledger";
import { useCurrency } from "@/providers/currency-provider";

/**
 * The supplier page's Purchases tab (P1): what is owed and open with them, the
 * latest orders, bills and payments, and their documents in date order with a
 * running balance. The statement here is the documents' own; G2's Statement
 * tab reads the postings.
 */
export function SupplierPurchasesTab({ supplierId, permissions }: { supplierId: string; permissions: readonly string[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { formatPrice } = useCurrency();
  const [summary, setSummary] = useState<SupplierPurchaseSummary | null>(null);
  const [statement, setStatement] = useState<{ rows: SupplierStatementRow[]; balance: number; scoped: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([
      apiClient.get<{ summary: SupplierPurchaseSummary }>(`/api/purchases/suppliers/${supplierId}/summary`),
      apiClient.get<{ statement: { rows: SupplierStatementRow[]; balance: number; scoped: boolean } }>(`/api/purchases/suppliers/${supplierId}/statement`),
    ])
      .then(([first, second]) => {
        if (!live) return;
        setSummary(first.summary);
        setStatement(second.statement);
      })
      .catch((caught) => live && setError(describeApiError(caught, tSafe("purchasing.supplierTab.failed", "The purchases could not be loaded"))));
    return () => {
      live = false;
    };
  }, [supplierId, tSafe]);

  if (error) return <Notice tone="rose">{error}</Notice>;
  if (!summary || !statement) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("purchasing.picker.searching", "Searching…")}
      </p>
    );
  }

  const kindLabel = (kind: SupplierStatementRow["kind"]) =>
    ({
      bill: tSafe("purchasing.supplierTab.kind.bill", "Bill"),
      payment: tSafe("purchasing.supplierTab.kind.payment", "Payment"),
      reversal: tSafe("purchasing.supplierTab.kind.reversal", "Payment reversed"),
      return: tSafe("purchasing.supplierTab.kind.return", "Return"),
      // G2: a payable carried over from the old system (no page of its own: the Statement tab lists it).
      opening: tSafe("payables.statement.kind.opening", "Opening due"),
      opening_reversal: tSafe("payables.statement.kind.opening_reversal", "Opening due reversed"),
      bill_void: tSafe("payables.statement.kind.bill_void", "Bill voided"),
      return_refund: tSafe("payables.statement.kind.return_refund", "Return credit paid back"),
      advance_refund: tSafe("payables.statement.kind.advance_refund", "Advance paid back"),
    })[kind];
  const hrefOf = (row: SupplierStatementRow) =>
    row.kind === "opening" || row.kind === "opening_reversal"
      ? null
      : row.kind === "bill" || row.kind === "bill_void"
        ? `/purchases/bills/${row.id}`
        : row.kind === "payment" || row.kind === "reversal" || row.kind === "advance_refund"
          ? `/purchases/payments/${row.id}`
          : `/purchases/returns/${row.id}`;

  return (
    <div className="space-y-4" data-testid="supplier-purchases">
      <div className="flex flex-wrap gap-2">
        {hasPermission(permissions, "purchasing.create") && summary.supplier.isActive ? (
          <Button size="sm" asChild>
            <Link href={`/purchases/orders/new?supplierId=${supplierId}`}>
              <ShoppingCart className="me-1.5 h-4 w-4" />
              {tSafe("purchasing.orders.create", "New order")}
            </Link>
          </Button>
        ) : null}
        {hasPermission(permissions, "purchasing.bill") ? (
          <Button size="sm" variant="secondary" asChild>
            <Link href={`/purchases/bills/new?supplierId=${supplierId}`}>
              <FileText className="me-1.5 h-4 w-4" />
              {tSafe("purchasing.bills.create", "Record a bill")}
            </Link>
          </Button>
        ) : null}
        {hasPermission(permissions, "purchasing.pay") ? (
          <Button size="sm" variant="secondary" asChild>
            <Link href={`/purchases/payments/new?supplierId=${supplierId}`}>
              <HandCoins className="me-1.5 h-4 w-4" />
              {tSafe("purchasing.payments.create", "Pay a supplier")}
            </Link>
          </Button>
        ) : null}
      </div>

      <StatStrip>
        {summary.payable !== null ? (
          <StatStripCell label={tSafe("purchasing.supplierTab.owed", "Owed to them")} value={formatPrice(summary.payable)} hint={summary.payable < 0 ? tSafe("purchasing.supplierTab.inCredit", "They hold your money (advances, returns)") : undefined} />
        ) : null}
        <StatStripCell
          label={tSafe("purchasing.supplierTab.openBills", "Open bills")}
          value={formatPrice(summary.openBills.due)}
          hint={tSafe("purchasing.supplierTab.openBillsCount", "{count, plural, one {# bill} other {# bills}}", { count: summary.openBills.count })}
        />
        <StatStripCell
          label={tSafe("purchasing.supplierTab.overdue", "Overdue")}
          value={formatPrice(summary.openBills.overdue)}
          tone={summary.openBills.overdue > 0 ? "rose" : undefined}
          hint={tSafe("purchasing.supplierTab.openBillsCount", "{count, plural, one {# bill} other {# bills}}", { count: summary.openBills.overdueCount })}
        />
        <StatStripCell
          label={tSafe("purchasing.supplierTab.waiting", "Waiting")}
          value={tSafe("purchasing.supplierTab.waitingValue", "{orders} orders · {receipts} to bill", { orders: summary.openOrders, receipts: summary.unbilledReceipts })}
          hint={summary.advances > 0 ? tSafe("purchasing.supplierTab.advances", "{amount} in advances", { amount: formatPrice(summary.advances) }) : undefined}
        />
      </StatStrip>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("purchasing.orders.title", "Purchase orders")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Recent
              empty={tSafe("purchasing.orders.empty", "No purchase orders found")}
              rows={summary.recent.orders.map((row) => ({
                id: row.id,
                href: `/purchases/orders/${row.id}`,
                number: row.number,
                badge: <PurchaseOrderStatusBadge status={row.status as PurchaseOrderStatus} />,
                amount: formatPrice(row.total),
              }))}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("purchasing.bills.title", "Supplier bills")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Recent
              empty={tSafe("purchasing.bills.empty", "No supplier bills found")}
              rows={summary.recent.bills.map((row) => ({
                id: row.id,
                href: `/purchases/bills/${row.id}`,
                number: row.number,
                badge: <BillStatusBadge status={row.status as SupplierBillStatus} overdue={row.dueAmount > 0 && new Date(row.dueDate) < new Date()} />,
                amount: formatPrice(row.total),
              }))}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("purchasing.payments.title", "Supplier payments")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Recent
              empty={tSafe("purchasing.payments.empty", "No supplier payments found")}
              rows={summary.recent.payments.map((row) => ({
                id: row.id,
                href: `/purchases/payments/${row.id}`,
                number: row.number,
                badge: <span className="text-xs text-muted-foreground"><DateCell date={row.paidAt} format="medium" /></span>,
                amount: formatPrice(row.amount),
              }))}
            />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("purchasing.supplierTab.documents", "Bills, payments and returns")}</CardTitle>
          <CardDescription>
            {statement.scoped
              ? tSafe("purchasing.supplierTab.scoped", "Your branches' documents only, so the running balance is theirs.")
              : tSafe("purchasing.supplierTab.documentsHint", "In date order with a running balance. The accounting statement comes with the accounts.")}
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {statement.rows.length === 0 ? (
            <p className="rounded-control border border-dashed border-border-strong p-6 text-center text-sm text-muted-foreground">{tSafe("purchasing.supplierTab.noDocuments", "Nothing billed or paid yet.")}</p>
          ) : (
            <TableFrame tableClassName="min-w-[560px]" data-testid="supplier-statement">
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("purchasing.supplierTab.date", "Date")}</TableHead>
                  <TableHead>{tSafe("purchasing.supplierTab.document", "Document")}</TableHead>
                  <TableHead className="text-end">{tSafe("purchasing.supplierTab.billed", "Billed")}</TableHead>
                  <TableHead className="text-end">{tSafe("purchasing.supplierTab.settled", "Paid or credited")}</TableHead>
                  <TableHead className="text-end">{tSafe("purchasing.supplierTab.balance", "Balance")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {statement.rows.map((row) => (
                  <TableRow key={`${row.kind}-${row.id}`}>
                    <TableCell className="text-muted-foreground">
                      <DateCell date={row.date} format="medium" />
                    </TableCell>
                    <TableCell>
                      {hrefOf(row) ? (
                        <Link href={hrefOf(row)!} className="font-mono underline-offset-4 hover:underline">
                          {row.number}
                        </Link>
                      ) : (
                        <span className="font-mono">{row.number}</span>
                      )}
                      <span className="ms-2 text-caption text-ink-3">
                        {kindLabel(row.kind)}
                        {row.reference ? ` · ${row.reference}` : ""}
                      </span>
                    </TableCell>
                    <TableCell className="text-end tabular-nums">{row.billed ? formatPrice(row.billed) : ""}</TableCell>
                    <TableCell className="text-end tabular-nums">{row.settled ? formatPrice(row.settled) : ""}</TableCell>
                    <TableCell className="text-end font-medium tabular-nums">{formatPrice(row.balance)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Recent({ rows, empty }: { rows: Array<{ id: string; href: string; number: string; badge: React.ReactNode; amount: string }>; empty: string }) {
  if (rows.length === 0) return <p className="text-small text-ink-3">{empty}</p>;
  return (
    <ul className="divide-y divide-border text-small">
      {rows.map((row) => (
        <li key={row.id} className="flex items-center justify-between gap-2 py-2">
          <Link href={row.href} className="font-mono font-medium underline-offset-4 hover:underline">
            {row.number}
          </Link>
          {row.badge}
          <span className="tabular-nums">{row.amount}</span>
        </li>
      ))}
    </ul>
  );
}
