/**
 * SVG logos and icons (the owner's request of 2026-11-29): the headers every sanitized SVG leaves the API with, a
 * shop's (modules/files) and the platform's own (modules/platform-brand). Here (RC-4): the one route that serves a
 * kept vector, `GET /api/media/vectors/<folder>.svg`.
 *
 * The file was sanitized before it was kept, and these hold whatever a sanitizer could miss: read as an image and
 * nothing else (`nosniff`), and opened by itself in a tab it runs no script, loads nothing from anywhere and may only
 * style itself (the policy; `sandbox` on top, as the platform's PNG images have). A page shows it through `<img>`,
 * where a browser runs nothing of an image anyway.
 */
export const SVG_IMAGE_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "image/svg+xml",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  // The shop's pages and a page on another origin (an email's web view) all show it.
  "cross-origin-resource-policy": "cross-origin",
};
