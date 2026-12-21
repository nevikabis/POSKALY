import "server-only";

import { cache } from "react";
import { eq } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { requestMemo } from "@/lib/api/request-scope";
import { getDb } from "@/lib/pg/client";
import { settings as settingsTable } from "@/lib/pg/schema";
import { runTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import {
  castSettingsPath,
  SettingsCastError,
  settingsDefaults,
  settingsPathProblems,
  withDefaults,
} from "@/lib/settings/settings-schema";
import {
  SETTINGS_SECTIONS,
  SETTINGS_SINGLETON_KEY,
  type SettingsData,
  type SettingsSection,
} from "@/lib/settings/settings-types";

/**
 * The business's settings on PostgreSQL: one row (`settings`, key
 * "singleton"), each section a JSONB column (lib/pg/schema/identity.ts).
 *
 * Reads come back with every default filled in, as the MongoDB document's
 * did (lib/settings/settings-schema.ts). Writes are dotted paths, cast and
 * checked by the same schema, and land only on the paths written: of two
 * saves of different keys in one section, neither undoes the other. The
 * first read of a brand-new business creates the row with every default
 * stored, as the MongoDB upsert did.
 *
 * - `getSettingsLean()`: the request's one read, shared by every caller in it;
 *   never mutate what it returns.
 * - `getSettings()`: a copy of that read the caller may change freely.
 * - `loadSettingsDraft()` → `draft.set(path, value)` → `draft.save()`: the
 *   write the Mongoose document's `set`/`save` was.
 * - `updateSettings({ path: value })`: the same in one call.
 */

type SettingsRow = typeof settingsTable.$inferSelect;

/** The row as every reader gets it: the sections with their defaults, the machinery as it is. */
function toSettingsData(row: SettingsRow): SettingsData {
  const data: Record<string, unknown> = { _id: row._id, key: row.key };
  for (const section of SETTINGS_SECTIONS) data[section] = withDefaults(section, row[section]);
  if (row.installedAt) data.installedAt = row.installedAt;
  // BT port wave 0: the locked business type (lib/business-type); null until /install chooses it.
  data.businessType = row.businessType ?? null;
  // Released leases are null, as MongoDB stored them.
  if (row.installClaimedAt !== undefined) data.installClaimedAt = row.installClaimedAt;
  if (Object.keys(row.sectionRevisions ?? {}).length > 0) data.sectionRevisions = { ...row.sectionRevisions };
  if (row.updatedBy) data.updatedBy = row.updatedBy;
  data.createdAt = row.createdAt;
  data.updatedAt = row.updatedAt;
  return data as unknown as SettingsData;
}

async function selectRow(executor: Executor, lock: boolean): Promise<SettingsRow | null> {
  const query = executor.select().from(settingsTable).where(eq(settingsTable.key, SETTINGS_SINGLETON_KEY)).limit(1);
  const [row] = lock ? await query.for("update") : await query;
  return row ?? null;
}

/**
 * The row, created with every default stored when the business has none yet.
 * Two first reads racing both insert; the unique key keeps one, and the other
 * reads it.
 */
async function ensureRow(executor: Executor, lock = false): Promise<SettingsRow> {
  const existing = await selectRow(executor, lock);
  if (existing) return existing;
  await executor
    .insert(settingsTable)
    .values({ key: SETTINGS_SINGLETON_KEY, ...settingsDefaults() })
    .onConflictDoNothing({ target: settingsTable.key });
  const created = await selectRow(executor, lock);
  if (!created) throw new Error("The settings row could not be created");
  return created;
}

async function loadSettingsData(): Promise<SettingsData> {
  return toSettingsData(await ensureRow(getDb()));
}

/**
 * Read-only settings, memoised per request, as a plain object every caller in
 * the request shares: never change what it returns (`getSettings()` gives a
 * copy). A route handler opts into the memo with `withRequestScope`
 * (lib/api/request-scope.ts); a server component render gets it from React's
 * `cache`. Outside both (scripts, tests, jobs) every call reads.
 */
export const getSettingsLean: () => Promise<SettingsData> = cache(() =>
  requestMemo("pg:settings:lean", loadSettingsData),
);

/**
 * The settings as a copy the caller may change: one per request, from the
 * request's one read. Changing it saves nothing; writes go through
 * `updateSettings` or a draft.
 */
export const getSettings: () => Promise<SettingsData> = cache(() =>
  requestMemo("pg:settings", async () => structuredClone(await getSettingsLean())),
);

/** Creates the row on a brand-new database, with every default stored. */
export async function ensureSettingsRow(executor: Executor = getDb()): Promise<void> {
  await ensureRow(executor);
}

/**
 * The settings as stored right now, past any memo, or null before the row
 * exists (nothing is created). For a read that must see a save made earlier
 * in the same request: the auth instance rebuilt after a security save, the
 * store name a password is checked against during the install.
 */
export async function readStoredSettings(executor: Executor = getDb()): Promise<SettingsData | null> {
  const row = await selectRow(executor, false);
  return row ? toSettingsData(row) : null;
}

// ── Writing ──────────────────────────────────────────────────────────────────

/** A save refused because a section's save count moved since it was read (`expectRevisions`). */
export class SettingsRevisionConflictError extends Error {
  constructor(readonly section: string) {
    super(`The settings section "${section}" was saved by someone else meanwhile`);
    this.name = "SettingsRevisionConflictError";
  }
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** Writes `value` at a dotted path of `target`, making the blocks on the way; `undefined` unsets it. */
function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  let node = target;
  for (const key of keys.slice(0, -1)) {
    if (!isPlainRecord(node[key])) node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  const last = keys[keys.length - 1]!;
  if (value === undefined) delete node[last];
  else node[last] = value;
}

export interface SettingsSaveOptions {
  /** The caller's transaction; without one the save runs in its own. */
  tx?: Tx | null;
  /**
   * The save count of each section as the caller read it (null: never
   * saved). The save lands only while every one still holds it; otherwise
   * {@link SettingsRevisionConflictError}.
   */
  expectRevisions?: Readonly<Record<string, number | null>>;
  /** Sections whose save count goes up by one with this save. */
  bumpRevisions?: readonly string[];
  /** Who saved it (`updatedBy`). */
  updatedBy?: string;
  /**
   * Run the schema's checks on what is written (the default). Off for the
   * writes MongoDB made with `updateOne`, which never ran them.
   */
  validate?: boolean;
}

/**
 * Settings being changed: `set` casts and records a write the way a Mongoose
 * document's `set` did, and shows it in `data` at once; `save` checks the
 * writes and lands them on the row as it stands then, path by path.
 */
export class SettingsDraft {
  /** The settings as read, with this draft's writes applied. */
  readonly data: SettingsData;
  private readonly writes = new Map<string, unknown>();
  private readonly castProblems: Record<string, string[]> = {};
  private topLevel: Partial<Pick<SettingsRow, "installedAt" | "installClaimedAt">> = {};

  constructor(data: SettingsData) {
    this.data = data;
  }

  /** Writes a dotted path (`"numbering.sale.prefix"`); `undefined` unsets it. A path the schema does not know is dropped. */
  set(path: string, value: unknown): this {
    if (path === "installedAt" || path === "installClaimedAt") {
      this.topLevel[path] = (value as Date | null | undefined) ?? null;
      (this.data as unknown as Record<string, unknown>)[path] = value ?? null;
      return this;
    }
    let cast: { known: boolean; value: unknown };
    try {
      cast = castSettingsPath(path, value);
    } catch (error) {
      if (!(error instanceof SettingsCastError)) throw error;
      this.castProblems[path] = [error.message];
      return this;
    }
    if (!cast.known) return this;
    delete this.castProblems[path];
    this.writes.set(path, cast.value);
    setPath(this.data as unknown as Record<string, unknown>, path, structuredClone(cast.value));
    return this;
  }

  /** The value at a dotted path, as this draft holds it. */
  get(path: string): unknown {
    let node: unknown = this.data;
    for (const key of path.split(".")) {
      if (!isPlainRecord(node)) return undefined;
      node = node[key];
    }
    return node;
  }

  /** Whether anything was written. */
  get isModified(): boolean {
    return this.writes.size > 0 || Object.keys(this.topLevel).length > 0;
  }

  /** A deep copy of the settings as this draft holds them. */
  toObject(): SettingsData {
    return structuredClone(this.data);
  }

  /**
   * Checks the writes (a `ValidationError` naming each path, with Mongoose's
   * words) and lands them on the row. Returns the settings as saved.
   */
  async save(options: SettingsSaveOptions = {}): Promise<SettingsData> {
    if (options.validate !== false) {
      const problems: Record<string, string[]> = { ...this.castProblems };
      for (const [path, value] of this.writes) Object.assign(problems, settingsPathProblems(path, value));
      if (Object.keys(problems).length > 0) throw new ValidationError(problems);
    }
    const run = (tx: Tx) => writeDraft(tx, this.writes, this.topLevel, options);
    const saved = options.tx ? await run(options.tx) : await runTransaction("settings.save", run);
    return saved;
  }
}

async function writeDraft(
  tx: Tx,
  writes: ReadonlyMap<string, unknown>,
  topLevel: Partial<Pick<SettingsRow, "installedAt" | "installClaimedAt">>,
  options: SettingsSaveOptions,
): Promise<SettingsData> {
  const row = await ensureRow(tx, true);
  const revisions: Partial<Record<string, number>> = { ...(row.sectionRevisions ?? {}) };
  for (const [section, expected] of Object.entries(options.expectRevisions ?? {})) {
    if ((revisions[section] ?? null) !== expected) throw new SettingsRevisionConflictError(section);
  }

  const current = toSettingsData(row) as unknown as Record<string, unknown>;
  const touched = new Set<SettingsSection>();
  for (const [path, value] of writes) {
    setPath(current, path, structuredClone(value));
    touched.add(path.split(".")[0] as SettingsSection);
  }
  for (const section of options.bumpRevisions ?? []) revisions[section] = (revisions[section] ?? 0) + 1;

  const update: Partial<SettingsRow> = { ...topLevel };
  for (const section of touched) update[section] = current[section] as Record<string, unknown>;
  if (options.bumpRevisions?.length) update.sectionRevisions = revisions;
  if (options.updatedBy !== undefined) update.updatedBy = options.updatedBy;
  if (Object.keys(update).length === 0) return toSettingsData(row);

  const [saved] = await tx
    .update(settingsTable)
    .set(update)
    .where(eq(settingsTable.key, SETTINGS_SINGLETON_KEY))
    .returning();
  return toSettingsData(saved!);
}

/**
 * The settings as they stand now, read past the request's memo, to change:
 * what `loadSettingsDocument()` was. Creates the row on a brand-new database.
 */
export async function loadSettingsDraft(executor: Executor = getDb()): Promise<SettingsDraft> {
  return new SettingsDraft(toSettingsData(await ensureRow(executor)));
}

/**
 * Writes dotted paths in one save (`{ "pos.quickKeys": [...] }`; `undefined`
 * unsets one), cast and checked as a draft's are. Returns the settings as saved.
 */
export async function updateSettings(
  updates: Readonly<Record<string, unknown>>,
  options: SettingsSaveOptions = {},
): Promise<SettingsData> {
  const draft = new SettingsDraft(settingsDefaultsData());
  for (const [path, value] of Object.entries(updates)) draft.set(path, value);
  return draft.save(options);
}

/** Defaults as `SettingsData`, for a draft that never reads the row first. */
function settingsDefaultsData(): SettingsData {
  return { _id: "", key: SETTINGS_SINGLETON_KEY, ...settingsDefaults(), updatedAt: new Date(0) } as unknown as SettingsData;
}
