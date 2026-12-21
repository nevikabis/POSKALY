import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { locations } from "@/lib/pg/schema";
import { branchTimeZone } from "@/lib/hr/hr-time-server";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizeAppointmentSettings, type AppointmentSettings } from "./appointment-settings";

/**
 * CG3 W3-T3: the shop's appointment settings and the clocks they are read on. The settings are the `appointments`
 * section of Settings (see ./appointment-settings.ts); a business that never saved it has the defaults.
 */

/** The shop's appointment settings, every field present. */
export async function readAppointmentSettings(settings?: { appointments?: unknown } | null): Promise<AppointmentSettings> {
  const source = settings ?? ((await getSettingsLean()) as unknown as { appointments?: unknown });
  return normalizeAppointmentSettings(source.appointments);
}

/** The branch's clock (its own zone, else the business's). */
export async function appointmentZone(locationId: string): Promise<string> {
  return branchTimeZone(locationId);
}

/** A branch's name and address, for messages and the calendar file. */
export async function branchCard(locationId: string): Promise<{ name: string; address: string | null; phone: string | null; email: string | null } | null> {
  const [row] = await getDb().select({ name: locations.name, address: locations.address, phone: locations.phone, email: locations.email }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!row) return null;
  return { name: row.name, address: row.address ?? null, phone: row.phone ?? null, email: row.email ?? null };
}

