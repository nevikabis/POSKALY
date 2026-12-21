import "server-only";

import { homePathOf } from "@/lib/access/home-page";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizeAccountingSettings } from "@/lib/settings/sections/accounting";
import { giftCardsSwitchedOn } from "@/lib/settings/sections/gift-cards";
import { quotationsSwitchedOn } from "@/lib/settings/sections/quotations";
import { hiddenHrFeatures, hiddenHrPages } from "@/lib/hr/hr-features";
import { hrSwitchedOn } from "@/lib/settings/sections/hr";
import { restaurantSwitchedOn } from "@/lib/settings/sections/restaurant";
import { couponsSwitchedOnIn, promotionsSwitchedOnIn } from "@/lib/settings/sections/marketing";
import type { NavFeature } from "@/lib/navigation/nav";
import { closedBusinessTypeNavFeatures } from "@/lib/business-type/nav";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { CATERING_ADDON_TYPES, DEFAULT_BUSINESS_TYPE, FOOD_SERVICE_TYPES, hasFeature } from "@/lib/business-type";

/**
 * The parts of the menu the business switched off, for the shell to leave
 * out of the sidebar and the ⌘K search (lib/navigation/nav.ts `feature`):
 * Settings → Accounting "Accountant tools in the menu", Settings → Gift
 * cards "Gift cards", Settings → Marketing "Coupons" and "Promotions", Settings → Quotations "Quotations", Settings → HR "HR",
 * and Settings → Restaurant "Restaurant". The reports hub leaves out a report of a part switched
 * off the same way (lib/reports/report-catalog.ts `feature`).
 */
export async function hiddenNavFeatures(): Promise<NavFeature[]> {
  const settings = await getSettingsLean();
  const hidden: NavFeature[] = [];
  if (!normalizeAccountingSettings((settings as { accounting?: unknown }).accounting).accountantTools) hidden.push("accountantTools");
  if (!giftCardsSwitchedOn((settings as { giftCards?: unknown }).giftCards)) hidden.push("giftCards");
  if (!quotationsSwitchedOn((settings as { quotations?: unknown }).quotations)) hidden.push("quotations");
  if (!hrSwitchedOn((settings as { hr?: unknown }).hr)) hidden.push("hr");
  if (!couponsSwitchedOnIn((settings as { marketing?: unknown }).marketing)) hidden.push("coupons");
  hidden.push(...hiddenHrPages((settings as { hr?: unknown }).hr));
  // HRM2 W3-A: each feature's own switch, for its reports (docs/HRM2_PLAN.md §4.21).
  hidden.push(...hiddenHrFeatures((settings as { hr?: unknown }).hr));
  if (!promotionsSwitchedOnIn((settings as { marketing?: unknown }).marketing)) hidden.push("promotions");
  // The restaurant is a restaurant-type shop's alone (restaurant, cafe, quick service, catering): its menu and Settings → Restaurant.
  const restaurantType = await hasFeature("restaurant");
  if (!restaurantType || !restaurantSwitchedOn((settings as { restaurant?: unknown }).restaurant)) hidden.push("restaurant");
  if (!restaurantType) hidden.push("bt:restaurant");
  hidden.push(...(await closedBusinessTypeNavFeatures()));
  if (!normalizeInventorySettings(settings.inventory).warrantyClaims && !hidden.includes("bt:warranty")) hidden.push("bt:warranty");
  if (hidden.includes("bt:serial") && !hidden.includes("bt:electronics.devices")) hidden.push("bt:electronics.devices");
  // BT port wave 5: a business type's own parts of the menu.
  for (const key of ["services", "clinic.records"]) if (!(await hasFeature(key))) hidden.push(`bt:${key}`);
  // Posmic D-819, D-840–D-847: a hotel shop's menu, Home and reports leave out another business's parts and read in its words.
  if (await hasFeature("hotel.pms")) hidden.push("notHotel");
  // Posmic D-852, D-854, D-856: a restaurant's menu leaves out sales orders and quotations, and its Settings menu reads its words.
  // 2026-12-10: a café's and a quick-service shop's too (FOOD_SERVICE_TYPES), not the restaurant type's alone.
  const type = settings.businessType ?? DEFAULT_BUSINESS_TYPE;
  if (FOOD_SERVICE_TYPES.includes(type)) hidden.push("notRestaurant");
  if (type === "pharmacy") hidden.push("notPharmacy");
  // Posmic D-938: a Salon & Spa's menu leaves out the pages it has no use for (nav.ts `notForSalon`).
  if (type === "salon_clinic") hidden.push("notSalon");
  // Clinic port D (posmic D-944): a clinic leaves out the salon's list and brands, price lists, the bulk price change, gift cards.
  if (type === "clinic") hidden.push("notClinic");
  if (type === "fashion") hidden.push("notFashion");
  if (type === "electronics" || type === "electronics_installments") hidden.push("notElectronics");
  if (type === "hardware") hidden.push("notHardware");
  if (type === "wholesale") hidden.push("notWholesale");
  // 2026-12-12: an auto parts shop's Settings menu leaves out its kiosks while they are off.
  if (type === "auto_parts") hidden.push("notAutoParts");
  // 2026-12-13: a general shop's menu leaves out B2B contract prices, and its Settings menu its kiosks while they are off.
  if (type === "general_retail") hidden.push("notGeneralRetail");
  // 2026-12-13: a grocery's the same.
  if (type === "grocery") hidden.push("notGrocery");
  // 2026-12-13: a café's and a quick-service shop's menus leave out the variant options (their modifier groups are those), and a
  // quick-service shop's its table bookings.
  if (type === "cafe") hidden.push("notCafe");
  if (type === "quick_service") hidden.push("notQuickService");
  // Gym & Club fixes (E21): a gym's menu leaves out other trades' pages (nav.ts `notForGym`) and its Settings menu Quotations.
  if (type === "gym") hidden.push("notGym");
  // Posmic D-854, D-855: Settings → Catering, while catering is on, or for a restaurant (its Owner's switch) while it is off.
  if (!(await hasFeature("catering.events")) && !CATERING_ADDON_TYPES.includes(type)) hidden.push("bt:cateringSettings");
  // Posmic D-847: the kiosk's report follows Settings → POS "Kiosk".
  if (!normalizePosSettings((settings as { pos?: unknown }).pos).kiosk.enabled) hidden.push("kiosk");
  return hidden;
}

/**
 * The signed-in account's home (lib/access/home-page.ts). Only a home taken
 * from the menu depends on what the business switched off, so only that reads
 * the settings.
 */
export async function homePathFor(user: Parameters<typeof homePathOf>[0]): Promise<string> {
  const home = homePathOf(user);
  return home === "/pos" || home === "/dashboard" ? home : homePathOf(user, await hiddenNavFeatures());
}

