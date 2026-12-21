/** POS-146: pictures of room types and rooms: at most ten each, kept as addresses, the first the cover. */
export const MAX_ROOM_PICTURES = 10;

/**
 * Whether a page of this app can show a picture from this address: a stored file's path, or a web address (http on this
 * machine's loopback for a development bucket, https elsewhere), as the server's `imageList` keeps them.
 * posify port: posmic also checked its page content rules (STORAGE_ORIGINS, the storage providers); posify's pages have no
 * image rule, so any https address shows.
 */
export function pictureShows(link: string): boolean {
  if (link.startsWith("/")) return !link.startsWith("//");
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}
