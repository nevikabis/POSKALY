import type { Executor } from "@/lib/pg/transaction";
import { db } from "@/lib/pg/client";
import { ValidationError } from "../../api/errors";
import { audit, createSystemAuditContext, type AuditContext } from "../../audit";
import { moqMessage, type MoqBreach } from "./moq-rules";
import { baseLinesOf, breachesFor, moqOn, openOverrides, productNames, consumeOverrides } from "./moq-store";

/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Customer MOQ"): where a customer's minimum order is held, while Settings →
 * Inventory "Customer minimum order" is on. One call in each shared path:
 *
 *   a quotation        quotations.ts create and revise, after the server's quote and the price floor;
 *   a sales order      order-store.ts confirm, inside its transaction (a draft may be short; confirming it may not);
 *   the B2B portal     b2b-orders.ts placeOrder: the buyer is told the minimum; no override from the portal;
 *   a till sale        moq-sale-hooks.ts (the sale's `validateSaleInput` hook online; an offline replay is accepted and
 *                      flagged in its transaction, `moq_flags`).
 *
 * Short lines are refused (400) unless an open override (moq-store.ts `grantMoqOverride`: `sales.moq_override` and a
 * reason) covers each of them; the document then uses those overrides and the Activity log says so (APPROVAL).
 */

export type MoqDocumentKind = "quotation" | "sales_order" | "b2b_order";

export interface DocumentLineForMoq {
  productId?: string | null;
  qty: number | string;
  packUnitId?: string | null;
}

export const MOQ_REFUSAL_HINT = "A member who may override a minimum order can allow it with a reason.";

export async function assertDocumentMoq(input: {
  document: MoqDocumentKind;
  customerId: string | null | undefined;
  lines: readonly DocumentLineForMoq[];
  actor?: { audit: AuditContext } | null;
  /** The document's number or id, written on the overrides it uses. */
  ref?: string | null;
  executor?: Executor;
}): Promise<MoqBreach[]> {
  const executor = input.executor ?? db;
  if (!(await moqOn())) return [];
  const breaches = await breachesFor(input.customerId, await baseLinesOf(input.lines, executor), executor);
  if (breaches.length === 0) return [];
  const names = await productNames(breaches.map((each) => each.productId), executor);
  const message = moqMessage(breaches, names);
  if (input.document === "b2b_order") throw new ValidationError({ lines: [`${message}. Order at least the minimum, in whole packs.`] });
  const open = await openOverrides(input.document, input.customerId ?? null, breaches.map((each) => each.productId), executor);
  if (breaches.some((each) => !open.has(each.productId))) throw new ValidationError({ lines: [`${message}. ${MOQ_REFUSAL_HINT}`] });
  const used = breaches.map((each) => open.get(each.productId)!);
  await consumeOverrides(used.map((each) => each.id), input.ref ?? null, executor);
  await audit(
    input.actor?.audit ?? createSystemAuditContext(),
    {
      action: "APPROVAL",
      resource: input.document === "quotation" ? "quotation" : "customer",
      resourceId: input.customerId ?? undefined,
      changes: { summary: `Under the minimum order, allowed: ${message}. Reason: ${[...new Set(used.map((each) => each.reason))].join("; ")}` },
      metadata: { moqBreaches: breaches, overrides: used.map((each) => each.id) },
    },
    input.executor ? { tx: input.executor } : {},
  );
  return breaches;
}
