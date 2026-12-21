import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { quantizeToCurrency } from "@/lib/intl/money";
import { db } from "@/lib/pg/client";
import { rstTabParts } from "@/lib/pg/schema";
import type { PosActor } from "@/lib/pos/pos-actor";
import { createSale, type CreateSaleInput, type CreateSaleResult } from "@/lib/sales/create-sale";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { tenantHasFeature } from "./port-deps";
import { serviceChargeLines } from "./service-charge";
import { tabBill } from "./tab-bill";
import { requireTab } from "./tab-store";
import { recordTip, splitTip } from "./tips";

/**
 * rst-t3: a tab's sale, as `POST /api/restaurant/tabs/:id/pay` and the part that pays the rest make it (Posmic `payTab`).
 * Beside what the pay route did before: the service charge is a line of the sale (lib/restaurant/service-charge.ts, the
 * bill's own figures), and a tip on top of the bill is taken out of the tenders (`splitTip`), kept beside the sale and
 * owed to the tab's waiter, else the cashier (lib/restaurant/tips.ts).
 */

export const TIPS_FEATURE = "restaurant.tips";

/** How many parts of the tab's bill are paid, not voided and not yet sold. */
export async function liveTabPartCount(tabId: string): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(rstTabParts).where(and(eq(rstTabParts.draftId, tabId), eq(rstTabParts.status, "paid"), sql`${rstTabParts.saleId} is null`));
  return row?.n ?? 0;
}

/** 409 TAB_HAS_PARTS: the tab's bill is being paid in parts; the rest is paid as a part, or the parts voided. */
export async function assertNoLiveParts(tabId: string): Promise<void> {
  const count = await liveTabPartCount(tabId);
  if (count > 0) {
    const error = new ConflictError("Part of this bill is paid already: pay the rest as a part", { parts: count });
    (error as { code?: string }).code = "TAB_HAS_PARTS";
    throw error;
  }
}

export interface TabSaleInput extends Omit<CreateSaleInput, "channel" | "draftId" | "draftVersion" | "draftTotal"> {
  version: number;
  billTotal: number;
  tip?: number | null;
}

export async function payTabSale(actor: PosActor, tabId: string, input: TabSaleInput, options: { now?: Date; parts?: boolean } = {}): Promise<CreateSaleResult> {
  const { version, billTotal, tip: askedTip, ...body } = input;
  const tab = await requireTab(actor, tabId);
  // A bill paid in parts is closed by its last part (lib/restaurant/tab-parts.ts), never whole over them.
  if (!options.parts) await assertNoLiveParts(tab.id);
  const settings = await getSettingsLean();
  const currency = settings.general?.defaultCurrency || "USD";
  const tip = askedTip ? quantizeToCurrency(Number(askedTip), currency) : 0;
  if (tip < 0) throw new ValidationError({ tip: ["A tip is 0 or more"] });
  if (tip > 0) {
    if (!(await tenantHasFeature(TIPS_FEATURE))) throw new ValidationError({ tip: ["Tips are not taken here"] });
    if (body.onCredit || body.deposit) throw new ValidationError({ tip: ["A tip is not taken on account or with a deposit"] });
    if (tip > billTotal * 5) throw new ValidationError({ tip: ["The tip is at most 5 times the bill"] });
  }
  // The service charge as the bill worked it out (the till never sends a figure).
  const bill = await tabBill(actor, tab.id, { customerId: body.customerId ?? null, customer: body.customer ?? null, taxExempt: body.taxExempt ?? null }, { settings });
  const extraDraftLines = await serviceChargeLines(bill.serviceCharge);
  const split = tip > 0 ? splitTip(body.tenders ?? [], tip, currency) : null;
  const result = await createSale(
    { ...body, ...(split ? { tenders: split.tenders } : {}), channel: "pos", draftId: tab.id, draftVersion: version, draftTotal: billTotal },
    actor,
    { settings, extraDraftLines, ...(options.now ? { now: options.now } : {}) },
  );
  if (split && !result.replayed) {
    await recordTip({ saleId: String(result.sale._id), draftId: tab.id, staffId: tab.serverId ?? actor.operator.id, amount: tip, method: split.method, by: actor.operator.id, now: options.now });
  }
  return result;
}
