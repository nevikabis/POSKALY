import { apiFetch } from "@/lib/api/fetch";
import { refusalOfBody } from "@/lib/api/refusal";
import { hGet, hPost, hPut } from "./hotel-api";

/**
 * POS-167 (D-871): the screens' calls for the papers of a hotel guest (lib/hotel/contracts/hotel.ts, guestDocument*),
 * through `hotelCall` so the business is named: an address opened in a tab of its own carries none and is refused. Nothing of a
 * stored paper is asked for until a person presses Open: the list holds no bytes, and each opening is a line in the activity log.
 */

export const PAPER_KINDS = ["passport", "nid", "driving_licence", "visa", "other"] as const;
export type PaperKind = (typeof PAPER_KINDS)[number];

/** A paper as the list answers it (HotelGuestDocumentSchema). */
export interface GuestPaper {
  id: string;
  kind: PaperKind;
  name: string | null;
  contentType: "application/pdf" | "image/jpeg" | "image/png";
  size: number;
  addedAt: string;
  addedBy: string | null;
  mayChange: boolean;
}

export interface GuestPapers {
  documents: GuestPaper[];
  /** All the current papers, also those this person may not see. */
  count: number;
  limit: number;
  mayOpen: boolean;
  mayAdd: boolean;
}

/** What goes to the API for a paper: the kind, the name (null: the kind's words) and the file. */
export interface PaperDraft {
  kind: PaperKind;
  name: string | null;
  file: File;
}

/** The kind a new paper starts as: the ID's kind chosen in the form, else a national ID. */
export function paperKindOfId(idKind: string | null | undefined): PaperKind {
  switch (idKind) {
    case "passport":
    case "nid":
    case "driving_licence":
    case "other":
      return idKind;
    case "birth_certificate":
      return "other";
    default:
      return "nid";
  }
}

const base = (guestId: string) => `/guests/${guestId}/documents`;

export async function loadPapers(guestId: string): Promise<GuestPapers> {
  const answer = await hGet<GuestPapers>(base(guestId));
  // An answer of another shape has no words of its own: the screen says the documents could not be loaded.
  if (!answer || !Array.isArray(answer.documents)) throw new Error("");
  return answer;
}

async function dataOf(file: File): Promise<string> {
  const { fileToDataUrl } = await import("@/lib/document-capture/picture");
  return fileToDataUrl(file);
}

export async function addPaper(guestId: string, draft: PaperDraft): Promise<GuestPaper> {
  return hPost<GuestPaper>(base(guestId), { kind: draft.kind, name: draft.name, data: await dataOf(draft.file) });
}

export async function changePaper(guestId: string, paperId: string, change: { kind?: PaperKind; name?: string | null; file?: File }): Promise<GuestPaper> {
  const { file, ...rest } = change;
  return hPut<GuestPaper>(`${base(guestId)}/${paperId}`, { ...rest, ...(file ? { data: await dataOf(file) } : {}) });
}

export async function removePaper(guestId: string, paperId: string): Promise<void> {
  await hPost(`${base(guestId)}/${paperId}/remove`, {});
}

/** A paper's bytes, held only by the caller: they are not kept anywhere here. */
export interface OpenedPaper {
  blob: Blob;
}

/**
 * Opening: ask for the link (it names the person and the business, and lives two minutes), then fetch the bytes with the app's own
 * fetch so the business is named, and give them back to be shown from memory. The type is the link's, not the answer's header.
 */
export async function openPaper(guestId: string, paperId: string): Promise<OpenedPaper> {
  const link = await hPost<{ url: string; contentType: string }>(`${base(guestId)}/${paperId}/link`, {});
  const response = await apiFetch(link.url, { method: "GET" });
  if (!response.ok) {
    const json = (await response.json().catch(() => null)) as unknown;
    throw refusalOfBody(json as never, response);
  }
  return { blob: new Blob([await response.arrayBuffer()], { type: link.contentType }) };
}

/** What a paper's name shows: the name, or the kind's words when there is none. */
export const paperTitle = (name: string | null | undefined, kindWords: string): string => name?.trim() || kindWords;
