/**
 * SVG logos and icons (the owner's request of 2026-11-29): the address a sanitized SVG is served at, by this app
 * itself (`GET /api/media/vectors/<folder>.svg`), and its tie to the PNG made from it. Pure, no imports: the settings'
 * readers, the brand image helper and the upload all ask here.
 *
 * Here (RC-4; Posmic's names its tenant and its files-service row instead): a picture uploaded as an SVG is a PNG in
 * the bucket (`<prefix><year>/<month>/<random folder>/<name>.png`, the address every record holds and every reader
 * takes) with its sanitized vector kept beside it, under the same random folder (`media_vectors.folder`). The vector's
 * address names that folder:
 *
 *   /api/media/vectors/<random folder>.svg
 *
 * It is relative (this app's own origin), and it carries the folder so that it is no easier to guess than the PNG's
 * own address. A record keeps it beside the picture's address (`general.logoUrl` and `general.logoVectorUrl`);
 * {@link vectorOfPicture} is the check, made at every read, that the two still name one upload: a logo changed by a
 * screen that knows nothing of vectors (the media library, an import) leaves a stale vector address, which is then
 * not used.
 */

/** The random folder of an upload's key (`<milliseconds>-<128 random bits>`, lib/storage/key.ts). */
const FOLDER = /^\d{1,16}-[0-9a-f]{32}$/;
const VECTOR_URL = /^\/api\/media\/vectors\/(\d{1,16}-[0-9a-f]{32})\.svg$/;

export interface VectorAddress {
  /** The random folder of the PNG's key, which the vector is kept under. */
  folder: string;
}

export function isVectorFolder(value: unknown): value is string {
  return typeof value === "string" && FOLDER.test(value);
}

export function vectorUrl(address: VectorAddress): string {
  return `/api/media/vectors/${address.folder}.svg`;
}

/** What a vector address names, or null for anything that is not one. */
export function parseVectorUrl(url: unknown): VectorAddress | null {
  const match = typeof url === "string" ? VECTOR_URL.exec(url) : null;
  return match?.[1] ? { folder: match[1] } : null;
}

/** The random folder of a stored key or a picture's address (its last folder), or null when it has none. */
export function folderOfPicture(picture: string): string | null {
  const [path = ""] = picture.split(/[?#]/, 1);
  const segments = path.split("/");
  const folder = segments.at(-2);
  return segments.length >= 2 && isVectorFolder(folder) ? folder : null;
}

/**
 * `vector` when it is the vector of the PNG at `picture` (the same random folder, a `.png`); null otherwise: no
 * vector, a stale one, or anything that is not a vector address.
 */
export function vectorOfPicture(picture: unknown, vector: unknown): string | null {
  const address = parseVectorUrl(vector);
  if (!address || typeof picture !== "string" || typeof vector !== "string") return null;
  const [path = ""] = picture.split(/[?#]/, 1);
  if (!/\.png$/i.test(path)) return null;
  return folderOfPicture(picture) === address.folder ? vector : null;
}
