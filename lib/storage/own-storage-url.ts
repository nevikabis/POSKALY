import "server-only";

import { getStorageConfig } from "@/lib/storage";

/**
 * Whether a URL is served from this business's own configured storage
 * (main-app's lib/storage/own-storage-url.ts). An invoice template may only
 * print images from the media library: a template's image is fetched by
 * every till that prints it, so an arbitrary host would be told about every
 * sale (docs/INVOICE_TEMPLATE_BUILDER.md §4.11). Returns the parsed URL;
 * throws otherwise.
 */
export async function assertOwnStorageUrl(sourceUrl: string): Promise<URL> {
  const appOrigin = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");

  let url: URL;
  try {
    // A protocol-relative "//host/…" is another origin and is parsed as such,
    // so it still has to clear the allowlist below. (A same-site path never
    // gets here: the service lets one through without asking, §4.11.)
    url = sourceUrl.startsWith("/") && !sourceUrl.startsWith("//") ? new URL(sourceUrl, appOrigin) : new URL(sourceUrl);
  } catch {
    throw new Error("Invalid image URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Invalid image URL");
  }

  const config = await getStorageConfig();
  const allowedOrigins = new Set<string>();
  for (const candidate of [config.publicUrl, config.endpoint]) {
    if (!candidate) continue;
    try {
      allowedOrigins.add(new URL(candidate).origin);
    } catch {
      // A malformed configured URL allows nothing extra.
    }
  }
  if (config.bucketName && config.region && config.region !== "auto") {
    allowedOrigins.add(`https://${config.bucketName}.s3.${config.region}.amazonaws.com`);
    allowedOrigins.add(`https://s3.${config.region}.amazonaws.com`);
  }
  if (!allowedOrigins.has(url.origin)) {
    throw new Error("The image must be one uploaded to this business");
  }
  return url;
}
