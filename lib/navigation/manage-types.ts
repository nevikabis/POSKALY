import type { NavIcon } from "@/lib/navigation/nav";

/**
 * The Manage tab of the rail (POS-095, D-818): one tab for every business type, holding the type's own pages and the
 * sales pages. The business type (the shell's `industry`, the platform's catalogue keys) decides three things and no
 * access: the tab's icon, the panel's title (the type's full name) and which sections come first. This file is that
 * table, and the order the sections take; lib/navigation/modules.ts builds the tab from it.
 *
 * The keys are Posify's business types (lib/business-type/catalogue.ts) and Posify's own menu keys; the names are the
 * `glowUp.manageTitles` words (docs/port-v1.1/i18n/PSY7-N.json). PSY-007 (card N): D-854's `leftOut` is not ported, Posify's menu
 * already leaves those pages out of a restaurant's (`notForRestaurant`, lib/navigation/nav.ts), and the gym's and auto parts'
 * own frames, which Posify has no menu for, are left out.
 */

export interface ManageType {
  /** The rail's icon (a name of `components/layout/nav-icons.ts`; solid there). Different from every other glyph of the rail. */
  icon: NavIcon;
  /** The groups and sections that come first, in this order; the rest follow in the default order. */
  lead: readonly string[];
  /** Pages that open their section: the landing page of a type whose work starts there (a wholesaler's sales orders). */
  leadPages?: readonly string[];
  /** The page the tab opens, where the type's own section is reference or set-up, not daily work; the section still comes first. */
  opensOn?: string;
  /**
   * Shared pages this type shows in a section of its own, by the section: they leave the module that holds them for this type
   * only (a gym's Memberships, an electronics shop's serial numbers); every other type keeps them where they are.
   */
  pulls?: Readonly<Record<string, readonly string[]>>;
  /** Sections of its lead that are not its daily work for this type: folded (a caterer opens the restaurant's pages rarely). */
  folded?: readonly string[];
}

/** A business with no type the table knows (or none): a neutral icon, the title "Manage" and the default order, no section led. */
export const NEUTRAL_MANAGE_TYPE: ManageType = { icon: "SlidersHorizontal", lead: [] };

/** The business types (platform catalogue, `packages/platform/src/industries`), by key. */
export const MANAGE_TYPES: Readonly<Record<string, ManageType>> = {
  general_retail: { icon: NEUTRAL_MANAGE_TYPE.icon, lead: ["sales"] },
  grocery: { icon: "Apple", lead: ["sales"] },
  pharmacy: { icon: "Pill", lead: ["pharmacySection", "sales"], opensOn: "allSales" },
  fashion: { icon: "Tag", lead: ["fashionSection", "sales"], opensOn: "allSales" },
  // POS-107 (0C, design 1.23): the type has nothing of its own in Manage, so the two pages an electronics shop works from join it.
  electronics: { icon: "Smartphone", lead: ["sales", "electronicsSection"], pulls: { electronicsSection: ["btSerialLookup", "btWarrantyClaims"] } },
  restaurant: { icon: "UtensilsCrossed", lead: ["restaurant", "sales"] },
  cafe: { icon: "UtensilsCrossed", lead: ["restaurant", "sales"] },
  quick_service: { icon: "UtensilsCrossed", lead: ["restaurant", "sales"] },
  wholesale: { icon: "Truck", lead: ["sales", "salesTrade", "wholesaleSection"], leadPages: ["btSalesOrders"] },
  salon_clinic: { icon: "Flower", lead: ["appointments", "clinic", "sales"] },
  // Clinic port D (posmic CLN-D, D-944): a clinic's patient serial is reception's daily work: Queue sits in the Clinic section
  // (Visits, Lab, Queue, Doctors' pay), not under More.
  clinic: { icon: "Stethoscope", lead: ["appointments", "clinic", "sales"], pulls: { clinic: ["queue"] } },
  digital_goods: { icon: "Download", lead: ["digitalSection", "sales"] },
  electronics_installments: { icon: "CalendarRange", lead: ["btInstallments", "sales"] },
  hardware: { icon: "BrickWall", lead: ["hardwareSection", "sales"], opensOn: "allSales" },
  gym: { icon: "Dumbbell", lead: ["appointments", "sales"] },
  hotel: { icon: "BedDouble", lead: ["hotel", "sales"] },
  laundry: { icon: "Shirt", lead: ["laundry", "btJobs", "sales"] },
  auto_parts: { icon: "Car", lead: ["autoParts", "sales"] },
  catering: { icon: "ChefHat", lead: ["catering", "restaurant", "sales"], folded: ["restaurantService"] },
};

/** The type the shell names, or undefined when the table does not know it. */
export function manageTypeOf(industry: string | undefined): ManageType | undefined {
  return industry !== undefined && Object.hasOwn(MANAGE_TYPES, industry) ? MANAGE_TYPES[industry] : undefined;
}

/** The i18n key of the panel's title for a known type: its full name from the catalogue (`glowUp.manageTitles.<industry>`). */
export function manageTitleKey(industry: string | undefined): string | undefined {
  return manageTypeOf(industry) ? `glowUp.manageTitles.${industry}` : undefined;
}

/** A group of the table above that stands for several sections of the tab, in their order (a frame split by `SECTION_SPLITS`). */
export const MANAGE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  restaurant: ["restaurantService", "restaurantSetup"],
  hotel: ["hotelFrontOffice", "hotelBilling", "hotelRoomSetup", "hotelHousekeepingSection", "hotelChannelSection", "hotelAdminSection"],
  // Posify's clinic is a frame of its own (`clinic`), between the bookings and their set-up.
  appointments: ["appointments", "clinic", "appointmentsSetup"],
  // POS-107 (0C): the types whose pages were tabs: each a day's work and a set-up that folds (modules.ts SECTION_SPLITS).
  catering: ["catering", "cateringSetup"],
  laundry: ["laundry", "laundrySetup"],
  autoParts: ["autoPartsWork", "autoPartsSetup"],
  sales: ["sales", "salesTrade"],
};

/** The sections of the tab in the default order, which the type's `lead` then moves to the front. */
export const MANAGE_ORDER: readonly string[] = [
  ...MANAGE_GROUPS.restaurant!,
  ...MANAGE_GROUPS.hotel!,
  ...MANAGE_GROUPS.catering!,
  ...MANAGE_GROUPS.appointments!,
  ...MANAGE_GROUPS.laundry!,
  "btJobs",
  ...MANAGE_GROUPS.autoParts!,
  // The lifted type sections (MANAGE_LIFTS), then the sales pages.
  "pharmacySection",
  "fashionSection",
  "hardwareSection",
  "wholesaleSection",
  "digitalSection",
  "electronicsSection",
  ...MANAGE_GROUPS.sales!,
  "btInstallments",
  "manageMore",
];

/**
 * The pages the tab lifts out of the frame that holds them (or out of the top level), by the section they make, in the
 * order of the section's pages. Only pages that a feature ties to one business type; the shared ones (serial numbers,
 * collections, price lists, memberships, stock) stay where they are. Each section is a frame of the menu that has no
 * entry in `nav.ts` (the role preview, the search and the back trail read that tree): `modules.ts` makes it.
 *
 * POS-107 (0C): the gym's, the auto parts', the laundry's and the catering's pages are frames of the menu that modules.ts splits into
 * sections (`SECTION_SPLITS`); what a type pulls out of another frame into one of its sections is `ManageType.pulls`.
 */
export const MANAGE_LIFTS: ReadonlyArray<{ key: string; pages: readonly string[] }> = [
  { key: "pharmacySection", pages: ["btGenerics", "btFridgeList"] },
  { key: "fashionSection", pages: ["btSizeCharts", "btDistributeBySize"] },
  { key: "hardwareSection", pages: ["btPieces"] },
  { key: "wholesaleSection", pages: ["btDealerNetwork", "btSupplierSchemes"] },
  { key: "digitalSection", pages: ["btDigitalGoods"] },
  { key: "manageMore", pages: ["queue", "giftCards"] },
];

/** The sections whose pages are the type's daily work: open before anyone has chosen when the type leads with them (set-up and the rest fold). */
const DAILY_SECTIONS: ReadonlySet<string> = new Set([
  "restaurantService",
  "hotelFrontOffice",
  "hotelBilling",
  "catering",
  "appointments",
  "clinic",
  "laundry",
  "btJobs",
  "autoPartsWork",
  "pharmacySection",
  "fashionSection",
  "hardwareSection",
  "wholesaleSection",
  "digitalSection",
  "electronicsSection",
  "btInstallments",
  "sales",
]);

/** The section keys a `lead` list names, groups opened out, each once. */
function expandedLead(lead: readonly string[]): string[] {
  const keys: string[] = [];
  for (const name of lead) {
    for (const key of MANAGE_GROUPS[name] ?? [name]) if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** The order of the tab's sections for a business type: its lead first, the rest as `MANAGE_ORDER` has them. */
export function manageSectionOrder(industry: string | undefined): string[] {
  const lead = expandedLead((manageTypeOf(industry) ?? NEUTRAL_MANAGE_TYPE).lead);
  return [...lead, ...MANAGE_ORDER.filter((key) => !lead.includes(key))];
}

/** The sections open before anyone has chosen: the sales and the type's daily ones (the lead's, set-up left out). */
export function manageOpenSections(industry: string | undefined): ReadonlySet<string> {
  const type = manageTypeOf(industry) ?? NEUTRAL_MANAGE_TYPE;
  return new Set(["sales", ...expandedLead(type.lead).filter((key) => DAILY_SECTIONS.has(key) && !type.folded?.includes(key))]);
}

/** The pages a type pulls out of the module that holds them into a section of its own (`ManageType.pulls`), by the section. */
export function managePulls(industry: string | undefined): Readonly<Record<string, readonly string[]>> {
  return manageTypeOf(industry)?.pulls ?? {};
}

/** The pages that open their section for a business type. */
export function manageLeadPages(industry: string | undefined): readonly string[] {
  return manageTypeOf(industry)?.leadPages ?? [];
}
