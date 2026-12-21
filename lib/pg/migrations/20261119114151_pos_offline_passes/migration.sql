CREATE TABLE "pos_offline_passes" (
	"id" varchar(24) PRIMARY KEY,
	"register_id" varchar(24) NOT NULL,
	"operator_id" varchar(24) NOT NULL,
	"issued_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "pos_offline_passes_register_issued_at_idx" ON "pos_offline_passes" ("register_id","issued_at");--> statement-breakpoint
ALTER TABLE "pos_offline_passes" ADD CONSTRAINT "pos_offline_passes_register_id_fkey" FOREIGN KEY ("register_id") REFERENCES "registers"("id") ON DELETE CASCADE;