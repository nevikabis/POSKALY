/**
 * The client-safe half of the password policy: limits, the policy shape, and
 * every rule that needs no data file. `password-policy.ts` adds the
 * common-password list on top and is what the server entry points call; this
 * module is what a browser bundle may import (the Security tab, the install
 * wizard's payload schema, the staff form schema).
 *
 * Passwords are never trimmed or otherwise altered (NIST SP 800-63B): what
 * the user types is what is hashed and compared. The folding below (Unicode
 * NFKC, lower case) is for comparing against names and lists only.
 */

export const MIN_ALLOWED_PASSWORD_LENGTH = 8;
export const MAX_ALLOWED_PASSWORD_LENGTH = 128;

export type PasswordPolicy = {
  minPasswordLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireNumbers: boolean;
  requireSpecialChars: boolean;
};

export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  minPasswordLength: MIN_ALLOWED_PASSWORD_LENGTH,
  requireUppercase: false,
  requireLowercase: false,
  requireNumbers: false,
  requireSpecialChars: false,
};

/**
 * Who the password belongs to, so it can be refused for being their name,
 * email or the store's name. Every field is optional: a caller passes what it
 * has, and a missing field only skips that comparison.
 */
export type PasswordContext = {
  email?: string | null;
  name?: string | null;
  storeName?: string | null;
};

/**
 * Stable reasons, for the UI to translate. `params` carries the numbers the
 * message needs: `min` with TOO_SHORT, `max` with TOO_LONG.
 */
export type PasswordProblemCode =
  | "REQUIRED"
  | "TOO_SHORT"
  | "TOO_LONG"
  | "NEED_UPPERCASE"
  | "NEED_LOWERCASE"
  | "NEED_NUMBER"
  | "NEED_SPECIAL"
  | "TRIVIAL_PATTERN"
  | "CONTAINS_PERSONAL_INFO"
  | "COMMON";

export type PasswordProblem = {
  code: PasswordProblemCode;
  /** English, in the style the API has always returned. */
  message: string;
  params?: { min?: number; max?: number };
};

/**
 * Clamps the admin-supplied minimum into a sane range. The settings API accepts
 * any number, so without the floor a `minPasswordLength: 1` save would let the
 * whole store sign up with single-character passwords.
 */
export function normalizePasswordPolicy(
  security:
    | {
        minPasswordLength?: unknown;
        requireUppercase?: unknown;
        requireLowercase?: unknown;
        requireNumbers?: unknown;
        requireSpecialChars?: unknown;
      }
    | undefined
    | null,
): PasswordPolicy {
  const raw = Number(security?.minPasswordLength);
  const minPasswordLength = Number.isFinite(raw)
    ? Math.min(
        MAX_ALLOWED_PASSWORD_LENGTH,
        Math.max(MIN_ALLOWED_PASSWORD_LENGTH, Math.floor(raw)),
      )
    : MIN_ALLOWED_PASSWORD_LENGTH;

  return {
    minPasswordLength,
    requireUppercase: Boolean(security?.requireUppercase),
    requireLowercase: Boolean(security?.requireLowercase),
    requireNumbers: Boolean(security?.requireNumbers),
    requireSpecialChars: Boolean(security?.requireSpecialChars),
  };
}

// Letter case is Unicode-wide: "É" is upper case, "ß" lower. Most of the
// world's scripts (Arabic, Bengali, Chinese, Devanagari, Hebrew, Japanese,
// Thai…) have no case at all, so a letter from one of them (\p{Lo}) counts
// for either rule; otherwise an Arabic or Chinese password could never meet
// "require uppercase" and its owner would be locked out of setting one.
const UPPERCASE = /[\p{Lu}\p{Lt}]/u;
const LOWERCASE = /\p{Ll}/u;
const CASELESS_LETTER = /\p{Lo}/u;
// Any script's digits: Arabic-Indic ٣ or Bengali ৩ are as much a number as 3.
const DIGIT = /\p{Nd}/u;
// Anything that is not a letter, a combining mark (Bengali and Devanagari
// vowel signs are marks, not symbols) or a number.
const SPECIAL = /[^\p{L}\p{M}\p{N}]/u;
const NOT_LETTER_OR_NUMBER = /[^\p{L}\p{M}\p{N}]+/gu;
const EDGE_NOISE = /^[\p{N}\p{P}\p{S}\s]+|[\p{N}\p{P}\p{S}\s]+$/gu;

/** Lower case and Unicode-compatibility folded, for comparisons only. */
export function foldForComparison(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

/** Leading and trailing digits, punctuation, symbols and spaces removed. */
export function stripEdgeNoise(folded: string): string {
  return folded.replace(EDGE_NOISE, "");
}

const LEET: Record<string, string> = {
  "@": "a",
  "4": "a",
  "8": "b",
  "3": "e",
  "6": "g",
  "0": "o",
  "$": "s",
  "5": "s",
  "7": "t",
  "+": "t",
  "!": "i",
};

/** The common look-alike substitutions undone; `1` read as both i and l. */
export function unLeet(folded: string): string[] {
  const base = [...folded].map((ch) => LEET[ch] ?? ch).join("");
  return base.includes("1")
    ? [base.replaceAll("1", "i"), base.replaceAll("1", "l")]
    : [base];
}

// Rows and columns of the common Latin layouts (QWERTY, QWERTZ, AZERTY), the
// alphabet and the digits. A password that walks one of them, either way, is
// trivial: 12345678, 87654321, abcdefgh, qwertyui, asdfghjk, 1qaz2wsx3edc.
const SEQUENCES = [
  "0123456789",
  "abcdefghijklmnopqrstuvwxyz",
  "qwertyuiopasdfghjklzxcvbnm",
  "qwertzuiopasdfghjklyxcvbnm",
  "azertyuiopqsdfghjklmwxcvbn",
  "1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p",
  "qazwsxedcrfvtgbyhnujmikolp",
  "!@#$%^&*()",
];

function walksASequence(folded: string): boolean {
  const chars = [...folded];
  if (chars.length < 3) return false;
  return SEQUENCES.some((sequence) => {
    const positions = chars.map((ch) => sequence.indexOf(ch));
    if (positions.some((p) => p < 0)) return false;
    const step = positions[1] - positions[0];
    if (step !== 1 && step !== -1) return false;
    return positions.every((p, i) => i === 0 || p - positions[i - 1] === step);
  });
}

/** One character over and over, or a short chunk repeated: aaaaaaaa, abababab, 12341234. */
const REPEATED_CHUNK = /^([\s\S]{1,4}?)\1+$/u;

export function isTrivialPattern(password: string): boolean {
  const folded = foldForComparison(password);
  return REPEATED_CHUNK.test(folded) || walksASequence(folded);
}

/** The values the password must not be, each squeezed to letters and digits. */
function personalValues(context: PasswordContext): Set<string> {
  const values = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    const folded = foldForComparison(raw);
    const whole = folded.replace(NOT_LETTER_OR_NUMBER, "");
    if ([...whole].length >= 3) values.add(whole);
    for (const part of folded.split(NOT_LETTER_OR_NUMBER)) {
      if ([...part].length >= 3) values.add(part);
    }
  };
  const email = context.email?.trim();
  if (email) {
    add(email);
    // The local part, without a "+tag": jane.doe+shop@… is "jane.doe".
    add(email.split("@")[0]?.split("+")[0]);
  }
  add(context.name);
  add(context.storeName);
  return values;
}

/**
 * The password is the user's email, name or the store name, or one of them
 * lightly dressed up: other letter case, a year or symbols at either end,
 * separators, or look-alike swaps (j0hn.sm1th!). Word-level only, never
 * "contains", so "workshop-blue-river" is fine in a store called "The Shop".
 */
export function isBasedOnPersonalInfo(
  password: string,
  context: PasswordContext | undefined,
): boolean {
  if (!context) return false;
  const values = personalValues(context);
  if (values.size === 0) return false;

  const folded = foldForComparison(password);
  const trimmed = stripEdgeNoise(folded);
  const variants = [
    folded,
    trimmed,
    ...unLeet(trimmed),
    ...unLeet(folded).map(stripEdgeNoise),
  ].map((v) =>
    v.replace(NOT_LETTER_OR_NUMBER, ""),
  );
  return variants.some((v) => v.length > 0 && values.has(v));
}

function problem(
  code: PasswordProblemCode,
  message: string,
  params?: PasswordProblem["params"],
): PasswordProblem {
  return params ? { code, message, params } : { code, message };
}

/**
 * Every rule that needs no data file: presence, length, the admin's
 * composition switches, trivial patterns and personal information. The
 * common-password list is checked on top of this by `checkPasswordPolicy`.
 */
export function checkPasswordRules(
  password: string,
  policy: PasswordPolicy,
  context?: PasswordContext,
): PasswordProblem | null {
  // Checked, never trimmed: a password of spaces is "missing", but a real
  // password's spaces are part of it.
  if (typeof password !== "string" || !/\S/u.test(password)) {
    return problem("REQUIRED", "Password is required.");
  }
  if (password.length < policy.minPasswordLength) {
    return problem(
      "TOO_SHORT",
      `Password must be at least ${policy.minPasswordLength} characters.`,
      { min: policy.minPasswordLength },
    );
  }
  if (password.length > MAX_ALLOWED_PASSWORD_LENGTH) {
    return problem(
      "TOO_LONG",
      `Password must be at most ${MAX_ALLOWED_PASSWORD_LENGTH} characters.`,
      { max: MAX_ALLOWED_PASSWORD_LENGTH },
    );
  }
  const caseless = CASELESS_LETTER.test(password);
  if (policy.requireUppercase && !caseless && !UPPERCASE.test(password)) {
    return problem("NEED_UPPERCASE", "Password must include at least one uppercase letter.");
  }
  if (policy.requireLowercase && !caseless && !LOWERCASE.test(password)) {
    return problem("NEED_LOWERCASE", "Password must include at least one lowercase letter.");
  }
  if (policy.requireNumbers && !DIGIT.test(password)) {
    return problem("NEED_NUMBER", "Password must include at least one number.");
  }
  if (policy.requireSpecialChars && !SPECIAL.test(password)) {
    return problem("NEED_SPECIAL", "Password must include at least one special character.");
  }
  if (isTrivialPattern(password)) {
    return problem(
      "TRIVIAL_PATTERN",
      "Password must not be one repeated character or a simple sequence like 12345678.",
    );
  }
  if (isBasedOnPersonalInfo(password, context)) {
    return problem(
      "CONTAINS_PERSONAL_INFO",
      "Password must not be based on your name, your email address or the store name.",
    );
  }
  return null;
}

export type PasswordRuleKey = "minLength" | "uppercase" | "lowercase" | "number" | "special";

/**
 * G5: each rule the admin switched on, and whether `password` meets it yet,
 * for a form that ticks them off as the person types. The same tests as
 * `checkPasswordRules`, so a row is never ticked that the server refuses.
 * The always-on rules (common passwords, names, simple patterns) are not
 * listed: they cannot be ticked off while typing.
 */
export function passwordRuleStatus(
  password: string,
  policy: PasswordPolicy,
): Array<{ key: PasswordRuleKey; met: boolean; min?: number }> {
  const caseless = CASELESS_LETTER.test(password);
  const rows: Array<{ key: PasswordRuleKey; met: boolean; min?: number }> = [
    { key: "minLength", met: password.length >= policy.minPasswordLength, min: policy.minPasswordLength },
  ];
  if (policy.requireUppercase) rows.push({ key: "uppercase", met: caseless || UPPERCASE.test(password) });
  if (policy.requireLowercase) rows.push({ key: "lowercase", met: caseless || LOWERCASE.test(password) });
  if (policy.requireNumbers) rows.push({ key: "number", met: DIGIT.test(password) });
  if (policy.requireSpecialChars) rows.push({ key: "special", met: SPECIAL.test(password) });
  return rows;
}

/** Describes the active policy for UI hints and error context. */
export function describePasswordPolicy(policy: PasswordPolicy): string {
  const parts = [`at least ${policy.minPasswordLength} characters`];
  if (policy.requireUppercase) parts.push("one uppercase letter");
  if (policy.requireLowercase) parts.push("one lowercase letter");
  if (policy.requireNumbers) parts.push("one number");
  if (policy.requireSpecialChars) parts.push("one special character");
  return parts.join(", ");
}
