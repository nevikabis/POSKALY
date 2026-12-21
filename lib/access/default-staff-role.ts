/**
 * The role Team → Add person starts on: the first role offered whose slug the business type names, in this order, else the first
 * role offered. A shop starts on Cashier. Clinic port D (posmic CLN-D, D-944): a clinic starts on its Receptionist (the clinic starter's "Receptionist",
 * slug `receptionist`): the desk is whom a clinic adds most, and a clinic has no cashier of its own. Pure.
 */
const DEFAULT_ROLE_SLUGS: Readonly<Record<string, readonly string[]>> = {
  clinic: ["receptionist", "cashier"],
};

/** The default roles' slugs, in order of preference, for a business type. */
export function defaultStaffRoleSlugs(industry: string | undefined): readonly string[] {
  return (industry !== undefined && Object.hasOwn(DEFAULT_ROLE_SLUGS, industry) ? DEFAULT_ROLE_SLUGS[industry] : undefined) ?? ["cashier"];
}

/** The role to start on among those offered (`roles`, in their order), or undefined when none is offered. */
export function defaultStaffRole<R extends { slug: string }>(industry: string | undefined, roles: readonly R[]): R | undefined {
  for (const slug of defaultStaffRoleSlugs(industry)) {
    const found = roles.find((role) => role.slug === slug);
    if (found) return found;
  }
  return roles[0];
}
