import { createHash } from "node:crypto";

/** The longest link and dedupe key a bell row holds, as models/notification.model.ts allowed. */
export const MAX_LINK_LENGTH = 2048;
export const MAX_DEDUPE_KEY_LENGTH = 200;

/** Hex characters of the key's SHA-256 kept when a key is shortened (96 bits). */
const HASH_LENGTH = 24;

/**
 * A dedupe key that fits the row. A key within the limit is returned as it is
 * (so rows already written keep deduplicating); a longer one keeps its readable
 * start and ends in a hash of the WHOLE key, so the same event always shortens
 * to the same key and two different events never share one.
 */
export function fitDedupeKey(key: string): string {
  if (key.length <= MAX_DEDUPE_KEY_LENGTH) return key;
  const hash = createHash("sha256").update(key).digest("hex").slice(0, HASH_LENGTH);
  return `${key.slice(0, MAX_DEDUPE_KEY_LENGTH - HASH_LENGTH - 1)}~${hash}`;
}

/**
 * A link that fits the row: as given when it fits, else without its query and
 * fragment (the page still opens), else none. Never cut mid-way: a clipped
 * link would open the wrong page.
 */
export function fitLink(link: string | null | undefined): string | null {
  if (!link) return null;
  if (link.length <= MAX_LINK_LENGTH) return link;
  const withoutQuery = link.split(/[?#]/, 1)[0] ?? "";
  return withoutQuery.length <= MAX_LINK_LENGTH ? withoutQuery : null;
}
