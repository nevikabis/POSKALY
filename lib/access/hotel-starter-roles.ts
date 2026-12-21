import { ROLE_STARTERS, type RoleStarter } from "@/lib/access/role-starters";

/**
 * D-845: the hotel's starter roles a hotel shop has not added yet, for the roles page's "Roles a hotel needs" card. A
 * starter counts as added when a role carries its name, in the reader's language or in English, whatever the case
 * (the "New role" dialog names a starter's role so; an owner who renamed it can hide the card).
 */
export function missingHotelStarters(roleNames: readonly string[], nameOf: (starter: RoleStarter) => string): RoleStarter[] {
  const taken = new Set(roleNames.map((name) => name.trim().toLocaleLowerCase()));
  return ROLE_STARTERS.filter(
    (starter) => starter.businessType === "hotel" && !taken.has(nameOf(starter).trim().toLocaleLowerCase()) && !taken.has(starter.name.toLocaleLowerCase()),
  );
}

/** The business type whose shops are offered the card. */
export const HOTEL_INDUSTRY = "hotel";

/** The browser's memory of a hidden card (Posify is one business). */
export const HOTEL_STARTERS_HIDDEN_KEY = "posify.roles.hotelStarters.hidden";
