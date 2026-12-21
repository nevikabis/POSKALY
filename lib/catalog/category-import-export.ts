import "server-only";

import type { AuditContext } from "@/lib/audit";
import { createCategory, listCategories, updateCategory, type CategoryRow } from "@/lib/catalog/categories";
import { UpdateCategorySchema } from "@/lib/catalog/category-schema";
import { csvFileResponse, csvLine, datedCsvFilename } from "@/lib/catalog/csv";
import {
  cellActive,
  cellImageUrl,
  cellJsonArray,
  cellOrder,
  cellText,
  describeImportError,
  importFileError,
  readCatalogCsv,
  sameName,
  zodIssues,
  type CatalogImportRecord,
  type CatalogImportResult,
} from "@/lib/catalog/csv-import";
import { MAX_CATEGORY_DEPTH } from "@/lib/catalog/category-tree";
import { CATEGORY_EXPORT_COLUMNS, CATEGORY_IMPORT_COLUMNS } from "@/lib/catalog/import-format";
import { slugify } from "@/lib/catalog/slug";
import { taxGroupLabels } from "@/lib/tax/tax-data";

/**
 * The category file: export and import, one row per category.
 *
 * - **Where a row sits** is its `parent`: a name, a slug, an id or the full
 *   path ("Food > Snacks"). An empty parent is the top level on a new row and
 *   "stay where you are" on an existing one.
 * - **The category a row describes**: by `id`, then `slug`, then the same name
 *   under the same parent (an empty parent being the top level), so a file
 *   imported twice finds its own categories the second time.
 * - **Parents may come after their children in the file**: a row whose parent
 *   is not there yet waits for the rows that make it. Depth and cycles are the
 *   category service's rules, the editor's own.
 * - Every write goes through that service (`createCategory`, `updateCategory`).
 */

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/** Written for whoever opens the export; the import never reads them. */
const EXPORT_ONLY_COLUMNS = ["products"] as const;

// ============================================
// Export
// ============================================

export type CategoryExportFilter = {
  search?: string | null;
  status?: "active" | "inactive" | null;
};

/**
 * The categories the list shows for its search and status tab: a match keeps
 * every ancestor, so the file's `parent` paths always lead to a row of it.
 */
function filterTree(rows: CategoryRow[], filter: CategoryExportFilter): CategoryRow[] {
  const needle = filter.search?.trim().toLowerCase();
  if (!needle && !filter.status) return rows;

  const byId = new Map(rows.map((row) => [row._id, row]));
  const keep = new Set<string>();
  for (const row of rows) {
    if ((filter.status === "active" && !row.isActive) || (filter.status === "inactive" && row.isActive)) continue;
    if (needle && !row.name.toLowerCase().includes(needle) && !row.slug.includes(needle)) continue;
    let cursor: CategoryRow | undefined = row;
    while (cursor && !keep.has(cursor._id)) {
      keep.add(cursor._id);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
  }
  return rows.filter((row) => keep.has(row._id));
}

/** The export as a CSV download, in tree order (a parent before its subcategories). */
export async function categoriesCsvResponse(
  filter: CategoryExportFilter = {},
): Promise<{ response: Response; rowCount: number }> {
  const [all, groups] = await Promise.all([listCategories(), taxGroupLabels()]);
  const groupLabel = new Map(groups.map((group) => [group._id, group.code || group.name]));
  const rows = filterTree(all, filter);

  const lines = rows.map((row) => {
    const cells: Record<(typeof CATEGORY_EXPORT_COLUMNS)[number], string | number> = {
      id: row._id,
      name: row.name,
      slug: row.slug,
      parent: row.path.slice(0, -1).join(" > "),
      taxGroup: row.taxGroupId ? (groupLabel.get(row.taxGroupId) ?? "") : "",
      order: row.order,
      status: row.isActive ? "active" : "inactive",
      description: row.description ?? "",
      image: row.image ?? "",
      options: row.options?.length
        ? JSON.stringify(row.options.map(({ _id, name, values, position }) => ({ _id, name, position, values })))
        : "",
      products: row.productCount ?? 0,
    };
    return csvLine(CATEGORY_EXPORT_COLUMNS.map((column) => cells[column]));
  });

  return {
    response: csvFileResponse(datedCsvFilename("categories"), [csvLine(CATEGORY_EXPORT_COLUMNS), ...lines]),
    rowCount: rows.length,
  };
}

// ============================================
// Import
// ============================================

export type CategoryImportContext = {
  audit: AuditContext;
  /** Set when the caller may not create categories — rows that would create fail with it. */
  createRefusal?: string;
  /** Set when the caller may not edit categories — rows that match one fail with it. */
  updateRefusal?: string;
};

type Node = { id: string; name: string; slug: string; parentId: string | null };

/** A parent the file names that is not there (yet): the row may succeed once the rows above it have run. */
class ParentNotFoundError extends Error {}

function readRow(cells: Record<string, string>) {
  return {
    id: cellText(cells, "id"),
    name: cellText(cells, "name"),
    slug: cellText(cells, "slug"),
    parent: cellText(cells, "parent"),
    taxGroup: cellText(cells, "taxGroup"),
    order: cellOrder(cells),
    isActive: cellActive(cells),
    description: cellText(cells, "description"),
    image: cellImageUrl(cells, "image"),
    options: cellJsonArray(cells, "options"),
  };
}

export async function importCategoriesCsv(csvText: string, context: CategoryImportContext): Promise<CatalogImportResult> {
  const read = readCatalogCsv(csvText, {
    noun: "category",
    columns: CATEGORY_IMPORT_COLUMNS,
    exportOnly: EXPORT_ONLY_COLUMNS,
    aliases: { title: "name", parentcategory: "parent", taxclass: "taxGroup", active: "status", sortorder: "order" },
    keyColumns: ["name", "id", "slug"],
  });
  if (!read.ok) return read.result;

  const [stored, groups] = await Promise.all([listCategories(), taxGroupLabels()]);
  // In the order they were made: what a message listing several reads in.
  const nodes = new Map<string, Node>(
    [...stored]
      .sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0))
      .map((row) => [row._id, { id: row._id, name: row.name, slug: row.slug, parentId: row.parentId ?? null }]),
  );
  const remember = (saved: CategoryRow) =>
    nodes.set(saved._id, { id: saved._id, name: saved.name, slug: saved.slug, parentId: saved.parentId });

  const pathOf = (node: Node) => {
    const names = [node.name];
    let parent = node.parentId ? nodes.get(node.parentId) : undefined;
    while (parent && names.length <= MAX_CATEGORY_DEPTH) {
      names.unshift(parent.name);
      parent = parent.parentId ? nodes.get(parent.parentId) : undefined;
    }
    return names.join(" > ");
  };

  /** A category by id, path ("Food > Snacks"), name or slug. A name several branches share is refused rather than guessed. */
  function resolveParent(value: string): string {
    if (OBJECT_ID.test(value) && nodes.has(value)) return value;
    const notFound = () =>
      new ParentNotFoundError(
        `Parent "${value}" was not found. Check each level of the path, or put the row that makes it above this one.`,
      );
    if (value.includes(">")) {
      let parentId: string | null = null;
      for (const part of value.split(">").map((name) => name.trim())) {
        const matches = [...nodes.values()].filter((node) => node.parentId === parentId && sameName(node.name, part));
        if (matches.length === 0) throw notFound();
        if (matches.length > 1) {
          throw new Error(`Several categories at one level are named "${part}". Use the parent's slug or id instead of a path.`);
        }
        parentId = matches[0]!.id;
      }
      return parentId as string;
    }
    const named = [...nodes.values()].filter((node) => sameName(node.name, value));
    if (named.length === 1) return named[0]!.id;
    // Slugs are unique, so a value that is exactly one settles a shared name.
    const bySlug = [...nodes.values()].find((node) => node.slug === value.toLowerCase());
    if (bySlug) return bySlug.id;
    if (named.length > 1) {
      throw new Error(
        `Several categories are named "${value}": ${named
          .map((node) => `${pathOf(node)} (slug: ${node.slug})`)
          .join(", ")}. Write the full path or the slug instead.`,
      );
    }
    const folded = slugify(value);
    const bySlugified = folded ? [...nodes.values()].find((node) => node.slug === folded) : undefined;
    if (bySlugified) return bySlugified.id;
    throw notFound();
  }

  function resolveTaxGroup(value: string): string {
    const lower = value.toLowerCase();
    const match =
      groups.find((group) => group._id === value) ??
      groups.find((group) => group.code?.toLowerCase() === lower) ??
      groups.find((group) => group.name.toLowerCase() === lower);
    if (!match) throw new Error(`Tax group "${value}" was not found. Use a group's code or name from Settings → Tax.`);
    return match._id;
  }

  /** The category a row describes: by `id`, then `slug`, then the same name under the same parent. */
  function findExisting(row: ReturnType<typeof readRow>, parentId: string | undefined): Node | null {
    if (row.id && OBJECT_ID.test(row.id)) {
      const byId = nodes.get(row.id);
      if (byId) return byId;
    }
    if (row.slug) {
      // The slug as typed, or as the editor would store it ("Hot Drinks" is hot-drinks).
      const wanted = [row.slug.toLowerCase(), slugify(row.slug)];
      const bySlug = [...nodes.values()].find((node) => wanted.includes(node.slug));
      if (bySlug) return bySlug;
    }
    if (row.name) {
      const named = [...nodes.values()].filter((node) => sameName(node.name, row.name!) && node.parentId === (parentId ?? null));
      if (named.length > 1) {
        throw new Error(`Several categories named "${row.name}" sit there. Add the id or slug column from an export to say which one.`);
      }
      return named[0] ?? null;
    }
    return null;
  }

  async function importRow({ cells }: CatalogImportRecord): Promise<"created" | "updated"> {
    const row = readRow(cells);
    if (!row.name && !row.id && !row.slug) throw new Error("The row has no name, id or slug.");

    const parentId = row.parent ? resolveParent(row.parent) : undefined;
    const existing = findExisting(row, parentId);
    if (existing && context.updateRefusal) throw new Error(context.updateRefusal);
    if (!existing && context.createRefusal) throw new Error(context.createRefusal);

    const payload: Record<string, unknown> = {};
    if (row.name !== undefined) payload.name = row.name;
    if (row.slug !== undefined) payload.slug = row.slug;
    if (row.description !== undefined) payload.description = row.description;
    if (row.image !== undefined) payload.image = row.image;
    if (row.order !== undefined) payload.order = row.order;
    if (row.isActive !== undefined) payload.isActive = row.isActive;
    if (row.options !== undefined) payload.options = row.options;
    if (parentId !== undefined) payload.parentId = parentId;
    if (row.taxGroup) payload.taxGroupId = resolveTaxGroup(row.taxGroup);

    const parsed = UpdateCategorySchema.safeParse(payload);
    if (!parsed.success) throw new Error(zodIssues(parsed.error));

    if (existing) {
      remember(await updateCategory(existing.id, parsed.data, context.audit));
      return "updated";
    }
    if (!row.name) throw new Error("name is required for a new category.");
    remember(await createCategory(parsed.data, context.audit));
    return "created";
  }

  const result: CatalogImportResult = { created: 0, updated: 0, failed: 0, errors: [], warnings: read.warnings };

  // A row whose parent is not there yet waits for the pass after the rows that
  // make it; the tree is three levels deep, so a few passes settle any order.
  let pending = read.records;
  for (let pass = 0; pass <= MAX_CATEGORY_DEPTH && pending.length > 0; pass++) {
    const waiting: Array<{ record: CatalogImportRecord; error: ParentNotFoundError }> = [];
    for (const record of pending) {
      try {
        result[(await importRow(record)) === "created" ? "created" : "updated"] += 1;
      } catch (error) {
        if (error instanceof ParentNotFoundError) waiting.push({ record, error });
        else {
          result.failed += 1;
          result.errors.push({ row: record.row, message: describeImportError(error) });
        }
      }
    }
    // Nothing in this pass made a parent for them: they will not find one.
    if (waiting.length === pending.length || pass === MAX_CATEGORY_DEPTH) {
      for (const { record, error } of waiting) {
        result.failed += 1;
        result.errors.push({ row: record.row, message: error.message });
      }
      break;
    }
    pending = waiting.map(({ record }) => record);
  }

  result.errors.sort((a, b) => a.row - b.row);
  return result;
}
