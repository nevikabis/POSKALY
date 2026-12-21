import type { POSCategory, POSProduct } from "@/lib/pos/pos-types";
import type { TenderKind } from "@/lib/settings/sections/tenders";

/**
 * The register's local store (main-app's lib/pos/offline-db.ts, extended to
 * D-E13): a catalogue snapshot to sell from, the rest of the snapshot (tax
 * tables, settings, customers, quick keys), and an outbox of everything
 * taken while the connection was down — sales, register sessions opened and
 * closed, cash events, customers created.
 *
 * IndexedDB rather than `localStorage`: a catalogue is thousands of products
 * with variants, well past the ~5MB ceiling, and every localStorage read is
 * synchronous. Everything is scoped by REGISTER: two tills in one browser
 * profile must not sell from each other's stock snapshot or drain each
 * other's outbox.
 *
 * Every outbox entry carries the client's own idempotency key
 * (`clientRequestId`), which is also its primary key: one write can only
 * queue once, and the server answers a replay with the first result.
 */

const DB_NAME = "posify-pos";
/**
 * Bumped when a store's shape changes. `onupgradeneeded` only CREATES stores
 * that are absent — it deletes nothing — so raising this keeps every store as
 * it stands. The outbox holds writes that took real money and have not
 * reached the server; dropping it would destroy takings.
 */
const DB_VERSION = 1;

const CATALOG_STORE = "catalog";
const SNAPSHOT_STORE = "snapshot";
const OUTBOX_STORE = "outbox";

/** A catalogue snapshot for one register. */
export interface OfflineCatalogSnapshot {
  /** The register id — the primary key. */
  scope: string;
  products: POSProduct[];
  categories: POSCategory[];
  /** ISO timestamp, shown to the cashier so stale stock is visibly stale. */
  savedAt: string;
}

/** The rest of what the till needs offline (lib/pos/pos-snapshot.ts), as JSON. */
export interface OfflineMetaSnapshot {
  scope: string;
  savedAt: string;
  data: Record<string, unknown>;
}

/**
 * The kinds of write the till may queue (D-E13). Returns, voids and the back office are online only.
 * HRM W1-B added `clock_event` (docs/HRM_PLAN.md P11): a time clock event taken without a PIN, which the
 * server takes as unconfirmed.
 */
export const OUTBOX_KINDS = ["sale", "session_open", "session_event", "session_close", "customer_create", "clock_event"] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

/**
 * How a queued write is progressing. `needs_review` is the important one:
 * the server refused it on the merits — almost always stock sold by another
 * till while this one was offline. The goods have left the shop and the
 * money is in the drawer, so the entry is kept and raised to a human rather
 * than retried forever or dropped. There is deliberately no "syncing".
 */
export type OutboxStatus = "pending" | "needs_review";

export interface OutboxEntryBase {
  /** The idempotency key. Also the primary key, so one write can only queue once. */
  clientRequestId: string;
  /** The register id. */
  scope: string;
  kind: OutboxKind;
  /** Exactly the body the kind's route expects. */
  payload: Record<string, unknown>;
  status: OutboxStatus;
  queuedAt: string;
  attempts: number;
  lastError?: string;
  /** The operator who took it, for the review list. */
  cashierId?: string;
}

export interface OfflineSaleEntry extends OutboxEntryBase {
  kind: "sale";
  /** Shown on the receipt handed over at the counter. */
  localReceiptNumber: string;
  /** Cart snapshot, so the queue can be reviewed without decoding the payload. */
  items: Array<{ name: string; quantity: number; price: number }>;
  total: number;
}

export interface OfflineSessionOpenEntry extends OutboxEntryBase {
  kind: "session_open";
  /** The key the till knows the session by until the replay answers. */
  sessionKey: string;
  openingFloat: number;
}

export interface OfflineSessionEventEntry extends OutboxEntryBase {
  kind: "session_event";
  sessionRef: string;
  eventKind: "in" | "out" | "no_sale";
  amount: number;
}

export interface OfflineSessionCloseEntry extends OutboxEntryBase {
  kind: "session_close";
  sessionRef: string;
  counted: Partial<Record<TenderKind, number>>;
}

export interface OfflineCustomerCreateEntry extends OutboxEntryBase {
  kind: "customer_create";
  name: string;
}

/** A time clock event taken offline (HRM P11): who, what and when, for the review list; the payload carries no PIN. */
export interface OfflineClockEventEntry extends OutboxEntryBase {
  kind: "clock_event";
  employeeName: string;
  action: "clock_in" | "break_start" | "break_end" | "clock_out";
  /** When it happened, on this device's clock (ISO). */
  at: string;
}

export type OutboxEntry =
  | OfflineSaleEntry
  | OfflineSessionOpenEntry
  | OfflineSessionEventEntry
  | OfflineSessionCloseEntry
  | OfflineCustomerCreateEntry
  | OfflineClockEventEntry;

/**
 * How many unsynced sales one register may hold. Not a storage limit — a
 * signal: a register that has queued this many has been offline most of a
 * busy shift, and an unbounded queue fails worst (quota hit, the till
 * refuses sales with a customer waiting). 500 is roughly a day of a fast
 * counter.
 */
export const MAX_QUEUED_SALES = 500;

/** Thrown when this browser cannot store a sale at all (private mode, blocked site data). */
export class OfflineStorageUnavailableError extends Error {
  constructor() {
    super("This browser cannot store offline sales");
    this.name = "OfflineStorageUnavailableError";
  }
}

/** Thrown when the queue is full, so the caller can say why rather than "failed". */
export class OutboxFullError extends Error {
  constructor() {
    super("This register has too many unsynced sales. Reconnect to sync before taking more.");
    this.name = "OutboxFullError";
  }
}

export function offlineScope(registerId?: string | null): string {
  return registerId || "default";
}

function isAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CATALOG_STORE)) db.createObjectStore(CATALOG_STORE, { keyPath: "scope" });
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE, { keyPath: "scope" });
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const store = db.createObjectStore(OUTBOX_STORE, { keyPath: "clientRequestId" });
        // Draining is always "this register's queue, oldest write first".
        store.createIndex("scope_queuedAt", ["scope", "queuedAt"]);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    // Another tab is holding an older version open: fail rather than hang.
    request.onblocked = () => reject(new Error("POS offline storage is open in another tab"));
  }).catch((error) => {
    // A failed open is not cached: a private window that later gets storage may try again.
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

function runRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function runTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// ---------------------------------------------------------------- catalogue

export async function saveCatalogSnapshot(snapshot: OfflineCatalogSnapshot): Promise<void> {
  if (!isAvailable()) return;
  const db = await openDB();
  const tx = db.transaction(CATALOG_STORE, "readwrite");
  tx.objectStore(CATALOG_STORE).put(snapshot);
  await runTransaction(tx);
}

export async function readCatalogSnapshot(scope: string): Promise<OfflineCatalogSnapshot | null> {
  if (!isAvailable()) return null;
  const db = await openDB();
  const tx = db.transaction(CATALOG_STORE, "readonly");
  const result = await runRequest(tx.objectStore(CATALOG_STORE).get(scope) as IDBRequest<OfflineCatalogSnapshot | undefined>);
  return result ?? null;
}

export async function saveMetaSnapshot(snapshot: OfflineMetaSnapshot): Promise<void> {
  if (!isAvailable()) return;
  const db = await openDB();
  const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
  tx.objectStore(SNAPSHOT_STORE).put(snapshot);
  await runTransaction(tx);
}

export async function readMetaSnapshot(scope: string): Promise<OfflineMetaSnapshot | null> {
  if (!isAvailable()) return null;
  const db = await openDB();
  const tx = db.transaction(SNAPSHOT_STORE, "readonly");
  const result = await runRequest(tx.objectStore(SNAPSHOT_STORE).get(scope) as IDBRequest<OfflineMetaSnapshot | undefined>);
  return result ?? null;
}

// ------------------------------------------------------------------- outbox

/**
 * Queue a write. `add`, not `put`: the key is the write's idempotency key,
 * so a double-submit is refused here rather than queued twice. A
 * `ConstraintError` means this exact write is already queued, which is
 * success from the caller's point of view. A sale counts against the
 * register's cap; the other kinds are few and never refused for it.
 */
export async function enqueueOutbox(entry: OutboxEntry): Promise<void> {
  if (!isAvailable()) throw new OfflineStorageUnavailableError();
  if (entry.kind === "sale") {
    const existing = await listQueued(entry.scope);
    if (existing.filter((row) => row.kind === "sale").length >= MAX_QUEUED_SALES) throw new OutboxFullError();
  }
  const db = await openDB();
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  const request = tx.objectStore(OUTBOX_STORE).add(entry);
  try {
    await runRequest(request);
    await runTransaction(tx);
  } catch (error) {
    if ((error as DOMException)?.name === "ConstraintError") return;
    throw error;
  }
}

/** Main-app's name for queueing a sale; the same outbox. */
export async function enqueueSale(sale: OfflineSaleEntry): Promise<void> {
  return enqueueOutbox(sale);
}

/** This register's queue, oldest write first, through the index. */
export async function listQueued(scope: string): Promise<OutboxEntry[]> {
  if (!isAvailable()) return [];
  const db = await openDB();
  const tx = db.transaction(OUTBOX_STORE, "readonly");
  const range = IDBKeyRange.bound([scope, ""], [scope, "￿"]);
  return runRequest(tx.objectStore(OUTBOX_STORE).index("scope_queuedAt").getAll(range) as IDBRequest<OutboxEntry[]>);
}

/** Every register's queue, oldest first (the drain groups it by register). */
export async function listAllQueued(): Promise<OutboxEntry[]> {
  if (!isAvailable()) return [];
  const db = await openDB();
  const tx = db.transaction(OUTBOX_STORE, "readonly");
  const rows = await runRequest(tx.objectStore(OUTBOX_STORE).getAll() as IDBRequest<OutboxEntry[]>);
  return rows.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.clientRequestId.localeCompare(b.clientRequestId));
}

/** Only the sales, for the banner and the review dialog. */
export async function listAllQueuedSales(): Promise<OfflineSaleEntry[]> {
  return (await listAllQueued()).filter((row): row is OfflineSaleEntry => row.kind === "sale");
}

export async function readQueued(clientRequestId: string): Promise<OutboxEntry | null> {
  if (!isAvailable()) return null;
  const db = await openDB();
  const tx = db.transaction(OUTBOX_STORE, "readonly");
  const row = await runRequest(tx.objectStore(OUTBOX_STORE).get(clientRequestId) as IDBRequest<OutboxEntry | undefined>);
  return row ?? null;
}

export async function updateQueued(entry: OutboxEntry): Promise<void> {
  if (!isAvailable()) return;
  const db = await openDB();
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  tx.objectStore(OUTBOX_STORE).put(entry);
  await runTransaction(tx);
}

/**
 * Called once the server has confirmed the write exists — or when a human has
 * reviewed a refused one, recorded it by hand, and discards the queued copy
 * (`POSOfflineReviewDialog`). Never from any automatic path on a refusal.
 */
export async function removeQueued(clientRequestId: string): Promise<void> {
  if (!isAvailable()) return;
  const db = await openDB();
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  tx.objectStore(OUTBOX_STORE).delete(clientRequestId);
  await runTransaction(tx);
}
