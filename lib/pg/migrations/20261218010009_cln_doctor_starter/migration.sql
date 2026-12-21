-- Clinic port A (posmic CLN-A, D-941, 20261223000001_cln_a_doctor_starter): the clinic's Doctor starter now holds
-- `appointments.book` (lib/access/role-starters.ts), so a doctor checks in, starts and completes the patients of their own
-- column. A role the shop already made from the old starter gets the key too, but only while its keys are still exactly
-- the old starter's (in any order, under any name): a role the owner changed keeps what the owner set. Hand-written, data
-- only (no schema change, so no snapshot); once: after it no role holds the old set any more.
UPDATE "roles"
   SET "permissions" = "permissions" || ARRAY['appointments.book']::text[],
       "updated_at" = now()
 WHERE (SELECT array_agg(key ORDER BY key COLLATE "C") FROM unnest("permissions") AS key) = ARRAY[
         'appointments.view',
         'clinic.order_tests',
         'clinic.record_vitals',
         'clinic.view_records',
         'clinic.write_notes',
         'customers.view',
         'dashboard.view',
         'products.view',
         'queue.operate'
       ]::text[];
