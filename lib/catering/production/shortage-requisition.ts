import { ConflictError, ValidationError } from "@/lib/api/errors";
import { createRequisition, requisitionsOn, type RequisitionView } from "@/lib/requisitions/requisitions";
import type { CateringActor } from "../catering-actor";
import { assertMayPlan, scopeOfActor } from "./production-access";
import { eventProductionPlan, productionDay, type IngredientForecast } from "./production-plan";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §২ row 10): the shortages of a day's plan at a branch, or of an
 * event's sessions, as one purchase requisition, in one click. Nothing is reserved: the requisition asks for the shortage the
 * forecast shows now (production-plan.ts), needed by the day (the event's first session's day). The requisition is the
 * requisitions service's own (its switch in Settings → Inventory, its keys: raising one takes `inventory.view`, deciding it
 * `purchasing.approve_requisition`), raised at the branch; the request's idempotency key makes a retry answer the first.
 * When Settings → Inventory "Purchase requisitions" is off the button is hidden and this refuses (400) with the setting's words.
 */

export interface ShortageRequisitionInput {
  /** The day's plan at a branch … */
  day?: string | null;
  locationId?: string | null;
  /** … or an event's sessions. */
  eventId?: string | null;
  /** Only these ingredients (by product and variant); omitted: every shortage. */
  only?: Array<{ productId: string; variantId?: string | null }> | null;
  requestKey?: string | null;
}

export async function requisitionFromShortages(input: ShortageRequisitionInput, actor: CateringActor): Promise<RequisitionView> {
  assertMayPlan(actor);
  if (!(await requisitionsOn())) throw new ValidationError("Purchase requisitions are switched off in Settings → Inventory");
  let shortages: IngredientForecast[];
  let locationId: string;
  let neededBy: string;
  let reason: string;
  if (input.eventId) {
    const plan = await eventProductionPlan(input.eventId, actor);
    // The whole event's need, every session summed (D-817), against the other events planned up to its last day.
    shortages = plan.shortages;
    locationId = plan.locationId;
    const days = plan.sessions.map((session) => session.serveDate).sort();
    neededBy = days[0] ?? "";
    reason = `Catering: ${plan.sessions[0]?.eventNumber ?? "event"} ingredients short`;
  } else {
    if (!input.day || !input.locationId) throw new ValidationError({ day: ["Choose a day and a branch, or an event"] });
    const plan = await productionDay({ day: input.day, locationId: input.locationId }, actor);
    shortages = plan.shortages;
    locationId = plan.location.id;
    neededBy = plan.day;
    reason = `Catering production on ${plan.day}: ingredients short`;
  }
  if (input.only?.length) {
    const wanted = new Set(input.only.map((entry) => `${entry.productId.toLowerCase()}|${entry.variantId ? entry.variantId.toLowerCase() : ""}`));
    shortages = shortages.filter((entry) => wanted.has(`${entry.productId}|${entry.variantId ?? ""}`));
  }
  shortages = shortages.filter((entry) => entry.shortage > 0);
  if (shortages.length === 0) throw new ConflictError("Nothing is short: no requisition is needed");
  return createRequisition(
    {
      locationId,
      neededBy: neededBy || null,
      reason: reason.slice(0, 500),
      lines: shortages.slice(0, 200).map((entry) => ({ productId: entry.productId, variantId: entry.variantId, qty: entry.shortage, note: `Need ${entry.toIssue} ${entry.unitSymbol}, on hand ${entry.onHand}, planned for other events ${entry.plannedForOthers}`.slice(0, 300) })),
      requestKey: input.requestKey ?? null,
    },
    { userId: actor.operator.id, name: actor.operator.name, permissions: actor.operator.permissions, scope: scopeOfActor(actor), audit: actor.audit },
  );
}
