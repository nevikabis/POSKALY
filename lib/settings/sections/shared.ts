/**
 * Small readers the settings-section modules share. Client-safe: the
 * settings tabs import the same modules the API validates with.
 */

/** A problem list keyed by the field it belongs to, as `ValidationError` takes it. */
export type SectionProblems = Record<string, string[]>;

export function has(data: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(data, key);
}

export function addProblem(problems: SectionProblems, field: string, message: string): void {
  (problems[field] ??= []).push(message);
}

/** A stored boolean, or the default when it is missing or malformed. */
export function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * A stored whole number inside its bounds, or the default. Out-of-range
 * reads as the default rather than clamped: a value nobody chose should not
 * become one at the edge of the range.
 */
export function readInteger(
  value: unknown,
  bounds: { min: number; max: number; default: number },
): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= bounds.min &&
    value <= bounds.max
    ? value
    : bounds.default;
}

/** Trimmed text up to a length, or "". */
export function readText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

/** Refuses a key that is present but not a boolean. */
export function requireBoolean(
  data: Record<string, unknown>,
  key: string,
  problems: SectionProblems,
  field = key,
): void {
  if (has(data, key) && typeof data[key] !== "boolean") {
    addProblem(problems, field, `${key} must be true or false`);
  }
}

/** Refuses a key that is present but not a whole number inside the bounds. */
export function requireInteger(
  data: Record<string, unknown>,
  key: string,
  bounds: { min: number; max: number },
  problems: SectionProblems,
  field = key,
): void {
  if (!has(data, key)) return;
  const value = data[key];
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < bounds.min ||
    value > bounds.max
  ) {
    addProblem(
      problems,
      field,
      `${key} must be a whole number between ${bounds.min} and ${bounds.max}`,
    );
  }
}

/** Refuses a key that is present but not text up to `maxLength`; trims it in place. */
export function requireText(
  data: Record<string, unknown>,
  key: string,
  maxLength: number,
  problems: SectionProblems,
  field = key,
): void {
  if (!has(data, key)) return;
  const value = data[key];
  if (value === null || value === undefined) {
    data[key] = "";
    return;
  }
  if (typeof value !== "string") {
    addProblem(problems, field, `${key} must be text`);
    return;
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    addProblem(problems, field, `${key} cannot be longer than ${maxLength} characters`);
    return;
  }
  data[key] = trimmed;
}
