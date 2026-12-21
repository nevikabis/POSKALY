"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cPatch, cPost, EVENT_TYPES, money, num, todayDay, type CateringEvent, type CateringSession, type EventType } from "@/lib/catering/catering-api";
import { SessionFields, blankSession, sessionBody, type SessionDraft } from "./session-fields";

/**
 * BT C1 Catering (D-805): the event page's dialogs: the booking's facts, the quotation (validity, terms, the instalment
 * split), the confirm (the first advance, or catering.confirm_override with a reason), the cancellation of the event or a
 * session (a reason; C2 settles the money), a session added or changed (a reason once its guests are locked), moved to
 * another day, or served with the guests counted. Each sends the event's version: a stale one is 409 and says so.
 */

type Done = (event: CateringEvent) => void;

function Shell({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className={`max-h-[90vh] overflow-y-auto ${wide ? "max-w-3xl" : "max-w-lg"}`}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

function useSend(onDone: Done, failed: string) {
  const [busy, setBusy] = useState(false);
  const send = async (work: () => Promise<CateringEvent>, success?: string) => {
    setBusy(true);
    try {
      const next = await work();
      if (success) toast.success(success);
      onDone(next);
    } catch (error) {
      toast.error(describeApiError(error, failed));
    } finally {
      setBusy(false);
    }
  };
  return { busy, send };
}

function Actions({ onClose, onSave, busy, label, danger }: { onClose: () => void; onSave: () => void; busy: boolean; label: string; danger?: boolean }) {
  const t = useTranslations("catering.c1.dialogs");
  return (
    <div className="flex justify-end gap-2">
      <Button variant="outline" onClick={onClose}>{t("close")}</Button>
      <Button variant={danger ? "destructive" : "default"} onClick={onSave} disabled={busy}>{label}</Button>
    </div>
  );
}

export function EventFactsDialog({ event, onClose, onDone }: { event: CateringEvent; onClose: () => void; onDone: Done }) {
  const t = useTranslations("catering.c1.dialogs.facts");
  const tType = useTranslations("catering.c1.types");
  const [eventType, setEventType] = useState<EventType>(event.eventType);
  const [title, setTitle] = useState(event.title ?? "");
  const [contactName, setContactName] = useState(event.contactName ?? "");
  const [contactPhone, setContactPhone] = useState(event.contactPhone ?? "");
  const [note, setNote] = useState(event.note ?? "");
  const { busy, send } = useSend(onDone, t("failed"));
  return (
    <Shell title={t("title")} onClose={onClose}>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("kind")}</span>
        <NativeSelect value={eventType} onChange={(change) => setEventType(change.target.value as EventType)}>
          {EVENT_TYPES.map((value) => <option key={value} value={value}>{tType(value)}</option>)}
        </NativeSelect>
      </label>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("eventTitle")}</span>
        <Input value={title} maxLength={160} onChange={(change) => setTitle(change.target.value)} />
      </label>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("contactName")}</span>
        <Input value={contactName} maxLength={160} onChange={(change) => setContactName(change.target.value)} />
      </label>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("contactPhone")}</span>
        <Input value={contactPhone} maxLength={40} onChange={(change) => setContactPhone(change.target.value)} />
      </label>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("note")}</span>
        <Input value={note} maxLength={2000} onChange={(change) => setNote(change.target.value)} />
      </label>
      <Actions
        onClose={onClose}
        busy={busy}
        label={t("save")}
        onSave={() => void send(() => cPatch<CateringEvent>(`/events/${event.id}`, { version: event.version, eventType, title: title.trim() || null, contactName: contactName.trim() || null, contactPhone: contactPhone.trim() || null, note: note.trim() || null }), t("saved"))}
      />
    </Shell>
  );
}

interface InstalmentDraft {
  label: string;
  percent: string;
  due: string;
}

export function QuoteDialog({ event, onClose, onDone }: { event: CateringEvent; onClose: () => void; onDone: Done }) {
  const t = useTranslations("catering.c1.dialogs.quote");
  const [validUntil, setValidUntil] = useState("");
  const [terms, setTerms] = useState("");
  const [note, setNote] = useState("");
  const [custom, setCustom] = useState(false);
  const [instalments, setInstalments] = useState<InstalmentDraft[]>(
    event.terms?.instalments.length
      ? event.terms.instalments.map((instalment) => ({ label: instalment.label, percent: String(instalment.percent), due: instalment.due ?? "" }))
      : [
          { label: t("advance"), percent: "30", due: todayDay() },
          { label: t("balance"), percent: "70", due: event.firstDay ?? "" },
        ],
  );
  const { busy, send } = useSend(onDone, t("failed"));
  const sum = instalments.reduce((total, instalment) => total + num(instalment.percent), 0);
  return (
    <Shell title={event.quotation ? t("titleAgain", { number: event.quotation.number }) : t("title")} onClose={onClose} wide>
      <p className="text-ink-3">{t("explain", { estimate: money(event.estimateTotal) })}</p>
      {event.quotation && (event.quotation.status === "sent" || event.quotation.status === "accepted") ? <p className="text-warning">{t("revisionWarning")}</p> : null}
      <label className="block space-y-1">
        <span className="text-ink-3">{t("validUntil")}</span>
        <DateField clearable value={validUntil} onChange={setValidUntil} />
        <span className="text-caption text-ink-3">{t("validUntilHint")}</span>
      </label>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("terms")}</span>
        <Textarea maxLength={4000} value={terms} placeholder={t("termsHint")} onChange={(change) => setTerms(change.target.value)} />
      </label>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("note")}</span>
        <Input value={note} maxLength={2000} onChange={(change) => setNote(change.target.value)} />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={custom} onChange={(change) => setCustom(change.target.checked)} />
        {t("customInstalments")}
      </label>
      {custom ? (
        <fieldset className="space-y-2 rounded-control border border-border p-3">
          <legend className="px-1">{t("instalments", { sum })}</legend>
          {instalments.map((instalment, index) => (
            <div key={index} className="flex flex-wrap items-center gap-2">
              <Input className="w-40" value={instalment.label} maxLength={60} aria-label={t("label")} onChange={(change) => setInstalments(instalments.map((entry, at) => (at === index ? { ...entry, label: change.target.value } : entry)))} />
              <Input className="w-20" inputMode="decimal" value={instalment.percent} aria-label={t("percent")} onChange={(change) => setInstalments(instalments.map((entry, at) => (at === index ? { ...entry, percent: change.target.value.replace(/[^\d.]/g, "") } : entry)))} />
              <span>%</span>
              <Label className="sr-only" htmlFor={`catering-instalment-due-${index}`}>{t("due")}</Label>
              <DateField className="w-44 shrink-0" id={`catering-instalment-due-${index}`} value={instalment.due} onChange={(value) => setInstalments(instalments.map((entry, at) => (at === index ? { ...entry, due: value } : entry)))} />
              {instalments.length > 1 ? <Button size="sm" variant="ghost" onClick={() => setInstalments(instalments.filter((_, at) => at !== index))}>{t("remove")}</Button> : null}
            </div>
          ))}
          {instalments.length < 12 ? <Button size="sm" variant="outline" onClick={() => setInstalments([...instalments, { label: "", percent: "", due: "" }])}>{t("add")}</Button> : null}
        </fieldset>
      ) : null}
      <Actions
        onClose={onClose}
        busy={busy}
        label={event.quotation ? t("saveAgain") : t("save")}
        onSave={() =>
          void send(
            () =>
              cPost<CateringEvent>(`/events/${event.id}/quote`, {
                version: event.version,
                validUntil: validUntil || null,
                terms: terms.trim() || undefined,
                note: note.trim() || null,
                instalments: custom ? instalments.map((instalment) => ({ label: instalment.label.trim(), percent: num(instalment.percent), due: instalment.due || null })) : null,
              }),
            t("saved"),
          )
        }
      />
    </Shell>
  );
}

export function ConfirmDialog({ event, canOverride, onClose, onDone }: { event: CateringEvent; canOverride: boolean; onClose: () => void; onDone: Done }) {
  const t = useTranslations("catering.c1.dialogs.confirm");
  const [override, setOverride] = useState(false);
  const [reason, setReason] = useState("");
  const { busy, send } = useSend(onDone, t("failed"));
  return (
    <Shell title={t("title", { number: event.number })} onClose={onClose}>
      <p>{t("explain", { total: money(event.contractTotal) })}</p>
      {canOverride ? (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={override} onChange={(change) => setOverride(change.target.checked)} />
          {t("override")}
        </label>
      ) : null}
      {override ? (
        <label className="block space-y-1">
          <span className="text-ink-3">{t("reason")}</span>
          <Input value={reason} maxLength={300} onChange={(change) => setReason(change.target.value)} />
        </label>
      ) : null}
      <Actions
        onClose={onClose}
        busy={busy || (override && !reason.trim())}
        label={t("save")}
        onSave={() => void send(() => cPost<CateringEvent>(`/events/${event.id}/confirm`, { version: event.version, override: override ? { reason: reason.trim() } : null }), t("saved"))}
      />
    </Shell>
  );
}

export function CancelDialog({ event, session, onClose, onDone }: { event: CateringEvent; session: CateringSession | null; onClose: () => void; onDone: Done }) {
  const t = useTranslations("catering.c1.dialogs.cancel");
  const [reason, setReason] = useState("");
  const { busy, send } = useSend(onDone, t("failed"));
  const last = session !== null && event.sessions.filter((entry) => entry.status !== "cancelled" && entry.id !== session.id).length === 0;
  return (
    <Shell title={session ? t("titleSession", { name: session.name }) : t("title", { number: event.number })} onClose={onClose}>
      <p>{session ? (last ? t("lastSession") : t("explainSession")) : t("explain")}</p>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("reason")}</span>
        <Input value={reason} maxLength={300} onChange={(change) => setReason(change.target.value)} />
      </label>
      <Actions
        onClose={onClose}
        danger
        busy={busy || !reason.trim()}
        label={t("save")}
        onSave={() => void send(() => cPost<CateringEvent>(session ? `/sessions/${session.id}/cancel` : `/events/${event.id}/cancel`, { version: event.version, reason: reason.trim() }), t("saved"))}
      />
    </Shell>
  );
}

const draftOf = (session: CateringSession): SessionDraft => ({
  name: session.name,
  serveDate: session.serveDate,
  serveAt: session.serveAt,
  endsAt: session.endsAt ?? "",
  venue: session.venue ?? "",
  address: session.address ?? "",
  guestsExpected: String(session.guestsExpected),
  guestsGuaranteed: session.guestsGuaranteed === null ? "" : String(session.guestsGuaranteed),
  note: session.note ?? "",
});

export function SessionDialog({ event, session, onClose, onDone }: { event: CateringEvent; session: CateringSession | null; onClose: () => void; onDone: Done }) {
  const t = useTranslations("catering.c1.dialogs.session");
  const [draft, setDraft] = useState<SessionDraft>(session ? draftOf(session) : blankSession("", event.lastDay ?? todayDay()));
  const [reason, setReason] = useState("");
  const { busy, send } = useSend(onDone, t("failed"));
  const save = () => {
    const body = sessionBody(draft);
    if (!session) return void send(() => cPost<CateringEvent>(`/events/${event.id}/sessions`, { ...body, version: event.version }), t("added"));
    const { serveDate: _day, ...rest } = body;
    return void send(() => cPatch<CateringEvent>(`/sessions/${session.id}`, { ...rest, version: event.version, reason: reason.trim() || null }), t("saved"));
  };
  return (
    <Shell title={session ? t("titleEdit", { name: session.name }) : t("titleAdd")} onClose={onClose} wide>
      <SessionFields value={draft} onChange={setDraft} dayLocked={session !== null} />
      {session ? <p className="text-caption text-ink-3">{t("dayHint")}</p> : null}
      {session?.guestsLocked ? (
        <label className="block space-y-1">
          <span className="text-warning">{t("reasonLocked")}</span>
          <Input value={reason} maxLength={300} onChange={(change) => setReason(change.target.value)} />
        </label>
      ) : null}
      <Actions onClose={onClose} busy={busy} label={t("save")} onSave={save} />
    </Shell>
  );
}

export function MoveDialog({ event, session, onClose, onDone }: { event: CateringEvent; session: CateringSession; onClose: () => void; onDone: Done }) {
  const t = useTranslations("catering.c1.dialogs.move");
  const [serveDate, setServeDate] = useState(session.serveDate);
  const [serveAt, setServeAt] = useState(session.serveAt);
  const [reason, setReason] = useState("");
  const { busy, send } = useSend(onDone, t("failed"));
  return (
    <Shell title={t("title", { name: session.name })} onClose={onClose}>
      <p className="text-ink-3">{t("explain")}</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="text-ink-3">{t("day")}</span>
          <DateField value={serveDate} onChange={setServeDate} />
        </label>
        <label className="space-y-1">
          <span className="text-ink-3">{t("serveAt")}</span>
          <Input type="time" value={serveAt} onChange={(change) => setServeAt(change.target.value)} />
        </label>
      </div>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("reason")}</span>
        <Input value={reason} maxLength={300} onChange={(change) => setReason(change.target.value)} />
      </label>
      <Actions onClose={onClose} busy={busy} label={t("save")} onSave={() => void send(() => cPost<CateringEvent>(`/sessions/${session.id}/move`, { version: event.version, serveDate, serveAt, reason: reason.trim() || null }), t("saved"))} />
    </Shell>
  );
}

export function ServedDialog({ event, session, onClose, onDone }: { event: CateringEvent; session: CateringSession; onClose: () => void; onDone: Done }) {
  const t = useTranslations("catering.c1.dialogs.served");
  const [guests, setGuests] = useState(String(session.guests));
  const [note, setNote] = useState("");
  const { busy, send } = useSend(onDone, t("failed"));
  return (
    <Shell title={t("title", { name: session.name })} onClose={onClose}>
      <p className="text-ink-3">{t("explain", { guests: session.guests })}</p>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("guestsServed")}</span>
        <Input inputMode="numeric" value={guests} onChange={(change) => setGuests(change.target.value.replace(/\D/g, ""))} />
      </label>
      <label className="block space-y-1">
        <span className="text-ink-3">{t("note")}</span>
        <Input value={note} maxLength={1000} onChange={(change) => setNote(change.target.value)} />
      </label>
      <Actions onClose={onClose} busy={busy || guests === ""} label={t("save")} onSave={() => void send(() => cPost<CateringEvent>(`/sessions/${session.id}/served`, { version: event.version, guestsServed: Number(guests), note: note.trim() || null }), t("saved"))} />
    </Shell>
  );
}
