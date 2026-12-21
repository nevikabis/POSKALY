CREATE TABLE "media_vectors" (
	"folder" text PRIMARY KEY,
	"png_key" text NOT NULL,
	"svg" text NOT NULL,
	"uploaded_by" varchar(24),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_vectors_folder_check" CHECK ("folder" ~ '^[0-9]{1,16}-[0-9a-f]{32}$'),
	CONSTRAINT "media_vectors_svg_check" CHECK (octet_length("svg") between 1 and 524288)
);
--> statement-breakpoint
ALTER TABLE "media_vectors" ADD CONSTRAINT "media_vectors_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE SET NULL;