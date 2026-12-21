-- HRM (docs/HRM_PLAN.md §4.2, P2, P3, P8, P28): the data the `hrm` migration's
-- new tables start with. Every statement only adds rows; nothing that exists
-- is changed or removed (`users.note_entries` and `users.commission_rate`
-- stay as they are).
--
-- 1. An HR file for every login (P2), numbered EMP-000001, EMP-000002, … in
--    the order the logins were made (P3). No business can have set an
--    employee prefix or width before this release, so it is the default
--    (lib/settings/sections/numbering.ts). Home branch: the login's first
--    branch, or, for a login that works everywhere (the owner), the default
--    branch. Joined on the day the login was made, on the business's clock.
--    Full time, paid monthly, Monday to Friday (the defaults of Settings →
--    HR); no pay rate, so nobody lands in a pay run by themselves. A login
--    on a database with no branch yet gets its file from
--    `ensureEmployeesForAllUsers` once the installer makes one.
--    The id is derived from the login's, so it is the same on every run.
WITH business AS (
  SELECT CASE WHEN zone IN (SELECT name FROM pg_timezone_names) THEN zone ELSE 'UTC' END AS zone
  FROM (SELECT COALESCE((SELECT "general" ->> 'timezone' FROM "settings" LIMIT 1), 'UTC') AS zone) AS stored
),
default_branch AS (
  SELECT "id" FROM "locations" ORDER BY "is_default" DESC, "created_at", "id" LIMIT 1
),
homes AS (
  SELECT
    u."id" AS user_id,
    COALESCE(
      (SELECT ul."location_id" FROM "user_locations" ul WHERE ul."user_id" = u."id" ORDER BY ul."position", ul."location_id" LIMIT 1),
      (SELECT "id" FROM default_branch)
    ) AS location_id
  FROM "users" u
  WHERE NOT EXISTS (SELECT 1 FROM "employees" e WHERE e."user_id" = u."id")
),
numbered AS (
  SELECT u.*, h.location_id, row_number() OVER (ORDER BY u."created_at", u."id") AS n
  FROM "users" u
  JOIN homes h ON h.user_id = u."id"
  WHERE h.location_id IS NOT NULL
)
INSERT INTO "employees" ("id", "code", "user_id", "name", "phone", "job_title", "home_location_id", "hire_date", "created_at", "updated_at")
SELECT
  substr(md5('employee:' || n."id"), 1, 24),
  'EMP-' || lpad(n.n::text, 6, '0'),
  n."id",
  n."name",
  n."phone",
  n."job_title",
  n.location_id,
  (n."created_at" AT TIME ZONE (SELECT zone FROM business))::date,
  now(),
  now()
FROM numbered n;
--> statement-breakpoint
-- The login's other branches: where they work besides home, in the login's order.
INSERT INTO "employee_locations" ("employee_id", "location_id", "position")
SELECT e."id", ul."location_id", (row_number() OVER (PARTITION BY e."id" ORDER BY ul."position", ul."location_id") - 1)::integer
FROM "employees" e
JOIN "user_locations" ul ON ul."user_id" = e."user_id"
WHERE ul."location_id" <> e."home_location_id"
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- 2. The employee counter (lib/numbering.ts names it `<kind>:<prefix>`) starts
--    after the last number given above, so the next HR file is the next number.
INSERT INTO "counters" ("name", "seq")
SELECT 'employee:EMP-', max(substring("code" FROM '^EMP-([0-9]+)$')::bigint)
FROM "employees"
WHERE "code" ~ '^EMP-[0-9]+$'
HAVING count(*) > 0
ON CONFLICT ("name") DO UPDATE SET "seq" = GREATEST("counters"."seq", EXCLUDED."seq");
--> statement-breakpoint
-- 3. Commission history (P28 a): a login's commission percent today counts
--    from the day the login was made, so every sale already made keeps the
--    commission today's reports give it. Set by nobody: it was carried over.
WITH business AS (
  SELECT CASE WHEN zone IN (SELECT name FROM pg_timezone_names) THEN zone ELSE 'UTC' END AS zone
  FROM (SELECT COALESCE((SELECT "general" ->> 'timezone' FROM "settings" LIMIT 1), 'UTC') AS zone) AS stored
)
INSERT INTO "staff_commission_rates" ("user_id", "effective_from", "rate", "created_at")
SELECT u."id", (u."created_at" AT TIME ZONE (SELECT zone FROM business))::date, u."commission_rate", now()
FROM "users" u
WHERE u."commission_rate" IS NOT NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- 4. Notes (P8): every note on a login's staff page (`users.note_entries`)
--    copied to its HR file as a plain note, with its author and time. A note
--    keeps its id when it has a valid one of its own; a note without one, or
--    sharing it with another, gets an id derived from its place.
INSERT INTO "employee_notes" ("id", "employee_id", "kind", "body", "by_user_id", "by_name", "created_at")
SELECT
  CASE
    WHEN note.id ~ '^[0-9a-f]{24}$' AND count(*) OVER (PARTITION BY note.id) = 1 THEN note.id
    ELSE substr(md5('employee_note:' || note.employee_id || ':' || note.ordinality), 1, 24)
  END,
  note.employee_id,
  'note',
  left(note.body, 2000),
  CASE WHEN note.author_id ~ '^[0-9a-f]{24}$' THEN note.author_id END,
  COALESCE(note.author_name, ''),
  note.created_at
FROM (
  SELECT
    e."id" AS employee_id,
    entry.ordinality,
    entry.value ->> '_id' AS id,
    entry.value ->> 'body' AS body,
    entry.value ->> 'authorId' AS author_id,
    entry.value ->> 'authorName' AS author_name,
    CASE
      WHEN entry.value ->> 'createdAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}' THEN (entry.value ->> 'createdAt')::timestamptz
      ELSE u."created_at"
    END AS created_at
  FROM "users" u
  JOIN "employees" e ON e."user_id" = u."id"
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(u."note_entries") = 'array' THEN u."note_entries" ELSE '[]'::jsonb END)
    WITH ORDINALITY AS entry(value, ordinality)
  WHERE jsonb_typeof(entry.value) = 'object' AND COALESCE(btrim(entry.value ->> 'body'), '') <> ''
) AS note
ON CONFLICT DO NOTHING;
