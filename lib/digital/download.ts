import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codes, digitalItems, fulfilments } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError } from "../api/errors";
import { getSettingsLean } from "../settings/settings-store";
import { openCode } from "./code-pools";
import { signedDownloadUrl } from "./digital-files";
import { DOWNLOAD_TOKEN, downloadState, withRegion, type DownloadState } from "./digital-rules";

/**
 * CG3 W3-T7 (G9.1; DG6): the page a customer opens from the link on their receipt or message. Anyone with the token (24
 * random characters, one per delivered unit) reads it; there is no sign-in. Opening the page counts nothing; `recordDownload`
 * counts one download and answers a short-lived signed URL. A link ends as the design says: expired, used up, refunded, or never
 * existed (all of which answer the same 404-free view with a `state`, so the page can show its own card). BT T2 Digital Goods
 * (D-772): a unit held for the shop's review answers `held` and a rejected one `declined`, with no code, file or credit. BT T3
 * (D-773): `region` says where it works ("Works only in USA"), as the receipt printed it.
 */

export interface PublicDownloadView {
  state: DownloadState;
  shop: { name: string; phone: string | null; email: string | null };
  kind: "file" | "code" | "credit" | "provider" | null;
  product: string | null;
  saleNumber: string | null;
  boughtAt: string | null;
  file: { name: string; size: number; contentType: string | null } | null;
  downloadsLeft: number | null;
  maxDownloads: number | null;
  expiresOn: string | null;
  code: string | null;
  instructions: string | null;
  credit: { amount: string; unit: string; expiresOn: string | null } | null;
  region: string | null;
}

async function digitalItemInstructions(itemId: string, executor: Executor = getDb()) {
  const [item] = await executor.select().from(digitalItems).where(eq(digitalItems._id, itemId)).limit(1);
  return item ?? null;
}

async function shopOf(): Promise<PublicDownloadView["shop"]> {
  const settings = await getSettingsLean();
  const general = settings.general as { storeName?: string; storePhone?: string; storeEmail?: string } | undefined;
  return { name: general?.storeName?.trim() || "Your shop", phone: general?.storePhone ?? null, email: general?.storeEmail ?? null };
}

const empty = (state: DownloadState, shop: PublicDownloadView["shop"]): PublicDownloadView => ({ state, shop, kind: null, product: null, saleNumber: null, boughtAt: null, file: null, downloadsLeft: null, maxDownloads: null, expiresOn: null, code: null, instructions: null, credit: null, region: null });

export async function readDownload(token: string, now: Date = new Date()): Promise<PublicDownloadView> {
  const shop = await shopOf();
  if (!DOWNLOAD_TOKEN.test(token)) return empty("not_found", shop);
  const db = getDb();
  const [f] = await db.select().from(fulfilments).where(eq(fulfilments.downloadToken, token)).limit(1);
  const state = downloadState(f ? { revokedAt: f.revokedAt, linkExpiresAt: f.linkExpiresAt, downloadsUsed: f.downloadsUsed, maxDownloads: f.maxDownloads, status: f.status } : null, now);
  if (!f) return empty(state, shop);
  const base = { ...empty(state, shop), kind: f.delivery, product: f.productName, saleNumber: f.saleNumber, boughtAt: f.createdAt.toISOString(), expiresOn: f.linkExpiresAt?.toISOString().slice(0, 10) ?? null, region: f.regionLine ?? null };
  if (state !== "ok") return base;
  if (f.delivery === "file") {
    const item = await digitalItemInstructions(f.itemId);
    return { ...base, file: item?.fileKey ? { name: item.fileName ?? "download", size: item.fileSizeBytes ?? 0, contentType: item.fileContentType ?? null } : null, downloadsLeft: Math.max(0, (f.maxDownloads ?? 0) - f.downloadsUsed), maxDownloads: f.maxDownloads };
  }
  if (f.delivery === "code") {
    const [row] = await db.select().from(codes).where(eq(codes.fulfilmentId, f._id)).limit(1);
    const item = await digitalItemInstructions(f.itemId);
    return { ...base, code: row && row.status === "sold" ? openCode(row) : null, instructions: item?.instructions ?? null };
  }
  if (f.delivery === "credit") return { ...base, credit: { amount: String(f.creditAmount ?? 0), unit: f.creditUnit ?? "", expiresOn: f.creditExpiresOn } };
  return base;
}

/** One download: checks the link again, counts it, answers the signed URL. The count and the check are one locked step. */
export async function recordDownload(token: string, now: Date = new Date()): Promise<{ url: string; downloadsLeft: number }> {
  if (!DOWNLOAD_TOKEN.test(token)) throw new NotFoundError("Download");
  return withTransaction("digital.download", async (tx) => {
    const [f] = await tx.select().from(fulfilments).where(eq(fulfilments.downloadToken, token)).limit(1).for("update");
    if (!f || f.delivery !== "file") throw new NotFoundError("Download");
    const state = downloadState({ revokedAt: f.revokedAt, linkExpiresAt: f.linkExpiresAt, downloadsUsed: f.downloadsUsed, maxDownloads: f.maxDownloads, status: f.status }, now);
    if (state !== "ok") throw new ConflictError("This link has ended", { digitalRefusal: state });
    const item = await digitalItemInstructions(f.itemId, tx);
    if (!item?.fileKey) throw new NotFoundError("File");
    const url = await signedDownloadUrl(item.fileKey, item.fileName ?? "download");
    if (!url) throw new ConflictError("The file cannot be sent from this storage", { digitalRefusal: "unsigned" });
    await tx.update(fulfilments).set({ downloadsUsed: f.downloadsUsed + 1, updatedAt: now }).where(eq(fulfilments._id, f._id));
    return { url, downloadsLeft: Math.max(0, (f.maxDownloads ?? 0) - f.downloadsUsed - 1) };
  });
}

/** DG7: what a sale's receipt prints under "Digital items" (the receipt model reads this by sale id). BT T3 (D-773): with where it works. */
export async function receiptLinesOfSale(saleId: string): Promise<Array<{ fulfilmentId: string; line: string; qrLink: string | null }>> {
  const rows = await getDb().select().from(fulfilments).where(eq(fulfilments.saleId, saleId));
  return rows.filter((row) => row.receiptLine && !row.revokedAt).map((row) => ({ fulfilmentId: row._id, line: withRegion(row.receiptLine!, row.regionLine), qrLink: row.delivery === "file" && row.downloadToken ? row.downloadToken : null }));
}

