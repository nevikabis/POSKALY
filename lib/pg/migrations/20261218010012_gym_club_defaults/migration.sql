-- Gym & Club fixes (A2, A3): a gym installed before these fixes gets what the gym preset now gives a new one, by the rule the type
-- defaults keep (lib/business-type/type-defaults.ts): a Settings section the owner never saved takes the default; one they saved
-- keeps what they set. Hand-written, data only (no schema change, so no snapshot); only while the shop's business type is `gym`;
-- running it again changes nothing.
--   * The preset's shared defaults: gift cards, loyalty points, tags, asset maintenance, memberships and packages.
--   * Payments: store credit joins the ways to pay (a plan change gives unused days back as store credit), and bKash and Nagad
--     for a shop that sells in taka.
--   * The preset's three roles (lib/access/role-starters.ts frontDesk, membershipManager, gymTrainer), each only when no role
--     has its name or slug yet. The id is derived from the slug, so it is the same on every database.
UPDATE "settings"
   SET "gift_cards" = jsonb_set("gift_cards", '{featureEnabled}', 'true'::jsonb),
       "updated_at" = now()
 WHERE "business_type" = 'gym'
   AND coalesce(("section_revisions"->>'giftCards')::int, 0) = 0
   AND coalesce("gift_cards"->>'featureEnabled', 'false') = 'false';--> statement-breakpoint
UPDATE "settings"
   SET "loyalty" = jsonb_set("loyalty", '{enabled}', 'true'::jsonb),
       "updated_at" = now()
 WHERE "business_type" = 'gym'
   AND coalesce(("section_revisions"->>'loyalty')::int, 0) = 0
   AND coalesce("loyalty"->>'enabled', 'false') = 'false';--> statement-breakpoint
UPDATE "settings"
   SET "inventory" = "inventory" || jsonb_build_object('tags', true, 'assetMaintenance', true),
       "updated_at" = now()
 WHERE "business_type" = 'gym'
   AND coalesce(("section_revisions"->>'inventory')::int, 0) = 0
   AND (coalesce("inventory"->>'tags', 'false') = 'false' OR coalesce("inventory"->>'assetMaintenance', 'false') = 'false');--> statement-breakpoint
UPDATE "settings"
   SET "pos" = jsonb_set("pos", '{memberships}', 'true'::jsonb),
       "updated_at" = now()
 WHERE "business_type" = 'gym'
   AND coalesce(("section_revisions"->>'pos')::int, 0) = 0
   AND coalesce("pos"->>'memberships', 'false') = 'false';--> statement-breakpoint
UPDATE "settings"
   SET "tenders" = jsonb_set(
         "tenders",
         '{enabled}',
         (
           SELECT jsonb_agg(DISTINCT value)
             FROM jsonb_array_elements_text(
                    coalesce("tenders"->'enabled', '["cash","card"]'::jsonb)
                    || CASE WHEN upper(coalesce("general"->>'currency', '')) = 'BDT' THEN '["store_credit","bkash","nagad"]'::jsonb ELSE '["store_credit"]'::jsonb END
                  ) AS value
         )
       ),
       "updated_at" = now()
 WHERE "business_type" = 'gym'
   AND coalesce(("section_revisions"->>'tenders')::int, 0) = 0
   AND NOT (
     coalesce("tenders"->'enabled', '["cash","card"]'::jsonb)
     @> CASE WHEN upper(coalesce("general"->>'currency', '')) = 'BDT' THEN '["store_credit","bkash","nagad"]'::jsonb ELSE '["store_credit"]'::jsonb END
   );--> statement-breakpoint
INSERT INTO "roles" ("id", "name", "slug", "description", "permissions", "is_system")
SELECT substr(md5('role:' || starter.slug), 1, 24), starter.name, starter.slug, starter.description, starter.permissions, false
  FROM (
    VALUES
      ('Front desk', 'front-desk',
       'Checks members in at the gate, sells and renews plans and day passes at the till, books classes and hands out lockers.',
       ARRAY['dashboard.view', 'pos.access', 'pos.open_register', 'pos.close_register', 'sales.view', 'sales.create', 'sales.receipt', 'customers.view', 'customers.create', 'customers.edit', 'products.view', 'memberships.view', 'memberships.sell', 'appointments.view', 'appointments.book', 'gym.view', 'gym.members', 'gym.gate', 'gym.lockers', 'reports.sales_own']::text[]),
      ('Membership manager', 'membership-manager',
       'Runs the plans and the members: plan changes, pauses, transfers, deposits, family and corporate plans, guests and events, and the membership reports.',
       ARRAY['dashboard.view', 'pos.access', 'pos.open_register', 'pos.close_register', 'sales.view', 'sales.create', 'sales.receipt', 'customers.view', 'customers.create', 'customers.edit', 'products.view', 'memberships.view', 'memberships.sell', 'memberships.manage', 'appointments.view', 'appointments.book', 'appointments.manage', 'gym.view', 'gym.members', 'gym.money', 'gym.club', 'gym.gate', 'gym.override', 'gym.lockers', 'gym.facilities', 'reports.sales']::text[]),
      ('Trainer', 'trainer',
       'Sees their own members first, records measurements, writes workout and diet plans and runs their classes and personal training sessions. No till.',
       ARRAY['dashboard.view', 'customers.view', 'memberships.view', 'appointments.view', 'appointments.book', 'gym.view', 'gym.fitness']::text[])
  ) AS starter (name, slug, description, permissions)
 WHERE EXISTS (SELECT 1 FROM "settings" s WHERE s."business_type" = 'gym')
   AND NOT EXISTS (SELECT 1 FROM "roles" r WHERE lower(r."name") = lower(starter.name) OR r."slug" = starter.slug)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Gym & Club fixes (C15): a plan's product with no category goes under the preset's "Memberships" (a membership plan) or
-- "Day passes" (a package plan), when the shop has that category; a product the owner filed already keeps its category.
UPDATE "products" p
   SET "category_id" = c."id",
       "updated_at" = now()
  FROM "membership_plans" mp, "categories" c
 WHERE mp."product_id" = p."id"
   AND p."category_id" IS NULL
   AND lower(trim(c."name")) = 'memberships'
   AND EXISTS (SELECT 1 FROM "settings" s WHERE s."business_type" = 'gym');--> statement-breakpoint
UPDATE "products" p
   SET "category_id" = c."id",
       "updated_at" = now()
  FROM "package_plans" pp, "categories" c
 WHERE pp."product_id" = p."id"
   AND p."category_id" IS NULL
   AND lower(trim(c."name")) = 'day passes'
   AND EXISTS (SELECT 1 FROM "settings" s WHERE s."business_type" = 'gym');
