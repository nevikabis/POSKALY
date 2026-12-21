import { ValidationError } from "../../api/errors";
import { audit, createSystemAuditContext } from "../../audit";
import { registerSaleHooks } from "../../sales/sale-hooks";
import { MOQ_REFUSAL_HINT } from "./moq-enforce";
import { moqMessage } from "./moq-rules";
import { breachesFor, flagOfflineSale, moqOn, openOverrides, productNames, consumeOverrides } from "./moq-store";

/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Customer MOQ"): the till's sale (channel `pos`) against the customer's minimum
 * order, while Settings → Inventory "Customer minimum order" is on. Registered with the sale's hooks (tender-modules.ts
 * imports this file), so create-sale is not touched:
 *
 * - online (`validateSaleInput`, before anything is written): lines under the minimum are refused unless an open
 *   override for a till sale covers each (`sales.moq_override` and a reason, given at the till); a walk-in is held to
 *   everyone's minimum;
 * - in the sale's transaction: the overrides it needed are used (named by the sale's number) and the Activity log says
 *   so; an offline replay (the goods already left) is accepted and its breaches written to `moq_flags` for review.
 *
 * Back-office sales (a sales order's invoice, a quotation turned into a sale) were held when their document was.
 */

registerSaleHooks({
  name: "wholesale-moq",
  async validateSaleInput(context) {
    if (context.context.channel !== "pos" || context.context.offlineReplay) return;
    if (!(await moqOn(context.settings ? ((context.settings as { inventory?: unknown }).inventory ?? null) : undefined))) return;
    const customerId = context.input.customerId ?? null;
    const breaches = await breachesFor(customerId, context.lines.map((line) => ({ productId: line.productId, qty: line.qty })));
    if (breaches.length === 0) return;
    const open = await openOverrides("sale", customerId, breaches.map((each) => each.productId));
    if (breaches.every((each) => open.has(each.productId))) return;
    const names = await productNames(breaches.map((each) => each.productId));
    throw new ValidationError({ lines: [`${moqMessage(breaches.filter((each) => !open.has(each.productId)), names)}. ${MOQ_REFUSAL_HINT}`] });
  },
  onSale: {
    async inTransaction({ sale, tx, offlineReplay, context, operator }) {
      if (context?.channel !== "pos" || !(await moqOn())) return;
      const lines = sale.lines.filter((line) => line.productId).map((line) => ({ productId: String(line.productId), qty: Number(line.qty) }));
      const breaches = await breachesFor(sale.customerId ?? null, lines, tx);
      if (breaches.length === 0) return;
      if (offlineReplay) {
        await flagOfflineSale({ saleId: sale._id, customerId: sale.customerId ?? null, breaches }, tx);
        return;
      }
      const open = await openOverrides("sale", sale.customerId ?? null, breaches.map((each) => each.productId), tx);
      const used = breaches.map((each) => open.get(each.productId)).filter((each): each is { id: string; reason: string } => Boolean(each));
      if (used.length === 0) return;
      await consumeOverrides(used.map((each) => each.id), sale.number, tx);
      const names = await productNames(breaches.map((each) => each.productId), tx);
      await audit(
        { ...createSystemAuditContext(), userId: operator.id },
        {
          action: "APPROVAL",
          resource: "sale",
          resourceId: sale._id,
          resourceName: sale.number,
          changes: { summary: `Sold under the minimum order: ${moqMessage(breaches, names)}. Reason: ${[...new Set(used.map((each) => each.reason))].join("; ")}` },
          metadata: { moqBreaches: breaches, overrides: used.map((each) => each.id) },
        },
        { tx },
      );
    },
  },
});

export {};
