/**
 * The dashboard's navigation, as data.
 *
 * Every entry carries the permission that shows it; the sidebar and the ⌘K
 * search render only what the signed-in user may open, from the permissions
 * of their role (`lib/access`). A page is still guarded by its own
 * `requirePermission`: the nav decides what is offered, never what is allowed.
 *
 * Append-only for later sessions (BRIEF §12): add a group or an entry here, a
 * `nav.<key>` label in every locale file, the lucide icon to the sidebar's
 * icon map if it is new. Keep hrefs in the app's own spelling, without the
 * locale prefix (`/products`): the Link wrapper prints what the browser needs.
 */

import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";
import type { HrFeature } from "@/lib/hr/hr-features";

/** A lucide icon name the sidebar's icon map knows. */
export type NavIcon = string;

/** Live counts an entry can carry as a badge (the header's drawers feed them). */
export type NavCountKey = "notifications";

/**
 * A part of the menu the business can switch off, whatever the permissions:
 * `accountantTools` is Settings → Accounting "Accountant tools in the menu",
 * `giftCards` is Settings → Gift cards "Gift cards" (2026-10-27), `coupons` is
 * Settings → Marketing "Coupons" (docs/CRM_PLAN.md D4), `quotations` is
 * Settings → Quotations "Quotations" (docs/QUOTATION_PLAN.md P15), `hr` is
 * Settings → HR "HR" (docs/HRM_PLAN.md D1); the four `hr*` pages each follow
 * their own HRM2 switch (docs/HRM2_PLAN.md §4.0, lib/hr/hr-features.ts);
 * `restaurant` is Settings → Restaurant "Restaurant" (docs/port-v1.1/PLAN.md A-30).
 * `hr:<feature>` is one HRM2 feature's own switch: no menu entry has one, the
 * HR reports of that feature do (lib/reports/report-catalog.ts `feature`).
 * Hiding an entry never guards its page.
 */
export type NavFeature =
  | "accountantTools"
  | "giftCards"
  | "coupons"
  | "quotations"
  | "hr"
  | "hrApprovals"
  | "hrPerformance"
  | "hrRecruitment"
  | "hrClaims"
  | `hr:${HrFeature}`
  | "promotions"
  // BT port wave 8: the restaurant's pages, for a restaurant, cafe or quick-service shop only (hasFeature("restaurant")).
  | "restaurant"
  // Posmic D-819, D-840–D-847: hidden for a hotel shop (`hasFeature("hotel.pms")`): an entry's or a widget's `feature: "notHotel"`
  // leaves a hotel's menu or Home, and its presence in `hidden` turns on the hotel's words (`hotelLabel`) and order (`hotelOrder`).
  | "notHotel"
  // Posmic D-852, D-854, D-856: present for a restaurant, café or quick-service shop (FOOD_SERVICE_TYPES): an entry's `notForRestaurant` leaves its menu, and
  // the Settings menu reads a restaurant's words (components/settings/settings-types.ts).
  | "notRestaurant"
  // Posmic D-938: present for a Salon & Spa shop: an entry's `notForSalon` leaves its menu.
  | "notSalon"
  // Clinic port D (posmic D-944): present for a clinic: an entry's `notForSalon` or `notForClinic` leaves its menu.
  | "notClinic"
  // 2026-12-10: present for a pharmacy shop: the Settings menu leaves out its kiosks while they are off (components/settings/settings-types.ts).
  | "notPharmacy"
  // 2026-12-10: present for a fashion shop: the Settings menu leaves out its kiosks while they are off (components/settings/settings-types.ts).
  | "notFashion"
  // 2026-12-10: present for an electronics shop: the Settings menu leaves out its kiosks while they are off (components/settings/settings-types.ts).
  | "notElectronics"
  // 2026-12-12: present for a hardware shop: the Settings menu leaves out its kiosks while they are off (components/settings/settings-types.ts).
  | "notHardware"
  // 2026-12-12: present for a wholesale shop: the Settings menu leaves out its kiosks while they are off (components/settings/settings-types.ts).
  | "notWholesale"
  // 2026-12-12: present for an auto parts shop: the Settings menu leaves out its kiosks while they are off (components/settings/settings-types.ts).
  | "notAutoParts"
  // 2026-12-13: present for a general retail shop: an entry's `notForGeneralRetail` leaves its menu, and the Settings menu leaves out
  // its kiosks while they are off (components/settings/settings-types.ts).
  | "notGeneralRetail"
  // 2026-12-13: present for a grocery: an entry's `notForGrocery` leaves its menu, and the Settings menu leaves out its kiosks while
  // they are off (components/settings/settings-types.ts).
  | "notGrocery"
  // 2026-12-13: present for a café, and for a quick-service shop: an entry's `notForCafe` or `notForQuickService` leaves its menu.
  | "notCafe"
  | "notQuickService"
  // Gym & Club fixes (E21): present for a gym or club: an entry's `notForGym` leaves its menu, and the Settings menu leaves out
  // Quotations (components/settings/settings-types.ts).
  | "notGym"
  // Posmic D-847: Settings → POS "Kiosk" (the kiosk orders report).
  | "kiosk"
  // BT port: a business-type feature (`hasFeature`, lib/business-type): `bt:services`, `bt:clinic.records`.
  | `bt:${string}`;

export interface NavEntry {
  /** Stable id: the `nav.<key>` label, the test id, the search index. */
  key: string;
  /** The app's spelling, no locale prefix. */
  href: string;
  icon: NavIcon;
  /**
   * Who sees it: a permission key (`sales.view`), a group wildcard
   * (`settings.*` = any permission of that group), or a list of either
   * (any of them). Absent: every signed-in user.
   */
  permission?: string | readonly string[];
  /** Children; a parent is shown when at least one child is. */
  items?: NavEntry[];
  countKey?: NavCountKey;
  /** Shown only while this part of the menu is on (it and its children). */
  feature?: NavFeature;
  /** Posmic D-840–D-844: left out of a hotel shop's menu (its page still opens by its address). */
  notForHotel?: boolean;
  /**
   * Posmic D-852, D-856: left out of a restaurant's menu (its page still opens by its address): it takes no sales orders, and a
   * catering event's quotation is made, sent and accepted from the event's page.
   */
  notForRestaurant?: boolean;
  /**
   * Posmic D-938: left out of a Salon & Spa's menu (its page still opens by its address): it gives no warranty, sends no
   * quotations, takes no sales orders, signs no contract prices, keeps no variant options, no fixed assets and no bank
   * reconciliation.
   */
  notForSalon?: boolean;
  /**
   * Clinic port D (posmic D-944): left out of a clinic's menu besides the salon's list (`notForSalon`): brands, price lists, the
   * bulk price change and gift cards. Its page still opens by its address.
   */
  notForClinic?: boolean;
  /** 2026-12-13: left out of a general retail shop's menu (its page still opens by its address): it signs no B2B contract prices. */
  notForGeneralRetail?: boolean;
  /** 2026-12-13: left out of a grocery's menu (its page still opens by its address): it signs no B2B contract prices. */
  notForGrocery?: boolean;
  /** 2026-12-13: left out of a café's menu (its page still opens by its address): its options are its modifier groups. */
  notForCafe?: boolean;
  /**
   * 2026-12-13: left out of a quick-service shop's menu (its page still opens by its address): its options are its modifier
   * groups, and it books no tables.
   */
  notForQuickService?: boolean;
  /**
   * Gym & Club fixes (E21): left out of a gym's menu (its page still opens by its address): job cards, the queue, quotations,
   * sales orders, brands, price changes and lists, variant options, stock transfers and counts, warranty claims and contract prices.
   */
  notForGym?: boolean;
  /** Gym & Club fixes (E22): shown in a gym's menu alone (`notGym` among the hidden parts): its members, its equipment's fixed assets. */
  onlyForGym?: boolean;
  /** Posmic D-840–D-846: the `nav.<hotelLabel>` words a hotel shop reads; the key (test ids, pins) is unchanged. */
  hotelLabel?: string;
  /** Posmic D-842: a hotel's order of the children: these keys first, in this order, the rest after. */
  hotelOrder?: readonly string[];
  /** Set by `visibleNavGroups`: the `nav.<labelKey>` words to show instead of `nav.<key>` (a hotel's). */
  labelKey?: string;
}

/** The `nav.*` key of an entry's words: a type's own (`labelKey`) or its key. */
export function navLabelKey(entry: Pick<NavEntry, "key" | "labelKey">): string {
  return `nav.${entry.labelKey ?? entry.key}`;
}

export interface NavGroup {
  /** The `nav.groups.<key>` label; "main" has none. */
  key: string;
  items: NavEntry[];
}

/**
 * The sidebar, top to bottom: the overview (with the reports), the day's
 * operations, the money, the people, the administration (staff, roles,
 * activity). Keep the groups few: a section label costs a row, so it is only
 * worth it over several menus.
 */
/**
 * Hotel → Channels (Channel managers, Channel reviews) and Hotel money → OTA payouts stay out of the menu while no real channel
 * manager's adapter ships: only the stand-in, which sends nothing (lib/hotel/channels/providers/registry.ts). A hotel could set a
 * connection up and reach no OTA. The pages still open by their address; turn this on with the first real adapter.
 */
export const HOTEL_CHANNELS_IN_MENU: boolean = false;

/** An auto parts shop's pages read with these (`app/[locale]/(app)/auto-parts/[section]/page.tsx`). */
const AUTO_PARTS_KEYS = ["products.view", "customers.view", "sales.view"] as const;

export const NAV_GROUPS: NavGroup[] = [
  {
    key: "main",
    items: [
      {
        key: "dashboard",
        href: "/dashboard",
        icon: "LayoutDashboard",
        permission: "dashboard.view",
      },
      {
        key: "hotel",
        href: "/hotel",
        icon: "BedDouble",
        permission: ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits", "hotel.housekeeping", "hotel.lost_found", "hotel.reports", "hotel.agents", "hotel.channels", "settings.tax"],
        feature: "bt:hotel.pms",
        items: [
          {
            key: "hotelFrontOffice", href: "/hotel/dashboard", icon: "CalendarRange",
            items: [
              { key: "hotelToday", href: "/hotel/dashboard", icon: "LayoutDashboard", permission: ["hotel.view", "hotel.reserve", "hotel.setup"] },
              { key: "hotelFrontDesk", href: "/hotel/front-desk", icon: "KeyRound", permission: ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"] },
              { key: "hotelRoomMap", href: "/hotel/room-map", icon: "MapPin", permission: ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"] }, // D-820
              { key: "hotelCalendar", href: "/hotel/calendar", icon: "CalendarRange", permission: ["hotel.view", "hotel.reserve", "hotel.setup"] },
              { key: "hotelReservations", href: "/hotel/reservations", icon: "ListChecks", permission: ["hotel.view", "hotel.reserve", "hotel.setup"] },
              { key: "hotelAvailability", href: "/hotel/availability", icon: "CalendarClock", permission: ["hotel.view", "hotel.reserve", "hotel.setup"] },
              { key: "hotelGuests", href: "/hotel/guests", icon: "Users", permission: ["hotel.view", "hotel.reserve", "hotel.setup"] },
            ],
          },
          {
            key: "hotelBilling", href: "/hotel/folios", icon: "ReceiptText",
            items: [
              { key: "hotelFolios", href: "/hotel/folios", icon: "ReceiptText", permission: ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"] },
              { key: "hotelAgents", href: "/hotel/agents", icon: "Briefcase", permission: ["hotel.agents", "hotel.view", "hotel.reserve", "hotel.setup"] },
            ],
          },
          {
            key: "hotelRoomSetup", href: "/hotel/rooms", icon: "LayoutGrid",
            items: [
              { key: "hotelRooms", href: "/hotel/rooms", icon: "LayoutGrid", permission: ["hotel.view", "hotel.reserve", "hotel.setup"] },
              { key: "hotelRates", href: "/hotel/rates", icon: "Percent", permission: ["hotel.view", "hotel.reserve", "hotel.setup"] },
              { key: "hotelOutOfOrder", href: "/hotel/out-of-order", icon: "Wrench", permission: ["hotel.view", "hotel.reserve", "hotel.setup"] },
              // Posmic D-842: the equipment's maintenance (Inventory's for every other shop), beside the rooms out of order.
              { key: "hotelRoomMaintenance", href: "/inventory/maintenance", icon: "ClipboardCheck", permission: ["inventory.view", "inventory.maintenance"], feature: "bt:maintenance" },
            ],
          },
          {
            key: "hotelHousekeepingSection", href: "/hotel/housekeeping", icon: "ClipboardCheck",
            items: [
              { key: "hotelHousekeeping", href: "/hotel/housekeeping", icon: "ClipboardCheck", permission: ["hotel.housekeeping", "hotel.view", "hotel.reserve", "hotel.setup"] },
              { key: "hotelLostFound", href: "/hotel/lost-found", icon: "Briefcase", permission: ["hotel.lost_found", "hotel.view", "hotel.reserve", "hotel.setup"] },
            ],
          },
          ...(HOTEL_CHANNELS_IN_MENU
            ? [
                {
                  key: "hotelChannelSection", href: "/hotel/channels", icon: "Globe",
                  items: [
                    { key: "hotelChannels", href: "/hotel/channels", icon: "Globe", permission: "hotel.channels" },
                    { key: "hotelChannelReviews", href: "/hotel/channels/reviews", icon: "ClipboardCheck", permission: "hotel.channels" },
                  ],
                } satisfies NavEntry,
              ]
            : []),
          {
            key: "hotelAdminSection", href: "/hotel/reports", icon: "BarChart3",
            items: [
              { key: "hotelReports", href: "/hotel/reports", icon: "BarChart3", permission: "hotel.reports" },
              { key: "hotelSettings", href: "/hotel/settings", icon: "Settings", permission: ["hotel.setup", "settings.tax"] },
            ],
          },
        ],
      },
      // Catering port (posmic BT C1–C4, D-805–D-808): the calendar, events, packages, the cooking, equipment, reports and
      // Settings → Catering; a catering shop's alone (`bt:catering.events`; the cooking and equipment by their own features).
      {
        key: "catering",
        href: "/catering",
        icon: "UtensilsCrossed",
        permission: ["catering.view", "catering.manage", "catering.production", "catering.logistics", "catering.reports"],
        feature: "bt:catering.events",
        items: [
          { key: "cateringCalendar", href: "/catering/calendar", icon: "CalendarRange", permission: ["catering.view", "catering.manage"] },
          { key: "cateringEvents", href: "/catering/events", icon: "ListChecks", permission: ["catering.view", "catering.manage"] },
          { key: "cateringPackages", href: "/catering/packages", icon: "Package", permission: ["catering.view", "catering.manage"] },
          { key: "cateringProduction", href: "/catering/production", icon: "ChefHat", permission: "catering.production", feature: "bt:catering.production" },
          { key: "cateringEquipment", href: "/catering/equipment", icon: "Truck", permission: "catering.logistics", feature: "bt:catering.logistics" },
          { key: "cateringReports", href: "/catering/reports", icon: "BarChart3", permission: "catering.reports" },
          { key: "cateringSettings", href: "/catering/settings", icon: "Settings", permission: "catering.manage" },
        ],
      },
      // T1: the till.
      {
        key: "pos",
        href: "/pos",
        icon: "ScanBarcode",
        permission: "pos.access",
      },
      // R1: the reports hub (each report keeps its own key inside). It spans
      // every area, so it sits with the overview rather than under one group.
      {
        key: "reports",
        href: "/reports",
        icon: "BarChart3",
        // loyalty.manage: the loyalty points reports alone (G12, 2026-10-19).
        // reports.hr: the HR reports (docs/HRM_PLAN.md §4.16).
        permission: ["reports.sales", "reports.inventory", "reports.purchasing", "reports.finance", "reports.tax", "reports.staff", "reports.hr", "loyalty.manage", "hotel.reports", "catering.reports"],
      },
    ],
  },
  {
    // The day's work: selling, the catalogue, stock and buying, in one group,
    // so no section label repeats the name of the only menu under it.
    key: "operations",
    items: [
      // T1: what was sold.
      {
        key: "sales",
        href: "/sales",
        icon: "Receipt",
        permission: "sales.view",
        items: [
          { key: "allSales", href: "/sales", icon: "Receipt", permission: "sales.view" },
          // docs/QUOTATION_PLAN.md §4.7: price offers before a sale, hidden while switched off.
          { key: "quotations", href: "/sales/quotations", icon: "ScrollText", permission: "quotations.view", feature: "quotations", notForRestaurant: true, notForSalon: true, notForGym: true },
          { key: "returns", href: "/sales/returns", icon: "Undo2", permission: "sales.view" },
          { key: "registerSessions", href: "/sales/register-sessions", icon: "Vault", permission: "sales.view" },
          { key: "tillReports", href: "/sales/reports", icon: "BarChart3", permission: ["reports.sales", "reports.sales_own"] },
          // BT port wave 2: sales orders and the hardware sales screens, each while its switch is on.
          { key: "btSalesOrders", href: "/sales/orders", icon: "ClipboardList", permission: "sales_orders.view", feature: "bt:orders", notForRestaurant: true, notForSalon: true, notForGym: true },
          { key: "btTradeTypes", href: "/sales/trade-types", icon: "Users", permission: "sales.view", feature: "bt:tradetype" },
          { key: "btCharges", href: "/sales/charges", icon: "ReceiptText", permission: "sales.view", feature: "bt:charges" },
          { key: "btProjects", href: "/sales/projects", icon: "Briefcase", permission: "sales.view", feature: "bt:project" },
          { key: "btVehicles", href: "/sales/vehicles", icon: "Truck", permission: "sales.view", feature: "bt:vehicle" },
          { key: "btWeighSlips", href: "/sales/weigh-slips", icon: "Scale", permission: "sales.view", feature: "bt:weights" },
          // BT port wave 3: customer minimum orders, the credit hold and credit and debit notes, each while its switch is on.
          { key: "btCustomerMoq", href: "/sales/moq", icon: "ClipboardList", permission: "sales.view", feature: "bt:moq" },
          { key: "btCreditHold", href: "/sales/credit-hold", icon: "TriangleAlert", permission: "customers.manage_credit", feature: "bt:credit" },
          { key: "btCreditNotes", href: "/sales/credit-notes", icon: "ReceiptText", permission: "customers.manage_credit", feature: "bt:notes" },
        ],
      },
      // Restaurant (docs/port-v1.1/ui-spec.md §8): a restaurant's day is its tables and its kitchen, so it follows Sales.
      // Gone while Settings → Restaurant is off. The parent only expands (its href is the prefix of its pages, never
      // a page: a cook without `restaurant.manage` would land on a refusal); each page has its own key.
      {
        key: "restaurant",
        href: "/restaurant",
        icon: "Utensils",
        feature: "restaurant",
        items: [
          { key: "restaurantTables", href: "/restaurant/tables", icon: "LayoutGrid", permission: "restaurant.tables" },
          { key: "floorPlan", href: "/restaurant/floors", icon: "Map", permission: "restaurant.manage" },
          { key: "modifierGroups", href: "/restaurant/modifiers", icon: "ListPlus", permission: "restaurant.manage" },
          { key: "kitchenStations", href: "/restaurant/stations", icon: "ChefHat", permission: "restaurant.manage" },
          { key: "kitchenDisplay", href: "/restaurant/kitchen", icon: "Monitor", permission: "restaurant.kitchen" },
          // Menu availability: the items sold out today (the kitchen's or a manager's).
          { key: "menuAvailability", href: "/restaurant/menu", icon: "ListChecks", permission: ["restaurant.manage", "restaurant.kitchen"] },
          // --- rst-t3 --- Tips report: each person's tips earned, paid out and owed.
          { key: "tipsReport", href: "/restaurant/tips", icon: "HandCoins", permission: ["restaurant.manage", "reports.sales"] },
          // --- rst-t4 --- (posmic CG-35): the branch's delivery orders (the floor) and a rider's own.
          { key: "restaurantDeliveries", href: "/restaurant/deliveries", icon: "Truck", permission: "restaurant.tables" },
          { key: "myDeliveries", href: "/restaurant/my-deliveries", icon: "Truck", permission: "restaurant.deliver" },
          // --- rst-t5 ---
          // 2026-12-13: not a quick-service shop's (it starts with no tables, and takeaway books none).
          { key: "restaurantReservations", href: "/restaurant/reservations", icon: "CalendarClock", permission: "restaurant.tables", notForQuickService: true },
          // --- end rst-t5 ---
          // --- rst-t6 --- the tables' QR codes and the QR card, to print.
          { key: "restaurantQrCodes", href: "/restaurant/qr-codes", icon: "QrCode", permission: "restaurant.manage" },
        ],
      },
      // M1: the catalogue.
      {
        key: "products",
        href: "/products",
        icon: "Package",
        permission: "products.view",
        // Posmic D-840: a hotel's tab is "Items & extras", its items and categories alone.
        hotelLabel: "hotelItems",
        items: [
          { key: "allProducts", href: "/products", icon: "Package", permission: "products.view", hotelLabel: "hotelAllItems" },
          { key: "categories", href: "/products/categories", icon: "ListTree", permission: "products.view" },
          { key: "brands", href: "/products/brands", icon: "Tags", permission: "products.view", notForHotel: true, notForRestaurant: true, notForClinic: true, notForGym: true },
          { key: "units", href: "/products/units", icon: "Scale", permission: "products.view", notForHotel: true },
          // 2026-12-13: nor a café's or a quick-service shop's: a drink's size or a burger's extras are modifier groups (Restaurant → Modifiers).
          { key: "optionTemplates", href: "/products/options", icon: "Layers", permission: "products.view", notForHotel: true, notForSalon: true, notForCafe: true, notForQuickService: true, notForGym: true },
          // BT port wave 1: each only for its business type, or while its shared switch is on.
          { key: "btGenerics", href: "/products/generics", icon: "ListChecks", permission: "products.view", feature: "bt:pharmacy.medicines" },
          { key: "btFridgeList", href: "/products/fridge-list", icon: "ClipboardList", permission: ["products.view", "inventory.view"], feature: "bt:pharmacy.medicines" },
          { key: "btSizeCharts", href: "/products/size-charts", icon: "Scale", permission: "products.view", feature: "bt:fashion.sizing" },
          { key: "btCollections", href: "/products/collections", icon: "Star", permission: "products.view", feature: "bt:collection", notForHotel: true },
          { key: "btSpecifications", href: "/products/specifications", icon: "Layers", permission: "products.view", feature: "bt:spec", notForHotel: true },
          // BT port wave 2: price lists, the bulk price change and the auto parts catalogue.
          { key: "btPriceLists", href: "/products/price-lists", icon: "Tags", permission: "price_lists.view", feature: "bt:pricelists", notForHotel: true, notForClinic: true, notForGym: true },
          { key: "btBulkPrices", href: "/products/bulk-prices", icon: "Percent", permission: "products.edit", feature: "bt:prices", notForHotel: true, notForClinic: true, notForGym: true },
          // BT port wave 4: device models (the shared switch "model").
          { key: "btModels", href: "/products/models", icon: "Layers", permission: "products.view", feature: "bt:model", notForHotel: true },
          // BT port wave 3: digital goods (the shared switch "Digital goods").
          { key: "btDigitalGoods", href: "/products/digital", icon: "Package", permission: ["digital.manage", "digital.fulfil", "digital.approve", "digital.claims"], feature: "bt:digital", notForHotel: true },
        ],
      },
      // I1: stock.
      {
        key: "inventory",
        href: "/inventory",
        icon: "Warehouse",
        permission: "inventory.view",
        // Posmic D-842: a hotel's store pages first, in this order; the pages it turns on (RFID, overstock, requisitions) after.
        hotelOrder: ["stock", "adjustments", "transfers", "stockCounts", "movements", "lowStock", "btTags", "openingStock"],
        items: [
          { key: "stock", href: "/inventory", icon: "Warehouse", permission: "inventory.view" },
          { key: "adjustments", href: "/inventory/adjustments", icon: "SlidersHorizontal", permission: "inventory.view" },
          { key: "transfers", href: "/inventory/transfers", icon: "ArrowLeftRight", permission: "inventory.view", hotelLabel: "hotelStoreTransfers", notForGym: true },
          // BT T2 Fashion (D-766): a style sent out to the branches by size, split by the branches' ratio (a fashion shop's alone).
          { key: "btDistributeBySize", href: "/inventory/distribute", icon: "GitFork", permission: "inventory.transfer", feature: "bt:fashion.sizing" },
          { key: "stockCounts", href: "/inventory/counts", icon: "ClipboardList", permission: "inventory.view", notForGym: true },
          { key: "movements", href: "/inventory/movements", icon: "History", permission: "inventory.view" },
          { key: "lowStock", href: "/inventory/low-stock", icon: "TriangleAlert", permission: "inventory.view" },
          { key: "openingStock", href: "/inventory/opening", icon: "FileBox", permission: "inventory.adjust" },
          { key: "btRfid", href: "/inventory/rfid", icon: "ScanBarcode", permission: "inventory.view", feature: "bt:rfid" },
          // BT port wave 2: cut pieces and the stock over its maximum.
          { key: "btPieces", href: "/inventory/pieces", icon: "Layers", permission: "inventory.view", feature: "bt:hardware.cut_pieces" },
          { key: "btOverstock", href: "/inventory/overstock", icon: "TriangleAlert", permission: "inventory.view", feature: "bt:max" },
          // BT port wave 4: warranty claims (the shared switch "warranty").
          { key: "btWarrantyClaims", href: "/inventory/warranty", icon: "ShieldCheck", permission: "inventory.warranty", feature: "bt:warranty", notForHotel: true, notForSalon: true, notForGym: true },
          // BT port wave 4: an electronics shop's unit lookup (activation, used grade, warranty card).
          { key: "btSerialLookup", href: "/inventory/serials/lookup", icon: "ScanBarcode", permission: "inventory.view", feature: "bt:electronics.devices" },
          // BT port wave 3: purchase requisitions (the shared switch "Purchase requisitions").
          { key: "btRequisitions", href: "/inventory/requisitions", icon: "ClipboardList", permission: "inventory.view", feature: "bt:requisition" },
          // BT port wave 6: tags (member cards, garment tags) and the equipment's maintenance (shared switches).
          { key: "btTags", href: "/inventory/tags", icon: "Tags", permission: ["inventory.view", "inventory.tags"], feature: "bt:tags", hotelLabel: "hotelRoomKeys" },
          { key: "btAssetMaintenance", href: "/inventory/maintenance", icon: "ClipboardCheck", permission: ["inventory.view", "inventory.maintenance"], feature: "bt:maintenance", notForHotel: true },
        ],
      },
      // P1: buying from suppliers.
      {
        key: "purchases",
        href: "/purchases/orders",
        icon: "ShoppingCart",
        permission: "purchasing.view",
        items: [
          { key: "purchaseOrders", href: "/purchases/orders", icon: "ShoppingCart", permission: "purchasing.view" },
          { key: "goodsReceived", href: "/purchases/receipts", icon: "Boxes", permission: "purchasing.view" },
          { key: "supplierBills", href: "/purchases/bills", icon: "FileText", permission: "purchasing.view" },
          { key: "supplierPayments", href: "/purchases/payments", icon: "HandCoins", permission: "purchasing.view" },
          { key: "purchaseReturns", href: "/purchases/returns", icon: "Undo2", permission: "purchasing.view" },
          // BT port wave 3: a wholesaler's supplier schemes.
          { key: "btSupplierSchemes", href: "/purchases/schemes", icon: "Gift", permission: "purchasing.view", feature: "bt:wholesale.schemes" },
        ],
      },
      // L1: the gift cards sold at the till. Last, not under Products: a role
      // may manage gift cards without seeing the catalogue. Gone while gift cards are switched off.
      { key: "giftCards", href: "/gift-cards", icon: "Gift", permission: "gift_cards.manage", feature: "giftCards", notForClinic: true },
      // BT port wave 5: appointments and the walk-in queue (the services types), and a clinic's visits, lab and doctors' shares.
      {
        key: "appointments",
        href: "/appointments",
        icon: "CalendarDays",
        permission: ["appointments.view", "appointments.settings", "queue.operate", "queue.manage"],
        items: [
          { key: "appointmentCalendar", feature: "bt:appointments.booking", href: "/appointments", icon: "CalendarDays", permission: "appointments.view" },
          { key: "appointmentList", feature: "bt:appointments.booking", href: "/appointments/list", icon: "ListChecks", permission: "appointments.view" },
          { key: "appointmentStaff", feature: "bt:appointments.booking", href: "/appointments/staff", icon: "Users", permission: "appointments.settings" },
          { key: "appointmentResources", feature: "bt:appointments.booking", href: "/appointments/resources", icon: "Building2", permission: "appointments.settings" },
          { key: "appointmentReports", feature: "bt:appointments.booking", href: "/appointments/reports", icon: "BarChart3", permission: "appointments.manage" },
          { key: "appointmentPolicies", feature: "bt:appointments.booking", href: "/appointments/settings", icon: "SlidersHorizontal", permission: "appointments.settings" },
          { key: "queue", feature: "bt:queue.tickets", href: "/queue", icon: "ListTodo", permission: "queue.operate", notForGym: true },
          { key: "queueSettings", feature: "bt:queue.tickets", href: "/settings/queue", icon: "Monitor", permission: "queue.manage", notForGym: true },
        ],
      },
      {
        key: "clinic",
        href: "/clinic/visits",
        icon: "ClipboardList",
        permission: ["clinic.view_records", "clinic.lab_results", "clinic.order_tests", "clinic.settlements"],
        feature: "bt:clinic.records",
        items: [
          { key: "clinicVisits", href: "/clinic/visits", icon: "ClipboardList", permission: "clinic.view_records" },
          { key: "clinicLab", href: "/clinic/lab", icon: "ClipboardCheck", permission: ["clinic.lab_results", "clinic.order_tests"] },
          { key: "clinicSettlements", href: "/clinic/settlements", icon: "HandCoins", permission: "clinic.settlements" },
          // Clinic port fixes (posmic CLN-D/E): the clinic preset's "Sales by doctor this month" view: Posify seeds no saved report views,
          // so the Clinic section opens the report itself (sales-by-provider: the doctor of each consultation and ordered test).
          { key: "clinicSalesByDoctor", href: "/reports/sales?report=sales-by-provider&period=this_month", icon: "BarChart3", permission: "reports.staff" },
        ],
      },
      // BT port wave 6: a laundry's garments, department queues, wash batches, machines, deliveries, packages, complaints,
      // reports and settings, on the job cards (the laundry type's own features).
      {
        key: "btLaundry",
        href: "/laundry/garments",
        icon: "Layers",
        permission: ["jobs.view", "laundry.rider"],
        feature: "bt:laundry.garments",
        items: [
          { key: "laundryGarments", href: "/laundry/garments", icon: "Tag", permission: "jobs.view" },
          { key: "laundryQueues", href: "/laundry/queues", icon: "ListChecks", permission: "jobs.view" },
          { key: "laundryBatches", href: "/laundry/batches", icon: "Layers", permission: "jobs.view", feature: "bt:laundry.batches" },
          { key: "laundryMachines", href: "/laundry/machines", icon: "Settings", permission: "jobs.view", feature: "bt:laundry.batches" },
          { key: "laundryDeliveries", href: "/laundry/deliveries", icon: "Truck", permission: ["jobs.view", "laundry.rider"] },
          { key: "laundryPackages", href: "/laundry/packages", icon: "Package", permission: "jobs.view" },
          { key: "laundryComplaints", href: "/laundry/complaints", icon: "TriangleAlert", permission: "jobs.view" },
          { key: "laundryReports", href: "/laundry/reports", icon: "BarChart3", permission: "jobs.manage" },
          { key: "laundrySettings", href: "/laundry/settings", icon: "SlidersHorizontal", permission: "jobs.manage" },
        ],
      },
      // BT port wave 4: repair job cards (the shared switch "jobs", Settings → POS).
      {
        key: "btJobs",
        href: "/jobs",
        icon: "ClipboardCheck",
        permission: ["jobs.view", "jobs.manage"],
        feature: "bt:jobs",
        notForGym: true,
        items: [
          { key: "btJobsBoard", href: "/jobs", icon: "ClipboardCheck", permission: "jobs.view" },
          { key: "btJobsNew", href: "/jobs/new", icon: "ListPlus", permission: "jobs.create" },
          { key: "btJobsReports", href: "/jobs/reports", icon: "BarChart3", permission: "jobs.manage" },
          { key: "btJobsSettings", href: "/jobs/settings", icon: "SlidersHorizontal", permission: "jobs.manage" },
        ],
      },
      // BT port wave 4: installment selling (electronics_installments only).
      {
        key: "btInstallments",
        href: "/installments",
        icon: "CalendarCheck",
        permission: "installments.view",
        feature: "bt:installments",
        items: [
          { key: "btInstallmentContracts", href: "/installments", icon: "FileText", permission: "installments.view" },
          { key: "btInstallmentApplications", href: "/installments/applications", icon: "ClipboardList", permission: "installments.view" },
          { key: "btInstallmentCollections", href: "/installments/collections", icon: "HandCoins", permission: "installments.view" },
          { key: "btInstallmentPlans", href: "/installments/plans", icon: "ListChecks", permission: "installments.view" },
          { key: "btInstallmentSettings", href: "/installments/settings", icon: "SlidersHorizontal", permission: "installments.approve" },
        ],
      },
      // Posmic POS-107 (0C): an auto parts shop's pages, one entry each (they were tabs of one page). Find a part (part numbers)
      // first: `autoParts` is the page the type opens on. Each asks the keys its tab asked; core deposits and fleets by their own feature.
      {
        key: "autoPartsShop",
        href: "/auto-parts",
        icon: "Car",
        permission: [...AUTO_PARTS_KEYS],
        feature: "bt:autoparts.vehicles",
        items: [
          { key: "autoParts", href: "/auto-parts/numbers", icon: "ScanBarcode", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.vehicles" },
          { key: "autoPartsVehicles", href: "/auto-parts/vehicles", icon: "Car", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.vehicles" },
          { key: "autoPartsCustomers", href: "/auto-parts/customers", icon: "Contact", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.vehicles" },
          { key: "autoPartsFleets", href: "/auto-parts/fleets", icon: "Truck", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.fleets" },
          { key: "autoPartsCores", href: "/auto-parts/cores", icon: "Boxes", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.cores" },
          { key: "autoPartsWrongFit", href: "/auto-parts/wrong-fit", icon: "TriangleAlert", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.vehicles" },
          { key: "autoPartsDiagrams", href: "/auto-parts/diagrams", icon: "ListTree", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.vehicles" },
          { key: "autoPartsLabels", href: "/auto-parts/labels", icon: "Tags", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.vehicles" },
          { key: "autoPartsSettings", href: "/auto-parts/settings", icon: "Settings", permission: [...AUTO_PARTS_KEYS], feature: "bt:autoparts.vehicles" },
        ],
      },
    ],
  },
  {
    // The money: the books, the statements, and money in and out.
    key: "finance",
    items: [
      // G1: the books. The accountant's pages: Settings → Accounting can take them out of the menu.
      // In the order of a month's close (2026-10-26): record, read, value the assets, check, close.
      {
        key: "accounting",
        href: "/accounting/journals",
        icon: "Landmark",
        permission: "accounting.view",
        feature: "accountantTools",
        items: [
          { key: "journals", href: "/accounting/journals", icon: "BookOpen", permission: "accounting.view" },
          { key: "chartOfAccounts", href: "/accounting/accounts", icon: "ListTree", permission: "accounting.view" },
          { key: "generalLedger", href: "/accounting/ledger", icon: "BookText", permission: "accounting.view" },
          { key: "trialBalance", href: "/accounting/trial-balance", icon: "Scale", permission: "accounting.view" },
          // 2026-10-19: assets that lose value.
          // Gym & Club fixes (E22): a gym finds it under Money in and out instead (its equipment's page links to it).
          { key: "fixedAssets", href: "/accounting/fixed-assets", icon: "Building2", permission: "accounting.view", notForSalon: true, notForGym: true },
          // G3: the books check (journals against documents).
          { key: "booksCheck", href: "/accounting/reliability", icon: "ShieldCheck", permission: "accounting.view" },
          { key: "fiscalPeriods", href: "/accounting/periods", icon: "CalendarCheck", permission: "accounting.view" },
        ],
      },
      // G3: the statements, also for people given the finance or tax reports.
      {
        key: "statements",
        href: "/accounting/statements",
        icon: "BarChart3",
        permission: ["accounting.view", "reports.finance", "reports.tax"],
        items: [
          { key: "profitAndLoss", href: "/accounting/statements/profit-and-loss", icon: "FileText", permission: ["accounting.view", "reports.finance"] },
          { key: "balanceSheet", href: "/accounting/statements/balance-sheet", icon: "Scale", permission: ["accounting.view", "reports.finance"] },
          // 2026-10-19: where the period's cash came from and went.
          { key: "cashFlow", href: "/accounting/statements/cash-flow", icon: "ArrowLeftRight", permission: ["accounting.view", "reports.finance"] },
          // 2026-10-26: the owner's stake from the period's start to its end (IAS 1's fourth statement).
          { key: "changesInEquity", href: "/accounting/statements/changes-in-equity", icon: "PiggyBank", permission: ["accounting.view", "reports.finance"] },
          { key: "cashBook", href: "/accounting/statements/cash-book", icon: "Vault", permission: ["accounting.view", "reports.finance"] },
          { key: "expensesByCategory", href: "/accounting/statements/expenses", icon: "Receipt", permission: ["accounting.view", "reports.finance"] },
          { key: "taxReport", href: "/accounting/statements/tax", icon: "Percent", permission: ["accounting.view", "reports.tax"], hotelLabel: "hotelVatServiceCharge" },
        ],
      },
      // G2: money in and out that is not a sale or a bill, and who owes what.
      {
        key: "moneyInOut",
        href: "/accounting/receipts",
        icon: "CreditCard",
        permission: ["sales.receipt", "accounting.view", "accounting.expenses", "accounting.transfers", "purchasing.pay"],
        items: [
          { key: "customerReceipts", href: "/accounting/receipts", icon: "HandCoins", permission: ["sales.receipt", "accounting.view"], hotelLabel: "hotelCompanyPayments" },
          { key: "expenses", href: "/accounting/expenses", icon: "Receipt", permission: ["accounting.expenses", "accounting.view"] },
          { key: "cashBank", href: "/accounting/cash-bank", icon: "Vault", permission: ["accounting.view", "accounting.transfers"] },
          // 2026-10-19: the bank statement ticked against the bank account. Beside the accounts since
          // 2026-10-26, as Xero, QuickBooks and Zoho keep it, so it stays when the accountant tools are off.
          { key: "bankReconciliation", href: "/accounting/bank-reconciliation", icon: "ListChecks", permission: "accounting.view", notForSalon: true },
          // Money review gap 16: the owner's money put in and taken out, and loans received and repaid.
          { key: "ownerLoans", href: "/accounting/owner-loans", icon: "Landmark", permission: "accounting.view" },
          // Gym & Club fixes (E22): a gym's equipment are its fixed assets: shown here whatever the accountant tools switch says.
          { key: "gymFixedAssets", href: "/accounting/fixed-assets", icon: "Building2", permission: "accounting.view", feature: "bt:gym.members", onlyForGym: true },
          { key: "receivables", href: "/accounting/receivables", icon: "Contact", permission: [...STATEMENT_PERMISSIONS.receivablesAging], hotelLabel: "hotelCompanyDues" },
          { key: "payables", href: "/accounting/payables", icon: "Truck", permission: ["accounting.view", "purchasing.pay"], hotelLabel: "hotelSupplierDues" },
        ],
      },
      // Posmic D-844: a hotel's money, after money in and out (a hotel's alone): each page a report of the catalogue at its own
      // address under /accounting/hotel (components/accounting/hotel/hotel-money-report.tsx), and what each OTA owes and paid.
      {
        key: "hotelMoney",
        href: "/accounting/hotel/guest-ledger",
        icon: "BedDouble",
        permission: ["hotel.reports", "hotel.channels"],
        feature: "bt:hotel.pms",
        items: [
          { key: "hotelGuestLedger", href: "/accounting/hotel/guest-ledger", icon: "BookOpen", permission: "hotel.reports" },
          { key: "hotelDeskTakings", href: "/accounting/hotel/takings", icon: "HandCoins", permission: "hotel.reports" },
          { key: "hotelRevenue", href: "/accounting/hotel/revenue", icon: "BarChart3", permission: "hotel.reports" },
          { key: "hotelServiceCharge", href: "/accounting/hotel/service-charge", icon: "Percent", permission: "hotel.reports" },
          { key: "hotelAgentDues", href: "/accounting/hotel/agent-commissions", icon: "Briefcase", permission: "hotel.reports" },
          { key: "hotelBillsCheck", href: "/accounting/hotel/bills-check", icon: "ListChecks", permission: "hotel.reports" },
          ...(HOTEL_CHANNELS_IN_MENU
            ? [{ key: "hotelChannelReconciliation", href: "/hotel/channels/reconciliation", icon: "Scale", permission: "hotel.channels", hotelLabel: "hotelOtaPayouts" } satisfies NavEntry]
            : []),
        ],
      },
    ],
  },
  {
    // M3: the people the business sells to and buys from.
    key: "people",
    items: [
      {
        key: "customers",
        href: "/customers",
        icon: "Contact",
        permission: "customers.view",
        items: [
          { key: "allCustomers", href: "/customers", icon: "Contact", permission: "customers.view" },
          { key: "customerGroups", href: "/customers/groups", icon: "Users", permission: "customers.view" },
          // CRM (D1, Phase 4A): lists of customers by rules, beside the groups set by hand.
          { key: "customerSegments", href: "/customers/segments", icon: "Filter", permission: "marketing.view" },
          // CRM 2 (P48): the follow-up tasks with customers, one's own and (customers.edit) everyone's.
          { key: "customerFollowUps", href: "/customers/follow-ups", icon: "ListTodo", permission: "customers.view" },
          // BT port wave 3: B2B contract prices (posmic's Customers → Contracts, every type) and a wholesaler's dealer network.
          // Restaurant QA (2026-12-09): B2B contract prices are a wholesaler's, not a restaurant's.
          // Hotel T5 (QA §6): nor a hotel's (its companies and agents have their own rates and dues).
          // 2026-12-13: nor a general shop's or a grocery's (they sell over the counter at their own prices).
          { key: "btCustomerContracts", href: "/customers/contracts", icon: "ScrollText", permission: "customers.view", notForRestaurant: true, notForHotel: true, notForSalon: true, notForGeneralRetail: true, notForGrocery: true, notForGym: true },
          { key: "btDealerNetwork", href: "/customers/network", icon: "Users", permission: "customers.view", feature: "bt:wholesale.network" },
          // BT port wave 6: memberships and packages (shared switch), a gym's members and club, and its gate and attendance.
          { key: "btMemberships", href: "/customers/memberships", icon: "Award", permission: "memberships.view", feature: "bt:memberships" },
          // Gym & Club fixes (E22): the gym's members page, by its own name.
          { key: "gymMembers", href: "/gym/members", icon: "Users", permission: ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee"], feature: "bt:gym.members", onlyForGym: true },
          { key: "btGym", href: "/gym", icon: "IdCard", permission: ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee"], feature: "bt:gym.members" },
          { key: "btGymAccess", href: "/gym/access", icon: "ScanBarcode", permission: ["gym.view", "gym.gate", "gym.override", "gym.lockers", "gym.facilities"], feature: "bt:gym.access" },
        ],
      },
      // CRM (D1): messages and offers to customers, beside them (marketing.view; a cashier has none).
      {
        key: "marketing",
        href: "/marketing/campaigns",
        icon: "Megaphone",
        permission: "marketing.view",
        items: [
          { key: "marketingCampaigns", href: "/marketing/campaigns", icon: "Send", permission: "marketing.view" },
          { key: "marketingTemplates", href: "/marketing/templates", icon: "MessageSquareText", permission: "marketing.view" },
          { key: "marketingCoupons", href: "/marketing/coupons", icon: "TicketPercent", permission: "marketing.coupons", feature: "coupons" },
          // CRM 2 (P42): automatic offers, while Settings → Marketing "Promotions" is on.
          { key: "marketingPromotions", href: "/marketing/promotions", icon: "BadgePercent", permission: "marketing.promotions", feature: "promotions" },
        ],
      },
      {
        key: "suppliers",
        href: "/suppliers",
        icon: "Truck",
        permission: "suppliers.view",
      },
      // HRM (P1, §4.0): the people who work here, beside the ones the business sells to and buys from.
      // Only while Settings → HR is on. Team, Roles and the Activity log stay under Administration.
      {
        key: "hr",
        href: "/hr/employees",
        icon: "Briefcase",
        permission: "hr.view",
        feature: "hr",
        items: [
          { key: "hrEmployees", href: "/hr/employees", icon: "IdCard", permission: "hr.view" },
          { key: "hrAttendance", href: "/hr/attendance", icon: "Clock", permission: "hr.view" },
          { key: "hrRoster", href: "/hr/roster", icon: "CalendarDays", permission: "hr.view" },
          { key: "hrLeave", href: "/hr/leave", icon: "CalendarOff", permission: "hr.view" },
          { key: "hrPayroll", href: "/hr/payroll", icon: "Banknote", permission: "hr.view_pay" },
          // HRM2 (docs/HRM2_PLAN.md §4.0): each only while its feature is switched on in Settings → HR.
          // hr.view is enough to open them: a team's manager of record decides there (Q5).
          { key: "hrApprovals", href: "/hr/approvals", icon: "ClipboardCheck", permission: "hr.view", feature: "hrApprovals" },
          { key: "hrPerformance", href: "/hr/performance", icon: "Award", permission: "hr.view", feature: "hrPerformance" },
          { key: "hrRecruitment", href: "/hr/recruitment", icon: "UserPlus", permission: "hr.manage_recruitment", feature: "hrRecruitment" },
          { key: "hrClaims", href: "/hr/claims", icon: "ReceiptText", permission: "hr.view", feature: "hrClaims" },
        ],
      },
    ],
  },
  {
    key: "team",
    items: [
      {
        key: "team",
        href: "/staff",
        icon: "Users",
        // Roles review 19: seeing the team is its own key.
        permission: "staff.view",
      },
      // M2: the role matrix.
      {
        key: "roles",
        href: "/staff/roles",
        icon: "ShieldCheck",
        permission: "staff.manage_roles",
      },
      // N1: who did what, with the changes and links to the documents.
      {
        key: "activityLog",
        href: "/staff/activity",
        icon: "History",
        permission: "activity.view",
      },
    ],
  },
];

/** The one entry pinned to the sidebar's foot. */
export const SETTINGS_NAV: NavEntry = {
  key: "settings",
  // Straight to the first section; `/settings` only redirects there.
  href: "/settings/general",
  icon: "Settings",
  permission: "settings.*",
};

/** The path every settings page sits under, for the footer's active state. */
export const SETTINGS_PATH = "/settings";

/**
 * Whether a permission set satisfies an entry's requirement. `settings.*`
 * matches any granted key of that group; a list matches when any item does.
 */
export function canAccessNav(
  permissions: ReadonlySet<string> | readonly string[],
  required: NavEntry["permission"],
): boolean {
  if (required === undefined) return true;
  const granted = permissions instanceof Set ? permissions : new Set(permissions);
  const keys = typeof required === "string" ? [required] : required;
  return keys.some((key) =>
    key.endsWith(".*")
      ? [...granted].some((perm) => perm.startsWith(key.slice(0, -1)))
      : granted.has(key),
  );
}

function visibleEntries(
  entries: NavEntry[],
  granted: ReadonlySet<string>,
  hidden: ReadonlySet<NavFeature>,
): NavEntry[] {
  const visible: NavEntry[] = [];
  // Posmic D-840–D-846: a hotel shop's menu (`notHotel` in `hidden`) leaves some pages out, names some in its words and orders its stores.
  const hotel = hidden.has("notHotel");
  for (const raw of entries) {
    if (raw.feature && hidden.has(raw.feature)) continue;
    if (hotel && raw.notForHotel) continue;
    if (raw.notForRestaurant && hidden.has("notRestaurant")) continue;
    if (raw.notForSalon && hidden.has("notSalon")) continue;
    if ((raw.notForSalon || raw.notForClinic) && hidden.has("notClinic")) continue;
    if (raw.notForGeneralRetail && hidden.has("notGeneralRetail")) continue;
    if (raw.notForGrocery && hidden.has("notGrocery")) continue;
    if (raw.notForCafe && hidden.has("notCafe")) continue;
    if (raw.notForQuickService && hidden.has("notQuickService")) continue;
    if (raw.notForGym && hidden.has("notGym")) continue;
    if (raw.onlyForGym && !hidden.has("notGym")) continue;
    const entry: NavEntry = hotel && raw.hotelLabel ? { ...raw, labelKey: raw.hotelLabel } : raw;
    if (entry.items?.length) {
      let items = visibleEntries(entry.items, granted, hidden);
      if (hotel && entry.hotelOrder) {
        const order = entry.hotelOrder;
        const place = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
        items = [...items].sort((a, b) => place(a.key) - place(b.key));
      }
      // A parent with its own permission hides when it is refused; one
      // without is only the frame around its children.
      if (items.length === 0) continue;
      if (entry.permission !== undefined && !canAccessNav(granted, entry.permission)) continue;
      visible.push({ ...entry, items });
      continue;
    }
    if (canAccessNav(granted, entry.permission)) visible.push(entry);
  }
  return visible;
}

/**
 * The groups a user with these permissions is offered; empty groups drop out.
 * `hidden`: the parts of the menu the business switched off (`NavFeature`).
 */
export function visibleNavGroups(
  permissions: readonly string[],
  groups: NavGroup[] = NAV_GROUPS,
  hidden: readonly NavFeature[] = [],
): NavGroup[] {
  const granted = new Set(permissions);
  const off = new Set(hidden);
  return groups
    .map((group) => ({ ...group, items: visibleEntries(group.items, granted, off) }))
    .filter((group) => group.items.length > 0);
}

/** Every visible leaf, flattened, for the ⌘K search. */
export function flattenNav(groups: NavGroup[]): NavEntry[] {
  const leaves: NavEntry[] = [];
  const walk = (entries: NavEntry[]) => {
    for (const entry of entries) {
      if (entry.items?.length) walk(entry.items);
      else leaves.push(entry);
    }
  };
  for (const group of groups) walk(group.items);
  return leaves;
}
