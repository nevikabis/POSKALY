import { isRecord } from "@/lib/utils";
import { MAX_DENOMINATIONS, normalizeDenominations } from "@/lib/pos/denominations";
import {
  addProblem,
  has,
  readBoolean,
  readInteger,
  readText,
  requireBoolean,
  requireInteger,
  type SectionProblems,
} from "./shared";

/**
 * Settings → POS: how the till behaves. Ported from main-app's POS settings
 * tab (version-3.1) and re-homed: who may sell is the `pos.access`
 * permission now, the ways to pay and deposits moved to Settings → Tenders,
 * the order-number prefix to Settings → Numbering (and each register's own
 * receipt prefix), and the default counter to the register a device picks.
 *
 * Client-safe: the till reads these through the cached page while offline,
 * so every reader falls back to the default on a missing or malformed value
 * rather than to "never" or "forever".
 */

/** Hours a register may sell offline after the server last authenticated it. */
export const POS_OFFLINE_HOURS = { min: 1, max: 72, default: 12 } as const;
/** Minutes of no input before the till locks for a PIN; 0 never locks. */
export const POS_IDLE_LOCK_MINUTES = { min: 0, max: 240, default: 0 } as const;
/** The largest discount a cashier holding `pos.discount` may give, as a share of the line or cart. */
export const POS_DISCOUNT_CAP_PERCENT = { min: 0, max: 100, default: 100 } as const;
export const POS_SOUND_VOLUME = { min: 0, max: 100, default: 50 } as const;
/** BT port wave 3 (posmic BT W2 Wholesale, D-764): "Credit hold" days, the oldest due past which credit is held. */
export const POS_CREDIT_HOLD_DAYS = { min: 1, max: 3650, default: 90 } as const;
/**
 * The most products one view of the till (All, a category, a search) shows as
 * it is scrolled: any number the business picks; 0 shows them all.
 */
export const POS_GRID_PRODUCTS = { min: 0, max: 1_000_000, default: 0 } as const;
/** Kiosk ordering bounds: placement snapshots these values, so later saves do not move old deadlines. */
export const KIOSK_EXPIRY_MINUTES = { min: 5, max: 240, default: 30 } as const;
export const KIOSK_MAX_OPEN_PER_KIOSK = { min: 1, max: 200, default: 30 } as const;
export const KIOSK_IDLE_SECONDS = { min: 30, max: 600, default: 90 } as const;
export const KIOSK_TICKET_FOOTER_MAX_LENGTH = 200;
export const KIOSK_HANDOVER_MODES = ["at_payment", "separate"] as const;
export type KioskHandoverSetting = (typeof KIOSK_HANDOVER_MODES)[number];
/** The quick keys a till shows first (main-app F10's ceiling). */
export const MAX_QUICK_KEYS = 60;

/**
 * Who arranges the quick keys at the till: they are this section's
 * (`pos.quickKeys`, one list for every register), so the section's own key.
 * main-app gave them to the seats that manage the POS; `pos.discount`, which
 * T1 first mapped them to, is a cashier's too in the ERP's presets (Q1).
 */
export const QUICK_KEYS_PERMISSION = "settings.pos";

/**
 * Selling past zero at the till (D-E8): `product` lets only a product that
 * allows it go negative; `allow` lets every tracked product. Either way the
 * oversell is reported. The back office always refuses.
 */
export const OVERSELL_POLICIES = ["product", "allow"] as const;
export type OversellPolicy = (typeof OVERSELL_POLICIES)[number];

/**
 * G12: whether a sale names its salesperson (the one who sold on the floor,
 * not always the cashier): not asked, asked, or needed before payment. The
 * back office sale form follows the same setting.
 */
export const SALESPERSON_MODES = ["off", "optional", "required"] as const;
export type SalespersonMode = (typeof SALESPERSON_MODES)[number];

export function isSalespersonMode(value: unknown): value is SalespersonMode {
  return typeof value === "string" && (SALESPERSON_MODES as readonly string[]).includes(value);
}

export const POS_SOUND_KEYS = ["addToCart", "payment", "orderComplete", "error"] as const;
export type PosSoundKey = (typeof POS_SOUND_KEYS)[number];

export interface PosSoundSettings extends Record<PosSoundKey, boolean> {
  enabled: boolean;
  volume: number;
}

/** Settings → POS → Kiosk ordering. The enabled switch gates only new intake. */
export interface KioskOrderingSettings {
  enabled: boolean;
  expiryMinutes: number;
  maxOpenPerKiosk: number;
  handover: KioskHandoverSetting;
  printTicket: boolean;
  idleSeconds: number;
  ticketFooter: string;
}

export interface PosSettings {
  /** The till sells only while a register session is open (T1's F5). */
  requireOpenRegister: boolean;
  /** Product ids, in the order the till shows them; T1 reads them through the catalogue. */
  quickKeys: string[];
  /** Kick the drawer open on a cash tender, where the register has one (`shouldKickDrawer`). */
  openCashDrawer: boolean;
  discountCapPercent: number;
  /** The most products one view of the grid shows as it is scrolled (POS_GRID_PRODUCTS); 0 shows them all. */
  gridProducts: number;
  offlineHours: number;
  sounds: PosSoundSettings;
  oversellPolicy: OversellPolicy;
  /** G12: whether a sale names its salesperson. */
  salespersonMode: SalespersonMode;
  idleLockMinutes: number;
  /** Whether the till offers to send the receipt; each also needs its channel set up. */
  receiptSending: { email: boolean; sms: boolean };
  /** Print the slip as soon as a sale completes. */
  printedReceipts: boolean;
  /** BT port wave 0: shared-feature switches (lib/business-type/type-defaults.ts); credit hold days with the hold.*/
  weighingTare: boolean;
  giftReceipts: boolean;
  warrantyCards: boolean;
  crossSell: boolean;
  /** BT port wave 4: repair job cards (the shared `jobs` feature: Service jobs in the menu). */
  serviceJobs: boolean;
  /** 2026-12-10: installment selling (the shared `installments` feature: Installments in the menu, the till step). */
  installments: boolean;
  priceFloor: boolean;
  /** BT port wave 2: Settings → POS "Price lists" (posmic plan feature sales.price_lists). */
  priceLists: boolean;
  /** BT port wave 3 (posmic plan feature `crm.b2b_portal`): company customers sign in to order, approve and pay. */
  b2bPortal: boolean;
  /** BT port wave 6: Settings → POS "Memberships and packages" (posmic plan feature sales.memberships). */
  memberships: boolean;
  tradeTypes: boolean;
  creditHold: boolean;
  creditNotes: boolean;
  creditHoldDays: number;
  /**
   * Shift R2: the notes and coins a drawer is counted in, largest first.
   * Empty takes the built-in list for the business's currency
   * (`denominationsFor`, lib/pos/denominations.ts).
   */
  denominations: number[];
  /**
   * Shift R4 (G7): a closing count is blind: the till hides what the drawer
   * should hold until it is counted, from seats without `pos.view_expected_cash`.
   */
  blindClose: boolean;
  /**
   * Shift R4 (G8): a close whose count is off by more than this needs a note
   * and someone holding `pos.approve_variance` (their PIN at the till). 0 asks
   * no one.
   */
  varianceApprovalLimit: number;
  /**
   * Shift R6 (G9): the float a new shift starts from when the last one left
   * nothing to go by (0: none), and the most a drawer opens with before it
   * needs a note (0: no limit).
   */
  defaultFloat: number;
  maxFloat: number;
  /**
   * The promotion banners the till's Aisle layout shows over the totals, one
   * after another: uploaded images' addresses, in order. Empty shows none.
   */
  adImages: string[];
  /** CRM 2 P43: how the business's scale prints its label barcodes; off, a barcode is looked up as today. */
  scaleBarcodes: ScaleBarcodeSettings;
  kiosk: KioskOrderingSettings;
}

/**
 * CRM 2 P43: a scale's label barcode: one of `prefixes` (GS1 keeps 20–29 for
 * a shop's own codes), the item's code (`itemDigits` long, the product's
 * `scale_code`), the value (`valueDigits` long: the weight, or the price, with
 * `decimals` places), then the check digit. 12 or 13 digits in all (UPC-A or
 * EAN-13). lib/barcode/scale-barcode.ts reads it (X1-F).
 */
export interface ScaleBarcodeSettings {
  enabled: boolean;
  prefixes: string[];
  itemDigits: number;
  valueDigits: number;
  mode: ScaleBarcodeMode;
  decimals: number;
}

export const SCALE_BARCODE_MODES = ["weight", "price"] as const;
export type ScaleBarcodeMode = (typeof SCALE_BARCODE_MODES)[number];

export const SCALE_BARCODE_BOUNDS = {
  prefixes: 10,
  prefixDigits: { min: 1, max: 3 },
  itemDigits: { min: 3, max: 6, default: 5 },
  valueDigits: { min: 3, max: 6, default: 5 },
  /** Weight: 3 (grams in a kilo); price: 2 (cents). */
  decimals: { min: 0, max: 4, default: 3 },
  /** UPC-A and EAN-13. */
  lengths: [12, 13],
} as const;

/** The longest image address Settings → POS keeps (the receipt logo's limit). */
export const POS_AD_IMAGE_URL_MAX = 2048;
/** The most promotion banners the till turns through. */
export const POS_AD_IMAGES_MAX = 10;
/**
 * Promotion banners are put away for now: the till shows none and Settings → POS
 * offers none, while the code and any stored list stay. `true` brings both back.
 */
export const POS_PROMO_BANNERS_ENABLED = false;
/** What a promotion banner may be uploaded as. */
export const POS_AD_IMAGE_FORMATS = ["png", "jpg", "jpeg", "webp"] as const;
export const POS_AD_IMAGE_MAX_MB = 5;

/** The largest variance limit Settings → POS takes. */
export const POS_VARIANCE_LIMIT_MAX = 1_000_000_000;

export const DEFAULT_POS_SETTINGS: PosSettings = {
  requireOpenRegister: false,
  quickKeys: [],
  openCashDrawer: false,
  discountCapPercent: POS_DISCOUNT_CAP_PERCENT.default,
  gridProducts: POS_GRID_PRODUCTS.default,
  offlineHours: POS_OFFLINE_HOURS.default,
  sounds: {
    enabled: true,
    volume: POS_SOUND_VOLUME.default,
    addToCart: true,
    payment: true,
    orderComplete: true,
    error: true,
  },
  oversellPolicy: "product",
  salespersonMode: "off",
  idleLockMinutes: POS_IDLE_LOCK_MINUTES.default,
  receiptSending: { email: true, sms: false },
  printedReceipts: false,
  weighingTare: false,
  giftReceipts: false,
  warrantyCards: false,
  crossSell: false,
  serviceJobs: false,
  installments: false,
  priceFloor: false,
  priceLists: false,
  b2bPortal: false,
  memberships: false,
  tradeTypes: false,
  creditHold: false,
  creditNotes: false,
  creditHoldDays: POS_CREDIT_HOLD_DAYS.default,
  denominations: [],
  blindClose: false,
  varianceApprovalLimit: 0,
  defaultFloat: 0,
  maxFloat: 0,
  adImages: [],
  scaleBarcodes: {
    enabled: false,
    prefixes: ["20", "21", "22", "23", "24", "25", "26", "27", "28", "29"],
    itemDigits: SCALE_BARCODE_BOUNDS.itemDigits.default,
    valueDigits: SCALE_BARCODE_BOUNDS.valueDigits.default,
    mode: "weight",
    decimals: SCALE_BARCODE_BOUNDS.decimals.default,
  },
  kiosk: {
    enabled: false,
    expiryMinutes: KIOSK_EXPIRY_MINUTES.default,
    maxOpenPerKiosk: KIOSK_MAX_OPEN_PER_KIOSK.default,
    handover: "at_payment",
    printTicket: true,
    idleSeconds: KIOSK_IDLE_SECONDS.default,
    ticketFooter: "",
  },
};

function isScaleBarcodeMode(value: unknown): value is ScaleBarcodeMode {
  return typeof value === "string" && (SCALE_BARCODE_MODES as readonly string[]).includes(value);
}

/** Digit strings of one length, each once, at most SCALE_BARCODE_BOUNDS.prefixes; null when the list is not that. */
function readScalePrefixes(values: unknown): string[] | null {
  if (!Array.isArray(values) || values.length === 0 || values.length > SCALE_BARCODE_BOUNDS.prefixes) return null;
  const { min, max } = SCALE_BARCODE_BOUNDS.prefixDigits;
  const kept: string[] = [];
  for (const value of values) {
    const prefix = typeof value === "string" ? value.trim() : "";
    if (!/^\d+$/.test(prefix) || prefix.length < min || prefix.length > max) return null;
    if (kept.length > 0 && prefix.length !== kept[0]!.length) return null;
    if (!kept.includes(prefix)) kept.push(prefix);
  }
  return kept;
}

/** Whether the parts add up to a UPC-A or an EAN-13 with its check digit. */
function scaleBarcodeLengthFits(prefixLength: number, itemDigits: number, valueDigits: number): boolean {
  return (SCALE_BARCODE_BOUNDS.lengths as readonly number[]).includes(prefixLength + itemDigits + valueDigits + 1);
}

/** The scale label settings as stored; a layout that does not add up reads as the default one, switched as stored. */
export function normalizeScaleBarcodes(raw: unknown): ScaleBarcodeSettings {
  const stored = isRecord(raw) ? raw : {};
  const d = DEFAULT_POS_SETTINGS.scaleBarcodes;
  const prefixes = readScalePrefixes(stored.prefixes) ?? d.prefixes;
  const itemDigits = readInteger(stored.itemDigits, SCALE_BARCODE_BOUNDS.itemDigits);
  const valueDigits = readInteger(stored.valueDigits, SCALE_BARCODE_BOUNDS.valueDigits);
  const fits = scaleBarcodeLengthFits(prefixes[0]!.length, itemDigits, valueDigits);
  return {
    enabled: readBoolean(stored.enabled, d.enabled),
    prefixes: [...(fits ? prefixes : d.prefixes)],
    itemDigits: fits ? itemDigits : d.itemDigits,
    valueDigits: fits ? valueDigits : d.valueDigits,
    mode: isScaleBarcodeMode(stored.mode) ? stored.mode : d.mode,
    decimals: readInteger(stored.decimals, SCALE_BARCODE_BOUNDS.decimals),
  };
}

function readVarianceLimit(value: unknown): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return Math.min(POS_VARIANCE_LIMIT_MAX, Math.round(amount * 100) / 100);
}

/**
 * The stored list, cleaned up without knowing the currency: two decimals at
 * most (what `quantizeToCurrency` keeps), each once, largest first. The till
 * cleans it again for the currency it sells in.
 */
function readDenominations(values: unknown): number[] {
  return normalizeDenominations(values, "USD");
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/** A web address or an uploaded file's path, as the receipt logo takes. */
export function isAdImageUrl(value: string): boolean {
  return /^(https?:\/\/|\/)/i.test(value);
}

/**
 * The stored banners: image addresses, each once, at most POS_AD_IMAGES_MAX,
 * in order. A business that saved the one advertisement this list replaced
 * (`adImageUrl`) keeps it as the first banner.
 */
export function readAdImages(values: unknown, legacyUrl?: unknown): string[] {
  const list = Array.isArray(values) ? values : typeof legacyUrl === "string" ? [legacyUrl] : [];
  const kept: string[] = [];
  for (const value of list) {
    const url = readText(value, POS_AD_IMAGE_URL_MAX);
    if (url && isAdImageUrl(url) && !kept.includes(url)) kept.push(url);
    if (kept.length === POS_AD_IMAGES_MAX) break;
  }
  return kept;
}

function isOversellPolicy(value: unknown): value is OversellPolicy {
  return typeof value === "string" && (OVERSELL_POLICIES as readonly string[]).includes(value);
}

function isKioskHandoverSetting(value: unknown): value is KioskHandoverSetting {
  return typeof value === "string" && (KIOSK_HANDOVER_MODES as readonly string[]).includes(value);
}

/** Valid product ids, each once, at most MAX_QUICK_KEYS, in the order given. */
export function normalizeQuickKeys(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const kept: string[] = [];
  for (const value of values) {
    const id = String(value ?? "").trim().toLowerCase();
    if (OBJECT_ID.test(id) && !kept.includes(id)) kept.push(id);
    if (kept.length === MAX_QUICK_KEYS) break;
  }
  return kept;
}

export function normalizePosSettings(raw: unknown): PosSettings {
  const stored = isRecord(raw) ? raw : {};
  const defaults = DEFAULT_POS_SETTINGS;
  const sounds = isRecord(stored.sounds) ? stored.sounds : {};
  const sending = isRecord(stored.receiptSending) ? stored.receiptSending : {};
  const kiosk = isRecord(stored.kiosk) ? stored.kiosk : {};
  return {
    requireOpenRegister: readBoolean(stored.requireOpenRegister, defaults.requireOpenRegister),
    quickKeys: normalizeQuickKeys(stored.quickKeys),
    openCashDrawer: readBoolean(stored.openCashDrawer, defaults.openCashDrawer),
    discountCapPercent: readInteger(stored.discountCapPercent, POS_DISCOUNT_CAP_PERCENT),
    gridProducts: readInteger(stored.gridProducts, POS_GRID_PRODUCTS),
    offlineHours: readInteger(stored.offlineHours, POS_OFFLINE_HOURS),
    sounds: {
      enabled: readBoolean(sounds.enabled, defaults.sounds.enabled),
      volume: readInteger(sounds.volume, POS_SOUND_VOLUME),
      addToCart: readBoolean(sounds.addToCart, true),
      payment: readBoolean(sounds.payment, true),
      orderComplete: readBoolean(sounds.orderComplete, true),
      error: readBoolean(sounds.error, true),
    },
    oversellPolicy: isOversellPolicy(stored.oversellPolicy) ? stored.oversellPolicy : defaults.oversellPolicy,
    salespersonMode: isSalespersonMode(stored.salespersonMode) ? stored.salespersonMode : defaults.salespersonMode,
    idleLockMinutes: readInteger(stored.idleLockMinutes, POS_IDLE_LOCK_MINUTES),
    receiptSending: {
      email: readBoolean(sending.email, defaults.receiptSending.email),
      sms: readBoolean(sending.sms, defaults.receiptSending.sms),
    },
    printedReceipts: readBoolean(stored.printedReceipts, defaults.printedReceipts),
    denominations: readDenominations(stored.denominations),
    blindClose: readBoolean(stored.blindClose, defaults.blindClose),
    weighingTare: readBoolean(stored.weighingTare, defaults.weighingTare),
    giftReceipts: readBoolean(stored.giftReceipts, defaults.giftReceipts),
    warrantyCards: readBoolean(stored.warrantyCards, defaults.warrantyCards),
    crossSell: readBoolean(stored.crossSell, defaults.crossSell),
    serviceJobs: readBoolean(stored.serviceJobs, defaults.serviceJobs),
    installments: readBoolean(stored.installments, defaults.installments),
    priceFloor: readBoolean(stored.priceFloor, defaults.priceFloor),
    priceLists: readBoolean(stored.priceLists, defaults.priceLists),
    b2bPortal: readBoolean(stored.b2bPortal, defaults.b2bPortal),
    memberships: readBoolean(stored.memberships, defaults.memberships),
    tradeTypes: readBoolean(stored.tradeTypes, defaults.tradeTypes),
    creditHold: readBoolean(stored.creditHold, defaults.creditHold),
    creditNotes: readBoolean(stored.creditNotes, defaults.creditNotes),
    creditHoldDays: typeof stored.creditHoldDays === "number" && stored.creditHoldDays >= POS_CREDIT_HOLD_DAYS.min && stored.creditHoldDays <= POS_CREDIT_HOLD_DAYS.max ? Math.round(stored.creditHoldDays) : defaults.creditHoldDays,
    varianceApprovalLimit: readVarianceLimit(stored.varianceApprovalLimit),
    defaultFloat: readVarianceLimit(stored.defaultFloat),
    maxFloat: readVarianceLimit(stored.maxFloat),
    adImages: readAdImages(stored.adImages, stored.adImageUrl),
    scaleBarcodes: normalizeScaleBarcodes(stored.scaleBarcodes),
    kiosk: {
      enabled: readBoolean(kiosk.enabled, defaults.kiosk.enabled),
      expiryMinutes: readInteger(kiosk.expiryMinutes, KIOSK_EXPIRY_MINUTES),
      maxOpenPerKiosk: readInteger(kiosk.maxOpenPerKiosk, KIOSK_MAX_OPEN_PER_KIOSK),
      handover: isKioskHandoverSetting(kiosk.handover) ? kiosk.handover : defaults.kiosk.handover,
      printTicket: readBoolean(kiosk.printTicket, defaults.kiosk.printTicket),
      idleSeconds: readInteger(kiosk.idleSeconds, KIOSK_IDLE_SECONDS),
      ticketFooter: readText(kiosk.ticketFooter, KIOSK_TICKET_FOOTER_MAX_LENGTH),
    },
  };
}

/** Validates a Settings → POS save in place. */
export function posProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  for (const key of ["requireOpenRegister", "openCashDrawer", "printedReceipts", "blindClose"]) {
    requireBoolean(data, key, problems, `pos.${key}`);
  }
  requireInteger(data, "discountCapPercent", POS_DISCOUNT_CAP_PERCENT, problems, "pos.discountCapPercent");
  requireInteger(data, "gridProducts", POS_GRID_PRODUCTS, problems, "pos.gridProducts");
  requireInteger(data, "offlineHours", POS_OFFLINE_HOURS, problems, "pos.offlineHours");
  requireInteger(data, "idleLockMinutes", POS_IDLE_LOCK_MINUTES, problems, "pos.idleLockMinutes");
  if (has(data, "oversellPolicy") && !isOversellPolicy(data.oversellPolicy)) {
    addProblem(problems, "pos.oversellPolicy", "Unknown oversell policy");
  }
  if (has(data, "salespersonMode") && !isSalespersonMode(data.salespersonMode)) {
    addProblem(problems, "pos.salespersonMode", "Choose off, optional or required");
  }
  if (has(data, "quickKeys")) {
    const values = data.quickKeys;
    if (!Array.isArray(values)) {
      addProblem(problems, "pos.quickKeys", "Quick keys are a list of products");
    } else if (values.length > MAX_QUICK_KEYS) {
      addProblem(problems, "pos.quickKeys", `A POS holds up to ${MAX_QUICK_KEYS} quick keys`);
    } else if (values.some((value) => !OBJECT_ID.test(String(value ?? "")))) {
      addProblem(problems, "pos.quickKeys", "A quick key names a product that does not exist");
    } else {
      data.quickKeys = normalizeQuickKeys(values);
    }
  }
  if (has(data, "sounds")) {
    const sounds = data.sounds;
    if (!isRecord(sounds)) {
      addProblem(problems, "pos.sounds", "Sounds must be switches and a volume");
    } else {
      for (const key of ["enabled", ...POS_SOUND_KEYS]) {
        requireBoolean(sounds, key, problems, `pos.sounds.${key}`);
      }
      requireInteger(sounds, "volume", POS_SOUND_VOLUME, problems, "pos.sounds.volume");
    }
  }
  if (has(data, "receiptSending")) {
    const sending = data.receiptSending;
    if (!isRecord(sending)) {
      addProblem(problems, "pos.receiptSending", "Receipt sending must be switches");
    } else {
      requireBoolean(sending, "email", problems, "pos.receiptSending.email");
      requireBoolean(sending, "sms", problems, "pos.receiptSending.sms");
    }
  }
  if (has(data, "denominations")) {
    const values = data.denominations;
    if (!Array.isArray(values) || values.some((value) => typeof value !== "number" || !Number.isFinite(value) || value <= 0)) {
      addProblem(problems, "pos.denominations", "Notes and coins are amounts more than zero");
    } else if (values.length > MAX_DENOMINATIONS) {
      addProblem(problems, "pos.denominations", `List at most ${MAX_DENOMINATIONS} notes and coins`);
    } else {
      data.denominations = readDenominations(values);
    }
  }
  if (has(data, "varianceApprovalLimit")) {
    const value = data.varianceApprovalLimit;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > POS_VARIANCE_LIMIT_MAX) {
      addProblem(problems, "pos.varianceApprovalLimit", "The limit is an amount, 0 or more");
    } else {
      data.varianceApprovalLimit = readVarianceLimit(value);
    }
  }
  // Shift R6: amounts, 0 or more, like the variance limit.
  for (const key of ["defaultFloat", "maxFloat"] as const) {
    if (!has(data, key)) continue;
    const value = data[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > POS_VARIANCE_LIMIT_MAX) {
      addProblem(problems, `pos.${key}`, "Enter an amount, 0 or more");
    } else {
      data[key] = readVarianceLimit(value);
    }
  }
  if (has(data, "adImages")) {
    const values = data.adImages;
    if (!Array.isArray(values) || values.some((value) => typeof value !== "string" || value.trim().length > POS_AD_IMAGE_URL_MAX || !isAdImageUrl(value.trim()))) {
      addProblem(problems, "pos.adImages", "Promotion banners are uploaded images");
    } else if (values.length > POS_AD_IMAGES_MAX) {
      addProblem(problems, "pos.adImages", `The POS turns through up to ${POS_AD_IMAGES_MAX} promotion banners`);
    } else {
      data.adImages = readAdImages(values);
    }
  }
  // CRM 2 P43: the scale label's layout, whole.
  if (has(data, "scaleBarcodes")) {
    const scale = data.scaleBarcodes;
    if (!isRecord(scale)) {
      addProblem(problems, "pos.scaleBarcodes", "Scale barcodes are a switch and a label layout");
    } else {
      requireBoolean(scale, "enabled", problems, "pos.scaleBarcodes.enabled");
      requireInteger(scale, "itemDigits", SCALE_BARCODE_BOUNDS.itemDigits, problems, "pos.scaleBarcodes.itemDigits");
      requireInteger(scale, "valueDigits", SCALE_BARCODE_BOUNDS.valueDigits, problems, "pos.scaleBarcodes.valueDigits");
      requireInteger(scale, "decimals", SCALE_BARCODE_BOUNDS.decimals, problems, "pos.scaleBarcodes.decimals");
      if (has(scale, "mode") && !isScaleBarcodeMode(scale.mode)) {
        addProblem(problems, "pos.scaleBarcodes.mode", "The value on the label is a weight or a price");
      }
      const prefixes = has(scale, "prefixes") ? readScalePrefixes(scale.prefixes) : DEFAULT_POS_SETTINGS.scaleBarcodes.prefixes;
      if (!prefixes) {
        addProblem(
          problems,
          "pos.scaleBarcodes.prefixes",
          `Give one to ${SCALE_BARCODE_BOUNDS.prefixes} prefixes of ${SCALE_BARCODE_BOUNDS.prefixDigits.min} to ${SCALE_BARCODE_BOUNDS.prefixDigits.max} digits, all the same length`,
        );
      } else if (has(scale, "prefixes")) {
        scale.prefixes = prefixes;
      }
      const item = typeof scale.itemDigits === "number" ? scale.itemDigits : SCALE_BARCODE_BOUNDS.itemDigits.default;
      const value = typeof scale.valueDigits === "number" ? scale.valueDigits : SCALE_BARCODE_BOUNDS.valueDigits.default;
      if (prefixes && !scaleBarcodeLengthFits(prefixes[0]!.length, item, value)) {
        addProblem(problems, "pos.scaleBarcodes", "The prefix, the item code, the value and the check digit must come to 12 or 13 digits");
      }
    }
  }
  if (has(data, "kiosk")) {
    const kiosk = data.kiosk;
    if (!isRecord(kiosk)) {
      addProblem(problems, "pos.kiosk", "Kiosk ordering must be a group of settings");
    } else {
      requireBoolean(kiosk, "enabled", problems, "pos.kiosk.enabled");
      requireInteger(kiosk, "expiryMinutes", KIOSK_EXPIRY_MINUTES, problems, "pos.kiosk.expiryMinutes");
      requireInteger(kiosk, "maxOpenPerKiosk", KIOSK_MAX_OPEN_PER_KIOSK, problems, "pos.kiosk.maxOpenPerKiosk");
      requireBoolean(kiosk, "printTicket", problems, "pos.kiosk.printTicket");
      requireInteger(kiosk, "idleSeconds", KIOSK_IDLE_SECONDS, problems, "pos.kiosk.idleSeconds");
      if (has(kiosk, "handover") && !isKioskHandoverSetting(kiosk.handover)) {
        addProblem(problems, "pos.kiosk.handover", "Choose a kiosk handover mode");
      }
      if (has(kiosk, "ticketFooter")) {
        if (typeof kiosk.ticketFooter !== "string" || kiosk.ticketFooter.trim().length > KIOSK_TICKET_FOOTER_MAX_LENGTH) {
          addProblem(problems, "pos.kiosk.ticketFooter", `The kiosk ticket footer is at most ${KIOSK_TICKET_FOOTER_MAX_LENGTH} characters`);
        } else {
          kiosk.ticketFooter = kiosk.ticketFooter.trim();
        }
      }
    }
  }
  return problems;
}

/** Whether a cash tender at this register kicks its drawer open (F12). */
export function shouldKickDrawer(
  pos: Pick<PosSettings, "openCashDrawer">,
  register: { drawerKick?: boolean | null } | null | undefined,
): boolean {
  return pos.openCashDrawer && register?.drawerKick !== false;
}

/** Whether the till may sell a tracked product past zero (D-E8). */
export function tillMayOversell(
  pos: Pick<PosSettings, "oversellPolicy">,
  productAllowsNegative: boolean,
): boolean {
  return pos.oversellPolicy === "allow" || productAllowsNegative;
}

/**
 * A product as the till must treat it under the business's policy: one it may
 * sell past zero carries `allowNegative`, so the stock helpers
 * (`getPurchasableQuantity`, `productAllowsOversell`) answer for the till. The
 * one way the till's screens and its scan route apply `tillMayOversell` (Q1:
 * with "every product" chosen, out-of-stock tiles stayed disabled and a scan
 * was refused, while the server would have taken the sale).
 */
export function withTillOversellPolicy<T extends { allowNegative?: boolean | null }>(
  pos: Pick<PosSettings, "oversellPolicy">,
  product: T,
): T {
  if (product.allowNegative === true || !tillMayOversell(pos, false)) return product;
  return { ...product, allowNegative: true };
}

/**
 * The most a discount may take off an amount, in the same units. A seat
 * without `pos.discount` gives none whatever the cap; the server checks both.
 */
export function maxDiscountFor(
  pos: Pick<PosSettings, "discountCapPercent">,
  amount: number,
  canDiscount: boolean,
): number {
  if (!canDiscount || !(amount > 0)) return 0;
  return (amount * pos.discountCapPercent) / 100;
}

export function offlineWindowMs(pos: Pick<PosSettings, "offlineHours">): number {
  return pos.offlineHours * 60 * 60 * 1000;
}

/** Null when the till never locks by itself. */
export function idleLockMs(pos: Pick<PosSettings, "idleLockMinutes">): number | null {
  return pos.idleLockMinutes > 0 ? pos.idleLockMinutes * 60 * 1000 : null;
}
