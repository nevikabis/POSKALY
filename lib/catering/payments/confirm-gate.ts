import { and, eq } from "drizzle-orm";
import { ctrEventReceipts } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ApiError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import type { CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { lockEventInTx } from "../events/event-read";
import { CATERING_MONEY_KEYS, requireKey, shopClock, textOrNull, type CateringEventRecord } from "./payment-access";
import { ensureScheduleInTx } from "./payment-schedule";

/**
 * Catering C2 (D-806; 19-catering.md §৫ "Confirm", Q8): an event is confirmed only once the advance Settings → Catering asks
 * (`minAdvancePercent` of the contract, 30% by default) was received for it. C1's confirm calls this in its transaction,
 * after the accepted terms are on the event: the plan is built from them here (so the instalments exist from the confirm on).
 *
 * Short of the advance, the confirm is refused (409 `CATERING_ADVANCE_REQUIRED`, with what is asked and what came), unless
 * the person holds `catering.confirm_override` and says why: then it goes ahead and the Activity log keeps the reason.
 */
export async function assertConfirmAdvanceInTx(tx: Tx, input: { eventId: string; contractTotal: number; override?: { reason: string } | null }, actor: CateringActor): Promise<void> {
  const event = (await lockEventInTx(tx, input.eventId)) as CateringEventRecord;
  const clock = await shopClock();
  await ensureScheduleInTx(tx, event, { clock, actorId: actor.operator.id });
  const settings = await readCateringSettings(tx);
  const percent = Math.min(100, Math.max(0, Number(settings.minAdvancePercent ?? 30)));
  const required = clock.q((Number(input.contractTotal) * percent) / 100);
  const rows = await tx.select({ amount: ctrEventReceipts.amount }).from(ctrEventReceipts).where(and(eq(ctrEventReceipts.eventId, event._id), eq(ctrEventReceipts.status, "received")));
  const received = clock.q(rows.reduce((sum, row) => sum + Number(row.amount), 0));
  if (received >= required) return;
  if (input.override) {
    requireKey(actor, CATERING_MONEY_KEYS.confirmOverride, "Only someone allowed to confirm without the advance can do this");
    const reason = textOrNull(input.override.reason, 500);
    if (!reason || reason.length < 3) throw new ValidationError({ "override.reason": ["Say why the event is confirmed without its advance"] });
    await audit(
      actor.audit,
      { action: "UPDATE", resource: "cateringPayment", resourceId: event._id, resourceName: event.number, metadata: { event: "confirmed_without_advance", required, received, percent, reason } },
      { tx },
    );
    return;
  }
  const refusal = new ApiError(`Event ${event.number} needs ${required} ${clock.currency} of advance (${percent}%) before it is confirmed; ${received} came`, 409, "CATERING_ADVANCE_REQUIRED");
  refusal.details = { required, received, percent };
  throw refusal;
}
