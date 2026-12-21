/**
 * posify-cloud (SVG logos and icons, the owner's request of 2026-11-29): a logo or an icon uploaded as an SVG is kept as
 * two things, a PNG (the picture every address, app and mail already reads) and its sanitized vector, which the API
 * alone serves, as an image that runs and loads nothing. A page draws the vector where there is one; everything that is
 * not a page (the image optimizer, the till's offline cache, a favicon's fallback, a web app manifest) keeps the PNG.
 *
 * Pure, and not a client module: a server component, a route and a client component all ask here.
 */

import { parseVectorUrl } from "@/lib/storage/vector-url";

/**
 * An address a vector may have: this app's own (`/api/media/vectors/<folder>.svg`, lib/storage/vector-url.ts). Anything
 * else is not used, so a setting can never point an `<img>` at another site. (RC-4: one business, so no platform
 * brand image as in Posmic.)
 */
export function ownVectorUrl(value: unknown): string | undefined {
  return typeof value === "string" && parseVectorUrl(value) ? value : undefined;
}

/** The address a page's `<img>` shows for a picture: its vector when it has one (sharp at every size), else the picture itself. */
export function screenImage(picture: string | null | undefined, vector: string | null | undefined): string | undefined {
  return ownVectorUrl(vector) ?? (picture?.trim() || undefined);
}

// Posmic's `tabIcons` (Next metadata icons) is not ported: this app sets the tab's icon links in
// providers/app-settings-provider.tsx, which adds the typed SVG link after the PNG's.
