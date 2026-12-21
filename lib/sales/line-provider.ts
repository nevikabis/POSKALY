import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { employees, packageRedemptions } from "@/lib/pg/schema";
import { getDb } from "@/lib/pg/client";
import { isValidId } from "@/lib/ids";

/**
 * Who did a service sold at the till (a walk-in salon sale's stylist). A sale line names an employee as its
 * provider (`providerEmployeeId`); only a service's line keeps one, and only an employee the shop has. An id the shop does
 * not know is dropped, never refused: an offline sale whose stylist was removed since still goes through, without a provider.
 */

/** The provider ids the lines name that are employees of this shop (lower case). */
export async function knownProviderIds(lines: ReadonlyArray<{ providerEmployeeId?: string | null }>): Promise<Set<string>> {
  const ids = [...new Set(lines.map((line) => line.providerEmployeeId?.toLowerCase() ?? "").filter(isValidId))];
  if (ids.length === 0) return new Set();
  const rows = await getDb().select({ id: employees._id }).from(employees).where(inArray(employees._id, ids));
  return new Set(rows.map((row) => row.id));
}

/** The provider a sale line keeps: a service's line naming a known employee; otherwise none. */
export function lineProviderOf(kind: string, providerEmployeeId: string | null | undefined, known: ReadonlySet<string>): string | null {
  if (kind !== "service" || !providerEmployeeId) return null;
  const id = providerEmployeeId.toLowerCase();
  return known.has(id) ? id : null;
}

/** The names of the providers a sale's lines name, by id (an employee removed since is left out). */
export async function providerNamesOf(lines: ReadonlyArray<{ providerEmployeeId?: string | null }>): Promise<Map<string, string>> {
  const ids = [...new Set(lines.map((line) => line.providerEmployeeId ?? "").filter(isValidId))];
  if (ids.length === 0) return new Map();
  const rows = await getDb().select({ id: employees._id, name: employees.name }).from(employees).where(inArray(employees._id, ids));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** The package each line of a sale used, by sale line id (a line the till sold as a package's use). */
export async function packageUsesOfSale(saleId: string): Promise<Map<string, string>> {
  const rows = await getDb()
    .select({ saleLineId: packageRedemptions.saleLineId, packageId: packageRedemptions.packageId })
    .from(packageRedemptions)
    .where(and(eq(packageRedemptions.saleId, saleId), eq(packageRedemptions.kind, "use"), isNotNull(packageRedemptions.saleLineId)));
  return new Map(rows.map((row) => [row.saleLineId!, row.packageId]));
}
