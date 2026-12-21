-- Clinic port fixes (posmic CLN-D, D-944): a clinic installed before the port gets the clinic preset's new defaults too, by the
-- same rule the type defaults keep (lib/business-type/type-defaults.ts): a section the owner never saved takes the default; one
-- they saved keeps what they set. Hand-written, data only (no schema change, so no snapshot); only while the shop's business type
-- is `clinic`; running it again changes nothing.
--   * Payments: bKash and Nagad join the ways to pay (lib/payments/shop-tenders.ts still offers them only in BDT).
--   * Quotations: off (the page and Settings → Quotations already leave a clinic's menu).
--   * Lab tests (services filed under "Lab test" / "Lab tests", or a category below one) stop being bookable: a doctor orders
--     them and the desk bills them; they do not belong on the calendar as slots.
--   * The preset's category icons: Vaccination `baby` → `pharmacy`, Dental `personal-care` → `medical` (only while unchanged).
UPDATE "settings"
   SET "tenders" = jsonb_set(
         "tenders",
         '{enabled}',
         (
           SELECT jsonb_agg(DISTINCT value)
             FROM jsonb_array_elements_text(coalesce("tenders"->'enabled', '["cash","card"]'::jsonb) || '["bkash","nagad"]'::jsonb) AS value
         )
       ),
       "updated_at" = now()
 WHERE "business_type" = 'clinic'
   AND coalesce(("section_revisions"->>'tenders')::int, 0) = 0
   AND NOT (coalesce("tenders"->'enabled', '["cash","card"]'::jsonb) @> '["bkash","nagad"]'::jsonb);--> statement-breakpoint
UPDATE "settings"
   SET "quotations" = jsonb_set("quotations", '{enabled}', 'false'::jsonb),
       "updated_at" = now()
 WHERE "business_type" = 'clinic'
   AND coalesce(("section_revisions"->>'quotations')::int, 0) = 0
   AND coalesce("quotations"->>'enabled', '') <> 'false';--> statement-breakpoint
WITH RECURSIVE lab_categories AS (
  SELECT c."id" FROM "categories" c WHERE lower(trim(c."name")) IN ('lab test', 'lab tests')
  UNION
  SELECT c."id" FROM "categories" c JOIN lab_categories lc ON c."parent_id" = lc."id"
)
UPDATE "service_settings" ss
   SET "is_bookable" = false,
       "updated_at" = now()
  FROM "products" p
 WHERE p."id" = ss."product_id"
   AND p."category_id" IN (SELECT "id" FROM lab_categories)
   AND ss."is_bookable" = true
   AND EXISTS (SELECT 1 FROM "settings" s WHERE s."business_type" = 'clinic');--> statement-breakpoint
UPDATE "categories"
   SET "icon" = CASE WHEN "icon" = 'baby' THEN 'pharmacy' ELSE 'medical' END,
       "updated_at" = now()
 WHERE ((lower(trim("name")) = 'vaccination' AND "icon" = 'baby') OR (lower(trim("name")) = 'dental' AND "icon" = 'personal-care'))
   AND EXISTS (SELECT 1 FROM "settings" s WHERE s."business_type" = 'clinic');
