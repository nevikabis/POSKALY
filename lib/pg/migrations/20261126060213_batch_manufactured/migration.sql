ALTER TABLE "products" ADD COLUMN "shelf_life_days" integer;--> statement-breakpoint
ALTER TABLE "goods_receipt_lines" ADD COLUMN "manufactured_date" date;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD COLUMN "manufactured_date" date;--> statement-breakpoint
ALTER TABLE "stock_batches" ADD COLUMN "manufactured" date;--> statement-breakpoint
ALTER TABLE "sale_line_batches" ADD COLUMN "manufactured" text;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_shelf_life_days_check" CHECK ("shelf_life_days" is null or "shelf_life_days" between 1 and 10950);