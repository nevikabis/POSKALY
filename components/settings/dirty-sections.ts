import type { Settings } from "./types";
import { isPlainObject } from "@/lib/utils";
import { CREDENTIAL_FIELD_PATHS } from "@/lib/settings/credential-fields";

/**
 * Dirty tracking for the settings form: a section counts as changed when its
 * comparable shape differs from what was loaded. "Comparable" drops empty
 * strings, nulls and undefineds so a field cleared to "" does not read as a
 * change from an absent one — the API treats them the same. The same rule
 * decides which edits outlive a save (`keepUnsavedEdits`).
 */
export function normalizeComparableValue(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined;

  if (Array.isArray(value)) {
    return value.map((item) => normalizeComparableValue(item));
  }

  if (isPlainObject(value)) {
    const normalized: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      const next = normalizeComparableValue(nestedValue);
      if (next !== undefined) normalized[key] = next;
    }
    return normalized;
  }

  return value;
}

function comparableJson(value: unknown) {
  return JSON.stringify(normalizeComparableValue(value));
}

/**
 * The keys of `section` that differ between two copies of the settings, by
 * the same rule as dirty tracking. The conflict dialog names them: what
 * someone else changed since this form loaded.
 */
export function changedKeys(section: string, before: Settings, after: Settings): string[] {
  const was = getComparableSection(section, before);
  const now = getComparableSection(section, after);
  const a = isPlainObject(was) ? was : {};
  const b = isPlainObject(now) ? now : {};
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => comparableJson(a[key]) !== comparableJson(b[key]),
  );
}

/**
 * What a page watches: its stored section. The Security page leaves out the
 * email test's proof (`smtpVerifiedAt`), which the test writes, not the form.
 */
export function getComparableSection(section: string, settings: Settings): unknown {
  if (section === "security") {
    const { smtpVerifiedAt: _proof, ...security } = settings.security ?? {};
    return security;
  }
  return (settings as unknown as Record<string, unknown>)[section];
}

/** The secrets a page's form holds, by the dirty id the page uses. */
function credentialPathsOf(section: string): readonly string[] {
  return CREDENTIAL_FIELD_PATHS.filter((path) => path.startsWith(`${section}.`));
}

/**
 * Which of the page's secrets are stored. Secrets never reach the form, so a
 * Remove shows up only here (`withCredentialCleared` drops the flag).
 */
function storedCredentials(section: string, settings: Settings) {
  return credentialPathsOf(section).filter(
    (path) => settings._meta?.credentials?.[path]?.set,
  );
}

export function getEffectiveDirtySections(
  settings: Settings | null,
  initialSettings: Settings | null,
  dirtySectionHints: Set<string>,
) {
  const next = new Set<string>();
  if (!settings || !initialSettings) return next;

  for (const section of dirtySectionHints) {
    const current = getComparableSection(section, settings);
    const initial = getComparableSection(section, initialSettings);
    if (
      comparableJson(current) !== comparableJson(initial) ||
      storedCredentials(section, settings).join() !==
        storedCredentials(section, initialSettings).join()
    ) {
      next.add(section);
    }
  }

  return next;
}

/** Whether a request that sent `written` wrote `path`, or a block above it. */
function isWritten(path: string, written: readonly string[]) {
  return written.some((w) => path === w || path.startsWith(`${w}.`));
}

function mergeEdits(
  server: unknown,
  draft: unknown,
  loaded: unknown,
  path: string,
  written: readonly string[],
): unknown {
  if (isWritten(path, written)) return server;
  if (comparableJson(draft) === comparableJson(loaded)) return server;
  // An edit. Kept key by key while both sides are objects, so a sibling the
  // request wrote, or one nobody here touched, still comes from the server.
  if (!isPlainObject(draft) || !isPlainObject(server)) return draft;
  const base = isPlainObject(loaded) ? loaded : {};
  const out: Record<string, unknown> = { ...server };
  for (const key of new Set([...Object.keys(draft), ...Object.keys(base)])) {
    const value = mergeEdits(server[key], draft[key], base[key], `${path}.${key}`, written);
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  return out;
}

/**
 * The form once the server answers a save: the server's copy, with every
 * edit the request did not write kept on top.
 *
 * The answer is the whole document, and the form used to adopt it wholesale.
 * The settings pages share one draft (the layout outlives a move between
 * them) and Back/Forward moves between them without the leave prompt, so an
 * edit on Email, Back to General and a save there reverted the Email edit
 * without a word, and its "Unsaved" mark in the sidebar went with it.
 *
 * A three-way merge against `loaded`, the copy the draft was compared with.
 * A value the admin changed stays theirs unless `written` (the paths the
 * request sent) covers it; everything else is the server's. So does a Remove
 * on a secret the request did not send. A section that keeps edits keeps the
 * version fingerprint they were made against, so saving it later still
 * answers 409 if someone else changed it in between.
 */
export function keepUnsavedEdits(
  server: Settings,
  draft: Settings,
  loaded: Settings,
  written: readonly string[],
): Settings {
  const serverDoc = server as unknown as Record<string, unknown>;
  const draftDoc = draft as unknown as Record<string, unknown>;
  const loadedDoc = loaded as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { ...serverDoc };
  for (const key of new Set([...Object.keys(draftDoc), ...Object.keys(loadedDoc)])) {
    if (key === "_meta") continue;
    const value = mergeEdits(serverDoc[key], draftDoc[key], loadedDoc[key], key, written);
    if (value === undefined) delete out[key];
    else out[key] = value;
  }
  if (!server._meta) return out as unknown as Settings;

  const draftFlags = draft._meta?.credentials ?? {};
  const loadedFlags = loaded._meta?.credentials ?? {};
  const keptRemoves = [
    ...new Set([...Object.keys(draftFlags), ...Object.keys(loadedFlags)]),
  ].filter(
    (path) =>
      !isWritten(path, written) &&
      Boolean(draftFlags[path]?.set) !== Boolean(loadedFlags[path]?.set),
  );
  const credentials = { ...server._meta.credentials };
  for (const path of keptRemoves) {
    credentials[path] = draftFlags[path] ?? { set: false };
  }

  const versions = { ...server._meta.sectionVersions };
  for (const section of Object.keys(versions)) {
    const before = draft._meta?.sectionVersions?.[section];
    const wrote = written.some(
      (w) => w === section || w.startsWith(`${section}.`),
    );
    const keepsEdits =
      comparableJson(draftDoc[section]) !== comparableJson(loadedDoc[section]) ||
      keptRemoves.some((path) => path.startsWith(`${section}.`));
    if (!wrote && keepsEdits && typeof before === "string") {
      versions[section] = before;
    }
  }

  out._meta = { ...server._meta, credentials, sectionVersions: versions };
  return out as unknown as Settings;
}
