import "server-only";

import { resolveBrand } from "@/lib/branding/brand";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What the installed app is called and the picture its icons are rendered
 * from (N1): the business's own name and, for the icon, its square mark (the
 * favicon) or else its logo — the business's identity, never the product's.
 * With neither uploaded the manifest declares no icons and the platform draws
 * its own placeholder.
 */
export async function pwaBrand(): Promise<{ name: string; description: string; iconSource: string | null }> {
  const settings = await getSettingsLean();
  const { assets } = resolveBrand(settings);
  return {
    name: settings.general?.storeName?.trim() || "",
    description: settings.general?.storeDescription?.trim() || "",
    iconSource: assets.faviconUrl || assets.logoUrl || null,
  };
}
