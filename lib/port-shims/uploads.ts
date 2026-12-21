/**
 * BT port wave 5: posmic's uploaded-file registry (`files`), which a lab result's report PDF names. Posify has no such
 * registry: no file is found, so a lab result is text only (docs/CLOUD_PORT.md, Stubs).
 */

export type FileKind = "image" | "document";

export interface UploadedFile {
  _id: string;
  status: "pending" | "stored" | "discarded";
  contentType: string;
}

export function fileKindOf(contentType: string): FileKind {
  return contentType.startsWith("image/") ? "image" : "document";
}

export async function findUploadedFile(_fileId: string): Promise<UploadedFile | null> {
  return null;
}
