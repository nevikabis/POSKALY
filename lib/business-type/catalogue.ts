import { BUSINESS_TYPE_KEY_PATTERN as INDUSTRY_KEY_PATTERN, VERTICAL_MODULES, type InstallPreset, type VerticalModule } from "./preset";
import { CG3_INDUSTRIES } from "./presets";
import { CLOTHING_SIZE, COLOUR, DEVICE_COLOUR, SHOE_SIZE, STORAGE } from "./presets/option-sets";

/**
 * The industries a business can be (D-272): what onboarding offers and what
 * each one starts a business with. An industry is data and nothing else: the
 * verticals it switches on and a preset (packages/core, install-preset.ts).
 * No service branches on a business's industry; code asks whether a module is
 * on, or reads a setting the preset wrote.
 *
 * Adding a trade the built verticals already serve is one entry here. A trade
 * that needs a vertical nobody has built yet is defined all the same, and
 * stays out of the offer until the vertical joins `BUILT_VERTICALS`.
 *
 * Names and descriptions are English first (owner, 2026-11-15); the other 17
 * languages follow.
 */

export interface Industry {
  /** Stored on the tenant (`platform.tenants.industry`); lower case, never changed once used. */
  key: string;
  /** BT port: offered by the /install picker. A wave sets its types ready when it is done. */
  ready: boolean;
  /**
   * Posmic D-853: no longer offered to a new shop (the /install picker); a shop already of this type keeps it and its
   * presets. Absent: offered while ready.
   */
  retired?: boolean;
  name: string;
  description: string;
  /** Drawn by the picker: one of the category icons, which every client already ships. */
  icon: string;
  /** The verticals it switches on, the first being its own: every plan carries those (D-272, the plans). */
  verticals: readonly VerticalModule[];
  /** What the business gets, in a few words each, for the picker. */
  highlights: readonly string[];
  preset: InstallPreset;
  /**
   * BT F1 (D-751): the shared features this type starts with switched on (keys of ./type-defaults.ts
   * `SHARED_FEATURE_SWITCHES`), within the plan, at provisioning and when an administrator changes a shop to this type;
   * a shop's own setting is never overwritten. Absent: none.
   */
  typeDefaults?: readonly string[];
  /**
   * BT port: type-only feature keys this type opens (`hasFeature`), besides its verticals. A wave adds the keys
   * of the features it ports for its own types here.
   */
  features?: readonly string[];
}

/** The verticals whose features exist. Restaurant joined in RST4 (D-329); services, wholesale and digital are built by CG3 (W2-T1 gave digital its module). */
export const BUILT_VERTICALS: readonly VerticalModule[] = ["retail", "restaurant", "services", "wholesale", "digital"];

/** The industry of a business made without a sign-up (a test's, the organization plugin's): the column's default. */
export const DEFAULT_INDUSTRY = "general_retail";

/** A key as the column takes it (`tenants_industry_check`). */
const INDUSTRY_KEY = new RegExp(INDUSTRY_KEY_PATTERN);

export const INDUSTRIES: readonly Industry[] = [
  {
    key: "general_retail",
    ready: true,
    name: "General retail",
    description: "A shop that sells a mix of goods over the counter.",
    icon: "store",
    verticals: ["retail"],
    highlights: ["Barcode till that works offline", "Stock by branch", "Customers, credit and loyalty"],
    // Nothing beyond the install defaults: a general shop's shelves are its own to name, and a business
    // made without a sign-up (`DEFAULT_INDUSTRY`) starts exactly as one that chose this.
    preset: { categories: [], units: [], settings: {} },
  },
  {
    key: "grocery",
    ready: true,
    name: "Grocery or supermarket",
    description: "Food and daily goods, sold by the piece or by weight.",
    icon: "grocery",
    verticals: ["retail"],
    highlights: ["Sell by weight or by piece", "Batches with expiry dates", "Quick keys at the till"],
    // BT P2 (D-768): a grocery weighs loose goods in their container: the till takes the tare off (Settings → POS
    // "Weighing tare"). BT F1 (D-751): a type default now, so a shop the console makes a grocery gets it too, unless
    // its owner chose otherwise.
    typeDefaults: ["weights"],
    preset: {
      categories: [
        { name: "Fruits", icon: "fruits" },
        { name: "Vegetables", icon: "vegetables" },
        { name: "Meat and fish", icon: "meat" },
        { name: "Dairy and eggs", icon: "dairy" },
        { name: "Bakery", icon: "bakery" },
        { name: "Rice and grains", icon: "grains" },
        { name: "Snacks", icon: "snacks" },
        { name: "Drinks", icon: "soft-drinks" },
        { name: "Household", icon: "household" },
        { name: "Personal care", icon: "personal-care" },
      ],
      units: [],
      settings: {},
      // P3E (D-673): the trade's option templates, saved report views and pinned pages, each written once.
      optionTemplates: [{ name: "Pack size", values: ["250 g", "500 g", "1 kg", "2 kg", "5 kg"] }],
      reportViews: [
        { name: "Expiring in 30 days", report: "stock-batches", query: { status: "expiring30" } },
        { name: "Busy hours this week", report: "sales-by-hour", query: { period: "last_7_days" } },
        { name: "Not selling for 60 days", report: "dead-stock", query: { days: "60" } },
      ],
      navPins: ["pos", "allProducts", "lowStock", "reorderSuggestions", "stockCounts"],
    },
  },
  {
    key: "pharmacy",
    ready: true,
    name: "Pharmacy",
    description: "Medicines and health goods, tracked by batch and expiry.",
    icon: "pharmacy",
    verticals: ["retail"],
    // BT port wave 1: the medicine master (generics, marks, LASA, cold chain).
    features: ["pharmacy.medicines"],
    highlights: ["Batches with expiry dates", "Pharmacist and assistant roles ready to use", "Low-stock alerts"],
    preset: {
      categories: [
        { name: "Medicines", icon: "pharmacy" },
        { name: "Medical devices", icon: "medical" },
        { name: "Health and wellness", icon: "health" },
        { name: "Baby care", icon: "baby" },
        { name: "Personal care", icon: "personal-care" },
        { name: "Beauty", icon: "beauty" },
      ],
      units: [
        { name: "Strip", symbol: "strip", decimals: 0 },
        { name: "Bottle", symbol: "btl", decimals: 0 },
        { name: "Tube", symbol: "tube", decimals: 0 },
      ],
      settings: {},
      // P3E (D-673): the trade's option templates, saved report views and pinned pages, each written once.
      optionTemplates: [
        { name: "Strength", values: ["100 mg", "250 mg", "500 mg", "1 g"] },
        { name: "Pack", values: ["10 tablets", "30 tablets", "100 tablets"] },
      ],
      reportViews: [
        { name: "Expiring in 30 days", report: "stock-batches", query: { status: "expiring30" } },
        { name: "Expired stock", report: "stock-batches", query: { status: "expired" } },
        { name: "Running low", report: "low-stock", query: { status: "low" } },
      ],
      navPins: ["pos", "allProducts", "lowStock", "purchaseOrders", "goodsReceived"],
    },
  },
  {
    key: "fashion",
    ready: true,
    name: "Fashion and apparel",
    description: "Clothing, shoes and accessories, in sizes and colours.",
    icon: "clothing",
    verticals: ["retail"],
    // BT port wave 1: sizing, size charts, ratio purchase, style attributes, the till's size grid.
    features: ["fashion.sizing"],
    highlights: ["Sizes and colours as variants", "Returns and exchanges", "Gift cards and store credit"],
    preset: {
      categories: [
        { name: "Clothing", icon: "clothing" },
        { name: "Shoes", icon: "shoes" },
        { name: "Bags", icon: "bags" },
        { name: "Jewellery", icon: "jewelry" },
        { name: "Watches", icon: "watches" },
        { name: "Eyewear", icon: "eyewear" },
      ],
      units: [{ name: "Pair", symbol: "pr", decimals: 0 }],
      // A size of a style is a handful of pieces: the default alert at ten would name every one.
      settings: { "inventory.lowStockThreshold": 3 },
      // P3E (D-673): sizes and colours the variant manager offers, saved report views and pinned pages, each written once.
      optionTemplates: [CLOTHING_SIZE, COLOUR, SHOE_SIZE],
      reportViews: [
        { name: "Best sellers by pieces", report: "trending-products", query: { period: "last_30_days", rankBy: "qty", top: "20" } },
        { name: "Sizes running out", report: "low-stock", query: { status: "out" } },
      ],
      navPins: ["pos", "allProducts", "optionTemplates", "returns", "giftCards"],
    },
    // BT T3 Fashion (D-767): seasons and collections, gift receipts and RFID start on (the owner may switch them off).
    typeDefaults: ["collection", "gift", "rfid"],
  },
  {
    key: "electronics",
    ready: true,
    name: "Electronics and mobile",
    description: "Phones, computers and accessories, tracked by serial number.",
    icon: "electronics",
    verticals: ["retail"],
    // BT port wave 4: device profiles, IMEI 1/2, activation, used grade and photos (type-only).
    features: ["electronics.devices"],
    highlights: ["Serial numbers tracked in stock", "Deposits and part payments", "Returns and exchanges"],
    preset: {
      categories: [
        { name: "Phones", icon: "phones" },
        { name: "Computers", icon: "computers" },
        { name: "Audio", icon: "audio" },
        { name: "TV", icon: "tv" },
        { name: "Cameras", icon: "cameras" },
        { name: "Accessories", icon: "cables" },
        { name: "Batteries", icon: "batteries" },
        { name: "Appliances", icon: "appliances" },
      ],
      units: [],
      // A model is stocked a few at a time.
      settings: { "inventory.lowStockThreshold": 2 },
      // P3E (D-673): storage and colour the variant manager offers, saved report views and pinned pages, each written once.
      optionTemplates: [STORAGE, DEVICE_COLOUR],
      reportViews: [
        { name: "Open warranty claims", report: "warranty-claims", query: { claims: "open", period: "this_month" } },
        { name: "Best sellers this month", report: "trending-products", query: { period: "this_month", rankBy: "net", top: "20" } },
      ],
      navPins: ["pos", "allProducts", "warrantyClaims", "returns", "lowStock"],
    },
    // BT T1 Electronics (D-769): serial numbers, warranty cards and trade-ins on from the start (installments stay off: the plan's).
    // BT T2 Electronics (D-770): models and specifications too.
    typeDefaults: ["serial", "warranty", "tradein", "model", "spec", "crosssell", "jobs"],
  },
  {
    key: "restaurant",
    ready: true,
    name: "Restaurant",
    description: "Table service with a kitchen: tables, tabs and kitchen tickets.",
    icon: "soup",
    verticals: ["restaurant"],
    highlights: ["Tables and a floor plan", "Kitchen tickets by station", "Split and merged bills"],
    preset: {
      categories: [
        { name: "Starters", icon: "salad" },
        { name: "Mains", icon: "soup" },
        { name: "Grills", icon: "meat" },
        { name: "Desserts", icon: "cakes" },
        { name: "Drinks", icon: "soft-drinks" },
      ],
      units: [
        { name: "Plate", symbol: "plate", decimals: 0 },
        { name: "Glass", symbol: "glass", decimals: 0 },
      ],
      // RST4 (D-329): the till opens on the floor, and a new tab asks how many sit at it.
      settings: { "restaurant.enabled": true, "restaurant.tillStart": "tables", "restaurant.askGuests": true },
      // P3E (D-673): saved report views and pinned pages, each written once (the menu's options are its modifier groups).
      reportViews: [
        { name: "Table turns this week", report: "table-turns", query: { period: "last_7_days", groupBy: "table" } },
        { name: "Kitchen times this week", report: "kitchen-times", query: { period: "last_7_days" } },
      ],
      navPins: ["pos", "restaurantTables", "kitchenDisplay", "menuAvailability"],
      restaurant: {
        floors: [
          {
            name: "Dining room",
            tables: [
              ...["T1", "T2", "T3", "T4", "T5", "T6"].map((name) => ({ name, seats: 4 })),
              { name: "T7", seats: 6, shape: "rectangle" as const },
              { name: "T8", seats: 6, shape: "rectangle" as const },
            ],
          },
        ],
        stations: [
          { name: "Kitchen", output: "screen", isDefault: true, categories: ["Starters", "Mains", "Grills", "Desserts"] },
          { name: "Bar", output: "screen", kind: "bar", categories: ["Drinks"] },
        ],
        modifierGroups: [
          { name: "Spice level", minSelect: 0, maxSelect: 1, options: ["Mild", "Medium", "Hot"] },
          { name: "Cooking", minSelect: 0, maxSelect: 1, options: ["Rare", "Medium", "Well done"] },
          { name: "Without", minSelect: 0, maxSelect: null, options: ["No onion", "No garlic", "No chilli"] },
          { name: "Extras", minSelect: 0, maxSelect: null, options: ["Extra cheese", "Extra sauce", "Extra rice"] },
        ],
      },
    },
  },
  {
    key: "cafe",
    ready: true,
    name: "Café",
    description: "Coffee, drinks and light food, ordered at the counter or the table.",
    icon: "coffee",
    verticals: ["restaurant"],
    highlights: ["Modifiers for every drink", "Tabs that stay open", "Kitchen and bar tickets"],
    preset: {
      categories: [
        { name: "Coffee", icon: "coffee" },
        { name: "Cold drinks", icon: "juice" },
        { name: "Bakery", icon: "bakery" },
        { name: "Sandwiches", icon: "fast-food" },
        { name: "Desserts", icon: "cakes" },
      ],
      units: [{ name: "Cup", symbol: "cup", decimals: 0 }],
      // RST4 (D-329): ordered at the counter first; a table's tab is a tap away.
      settings: { "restaurant.enabled": true, "restaurant.tillStart": "counter", "restaurant.askGuests": false },
      // P3E (D-673): saved report views and pinned pages, each written once.
      reportViews: [{ name: "Busy hours this week", report: "sales-by-hour", query: { period: "last_7_days" } }],
      navPins: ["pos", "kitchenDisplay", "menuAvailability", "restaurantTables"],
      restaurant: {
        floors: [{ name: "Café", tables: ["T1", "T2", "T3", "T4", "T5", "T6"].map((name) => ({ name, seats: 2, shape: "round" as const })) }],
        stations: [
          { name: "Bar", output: "screen", kind: "bar", isDefault: true, categories: ["Coffee", "Cold drinks"] },
          { name: "Kitchen", output: "screen", categories: ["Bakery", "Sandwiches", "Desserts"] },
        ],
        modifierGroups: [
          { name: "Size", minSelect: 1, maxSelect: 1, options: ["Small", "Regular", "Large"] },
          { name: "Milk", minSelect: 0, maxSelect: 1, options: ["Full cream", "Skimmed", "Oat", "Soy"] },
          { name: "Sugar", minSelect: 0, maxSelect: 1, options: ["No sugar", "Less sugar", "Normal sugar"] },
          { name: "Extras", minSelect: 0, maxSelect: null, options: ["Extra shot", "Whipped cream", "Syrup"] },
        ],
      },
    },
  },
  {
    key: "quick_service",
    ready: true,
    name: "Quick service",
    description: "Fast food and takeaway: order at the counter, cooked to a ticket.",
    icon: "fast-food",
    verticals: ["restaurant"],
    highlights: ["Combos and modifiers", "Kitchen tickets as the order is paid", "Takeaway and delivery orders"],
    preset: {
      categories: [
        { name: "Burgers", icon: "fast-food" },
        { name: "Sides", icon: "snacks" },
        { name: "Combos", icon: "offers" },
        { name: "Drinks", icon: "soft-drinks" },
        { name: "Desserts", icon: "ice-cream" },
      ],
      units: [],
      // RST4 (D-329): paid at the counter, cooked to a ticket; no floor until the business draws one.
      settings: { "restaurant.enabled": true, "restaurant.tillStart": "counter", "restaurant.askGuests": false },
      // P3E (D-673): saved report views and pinned pages, each written once.
      reportViews: [
        { name: "Kitchen times this week", report: "kitchen-times", query: { period: "last_7_days" } },
        { name: "Sales by channel this month", report: "sales-by-channel", query: { period: "this_month" } },
      ],
      navPins: ["pos", "kitchenDisplay", "menuAvailability"],
      restaurant: {
        floors: [],
        stations: [
          { name: "Kitchen", output: "screen", isDefault: true, categories: ["Burgers", "Sides", "Combos", "Desserts"] },
          { name: "Drinks", output: "screen", kind: "bar", categories: ["Drinks"] },
        ],
        modifierGroups: [
          { name: "Size", minSelect: 0, maxSelect: 1, options: ["Regular", "Large"] },
          { name: "Burger extras", minSelect: 0, maxSelect: null, options: ["Extra cheese", "Extra patty", "Bacon"] },
          { name: "Without", minSelect: 0, maxSelect: null, options: ["No onion", "No pickles", "No sauce"] },
          { name: "Spice level", minSelect: 0, maxSelect: 1, options: ["Mild", "Hot"] },
        ],
      },
    },
  },
  // CG3 W4-T11 (Q10 = A): wholesale, salon or clinic, digital goods, electronics with installments, hardware, gym, hotel, laundry, auto parts.
  ...CG3_INDUSTRIES,
];

const BY_KEY: ReadonlyMap<string, Industry> = new Map(INDUSTRIES.map((industry) => [industry.key, industry]));

/** The industry a key names, offered or not; undefined for a key the catalogue does not have. */
export function findIndustry(key: string | null | undefined): Industry | undefined {
  return key ? BY_KEY.get(key) : undefined;
}

/** Whether every vertical the industry names is built: only then is it offered. */
export function isIndustryOffered(industry: Industry, built: readonly string[] = BUILT_VERTICALS): boolean {
  return industry.verticals.every((vertical) => built.includes(vertical));
}

/** What onboarding offers, in the catalogue's order. */
export function offeredIndustries(built: readonly string[] = BUILT_VERTICALS): Industry[] {
  return INDUSTRIES.filter((industry) => isIndustryOffered(industry, built));
}

/** An industry as the sign-up form is shown it: no preset, which is the platform's own business. */
export interface IndustryOffer {
  key: string;
  name: string;
  description: string;
  icon: string;
  modules: string[];
  highlights: string[];
}

/** What onboarding offers, as its picker draws it (`GET /api/v1/platform/signup/industries`). */
export function industryOffer(built: readonly string[] = BUILT_VERTICALS): IndustryOffer[] {
  return offeredIndustries(built).map((industry) => ({
    key: industry.key,
    name: industry.name,
    description: industry.description,
    icon: industry.icon,
    modules: [...industry.verticals],
    highlights: [...industry.highlights],
  }));
}

/** The industry a sign-up may name: one the catalogue has and offers. */
export function findOfferedIndustry(key: string | null | undefined): Industry | undefined {
  const industry = findIndustry(key);
  return industry && isIndustryOffered(industry) ? industry : undefined;
}

/**
 * The verticals a business has by being in its industry, whatever its plan
 * (D-272, the plans: every plan carries the vertical of the business's
 * industry). An industry the catalogue no longer has gives none: its
 * business keeps what its plan includes.
 */
export function industryVerticals(key: string | null | undefined): readonly string[] {
  return findIndustry(key)?.verticals ?? [];
}

/** What is wrong with the catalogue itself, for its test: keys, names and verticals. Presets are checked by core's rules. */
export function catalogueProblems(industries: readonly Industry[] = INDUSTRIES): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  const verticals: readonly string[] = VERTICAL_MODULES;
  for (const industry of industries) {
    if (!INDUSTRY_KEY.test(industry.key)) problems.push(`"${industry.key}" is not a key`);
    if (keys.has(industry.key)) problems.push(`"${industry.key}" is defined twice`);
    keys.add(industry.key);
    if (!industry.name.trim() || !industry.description.trim()) problems.push(`"${industry.key}" needs a name and a description`);
    if (industry.verticals.length === 0) problems.push(`"${industry.key}" names no vertical`);
    for (const vertical of industry.verticals) if (!verticals.includes(vertical)) problems.push(`"${industry.key}" names an unknown vertical "${vertical}"`);
    if (industry.highlights.length === 0 || industry.highlights.some((line) => !line.trim())) problems.push(`"${industry.key}" needs its highlights`);
  }
  if (!keys.has(DEFAULT_INDUSTRY)) problems.push(`the default industry "${DEFAULT_INDUSTRY}" is not in the catalogue`);
  return problems;
}

// ── BT port (Posify): one business type per shop ─────────────────────────────

export type BusinessType = Industry;
export const DEFAULT_BUSINESS_TYPE = DEFAULT_INDUSTRY;
export const BUSINESS_TYPES = INDUSTRIES;
export const findBusinessType = findIndustry;

/** What the /install picker offers: the ready types, in the catalogue's order. */
export function readyBusinessTypes(): BusinessType[] {
  return INDUSTRIES.filter((type) => type.ready && !type.retired);
}

/** The type-only features a business type opens: its verticals and its own `features`. */
export function typeFeatures(type: BusinessType | undefined): readonly string[] {
  return type ? [...type.verticals, ...(type.features ?? [])] : [];
}

/** Features a hotel does not offer. Appointments and queue have independent gates. */
export const CLOSED_HOTEL_FEATURES: ReadonlySet<string> = new Set(["jobs", "queue.tickets", "installments"]);

/**
 * Posmic D-817 (the 7 Dec restaurant QA, R6): the food-service types (a restaurant, a cafe, quick service) have no use for another
 * business's job cards or queue tickets: closed to them as to a hotel, so the menu and ⌘K leave Jobs and Queue out and their
 * routes answer 403.
 */
export const FOOD_SERVICE_TYPES: readonly string[] = ["restaurant", "cafe", "quick_service"];
export const CLOSED_FOOD_FEATURES: ReadonlySet<string> = new Set(["jobs", "queue.tickets"]);

/**
 * Posmic D-853, D-854: catering is a restaurant's add-on. Its features are type-only: a catering shop opened before the type was
 * retired keeps them by its type; a restaurant has them while its owner has switched catering on (`restaurant.catering`,
 * written only by `setCateringAddon` in lib/business-type/addons.ts). No other type can have them.
 */
export const CATERING_FEATURES: readonly string[] = ["catering.events", "catering.production", "catering.logistics"];
export const CATERING_ADDON_TYPES: readonly string[] = ["restaurant"];
export const CATERING_ADDON_SETTING = "restaurant.catering";
export const SERVICE_FEATURES = ["appointments.booking", "queue.tickets"] as const;
