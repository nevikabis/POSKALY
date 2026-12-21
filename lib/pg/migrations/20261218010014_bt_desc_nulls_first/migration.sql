DROP INDEX "clinical_encounters_customer_visit_idx";--> statement-breakpoint
CREATE INDEX "clinical_encounters_customer_visit_idx" ON "clinical_encounters" ("customer_id","visit_at" DESC);--> statement-breakpoint
DROP INDEX "clinical_encounters_doctor_visit_idx";--> statement-breakpoint
CREATE INDEX "clinical_encounters_doctor_visit_idx" ON "clinical_encounters" ("doctor_employee_id","visit_at" DESC) WHERE "doctor_employee_id" is not null;--> statement-breakpoint
DROP INDEX "lab_orders_customer_idx";--> statement-breakpoint
CREATE INDEX "lab_orders_customer_idx" ON "lab_orders" ("customer_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "sales_orders_customer_idx";--> statement-breakpoint
CREATE INDEX "sales_orders_customer_idx" ON "sales_orders" ("customer_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "cut_jobs_product_idx";--> statement-breakpoint
CREATE INDEX "cut_jobs_product_idx" ON "cut_jobs" ("product_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "delivery_vehicle_assignments_vehicle_idx";--> statement-breakpoint
CREATE INDEX "delivery_vehicle_assignments_vehicle_idx" ON "delivery_vehicle_assignments" ("vehicle_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "trade_ins_taken_at_index";--> statement-breakpoint
CREATE INDEX "trade_ins_taken_at_index" ON "trade_ins" ("taken_at" DESC);--> statement-breakpoint
DROP INDEX "trade_ins_location_id_taken_at_index";--> statement-breakpoint
CREATE INDEX "trade_ins_location_id_taken_at_index" ON "trade_ins" ("location_id","taken_at" DESC);--> statement-breakpoint
DROP INDEX "warranty_claims_status_created_at_index";--> statement-breakpoint
CREATE INDEX "warranty_claims_status_created_at_index" ON "warranty_claims" ("status","created_at" DESC);--> statement-breakpoint
DROP INDEX "warranty_claims_location_id_created_at_index";--> statement-breakpoint
CREATE INDEX "warranty_claims_location_id_created_at_index" ON "warranty_claims" ("location_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "tag_events_tag_idx";--> statement-breakpoint
CREATE INDEX "tag_events_tag_idx" ON "tag_events" ("tag_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "tags_kind_status_idx";--> statement-breakpoint
CREATE INDEX "tags_kind_status_idx" ON "tags" ("kind","status","created_at" DESC);--> statement-breakpoint
DROP INDEX "asset_downtimes_asset_idx";--> statement-breakpoint
CREATE INDEX "asset_downtimes_asset_idx" ON "asset_downtimes" ("asset_id","starts_at" DESC);--> statement-breakpoint
DROP INDEX "asset_maintenance_tickets_asset_idx";--> statement-breakpoint
CREATE INDEX "asset_maintenance_tickets_asset_idx" ON "asset_maintenance_tickets" ("asset_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "asset_maintenance_tickets_status_idx";--> statement-breakpoint
CREATE INDEX "asset_maintenance_tickets_status_idx" ON "asset_maintenance_tickets" ("status","created_at" DESC);--> statement-breakpoint
DROP INDEX "asset_warranties_asset_idx";--> statement-breakpoint
CREATE INDEX "asset_warranties_asset_idx" ON "asset_warranties" ("asset_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "moq_flags_open_idx";--> statement-breakpoint
CREATE INDEX "moq_flags_open_idx" ON "moq_flags" ("created_at" DESC) WHERE "status" = 'open';--> statement-breakpoint
DROP INDEX "credit_hold_overrides_customer_idx";--> statement-breakpoint
CREATE INDEX "credit_hold_overrides_customer_idx" ON "credit_hold_overrides" ("customer_id","overridden_at" DESC);--> statement-breakpoint
DROP INDEX "customer_credit_blocks_customer_idx";--> statement-breakpoint
CREATE INDEX "customer_credit_blocks_customer_idx" ON "customer_credit_blocks" ("customer_id","blocked_at" DESC);--> statement-breakpoint
DROP INDEX "wholesale_notes_party_idx";--> statement-breakpoint
CREATE INDEX "wholesale_notes_party_idx" ON "wholesale_notes" ("party","party_id","issued_at" DESC);--> statement-breakpoint
DROP INDEX "b2b_requests_customer_idx";--> statement-breakpoint
CREATE INDEX "b2b_requests_customer_idx" ON "b2b_requests" ("customer_id","status","created_at" DESC);--> statement-breakpoint
DROP INDEX "hotel_housekeeping_tasks_room_idx";--> statement-breakpoint
CREATE INDEX "hotel_housekeeping_tasks_room_idx" ON "hotel_housekeeping_tasks" ("room_id","created_at" DESC);--> statement-breakpoint
DROP INDEX "hotel_lost_items_location_idx";--> statement-breakpoint
CREATE INDEX "hotel_lost_items_location_idx" ON "hotel_lost_items" ("location_id","status","found_at" DESC);