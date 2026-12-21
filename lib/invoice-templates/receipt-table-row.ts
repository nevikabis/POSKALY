import "server-only";

import { sql } from "drizzle-orm";
import type { Executor } from "@/lib/pg/transaction";
import { restaurantOn } from "@/lib/restaurant/restaurant-switch";
import type { PresetOptions } from "./presets";

/**
 * The table's row on a restaurant's receipts (v1.1 W5-T2, owner decision D5; from Posmic POS-026).
 *
 * A receipt template lists its own fields, so one saved before the business ran the restaurant never prints
 * `sale.table` ("Table T4"). `addTableRowToReceiptTemplates` gives every saved receipt template the field, with the
 * room the row prints in. It runs when Settings → Restaurant is switched on, in that save's own transaction
 * (lib/settings/settings-save.ts), and not in the 1.0 → 1.1 upgrade: a retail business's receipts stay exactly as they
 * were (docs/port-v1.1/PLAN.md A-30). A template made while the restaurant is on has the row from its preset
 * (`businessPresetOptions`), so the two come out the same.
 *
 * The field goes into the template's first Sale Summary, right after `sale.number`, where the standard receipt preset
 * puts it (docs/port-v1.1/ui-spec.md §7: Receipt, Table, Date, Register, Cashier, Customer); a summary without the sale
 * number gets it first. It carries no label: the printed label then comes from the template's own language (the field
 * registry). A sale without a table prints no row, and Settings → Receipt "Show the table number" still hides it.
 *
 * Room for the row. A block prints in a box of fixed height and cuts off what does not fit, so the row comes with its
 * room. On a roll (`canvas.heightMode` "auto") the summary grows by one row of its own type (a line of its font and the
 * half gap above it, as the renderer draws label-and-value rows: key-value-rows.ts), or by what its shown rows still
 * lack when that is more (the 1.0 standard receipt's box was 0.7 mm short of its five rows), rounded up to the half
 * millimetre the presets are drawn on. Every element whose top is at or below the summary's old bottom moves down by
 * the same amount, which is the rule a growing product table already follows on a roll (pagination.ts), and the roll's
 * design height and minimum height grow with it (never past the 1000 mm a canvas may have). A saved standard, compact
 * or 58 mm receipt then matches the restaurant's preset of today, block for block.
 * A fixed page (A4, A5, Letter, a custom page) cannot grow and what sits under the summary may be placed against the
 * page's foot, so nothing moves there: the field is added only when the box already holds its shown rows and one more;
 * otherwise the template is left as it was, for its owner to add the field and make the room in the editor.
 * A summary hidden in the editor prints nothing: it gains the field and no room.
 *
 * Which templates. Only `category = 'receipt'` rows: invoices and quotations are left alone. Only the first
 * `orderSummary` element of a template (a second one would print the table twice), and only a template none of whose
 * summaries already lists `sale.table`, shown or hidden. So it changes a template once: the room is made in the same
 * statement that adds the field, for the same rows, and switching the restaurant off and on again finds nothing to do
 * (a receipt made in between, while it was off, gets its row then).
 * Left exactly as they were, and never a reason for the save to fail (the column takes any JSON): a row whose `elements`
 * is not a list; a template with no `orderSummary` element; one whose first summary's `fields` is not a list (the row is
 * not handed to a later summary instead); one whose first summary has no readable place, height, font size, line height
 * or gap (the editor always writes them; without them the room cannot be worked out). Entries of `elements` or `fields`
 * that are not objects stay where they are. Every number is read only when it is a JSON number, and every list only
 * when it is one: SQL does not promise the order two conditions are checked in.
 *
 * `version` moves with the change (the editor's compare-and-set counter: an editor left open sees a conflict instead of
 * silently dropping the field) and so does `updated_at`; only the rows it changes. It reads every receipt template (a
 * handful) and holds row locks on the ones it changes until the save commits.
 */
const ADD_TABLE_ROW = sql.raw(`
  WITH "first_summary" AS (
    SELECT i."id", i."canvas", b."element_index", b."block",
      CASE WHEN jsonb_typeof(i."elements") = 'array' THEN i."elements" ELSE '[]'::jsonb END AS "elements"
    FROM "invoice_templates" AS i
    CROSS JOIN LATERAL (
      SELECT e."ordinal" - 1 AS "element_index", e."element" AS "block"
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(i."elements") = 'array' THEN i."elements" ELSE '[]'::jsonb END) WITH ORDINALITY AS e("element", "ordinal")
      WHERE e."element" ->> 'type' = 'orderSummary'
      ORDER BY e."ordinal"
      LIMIT 1
    ) AS b
    WHERE i."category" = 'receipt'
      AND jsonb_typeof(b."block" -> 'config' -> 'fields') = 'array'
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(i."elements") = 'array' THEN i."elements" ELSE '[]'::jsonb END) AS summary("element")
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(summary."element" -> 'config' -> 'fields') = 'array' THEN summary."element" -> 'config' -> 'fields' ELSE '[]'::jsonb END
        ) AS listed("field")
        WHERE summary."element" ->> 'type' = 'orderSummary' AND listed."field" ->> 'key' = 'sale.table'
      )
  ),
  -- The summary's own numbers, each read only when it is a JSON number (a cast of anything else would stop the upgrade).
  "measured" AS (
    SELECT f."id", f."elements", f."canvas", f."element_index",
      CASE WHEN jsonb_typeof(f."block" -> 'config' -> 'fields') = 'array' THEN f."block" -> 'config' -> 'fields' ELSE '[]'::jsonb END AS "fields",
      CASE WHEN jsonb_typeof(f."block" -> 'yMm') = 'number' THEN (f."block" ->> 'yMm')::numeric END AS "top_mm",
      CASE WHEN jsonb_typeof(f."block" -> 'heightMm') = 'number' THEN (f."block" ->> 'heightMm')::numeric END AS "height_mm",
      CASE WHEN jsonb_typeof(f."block" -> 'style' -> 'fontSizePx') = 'number' THEN (f."block" -> 'style' ->> 'fontSizePx')::numeric END AS "font_px",
      CASE WHEN jsonb_typeof(f."block" -> 'style' -> 'lineHeight') = 'number' THEN (f."block" -> 'style' ->> 'lineHeight')::numeric END AS "line_height",
      CASE WHEN jsonb_typeof(f."block" -> 'style' -> 'gapMm') = 'number' THEN (f."block" -> 'style' ->> 'gapMm')::numeric END AS "gap_mm",
      CASE WHEN jsonb_typeof(f."block" -> 'style' -> 'paddingMm') = 'number' THEN GREATEST((f."block" -> 'style' ->> 'paddingMm')::numeric, 0) ELSE 0 END AS "padding_mm",
      CASE WHEN jsonb_typeof(f."block" -> 'style' -> 'borderWidthPx') = 'number' THEN GREATEST((f."block" -> 'style' ->> 'borderWidthPx')::numeric, 0) ELSE 0 END AS "border_px",
      COALESCE(f."block" -> 'hidden' = 'true'::jsonb, false) AS "hidden",
      COALESCE(f."canvas" ->> 'heightMode' = 'auto', false) AS "roll"
    FROM "first_summary" AS f
  ),
  -- What the box must hold once the table's row is in it: its padding and border, a line for each shown row, half the block's
  -- gap between two rows (components/invoice-templates/renderer/elements/blocks.tsx; 96 CSS px to the inch, 25.4 mm).
  "sized" AS (
    SELECT m.*,
      m."font_px" * m."line_height" * 25.4 / 96 + m."gap_mm" * 0.5 AS "row_mm",
      2 * (m."padding_mm" + m."border_px" * 25.4 / 96)
        + r."shown" * (m."font_px" * m."line_height" * 25.4 / 96)
        + (r."shown" - 1) * (m."gap_mm" * 0.5) AS "needed_mm"
    FROM "measured" AS m
    CROSS JOIN LATERAL (
      SELECT 1 + count(*) FILTER (WHERE listed."field" -> 'visible' = 'true'::jsonb) AS "shown"
      FROM jsonb_array_elements(m."fields") AS listed("field")
    ) AS r
    WHERE m."top_mm" IS NOT NULL AND m."height_mm" > 0 AND m."font_px" > 0 AND m."line_height" > 0 AND m."gap_mm" >= 0
  ),
  "roomed" AS (
    SELECT z.*,
      CASE
        WHEN z."hidden" OR NOT z."roll" THEN 0
        ELSE round(ceil(GREATEST(z."row_mm", z."needed_mm" - z."height_mm") * 2) / 2, 1)
      END AS "grow_mm"
    FROM "sized" AS z
    WHERE z."hidden" OR z."roll" OR z."needed_mm" <= z."height_mm"
  )
  UPDATE "invoice_templates" AS t
  SET "elements" = s."elements_with_table",
      "canvas" = CASE WHEN s."grow_mm" > 0 AND s."canvas_with_room" IS NOT NULL THEN s."canvas_with_room" ELSE t."canvas" END,
      "version" = t."version" + 1,
      "updated_at" = now()
  FROM (
    SELECT g."id", g."grow_mm",
      (
        SELECT jsonb_agg(
          CASE
            WHEN e."ordinal" - 1 = g."element_index" THEN
              jsonb_set(
                CASE WHEN g."grow_mm" > 0 THEN jsonb_set(e."element", '{heightMm}', to_jsonb(trim_scale(g."height_mm" + g."grow_mm"))) ELSE e."element" END,
                '{config,fields}',
                (
                  SELECT jsonb_agg(x."field" ORDER BY x."position")
                  FROM (
                    SELECT f."ordinal"::numeric AS "position", f."field"
                    FROM jsonb_array_elements(g."fields") WITH ORDINALITY AS f("field", "ordinal")
                    UNION ALL
                    SELECT COALESCE(
                      (SELECT n."ordinal" + 0.5 FROM jsonb_array_elements(g."fields") WITH ORDINALITY AS n("field", "ordinal") WHERE n."field" ->> 'key' = 'sale.number' ORDER BY n."ordinal" LIMIT 1),
                      0.5
                    ), '{"key": "sale.table", "visible": true}'::jsonb
                  ) AS x
                )
              )
            WHEN g."grow_mm" > 0
              AND CASE WHEN jsonb_typeof(e."element" -> 'yMm') = 'number' THEN (e."element" ->> 'yMm')::numeric >= g."top_mm" + g."height_mm" - 0.01 ELSE false END THEN
              jsonb_set(e."element", '{yMm}', to_jsonb(trim_scale((e."element" ->> 'yMm')::numeric + g."grow_mm")))
            ELSE e."element"
          END
          ORDER BY e."ordinal"
        )
        FROM jsonb_array_elements(g."elements") WITH ORDINALITY AS e("element", "ordinal")
      ) AS "elements_with_table",
      (
        SELECT jsonb_object_agg(
          c."key",
          CASE
            WHEN c."key" IN ('heightMm', 'minHeightMm') AND jsonb_typeof(c."value") = 'number' THEN
              to_jsonb(trim_scale(LEAST((c."value" #>> '{}')::numeric + g."grow_mm", GREATEST((c."value" #>> '{}')::numeric, 1000))))
            ELSE c."value"
          END
        )
        FROM jsonb_each(CASE WHEN jsonb_typeof(g."canvas") = 'object' THEN g."canvas" ELSE '{}'::jsonb END) AS c("key", "value")
      ) AS "canvas_with_room"
    FROM "roomed" AS g
  ) AS s
  WHERE t."id" = s."id" AND s."elements_with_table" IS NOT NULL
  RETURNING t."id"
`);

/**
 * Gives every saved receipt template that lacks it the table's row and its room (the rules are above). Answers the ids
 * of the templates it changed; none on a second run.
 */
export async function addTableRowToReceiptTemplates(executor: Executor): Promise<string[]> {
  const { rows } = await executor.execute<{ id: string }>(ADD_TABLE_ROW);
  return rows.map((row) => String(row.id));
}

/** What this business's presets are built for: with the restaurant on, its receipts carry the table's row. */
export async function businessPresetOptions(): Promise<PresetOptions> {
  return { tableRow: await restaurantOn() };
}
