import { standinChannelAdapter } from "./standin";
import type { ChannelProviderAdapter } from "./types";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): the channel manager adapters, one per provider id, as core/online-payments/providers/
 * registry.ts keeps the payment providers. The stand-in is registered here; a real provider's adapter registers itself the same
 * way (`registerChannelAdapter`), and a test may put a stand-in in a provider's place. A connection whose provider has no
 * adapter takes no message (404) and pushes nothing (its rows wait).
 *
 * No real channel manager's adapter ships with D-788: certifying with one (Booking.com, Agoda through a channel manager's
 * API) is a contract and a test account of its own; the adapter interface and the stand-in are the deliverable.
 */

const KEY = Symbol.for("posify.core.hotelChannelAdapters");
type WithAdapters = typeof globalThis & { [KEY]?: Map<string, ChannelProviderAdapter> };

function adapters(): Map<string, ChannelProviderAdapter> {
  const slot = globalThis as WithAdapters;
  slot[KEY] ??= new Map([[standinChannelAdapter.id, standinChannelAdapter]]);
  return slot[KEY];
}

/** Puts `adapter` in its id's place (null takes it out); answers the one it replaced. */
export function registerChannelAdapter(id: string, adapter: ChannelProviderAdapter | null): ChannelProviderAdapter | null {
  const map = adapters();
  const previous = map.get(id) ?? null;
  if (adapter) map.set(id, adapter);
  else map.delete(id);
  return previous;
}

export function channelAdapter(id: string): ChannelProviderAdapter | null {
  return adapters().get(id) ?? null;
}

/** The registered providers (id and label), for Settings' picker. */
export function channelProviders(): Array<{ id: string; label: string }> {
  return [...adapters().values()].map((adapter) => ({ id: adapter.id, label: adapter.label }));
}
