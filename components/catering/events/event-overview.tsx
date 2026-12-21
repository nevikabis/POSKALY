"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { usePathname } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { cPost, hhmm, money, num, statusVariant, type CateringCan, type CateringEvent, type CateringSession } from "@/lib/catering/catering-api";
import { CancelDialog, ConfirmDialog, EventFactsDialog, MoveDialog, QuoteDialog, ServedDialog, SessionDialog } from "./event-dialogs";
import { MenuDialog } from "./menu-dialog";

/**
 * BT C1 Catering (D-805): an event's overview tab: the money in brief (the contract, the menus as priced now, a new
 * quotation due), the quotation and its accepted terms, the actions the status allows (quote, confirm with or without the
 * advance, cancel, the project), every session with its guests, menu and its own actions (change, menu, move, served,
 * cancel), the capacity warnings and the history.
 */

type Open =
  | { kind: "facts" }
  | { kind: "quote" }
  | { kind: "confirm" }
  | { kind: "cancelEvent" }
  | { kind: "addSession" }
  | { kind: "editSession"; session: CateringSession }
  | { kind: "menu"; session: CateringSession }
  | { kind: "move"; session: CateringSession }
  | { kind: "served"; session: CateringSession }
  | { kind: "cancelSession"; session: CateringSession }
  | null;

const EDITABLE = new Set(["inquiry", "quoted", "confirmed", "in_production"]);

export function EventOverview({ event, can, onChanged, onReload }: { event: CateringEvent; can: CateringCan; onChanged: (event: CateringEvent) => void; onReload: () => Promise<void> }) {
  const t = useTranslations("catering.c1.overview");
  const tSession = useTranslations("catering.c1.statuses");
  const tChange = useTranslations("catering.c1.changes");
  const pathname = usePathname() ?? "";
  const appBase = pathname.replace(/\/catering\/events\/[^/]+\/?$/, "");
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const editable = EDITABLE.has(event.status);
  const manage = can.manage && editable;
  // Posmic D-856: the quotation is sent and accepted here too (the quotation routes, `quotations.create`), so nobody leaves
  // Catering to confirm a booking; its page (the number) still prints and emails it.
  const quotationStep = async (step: "send" | "accept") => {
    if (!event.quotation || busy) return;
    setBusy(true);
    try {
      const path = { params: { path: { id: event.quotation.id } }, body: {} };
      if (step === "send") await native(api.POST("/api/sales/quotations/{id}/send", path));
      else await native(api.POST("/api/sales/quotations/{id}/accept", path));
      toast.success(step === "send" ? t("quotationSent") : t("quotationAccepted"));
      await onReload();
    } catch (error) {
      toast.error(describeApiError(error, t("quotationFailed")));
    } finally {
      setBusy(false);
    }
  };
  const done = (next: CateringEvent) => {
    setOpen(null);
    onChanged(next);
  };
  const makeProject = async () => {
    try {
      onChanged(await cPost<CateringEvent>(`/events/${event.id}/project`, { version: event.version }));
      toast.success(t("projectMade"));
    } catch (error) {
      toast.error(describeApiError(error, t("projectFailed")));
    }
  };

  return (
    <div className="space-y-6 text-small">
      {event.warnings.length > 0 ? (
        <p className="rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2" role="status">
          {t("capacityWarning", { days: event.warnings.map((warning) => `${warning.day} (${warning.guests}/${warning.capacity})`).join(", ") })}
        </p>
      ) : null}
      {event.requoteDue ? <p className="rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2" role="status">{t("requoteDue")}</p> : null}
      {event.status === "cancelled" ? <p className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2">{t("cancelledBecause", { reason: event.cancelReason ?? "" })}</p> : null}

      <section className="grid gap-3 sm:grid-cols-4">
        <Fact label={t("contract")} value={money(event.contractTotal)} />
        <Fact label={t("estimate")} value={money(event.estimateTotal)} />
        <Fact label={t("contact")} value={[event.contactName, event.contactPhone].filter(Boolean).join(" · ") || "—"} />
        <Fact label={t("guestsTotal")} value={String(event.sessions.filter((session) => session.status !== "cancelled").reduce((sum, session) => sum + session.guests, 0))} />
      </section>

      <section className="flex flex-wrap items-center gap-2">
        {manage ? <Button variant="outline" onClick={() => setOpen({ kind: "facts" })}>{t("editFacts")}</Button> : null}
        {manage ? <Button variant={event.quotation ? "outline" : "default"} onClick={() => setOpen({ kind: "quote" })}>{event.quotation ? t("requote") : t("quote")}</Button> : null}
        {can.manage && (event.status === "inquiry" || event.status === "quoted") ? <Button onClick={() => setOpen({ kind: "confirm" })} disabled={!event.termsId}>{t("confirm")}</Button> : null}
        {can.manage && event.status !== "cancelled" && !event.projectId && event.confirmedAt ? (
          <Button variant="outline" onClick={() => void makeProject()}>
            {t("project")}
          </Button>
        ) : null}
        {can.cancel && editable ? <Button variant="ghost" className="text-status-danger-ink" onClick={() => setOpen({ kind: "cancelEvent" })}>{t("cancelEvent")}</Button> : null}
        {event.projectId ? <Link className="text-action hover:underline" href={`${appBase}/sales/projects/${event.projectId}`}>{t("openProject")}</Link> : null}
      </section>

      <section className="space-y-2 rounded-control border border-border p-3">
        <h2 className="font-semibold">{t("quotation")}</h2>
        {event.quotation ? (
          <p className="flex flex-wrap items-center gap-2">
            <Link className="text-action hover:underline" href={`${appBase}/sales/quotations/${event.quotation.id}`}>{event.quotation.number}</Link>
            <Badge variant="neutral">{t(`quotationStatus.${event.quotation.status}`)}</Badge>
            <span>{t("revision", { revision: event.quotation.revision })}</span>
            <span className="tabular-nums">{money(event.quotation.total)}</span>
            <span className="text-ink-3">{t("validUntil", { day: event.quotation.validUntil })}</span>
            {manage && can.quote && event.quotation.status === "draft" ? (
              <Button size="sm" disabled={busy} onClick={() => void quotationStep("send")} data-quotation-step="send">{t("sendQuotation")}</Button>
            ) : null}
            {manage && can.quote && event.quotation.status === "sent" ? (
              <Button size="sm" disabled={busy} onClick={() => void quotationStep("accept")} data-quotation-step="accept">{t("acceptQuotation")}</Button>
            ) : null}
          </p>
        ) : (
          <p className="text-ink-3">{t("noQuotation")}</p>
        )}
        {event.terms ? (
          <div className="space-y-1">
            <p>{t("termsAccepted", { revision: event.terms.revision, day: event.terms.acceptedAt.slice(0, 10), total: money(event.terms.total) })}</p>
            {event.terms.instalments.length ? (
              <ul className="list-inside list-disc text-ink-3">
                {event.terms.instalments.map((instalment, index) => (
                  <li key={index}>{t("instalment", { label: instalment.label, percent: instalment.percent, amount: money((num(event.terms!.total) * instalment.percent) / 100), due: instalment.due ?? event.firstDay ?? "" })}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {event.confirmOverrideReason ? <p className="text-warning">{t("confirmedWithout", { reason: event.confirmOverrideReason })}</p> : null}
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">{t("sessions")}</h2>
          {manage ? <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "addSession" })}>{t("addSession")}</Button> : null}
        </div>
        {event.sessions.map((session) => (
          <article key={session.id} className={`space-y-2 rounded-control border border-border p-3 ${session.status === "cancelled" ? "opacity-60" : ""}`}>
            <header className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{session.name}</span>
              <span className="tabular-nums">{session.serveDate} · {hhmm(session.serveAt)}{session.endsAt ? `–${hhmm(session.endsAt)}` : ""}</span>
              {session.venue ? <span className="text-ink-3">{session.venue}</span> : null}
              <Badge variant={statusVariant(session.status)}>{tSession(session.status)}</Badge>
              {session.guestsLocked ? <Badge variant="warning">{t("guestsLocked")}</Badge> : null}
              <span className="ms-auto tabular-nums font-semibold">{money(session.total)}</span>
            </header>
            <p className="text-ink-3">
              {t("guestLine", { expected: session.guestsExpected, guaranteed: session.guestsGuaranteed ?? "—", served: session.guestsServed ?? "—" })}
              {session.address ? ` · ${session.address}` : ""}
              {session.cancelReason ? ` · ${t("cancelledBecause", { reason: session.cancelReason })}` : ""}
            </p>
            {session.menu.length ? (
              <ul className="space-y-0.5">
                {session.menu.map((line) => (
                  <li key={line.id} className={`flex flex-wrap gap-2 ${line.kind === "dish" ? "ps-6 text-ink-3" : ""}`}>
                    <span>{line.kind === "package" ? line.packageName ?? line.productName : line.kind === "dish" ? `${line.sectionName ?? ""}: ${line.productName}${line.variantName ? ` (${line.variantName})` : ""}` : `${line.productName}${line.variantName ? ` (${line.variantName})` : ""}`}</span>
                    {line.kind !== "dish" || num(line.unitPrice) > 0 ? (
                      <span className="ms-auto tabular-nums">{t("lineAmount", { qty: num(line.qty), price: money(line.unitPrice), amount: money(line.amount) })}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ink-3">{t("noMenu")}</p>
            )}
            {session.status === "planned" && editable ? (
              <footer className="flex flex-wrap gap-2">
                {can.manage ? <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "menu", session })}>{t("menu")}</Button> : null}
                {can.manage ? <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "editSession", session })}>{t("editSession")}</Button> : null}
                {can.manage ? <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "move", session })}>{t("move")}</Button> : null}
                {can.manage && (event.status === "confirmed" || event.status === "in_production") ? <Button size="sm" onClick={() => setOpen({ kind: "served", session })}>{t("served")}</Button> : null}
                {can.cancel ? <Button size="sm" variant="ghost" className="text-status-danger-ink" onClick={() => setOpen({ kind: "cancelSession", session })}>{t("cancelSession")}</Button> : null}
              </footer>
            ) : null}
          </article>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">{t("history")}</h2>
        <ul className="divide-y rounded-control border border-border">
          {event.changes.map((change) => (
            <li key={change.id} className="flex flex-wrap gap-2 px-3 py-2">
              <span className="w-40 tabular-nums text-ink-3">{change.createdAt.slice(0, 16).replace("T", " ")}</span>
              <span>{tChange(change.kind)}</span>
              {change.sessionId ? <span className="text-ink-3">{event.sessions.find((session) => session.id === change.sessionId)?.name ?? ""}</span> : null}
              {change.reason ? <span className="text-ink-3">“{change.reason}”</span> : null}
              <span className="ms-auto text-ink-3">{change.actorName ?? ""}</span>
            </li>
          ))}
        </ul>
      </section>

      {open?.kind === "facts" ? <EventFactsDialog event={event} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "quote" ? <QuoteDialog event={event} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "confirm" ? <ConfirmDialog event={event} canOverride={can.confirmOverride} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "cancelEvent" ? <CancelDialog event={event} session={null} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "cancelSession" ? <CancelDialog event={event} session={open.session} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "addSession" ? <SessionDialog event={event} session={null} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "editSession" ? <SessionDialog event={event} session={open.session} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "move" ? <MoveDialog event={event} session={open.session} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "served" ? <ServedDialog event={event} session={open.session} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === "menu" ? <MenuDialog event={event} session={open.session} onClose={() => setOpen(null)} onDone={done} onStale={onReload} /> : null}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-control border border-border p-3">
      <span className="block text-caption text-ink-3">{label}</span>
      <span className="font-semibold tabular-nums">{value}</span>
    </div>
  );
}
