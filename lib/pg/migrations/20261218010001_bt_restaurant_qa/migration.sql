-- Restaurant QA and catering add-on (posmic D-817, rst_delivery_fee + ctr_qa_fix) for Posify's one shop: no tenant_id, RLS or
-- policies. products.not_for_sale is new in Posify (posmic had it): a product never sold on its own, left off the till, the counter,
-- a table's menu and the kiosk. Data fix: every catering package's bill item and the "Catering event charge" (SKU CTR-EVENT) are
-- marked not for sale; only rows still for sale change, so running it again changes nothing. rst_tabs.delivery_fee is a delivery's
-- own charge; ctr_event_receipts.refund_method and refund_register_session_id name how a catering refund was paid back and the
-- drawer it left. All new columns are nullable or defaulted: adding them rewrites nothing.
ALTER TABLE "products" ADD COLUMN "not_for_sale" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rst_tabs" ADD COLUMN "delivery_fee" numeric(19,4);--> statement-breakpoint
ALTER TABLE "ctr_event_receipts" ADD COLUMN "refund_method" varchar(40);--> statement-breakpoint
ALTER TABLE "ctr_event_receipts" ADD COLUMN "refund_register_session_id" varchar(24);--> statement-breakpoint
UPDATE "products" p
SET "not_for_sale" = true, "updated_at" = now()
WHERE p."not_for_sale" = false
  AND (p."sku" = 'CTR-EVENT' OR EXISTS (SELECT 1 FROM "ctr_packages" k WHERE k."product_id" = p."id"));
