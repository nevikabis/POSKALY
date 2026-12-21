/**
 * Which page a log row's record opens.
 *
 * Only a page that is *about that record* counts: a resource whose screen is a
 * list with no page of its own (expenses, roles, units, branches, settings, ...)
 * is plain text, so a click never lands somewhere that is not the thing the row
 * names. A deleted record, an id that is not a database id (a media key, a
 * settings section) and a resource this map has never heard of are plain text
 * too.
 *
 * Hrefs carry no locale prefix: the app's `Link` adds it.
 */

/**
 * The kinds of document behind a resource that covers several: `purchase`
 * (orders, bills, receipts, returns) and `inventory` (adjustments, counts, a
 * product's stock). The list read looks each id up and says which it is.
 */
export const RECORD_KINDS = [
  "purchaseOrder",
  "supplierBill",
  "goodsReceipt",
  "purchaseReturn",
  "stockAdjustment",
  "stockCount",
  "product",
] as const;

export type RecordKind = (typeof RECORD_KINDS)[number];

/** What the map needs to know about a row. Both `ActivityLogRow` and an entry fit. */
export interface ResourceLinkSubject {
  action?: string;
  resource: string;
  resourceId?: string;
  /** For `purchase` and `inventory` rows: which document the id names. */
  recordKind?: string;
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/** A resource that is one kind of record, with its page. */
const RESOURCE_TARGETS: Record<string, (id: string) => string> = {
  user: (id) => `/staff/${id}`,
  customer: (id) => `/customers/${id}`,
  supplier: (id) => `/suppliers/${id}`,
  product: (id) => `/products/${id}/edit`,
  brand: (id) => `/products/brands/${id}/edit`,
  category: (id) => `/products/categories/${id}/edit`,
  sale: (id) => `/sales/${id}`,
  registerSession: (id) => `/sales/register-sessions/${id}`,
  payment: (id) => `/purchases/payments/${id}`,
  transfer: (id) => `/inventory/transfers/${id}`,
  journal: (id) => `/accounting/journals/${id}`,
  fixedAsset: (id) => `/accounting/fixed-assets/${id}`,
  loan: (id) => `/accounting/owner-loans?tab=loans&loan=${id}`,
  customerReceipt: (id) => `/accounting/receipts/${id}`,
  giftCard: (id) => `/gift-cards/${id}`,
  quotation: (id) => `/sales/quotations/${id}`,
  // HRM: an HR file.
  employee: (id) => `/hr/employees/${id}`,
  // HRM W2-B: a pay run, and its payments (logged under the run's id).
  payRun: (id) => `/hr/payroll/${id}`,
  payRunPayment: (id) => `/hr/payroll/${id}`,
  // HRM W1-D: an employee's pay is on their file (its id is the employee's).
  employeePay: (id) => `/hr/employees/${id}`,
};

/** A document behind a shared resource, by the kind the read found. */
const KIND_TARGETS: Record<string, (id: string) => string> = {
  purchaseOrder: (id) => `/purchases/orders/${id}`,
  supplierBill: (id) => `/purchases/bills/${id}`,
  goodsReceipt: (id) => `/purchases/receipts/${id}`,
  purchaseReturn: (id) => `/purchases/returns/${id}`,
  stockAdjustment: (id) => `/inventory/adjustments/${id}`,
  stockCount: (id) => `/inventory/counts/${id}`,
  product: (id) => `/products/${id}/edit`,
};

/** Resources that name more than one kind of document: they link through `recordKind` only. */
const SHARED_RESOURCES = new Set(["purchase", "inventory"]);

/** The page a row's record opens, or null when it is plain text. */
export function resourceHref(subject: ResourceLinkSubject): string | null {
  const id = subject.resourceId;
  if (!id || subject.action === "DELETE" || !OBJECT_ID.test(id)) return null;

  if (SHARED_RESOURCES.has(subject.resource)) {
    const build = subject.recordKind ? KIND_TARGETS[subject.recordKind] : undefined;
    return build ? build(id) : null;
  }

  const build = RESOURCE_TARGETS[subject.resource];
  return build ? build(id) : null;
}
