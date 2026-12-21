import { db } from "@/lib/pg/client";
import type { HotelChannelRow } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { readTenantSecrets } from "@/lib/port-shims/tenant-secrets";
import { channelAdapter } from "./providers/registry";
import type { ChannelKeys, ChannelProvider } from "./providers/types";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): a channel manager connection opened with its keys, read from the tenant secrets (never a
 * plain column). Internal: the inbound webhook (its signature) and the outbound push.
 */
/** A connection opened with its keys (on or off), or null when its provider has no adapter. Internal (inbound, outbound). */
export async function openChannel(row: HotelChannelRow, executor: Executor = db): Promise<ChannelProvider | null> {
  const adapter = channelAdapter(row.provider);
  if (!adapter) return null;
  const refs = [row.apiKeyRef, row.webhookSecretRef].filter((ref): ref is string => Boolean(ref));
  const secrets = refs.length ? await readTenantSecrets(refs, executor) : new Map<string, string>();
  const keys: ChannelKeys = {
    apiKey: row.apiKeyRef ? (secrets.get(row.apiKeyRef) ?? null) : null,
    webhookSecret: row.webhookSecretRef ? (secrets.get(row.webhookSecretRef) ?? null) : null,
    propertyId: row.propertyId,
  };
  return adapter.open(keys);
}
