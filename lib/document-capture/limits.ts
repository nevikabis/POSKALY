/**
 * POS-167 (D-872): what a captured document may be. Apart from picture.ts so the three buttons (the till's first load) read the
 * accepted types without pulling the picture code in with them.
 */

export const DOCUMENT_ACCEPT = "application/pdf,image/jpeg,image/png";
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
/** A picture's longer side in pixels, as sent and as a scanned page is made. */
export const LONGEST_SIDE = 2400;
export const JPEG_QUALITY = 0.85;
/** Pages of one scanned document. */
export const MAX_PAGES = 12;
