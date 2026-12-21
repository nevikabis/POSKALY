/**
 * A count of the settings writes this server process has made, for the proxy.
 *
 * The proxy keeps its own copy of the settings it routes by (the languages,
 * the default one, maintenance) for 15 seconds, and it is bundled apart from
 * the route handlers that save them, so a module variable would be two
 * variables. The count is kept on `globalThis`, which both bundles share:
 * every write bumps it (`invalidateSettingsCache`), and the proxy drops its
 * copy when the count it last saw has moved — a saved default language
 * routes the very next page.
 *
 * Per process: another server process behind the same database still waits
 * out its 15 seconds.
 */
const GENERATION_KEY = "__posifySettingsGeneration";

type Holder = Record<string, number | undefined>;

export function bumpSettingsGeneration(): void {
  const holder = globalThis as unknown as Holder;
  holder[GENERATION_KEY] = (holder[GENERATION_KEY] ?? 0) + 1;
}

export function settingsGeneration(): number {
  return (globalThis as unknown as Holder)[GENERATION_KEY] ?? 0;
}
