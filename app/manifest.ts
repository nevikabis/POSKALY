import type { MetadataRoute } from "next";
import { DEFAULT_STORE_NAME } from "@/config/branding.config";
import { APP_ICON_MANIFEST_SPECS, appIconPath, appIconVersion } from "@/lib/pwa/pwa-icons";
import { pwaBrand } from "@/lib/pwa/pwa-brand";

// Read per request so the installed app's name and icon follow Settings →
// General (main-app's manifest, on the business's own name and logo).
export const dynamic = "force-dynamic";

/**
 * The web app manifest (N1): the business's name, its icons rendered from its
 * logo by `app/app-icon/[spec]/route.ts` at the sizes Chrome measures before
 * it offers to install, and shortcuts to the till, the sales and the
 * dashboard. No push in v1: nothing here or in the service worker subscribes.
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const brand = await pwaBrand();
  const name = brand.name || DEFAULT_STORE_NAME;
  const version = brand.iconSource ? appIconVersion(brand.iconSource) : undefined;
  const icons: MetadataRoute.Manifest["icons"] = version
    ? APP_ICON_MANIFEST_SPECS.map((spec) => ({
        src: appIconPath(spec, version),
        sizes: `${spec.size}x${spec.size}`,
        type: "image/png",
        purpose: spec.purpose,
      }))
    : undefined;
  const shortcutIcons = version ? [{ src: appIconPath({ size: 192, purpose: "any" }, version), sizes: "192x192", type: "image/png" }] : undefined;
  const shortcut = (label: string, url: string) => ({ name: label, short_name: label, url, ...(shortcutIcons ? { icons: shortcutIcons } : {}) });

  return {
    id: "/",
    name,
    short_name: name.length > 12 ? name.slice(0, 12).trim() : name,
    description: brand.description || name,
    // Locale-less on purpose: "/" lets the proxy honour the device's own
    // language cookie, where "/en" would pin the installed app to one.
    start_url: "/",
    scope: "/",
    display: "standalone",
    display_override: ["window-controls-overlay", "standalone", "browser"],
    background_color: "#ffffff",
    theme_color: "#111111",
    orientation: "any",
    categories: ["business", "productivity", "finance"],
    ...(icons ? { icons } : {}),
    shortcuts: [shortcut("POS", "/pos"), shortcut("Sales", "/sales"), shortcut("Dashboard", "/dashboard")],
  };
}
