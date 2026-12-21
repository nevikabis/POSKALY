import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, requireBoolean, type SectionProblems } from "./shared";

/**
 * Settings → Gift cards (L1, PLAN §4.3-ক): whether the till sells and takes
 * gift cards, what their codes look like, the amounts a card may be sold or
 * reloaded for, how long a new card lasts (and how long one that expired
 * since its sale lasts once a return gives it money back, R5) and whether it
 * carries a PIN.
 *
 * One switch runs the whole feature (2026-10-27): `featureEnabled` off hides
 * gift cards everywhere and freezes every card, sold or not, until it is on
 * again. The money stays on the cards and stays owed; a return still puts a
 * card's share back on it, and returning an unspent card still refunds it.
 * `pausedSince` (written by the save, never by the form) remembers when it
 * went off, so switching on gives each card back the days it was off
 * (lib/gift-cards/gift-card-switch.ts). A new business starts with it off.
 *
 * Under it, selling and taking are two switches (gift card audit R4):
 * `enabled` sells and reloads cards, `acceptRedemption` takes them as
 * payment. A business that stops selling still owes what its cards hold, so
 * switching selling off never stops a customer spending a card. Taking a card
 * also needs the Gift card payment on in Settings → Payments. The till and
 * the server read them through `effectiveGiftCardSettings`, which turns both
 * off while the feature is.
 *
 * A code is random (lib/gift-cards/gift-card-codes.ts): `length` characters
 * from the charset, after an optional `prefix`, printed in groups of
 * `groupSize` (0 = one block). The alphanumeric charset leaves out the
 * characters a cashier misreads (0/O, 1/I/L).
 *
 * A PIN (`pinRequired`) is `pinLength` digits (gift card audit R12, G17: 4
 * to 8, four by default), for the cards sold or issued from then on.
 *
 * Expiry (R7): a card lasts `defaultExpiryDays` to the end of its last
 * business day; a reload moves its date on (`reloadExtendsExpiry`); the daily
 * job reminds the holder `expiryReminderDays` before (0 = never), and, only
 * when the owner switches `breakageOnExpiry` on (their accountant decides),
 * books what an expired card still holds as income.
 *
 * Client-safe: the settings tab, the till's sell dialog and the server read
 * the same shape; every reader falls back to the default on a bad value.
 */

export const GIFT_CARD_CHARSETS = ["alphanumeric", "numeric"] as const;
export type GiftCardCharset = (typeof GIFT_CARD_CHARSETS)[number];

export interface GiftCardCodeFormat {
  charset: GiftCardCharset;
  /** Random characters, prefix excluded. */
  length: number;
  /** Printed in groups of this many, joined by "-"; 0 prints one block. */
  groupSize: number;
  /** Letters and digits before the random part; may be empty. */
  prefix: string;
}

export interface GiftCardSettings {
  /** Gift cards at all: off hides them everywhere and no card is sold, reloaded or spent. */
  featureEnabled: boolean;
  /** When the feature went off (ISO), while it is off; null while it is on. Kept by the save. */
  pausedSince: string | null;
  /** The till sells new cards and reloads old ones. */
  enabled: boolean;
  /** The till takes cards as payment, with the Gift card payment on in Settings → Payments. */
  acceptRedemption: boolean;
  codeFormat: GiftCardCodeFormat;
  /** The least a card may be sold or reloaded for. */
  minValue: number;
  /** The most one card may hold. */
  maxValue: number;
  /** Days a new card lasts; 0 = it never expires. */
  defaultExpiryDays: number;
  /**
   * A return gives a card that has expired since the sale its share back
   * (R5), never as cash; the card then lasts this many days from the return.
   */
  refundExtensionDays: number;
  /** Every new card gets a PIN, and redeeming asks for it. */
  pinRequired: boolean;
  /** Digits in a new card's PIN, and in one a manager has made at random (R12). */
  pinLength: number;
  /** A reload moves the card's date to at least the one a card sold that day gets. */
  reloadExtendsExpiry: boolean;
  /** Days before its date a card with money on it is reminded by email; 0 = no reminder. */
  expiryReminderDays: number;
  /**
   * What an expired card still holds leaves the liability as income (gift
   * card breakage) and the card reads 0. Off: it stays owed for ever.
   */
  breakageOnExpiry: boolean;
}

export const GIFT_CARD_BOUNDS = {
  length: { min: 12, max: 24 },
  groupSize: { min: 0, max: 8 },
  prefix: 6,
  value: { min: 0.01, max: 1_000_000_000 },
  defaultExpiryDays: { min: 0, max: 3650 },
  refundExtensionDays: { min: 1, max: 365 },
  expiryReminderDays: { min: 0, max: 365 },
  pinLength: { min: 4, max: 8 },
} as const;

export const DEFAULT_GIFT_CARD_SETTINGS: GiftCardSettings = {
  // A new business switches gift cards on when it wants them; a database that
  // already held cards was switched on by the 2026-10-27 migration.
  featureEnabled: false,
  pausedSince: null,
  enabled: false,
  acceptRedemption: true,
  codeFormat: { charset: "alphanumeric", length: 16, groupSize: 4, prefix: "" },
  minValue: 1,
  maxValue: 100_000,
  defaultExpiryDays: 365,
  refundExtensionDays: 30,
  pinRequired: false,
  pinLength: 4,
  reloadExtendsExpiry: true,
  expiryReminderDays: 14,
  // The owner's accountant decides whether unspent money becomes income: never on by itself.
  breakageOnExpiry: false,
};

const PREFIX_PATTERN = /^[A-Z0-9]{0,6}$/;

function isCharset(value: unknown): value is GiftCardCharset {
  return typeof value === "string" && (GIFT_CARD_CHARSETS as readonly string[]).includes(value);
}

function isWhole(value: unknown, bounds: { min: number; max: number }): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= GIFT_CARD_BOUNDS.value.min && value <= GIFT_CARD_BOUNDS.value.max;
}

function readPrefix(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const prefix = value.trim().toUpperCase();
  return PREFIX_PATTERN.test(prefix) ? prefix : null;
}

export function normalizeGiftCardCodeFormat(raw: unknown): GiftCardCodeFormat {
  const stored = isRecord(raw) ? raw : {};
  const d = DEFAULT_GIFT_CARD_SETTINGS.codeFormat;
  return {
    charset: isCharset(stored.charset) ? stored.charset : d.charset,
    length: isWhole(stored.length, GIFT_CARD_BOUNDS.length) ? stored.length : d.length,
    groupSize: isWhole(stored.groupSize, GIFT_CARD_BOUNDS.groupSize) ? stored.groupSize : d.groupSize,
    prefix: readPrefix(stored.prefix) ?? d.prefix,
  };
}

export function normalizeGiftCardSettings(raw: unknown): GiftCardSettings {
  const stored = isRecord(raw) ? raw : {};
  const d = DEFAULT_GIFT_CARD_SETTINGS;
  const minValue = isAmount(stored.minValue) ? stored.minValue : d.minValue;
  const maxValue = isAmount(stored.maxValue) && stored.maxValue >= minValue ? stored.maxValue : Math.max(minValue, d.maxValue);
  const featureEnabled = readBoolean(stored.featureEnabled, d.featureEnabled);
  return {
    featureEnabled,
    pausedSince: !featureEnabled ? readInstant(stored.pausedSince) : null,
    enabled: readBoolean(stored.enabled, d.enabled),
    // Saved before the switch existed: cards were taken as payment.
    acceptRedemption: readBoolean(stored.acceptRedemption, d.acceptRedemption),
    codeFormat: normalizeGiftCardCodeFormat(stored.codeFormat),
    minValue,
    maxValue,
    defaultExpiryDays: isWhole(stored.defaultExpiryDays, GIFT_CARD_BOUNDS.defaultExpiryDays) ? stored.defaultExpiryDays : d.defaultExpiryDays,
    refundExtensionDays: isWhole(stored.refundExtensionDays, GIFT_CARD_BOUNDS.refundExtensionDays) ? stored.refundExtensionDays : d.refundExtensionDays,
    pinRequired: readBoolean(stored.pinRequired, d.pinRequired),
    // Saved before R12: four digits, as every card had.
    pinLength: isWhole(stored.pinLength, GIFT_CARD_BOUNDS.pinLength) ? stored.pinLength : d.pinLength,
    // Saved before R7: a reload moves the date on, a reminder goes 14 days ahead, nothing is booked as income.
    reloadExtendsExpiry: readBoolean(stored.reloadExtendsExpiry, d.reloadExtendsExpiry),
    expiryReminderDays: isWhole(stored.expiryReminderDays, GIFT_CARD_BOUNDS.expiryReminderDays) ? stored.expiryReminderDays : d.expiryReminderDays,
    breakageOnExpiry: readBoolean(stored.breakageOnExpiry, d.breakageOnExpiry),
  };
}

function readInstant(value: unknown): string | null {
  const time = value instanceof Date ? value.getTime() : typeof value === "string" && value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** Whether gift cards are switched on at all (Settings → Gift cards → Gift cards). */
export function giftCardsSwitchedOn(giftCards: unknown): boolean {
  return normalizeGiftCardSettings(giftCards).featureEnabled;
}

/**
 * The settings as the till and the server obey them: while gift cards are
 * switched off nothing is sold, reloaded or taken as payment, whatever the
 * switches under it say (they keep their values for when it is on again).
 */
export function effectiveGiftCardSettings(giftCards: unknown): GiftCardSettings {
  const settings = normalizeGiftCardSettings(giftCards);
  return settings.featureEnabled ? settings : { ...settings, enabled: false, acceptRedemption: false };
}

/**
 * The payments a till or the back office offers out of those switched on in
 * Settings → Payments: Gift card only while gift cards are on and taken as
 * payment (R4). The tender's own check refuses it the same way.
 */
export function offeredTenders<T extends string>(enabled: readonly T[], giftCards: unknown): T[] {
  if (effectiveGiftCardSettings(giftCards).acceptRedemption) return [...enabled];
  return enabled.filter((kind) => kind !== "gift_card");
}

/** Validates a Settings → Gift cards save in place. */
export function giftCardProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  requireBoolean(data, "featureEnabled", problems, "giftCards.featureEnabled");
  requireBoolean(data, "enabled", problems, "giftCards.enabled");
  requireBoolean(data, "acceptRedemption", problems, "giftCards.acceptRedemption");
  requireBoolean(data, "pinRequired", problems, "giftCards.pinRequired");
  requireBoolean(data, "reloadExtendsExpiry", problems, "giftCards.reloadExtendsExpiry");
  requireBoolean(data, "breakageOnExpiry", problems, "giftCards.breakageOnExpiry");
  for (const key of ["minValue", "maxValue"] as const) {
    if (has(data, key) && !isAmount(data[key])) {
      addProblem(problems, `giftCards.${key}`, `Enter an amount between ${GIFT_CARD_BOUNDS.value.min} and ${GIFT_CARD_BOUNDS.value.max}`);
    }
  }
  if (isAmount(data.minValue) && isAmount(data.maxValue) && data.maxValue < data.minValue) {
    addProblem(problems, "giftCards.maxValue", "The largest amount cannot be below the smallest");
  }
  if (has(data, "defaultExpiryDays") && !isWhole(data.defaultExpiryDays, GIFT_CARD_BOUNDS.defaultExpiryDays)) {
    addProblem(problems, "giftCards.defaultExpiryDays", `Expiry is a whole number of days between 0 and ${GIFT_CARD_BOUNDS.defaultExpiryDays.max}`);
  }
  if (has(data, "refundExtensionDays") && !isWhole(data.refundExtensionDays, GIFT_CARD_BOUNDS.refundExtensionDays)) {
    const { min, max } = GIFT_CARD_BOUNDS.refundExtensionDays;
    addProblem(problems, "giftCards.refundExtensionDays", `A refund extends a card by a whole number of days between ${min} and ${max}`);
  }
  if (has(data, "expiryReminderDays") && !isWhole(data.expiryReminderDays, GIFT_CARD_BOUNDS.expiryReminderDays)) {
    addProblem(
      problems,
      "giftCards.expiryReminderDays",
      `The reminder is a whole number of days between 0 and ${GIFT_CARD_BOUNDS.expiryReminderDays.max}`,
    );
  }
  if (has(data, "pinLength") && !isWhole(data.pinLength, GIFT_CARD_BOUNDS.pinLength)) {
    const { min, max } = GIFT_CARD_BOUNDS.pinLength;
    addProblem(problems, "giftCards.pinLength", `A PIN is a whole number of digits between ${min} and ${max}`);
  }
  if (has(data, "codeFormat")) {
    const format = data.codeFormat;
    if (!isRecord(format)) {
      addProblem(problems, "giftCards.codeFormat", "Unknown code format");
    } else {
      if (has(format, "charset") && !isCharset(format.charset)) addProblem(problems, "giftCards.codeFormat.charset", "Unknown character set");
      if (has(format, "length") && !isWhole(format.length, GIFT_CARD_BOUNDS.length)) {
        addProblem(problems, "giftCards.codeFormat.length", `A code is ${GIFT_CARD_BOUNDS.length.min} to ${GIFT_CARD_BOUNDS.length.max} characters long`);
      }
      if (has(format, "groupSize") && !isWhole(format.groupSize, GIFT_CARD_BOUNDS.groupSize)) {
        addProblem(problems, "giftCards.codeFormat.groupSize", `Groups are 0 to ${GIFT_CARD_BOUNDS.groupSize.max} characters`);
      }
      if (has(format, "prefix")) {
        const prefix = readPrefix(format.prefix ?? "");
        if (prefix === null) addProblem(problems, "giftCards.codeFormat.prefix", "A prefix is up to 6 letters and digits");
        else format.prefix = prefix;
      }
      if (!problems["giftCards.codeFormat.charset"] && !problems["giftCards.codeFormat.length"]) {
        data.codeFormat = normalizeGiftCardCodeFormat(format);
      }
    }
  }
  return problems;
}
