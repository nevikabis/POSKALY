import "server-only";

import { BUSINESS_TYPES, SERVICE_FEATURES, hasFeature } from "./index";
import { SHARED_FEATURE_SWITCHES } from "./type-defaults";

/**
 * BT port: menu entries and reports name a business-type feature as the nav feature `bt:<key>`
 * (lib/navigation/nav.ts `NavFeature`). This lists the ones closed for the shop, for `hiddenNavFeatures`.
 */
/** BT port wave 2: the business-type feature keys open for the shop (the till's modules read them, `<OpenFeatures>`). */
export async function openBusinessTypeFeatures(): Promise<string[]> {
  const keys = new Set<string>([...SERVICE_FEATURES, ...SHARED_FEATURE_SWITCHES.map((entry) => entry.key)]);
  for (const type of BUSINESS_TYPES) for (const key of type.features ?? []) keys.add(key);
  const open: string[] = [];
  for (const key of keys) if (await hasFeature(key)) open.push(key);
  return open;
}

export async function closedBusinessTypeNavFeatures(): Promise<Array<`bt:${string}`>> {
  const keys = new Set<string>([...SERVICE_FEATURES, ...SHARED_FEATURE_SWITCHES.map((entry) => entry.key)]);
  for (const type of BUSINESS_TYPES) for (const key of type.features ?? []) keys.add(key);
  const closed: Array<`bt:${string}`> = [];
  for (const key of keys) if (!(await hasFeature(key))) closed.push(`bt:${key}`);
  return closed;
}
