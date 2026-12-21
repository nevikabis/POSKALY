import "server-only";

import { eq } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import type { LocationScope } from "@/lib/access/scope";
import { storedId } from "@/lib/catalog/db-helpers";
import { giftCardsOn } from "@/lib/gift-cards/gift-card-switch";
import { isValidId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { registers } from "@/lib/pg/schema";
import { toPOSProducts } from "@/lib/pos/list-products";
import { tillLimitsAt } from "@/lib/pos/manager-approval";
import { issueOfflinePass } from "@/lib/pos/offline-pass-registry";
import type { PosOperator } from "@/lib/pos/operator";
import { sendPosReceipt, type POSReceiptChannel } from "@/lib/pos/pos-receipt-delivery";
import type { POSProduct } from "@/lib/pos/pos-types";
import { findBarcodeCandidates } from "@/lib/products/barcode-candidates";
import { loadAccessibleSale } from "@/lib/sales/sale-access";
import { saleDetail, type SaleDetail } from "@/lib/sales/sale-read";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What the till's routes (app/api/pos) read, as plain data: the routes keep
 * only their checks, their cookies and the shape of their answer.
 */

/** Settings → POS as the till works by it. */
export async function tillPosSettings() {
  return normalizePosSettings((await getSettingsLean()).pos);
}

/**
 * The active products a scanned code could be, as the till sells them at
 * this branch. `found` counts the catalogue's candidates before the branch's
 * own list, so a code that matched only items not sold here can say so.
 */
export async function tillBarcodeProducts(rawCode: string, locationId: string): Promise<{ found: number; products: POSProduct[] }> {
  // A combo scans by its own code and SKU (docs/COMBO_PLAN.md §4.5), its parts with it.
  const found = await findBarcodeCandidates(rawCode, { statuses: ["active"] });
  // Gift cards switched off (2026-10-27): a gift card product scans as nothing.
  const rows = (await giftCardsOn()) ? found : found.filter((row) => row.kind !== "gift_card");
  return { found: rows.length, products: await toPOSProducts(rows, { locationId }) };
}

/** What the till shows about who is working it. Never a PIN. */
export async function operatorState(sessionUser: { id: string; name?: string | null }, operator: PosOperator, registerId?: string | null) {
  // Null for no register, or an id that names none: no pass then (the table refers to the register).
  const locationId = await registerLocationId(registerId);
  return {
    operator: { id: operator.id, name: operator.name, switched: operator.id !== sessionUser.id },
    sessionUser: { id: sessionUser.id, name: sessionUser.name ?? "" },
    /** The operator's own rights: the till offers what they may do, the server refuses the rest. */
    permissions: operator.permissions,
    canApplyDiscounts: hasPermission(operator.permissions, "pos.discount"),
    /** Roles review 11: their role's limits at this register's branch (its till role's there). */
    tillLimits: await tillLimitsAt(operator, locationId, await tillPosSettings()),
    /** A fresh pass naming who is at this till now, for the sales it queues offline (lib/pos/offline-pass.ts). */
    ...(registerId && locationId ? { offlinePass: await issueOfflinePass(storedId(registerId), operator.id) } : {}),
  };
}

async function registerLocationId(registerId: string | null | undefined): Promise<string | null> {
  // The routes check the id's form first (app/api/pos/operator); one that is not an id names no register.
  if (!registerId || !isValidId(registerId)) return null;
  const [register] = await db.select({ locationId: registers.locationId }).from(registers).where(eq(registers._id, storedId(registerId))).limit(1);
  return register ? register.locationId : null;
}

/** A sale the till may send a receipt for, as the receipt reads it: a 404 outside the operator's branches. */
export async function tillReceiptSale(saleId: string, scope: LocationScope): Promise<SaleDetail> {
  return saleDetail(await loadAccessibleSale(saleId, scope));
}

/** Email or text that sale's receipt, under the business's own settings. */
export async function sendTillReceipt(params: { sale: SaleDetail; channel: POSReceiptChannel; to?: string; sentBy?: string }) {
  return sendPosReceipt({ sale: params.sale, channel: params.channel, to: params.to, sentBy: params.sentBy, settings: await getSettingsLean() });
}
