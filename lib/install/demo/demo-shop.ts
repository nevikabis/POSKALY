import { calculateGtinCheckDigit } from "@/lib/barcode/standards";
import { percentOffPrice } from "@/lib/sales/combo-pricing";

/**
 * The demo business, as plain data: one shop with two branches, three
 * registers, the six roles' people, eight categories, sixty-two products (26
 * variants, every one with a barcode; two of them combos of the others), two
 * units, two tax groups, five suppliers and forty customers, and its marketing
 * (CRM P22): what each customer said about offers, their birthdays, three offer
 * templates, two segments, the PLAT10 coupon and two campaigns.
 *
 * Deterministic: the same call returns the same documents with the same ids,
 * on every machine and every day. The ids are fixed (`demoId`) so the
 * wizard's sample catalogue, `pnpm db:seed --template=demo` and the tests
 * all name the same records, and the history the seed writes on top of them
 * (lib/install/demo/demo-history.ts) always finds them.
 *
 * The audit (`auditDemoShop`, demo-audit.ts) is the contract this data
 * keeps: every reference resolves, every code is unique, the derived counts
 * are true, and nothing here is a credential — no password, no PIN, no
 * secret. Sign-ins come only from config/demo-credentials.ts, which the seed
 * applies to three of these people by email.
 *
 * Brand-free: the business is "Demo Shop"; no name here is the product's.
 *
 * Every phone number is Bangladeshi in form, on the 010 prefix no mobile
 * operator uses (+880 1000-000000 … 000999): the app's own validation takes
 * it (so a demo customer can be edited, searched and added by phone), and no
 * text sent to it reaches a person. The audit checks both.
 */

/** A demo number: +880 1000-000nnn (000–999). */
export function demoPhone(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) throw new Error(`demoPhone: bad number ${n}`);
  return `+8801000000${String(n).padStart(3, "0")}`;
}

/** Whether a phone is on the demo's prefix (a number no operator serves). */
export function isDemoPhone(phone: string): boolean {
  return /^\+8801000000\d{3}$/.test(phone);
}

/** Every collection the demo writes, with the 4-hex code its ids carry. */
const ID_KINDS = {
  location: "0a01",
  register: "0a02",
  user: "0a03",
  kiosk: "0a04",
  category: "0b01",
  brand: "0b02",
  unit: "0b03",
  taxRate: "0b04",
  taxGroup: "0b05",
  product: "0b06",
  variant: "0b07",
  barcode: "0b08",
  supplier: "0c01",
  customerGroup: "0c02",
  customer: "0c03",
} as const;

export type DemoIdKind = keyof typeof ID_KINDS;

/**
 * A fixed id: a constant timestamp (so the ids sort as one batch and
 * never claim a future date), the kind's code, then the number.
 */
export function demoId(kind: DemoIdKind, n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffffffff) throw new Error(`demoId: bad number ${n}`);
  return `68f0a000${ID_KINDS[kind]}${n.toString(16).padStart(12, "0")}`;
}

/** An internal EAN-13 (prefix 20, restricted circulation): product number, variant number, check digit. */
export function demoBarcode(productNo: number, variantNo = 0): string {
  const payload = `20${String(productNo).padStart(4, "0")}${String(variantNo).padStart(2, "0")}0000`;
  return payload + calculateGtinCheckDigit(payload);
}

export interface DemoLocation {
  _id: string;
  name: string;
  code: string;
  address: string;
  phone: string;
  isDefault: boolean;
  isActive: true;
  sellsAtCounter: true;
  stocksInventory: true;
  acceptsReturns: true;
  receiptFooter?: string;
}

export interface DemoRegister {
  _id: string;
  locationId: string;
  name: string;
  code: string;
  drawerKick: boolean;
  isActive: true;
}

/** A kiosk deliberately left unpaired: it is safe to show in the demo without a device secret. */
export interface DemoKiosk {
  _id: string;
  locationId: string;
  name: string;
  kind: "order" | "board";
  categoryIds: string[];
  defaultLocale: "en";
  active: true;
}

export type DemoRoleSlug = "administrator" | "manager" | "cashier" | "accountant" | "stock-keeper" | "purchaser";

export interface DemoUser {
  _id: string;
  /** The key the history uses for this person. */
  key: "owner" | "manager" | "cashier" | "mallCashier" | "accountant" | "stockKeeper" | "purchaser";
  name: string;
  email: string;
  roleSlug: DemoRoleSlug;
  isOwner: boolean;
  jobTitle: string;
  locationIds: string[];
  registerIds: string[];
}

export interface DemoCategory {
  _id: string;
  key: string;
  name: string;
  slug: string;
  order: number;
  /** The reduced rate for staples; others take the business default. */
  taxGroupId: string | null;
  isActive: true;
  productCount: number;
}

export interface DemoBrand {
  _id: string;
  name: string;
  slug: string;
  order: number;
  isActive: true;
  productCount: number;
}

export interface DemoUnit {
  _id: string;
  name: string;
  symbol: string;
  decimals: number;
  isActive: true;
}

export interface DemoTaxRate {
  _id: string;
  name: string;
  code: string;
  rate: number;
  isActive: true;
}

export interface DemoTaxGroup {
  _id: string;
  name: string;
  code: string;
  components: Array<{ rateId: string; compound: false }>;
  isActive: true;
}

export interface DemoOptionValue {
  _id: string;
  value: string;
  colorCode?: string;
  position: number;
}

export interface DemoOption {
  _id: string;
  name: string;
  values: DemoOptionValue[];
  position: number;
}

export interface DemoVariant {
  _id: string;
  sku: string;
  barcode: string;
  barcodeFormat: "ean13";
  barcodeSource: "internal";
  price: number;
  cost: number;
  optionValues: Array<{ optionId: string; optionName: string; valueId: string; value: string; colorCode?: string }>;
}

export interface DemoProduct {
  _id: string;
  /** 1–62, the product's number in this list (barcodes and SKUs carry it). */
  no: number;
  name: string;
  kind: "stock" | "service" | "gift_card" | "combo";
  status: "active";
  sku: string;
  barcode?: string;
  barcodeFormat?: "ean13";
  barcodeSource?: "internal";
  categoryId: string | null;
  brandId: string | null;
  /** Null on a combo: it is sold in whole combos, its parts in their own units. */
  unitId: string | null;
  chargeTax: boolean;
  trackStock: boolean;
  allowNegative: boolean;
  reorderLevel?: number;
  defaultSupplierId: string | null;
  price: number;
  cost?: number;
  options: DemoOption[];
  variants: DemoVariant[];
  tags: string[];
  /** CRM 2 P34: the two demo handsets keep their IMEI numbers. */
  trackSerials?: boolean;
  warrantyMonths?: number;
  /** The received handset's IMEI(s), written after the trading history is made. */
  demoSerials?: Array<{ imei: string; imei2?: string }>;
  /** CRM 2 P43: PLU carried in a scale barcode. */
  scaleCode?: string;
  /** A combo's price mode and parts (docs/COMBO_PLAN.md §4.2); only on a `combo`. */
  combo?: DemoCombo;
}

export interface DemoCombo {
  priceMode: "fixed" | "percent_off";
  percentOff?: number;
  items: Array<{ productId: string; variantId: null; qty: number }>;
}

export interface DemoSupplier {
  _id: string;
  key: string;
  name: string;
  code: string;
  contactName: string;
  phone: string;
  email: string;
  paymentTermsDays: number;
  address: { line1: string; city: string; country: string };
  isActive: true;
}

export interface DemoCustomerGroup {
  _id: string;
  name: string;
  description: string;
}

export interface DemoCustomer {
  _id: string;
  /** 1–40. */
  no: number;
  name: string;
  phone: string;
  email?: string;
  company?: string;
  groupId: string | null;
  taxExempt: boolean;
  creditLimit: number;
  tags: string[];
  isActive: true;
  source: "backoffice";
  createdLocationId: string;
  /** CRM P5: month and day; the year only for some (many would rather not say it). */
  birthday: { month: number; day: number; year?: number };
  /** The language their messages go in; absent: the business's (P5). */
  language?: string;
  /**
   * What they said when the shop asked about offers (P2), on each channel.
   * `unsubscribed`: they agreed, then said no (in the shop for SMS, by the
   * first campaign's unsubscribe link for email). Written only by the demo
   * seed, through setMarketingConsent; the wizard's sample leaves them unasked.
   */
  offers: { sms: DemoConsent; email: DemoConsent };
}

export type DemoConsent = "not_asked" | "subscribed" | "unsubscribed";

/** An offer template (CRM P12, P13): its words in English and Bangla. */
export interface DemoTemplate {
  key: "weekend" | "fresh" | "birthday";
  name: string;
  content: Record<"en" | "bn", { sms: string; emailSubject: string; emailBody: string }>;
}

/** A segment (CRM §4.7). `birthdayThisMonth`: its months are the one the seed runs in. */
export interface DemoSegment {
  key: "sleepingGold" | "birthdays";
  name: string;
  rules: { tiers?: string[]; lastPurchase?: { when: "more_than" | "within"; days: number } };
  birthdayThisMonth?: true;
}

/** A coupon with one shared code (CRM §4.10); the demo has no per-person codes. */
export interface DemoCoupon {
  key: "plat10";
  code: string;
  name: string;
  type: "percent" | "amount";
  value: number;
  minSpend: number;
  maxDiscount: number | null;
  perCustomerLimit: number | null;
  /** How long it runs after the seed's day. */
  endsAfterDays: number;
  eligibility: { tiers: string[] };
}

/**
 * A campaign the demo business sent (CRM §4.6), placed on a day of its
 * history: `at` is the share of the way through (0 the first day, 1 today).
 */
export interface DemoCampaign {
  key: "fresh" | "weekend";
  name: string;
  channels: Array<"sms" | "email">;
  template: DemoTemplate["key"];
  audience: { everyone: true } | { rules: { tiers: string[] } };
  at: number;
  hhmm: string;
}

/** A loyalty tier (Settings → Loyalty), with its badge colour (CRM P8). */
export interface DemoTier {
  name: string;
  threshold: number;
  multiplier: 1;
  colour: "slate" | "red" | "amber" | "violet";
}

export interface DemoMarketing {
  /** The demo's tiers: thresholds a month of its trading reaches (the defaults need years). */
  tiers: DemoTier[];
  templates: DemoTemplate[];
  segments: DemoSegment[];
  coupons: DemoCoupon[];
  campaigns: DemoCampaign[];
  /** CRM 2 examples that the seed and the buyer documentation describe. */
  promotions: Array<{
    key: "happyHour" | "riceValue";
    name: string;
    type: "quantity" | "price";
    receiptLabel: string;
    productName: string;
    rules: Record<string, unknown>;
    schedule?: { days: number[]; from: string; to: string };
  }>;
  feedback: Array<{ customerNo: number; rating: number; comment: string }>;
  followUps: Array<{ customerNo: number; title: string; dueAfterDays: number }>;
}

export interface DemoShop {
  business: {
    name: string;
    email: string;
    phone: string;
    address: string;
    currency: "BDT";
    timezone: "Asia/Dhaka";
    fiscalYearStart: { month: number; day: number };
    pricesIncludeTax: true;
  };
  locations: DemoLocation[];
  registers: DemoRegister[];
  kiosks: DemoKiosk[];
  users: DemoUser[];
  categories: DemoCategory[];
  brands: DemoBrand[];
  units: DemoUnit[];
  taxRates: DemoTaxRate[];
  taxGroups: DemoTaxGroup[];
  products: DemoProduct[];
  suppliers: DemoSupplier[];
  customerGroups: DemoCustomerGroup[];
  customers: DemoCustomer[];
  /** The business-wide default tax group (Settings → Tax). */
  defaultTaxGroupId: string;
  /** Marketing in use (CRM P22): written by the seed's history, never by the wizard's sample. */
  marketing: DemoMarketing;
}

// ---------------------------------------------------------------------------
// The organisation
// ---------------------------------------------------------------------------

const MAIN = demoId("location", 1);
const MALL = demoId("location", 2);
const R1 = demoId("register", 1);
const R2 = demoId("register", 2);
const K1 = demoId("register", 3);
const BAKERY_KIOSK = demoId("kiosk", 1);

const LOCATIONS: DemoLocation[] = [
  {
    _id: MAIN,
    name: "Main Branch",
    code: "MAIN",
    address: "12 Lake Road, Dhaka 1205",
    phone: demoPhone(101),
    isDefault: true,
    isActive: true,
    sellsAtCounter: true,
    stocksInventory: true,
    acceptsReturns: true,
  },
  {
    _id: MALL,
    name: "Mall Outlet",
    code: "MALL",
    address: "Level 3, City Mall, Dhaka 1212",
    phone: demoPhone(102),
    isDefault: false,
    isActive: true,
    sellsAtCounter: true,
    stocksInventory: true,
    acceptsReturns: true,
    receiptFooter: "Exchanges within 7 days at any branch.",
  },
];

const REGISTERS: DemoRegister[] = [
  { _id: R1, locationId: MAIN, name: "Counter 1", code: "R1", drawerKick: true, isActive: true },
  { _id: R2, locationId: MAIN, name: "Counter 2", code: "R2", drawerKick: true, isActive: true },
  { _id: K1, locationId: MALL, name: "Kiosk", code: "K1", drawerKick: false, isActive: true },
];

/**
 * The six roles' people. The first three are the accounts
 * config/demo-credentials.ts signs in (matched by email); the other four have
 * no sign-in until the owner invites them from the Team page.
 */
const USERS: DemoUser[] = [
  { _id: demoId("user", 1), key: "owner", name: "Demo Owner", email: "owner@example.com", roleSlug: "administrator", isOwner: true, jobTitle: "Owner", locationIds: [], registerIds: [] },
  { _id: demoId("user", 2), key: "manager", name: "Demo Manager", email: "manager@example.com", roleSlug: "manager", isOwner: false, jobTitle: "Store manager", locationIds: [], registerIds: [] },
  { _id: demoId("user", 3), key: "cashier", name: "Demo Cashier", email: "cashier@example.com", roleSlug: "cashier", isOwner: false, jobTitle: "Cashier", locationIds: [MAIN], registerIds: [R1, R2] },
  { _id: demoId("user", 4), key: "mallCashier", name: "Nadia Islam", email: "nadia@example.com", roleSlug: "cashier", isOwner: false, jobTitle: "Cashier", locationIds: [MALL], registerIds: [K1] },
  { _id: demoId("user", 5), key: "accountant", name: "Rafiq Ahmed", email: "rafiq@example.com", roleSlug: "accountant", isOwner: false, jobTitle: "Accountant", locationIds: [], registerIds: [] },
  { _id: demoId("user", 6), key: "stockKeeper", name: "Sumi Akter", email: "sumi@example.com", roleSlug: "stock-keeper", isOwner: false, jobTitle: "Stock keeper", locationIds: [MAIN, MALL], registerIds: [] },
  { _id: demoId("user", 7), key: "purchaser", name: "Tanvir Hasan", email: "tanvir@example.com", roleSlug: "purchaser", isOwner: false, jobTitle: "Purchasing officer", locationIds: [MAIN], registerIds: [] },
];

// ---------------------------------------------------------------------------
// Tax and units
// ---------------------------------------------------------------------------

const VAT15 = demoId("taxRate", 1);
const VAT5 = demoId("taxRate", 2);
const STANDARD = demoId("taxGroup", 1);
const REDUCED = demoId("taxGroup", 2);
const PIECE = demoId("unit", 1);
const KILO = demoId("unit", 2);

const TAX_RATES: DemoTaxRate[] = [
  { _id: VAT15, name: "VAT 15%", code: "VAT15", rate: 15, isActive: true },
  { _id: VAT5, name: "VAT 5%", code: "VAT5", rate: 5, isActive: true },
];

const TAX_GROUPS: DemoTaxGroup[] = [
  { _id: STANDARD, name: "Standard", code: "STD", components: [{ rateId: VAT15, compound: false }], isActive: true },
  { _id: REDUCED, name: "Reduced", code: "RED", components: [{ rateId: VAT5, compound: false }], isActive: true },
];

const UNITS: DemoUnit[] = [
  { _id: PIECE, name: "Piece", symbol: "pc", decimals: 0, isActive: true },
  { _id: KILO, name: "Kilogram", symbol: "kg", decimals: 3, isActive: true },
];

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

const CATEGORY_LIST: Array<[key: string, name: string, slug: string, reduced?: boolean]> = [
  ["bev", "Beverages", "beverages"],
  ["snk", "Snacks & Sweets", "snacks-sweets"],
  ["stp", "Rice & Staples", "rice-staples", true],
  ["hh", "Household", "household"],
  ["pc", "Personal Care", "personal-care"],
  ["st", "Stationery", "stationery"],
  ["ap", "Apparel", "apparel"],
  ["acc", "Phone Accessories", "phone-accessories"],
];

const BRAND_LIST: Array<[name: string, slug: string]> = [
  ["FreshFarm", "freshfarm"],
  ["HomeCare", "homecare"],
  ["Kraftline", "kraftline"],
  ["Urbanwear", "urbanwear"],
  ["Volt", "volt"],
];

const SUPPLIER_LIST: Array<Omit<DemoSupplier, "_id" | "isActive" | "address"> & { city: string }> = [
  { key: "delta", name: "Delta Distribution", code: "SUP-DELTA", contactName: "Kamal Uddin", phone: demoPhone(501), email: "orders@delta.example.com", paymentTermsDays: 15, city: "Dhaka" },
  { key: "green", name: "Green Valley Foods", code: "SUP-GREEN", contactName: "Selina Parvin", phone: demoPhone(502), email: "sales@greenvalley.example.com", paymentTermsDays: 7, city: "Bogura" },
  { key: "metro", name: "Metro Wholesale", code: "SUP-METRO", contactName: "Arif Hossain", phone: demoPhone(503), email: "accounts@metro.example.com", paymentTermsDays: 30, city: "Dhaka" },
  { key: "urban", name: "Urban Threads", code: "SUP-URBAN", contactName: "Farzana Kabir", phone: demoPhone(504), email: "trade@urbanthreads.example.com", paymentTermsDays: 30, city: "Gazipur" },
  { key: "nova", name: "Nova Electronics Supply", code: "SUP-NOVA", contactName: "Imran Chowdhury", phone: demoPhone(505), email: "b2b@nova.example.com", paymentTermsDays: 0, city: "Chattogram" },
];

/** Which supplier a category is bought from. */
const CATEGORY_SUPPLIER: Record<string, string> = {
  bev: "delta",
  snk: "delta",
  stp: "green",
  hh: "metro",
  pc: "metro",
  st: "metro",
  ap: "urban",
  acc: "nova",
};

/** [name, price, cost, brand?] — prices include VAT (the shop's tags do), costs are net. */
type Row = [name: string, price: number, cost: number, brand?: string];

const PIECE_ROWS: Record<string, Row[]> = {
  bev: [
    ["Mineral Water 500ml", 20, 12, "FreshFarm"],
    ["Mineral Water 1.5L", 35, 22, "FreshFarm"],
    ["Orange Juice 1L", 180, 118, "FreshFarm"],
    ["Cola 250ml Can", 40, 25],
    ["Green Tea 50 Bags", 220, 140],
    ["Instant Coffee 200g", 650, 440],
    ["Mango Drink 250ml", 25, 15, "FreshFarm"],
  ],
  snk: [
    ["Potato Chips 100g", 60, 37],
    ["Chocolate Bar 50g", 90, 56],
    ["Butter Cookies 400g", 350, 225],
    ["Salted Peanuts 200g", 110, 68, "FreshFarm"],
    ["Toffee Pack", 50, 30],
    ["Biscuit Family Pack", 150, 94],
    ["Dark Chocolate 100g", 280, 180],
  ],
  hh: [
    ["Dishwashing Liquid 500ml", 120, 76, "HomeCare"],
    ["Laundry Detergent 1kg", 230, 150, "HomeCare"],
    ["Floor Cleaner 1L", 210, 135, "HomeCare"],
    ["Paper Towels 2 Rolls", 140, 88],
    ["Garbage Bags 30 Pack", 160, 98, "HomeCare"],
    ["Scrub Sponges 3 Pack", 70, 40],
    ["LED Bulb 12W", 250, 155, "Volt"],
  ],
  pc: [
    ["Shampoo 340ml", 390, 260],
    ["Bath Soap 100g", 55, 33],
    ["Toothpaste 200g", 150, 96],
    ["Toothbrush Soft", 60, 34],
    ["Hand Wash 250ml", 140, 88, "HomeCare"],
    ["Body Lotion 400ml", 480, 320],
    ["Face Wash 100ml", 320, 205],
  ],
  st: [
    ["A4 Paper Ream", 550, 410, "Kraftline"],
    ["Ballpoint Pens 10 Pack", 100, 58, "Kraftline"],
    ["Notebook 200 Pages", 120, 72, "Kraftline"],
    ["Highlighters 4 Pack", 160, 98, "Kraftline"],
    ["Stapler", 220, 135],
    ["Sticky Notes", 80, 44, "Kraftline"],
    ["Geometry Box", 180, 112],
  ],
  acc: [
    ["USB-C Cable 1m", 250, 135, "Volt"],
    ["Fast Charger 20W", 950, 600, "Volt"],
    ["Power Bank 10000mAh", 1850, 1200, "Volt"],
    ["Wired Earphones", 350, 190],
    ["Bluetooth Earbuds", 2450, 1600, "Volt"],
    ["Screen Protector", 300, 110],
    ["Car Phone Holder", 550, 320],
    ["Memory Card 64GB", 850, 580],
  ],
};

/** Staples sold by weight (kilogram) or by the piece. */
const STAPLES: Array<{ row: Row; byWeight: boolean }> = [
  { row: ["Basmati Rice", 160, 118, "FreshFarm"], byWeight: true },
  { row: ["Miniket Rice", 78, 61], byWeight: true },
  { row: ["Red Lentils", 135, 104], byWeight: true },
  { row: ["Sugar", 140, 114], byWeight: true },
  { row: ["Wheat Flour", 65, 49], byWeight: true },
  { row: ["Onions", 90, 68], byWeight: true },
  { row: ["Soybean Oil 1L", 185, 158, "FreshFarm"], byWeight: false },
  { row: ["Salt 1kg", 42, 29], byWeight: false },
  { row: ["Honey 500g", 420, 290, "FreshFarm"], byWeight: false },
];

/** Apparel and cases come in variants: [name, price, cost, brand, options]. */
const VARIANT_ROWS: Array<{ category: string; row: Row; options: Array<{ name: string; values: Array<[string, string?]> }> }> = [
  { category: "ap", row: ["Classic T-Shirt", 450, 255, "Urbanwear"], options: [{ name: "Size", values: [["S"], ["M"], ["L"], ["XL"]] }, { name: "Colour", values: [["Black", "#111827"], ["White", "#f9fafb"]] }] },
  { category: "ap", row: ["Polo Shirt", 750, 440, "Urbanwear"], options: [{ name: "Size", values: [["S"], ["M"], ["L"], ["XL"]] }] },
  { category: "ap", row: ["Denim Jeans", 1450, 880, "Urbanwear"], options: [{ name: "Waist", values: [["30"], ["32"], ["34"], ["36"]] }] },
  { category: "ap", row: ["Baseball Cap", 350, 195], options: [{ name: "Colour", values: [["Black", "#111827"], ["Red", "#dc2626"], ["Blue", "#2563eb"]] }] },
  { category: "ap", row: ["Hoodie", 1650, 1030, "Urbanwear"], options: [{ name: "Size", values: [["S"], ["M"], ["L"], ["XL"]] }] },
  { category: "acc", row: ["Phone Case", 450, 210], options: [{ name: "Model", values: [["Model A"], ["Model B"], ["Model C"]] }] },
];

const SKU_PREFIX: Record<string, string> = { bev: "BEV", snk: "SNK", stp: "STP", hh: "HH", pc: "PC", st: "ST", ap: "AP", acc: "ACC" };

function slugOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function buildCatalogue() {
  const categories: DemoCategory[] = CATEGORY_LIST.map(([key, name, slug, reduced], index) => ({
    _id: demoId("category", index + 1),
    key,
    name,
    slug,
    order: index,
    taxGroupId: reduced ? REDUCED : null,
    isActive: true,
    productCount: 0,
  }));
  const categoryByKey = new Map(categories.map((category) => [category.key, category]));
  const brands: DemoBrand[] = BRAND_LIST.map(([name, slug], index) => ({
    _id: demoId("brand", index + 1),
    name,
    slug,
    order: index,
    isActive: true,
    productCount: 0,
  }));
  const brandByName = new Map(brands.map((brand) => [brand.name, brand]));
  const suppliers: DemoSupplier[] = SUPPLIER_LIST.map(({ city, ...supplier }, index) => ({
    _id: demoId("supplier", index + 1),
    ...supplier,
    address: { line1: `${10 + index * 7} Trade Avenue`, city, country: "BD" },
    isActive: true,
  }));
  const supplierByKey = new Map(suppliers.map((supplier) => [supplier.key, supplier]));

  const products: DemoProduct[] = [];
  const perCategory = new Map<string, number>();
  const base = (category: string, row: Row, unitId: string, extra: Partial<DemoProduct> = {}): DemoProduct => {
    const no = products.length + 1;
    const count = (perCategory.get(category) ?? 0) + 1;
    perCategory.set(category, count);
    const [name, price, cost, brand] = row;
    return {
      _id: demoId("product", no),
      no,
      name,
      kind: "stock",
      status: "active",
      sku: `${SKU_PREFIX[category]}-${String(count).padStart(3, "0")}`,
      categoryId: categoryByKey.get(category)!._id,
      brandId: brand ? brandByName.get(brand)!._id : null,
      unitId,
      chargeTax: true,
      trackStock: true,
      allowNegative: false,
      reorderLevel: unitId === KILO ? 25 : 10,
      defaultSupplierId: supplierByKey.get(CATEGORY_SUPPLIER[category]!)!._id,
      price,
      cost,
      options: [],
      variants: [],
      tags: [],
      ...extra,
    };
  };
  const withBarcode = (product: DemoProduct): DemoProduct => ({
    ...product,
    barcode: demoBarcode(product.no),
    barcodeFormat: "ean13",
    barcodeSource: "internal",
  });

  for (const key of ["bev", "snk"]) for (const row of PIECE_ROWS[key]!) products.push(withBarcode(base(key, row, PIECE)));
  for (const { row, byWeight } of STAPLES) {
    const scaleCode = row[0] === "Basmati Rice" ? "01234" : row[0] === "Miniket Rice" ? "01235" : undefined;
    products.push(withBarcode(base("stp", row, byWeight ? KILO : PIECE, byWeight ? { tags: ["loose"], ...(scaleCode ? { scaleCode } : {}) } : {})));
  }
  for (const key of ["hh", "pc", "st"]) for (const row of PIECE_ROWS[key]!) products.push(withBarcode(base(key, row, PIECE)));

  let variantNo = 0;
  for (const { category, row, options } of VARIANT_ROWS) {
    const product = base(category, row, PIECE, { reorderLevel: 4 });
    const optionDocs: DemoOption[] = options.map((option, optionIndex) => {
      const optionId = `opt-${product.no}-${optionIndex + 1}`;
      return {
        _id: optionId,
        name: option.name,
        position: optionIndex,
        values: option.values.map(([value, colorCode], valueIndex) => ({
          _id: `${optionId}-${valueIndex + 1}`,
          value,
          ...(colorCode ? { colorCode } : {}),
          position: valueIndex,
        })),
      };
    });
    // Every combination of the options, first option slowest.
    let combos: DemoVariant["optionValues"][] = [[]];
    for (const option of optionDocs) {
      combos = combos.flatMap((combo) =>
        option.values.map((value) => [
          ...combo,
          { optionId: option._id, optionName: option.name, valueId: value._id, value: value.value, ...(value.colorCode ? { colorCode: value.colorCode } : {}) },
        ]),
      );
    }
    product.options = optionDocs;
    product.variants = combos.map((optionValues, index) => {
      variantNo += 1;
      // Bigger sizes cost a little more; colours do not.
      const step = optionValues.some((entry) => entry.value === "XL" || entry.value === "36") ? 50 : 0;
      return {
        _id: demoId("variant", variantNo),
        sku: `${product.sku}-${optionValues.map((entry) => slugOf(entry.value).toUpperCase()).join("-")}`,
        barcode: demoBarcode(product.no, index + 1),
        barcodeFormat: "ean13",
        barcodeSource: "internal",
        price: product.price + step,
        cost: (product.cost ?? 0) + Math.round(step * 0.6),
        optionValues,
      };
    });
    products.push(product);
  }

  for (const row of PIECE_ROWS.acc!) {
    const phone = row[0] === "USB-C Cable 1m" ? { name: "Nova A15 Phone", sku: "PHONE-NOVA-A15" } : row[0] === "Fast Charger 20W" ? { name: "Orion C30 Phone", sku: "PHONE-ORION-C30" } : null;
    const serials = phone?.sku === "PHONE-NOVA-A15" ? [{ imei: "356938035643809", imei2: "356938035643817" }] : phone?.sku === "PHONE-ORION-C30" ? [{ imei: "352099001761481" }] : undefined;
    products.push(withBarcode(base("acc", phone ? [phone.name, row[1], row[2], row[3]] : row, PIECE, phone ? { sku: phone.sku, trackSerials: true, warrantyMonths: 12, demoSerials: serials } : {})));
  }

  // A service sold at the counter and the gift card the till sells.
  products.push(
    withBarcode({
      ...base("hh", ["Gift Wrapping", 50, 0], PIECE),
      kind: "service",
      trackStock: false,
      reorderLevel: undefined,
      defaultSupplierId: null,
      cost: undefined,
      sku: "SRV-WRAP",
    }),
  );
  // The gift card: any amount (price 0), never taxed, no stock, filed nowhere.
  products.push(
    withBarcode({
      ...base("hh", ["Gift Card", 0, 0], PIECE),
      kind: "gift_card",
      categoryId: null,
      brandId: null,
      chargeTax: false,
      trackStock: false,
      reorderLevel: undefined,
      defaultSupplierId: null,
      cost: undefined,
      sku: "GIFT-CARD",
    }),
  );

  // Two combos of the products above (docs/COMBO_PLAN.md): no stock, tax,
  // unit or cost of their own, their parts carry those. A fixed price, and a
  // multipack at a percent off its parts' price today.
  const named = (name: string) => products.find((product) => product.name === name)!;
  const comboProduct = (category: string, name: string, sku: string, price: number, settings: DemoCombo): DemoProduct =>
    withBarcode({
      ...base(category, [name, price, 0], PIECE),
      kind: "combo",
      brandId: null,
      unitId: null,
      trackStock: false,
      reorderLevel: undefined,
      defaultSupplierId: null,
      cost: undefined,
      sku,
      tags: ["combo"],
      combo: settings,
    });
  const part = (name: string, qty: number) => ({ productId: named(name)._id, variantId: null, qty });
  // Bought separately 5 × 160 + 2 × 185 + 2 × 135 = 1,440; the pack sells at 1,350.
  products.push(
    comboProduct("stp", "Family Pack", "COMBO-FAMILY", 1_350, {
      priceMode: "fixed",
      items: [part("Basmati Rice", 5), part("Soybean Oil 1L", 2), part("Red Lentils", 2)],
    }),
  );
  // Three soaps at 20% off: 3 × 55 = 165 → 132.
  const soaps = { priceMode: "percent_off" as const, percentOff: 20, items: [part("Bath Soap 100g", 3)] };
  const soapPrice = percentOffPrice(3 * named("Bath Soap 100g").price, soaps.percentOff, "BDT");
  products.push(comboProduct("pc", "Bath Soap 3-Pack", "COMBO-SOAP-3", soapPrice, soaps));

  for (const category of categories) {
    category.productCount = products.filter((product) => product.categoryId === category._id).length;
  }
  for (const brand of brands) {
    brand.productCount = products.filter((product) => product.brandId === brand._id).length;
  }
  return { categories, brands, suppliers, products };
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

const GROUPS: DemoCustomerGroup[] = [
  { _id: demoId("customerGroup", 1), name: "Regular", description: "Shops with us most weeks." },
  { _id: demoId("customerGroup", 2), name: "VIP", description: "Our best customers." },
  { _id: demoId("customerGroup", 3), name: "Business", description: "Offices and resellers buying on account." },
];

const CUSTOMER_NAMES = [
  "Abdul Karim", "Ayesha Siddiqua", "Rahim Uddin", "Fatema Begum", "Shakil Ahmed",
  "Nusrat Jahan", "Mahmudul Hasan", "Sharmin Akter", "Habibur Rahman", "Tahmina Khatun",
  "Jahid Hossain", "Rumana Afroz", "Kamrul Islam", "Sabina Yasmin", "Monir Hossain",
  "Farhana Rahman", "Shafiqul Alam", "Lipi Das", "Anwar Hossain", "Mitu Roy",
  "Rashed Khan", "Shirin Sultana", "Mizanur Rahman", "Popy Akter", "Sohel Rana",
  "Nasrin Sultana", "Arifur Rahman", "Moushumi Haque", "Belal Hossain", "Rokeya Begum",
  "Faisal Mahmud", "Sadia Islam", "Nazmul Huda", "Jannatul Ferdous", "Tariqul Islam",
  "Shapla Rani", "Hasan Mahmud", "Dilruba Yasmin", "Hope Foundation", "Bright Office Ltd",
];

/**
 * A birthday for every customer, spread so that every month has three or
 * four (a "Birthdays in …" segment is never empty, whatever month the seed
 * runs in); the year for a third of them. One was born on 29 February.
 */
function demoBirthday(no: number): DemoCustomer["birthday"] {
  if (no === 7) return { month: 2, day: 29 };
  return {
    month: ((no * 5) % 12) + 1,
    day: ((no * 11) % 28) + 1,
    ...(no % 3 === 1 ? { year: 1965 + ((no * 7) % 40) } : {}),
  };
}

/**
 * What each customer said about offers. Most agreed to SMS when they signed
 * up at the counter; a few were never asked; customer 11 later said no in the
 * shop. Most with an email agreed to email too; customer 33 later uses the
 * first campaign's unsubscribe link.
 */
function demoOffers(no: number, hasEmail: boolean): DemoCustomer["offers"] {
  return {
    sms: no % 6 === 4 ? "not_asked" : no === 11 ? "unsubscribed" : "subscribed",
    email: !hasEmail || no % 12 === 0 || no === 40 ? "not_asked" : no === 33 ? "unsubscribed" : "subscribed",
  };
}

/** A few customers read their messages in Bangla; the rest in the business's English. */
const BANGLA_READERS = [6, 13, 27, 34];

function buildCustomers(): DemoCustomer[] {
  return CUSTOMER_NAMES.map((name, index) => {
    const no = index + 1;
    const business = no >= 39;
    const vip = [2, 5, 9, 14, 21].includes(no);
    const first = name.split(" ")[0]!.toLowerCase();
    const hasEmail = no % 3 === 0 || business || vip;
    return {
      _id: demoId("customer", no),
      no,
      name,
      phone: demoPhone(no),
      ...(hasEmail ? { email: `${first}${no}@example.com` } : {}),
      ...(business ? { company: name } : {}),
      groupId: business ? GROUPS[2]!._id : vip ? GROUPS[1]!._id : no % 2 === 0 ? GROUPS[0]!._id : null,
      // The NGO buys tax-free (its exemption certificate is on file).
      taxExempt: no === 39,
      // Credit (sales on account) only for those the shop trusts with it.
      creditLimit: business ? 50_000 : vip || [3, 11, 17].includes(no) ? 10_000 : 0,
      tags: vip ? ["vip"] : business ? ["account"] : [],
      isActive: true,
      source: "backoffice",
      createdLocationId: no % 4 === 0 ? MALL : MAIN,
      birthday: demoBirthday(no),
      ...(BANGLA_READERS.includes(no) ? { language: "bn" } : {}),
      offers: demoOffers(no, hasEmail),
    };
  });
}

// ---------------------------------------------------------------------------
// Marketing (CRM P22)
// ---------------------------------------------------------------------------

/**
 * The default tiers' thresholds (500, 2000, 5000 points) take a real shop
 * years; the demo's month of trading at a point per 100 spent tops out near
 * 200. These put its best customers in Platinum and spread the rest, in the
 * default tiers' names and colours.
 */
const DEMO_TIERS: DemoTier[] = [
  { name: "Bronze", threshold: 0, multiplier: 1, colour: "red" },
  { name: "Silver", threshold: 25, multiplier: 1, colour: "slate" },
  { name: "Gold", threshold: 50, multiplier: 1, colour: "amber" },
  { name: "Platinum", threshold: 100, multiplier: 1, colour: "violet" },
];

const TEMPLATES: DemoTemplate[] = [
  {
    key: "weekend",
    name: "Weekend offer for Platinum",
    content: {
      en: {
        sms: "Dear {first_name}, as our {tier} member you get 10% off everything this weekend. Show code PLAT10 at the till.",
        emailSubject: "{first_name}, 10% off for you this weekend",
        emailBody:
          "As one of our {tier} members, you get 10% off everything you buy this Friday and Saturday.\n\n" +
          "Show the code PLAT10 at the till. It works once, on any purchase.\n\n" +
          "You also have {points} points with us: spend them on the same visit.",
      },
      bn: {
        sms: "প্রিয় {first_name}, আমাদের {tier} সদস্য হিসেবে এই সপ্তাহান্তে সব কেনাকাটায় ১০% ছাড়। কাউন্টারে PLAT10 কোডটি দেখান।",
        emailSubject: "{first_name}, এই সপ্তাহান্তে আপনার জন্য ১০% ছাড়",
        emailBody:
          "আমাদের {tier} সদস্য হিসেবে এই শুক্র আর শনিবার সব কেনাকাটায় আপনি ১০% ছাড় পাবেন।\n\n" +
          "কাউন্টারে PLAT10 কোডটি দেখান। যেকোনো একটি কেনাকাটায় একবার চলবে।\n\n" +
          "আপনার কাছে আমাদের {points} পয়েন্টও আছে: একই দিনে সেগুলোও খরচ করতে পারেন।",
      },
    },
  },
  {
    key: "fresh",
    name: "Fresh this week",
    content: {
      en: {
        sms: "Hello {first_name}, fresh fruit, new snacks and household deals are in this week. See you soon!",
        emailSubject: "New in this week at {business}",
        emailBody:
          "Hello {first_name},\n\n" +
          "Fresh fruit, new snacks and good deals on household goods are in this week.\n\n" +
          "Come and have a look: we are open every day from 10 in the morning. Questions? Call us on {business_phone}.",
      },
      bn: {
        sms: "{first_name}, এই সপ্তাহে এসেছে তাজা ফল, নতুন স্ন্যাকস আর ঘরের জিনিসে ভালো ছাড়। শিগগিরই দেখা হবে!",
        emailSubject: "{business}-এ এই সপ্তাহে নতুন কী এসেছে",
        emailBody:
          "{first_name}, শুভেচ্ছা নেবেন।\n\n" +
          "এই সপ্তাহে এসেছে তাজা ফল, নতুন স্ন্যাকস আর ঘরের জিনিসে ভালো ছাড়।\n\n" +
          "একবার ঘুরে যান: আমরা প্রতিদিন সকাল ১০টা থেকে খোলা। কিছু জানার থাকলে ফোন করুন {business_phone} নম্বরে।",
      },
    },
  },
  {
    key: "birthday",
    name: "Happy birthday",
    content: {
      en: {
        sms: "Happy birthday, {first_name}! Come by this week for a small treat from all of us.",
        emailSubject: "Happy birthday, {first_name}!",
        emailBody: "Everyone at {business} wishes you a very happy birthday.\n\nCome by this week and ask at the till for a small treat from us.",
      },
      bn: {
        sms: "শুভ জন্মদিন, {first_name}! এই সপ্তাহে একবার আসুন, আমাদের সবার পক্ষ থেকে ছোট্ট একটা উপহার আছে।",
        emailSubject: "শুভ জন্মদিন, {first_name}!",
        emailBody: "{business}-এর সবার পক্ষ থেকে আপনাকে জন্মদিনের অনেক শুভেচ্ছা।\n\nএই সপ্তাহে একবার আসুন, কাউন্টারে বললেই আমাদের ছোট্ট উপহারটি পাবেন।",
      },
    },
  },
];

const SEGMENTS: DemoSegment[] = [
  // The plan's "sleeping Gold+" (CRM §4.7) at two weeks: the demo's history is a month long.
  { key: "sleepingGold", name: "Sleeping Gold and up", rules: { tiers: ["Gold", "Platinum"], lastPurchase: { when: "more_than", days: 14 } } },
  { key: "birthdays", name: "Birthdays this month", rules: {}, birthdayThisMonth: true },
];

const PROMOTIONS: DemoMarketing["promotions"] = [
  { key: "happyHour", name: "Friday drink happy hour", type: "quantity", receiptLabel: "Happy hour", productName: "Cola 250ml Can", rules: { minQty: 2, off: { type: "percent", value: 10 } }, schedule: { days: [5], from: "17:00", to: "19:00" } },
  { key: "riceValue", name: "Basmati rice value price", type: "price", receiptLabel: "Rice value price", productName: "Basmati Rice", rules: { percentOff: 5 } },
];

const FEEDBACK: DemoMarketing["feedback"] = [
  { customerNo: 2, rating: 5, comment: "Quick service and everything was easy to find." },
  { customerNo: 11, rating: 2, comment: "The item I wanted was out of stock." },
  { customerNo: 21, rating: 4, comment: "Helpful cashier." },
];

const FOLLOW_UPS: DemoMarketing["followUps"] = [
  { customerNo: 11, title: "Call about the low feedback", dueAfterDays: 1 },
  { customerNo: 39, title: "Call about the outstanding balance", dueAfterDays: 2 },
  { customerNo: 40, title: "Check the quotation follow-up", dueAfterDays: 4 },
];

const COUPONS: DemoCoupon[] = [
  {
    key: "plat10",
    code: "PLAT10",
    name: "Platinum 10% off",
    type: "percent",
    value: 10,
    minSpend: 0,
    maxDiscount: 500,
    perCustomerLimit: 1,
    endsAfterDays: 30,
    eligibility: { tiers: ["Platinum"] },
  },
];

const CAMPAIGNS: DemoCampaign[] = [
  { key: "fresh", name: "Fresh this week", channels: ["sms", "email"], template: "fresh", audience: { everyone: true }, at: 0.45, hhmm: "11:00" },
  // Its day is the first from `at` on with a few Platinum customers (demo-history.ts).
  {
    key: "weekend",
    name: "Platinum weekend offer",
    channels: ["sms", "email"],
    template: "weekend",
    audience: { rules: { tiers: ["Platinum"] } },
    at: 0.7,
    hhmm: "10:30",
  },
];

function buildMarketing(): DemoMarketing {
  return {
    tiers: DEMO_TIERS.map((tier) => ({ ...tier })),
    templates: TEMPLATES.map((template) => ({
      ...template,
      content: { en: { ...template.content.en }, bn: { ...template.content.bn } },
    })),
    segments: SEGMENTS.map(({ rules, ...segment }) => ({
      ...segment,
      rules: {
        ...(rules.tiers ? { tiers: [...rules.tiers] } : {}),
        ...(rules.lastPurchase ? { lastPurchase: { ...rules.lastPurchase } } : {}),
      },
    })),
    coupons: COUPONS.map((coupon) => ({ ...coupon, eligibility: { tiers: [...coupon.eligibility.tiers] } })),
    campaigns: CAMPAIGNS.map((campaign) => ({
      ...campaign,
      channels: [...campaign.channels],
      audience: "rules" in campaign.audience ? { rules: { tiers: [...campaign.audience.rules.tiers] } } : { everyone: true },
    })),
    promotions: PROMOTIONS.map((promotion) => ({ ...promotion, rules: structuredClone(promotion.rules), ...(promotion.schedule ? { schedule: { ...promotion.schedule, days: [...promotion.schedule.days] } } : {}) })),
    feedback: FEEDBACK.map((feedback) => ({ ...feedback })),
    followUps: FOLLOW_UPS.map((task) => ({ ...task })),
  };
}

/** The demo business, the same on every call. */
export function demoShop(): DemoShop {
  const { categories, brands, suppliers, products } = buildCatalogue();
  return {
    business: {
      name: "Demo Shop",
      email: "hello@demo-shop.example.com",
      phone: demoPhone(100),
      address: "12 Lake Road, Dhaka 1205",
      currency: "BDT",
      timezone: "Asia/Dhaka",
      // Bangladesh's financial year starts on 1 July.
      fiscalYearStart: { month: 7, day: 1 },
      pricesIncludeTax: true,
    },
    locations: LOCATIONS.map((location) => ({ ...location })),
    registers: REGISTERS.map((register) => ({ ...register })),
    // It has no token or pairing code. The seed adds historical orders through
    // the staff flow; customers cannot place a live one until a real device is paired.
    kiosks: [{ _id: BAKERY_KIOSK, locationId: MAIN, name: "Bakery kiosk", kind: "order", categoryIds: [], defaultLocale: "en", active: true }],
    users: USERS.map((user) => ({ ...user, locationIds: [...user.locationIds], registerIds: [...user.registerIds] })),
    categories,
    brands,
    units: UNITS.map((unit) => ({ ...unit })),
    taxRates: TAX_RATES.map((rate) => ({ ...rate })),
    taxGroups: TAX_GROUPS.map((group) => ({ ...group, components: group.components.map((component) => ({ ...component })) })),
    products,
    suppliers,
    customerGroups: GROUPS.map((group) => ({ ...group })),
    customers: buildCustomers(),
    defaultTaxGroupId: STANDARD,
    marketing: buildMarketing(),
  };
}

/** Ids other modules name directly. */
export const DEMO_IDS = {
  main: MAIN,
  mall: MALL,
  registers: { r1: R1, r2: R2, k1: K1 },
  kiosks: { bakery: BAKERY_KIOSK },
  units: { piece: PIECE, kilo: KILO },
  taxGroups: { standard: STANDARD, reduced: REDUCED },
} as const;
