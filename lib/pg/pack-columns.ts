import { sql, type SQL } from "drizzle-orm";
import { check, varchar, type AnyPgColumn } from "drizzle-orm/pg-core";
import { idRef, qty } from "./columns";

/**
 * Posmic CG-37 (D-490): a document line bought or sold in a product's pack (lib/pack-units/pack-unit-rules.ts). The line's own
 * quantity, unit price or cost and unit snapshot stay the base unit's (every ledger, cache, match and report reads them);
 * these say what was entered: the pack (`pack_unit_id`, no foreign key, and its name and symbol then), its factor then and
 * the quantity in it. All null on a line in the base unit.
 */
export function packColumns() {
  return {
    packUnitId: idRef(),
    packName: varchar({ length: 60 }),
    packSymbol: varchar({ length: 20 }),
    /** Base units in one pack when the line was written. */
    packFactor: qty(),
    /** The quantity in the pack: the line's base quantity ÷ `pack_factor`. */
    packQty: qty(),
  };
}

/** The pack columns all set or all null, the factor and the quantity above 0. */
export function packCheck(
  name: string,
  t: { packUnitId: AnyPgColumn; packName: AnyPgColumn; packSymbol: AnyPgColumn; packFactor: AnyPgColumn; packQty: AnyPgColumn },
) {
  const allNull: SQL = sql`${t.packUnitId} is null and ${t.packName} is null and ${t.packSymbol} is null and ${t.packFactor} is null and ${t.packQty} is null`;
  const allSet: SQL = sql`${t.packUnitId} is not null and ${t.packName} is not null and ${t.packSymbol} is not null and ${t.packFactor} > 0 and ${t.packQty} > 0`;
  return check(name, sql`(${allNull}) or (${allSet})`);
}
