import "server-only";

/**
 * The business's settings as the catalogue, the tax engine and the invoice
 * templates read them (Settings → General, Tax, Loyalty …): read-only, and
 * read once per request by the reader underneath.
 *
 * Settings belong to lib/settings, whose PostgreSQL store
 * (lib/settings/settings-store.ts) this re-exports. lib/catalog, lib/products,
 * lib/tax and lib/invoice-templates read the settings through this file and
 * no other way.
 */
export { getSettingsLean } from "@/lib/settings/settings-store";
