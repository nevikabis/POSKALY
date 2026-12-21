import "server-only";

import { findBarcodeCandidates } from "@/lib/products/barcode-candidates";
import { resolvePOSBarcodeMatch, type POSLookupProduct } from "@/lib/products/barcode-lookup";
import type { ProductStatus } from "@/lib/products/product-kinds";

/**
 * A scanned or typed code → the product (and variant) it names: the till's
 * scan (T1), the label dialog, purchasing's line entry (P1), the stock count
 * sheet (I1). Barcodes are unique across products and variants (the
 * registry), so a barcode finds at most one; a SKU is not unique, so a SKU
 * may answer `multiple` and the caller asks which.
 */

export type CodeLookupResult =
  | { status: "matched"; productId: string; variantId: string | null; field: "barcode" | "sku" }
  | { status: "none"; code: string }
  | {
      status: "multiple";
      code: string;
      matches: Array<{ productId: string; variantId: string | null; field: "barcode" | "sku"; name: string }>;
    };

export async function findProductByCode(
  rawCode: string,
  options: { statuses?: ProductStatus[] } = {},
): Promise<CodeLookupResult> {
  const statuses = options.statuses ?? ["active"];
  const candidates = await findBarcodeCandidates<POSLookupProduct>(rawCode, { statuses });
  const result = resolvePOSBarcodeMatch(
    candidates.map((candidate) => ({
      ...candidate,
      _id: String(candidate._id),
      variants: candidate.variants?.map((variant) => ({ ...variant, _id: String(variant._id) })),
    })),
    rawCode,
  );
  if (result.status === "none") return { status: "none", code: result.code };
  if (result.status === "matched") {
    return {
      status: "matched",
      productId: result.match.product._id,
      variantId: result.match.variant?._id ?? null,
      field: result.match.field,
    };
  }
  return {
    status: "multiple",
    code: result.code,
    matches: result.matches.map((match) => ({
      productId: match.product._id,
      variantId: match.variant?._id ?? null,
      field: match.field,
      name: match.variant ? `${match.product.name ?? ""} / ${match.variant.name ?? ""}` : (match.product.name ?? ""),
    })),
  };
}
