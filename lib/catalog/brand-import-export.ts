import "server-only";

import type { AuditContext } from "@/lib/audit";
import { brandMatchKeys, brandsForExport, createBrand, updateBrand } from "@/lib/catalog/brands";
import { UpdateBrandSchema } from "@/lib/catalog/category-schema";
import { csvFileResponse, csvLine, datedCsvFilename } from "@/lib/catalog/csv";
import {
  cellActive,
  cellImageUrl,
  cellOrder,
  cellText,
  describeImportError,
  readCatalogCsv,
  sameName,
  zodIssues,
  type CatalogImportRecord,
  type CatalogImportResult,
} from "@/lib/catalog/csv-import";
import { BRAND_EXPORT_COLUMNS, BRAND_IMPORT_COLUMNS } from "@/lib/catalog/import-format";
import { slugify } from "@/lib/catalog/slug";

/**
 * The brand file: export and import, one row per brand.
 *
 * - **The brand a row describes**: by `id`, then `slug`, then its name, so a
 *   file imported twice finds its own brands the second time. A name two
 *   brands share is refused rather than guessed.
 * - Every write goes through the brand service (`createBrand`, `updateBrand`),
 *   so an imported row obeys what the editor's save obeys.
 */

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/** Written for whoever opens the export; the import never reads them. */
const EXPORT_ONLY_COLUMNS = ["products"] as const;

/** The most brands one export holds. */
const EXPORT_LIMIT = 5000;

// ============================================
// Export
// ============================================

export type BrandExportFilter = {
  search?: string | null;
  status?: "active" | "inactive" | null;
};

/** The export as a CSV download, for the list's search and status tab. */
export async function brandsCsvResponse(filter: BrandExportFilter = {}): Promise<{ response: Response; rowCount: number }> {
  const brands = await brandsForExport(filter, EXPORT_LIMIT);

  const lines = brands.map((brand) => {
    const cells: Record<(typeof BRAND_EXPORT_COLUMNS)[number], string | number> = {
      id: brand._id,
      name: brand.name,
      slug: brand.slug,
      order: brand.order ?? 0,
      status: brand.isActive ? "active" : "inactive",
      description: brand.description ?? "",
      logo: brand.logo ?? "",
      website: brand.website ?? "",
      products: brand.productCount ?? 0,
    };
    return csvLine(BRAND_EXPORT_COLUMNS.map((column) => cells[column]));
  });

  return {
    response: csvFileResponse(datedCsvFilename("brands"), [csvLine(BRAND_EXPORT_COLUMNS), ...lines]),
    rowCount: brands.length,
  };
}

// ============================================
// Import
// ============================================

export type BrandImportContext = {
  audit: AuditContext;
  /** Set when the caller may not create brands — rows that would create fail with it. */
  createRefusal?: string;
  /** Set when the caller may not edit brands — rows that match one fail with it. */
  updateRefusal?: string;
};

type Node = { id: string; name: string; slug: string };

function readRow(cells: Record<string, string>) {
  return {
    id: cellText(cells, "id"),
    name: cellText(cells, "name"),
    slug: cellText(cells, "slug"),
    order: cellOrder(cells),
    isActive: cellActive(cells),
    description: cellText(cells, "description"),
    logo: cellImageUrl(cells, "logo"),
    website: cellText(cells, "website"),
  };
}

export async function importBrandsCsv(csvText: string, context: BrandImportContext): Promise<CatalogImportResult> {
  const read = readCatalogCsv(csvText, {
    noun: "brand",
    columns: BRAND_IMPORT_COLUMNS,
    exportOnly: EXPORT_ONLY_COLUMNS,
    aliases: { title: "name", brand: "name", active: "status", sortorder: "order", url: "website" },
    keyColumns: ["name", "id", "slug"],
  });
  if (!read.ok) return read.result;

  const stored = await brandMatchKeys();
  const nodes = new Map<string, Node>(stored.map((row) => [row._id, { id: row._id, name: row.name, slug: row.slug }]));

  /** The brand a row describes: by `id`, then `slug`, then its name. */
  function findExisting(row: ReturnType<typeof readRow>): Node | null {
    if (row.id && OBJECT_ID.test(row.id)) {
      const byId = nodes.get(row.id);
      if (byId) return byId;
    }
    if (row.slug) {
      // The slug as typed, or as the editor would store it ("Acme Co" is acme-co).
      const wanted = [row.slug.toLowerCase(), slugify(row.slug)];
      const bySlug = [...nodes.values()].find((node) => wanted.includes(node.slug));
      if (bySlug) return bySlug;
    }
    if (row.name) {
      const named = [...nodes.values()].filter((node) => sameName(node.name, row.name!));
      if (named.length > 1) {
        throw new Error(`Several brands are named "${row.name}". Add the id or slug column from an export to say which one.`);
      }
      return named[0] ?? null;
    }
    return null;
  }

  async function importRow({ cells }: CatalogImportRecord): Promise<"created" | "updated"> {
    const row = readRow(cells);
    if (!row.name && !row.id && !row.slug) throw new Error("The row has no name, id or slug.");

    const existing = findExisting(row);
    if (existing && context.updateRefusal) throw new Error(context.updateRefusal);
    if (!existing && context.createRefusal) throw new Error(context.createRefusal);

    const payload: Record<string, unknown> = {};
    for (const field of ["name", "slug", "description", "logo", "website", "order", "isActive"] as const) {
      if (row[field] !== undefined) payload[field] = row[field];
    }
    const parsed = UpdateBrandSchema.safeParse(payload);
    if (!parsed.success) throw new Error(zodIssues(parsed.error));

    if (existing) {
      const saved = await updateBrand(existing.id, parsed.data, context.audit);
      nodes.set(saved._id, { id: saved._id, name: saved.name, slug: saved.slug });
      return "updated";
    }
    if (!row.name) throw new Error("name is required for a new brand.");
    const saved = await createBrand(parsed.data, context.audit);
    nodes.set(saved._id, { id: saved._id, name: saved.name, slug: saved.slug });
    return "created";
  }

  const result: CatalogImportResult = { created: 0, updated: 0, failed: 0, errors: [], warnings: read.warnings };
  for (const record of read.records) {
    try {
      result[(await importRow(record)) === "created" ? "created" : "updated"] += 1;
    } catch (error) {
      result.failed += 1;
      result.errors.push({ row: record.row, message: describeImportError(error) });
    }
  }
  return result;
}
