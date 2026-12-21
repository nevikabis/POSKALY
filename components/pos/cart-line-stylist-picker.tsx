"use client";

import { useTranslations } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { serviceLinePersonLabel } from "@/lib/pos/clinic-till-words";
import { useTillIndustry } from "@/components/pos/till/use-till-industry";
import type { POSCartItem } from "@/lib/pos/pos-types";
import type { TillStylist } from "@/lib/pos/till-providers";

/** "Nobody named" in the select (a select item cannot have an empty value). */
const NOBODY = "nobody";

/** The people a service line's picker lists: those who do the service, else (nobody named for it) everyone bookable. */
export function stylistsFor(stylists: readonly TillStylist[], productId: string): TillStylist[] {
  const doing = stylists.filter((stylist) => stylist.productIds.includes(productId));
  return doing.length > 0 ? doing : [...stylists];
}

/**
 * Who did a service sold at the till (a walk-in's stylist). Shown under a service's cart line while the
 * register's snapshot names bookable staff (the plan has appointments: every other business type's till has none, so no
 * picker). A cart handed from an appointment comes with its person picked. The choice rides as the line's `employeeId`
 * and the sale sends it as `providerEmployeeId`; the stylist's service commission follows it.
 * Clinic port D (posmic CLN-D, D-944): a clinic's till names the person "Doctor".
 */
export function CartLineStylistPicker({ item, stylists, onChange, disabled }: { item: POSCartItem; stylists: readonly TillStylist[] | undefined; onChange: (employeeId: string | null) => void; disabled?: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const person = serviceLinePersonLabel(useTillIndustry());
  if (item.kind !== "service" || item.combo || !stylists || stylists.length === 0) return null;
  const listed = stylistsFor(stylists, item.productId);
  // A person handed from an appointment who is not in the list (another branch's, or not bookable now) still shows.
  const handed = item.employeeId && !listed.some((stylist) => stylist.employeeId === item.employeeId) ? stylists.find((stylist) => stylist.employeeId === item.employeeId) : undefined;
  const label = tSafe(person.key, person.fallback);
  return (
    <Select value={item.employeeId ?? NOBODY} disabled={disabled} onValueChange={(next) => onChange(next === NOBODY ? null : next)}>
      <SelectTrigger size="sm" aria-label={label} className="mt-1.5 w-full max-w-64 rounded-full text-small font-medium" data-line-stylist={item.id}>
        <span className="text-muted-foreground">{label}:</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NOBODY}>{tSafe("pos.stylist.none", "Not named")}</SelectItem>
        {[...(handed ? [handed] : []), ...listed].map((stylist) => (
          <SelectItem key={stylist.employeeId} value={stylist.employeeId}>
            {stylist.name}
          </SelectItem>
        ))}
        {item.employeeId && !handed && !listed.some((stylist) => stylist.employeeId === item.employeeId) ? (
          // The appointment's person, not on this branch's list at all: kept, by id, until changed.
          <SelectItem value={item.employeeId}>{tSafe("pos.stylist.fromAppointment", "From the appointment")}</SelectItem>
        ) : null}
      </SelectContent>
    </Select>
  );
}
