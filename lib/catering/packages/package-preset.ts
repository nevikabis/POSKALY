import { sql } from "drizzle-orm";
import { categories, ctrPackageSections, ctrPackages, products } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { newId } from "@/lib/ids";

/**
 * BT C1 Catering (D-805): the sample menu packages a new caterer starts with (the catering industry's preset), their sections
 * only: the dishes are the caterer's own products, chosen later in Catering › Packages. Each package is written once by name
 * (a second run, or a package the owner made or archived with the name, is never written over), with its bill item: a
 * service product with no stock and no recipe in the preset's category (§৫: a dish is never a sale line).
 */

export interface PresetPackageSection {
  name: string;
  minChoose: number;
  maxChoose: number;
}

export interface PresetPackage {
  name: string;
  pricePerGuest: number;
  minGuests: number;
  sections: readonly PresetPackageSection[];
}

export interface CateringPreset {
  packages: readonly PresetPackage[];
  /** The category of the packages' bill items (default "Packages"), one of the preset's categories. */
  category?: string;
}

const DEFAULT_CATEGORY = "Packages";

/** What is wrong with a catering preset (pure). */
export function cateringPresetProblems(preset: CateringPreset, categoryNames: readonly string[]): string[] {
  const problems: string[] = [];
  const category = preset.category ?? DEFAULT_CATEGORY;
  if (!categoryNames.some((name) => name.toLowerCase() === category.toLowerCase())) problems.push(`catering packages' category "${category}" is not one of the preset's categories`);
  const names = new Set<string>();
  for (const pkg of preset.packages) {
    if (!pkg.name.trim() || pkg.name.length > 100) problems.push(`catering package "${pkg.name}" needs a name of up to 100 characters`);
    if (names.has(pkg.name.toLowerCase())) problems.push(`catering package "${pkg.name}" is named twice`);
    names.add(pkg.name.toLowerCase());
    if (!(Number.isFinite(pkg.pricePerGuest) && pkg.pricePerGuest >= 0)) problems.push(`catering package "${pkg.name}" needs a price per guest`);
    if (!Number.isInteger(pkg.minGuests) || pkg.minGuests < 1 || pkg.minGuests > 100_000) problems.push(`catering package "${pkg.name}" needs 1 to 100,000 guests at least`);
    if (pkg.sections.length === 0 || pkg.sections.length > 20) problems.push(`catering package "${pkg.name}" needs 1 to 20 sections`);
    const sections = new Set<string>();
    for (const section of pkg.sections) {
      if (!section.name.trim() || section.name.length > 80) problems.push(`catering package "${pkg.name}" has a section with no name`);
      if (sections.has(section.name.toLowerCase())) problems.push(`catering package "${pkg.name}" names the section "${section.name}" twice`);
      sections.add(section.name.toLowerCase());
      if (!Number.isInteger(section.minChoose) || !Number.isInteger(section.maxChoose) || section.minChoose < 0 || section.maxChoose < 1 || section.maxChoose < section.minChoose || section.maxChoose > 50) {
        problems.push(`catering package "${pkg.name}" section "${section.name}" chooses ${section.minChoose} to ${section.maxChoose}`);
      }
    }
  }
  return problems;
}

/** The packages in the caller's transaction (its scope); answers the rows it made. */
export async function applyCateringPreset(preset: CateringPreset, executor: Executor): Promise<{ created: number }> {
  const categoryName = (preset.category ?? DEFAULT_CATEGORY).toLowerCase();
  const [category] = await executor.select({ id: categories._id }).from(categories).where(sql`lower(${categories.name}) = ${categoryName}`).limit(1);
  let created = 0;
  for (const [sortOrder, pkg] of preset.packages.entries()) {
    const name = pkg.name.trim();
    const [had] = await executor.select({ id: ctrPackages._id }).from(ctrPackages).where(sql`lower(${ctrPackages.name}) = ${name.toLowerCase()}`).limit(1);
    if (had) continue;
    const productId = newId();
    await executor.insert(products).values({ _id: productId, name: `${name} (per guest)`, kind: "service", status: "active", trackStock: false, price: pkg.pricePerGuest, categoryId: category?.id ?? null, notes: "Catering package bill item" });
    const packageId = newId();
    await executor.insert(ctrPackages).values({ _id: packageId, name, pricePerGuest: pkg.pricePerGuest, minGuests: pkg.minGuests, productId, sortOrder });
    await executor.insert(ctrPackageSections).values(pkg.sections.map((section, index) => ({ packageId, name: section.name.trim(), minChoose: section.minChoose, maxChoose: section.maxChoose, sortOrder: index })));
    created += 2 + pkg.sections.length;
  }
  return { created };
}
