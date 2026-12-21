import { asc, desc, sql, type AnyColumn, type SQL } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Sorting as MongoDB's collation did
// ---------------------------------------------------------------------------

/**
 * A text sort key with MongoDB's `{ locale: "en", numericOrdering: true,
 * strength: 1 }`: case ignored, and a run of digits read as its number, so
 * "Item 2" comes before "Item 10". Each run of digits becomes its length
 * (three digits) and then the digits without their leading zeros; compare
 * the key `collate "und-x-icu"` (ICU's root order, as MongoDB's collation is
 * ICU's). A null reads as "".
 */
export function naturalSortKey(value: SQL | AnyColumn): SQL {
  return sql`coalesce((
    select string_agg(
      case when part[1] ~ '^[0-9]'
        then lpad(length(coalesce(nullif(ltrim(part[1], '0'), ''), '0'))::text, 3, '0') || coalesce(nullif(ltrim(part[1], '0'), ''), '0')
        else part[1]
      end, '' order by place)
    from regexp_matches(lower(coalesce(${value}, '')), '[0-9]+|[^0-9]+', 'g') with ordinality as parts(part, place)
  ), '') collate "und-x-icu"`;
}

/**
 * A list's order once a column header is clicked: the column its `sortBy`
 * names (keyed by the DataTable column id), in its `sortOrder`, then the
 * list's own order to break ties. No `sortBy`, or one the list cannot sort
 * by: the list's own order. A name or number column passes
 * `naturalSortKey(column)`, so "PO-10" follows "PO-9".
 */
export function listOrder(
  query: { sortBy?: string; sortOrder?: "asc" | "desc" },
  columns: Record<string, AnyColumn | SQL>,
  own: SQL[],
): SQL[] {
  const column = query.sortBy ? columns[query.sortBy] : undefined;
  if (!column) return own;
  return [query.sortOrder === "asc" ? asc(column) : desc(column), ...own];
}
