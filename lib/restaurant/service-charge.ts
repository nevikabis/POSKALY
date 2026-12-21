import "server-only";

import { eq } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db, getDb } from "@/lib/pg/client";
import { products, rstTabs } from "@/lib/pg/schema";
import type { CreateSaleLineInput } from "@/lib/sales/create-sale";
import { normalizeRestaurantSettings, serviceChargePercentFor } from "@/lib/settings/sections/restaurant";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { hasPermission } from "@/lib/access/permissions";
import { AuthorizationError } from "@/lib/api/errors";
import { auditInTransaction } from "@/lib/audit";
import { withTransaction } from "@/lib/pg/transaction";
import { tenantHasFeature } from "./port-deps";
import type { TabActor } from "./restaurant-actor";
import { claimTab, emitTabUpdated, OVERRIDE_RIGHT, readTab, requireOpenTabAt, versionOf, type TabView } from "./tab-store";

/**
 * rst-t3 (Posmic RST8, D-373): a restaurant tab's service charge. Posmic keeps it on the sale (`sales.service_charge`);
 * Posify's sale has no such column, so the charge is one more line of the tab's sale: a system service product (no stock,
 * not for sale at the counter), "Service charge" (SKU `RST-SVC`, untaxed) or "Service charge (taxed)" (`RST-SVC-TAX`, the
 * shop's tax), its price trusted, as catering's event charge (lib/catering/close/event-product.ts). The journal moves its
 * net from sales revenue to `service_charge_income` (lib/restaurant/tips.ts, the sale's accounting event).
 *
 * The rule: Settings → Restaurant's percent for the tab's kind (`serviceChargeOn`), on the bill after its discounts and
 * before tax; none when the tab's charge is waived (`rst_tabs.service_charge_waived`, by `restaurant.manage`). The till
 * never sends a figure, so the bill and the paid sale come to the same.
 */

export const SERVICE_CHARGE_SKUS = { plain: "RST-SVC", taxed: "RST-SVC-TAX" } as const;
export const SERVICE_CHARGE_FEATURE = "restaurant.service_charge";

export interface ServiceChargeRule {
  percent: number;
  taxed: boolean;
  waived: boolean;
  waivedBy: string | null;
}

export interface ServiceChargeFigures extends ServiceChargeRule {
  /** The charge before tax; 0 when waived or off. */
  amount: number;
}

/** The product a service charge line sells, made the first time it is needed. */
export async function serviceChargeProductId(taxed: boolean): Promise<string> {
  const sku = taxed ? SERVICE_CHARGE_SKUS.taxed : SERVICE_CHARGE_SKUS.plain;
  const database = getDb();
  const [found] = await database.select({ id: products._id }).from(products).where(eq(products.sku, sku)).limit(1);
  if (found) return found.id;
  await database
    .insert(products)
    .values({ name: taxed ? "Service charge (taxed)" : "Service charge", sku, price: 0, kind: "service", status: "active", notForSale: true, chargeTax: taxed })
    .onConflictDoNothing();
  const [made] = await database.select({ id: products._id }).from(products).where(eq(products.sku, sku)).limit(1);
  if (!made) throw new Error("Could not make the Service charge product");
  return made.id;
}

/** The ids of both service charge products that exist (a sale's lines of them are its service charge). */
export async function serviceChargeProductIds(): Promise<Set<string>> {
  const rows = await db.select({ id: products._id, sku: products.sku }).from(products).where(eq(products.notForSale, true));
  return new Set(rows.filter((row) => row.sku === SERVICE_CHARGE_SKUS.plain || row.sku === SERVICE_CHARGE_SKUS.taxed).map((row) => row.id));
}

/** The tab's service charge rule, as Settings → Restaurant and the tab's waiver stand now. */
export async function serviceChargeRuleOf(tab: { id: string; kind: string }, settings: Pick<ISettingsData, "restaurant">): Promise<ServiceChargeRule> {
  const restaurant = normalizeRestaurantSettings(settings.restaurant);
  const [row] = await db.select({ waived: rstTabs.serviceChargeWaived, by: rstTabs.serviceChargeWaivedBy }).from(rstTabs).where(eq(rstTabs.draftId, tab.id)).limit(1);
  const onPlan = await tenantHasFeature(SERVICE_CHARGE_FEATURE);
  return { percent: onPlan ? serviceChargePercentFor(restaurant, tab.kind) : 0, taxed: restaurant.serviceChargeTaxed, waived: row?.waived ?? false, waivedBy: row?.by ?? null };
}

/** The charge on a bill's base (after its discounts, before tax). Pure. */
export function serviceChargeFigures(rule: ServiceChargeRule, base: number, currency: string): ServiceChargeFigures {
  const amount = rule.waived || rule.percent <= 0 || base <= 0 ? 0 : quantizeToCurrency((base * rule.percent) / 100, currency);
  return { ...rule, amount };
}

/** The bill's base: its lines after their discounts and the sale's discount. */
export function serviceChargeBase(totals: { discountedSubtotal: number; discountAmount: number }): number {
  return Math.max(0, Number(totals.discountedSubtotal) - Number(totals.discountAmount));
}

/** The sale line that charges it, for createSale's `extraDraftLines`; none when there is nothing to charge. */
export async function serviceChargeLines(figures: ServiceChargeFigures): Promise<Array<{ line: CreateSaleLineInput; price: number }>> {
  if (!(figures.amount > 0)) return [];
  const productId = await serviceChargeProductId(figures.taxed);
  return [{ line: { productId, qty: 1, price: figures.amount, note: `Service charge (${figures.percent}%)` }, price: figures.amount }];
}

/**
 * RST8 (D-373, DEC-1): waives the tab's service charge (true) or takes it again (false): `restaurant.manage` (Posmic's
 * `restaurant.waive_service_charge`), at the tab's branch; the tab moves to its next version and the change is in the
 * Activity log.
 */
export async function setServiceChargeWaived(actor: TabActor, tabId: string, input: { version: number; waived: boolean }, options: { now?: Date } = {}): Promise<TabView> {
  if (!(actor.operator.isOwner || hasPermission(actor.operator.permissions, OVERRIDE_RIGHT))) throw new AuthorizationError("You cannot waive the service charge");
  const tab = await requireOpenTabAt(actor, String(tabId).toLowerCase(), versionOf(input.version));
  const now = options.now ?? new Date();
  await withTransaction("restaurant.tab.service-charge", async (tx) => {
    await claimTab(tx, tab.id, tab.version, actor, now);
    await tx
      .update(rstTabs)
      .set({ serviceChargeWaived: input.waived, serviceChargeWaivedBy: input.waived ? actor.operator.id : null, serviceChargeWaivedAt: input.waived ? now : null, updatedAt: now })
      .where(eq(rstTabs.draftId, tab.id));
    await auditInTransaction(tx, actor.audit, {
      action: "UPDATE",
      resource: "restaurantTab",
      resourceId: tab.id,
      resourceName: tab.label,
      changes: { summary: input.waived ? `Service charge waived on ${tab.label}` : `Service charge taken again on ${tab.label}` },
      metadata: { event: input.waived ? "service_charge_waived" : "service_charge_restored" },
    } as never);
    await emitTabUpdated(tx, tab, now);
  });
  return (await readTab(tab.id))!;
}
