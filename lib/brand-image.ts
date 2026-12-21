/**
 * posify-cloud (SVG logos and icons, the owner's request of 2026-11-29): a logo or an icon uploaded as an SVG is kept as
 * two things, a PNG (the picture every address, app and mail already reads) and its sanitized vector, which the API
 * alone serves, as an image that runs and loads nothing. A page draws the vector where there is one; everything that is
 * not a page (the image optimizer, the till's offline cache, a favicon's fallback, a web app manifest) keeps the PNG.
 *
 * Pure, and not a client module: a server component, a route and a client component all ask here.
 */

/**
 * An address a vector may have: the API's own, on this origin. A shop's file (`/api/v1/files/vectors/…`) or the
 * platform's brand image (`/api/v1/platform/brand/…/vector`). Anything else is not used, so a setting can never point an
 * `<img>` at another site.
 */
const OWN_VECTOR = /^\/api\/v1\/(?:files\/vectors\/\d+\/\d+-[0-9a-f]{32}\/[0-9a-f]{24}\.svg|platform\/brand\/[a-z-]+\/vector(?:\?v=[0-9a-f]{1,40})?)$/;

export function ownVectorUrl(value: unknown): string | undefined {
  return typeof value === "string" && OWN_VECTOR.test(value) ? value : undefined;
}

/** The address a page's `<img>` shows for a picture: its vector when it has one (sharp at every size), else the picture itself. */
export function screenImage(picture: string | null | undefined, vector: string | null | undefined): string | undefined {
  return ownVectorUrl(vector) ?? (picture?.trim() || undefined);
}

/**
 * A tab's icons, for a page's metadata (Next's `icons`): the PNG, and after it the vector, typed, when the icon was
 * uploaded as an SVG. A browser that draws SVG icons takes the later, typed one; any other, and the home screen's icon
 * (`apple`), keep the PNG.
 */
export function tabIcons(picture: string, vector: string | null | undefined) {
  const svg = ownVectorUrl(vector);
  return { icon: svg ? [{ url: picture }, { url: svg, type: "image/svg+xml" }] : picture, shortcut: picture, apple: picture };
}
