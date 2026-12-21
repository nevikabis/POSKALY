DROP INDEX "sale_tenders_sale_request_key";--> statement-breakpoint
CREATE INDEX "sale_tenders_sale_request_idx" ON "sale_tenders" ("sale_id","request_id") WHERE "request_id" is not null;