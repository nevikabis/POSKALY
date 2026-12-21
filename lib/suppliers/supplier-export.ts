import "server-only";

import { and, asc, inArray, type SQL } from "drizzle-orm";
import { byBytes } from "@/lib/access/pg-helpers";
import { AuthorizationError } from "@/lib/api/errors";
import { csvLine } from "@/lib/catalog/csv";
import { getDb } from "@/lib/pg/client";
import { suppliers } from "@/lib/pg/schema";
import { supplierPayableWithin } from "@/lib/suppliers/supplier-branch-payable";
import { supplierListCondition, supplierListFilter } from "@/lib/suppliers/suppliers";
import { supplierRecordOf, type SupplierRecord } from "@/lib/suppliers/supplier-record";
import type { SupplierListQuery } from "@/lib/suppliers/supplier-schemas";

/** The supplier file: one row per supplier, for the list's filters. */

export const SUPPLIER_EXPORT_MAX_ROWS = 100_000;

export const SUPPLIER_EXPORT_HEADERS = [
  "Name",
  "Code",
  "Contact",
  "Phone",
  "Email",
  "Website",
  "Tax ID",
  "Payment Terms (days)",
  "Address 1",
  "Address 2",
  "City",
  "Province",
  "Country Code",
  "Zip",
  "Tags",
  "Payable",
  "Status",
  "Created",
] as const;

type Doc = SupplierRecord;

/** Rows read at a time, so a large list is never held whole as rows. */
const EXPORT_BATCH = 2000;

/** The "Payable" column, left out of the file for a viewer without `suppliers.view_balance`. */
const PAYABLE_COLUMN = SUPPLIER_EXPORT_HEADERS.indexOf("Payable");

function withBalance<T>(cells: readonly T[], showBalance: boolean): T[] {
  return showBalance ? [...cells] : cells.filter((_, index) => index !== PAYABLE_COLUMN);
}

export function supplierExportHeaders(showBalance = true): string[] {
  return withBalance(SUPPLIER_EXPORT_HEADERS, showBalance);
}

export function supplierExportRow(supplier: Doc, showBalance = true): Array<string | number> {
  return withBalance(supplierExportCells(supplier), showBalance);
}

function supplierExportCells(supplier: Doc): Array<string | number> {
  const address = supplier.address ?? {};
  return [
    supplier.name,
    supplier.code ?? "",
    supplier.contactName ?? "",
    supplier.phone ?? "",
    supplier.email ?? "",
    supplier.website ?? "",
    supplier.taxId ?? "",
    Number(supplier.paymentTermsDays ?? 0),
    address.street ?? "",
    address.apartment ?? "",
    address.city ?? "",
    address.state ?? "",
    address.country ?? "",
    address.postalCode ?? "",
    (supplier.tags ?? []).join(", "),
    Number(supplier.balances?.payable ?? 0),
    supplier.isActive === false ? "archived" : "active",
    new Date(supplier.createdAt ?? 0).toISOString().slice(0, 10),
  ];
}

/**
 * Without `showBalance` the file has no Payable column, and the "owed" filter is refused.
 * With `locationIds` (G8) the column and the "owed" filter are what those branches owe.
 */
export async function buildSupplierExport(
  query: Pick<SupplierListQuery, "search" | "tag" | "status">,
  options: { showBalance?: boolean; locationIds?: readonly string[] | null; currency?: string } = {},
): Promise<{ lines: string[]; count: number }> {
  const showBalance = options.showBalance ?? true;
  if (!showBalance && query.status === "owed") throw new AuthorizationError("You may not see what is owed to suppliers");
  const within = showBalance && options.locationIds ? await supplierPayableWithin(options.locationIds, { currency: options.currency ?? "USD" }) : null;
  const filter: SQL | undefined =
    query.status === "owed" && within
      ? and(supplierListFilter(query), inArray(suppliers._id, [...within.entries()].filter(([, value]) => value > 0).map(([id]) => id)))
      : supplierListCondition(query);
  const lines = [csvLine(supplierExportHeaders(showBalance))];
  let count = 0;
  for (let offset = 0; count < SUPPLIER_EXPORT_MAX_ROWS; offset += EXPORT_BATCH) {
    const page = await getDb()
      .select()
      .from(suppliers)
      .where(filter)
      .orderBy(asc(byBytes(suppliers.name)), asc(suppliers._id))
      .offset(offset)
      .limit(Math.min(EXPORT_BATCH, SUPPLIER_EXPORT_MAX_ROWS - count));
    for (const record of page.map(supplierRecordOf)) {
      const row = within ? { ...record, balances: { ...record.balances, payable: within.get(record._id) ?? 0 } } : record;
      lines.push(csvLine(supplierExportRow(row, showBalance)));
      count += 1;
    }
    if (page.length < EXPORT_BATCH) break;
  }
  return { lines, count };
}
