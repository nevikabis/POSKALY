import { defineRelations } from "drizzle-orm";
import * as schema from "../schema";
import { accountingRelations } from "./accounting";
import { catalogRelations } from "./catalog";
import { hrRelations } from "./hr";
import { identityRelations } from "./identity";
import { marketingRelations } from "./marketing";
import { partiesRelations } from "./parties";
import { restaurantRelations } from "./restaurant";
import { salesRelations } from "./sales";
import { stockRelations } from "./stock";

/**
 * The relations `db.query` follows (`with: { lines: true }`), relations v2
 * only (docs/POSTGRESQL_MIGRATION.md §3.1, rule 2).
 *
 * How they are split, checked against drizzle-orm 1.0.0-rc.5 (the pinned
 * version: its relations.d.ts and https://orm.drizzle.team/docs/relations-v2):
 *
 * - rc.5 has `defineRelationsPart`. Each domain keeps its relations in its own
 *   file, `./<domain>.ts`, as one `defineRelationsPart(schema, (r) => ({ … }))`
 *   over the whole schema, so a relation can name a table of any domain.
 * - The parts are joined by spreading them into one object, below. The main
 *   `defineRelations(schema)` comes FIRST: it gives every table an entry (so
 *   `db.query` knows them all) with no relations, and a part spread after it
 *   replaces a table's empty entry with that part's relations. Spread the
 *   other way round, the main part's empty entries would wipe them out.
 * - A part lists only the tables it gives relations to, and a table's
 *   relations live in exactly one part: that of the domain that owns the
 *   table. Two parts naming the same table would replace one another
 *   silently, not merge.
 * - Write relations with `r.one.<table>({ from, to })` and
 *   `r.many.<table>({ from, to })`. Never the old per-table `relations()`
 *   from drizzle-orm, or anything from `drizzle-orm/_relations`.
 */
export const relations = {
  ...defineRelations(schema),
  ...identityRelations,
  ...catalogRelations,
  ...partiesRelations,
  ...stockRelations,
  ...salesRelations,
  ...accountingRelations,
  ...hrRelations,
  ...marketingRelations,
  ...restaurantRelations,
};
