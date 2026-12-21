"use client";

import { findOfflineSerial } from "@/lib/pos/offline-catalog";
import type { POSCartItem, POSProduct, POSVariant } from "@/lib/pos/pos-types";

/** A unit the till found by its serial: its item as the till sells it here, and the number the server knows it by. */
export interface TillSerialMatch {
  product: POSProduct;
  variant?: POSVariant;
  serial: string;
}

/**
 * CRM 2 P36 (X2-B): the unit a scanned or typed serial (IMEI) names on the
 * branch's shelf. Online, the server answers (`/api/pos/serial`); when it
 * cannot be reached, or the till is offline, the offline catalogue's units
 * (`findOfflineSerial`). Null when no unit there has it.
 */
export async function findTillSerial(params: { registerId: string; code: string; offlineProducts: readonly POSProduct[]; offline: boolean }): Promise<TillSerialMatch | null> {
  const code = params.code.trim();
  if (!code) return null;
  if (!params.offline) {
    try {
      const res = await fetch(`/api/pos/serial?${new URLSearchParams({ registerId: params.registerId, code }).toString()}`);
      const json = (await res.json().catch(() => null)) as { success?: boolean; data?: { product: POSProduct; variant?: POSVariant; serial: string } } | null;
      if (res.ok && json?.success && json.data) return { product: json.data.product, ...(json.data.variant ? { variant: json.data.variant } : {}), serial: json.data.serial };
      return null;
    } catch {
      // The request never reached the server: the snapshot's units answer.
    }
  }
  const local = findOfflineSerial(params.offlineProducts, code);
  if (!local) return null;
  const variant = local.variantId ? local.product.variants.find((entry) => entry._id === local.variantId) : undefined;
  return { product: local.product, ...(variant ? { variant } : {}), serial: local.serial };
}

/** The first line of an item with serial numbers whose serials do not match its quantity: the sale cannot be paid until they do. */
export function lineMissingSerials(cart: readonly POSCartItem[]): POSCartItem | null {
  return cart.find((item) => item.trackSerials && (item.serials?.length ?? 0) !== item.quantity) ?? null;
}
