-- Hotel port (docs/hotel-port/migrations/t3.sql, t4.sql) for Posify's one shop: no tenant_id, RLS or policies.
-- hotel_rooms.plan_x/plan_y/plan_width/plan_height: a room's place on the room map (posmic D-820, POS-097); all four null =
-- not placed, so existing rooms are untouched and the CHECKs hold at once (posmic's NOT VALID + VALIDATE split is not needed).
-- hotel_guest_documents: a guest's sealed papers (posmic D-871/D-872, POS-167). New table only.
CREATE TABLE "hotel_guest_documents" (
	"id" varchar(24) PRIMARY KEY,
	"guest_id" varchar(24) NOT NULL,
	"kind" text NOT NULL,
	"name" varchar(120),
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"storage_key" varchar(200),
	"content_key" varchar(44),
	"added_by" varchar(24),
	"added_by_name" varchar(160),
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotel_guest_documents_kind_check" CHECK ("kind" in ('passport', 'nid', 'driving_licence', 'visa', 'other')),
	CONSTRAINT "hotel_guest_documents_type_check" CHECK ("content_type" in ('application/pdf', 'image/jpeg', 'image/png')),
	CONSTRAINT "hotel_guest_documents_size_check" CHECK ("size" between 1 and 10485760),
	CONSTRAINT "hotel_guest_documents_keys_check" CHECK (case when "removed_at" is null then "storage_key" is not null and "content_key" is not null else "content_key" is null end)
);
--> statement-breakpoint
ALTER TABLE "hotel_rooms" ADD COLUMN "plan_x" integer;--> statement-breakpoint
ALTER TABLE "hotel_rooms" ADD COLUMN "plan_y" integer;--> statement-breakpoint
ALTER TABLE "hotel_rooms" ADD COLUMN "plan_width" integer;--> statement-breakpoint
ALTER TABLE "hotel_rooms" ADD COLUMN "plan_height" integer;--> statement-breakpoint
CREATE INDEX "hotel_guest_documents_guest_idx" ON "hotel_guest_documents" ("guest_id","created_at");--> statement-breakpoint
ALTER TABLE "hotel_guest_documents" ADD CONSTRAINT "hotel_guest_documents_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "hotel_guests"("id");--> statement-breakpoint
ALTER TABLE "hotel_rooms" ADD CONSTRAINT "hotel_rooms_plan_whole_check" CHECK (num_nulls("plan_x", "plan_y", "plan_width", "plan_height") in (0, 4));--> statement-breakpoint
ALTER TABLE "hotel_rooms" ADD CONSTRAINT "hotel_rooms_plan_bounds_check" CHECK ("plan_x" is null or ("plan_x" between 0 and 1000 and "plan_y" between 0 and 1000 and "plan_width" between 1 and 100 and "plan_height" between 1 and 100));