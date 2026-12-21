-- Restaurant (D4, PLAN.md section 4): the two built-in roles 1.1 adds, Waiter and Kitchen, for a business
-- made before 1.1. A new install gets them from `ensureSystemRoles` (lib/access/system-roles.ts); an
-- upgraded business has no install step, so they are added here.
--
-- Rows only, and only when the slug is free (ON CONFLICT DO NOTHING on roles_slug_key): a role the owner
-- already made under "waiter" or "kitchen" stays as it is and no second one is added; a built-in role is
-- never renamed or given a key. Running it again adds nothing. The permissions are the presets' as released
-- in 1.1 (config/permissions.config.ts); a later change to a preset is a new migration, never an edit here.
-- The id is derived from the slug, so it is the same on every database.
INSERT INTO "roles" ("id", "name", "slug", "permissions", "is_system")
VALUES
  (substr(md5('role:waiter'), 1, 24), 'Waiter', 'waiter', ARRAY['pos.access', 'sales.create', 'restaurant.tables']::text[], true),
  (substr(md5('role:kitchen'), 1, 24), 'Kitchen', 'kitchen', ARRAY['restaurant.kitchen']::text[], true)
ON CONFLICT DO NOTHING;
