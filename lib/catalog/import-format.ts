/**
 * The category and brand CSV files: their columns and sample rows.
 * Dependency-free, so the import dialog lists the columns and downloads the
 * sample without a round trip, with the same names the importers read.
 */

/** Everything an import reads from a category row (`products` is written by the export only). */
export const CATEGORY_IMPORT_COLUMNS = [
  "id",
  "name",
  "slug",
  "parent",
  "taxGroup",
  "order",
  "status",
  "description",
  "image",
  "options",
] as const;

export const CATEGORY_EXPORT_COLUMNS = [...CATEGORY_IMPORT_COLUMNS, "products"] as const;

export const BRAND_IMPORT_COLUMNS = ["id", "name", "slug", "order", "status", "description", "logo", "website"] as const;

export const BRAND_EXPORT_COLUMNS = [...BRAND_IMPORT_COLUMNS, "products"] as const;

/** Rows for the sample file: the columns someone fills in, then a few examples. */
export function categorySampleRows(): string[][] {
  return [
    ["name", "slug", "parent", "taxGroup", "order", "status", "description"],
    ["Beverages", "", "", "", "1", "active", "Hot and cold drinks"],
    ["Hot Drinks", "", "Beverages", "", "1", "active", ""],
    ["Tea", "", "Beverages > Hot Drinks", "", "1", "active", "Loose and bagged tea"],
  ];
}

export function brandSampleRows(): string[][] {
  return [
    ["name", "slug", "order", "status", "description", "website"],
    ["Acme", "acme", "1", "active", "Everyday essentials", "https://acme.example.com"],
    ["Globex", "", "2", "active", "", ""],
  ];
}
