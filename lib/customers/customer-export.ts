import "server-only";

import { and, asc } from "drizzle-orm";
import { csvLine } from "@/lib/catalog/csv";
import { getDb } from "@/lib/pg/client";
import { customerGroups, customers, locations } from "@/lib/pg/schema";
import { assertDuesQueryAllowed, customerCrmFilter, customerListCondition, customerSegmentFilter } from "@/lib/customers/customers";
import type { SegmentViewer } from "@/lib/marketing/segments";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { customerRecordOf, type CustomerRecord } from "@/lib/customers/customer-record";
import {
  CUSTOMER_EXPORT_ONLY_HEADERS,
  CUSTOMER_TEMPLATE_COLUMNS,
  type CustomerImportField,
} from "@/lib/customers/customer-import-format";
import type { CustomerListQuery } from "@/lib/customers/customer-schemas";
import { birthdayText } from "@/lib/customers/customer-marketing-fields";

/**
 * The customer export (main-app's customer-export): the import template's
 * columns, so the file goes back in as it came out, then the export-only
 * columns an import passes over (balances, status, created). The list's own
 * filters choose the rows, read through the same filter the list uses.
 * Marketing consent is written yes only for `subscribed` (P4: an import
 * reads no as "leave as they are"), with the birthday and the language.
 */

/** A business's whole customer book fits; a file past this asks for a filter. */
export const CUSTOMER_EXPORT_MAX_ROWS = 100_000;

/** Rows read at a time, oldest first, so a large book is never held whole as rows. */
const EXPORT_BATCH = 2000;

export const CUSTOMER_EXPORT_HEADERS = [
  ...CUSTOMER_TEMPLATE_COLUMNS.map((column) => column.header),
  ...CUSTOMER_EXPORT_ONLY_HEADERS,
];

/** `dues: false` leaves the due cell blank (see `customerDuesReadable`); the columns stay. */
export function customerExportRow(customer: CustomerRecord, groupName: string, branchName = "", options = { dues: true }): Array<string | number> {
  const address = customer.address ?? {};
  const cells: Record<CustomerImportField, string | number> = {
    name: customer.name,
    firstName: "",
    lastName: "",
    phone: customer.phone ?? "",
    email: customer.email ?? "",
    company: customer.company ?? "",
    taxId: customer.taxId ?? "",
    group: groupName,
    taxExempt: customer.taxExempt ? "yes" : "no",
    creditLimit: Number(customer.creditLimit ?? 0),
    address1: address.street ?? "",
    address2: address.apartment ?? "",
    city: address.city ?? "",
    province: address.state ?? "",
    country: address.country ?? "",
    zip: address.postalCode ?? "",
    addressPhone: "",
    tags: (customer.tags ?? []).join(", "),
    // Notes are signed records on the customer's page, not a cell.
    note: "",
    acceptsSms: customer.smsConsent === "subscribed" ? "yes" : "no",
    acceptsEmail: customer.emailConsent === "subscribed" ? "yes" : "no",
    acceptsMarketing: "",
    birthday: birthdayText(customer.birthday),
    language: customer.language ?? "",
  };
  return [
    ...CUSTOMER_TEMPLATE_COLUMNS.map((column) => cells[column.field]),
    branchName,
    options.dues ? Number(customer.balances?.due ?? 0) : "",
    Number(customer.balances?.storeCredit ?? 0),
    Number(customer.balances?.loyaltyPoints ?? 0),
    customer.isActive === false ? "archived" : "active",
    new Date(customer.createdAt ?? 0).toISOString().slice(0, 10),
  ];
}

/** The file's lines (header first) for a list query, and how many customers it holds. */
export async function buildCustomerExport(
  query: Pick<CustomerListQuery, "search" | "groupId" | "tag" | "status" | "locationId" | "tier" | "smsConsent" | "emailConsent" | "birthdayMonth" | "segmentId">,
  options: { dues: boolean; segmentViewer?: SegmentViewer },
): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  assertDuesQueryAllowed(query, options);
  // The list's CRM filters too (tier, consent, birthday month, segment): the file holds the rows on screen.
  const loyalty = (await getSettingsLean()).loyalty;
  const filter = and(
    customerListCondition(query),
    customerCrmFilter(query, loyalty),
    await customerSegmentFilter(query.segmentId, options.segmentViewer, loyalty),
  );
  const db = getDb();

  const [groups, branches] = await Promise.all([
    db.select({ _id: customerGroups._id, name: customerGroups.name }).from(customerGroups),
    db.select({ _id: locations._id, name: locations.name }).from(locations),
  ]);
  const groupNames = new Map(groups.map((group) => [group._id, group.name]));
  const branchNames = new Map(branches.map((location) => [location._id, location.name]));
  const lines = [csvLine(CUSTOMER_EXPORT_HEADERS)];
  let count = 0;
  let truncated = false;
  for (let offset = 0; ; offset += EXPORT_BATCH) {
    const page = await db
      .select()
      .from(customers)
      .where(filter)
      .orderBy(asc(customers.createdAt), asc(customers._id))
      .offset(offset)
      .limit(Math.min(EXPORT_BATCH, CUSTOMER_EXPORT_MAX_ROWS + 1 - count));
    for (const row of page) {
      if (count >= CUSTOMER_EXPORT_MAX_ROWS) {
        truncated = true;
        break;
      }
      const customer = customerRecordOf(row);
      lines.push(
        csvLine(
          customerExportRow(
            customer,
            customer.groupId ? (groupNames.get(customer.groupId) ?? "") : "",
            customer.createdLocationId ? (branchNames.get(customer.createdLocationId) ?? "") : "",
            options,
          ),
        ),
      );
      count += 1;
    }
    if (truncated || page.length < EXPORT_BATCH) break;
  }
  return { lines, count, truncated };
}
