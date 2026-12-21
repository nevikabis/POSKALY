import "server-only";
import { isValidId } from "@/lib/ids";

import { inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { products } from "@/lib/pg/schema";

export interface ProductThumb {
  /** The first picture (a video's poster never counts); null when there is none. */
  image: string | null;
  categoryId: string | null;
}

/**
 * The picture and category of the few products a dashboard list shows (top
 * products, low stock: D7, D8 of admin dashboard v2), one query for all of
 * them. A list folds first and looks up after, so this never reads more
 * than the rows on screen.
 */
export async function productThumbs(ids: Iterable<string>): Promise<Map<string, ProductThumb>> {
  const valid = [...new Set([...ids].filter((id) => isValidId(id)).map((id) => id.toLowerCase()))];
  if (valid.length === 0) return new Map();
  const rows = await db
    .select({ _id: products._id, images: products.images, media: products.media, categoryId: products.categoryId })
    .from(products)
    .where(inArray(products._id, valid));
  return new Map(
    rows.map((row) => {
      const media = [...(row.media ?? [])].filter((item) => item.type === "image" && item.url).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      const image = media[0]?.url || row.images?.find(Boolean) || null;
      return [row._id, { image, categoryId: row.categoryId }];
    }),
  );
}
