import "server-only";

import { asc, eq } from "drizzle-orm";
import { csvFileResponse, csvLine } from "@/lib/catalog/csv";
import { db } from "@/lib/pg/client";
import { categories as categoriesTable, units as unitsTable } from "@/lib/pg/schema";

/**
 * The columns someone fills in, in the order the sample lists them. The
 * import reads a few more (an export's id, barcode format and source, options
 * and variants as JSON); the column guide in the import dialog covers those.
 * The last example is a combo of two rows above it, named by their SKUs.
 */
const SAMPLE_COLUMNS = [
  "name",
  "sku",
  "barcode",
  "kind",
  "status",
  "category",
  "brand",
  "unit",
  "price",
  "comparePrice",
  "cost",
  "chargeTax",
  "taxGroup",
  "trackStock",
  "allowNegative",
  "trackBatches",
  "reorderLevel",
  "description",
  "tags",
  "images",
  "comboPriceMode",
  "comboPercentOff",
  "comboItems",
] as const;

type SampleColumn = (typeof SAMPLE_COLUMNS)[number];

const PLACEHOLDER_CATEGORY = "Your category";

/**
 * Up to `count` categories to file the examples under — the deepest ones,
 * written the way the importer reads them unambiguously: the path
 * ("Food > Snacks") for a nested one, the slug for a top-level one whose name
 * another category shares, the plain name otherwise — so the sample imports
 * into this business as it stands. From main-app's sample.
 */
async function sampleCategories(count: number): Promise<string[]> {
  const categories = await db
    .select({
      _id: categoriesTable._id,
      name: categoriesTable.name,
      slug: categoriesTable.slug,
      parentId: categoriesTable.parentId,
      isActive: categoriesTable.isActive,
    })
    .from(categoriesTable)
    .orderBy(asc(categoriesTable.order), asc(categoriesTable.name));

  const byId = new Map(categories.map((category) => [String(category._id), category]));
  const parents = new Set(categories.map((category) => (category.parentId ? String(category.parentId) : "")));
  const nameCounts = new Map<string, number>();
  for (const category of categories) {
    const key = String(category.name ?? "").trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const labelOf = (category: (typeof categories)[number]) => {
    const name = String(category.name ?? "");
    if (!category.parentId) {
      return (nameCounts.get(name.trim().toLowerCase()) ?? 0) > 1 ? String(category.slug ?? name) : name;
    }
    const names = [name];
    let parentId = String(category.parentId);
    while (parentId && names.length < 5) {
      const parent = byId.get(parentId);
      if (!parent) break;
      names.unshift(String(parent.name ?? ""));
      parentId = parent.parentId ? String(parent.parentId) : "";
    }
    return names.join(" > ");
  };

  const leaves = categories
    .filter((category) => category.isActive !== false && !parents.has(String(category._id)))
    .map(labelOf);
  if (leaves.length === 0) return Array(count).fill(PLACEHOLDER_CATEGORY);
  return Array.from({ length: count }, (_, index) => leaves[index % leaves.length]!);
}

async function sampleUnits(): Promise<{ piece: string; weight: string }> {
  // In the order they were made.
  const units = await db
    .select({ symbol: unitsTable.symbol, decimals: unitsTable.decimals })
    .from(unitsTable)
    .where(eq(unitsTable.isActive, true))
    .orderBy(asc(unitsTable._id));
  const piece = units.find((unit) => unit.decimals === 0)?.symbol ?? "";
  const weight = units.find((unit) => unit.decimals > 0)?.symbol ?? piece;
  return { piece, weight };
}

function sampleRows(categories: string[], units: { piece: string; weight: string }): Array<Partial<Record<SampleColumn, string>>> {
  return [
    {
      name: "Classic Cotton T-Shirt",
      sku: "TSHIRT-CLASSIC-001",
      kind: "stock",
      status: "active",
      category: categories[0],
      unit: units.piece,
      price: "24.99",
      comparePrice: "29.99",
      cost: "9.50",
      chargeTax: "true",
      trackStock: "true",
      allowNegative: "false",
      trackBatches: "false",
      reorderLevel: "10",
      description: "Soft, breathable 100% cotton tee with a relaxed fit.",
      tags: "cotton|basics",
      images: "https://example.com/images/classic-tee-front.jpg|https://example.com/images/classic-tee-back.jpg",
    },
    {
      name: "Basmati Rice (loose)",
      sku: "RICE-BASMATI",
      kind: "stock",
      status: "active",
      category: categories[1],
      unit: units.weight,
      price: "180",
      cost: "140",
      trackStock: "true",
      reorderLevel: "25",
      tags: "grocery",
    },
    {
      name: "Phone screen fitting",
      sku: "SERVICE-SCREEN",
      kind: "service",
      status: "active",
      category: categories[2],
      price: "300",
      chargeTax: "true",
      description: "Fitting a screen protector at the counter.",
    },
    {
      name: "Mustard Oil 1 L",
      sku: "OIL-MUSTARD-1L",
      kind: "stock",
      status: "active",
      category: categories[1],
      unit: units.piece,
      price: "190",
      cost: "160",
      trackStock: "true",
      reorderLevel: "12",
      tags: "grocery",
    },
    {
      // Bought separately 5 × 180 + 190 = 1090; the combo sells at 1050.
      name: "Rice and Oil Pack",
      sku: "COMBO-RICE-OIL",
      kind: "combo",
      status: "active",
      category: categories[1],
      price: "1050",
      comboPriceMode: "fixed",
      comboItems: JSON.stringify([
        { sku: "RICE-BASMATI", qty: 5 },
        { sku: "OIL-MUSTARD-1L", qty: 1 },
      ]),
      description: "5 kg of basmati rice and a bottle of mustard oil.",
    },
  ];
}

/** The sample file for the import dialog's "download sample" button. */
export async function productImportSampleResponse(): Promise<Response> {
  const [categories, units] = await Promise.all([sampleCategories(3), sampleUnits()]);
  return csvFileResponse("product-import-sample.csv", [
    SAMPLE_COLUMNS.join(","),
    ...sampleRows(categories, units).map((row) => csvLine(SAMPLE_COLUMNS.map((column) => row[column] ?? ""))),
  ]);
}
