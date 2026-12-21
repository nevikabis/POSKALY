-- Clinic port B (posmic CLN-B, D-942, 20261223000002_cln_b_lab_refunds_ticket_holder). Hand-written, not run; its snapshot.json was
-- made by drizzle-kit generate (the same statements, which add the FKs and the CHECK as valid; here they are NOT VALID).
--   * lab_order_items: the sale line that charged a test (a return of that line refunds it) and the refund itself; a refunded
--     test is neither resulted nor released. A refund needs a charge (`refunded_at` only with `sale_id`).
--   * queue_tickets: the patient a number was given to (a customer, or a name typed at the desk), so the console and the
--     serial text name them.
-- Every new column is nullable and every existing row keeps null: nothing to backfill. The FKs and the CHECK are added NOT VALID
-- (no scan of the existing tables under a lock); each holds on every existing row, so a later VALIDATE CONSTRAINT passes.
ALTER TABLE "lab_order_items" ADD COLUMN "sale_line_id" varchar(24);--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD COLUMN "refunded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD COLUMN "refund_id" varchar(24);--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_refunded_check" CHECK ("refunded_at" is null or "sale_id" is not null) NOT VALID;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_sale_line_id_fkey" FOREIGN KEY ("sale_line_id") REFERENCES "sale_lines"("id") NOT VALID;--> statement-breakpoint
ALTER TABLE "lab_order_items" ADD CONSTRAINT "lab_order_items_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "sale_returns"("id") NOT VALID;--> statement-breakpoint
ALTER TABLE "queue_tickets" ADD COLUMN "customer_id" varchar(24);--> statement-breakpoint
ALTER TABLE "queue_tickets" ADD COLUMN "holder_name" varchar(120);--> statement-breakpoint
ALTER TABLE "queue_tickets" ADD CONSTRAINT "queue_tickets_customer_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") NOT VALID;
