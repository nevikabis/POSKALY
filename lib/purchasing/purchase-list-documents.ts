import type { ReportDocument } from "@/lib/exports/report-document";
import { listDocument, rowCurrency, type ListFile } from "@/lib/exports/list-document";
import type { DocumentContext } from "@/lib/accounting/statements/statement-documents";
import type { GoodsReceiptListRow } from "@/lib/purchasing/goods-receipts";
import type { PurchaseOrderListRow } from "@/lib/purchasing/purchase-orders";
import type { PurchaseReturnListRow } from "@/lib/purchasing/purchase-returns";
import type { SupplierBillListRow } from "@/lib/purchasing/supplier-bills";
import type { SupplierPaymentListRow } from "@/lib/purchasing/supplier-payments";

/**
 * The Purchases lists as files (2026-10-27): each list as filtered on the
 * screen (tab, search, branch, dates; the viewer's branches), every row up to
 * the export limit, in the list's order and the screen's words, so every list
 * offers the same CSV and PDF the journals and customer receipts do
 * (lib/exports/list-document.ts).
 */

const ORDER_STATUS_FALLBACK: Record<PurchaseOrderListRow["status"], string> = {
  draft: "Draft",
  sent: "Sent",
  partially_received: "Partly received",
  received: "Received",
  closed: "Closed",
  cancelled: "Cancelled",
};

export function purchaseOrderListDocument(file: ListFile<PurchaseOrderListRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("purchasing.orders.title", "Purchase orders"), filename: "purchase-orders", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("purchasing.orders.columns.order", "Order") },
      { key: "date", label: t("purchasing.fields.orderDate", "Order date"), kind: "day" },
      { key: "supplier", label: t("purchasing.fields.supplier", "Supplier") },
      { key: "branch", label: t("purchasing.fields.branch", "Branch") },
      { key: "status", label: t("common.status", "Status") },
      { key: "ordered", label: t("purchasing.fields.quantity", "Quantity"), kind: "number" },
      { key: "received", label: t("purchasing.orders.columns.received", "Received"), kind: "number" },
      { key: "total", label: t("purchasing.totals.total", "Total"), kind: "money" },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.orderDate),
        supplier: row.supplier.name,
        branch: row.location.name,
        status: t(`purchasing.orderStatus.${row.status}`, ORDER_STATUS_FALLBACK[row.status]),
        ordered: row.orderedUnits,
        received: row.receivedUnits,
        total: row.total,
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}

const BILLING_FALLBACK: Record<GoodsReceiptListRow["billingStatus"], string> = {
  unbilled: "Not billed",
  partially_billed: "Partly billed",
  billed: "Billed",
};

export function goodsReceiptListDocument(file: ListFile<GoodsReceiptListRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("purchasing.receipts.title", "Goods received"), filename: "goods-received", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("purchasing.receipts.columns.receipt", "Receipt") },
      { key: "date", label: t("purchasing.fields.receivedAt", "Received on"), kind: "day" },
      { key: "supplier", label: t("purchasing.fields.supplier", "Supplier") },
      { key: "branch", label: t("purchasing.fields.branch", "Branch") },
      { key: "order", label: t("purchasing.receipts.order", "Order") },
      { key: "units", label: t("purchasing.returns.columns.units", "Units"), kind: "number" },
      { key: "value", label: t("purchasing.columns.value", "Value"), kind: "money" },
      { key: "status", label: t("common.status", "Status") },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.receivedAt),
        supplier: row.supplier.name,
        branch: row.location.name,
        order: row.purchaseOrder?.number ?? "",
        units: row.units,
        value: row.totalValue,
        status:
          row.status === "reversed"
            ? t("purchasing.receipts.status.reversed", "Reversed")
            : t(`purchasing.billingStatus.${row.billingStatus}`, BILLING_FALLBACK[row.billingStatus]),
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}

const BILL_STATUS_FALLBACK: Record<SupplierBillListRow["status"], string> = {
  unpaid: "Unpaid",
  partially_paid: "Partly paid",
  paid: "Paid",
  void: "Void",
};

export function supplierBillListDocument(file: ListFile<SupplierBillListRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("purchasing.bills.title", "Supplier bills"), filename: "supplier-bills", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("purchasing.bills.columns.bill", "Bill") },
      { key: "date", label: t("purchasing.fields.billDate", "Bill date"), kind: "day" },
      { key: "due", label: t("purchasing.fields.dueDate", "Due date"), kind: "day" },
      { key: "supplier", label: t("purchasing.fields.supplier", "Supplier") },
      { key: "reference", label: t("purchasing.fields.invoiceNumber", "Supplier's invoice number") },
      { key: "branch", label: t("purchasing.fields.branch", "Branch") },
      { key: "total", label: t("purchasing.totals.total", "Total"), kind: "money" },
      { key: "left", label: t("purchasing.bills.columns.due", "Left to pay"), kind: "money" },
      { key: "status", label: t("common.status", "Status") },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.billDate),
        due: file.dayOf(row.dueDate),
        supplier: row.supplier.name,
        reference: row.supplierReference ?? "",
        branch: row.location.name,
        total: row.total,
        left: row.dueAmount,
        status: row.overdue
          ? t("purchasing.billStatus.overdue", "Overdue")
          : t(`purchasing.billStatus.${row.status}`, BILL_STATUS_FALLBACK[row.status]),
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}

export function supplierPaymentListDocument(file: ListFile<SupplierPaymentListRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("purchasing.payments.title", "Supplier payments"), filename: "supplier-payments", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("purchasing.payments.columns.payment", "Payment") },
      { key: "date", label: t("purchasing.payments.paidAt", "Paid on"), kind: "day" },
      { key: "supplier", label: t("purchasing.fields.supplier", "Supplier") },
      { key: "branch", label: t("purchasing.fields.branch", "Branch") },
      { key: "method", label: t("purchasing.payments.method", "How it was paid") },
      { key: "reference", label: t("purchasing.payments.reference", "Cheque or transfer number") },
      { key: "amount", label: t("purchasing.payments.amount", "Amount"), kind: "money" },
      { key: "advance", label: t("purchasing.payments.unallocated", "Advance"), kind: "money" },
      { key: "bills", label: t("purchasing.payments.columns.bills", "Bills"), kind: "number" },
      { key: "status", label: t("common.status", "Status") },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.paidAt),
        supplier: row.supplier.name,
        branch: row.location.name,
        method: row.method ? t(`purchasing.payments.methods.${row.method}`, row.method) : "",
        reference: row.reference ?? "",
        amount: row.amount,
        // A reversed payment holds no advance any more.
        advance: row.status === "posted" ? row.unallocatedAmount : 0,
        bills: row.bills,
        status: row.status === "reversed" ? t("purchasing.payments.status.reversed", "Reversed") : "",
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}

const REASON_FALLBACK: Record<PurchaseReturnListRow["reason"], string> = {
  damaged: "Damaged",
  wrong_item: "Wrong item",
  expired: "Expired",
  excess: "More than ordered",
  quality: "Poor quality",
  other: "Other",
};

export function purchaseReturnListDocument(file: ListFile<PurchaseReturnListRow>, ctx: DocumentContext): ReportDocument {
  const { t } = ctx;
  return listDocument(
    ctx,
    { title: t("purchasing.returns.title", "Purchase returns"), filename: "purchase-returns", currency: file.currency, period: file.period },
    [
      { key: "number", label: t("purchasing.returns.columns.return", "Return") },
      { key: "date", label: t("purchasing.returns.returnedAt", "Returned on"), kind: "day" },
      { key: "supplier", label: t("purchasing.fields.supplier", "Supplier") },
      { key: "branch", label: t("purchasing.fields.branch", "Branch") },
      { key: "receipt", label: t("purchasing.receipts.columns.receipt", "Receipt") },
      { key: "reason", label: t("purchasing.returns.reason", "Reason") },
      { key: "units", label: t("purchasing.returns.columns.units", "Units"), kind: "number" },
      { key: "value", label: t("purchasing.columns.value", "Value"), kind: "money" },
      { key: "credit", label: t("purchasing.returns.columns.credit", "Off what is owed"), kind: "money" },
    ],
    file.rows.map((row) => ({
      cells: {
        number: row.number,
        date: file.dayOf(row.returnedAt),
        supplier: row.supplier.name,
        branch: row.location.name,
        receipt: row.goodsReceipt.number,
        reason: t(`purchasing.returnReason.${row.reason}`, REASON_FALLBACK[row.reason]),
        units: row.units,
        value: row.totalValue,
        credit: row.payableCredit,
      },
      ...rowCurrency(row, file.currency),
    })),
  );
}
