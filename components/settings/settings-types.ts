import type { SettingsSectionId } from "@/components/settings/settings-sections";

/**
 * Posmic D-846: the Settings menu for a business type whose work names things otherwise, as the hotel's main menu does
 * (lib/navigation/nav.ts `hotelLabel`). A hotel's registers are its front desk's and its outlets' (bar, restaurant) tills, so
 * Registers reads "Front desk & outlet tills" and Point of sale "Outlet till"; its tax report is the VAT and the service
 * charge; its invoice designs print the guest's bill; SMS goes through any provider, not Twilio alone. Only the menu: every
 * page still opens by its address, to the same keys. Every other type's menu is as before. (Posify has no customer display
 * section, so posmic's "hidden unless the restaurant is on" rule has nothing to hide here.)
 *
 * Posmic D-854: a restaurant sends no quotations unless it caters (an event's quotation is one), so Quotations leaves its menu
 * until catering is on; its bill designs print the guest's bill, and its texts go through any provider. (D-855's "Business
 * type" entry: Posify's Settings menu has none.)
 */
export interface SettingsType {
  /** A section's other words (a catalogue key), by its id. */
  labels: Partial<Record<SettingsSectionId, string>>;
  /** Sections left out of the menu while the menu part named beside them is hidden (a `NavFeature`, e.g. `bt:catering.events`). */
  hidden?: Partial<Record<SettingsSectionId, string>>;
}

export const SETTINGS_TYPES: Readonly<Record<string, SettingsType>> = {
  hotel: {
    labels: {
      tax: "nav.hotelVatServiceCharge",
      registers: "nav.hotelTills",
      pos: "nav.hotelOutletTill",
      invoices: "nav.hotelBillTemplates",
      sms: "nav.settingsSms",
    },
    // Hotel T5 (QA §6): self-order kiosks are a restaurant's; the section leaves a hotel's menu unless it has the restaurant.
    // Quotations, gift cards and loyalty leave a hotel's menu always (`notHotel` is hidden for every hotel shop): a quotation is
    // made of products and a hotel's rooms are not products (D-840), and the front desk takes neither a gift card nor points
    // (lib/hotel/money/hotel-money-postings.ts DESK_TENDERS). The hotel preset starts all three off.
    hidden: { kiosks: "bt:restaurant", quotations: "notHotel", giftCards: "notHotel", loyalty: "notHotel" },
  },
  // 2026-12-10: self-order kiosks are no pharmacy's (a prescription medicine is not ordered unseen): Kiosks leaves its menu while
  // Settings → POS "Kiosk" is off; the switch stays on that page.
  pharmacy: { labels: {}, hidden: { kiosks: "kiosk" } },
  // 2026-12-10: a self-order kiosk is a food counter's, not a clothes shop's (sizes are tried on, not ordered unseen): Kiosks
  // leaves a fashion shop's menu the same way while Settings → POS "Kiosk" is off.
  fashion: { labels: {}, hidden: { kiosks: "kiosk" } },
  // 2026-12-10: nor an electronics shop's (a phone is tried and its IMEI checked at the counter): Kiosks leaves its menu the same way.
  electronics: { labels: {}, hidden: { kiosks: "kiosk" } },
  electronics_installments: { labels: {}, hidden: { kiosks: "kiosk" } },
  // 2026-12-12: nor a hardware shop's (a pipe is cut to length and a bag weighed at the counter): Kiosks leaves its menu the same way.
  hardware: { labels: {}, hidden: { kiosks: "kiosk" } },
  // 2026-12-12: nor a wholesaler's (its trade customers order through a rep, a sales order or the B2B portal): the same way.
  wholesale: { labels: {}, hidden: { kiosks: "kiosk" } },
  // 2026-12-12: nor an auto parts shop's (a part is matched to the customer's vehicle at the counter): the same way.
  auto_parts: { labels: {}, hidden: { kiosks: "kiosk" } },
  // 2026-12-13: nor a general shop's (its customers pick goods off the shelf and pay at the counter): the same way.
  general_retail: { labels: {}, hidden: { kiosks: "kiosk" } },
  // 2026-12-13: nor a grocery's (loose goods are weighed and labelled at the counter): the same way.
  grocery: { labels: {}, hidden: { kiosks: "kiosk" } },
  // Clinic port D (posmic D-944): a clinic keeps no loyalty points, sells no gift cards and sends no quotations: the three leave its
  // menu (`notClinic` is hidden for every clinic; posmic's Customer display has no Posify section). Nor is a self-order kiosk a
  // clinic's (a patient is not ordered unseen; the queue's ticket kiosk is Queue settings'): Kiosks leaves its menu while Settings →
  // POS "Kiosk" is off, as for a pharmacy.
  clinic: { labels: {}, hidden: { loyalty: "notClinic", giftCards: "notClinic", quotations: "notClinic", kiosks: "kiosk" } },
  // Gym & Club fixes (E21): a gym quotes no member (Quotations leaves its menu), and its kiosks leave it while Settings → POS
  // "Kiosk" is off. Posify has no Customer display section; the queue's settings are a menu entry (nav.ts `queueSettings`).
  gym: { labels: {}, hidden: { quotations: "notGym", kiosks: "kiosk" } },
  restaurant: {
    labels: {
      invoices: "nav.restaurantBillTemplates",
      sms: "nav.settingsSms",
    },
    hidden: { quotations: "bt:catering.events" },
  },
};

/** The business type the Settings menu is drawn for, from the shell's hidden menu parts (`notHotel`, `notRestaurant`). */
export function settingsTypeOf(hiddenFeatures: readonly string[]): string | undefined {
  if (hiddenFeatures.includes("notHotel")) return "hotel";
  if (hiddenFeatures.includes("notRestaurant")) return "restaurant";
  if (hiddenFeatures.includes("notPharmacy")) return "pharmacy";
  if (hiddenFeatures.includes("notFashion")) return "fashion";
  if (hiddenFeatures.includes("notElectronics")) return "electronics";
  if (hiddenFeatures.includes("notHardware")) return "hardware";
  if (hiddenFeatures.includes("notWholesale")) return "wholesale";
  if (hiddenFeatures.includes("notAutoParts")) return "auto_parts";
  if (hiddenFeatures.includes("notClinic")) return "clinic";
  if (hiddenFeatures.includes("notGeneralRetail")) return "general_retail";
  if (hiddenFeatures.includes("notGrocery")) return "grocery";
  if (hiddenFeatures.includes("notGym")) return "gym";
  return undefined;
}

/** Whether the business type leaves the section out of its menu now (only the menu: the page still opens by its address). */
export function settingsSectionHiddenForType(id: SettingsSectionId, industry: string | undefined, hiddenFeatures: readonly string[]): boolean {
  const unless = typeOf(industry)?.hidden?.[id];
  return unless !== undefined && hiddenFeatures.includes(unless);
}

function typeOf(industry: string | undefined): SettingsType | null {
  return industry !== undefined && Object.hasOwn(SETTINGS_TYPES, industry) ? SETTINGS_TYPES[industry]! : null;
}

/** The catalogue key a business type names a section by, or `null` to keep its own. */
export function settingsLabelKeyForType(id: SettingsSectionId, industry: string | undefined): string | null {
  return typeOf(industry)?.labels[id] ?? null;
}
