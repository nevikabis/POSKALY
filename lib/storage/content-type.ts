/**
 * Content-type rules shared by the storage providers and the upload pipeline.
 * No imports, so the presigned-upload route can ask without loading sharp or
 * the AWS SDK.
 */

/**
 * The media type without its parameters: `IMAGE/SVG+XML; charset=utf-8` →
 * `image/svg+xml`. Browsers decide how to treat a file by this part alone.
 */
export function mimeEssence(contentType: string): string {
  return contentType.split(";")[0].trim().toLowerCase();
}

/** One media type and nothing else: `type/subtype`, lower-case. */
const SINGLE_MEDIA_TYPE = /^[a-z]+\/[a-z0-9.+-]+$/;

/**
 * The declared type as it may be checked and stored, or null when it is not
 * one media type: lower-cased, parameters dropped, and then exactly
 * `type/subtype`. A list such as `image/png,image/svg+xml` used to pass the
 * allow-list on its first entry and miss the vector check, and was stored as
 * the object's Content-Type, where a browser takes the LAST entry and runs
 * the file as an SVG.
 */
export function cleanContentType(contentType: string): string | null {
  const essence = mimeEssence(contentType ?? "");
  return SINGLE_MEDIA_TYPE.test(essence) ? essence : null;
}

/**
 * The Content-Type a stored object is given. Every upload path validates the
 * type before this, so a refusal here is a caller that skipped that check.
 */
export function storedContentType(contentType: string): string {
  const cleaned = cleanContentType(contentType);
  if (!cleaned) {
    throw new Error(`Refusing to store a file as "${contentType}": not a single media type`);
  }
  return cleaned;
}

/**
 * Vector image types — the ones a WebP re-encode would destroy rather than
 * compress, since sharp can only rasterize them to a fixed size.
 *
 * Keeping the vector is NOT the default. An SVG is a document that can carry
 * script, and stored raw it is served from the store's own media host, so
 * the general upload path rasterizes it like any other image. Only a caller
 * that has asked for it — the brand logo, which has to stay sharp at every
 * size and is uploaded by someone who already manages store media — gets the
 * original bytes (see `keepVector`).
 *
 * Read by essence: an upload declaring `image/svg+xml; charset=utf-8` used to
 * miss this check and be stored as a live SVG, while the allow-list, which
 * strips parameters, let it through.
 */
const VECTOR_TYPES = new Set<string>(["image/svg+xml"]);

export function isVectorImageType(contentType: string): boolean {
  // Each entry of a (malformed) list is read, so `image/png,image/svg+xml`
  // counts as a vector here even though validation refuses it outright.
  return contentType.split(",").some((part) => VECTOR_TYPES.has(mimeEssence(part)));
}
