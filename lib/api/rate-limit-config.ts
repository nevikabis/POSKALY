import { getSettingsLean } from "@/lib/settings/settings-store";
import type { RateLimitPreset } from "@/lib/rate-limit";
import { isPlainObject } from "@/lib/utils";

/**
 * The rate-limit presets Settings → Security chooses, applied to the three
 * kinds of bucket the limiter keys on: an address (`ip:`), a signed-in user
 * (`user:<id>:<action>`), and the sign-in flow (`auth:` / `login:` actions).
 * "default" leaves the route's own preset in force.
 */

type RateLimitPresetSetting = "default" | RateLimitPreset;

export type RateLimitSettings = {
  enabled: boolean;
  ipPreset: RateLimitPresetSetting;
  userPreset: RateLimitPresetSetting;
  authPreset: RateLimitPresetSetting;
};

const DEFAULTS: RateLimitSettings = {
  enabled: true,
  ipPreset: "default",
  userPreset: "default",
  authPreset: "default",
};

let cached: RateLimitSettings = DEFAULTS;
// 0 makes the first lookup load the business's settings. Nothing loads them
// when the module is imported: `next build` imports every route that limits
// requests while it collects page data, and a read at import time made each
// build worker open a database connection.
let lastRefreshAtMs = 0;
let refreshing = false;
const REFRESH_TTL_MS = 60_000;

function isPresetSetting(value: unknown): value is RateLimitPresetSetting {
  return (
    value === "default" ||
    value === "lenient" ||
    value === "moderate" ||
    value === "strict"
  );
}

export function setRateLimitSettingsFromSecurity(security: unknown) {
  if (!isPlainObject(security)) return;
  const rl = security.rateLimiting;
  if (!isPlainObject(rl)) return;

  const next: RateLimitSettings = { ...DEFAULTS };

  if (typeof rl.enabled === "boolean") next.enabled = rl.enabled;
  if (isPresetSetting(rl.ipPreset)) next.ipPreset = rl.ipPreset;
  if (isPresetSetting(rl.userPreset)) next.userPreset = rl.userPreset;
  if (isPresetSetting(rl.authPreset)) next.authPreset = rl.authPreset;

  cached = next;
  lastRefreshAtMs = Date.now();
}

async function refreshFromDB() {
  try {
    const settings = await getSettingsLean();
    setRateLimitSettingsFromSecurity(settings.security);
  } catch {
    cached = DEFAULTS;
    lastRefreshAtMs = Date.now();
  }
}

function maybeRefresh() {
  const now = Date.now();
  if (refreshing) return;
  if (now - lastRefreshAtMs < REFRESH_TTL_MS) return;
  refreshing = true;
  void refreshFromDB().finally(() => {
    refreshing = false;
  });
}

export function resolveRateLimitPresetForIdentifier(
  identifier: string,
  fallbackPreset: RateLimitPreset,
): RateLimitPreset | null {
  maybeRefresh();
  if (!cached.enabled) return null;

  const pick = (setting: RateLimitPresetSetting) =>
    setting === "default" ? fallbackPreset : setting;

  if (identifier.startsWith("ip:")) return pick(cached.ipPreset);

  const parts = identifier.split(":");
  const action = parts.length >= 3 ? parts.slice(2).join(":") : "";
  if (action.startsWith("auth:") || action.startsWith("login:")) {
    return pick(cached.authPreset);
  }
  return pick(cached.userPreset);
}
