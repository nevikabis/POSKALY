-- D-803: one live owner across both serial columns. Preserve historical duplicates
-- in the backfill and prevent any new owner from claiming those identifiers.
LOCK TABLE public.stock_serials IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE public.stock_serial_identities (
  name varchar(80) NOT NULL,
  owners varchar(24)[] NOT NULL,
  PRIMARY KEY (name)
);
--> statement-breakpoint
INSERT INTO public.stock_serial_identities (name, owners)
SELECT identifiers.name, array_agg(DISTINCT s.id ORDER BY s.id)
FROM public.stock_serials s
CROSS JOIN LATERAL (VALUES (s.serial), (s.serial2)) AS identifiers(name)
WHERE s.status NOT IN ('returned_to_supplier', 'written_off') AND identifiers.name IS NOT NULL
GROUP BY identifiers.name;
--> statement-breakpoint
CREATE FUNCTION public.sync_stock_serial_identities() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  old_names varchar(80)[] := '{}';
  new_names varchar(80)[] := '{}';
  identity_name varchar(80);
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF OLD.status NOT IN ('returned_to_supplier', 'written_off') THEN
      old_names := array_remove(ARRAY[OLD.serial, OLD.serial2], NULL);
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF NEW.status NOT IN ('returned_to_supplier', 'written_off') THEN
      new_names := array_remove(ARRAY[NEW.serial, NEW.serial2], NULL);
    END IF;
  END IF;
  FOR identity_name IN SELECT DISTINCT name FROM unnest(old_names || new_names) AS names(name) ORDER BY name LOOP
    IF identity_name = ANY(old_names) AND NOT (identity_name = ANY(new_names)) THEN
      UPDATE public.stock_serial_identities
         SET owners = array_remove(owners, OLD.id)
       WHERE name = identity_name;
    ELSIF identity_name = ANY(new_names) AND NOT (identity_name = ANY(old_names)) THEN
      INSERT INTO public.stock_serial_identities AS claims (name, owners)
      VALUES (identity_name, ARRAY[NEW.id])
      ON CONFLICT (name) DO UPDATE SET owners = excluded.owners
      WHERE cardinality(claims.owners) = 0;
      IF NOT FOUND THEN
        RAISE unique_violation USING CONSTRAINT = 'stock_serial_identity_live_key',
          MESSAGE = 'A live unit in this business already has this serial number';
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER stock_serial_identity_live
AFTER INSERT OR UPDATE OF status, serial, serial2 OR DELETE ON public.stock_serials
FOR EACH ROW EXECUTE FUNCTION public.sync_stock_serial_identities();
--> statement-breakpoint
ALTER TABLE public.stock_serial_events ADD COLUMN receipt_day date;
-- No backfill: serial events are append-only (their trigger refuses an UPDATE); an older receipt
-- event without receipt_day is read as its business day (serial-trace.ts, device-units.ts).
--> statement-breakpoint
ALTER TABLE public.stock_serials ADD COLUMN serial_display varchar(80);
--> statement-breakpoint
ALTER TABLE public.stock_serials ADD COLUMN serial2_display varchar(80);
--> statement-breakpoint
ALTER TABLE public.sale_tenders DROP CONSTRAINT sale_tenders_method_check,
  ADD CONSTRAINT sale_tenders_method_check CHECK (method IN ('cash', 'card', 'bkash', 'nagad', 'bank', 'manual', 'store_credit', 'loyalty', 'gift_card', 'trade_in', 'installment', 'room_charge', 'credit'));
