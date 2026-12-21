-- Append-only rows (docs/POSTGRESQL_MIGRATION.md §4.3). Mongoose hooks refused
-- to change or delete them; here the database refuses, so no script or
-- hand-written SQL can rewrite a ledger either. A mistake is corrected by a
-- new row: a movement, a reversal, an adjustment.
--
-- One function guards seven tables. Its first argument is the message the
-- Mongoose hook threw. The second, where given, is the one column an UPDATE
-- may change, and only on its own: the customer id that a customer merge
-- moves from the dropped customer to the kept one
-- (lib/customers/customer-merge.ts re-points these rows below the Mongoose
-- hooks today). Every other UPDATE, and every DELETE, is refused.
--
-- TRUNCATE is not refused (a row trigger does not see it): only the tables'
-- owner may run it, and a reset that empties every table still works.

CREATE FUNCTION "append_only_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_NARGS > 1
     AND (to_jsonb(NEW) - TG_ARGV[1]) = (to_jsonb(OLD) - TG_ARGV[1]) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '%', TG_ARGV[0];
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "stock_movements_append_only" BEFORE UPDATE OR DELETE ON "stock_movements"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Stock movements are append-only: correct a mistake with a new movement (an adjustment or a count)');
--> statement-breakpoint
CREATE TRIGGER "journals_append_only" BEFORE UPDATE OR DELETE ON "journals"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Journals are append-only: correct a mistake with a reversal');
--> statement-breakpoint
-- A customer merge moves the dropped customer's lines: `party_id`, where `party_type` is customer.
CREATE TRIGGER "journal_lines_append_only" BEFORE UPDATE OR DELETE ON "journal_lines"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Journals are append-only: correct a mistake with a reversal', 'party_id');
--> statement-breakpoint
-- A customer merge moves the customer whose store credit took a voided card's balance.
CREATE TRIGGER "gift_card_transactions_append_only" BEFORE UPDATE OR DELETE ON "gift_card_transactions"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Gift card transactions are append-only', 'store_credit_customer_id');
--> statement-breakpoint
CREATE TRIGGER "loyalty_transactions_append_only" BEFORE UPDATE OR DELETE ON "loyalty_transactions"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Loyalty transactions are append-only: correct a mistake with an adjustment', 'customer_id');
--> statement-breakpoint
CREATE TRIGGER "customer_notes_append_only" BEFORE UPDATE OR DELETE ON "customer_notes"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Customer notes are never edited or deleted', 'customer_id');
--> statement-breakpoint
CREATE TRIGGER "supplier_notes_append_only" BEFORE UPDATE OR DELETE ON "supplier_notes"
FOR EACH ROW EXECUTE FUNCTION "append_only_guard"('Supplier notes are never edited or deleted');
--> statement-breakpoint
-- The activity log is write-once too (models/audit-log.model.ts), except for
-- its retention: Mongo's TTL index deleted a row 730 days after `created_at`
-- (AUDIT_LOG_RETENTION_DAYS), and the cron cleanup does it here (T4.3), so a
-- DELETE of a row that old passes.
CREATE FUNCTION "audit_logs_write_once"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD."created_at" < now() - interval '730 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Audit log rows are write-once: % is not allowed on audit_logs.', TG_OP;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_logs_write_once" BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW EXECUTE FUNCTION "audit_logs_write_once"();
