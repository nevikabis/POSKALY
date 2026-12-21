ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "restaurant" jsonb DEFAULT '{}' NOT NULL;
