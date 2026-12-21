import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { promotionNetworkTerms, promotions, salesTerritories } from "@/lib/pg/schema";
import { NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { tradeTypeLabel } from "../../customers/trade-types";
import { isValidId, newId } from "../../ids";
import { shopperNetworkFacts } from "./customer-network";
import type { NetworkEligibility, NetworkShopperFacts } from "./offer-eligibility";
import type { NetworkActor } from "./territories";

/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Dealer/distributor offers"): an automatic offer kept to some trade types and/or
 * territories ("10% off for Dealers in Dhaka North"). The terms sit beside the promotion (its own eligibility is not
 * changed); the sale's promotion step reads them in one call (`withNetworkEligibility`, from sale-promotions.ts) and
 * apply-promotions.ts holds the offer through its one condition (`networkOfferHolds`).
 *
 * The offline till does not carry the terms: a sale it rings up with an offer is held for promotion review as every
 * offline offer is (D-332), so a network-only offer is never given offline.
 */

const KEY = /^[a-z][a-z0-9_]{0,39}$/;

export interface PromotionNetworkView {
  promotionId: string;
  promotionName: string;
  tradeTypes: Array<{ key: string; label: string }>;
  territories: Array<{ id: string; name: string }>;
}

async function promotionRow(promotionId: string) {
  if (!isValidId(promotionId)) throw new NotFoundError("Promotion not found");
  const [row] = await db.select({ id: promotions._id, name: promotions.name }).from(promotions).where(eq(promotions._id, promotionId.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Promotion not found");
  return { id: String(row.id), name: row.name };
}

/** Every offer that has network terms, with the names of its territories. */
export async function listPromotionNetworkTerms(): Promise<{ offers: PromotionNetworkView[] }> {
  const rows = await db
    .select({ promotionId: promotionNetworkTerms.promotionId, promotionName: promotions.name, tradeTypes: promotionNetworkTerms.tradeTypes, territoryIds: promotionNetworkTerms.territoryIds })
    .from(promotionNetworkTerms)
    .innerJoin(promotions, eq(promotions._id, promotionNetworkTerms.promotionId))
    .orderBy(asc(promotions.name));
  const ids = [...new Set(rows.flatMap((row) => row.territoryIds ?? []))].filter(isValidId);
  const names = ids.length ? await db.select({ id: salesTerritories._id, name: salesTerritories.name }).from(salesTerritories).where(inArray(salesTerritories._id, ids)) : [];
  const nameOf = new Map(names.map((row) => [String(row.id), row.name]));
  return {
    offers: rows.map((row) => ({
      promotionId: String(row.promotionId),
      promotionName: row.promotionName,
      tradeTypes: (row.tradeTypes ?? []).map((key) => ({ key, label: tradeTypeLabel(key) })),
      territories: (row.territoryIds ?? []).map((id) => ({ id, name: nameOf.get(id) ?? id })),
    })),
  };
}

/** Saves an offer's network terms whole; both lists empty removes the limit (the row is kept, empty). Audited. */
export async function savePromotionNetworkTerms(promotionId: string, input: { tradeTypes: readonly string[]; territoryIds: readonly string[] }, actor: NetworkActor): Promise<PromotionNetworkView> {
  const promotion = await promotionRow(promotionId);
  const tradeTypes = [...new Set((input.tradeTypes ?? []).map((key) => String(key).trim().toLowerCase()))];
  if (tradeTypes.some((key) => !KEY.test(key))) throw new ValidationError({ tradeTypes: ["Unknown trade type"] });
  const territoryIds = [...new Set((input.territoryIds ?? []).map((id) => String(id).trim().toLowerCase()))];
  if (territoryIds.some((id) => !isValidId(id))) throw new ValidationError({ territoryIds: ["Unknown territory"] });
  if (territoryIds.length) {
    const found = await db.select({ id: salesTerritories._id }).from(salesTerritories).where(inArray(salesTerritories._id, territoryIds));
    if (found.length !== territoryIds.length) throw new ValidationError({ territoryIds: ["Unknown territory"] });
  }
  if (tradeTypes.length > 20 || territoryIds.length > 200) throw new ValidationError({ tradeTypes: ["Too many"] });
  const now = new Date();
  await db
    .insert(promotionNetworkTerms)
    .values({ _id: newId(), promotionId: promotion.id, tradeTypes, territoryIds, setBy: actor.userId, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: [promotionNetworkTerms.promotionId], set: { tradeTypes, territoryIds, setBy: actor.userId, updatedAt: now } });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "campaign",
    resourceId: promotion.id,
    resourceName: promotion.name,
    changes: { summary: `Kept the offer ${promotion.name} to ${tradeTypes.length ? tradeTypes.map(tradeTypeLabel).join(", ") : "any trade"} in ${territoryIds.length ? `${territoryIds.length} territories` : "any territory"}`, after: { tradeTypes, territoryIds } },
  });
  return (await listPromotionNetworkTerms()).offers.find((offer) => offer.promotionId === promotion.id)!;
}

/**
 * sale-promotions.ts's one call: the offers with their network terms on them (`network`), and the shopper with the
 * customer's trade and territory. Read only when an offer has terms; nothing changes for a shop without any.
 */
export async function withNetworkEligibility<D extends { id: string }, S extends { tierName: string | null }>(
  definitions: readonly D[],
  shopper: S | null,
  customerId: string | null | undefined,
): Promise<{ definitions: Array<D & { network?: NetworkEligibility }>; shopper: (S & NetworkShopperFacts) | null }> {
  type Out = { definitions: Array<D & { network?: NetworkEligibility }>; shopper: (S & NetworkShopperFacts) | null };
  const unchanged = { definitions: [...definitions], shopper } as unknown as Out;
  const ids = definitions.map((definition) => definition.id).filter(isValidId);
  if (ids.length === 0) return unchanged;
  const rows = await db.select({ promotionId: promotionNetworkTerms.promotionId, tradeTypes: promotionNetworkTerms.tradeTypes, territoryIds: promotionNetworkTerms.territoryIds }).from(promotionNetworkTerms).where(inArray(promotionNetworkTerms.promotionId, ids));
  const terms = new Map(rows.filter((row) => (row.tradeTypes?.length ?? 0) + (row.territoryIds?.length ?? 0) > 0).map((row) => [String(row.promotionId), { tradeTypes: row.tradeTypes ?? [], territoryIds: row.territoryIds ?? [] }]));
  if (terms.size === 0) return unchanged;
  const facts = shopper ? await shopperNetworkFacts(customerId) : null;
  return {
    definitions: definitions.map((definition) => (terms.has(definition.id) ? { ...definition, network: terms.get(definition.id)! } : definition)),
    shopper: shopper && facts ? { ...shopper, ...facts } : shopper,
  } as unknown as Out;
}
