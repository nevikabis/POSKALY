import { eq } from "drizzle-orm";
import { ctrEvents } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import type { SaleQuoteLine } from "@/lib/sales/sale-quote";
import { createQuotation, getQuotation, updateQuotation, type QuotationActor } from "@/lib/sales/quotations/quotations";
import { normalizeQuotationSettings } from "@/lib/settings/sections/quotations";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { addDays, CATERING_KEYS, failIf, isDay, problemsBag, requireBranch, requireCatering, round4, shopToday, textOrNull, type CateringActor } from "../catering-actor";
import { readCateringSettings } from "../catering-settings";
import { eventFor, type CateringEventView } from "./event-read";
import type { InstalmentSplit, QuotedDetail } from "./event-terms";
import { requireEditable } from "./events";
import { recordChangeInTx, setEventStatusInTx, touchEventInTx } from "./event-status";

/**
 * BT C1 Catering (D-805; §২ rows 3–4, §৫ Confirm): an event's quotation, its accepted terms and the refusal to sell it apart.
 *
 * - **Quote.** The event's live sessions become one quotation (Posify's quotations, its number, PDF and send): per session,
 *   each package is one line of its bill item (the package's price per guest, its chosen dishes' extra prices folded in,
 *   times the guests it bills) and each extra its own line. The first quote makes the quotation (its request key is the
 *   event's, so a retry makes one); a later one revises it (a sent or accepted one becomes a new draft revision, to be sent
 *   and accepted again). A declined or cancelled quotation is replaced by a new one. The line → session map and the
 *   instalment split go in the event's history (`quoted`), for the acceptance to read.
 * - **Accept** (quotations.ts calls event-terms.ts `cateringQuotationAcceptedInTx` inside its own transaction): the accepted revision's
 *   snapshot becomes `ctr_event_terms` (lines, terms, total, each session's share, the instalments), the event's terms in
 *   force and its contract total; an inquiry becomes quoted. A new acceptance writes a new row; the earlier stays.
 * - **Convert.** A catering event's quotation is never sold at the counter nor made into a sales order: its bill is the
 *   event's final bill (C2's close). `assertNotCateringQuotation` answers 409.
 */

export interface QuoteEventInput {
  version?: number | null;
  validUntil?: string | null;
  terms?: string | null;
  note?: string | null;
  /** The instalments as percents of the total, adding to 100 (none: the first advance by Settings → Catering, the rest on the first day). */
  instalments?: readonly InstalmentSplit[] | null;
}

function instalmentProblems(splits: readonly InstalmentSplit[]): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (splits.length === 0 || splits.length > 12) add("instalments", "1 to 12 instalments");
  let sum = 0;
  splits.forEach((split, index) => {
    if (!textOrNull(split?.label, 60)) add(`instalments.${index}.label`, "Name the instalment");
    if (!(typeof split?.percent === "number" && split.percent > 0 && split.percent <= 100)) add(`instalments.${index}.percent`, "More than 0, at most 100 percent");
    else sum += split.percent;
    if (split?.due !== null && split?.due !== undefined && !isDay(split.due)) add(`instalments.${index}.due`, "Choose the day");
  });
  if (splits.length && Math.abs(sum - 100) > 0.001) add("instalments", "The instalments add to 100 percent");
  return problems;
}

const quotationActorOf = (actor: CateringActor): QuotationActor => ({ userId: actor.operator.id, name: actor.operator.name, isOwner: actor.operator.isOwner, permissions: actor.operator.permissions, audit: actor.audit, scope: { locationIds: actor.scope.locationIds, registerIds: null } });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-20" → "20 Dec" (pure). */
export function dayLabel(day: string): string {
  const month = Number(day.slice(5, 7));
  const date = Number(day.slice(8, 10));
  return month >= 1 && month <= 12 && date > 0 ? `${date} ${MONTHS[month - 1]}` : day;
}

/** The quotation lines of an event's live sessions, and each line's session (pure over the view). */
export function quoteLinesOf(view: CateringEventView): { lines: Array<SaleQuoteLine & { label: string }>; lineSessions: string[] } {
  const lines: Array<SaleQuoteLine & { label: string }> = [];
  const lineSessions: string[] = [];
  for (const session of view.sessions) {
    if (session.status === "cancelled") continue;
    // Posmic D-817 (C10): each line says its session and day ("Wedding Deluxe (per guest) — Holud, 20 Dec").
    const when = `${session.name}, ${dayLabel(String(session.serveDate))}`;
    for (const line of session.menu) {
      if (line.kind === "package") {
        const dishes = session.menu.filter((dish) => dish.kind === "dish" && dish.packageId === line.packageId);
        const amount = line.amount + dishes.reduce((sum, dish) => sum + dish.amount, 0);
        if (line.qty <= 0) continue;
        lines.push({ productId: line.productId, qty: line.qty, price: round4(amount / line.qty), label: `${line.productName || "Package"} — ${when}` });
        lineSessions.push(session.id);
      } else if (line.kind === "extra" && line.qty > 0) {
        lines.push({ productId: line.productId, variantId: line.variantId, qty: line.qty, price: line.unitPrice, label: `${line.productName || "Extra"} — ${when}` });
        lineSessions.push(session.id);
      }
    }
  }
  return { lines, lineSessions };
}

/** Quotes (or re-quotes) the event from its sessions' menus. */
export async function quoteEvent(eventId: string, input: QuoteEventInput, actor: CateringActor): Promise<CateringEventView> {
  requireCatering(actor, CATERING_KEYS.manage);
  const view = await eventFor(eventId, actor);
  requireEditable(view);
  if (input.version !== undefined && input.version !== null && input.version !== view.version) throw new ConflictError("This event was changed meanwhile: open it again", { version: view.version });
  const { lines, lineSessions } = quoteLinesOf(view);
  if (lines.length === 0) throw new ValidationError({ sessions: ["Choose a menu for at least one session first"] });
  const settings = await readCateringSettings();
  const today = await shopToday();
  const firstDay = view.firstDay ?? today;
  const instalments: InstalmentSplit[] = input.instalments?.length
    ? input.instalments.map((split) => ({ label: textOrNull(split.label, 60) ?? "", percent: round4(split.percent), due: split.due ?? null }))
    : settings.minAdvancePercent >= 100 || settings.minAdvancePercent <= 0
      ? [{ label: "Full payment", percent: 100, due: today }]
      : [
          { label: "Advance", percent: settings.minAdvancePercent, due: today },
          { label: "Balance", percent: 100 - settings.minAdvancePercent, due: firstDay },
        ];
  failIf(instalmentProblems(instalments));
  const shop = await getSettingsLean();
  const validUntil = input.validUntil && isDay(input.validUntil) ? input.validUntil : addDays(today, normalizeQuotationSettings(shop.quotations).validityDays);
  const quoteInput = {
    locationId: view.locationId,
    customerId: view.customerId,
    validUntil,
    lines,
    note: textOrNull(input.note, 2000) ?? (view.title ? `${view.number} · ${view.title}` : view.number),
    terms: input.terms === undefined ? undefined : textOrNull(input.terms, 4000),
  };
  const qActor = quotationActorOf(actor);
  const linked = view.quotationId ? await getQuotation(view.quotationId, qActor) : null;
  const quotation =
    linked && (linked.status === "draft" || linked.status === "sent" || linked.status === "accepted")
      ? // Catering port: Posify's edit of a draft, sent or accepted quotation is posmic's revise (a new revision).
        await updateQuotation(linked._id, quoteInput, qActor)
      : await createQuotation({ ...quoteInput, send: false, requestKey: `ctrq_${view.id}_${view.version}` }, qActor);

  await withTransaction("catering.event.quote", async (tx) => {
    const [row] = await tx.select().from(ctrEvents).where(eq(ctrEvents._id, view.id)).limit(1).for("update");
    if (!row) throw new ConflictError("This event is gone");
    requireBranch(actor, row.locationId);
    requireEditable(row);
    if (row.version !== view.version) throw new ConflictError("This event was changed meanwhile: open it again", { version: row.version });
    if (row.quotationId !== quotation._id) await touchEventInTx(tx, row._id, { quotationId: quotation._id });
    else await touchEventInTx(tx, row._id);
    if (row.status === "inquiry") await setEventStatusInTx(tx, row._id, "quoted", actor);
    const detail: QuotedDetail = { quotationId: quotation._id, revision: quotation.revision, total: Number(quotation.total), lineSessions, instalments };
    await recordChangeInTx(tx, { eventId: row._id, kind: "quoted", detail: { ...detail, number: quotation.number } }, actor);
    await audit(actor.audit, { action: "UPDATE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { after: { quotationId: quotation._id, revision: quotation.revision, total: Number(quotation.total) }, summary: `Event ${row.number} quoted (${quotation.number})` } }, { tx });
  });
  return eventFor(view.id, actor);
}
