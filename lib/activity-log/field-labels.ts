/**
 * The detail sheet's field names and values in words a shop owner reads.
 *
 * A change is recorded under the field's stored name (`discountPercent`,
 * `address.city`). The sheet shows each segment of that path through a locale
 * message, then its English words, then a humanized form — so a field nobody
 * has written words for yet still reads "Loyalty tier", never `loyaltyTier`.
 *
 * Runtime-free, like `labels.ts`.
 */

import { ACTIVITY_LABELS_NAMESPACE, humanizeKey } from "@/lib/activity-log/labels";

// The keys below are built at runtime, so the i18n prune keeps them by prefix:
// i18n-prefix: activityLog.fields.

export const fieldLabelKey = (field: string) => `${ACTIVITY_LABELS_NAMESPACE}.fields.${field}`;

/** The English words for the fields the log records most. */
export const FIELD_LABELS_EN: Readonly<Record<string, string>> = {
  address: "Address",
  amount: "Amount",
  balance: "Balance",
  barcode: "Barcode",
  brandId: "Brand",
  categoryId: "Category",
  city: "City",
  code: "Code",
  cost: "Cost",
  costPrice: "Cost price",
  country: "Country",
  creditLimit: "Credit limit",
  currency: "Currency",
  customerId: "Customer",
  date: "Date",
  description: "Description",
  discount: "Discount",
  discountPercent: "Discount %",
  due: "Due",
  dueDate: "Due date",
  email: "Email",
  expiresAt: "Expires",
  // Roles review 20: the roles someone carries beside the main one.
  extraRoles: "Extra roles",
  firstName: "First name",
  isActive: "Active",
  isDefault: "Default",
  lastName: "Last name",
  locationId: "Branch",
  locationIds: "Branches",
  name: "Name",
  note: "Note",
  notes: "Notes",
  paid: "Paid",
  paymentMethod: "Payment method",
  permissions: "Permissions",
  phone: "Phone",
  points: "Points",
  postalCode: "Postal code",
  price: "Price",
  quantity: "Quantity",
  reference: "Reference",
  reorderLevel: "Reorder level",
  reorderPoint: "Reorder point",
  role: "Role",
  sellingPrice: "Selling price",
  sku: "SKU",
  status: "Status",
  stock: "Stock",
  subtotal: "Subtotal",
  supplierId: "Supplier",
  taxRate: "Tax rate",
  timezone: "Time zone",
  total: "Total",
  type: "Type",
  unit: "Unit",
};

/**
 * A dotted path as words: `address.city` → "Address › City". An array index
 * (`lines.0.price`) reads as the item's number, counted from 1.
 */
export function fieldPathLabel(path: string, labelOf: (field: string) => string): string {
  return path
    .split(".")
    .filter(Boolean)
    .map((segment) => (/^\d+$/.test(segment) ? `#${Number(segment) + 1}` : labelOf(segment)))
    .join(" › ");
}

/** The English words, else the humanized name: what a locale without the message shows. */
export function fieldFallback(field: string): string {
  return FIELD_LABELS_EN[field] ?? humanizeKey(field);
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface DiffTextOptions {
  locale: string;
  /** The business's timezone, so a recorded instant reads on the shop's clock. */
  timeZone?: string;
  yes: string;
  no: string;
}

/**
 * A recorded value as a reader wants it: `true` → "Yes", an ISO instant → the
 * date and time in the locale, a bare day → the date. Anything else as written:
 * numbers are left alone, because a barcode or a PIN is digits too.
 */
export function formatDiffText(text: string, options: DiffTextOptions): string {
  if (text === "true") return options.yes;
  if (text === "false") return options.no;
  if (INSTANT.test(text)) {
    const date = new Date(text);
    if (!Number.isNaN(date.getTime())) {
      return new Intl.DateTimeFormat(options.locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: options.timeZone,
      }).format(date);
    }
  }
  if (DAY.test(text)) {
    const date = new Date(`${text}T00:00:00.000Z`);
    if (!Number.isNaN(date.getTime()) && date.toISOString().startsWith(text)) {
      return new Intl.DateTimeFormat(options.locale, { dateStyle: "medium", timeZone: "UTC" }).format(date);
    }
  }
  return text;
}
