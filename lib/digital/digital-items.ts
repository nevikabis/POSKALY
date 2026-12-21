import { randomBytes } from "node:crypto";
import { and, asc, count, eq, gte, ilike, inArray, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codePools, codes, digitalItems, fulfilments, provisionEndpoints, products, DEFAULT_MAX_DOWNLOADS, LINK_HOURS, type CreditUnit, type DeliveryChannelsJson, type DeliveryKind } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { changedSinceReadError } from "../catalog/edit-version";
import { likeContains } from "../api/validate";
import { readTenantSecrets, writeTenantSecret } from "@/lib/port-shims/tenant-secrets";
import { assertDigitalOn, auditDigital, type DigitalActor } from "./digital-actor";
import { deleteDigitalFile, isDigitalFileKey } from "./digital-files";
import { isHttpsUrl, itemIsReady } from "./digital-rules";
import { sendProviderTest } from "./provider-call";
import { isDigitalRegion, MAX_DAILY_LIMIT, REGION_NOTE_MAX, type DigitalRegion } from "@/lib/pg/vocab/digital/regions";
import { reviewOn } from "./review-rules";

/**
 * CG3 W3-T7 (G9.1, G9.2; DG1, DG2): which products are digital and how each one is delivered.
 *
 * A digital product is a product of kind `digital` (W2-T1). Its delivery setup is one `digital_items` row, written here with
 * `digital.manage`; a product with no row is "Not set up" and is not delivered (a sale of it makes a fulfilment that stops with
 * "not set up" and alerts, so a sale is never refused at the till because of a missing setup). A provider address is https only;
 * its signing secret is a tenant secret, shown once when made or rolled and never read back.
 *
 * BT T3 Digital Goods (D-773): a digital goods shop (`digital.review`) may also set the most units one customer buys in a day
 * and where the item works (a region and a note); the sale enforces them (`daily-limits.ts`, the till's warning, the receipt).
 * Another type's save that sends them is refused; leaving them out keeps what is stored.
 */

export const DEFAULT_CHANNELS: DeliveryChannelsJson = { receipt: true, sms: true, email: true, portal: true };

export interface DigitalItemView {
  productId: string;
  name: string;
  sku: string | null;
  price: number;
  imageUrl: string | null;
  isDigitalKind: boolean;
  delivery: DeliveryKind | null;
  ready: boolean;
  poolId: string | null;
  poolName: string | null;
  poolAvailable: number | null;
  lowAlertAt: number | null;
  printOnReceipt: boolean;
  instructions: string | null;
  file: { name: string; size: number; contentType: string | null } | null;
  linkHours: number;
  maxDownloads: number;
  provider: { url: string; undoOnRefund: boolean; hasSecret: boolean; lastTestAt: string | null; lastTestOk: boolean | null; lastTestResponse: string | null } | null;
  credit: { amount: number; unit: CreditUnit; expiresDays: number | null } | null;
  channels: DeliveryChannelsJson;
  /** BT T3 (D-773): the most units one customer buys in a business day; null: no limit. */
  dailyLimit: number | null;
  /** BT T3 (D-773): where it works; null: not said (everywhere). */
  region: DigitalRegion | null;
  regionNote: string | null;
  sent30: number;
  failed30: number;
  revoked30: number;
  version: number | null;
}

const DAY_MS = 86_400_000;

async function statsOf(executor: Executor, productIds: string[], now: Date) {
  const map = new Map<string, { sent: number; failed: number; revoked: number }>();
  if (productIds.length === 0) return map;
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const rows = await executor
    .select({
      productId: fulfilments.productId,
      sent: sql<number>`count(*) filter (where ${fulfilments.status} = 'delivered' and ${fulfilments.deliveredAt} >= ${since})::int`,
      failed: sql<number>`count(*) filter (where ${fulfilments.status} in ('stopped') and ${fulfilments.createdAt} >= ${since})::int`,
      revoked: sql<number>`count(*) filter (where ${fulfilments.revokedAt} >= ${since})::int`,
    })
    .from(fulfilments)
    .where(inArray(fulfilments.productId, productIds))
    .groupBy(fulfilments.productId);
  for (const row of rows) map.set(row.productId, { sent: row.sent, failed: row.failed, revoked: row.revoked });
  return map;
}

async function viewsOf(executor: Executor, rows: Array<{ product: typeof products.$inferSelect; item: typeof digitalItems.$inferSelect | null }>, now: Date): Promise<DigitalItemView[]> {
  const itemIds = rows.flatMap((row) => (row.item ? [row.item._id] : []));
  const poolIds = [...new Set(rows.flatMap((row) => (row.item?.poolId ? [row.item.poolId] : [])))];
  const endpoints = itemIds.length ? await executor.select().from(provisionEndpoints).where(inArray(provisionEndpoints.itemId, itemIds)) : [];
  const pools = poolIds.length ? await executor.select().from(codePools).where(inArray(codePools._id, poolIds)) : [];
  const today = now.toISOString().slice(0, 10);
  const available = poolIds.length
    ? await executor
        .select({ poolId: codes.poolId, n: count() })
        .from(codes)
        .where(and(inArray(codes.poolId, poolIds), eq(codes.status, "available"), or(sql`${codes.expiresOn} is null`, gte(codes.expiresOn, today))))
        .groupBy(codes.poolId)
    : [];
  const stats = await statsOf(executor, rows.map((row) => row.product._id), now);
  return rows.map(({ product, item }) => {
    const endpoint = item ? endpoints.find((entry) => entry.itemId === item._id) ?? null : null;
    const pool = item?.poolId ? pools.find((entry) => entry._id === item.poolId) ?? null : null;
    const stat = stats.get(product._id) ?? { sent: 0, failed: 0, revoked: 0 };
    return {
      productId: product._id,
      name: product.name,
      sku: product.sku ?? null,
      price: product.price,
      imageUrl: product.images?.[0] ?? null,
      isDigitalKind: product.kind === "digital",
      delivery: item?.delivery ?? null,
      ready: item ? itemIsReady({ delivery: item.delivery, poolId: item.poolId, fileKey: item.fileKey, hasEndpoint: Boolean(endpoint), creditAmount: item.creditAmount, creditUnit: item.creditUnit }) : false,
      poolId: item?.poolId ?? null,
      poolName: pool?.name ?? null,
      poolAvailable: pool ? available.find((entry) => entry.poolId === pool._id)?.n ?? 0 : null,
      lowAlertAt: pool?.lowAlertAt ?? null,
      printOnReceipt: item?.printOnReceipt ?? true,
      instructions: item?.instructions ?? null,
      file: item?.fileKey ? { name: item.fileName ?? "download", size: item.fileSizeBytes ?? 0, contentType: item.fileContentType } : null,
      linkHours: item?.linkHours ?? 168,
      maxDownloads: item?.maxDownloads ?? DEFAULT_MAX_DOWNLOADS,
      provider: endpoint ? { url: endpoint.url, undoOnRefund: endpoint.undoOnRefund, hasSecret: true, lastTestAt: endpoint.lastTestAt?.toISOString() ?? null, lastTestOk: endpoint.lastTestOk, lastTestResponse: endpoint.lastTestResponse } : null,
      credit: item?.creditAmount && item.creditUnit ? { amount: item.creditAmount, unit: item.creditUnit, expiresDays: item.creditExpiresDays } : null,
      channels: item?.channels ?? DEFAULT_CHANNELS,
      dailyLimit: item?.dailyLimit ?? null,
      region: item?.region ?? null,
      regionNote: item?.regionNote ?? null,
      sent30: stat.sent,
      failed30: stat.failed,
      revoked30: stat.revoked,
      version: item?.version ?? null,
    };
  });
}

/** DG1: every product of kind `digital`, with its setup and the last 30 days. */
export async function listDigitalProducts(filter: { search?: string; readiness?: "ready" | "not_set_up"; page: number; limit: number }, now: Date = new Date()): Promise<{ items: DigitalItemView[]; total: number; lowPools: number }> {
  const db = getDb();
  const where = and(eq(products.kind, "digital"), filter.search ? or(ilike(products.name, likeContains(filter.search)), ilike(products.sku, likeContains(filter.search))) : undefined);
  const rows = await db.select({ product: products, item: digitalItems }).from(products).leftJoin(digitalItems, eq(digitalItems.productId, products._id)).where(where).orderBy(asc(products.name));
  let views = await viewsOf(db, rows, now);
  if (filter.readiness) views = views.filter((view) => (filter.readiness === "ready" ? view.ready : !view.ready));
  const lowPools = new Set(views.filter((view) => view.poolId && view.poolAvailable !== null && view.lowAlertAt !== null && view.poolAvailable <= view.lowAlertAt).map((view) => view.poolId)).size;
  return { items: views.slice((filter.page - 1) * filter.limit, filter.page * filter.limit), total: views.length, lowPools };
}

export async function readDigitalItem(productId: string, now: Date = new Date(), executor: Executor = getDb()): Promise<DigitalItemView> {
  const [row] = await executor.select({ product: products, item: digitalItems }).from(products).leftJoin(digitalItems, eq(digitalItems.productId, products._id)).where(eq(products._id, productId)).limit(1);
  if (!row) throw new NotFoundError("Product");
  return (await viewsOf(executor, [row], now))[0]!;
}

export interface DigitalItemInput {
  delivery: DeliveryKind;
  poolId?: string | null;
  printOnReceipt?: boolean;
  instructions?: string | null;
  linkHours?: number;
  maxDownloads?: number;
  provider?: { url: string; undoOnRefund?: boolean } | null;
  credit?: { amount: number; unit: CreditUnit; expiresDays?: number | null } | null;
  channels?: Partial<DeliveryChannelsJson>;
  /** The file already stored by `storeDigitalFile`; omitted keeps the current one. */
  file?: { key: string; name: string; size: number; contentType: string | null } | null;
  /** BT T3 (D-773): null clears; omitted keeps. A digital goods shop's only. */
  dailyLimit?: number | null;
  region?: DigitalRegion | null;
  regionNote?: string | null;
  version?: number | null;
}

function checkInput(input: DigitalItemInput): void {
  const problems: Record<string, string[]> = {};
  if (input.delivery === "code" && !input.poolId) problems.poolId = ["Choose a pool"];
  if (input.delivery === "provider") {
    if (!input.provider?.url || !isHttpsUrl(input.provider.url)) problems.provider = ["The address must start with https://"];
  }
  if (input.delivery === "credit") {
    if (!input.credit || !(input.credit.amount > 0)) problems.credit = ["Enter the credit amount"];
    else if (input.credit.expiresDays != null && (input.credit.expiresDays < 1 || input.credit.expiresDays > 3650)) problems.credit = ["Expiry is 1 to 3,650 days"];
  }
  if (input.linkHours !== undefined && !(LINK_HOURS as readonly number[]).includes(input.linkHours)) problems.linkHours = ["Choose 24 hours, 3 days, 7 days or 30 days"];
  if (input.maxDownloads !== undefined && (input.maxDownloads < 1 || input.maxDownloads > 100)) problems.maxDownloads = ["1 to 100 downloads"];
  if (input.file && !isDigitalFileKey(input.file.key)) problems.file = ["That file was not uploaded here"];
  if (input.dailyLimit != null && (!Number.isInteger(input.dailyLimit) || input.dailyLimit < 1 || input.dailyLimit > MAX_DAILY_LIMIT)) problems.dailyLimit = [`A whole number from 1 to ${MAX_DAILY_LIMIT.toLocaleString("en")}`];
  if (input.region != null && !isDigitalRegion(input.region)) problems.region = ["Choose a region from the list"];
  if (input.regionNote != null && input.regionNote.trim().length > REGION_NOTE_MAX) problems.regionNote = [`At most ${REGION_NOTE_MAX} characters`];
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
}

/** BT T3 (D-773): the limits a save sends, refused outside a digital goods shop (null and omitted are always fine). */
async function checkLimitsAllowed(input: DigitalItemInput): Promise<void> {
  const sends = input.dailyLimit != null || (input.region != null && input.region !== "global") || Boolean(input.regionNote?.trim());
  if (sends && !(await reviewOn())) throw new ValidationError({ dailyLimit: ["Daily limits and regions are for digital goods shops"] });
}

const newSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;

export interface SaveResult {
  item: DigitalItemView;
  /** A provider secret made or rolled by this save: shown once, never stored in the clear. */
  secret: string | null;
}

/** DG2 "Save": creates or replaces the setup of one digital product. A change applies to new sales only. */
export async function saveDigitalItem(productId: string, input: DigitalItemInput, actor: DigitalActor, now: Date = new Date()): Promise<SaveResult> {
  await assertDigitalOn();
  checkInput(input);
  await checkLimitsAllowed(input);
  const staleFile: string[] = [];
  const result = await withTransaction("digital.item.save", async (tx): Promise<SaveResult> => {
    const [product] = await tx.select().from(products).where(eq(products._id, productId)).limit(1);
    if (!product) throw new NotFoundError("Product");
    if (product.kind !== "digital") throw new ConflictError("This product is not digital. Change its kind on the product page.", { digitalRefusal: "not_digital" });
    if (input.delivery === "code") {
      const [pool] = await tx.select({ id: codePools._id }).from(codePools).where(eq(codePools._id, input.poolId!)).limit(1);
      if (!pool) throw new ValidationError({ poolId: ["That pool does not exist"] });
    }
    const [existing] = await tx.select().from(digitalItems).where(eq(digitalItems.productId, productId)).limit(1).for("update");
    if (existing && input.version != null && existing.version !== input.version) throw changedSinceReadError("setup");
    const channels: DeliveryChannelsJson = { ...(existing?.channels ?? DEFAULT_CHANNELS), ...input.channels, receipt: true };
    const keepFile = input.delivery === "file" ? input.file ?? (existing?.fileKey ? { key: existing.fileKey, name: existing.fileName ?? "download", size: existing.fileSizeBytes ?? 0, contentType: existing.fileContentType } : null) : null;
    if (input.delivery === "file" && !keepFile) throw new ValidationError({ file: ["Add the file customers download"] });
    if (existing?.fileKey && existing.fileKey !== keepFile?.key) staleFile.push(existing.fileKey);
    const values = {
      delivery: input.delivery,
      poolId: input.delivery === "code" ? input.poolId! : null,
      printOnReceipt: input.delivery === "code" ? input.printOnReceipt ?? existing?.printOnReceipt ?? true : true,
      instructions: input.delivery === "code" ? input.instructions?.trim().slice(0, 1000) || null : null,
      fileKey: keepFile?.key ?? null,
      fileName: keepFile?.name ?? null,
      fileSizeBytes: keepFile?.size ?? null,
      fileContentType: keepFile?.contentType ?? null,
      linkHours: input.linkHours ?? existing?.linkHours ?? 168,
      maxDownloads: input.maxDownloads ?? existing?.maxDownloads ?? DEFAULT_MAX_DOWNLOADS,
      creditAmount: input.delivery === "credit" ? input.credit!.amount : null,
      creditUnit: input.delivery === "credit" ? input.credit!.unit : null,
      creditExpiresDays: input.delivery === "credit" ? input.credit!.expiresDays ?? null : null,
      channels,
      dailyLimit: input.dailyLimit === undefined ? existing?.dailyLimit ?? null : input.dailyLimit,
      region: input.region === undefined ? existing?.region ?? null : input.region,
      regionNote: input.regionNote === undefined ? existing?.regionNote ?? null : input.regionNote?.trim() || null,
      updatedBy: actor.userId,
      updatedAt: now,
    };
    let itemId: string;
    if (existing) {
      await tx.update(digitalItems).set({ ...values, version: existing.version + 1 }).where(eq(digitalItems._id, existing._id));
      itemId = existing._id;
    } else {
      const [made] = await tx.insert(digitalItems).values({ productId, ...values, createdBy: actor.userId }).returning({ id: digitalItems._id });
      itemId = made!.id;
    }
    let secret: string | null = null;
    const [endpoint] = await tx.select().from(provisionEndpoints).where(eq(provisionEndpoints.itemId, itemId)).limit(1).for("update");
    if (input.delivery === "provider") {
      if (endpoint) {
        await tx.update(provisionEndpoints).set({ url: input.provider!.url, undoOnRefund: input.provider!.undoOnRefund ?? endpoint.undoOnRefund, updatedAt: now }).where(eq(provisionEndpoints._id, endpoint._id));
      } else {
        secret = newSecret();
        const ref = await writeTenantSecret(tx, `digital.endpoint.${itemId}`, secret);
        await tx.insert(provisionEndpoints).values({ itemId, url: input.provider!.url, secretRef: ref, undoOnRefund: input.provider!.undoOnRefund ?? false });
      }
    } else if (endpoint) {
      await tx.delete(provisionEndpoints).where(eq(provisionEndpoints._id, endpoint._id));
    }
    await auditDigital(actor, existing ? "UPDATE" : "CREATE", "digitalItem", itemId, product.name, `Delivery of ${product.name} set to ${input.delivery}`, { tx, ...(existing ? { before: { delivery: existing.delivery, dailyLimit: existing.dailyLimit, region: existing.region } } : {}), after: { delivery: input.delivery, dailyLimit: values.dailyLimit, region: values.region } });
    return { item: await readDigitalItem(productId, now, tx), secret };
  });
  for (const key of staleFile) await deleteDigitalFile(key).catch(() => undefined);
  return result;
}

/** DG2 "Roll secret": a new signing secret, shown once. Deliveries in flight sign with the new one from their next try. */
export async function rollProviderSecret(productId: string, actor: DigitalActor): Promise<{ secret: string }> {
  await assertDigitalOn();
  return withTransaction("digital.item.roll", async (tx) => {
    const [row] = await tx.select({ item: digitalItems, endpoint: provisionEndpoints }).from(digitalItems).innerJoin(provisionEndpoints, eq(provisionEndpoints.itemId, digitalItems._id)).where(eq(digitalItems.productId, productId)).limit(1).for("update");
    if (!row) throw new NotFoundError("Provider call");
    const secret = newSecret();
    const ref = await writeTenantSecret(tx, `digital.endpoint.${row.item._id}`, secret);
    await tx.update(provisionEndpoints).set({ secretRef: ref, updatedAt: new Date() }).where(eq(provisionEndpoints._id, row.endpoint._id));
    await auditDigital(actor, "UPDATE", "digitalItem", row.item._id, "Provider call", "Signing secret rolled", { tx });
    return { secret };
  });
}

/** The signing secret of an item, for the provider call only. */
export async function providerSecretOf(itemId: string, executor: Executor = getDb()): Promise<{ url: string; secret: string; undoOnRefund: boolean } | null> {
  const [endpoint] = await executor.select().from(provisionEndpoints).where(eq(provisionEndpoints.itemId, itemId)).limit(1);
  if (!endpoint) return null;
  const secret = (await readTenantSecrets([endpoint.secretRef], executor)).get(endpoint.secretRef);
  return secret ? { url: endpoint.url, secret, undoOnRefund: endpoint.undoOnRefund } : null;
}

/** DG2 "Send test": one signed call with `action: "test"`; the answer is kept on the endpoint and returned. */
export async function testProvider(productId: string, actor: DigitalActor, now: Date = new Date()): Promise<{ ok: boolean; response: string; durationMs: number }> {
  await assertDigitalOn();
  const db = getDb();
  const [item] = await db.select({ _id: digitalItems._id }).from(digitalItems).where(eq(digitalItems.productId, productId)).limit(1);
  if (!item) throw new NotFoundError("Provider call");
  const endpoint = await providerSecretOf(item._id, db);
  if (!endpoint) throw new ConflictError("Set the provider address first", { digitalRefusal: "no_provider" });
  const result = await sendProviderTest(endpoint, now);
  await db.update(provisionEndpoints).set({ lastTestAt: now, lastTestOk: result.ok, lastTestResponse: result.response.slice(0, 40) }).where(eq(provisionEndpoints.itemId, item._id));
  await auditDigital(actor, "UPDATE", "digitalItem", item._id, "Provider call", `Test call ${result.ok ? "answered" : "failed"} (${result.response})`);
  return result;
}

/** Counts for the product's side card (DG2 "Last 30 days"). */
export async function itemStats(productId: string, now: Date = new Date()) {
  return (await statsOf(getDb(), [productId], now)).get(productId) ?? { sent: 0, failed: 0, revoked: 0 };
}

