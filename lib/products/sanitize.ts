/**
 * Server-side sanitizers for product write paths (create + update).
 *
 * Why this exists:
 *   The stored product has stricter rules than the zod request schemas
 *   (lib/products/product-validation.ts, and the JSONB shapes in
 *   lib/pg/schema/catalog.ts). For example, a variant's `optionValues` is a
 *   list of `{ optionId, valueId, value }` objects — but the zod schema
 *   accepts both string and object items for backward compatibility (old
 *   CSVs, other systems). We coerce or drop unsafe shapes here so writes
 *   always match what is stored.
 *
 *   We also strip client-generated `_id` fields (the form can use UUIDs that
 *   are not record ids), keep the real ids of existing variants, drop
 *   empty-string fields that should simply be unset, and never take a stock
 *   figure from a request: stock moves only through the stock ledger.
 */

type Loose = Record<string, unknown>;

function isPlainObject(v: unknown): v is Loose {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function emptyString(v: unknown): boolean {
  return typeof v === "string" && v.trim().length === 0;
}

function isRecordId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f\d]{24}$/i.test(value);
}

const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

/**
 * Coerce a single optionValue entry to the stored shape.
 * Accepts either a structured object or a legacy plain string.
 * Returns null when the entry can't be sensibly coerced.
 */
function coerceOptionValue(raw: unknown): Loose | null {
  if (typeof raw === "string") {
    const value = raw.trim();
    if (!value) return null;
    // Legacy string — synthesize the missing structural fields. The
    // A stored option value needs optionId, valueId and value as strings.
    return {
      optionId: `legacy-${value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      optionName: undefined,
      valueId: `legacy-value-${value.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      value,
    };
  }
  if (!isPlainObject(raw)) return null;
  const optionId = typeof raw.optionId === "string" ? raw.optionId : undefined;
  const valueId = typeof raw.valueId === "string" ? raw.valueId : undefined;
  const value = typeof raw.value === "string" ? raw.value.trim() : "";
  if (!value || !optionId || !valueId) return null;
  return {
    optionId,
    optionName: typeof raw.optionName === "string" ? raw.optionName : undefined,
    valueId,
    value,
    colorCode: typeof raw.colorCode === "string" && HEX_COLOUR.test(raw.colorCode) ? raw.colorCode : undefined,
  };
}

/** Fields a variant payload may set. Anything else (stock included) is dropped. */
const VARIANT_WRITABLE = new Set([
  "_id",
  "name",
  "sku",
  "barcode",
  "barcodeFormat",
  "barcodeSource",
  "price",
  "comparePrice",
  "cost",
  "optionValues",
  "image",
  "mediaId",
  "reorderLevel",
]);

/**
 * Sanitize a variants array for a product write.
 * - Drops non-object entries (defensive: a stray "" never reaches the write)
 * - Keeps only writable fields; a stock figure never comes from a request
 * - Strips client-generated _id fields
 * - Coerces optionValues entries (string → object) and drops invalid ones
 * - Removes empty-string or null optional fields (they should be unset)
 */
export function sanitizeVariants(input: unknown): Loose[] {
  if (!Array.isArray(input)) return [];
  const out: Loose[] = [];
  for (const raw of input) {
    if (!isPlainObject(raw)) continue;
    const variant: Loose = {};
    for (const [key, value] of Object.entries(raw)) {
      if (VARIANT_WRITABLE.has(key)) variant[key] = value;
    }
    if (!isRecordId(variant._id)) delete variant._id;

    variant.optionValues = Array.isArray(variant.optionValues)
      ? variant.optionValues.map(coerceOptionValue).filter((v): v is Loose => v !== null)
      : [];

    for (const key of ["mediaId", "barcode", "image", "sku", "barcodeFormat", "barcodeSource"]) {
      if (emptyString(variant[key]) || variant[key] === null) delete variant[key];
    }
    for (const key of ["comparePrice", "cost", "reorderLevel"]) {
      if (variant[key] === null || variant[key] === undefined || emptyString(variant[key])) delete variant[key];
    }

    // Defensive: ensure required fields exist.
    if (typeof variant.price !== "number" || !Number.isFinite(variant.price)) variant.price = 0;
    if (typeof variant.name !== "string" || !variant.name.trim()) {
      const parts = (variant.optionValues as Loose[])
        .map((ov) => (typeof ov.value === "string" ? ov.value : ""))
        .filter((s) => s.trim().length > 0);
      variant.name = parts.length > 0 ? parts.join(" / ") : "Default";
    }

    out.push(variant);
  }
  return out;
}

/**
 * Optional product fields the form clears by sending an explicit `null`.
 *
 * These are the ones with no empty-string representation: emptying the input
 * yields `undefined`, which `JSON.stringify` removes from the request body
 * entirely, so `$set` never mentions them and the stored value survives. The
 * form sends `null` instead and the write paths turn that into a removal.
 */
export const CLEARABLE_PRODUCT_FIELDS = [
  "comparePrice",
  "cost",
  "barcodeFormat",
  "barcodeSource",
  "reorderLevel",
  "description",
  "notes",
  // Null reads the size off the name again (lib/pos/product-size.ts).
  "size",
  // Null takes the category's, then all products' (lib/loyalty/earn-rates.ts).
  "loyaltyEarnPercent",
  // CRM 2 P43: null takes the item off the scale's labels.
  "scaleCode",
] as const;

/**
 * Pull the explicit nulls out of a product write payload.
 *
 * Mutates `payload` to drop those keys and returns the matching `$unset` paths,
 * so an update removes the field instead of storing `null`. On create the
 * returned map is simply ignored — dropping the keys is enough.
 */
export function extractClearedProductFields(payload: Loose): Record<string, ""> {
  const unset: Record<string, ""> = {};
  for (const field of CLEARABLE_PRODUCT_FIELDS) {
    if (payload[field] === null) {
      delete payload[field];
      unset[field] = "";
    }
  }
  return unset;
}

/**
 * Sanitize a product-level options array to the stored shape (`OptionJson`,
 * lib/pg/schema/catalog.ts): string _id, name, position, values[] of {_id, value, colorCode, position}.
 */
export function sanitizeOptions(input: unknown): Loose[] {
  if (!Array.isArray(input)) return [];
  const out: Loose[] = [];
  for (const raw of input) {
    if (!isPlainObject(raw)) continue;
    const _id = typeof raw._id === "string" && raw._id.trim() ? raw._id : undefined;
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    if (!_id || !name) continue;
    const position = typeof raw.position === "number" && Number.isFinite(raw.position) ? raw.position : 0;
    const values = Array.isArray(raw.values)
      ? raw.values
          .map((v, idx) => {
            if (typeof v === "string") {
              const trimmed = v.trim();
              if (!trimmed) return null;
              return {
                _id: `legacy-${trimmed.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
                value: trimmed,
                position: idx,
              };
            }
            if (!isPlainObject(v)) return null;
            const vid = typeof v._id === "string" && v._id.trim() ? v._id : undefined;
            const value = typeof v.value === "string" ? v.value.trim() : "";
            if (!vid || !value) return null;
            return {
              _id: vid,
              value,
              colorCode: typeof v.colorCode === "string" && HEX_COLOUR.test(v.colorCode) ? v.colorCode : undefined,
              position: typeof v.position === "number" && Number.isFinite(v.position) ? v.position : idx,
            };
          })
          .filter((v): v is { _id: string; value: string; colorCode?: string; position: number } => v !== null)
      : [];
    out.push({ _id, name, position, values });
  }
  return out;
}

/** Sanitize the media list: only well-formed entries, in their given order. */
export function sanitizeMedia(input: unknown): Loose[] {
  if (!Array.isArray(input)) return [];
  const out: Loose[] = [];
  input.forEach((raw, index) => {
    if (!isPlainObject(raw)) return;
    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!url) return;
    const type = raw.type === "video" || raw.type === "external_video" ? raw.type : "image";
    const entry: Loose = {
      _id: typeof raw._id === "string" && raw._id.trim() ? raw._id : crypto.randomUUID(),
      type,
      url,
      position: typeof raw.position === "number" && Number.isFinite(raw.position) ? raw.position : index,
    };
    for (const key of ["filename", "alt", "mimeType", "thumbnailUrl", "embedId"]) {
      if (typeof raw[key] === "string" && raw[key].trim()) entry[key] = raw[key].trim();
    }
    for (const key of ["size", "width", "height"]) {
      if (typeof raw[key] === "number" && Number.isFinite(raw[key])) entry[key] = raw[key];
    }
    if (raw.provider === "youtube" || raw.provider === "vimeo") entry.provider = raw.provider;
    out.push(entry);
  });
  return out;
}

/** Tags: trimmed, de-duplicated (case-insensitive), at most 50 of at most 50 characters. */
export function sanitizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const tag = typeof raw === "string" ? raw.trim().slice(0, 50) : "";
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length >= 50) break;
  }
  return out;
}
