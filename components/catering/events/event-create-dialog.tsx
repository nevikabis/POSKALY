"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { addDays, cPost, EVENT_TYPES, requestKey, todayDay, type CateringEvent, type EventType } from "@/lib/catering/catering-api";
import { SessionFields, blankSession, sessionBody, type SessionDraft } from "./session-fields";

/**
 * BT C1 Catering (D-805): a new booking: the customer, the branch that cooks and serves it, the kind of event, a title for
 * the calendar, the contact, and its sessions (a wedding: holud, wedding, reception), each with its day, time, venue and
 * guests. It starts as an inquiry; its menus and quotation come on its page. One request key per dialog: a double click
 * makes one event.
 *
 * D-817 (the 7 Dec QA walk, C9): a customer the search does not find is added here from a name and a phone (the counter's
 * own `POST /api/v1/customers/counter`, as the delivery dialog does: found again by the phone when they exist).
 */
export function EventCreateDialog({ branches, branchId, onClose, onCreated }: { branches: Array<{ id: string; name: string }>; branchId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const t = useTranslations("catering.c1.create");
  const tType = useTranslations("catering.c1.types");
  const [key] = useState(() => requestKey("ctr"));
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [locationId, setLocationId] = useState(branchId || branches[0]?.id || "");
  const [eventType, setEventType] = useState<EventType>("wedding");
  const [title, setTitle] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [note, setNote] = useState("");
  const [sessions, setSessions] = useState<SessionDraft[]>([blankSession(t("firstSession"), addDays(todayDay(), 30))]);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [addKey, setAddKey] = useState(() => requestKey("ctrcust"));

  const addCustomer = async () => {
    const name = newName.trim();
    const phone = newPhone.trim();
    if (!name || !phone) {
      toast.error(t("newCustomerNeeds"));
      return;
    }
    setBusy(true);
    try {
      const answer = await native(api.POST("/api/v1/customers/counter", { body: { name, phone, clientRequestId: addKey } }));
      const made = answer.customer as { id: string; name?: string | null; phone?: string | null };
      setCustomer({ id: made.id, name: made.name ?? name, phone: made.phone ?? phone });
      if (!contactPhone) setContactPhone(phone);
      if (!contactName) setContactName(name);
      setAdding(false);
      setNewName("");
      setNewPhone("");
      setAddKey(requestKey("ctrcust"));
      toast.success(t("newCustomerAdded", { name }));
    } catch (error) {
      toast.error(describeApiError(error, t("newCustomerFailed")));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!customer) {
      toast.error(t("chooseCustomer"));
      return;
    }
    setBusy(true);
    try {
      const made = await cPost<CateringEvent>("/events", {
        customerId: customer.id,
        locationId,
        eventType,
        title: title.trim() || null,
        contactName: contactName.trim() || null,
        contactPhone: contactPhone.trim() || null,
        note: note.trim() || null,
        clientRequestId: key,
        sessions: sessions.map(sessionBody),
      });
      toast.success(t("created", { number: made.number }));
      onCreated(made.id);
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">
          <div className="space-y-1">
            <span className="text-ink-3">{t("customer")}</span>
            <CustomerPicker value={customer} onChange={(picked) => { setCustomer(picked); if (picked && !contactPhone) setContactPhone(picked.phone ?? ""); }} />
            {adding ? (
              <div className="flex flex-wrap items-end gap-2 rounded-control border border-border p-2" data-testid="catering-new-customer">
                <label className="space-y-1">
                  <span className="text-ink-3">{t("newCustomerName")}</span>
                  <Input value={newName} maxLength={160} onChange={(event) => setNewName(event.target.value)} />
                </label>
                <label className="space-y-1">
                  <span className="text-ink-3">{t("newCustomerPhone")}</span>
                  <Input value={newPhone} maxLength={40} inputMode="tel" onChange={(event) => setNewPhone(event.target.value)} />
                </label>
                <Button size="sm" disabled={busy} onClick={() => void addCustomer()}>{t("newCustomerSave")}</Button>
                <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>{t("cancel")}</Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>{t("newCustomer")}</Button>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {branches.length > 1 ? (
              <label className="space-y-1">
                <span className="text-ink-3">{t("branch")}</span>
                <NativeSelect value={locationId} onChange={(event) => setLocationId(event.target.value)}>
                  {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </NativeSelect>
              </label>
            ) : null}
            <label className="space-y-1">
              <span className="text-ink-3">{t("kind")}</span>
              <NativeSelect value={eventType} onChange={(event) => setEventType(event.target.value as EventType)}>
                {EVENT_TYPES.map((value) => <option key={value} value={value}>{tType(value)}</option>)}
              </NativeSelect>
            </label>
            <label className="space-y-1">
              <span className="text-ink-3">{t("eventTitle")}</span>
              <Input value={title} maxLength={160} placeholder={t("eventTitleHint")} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="text-ink-3">{t("contactName")}</span>
              <Input value={contactName} maxLength={160} onChange={(event) => setContactName(event.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="text-ink-3">{t("contactPhone")}</span>
              <Input value={contactPhone} maxLength={40} inputMode="tel" onChange={(event) => setContactPhone(event.target.value)} />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-ink-3">{t("note")}</span>
            <Input value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} />
          </label>
          <fieldset className="space-y-3">
            <legend className="font-semibold">{t("sessions")}</legend>
            {sessions.map((session, index) => (
              <div key={index} className="space-y-2 rounded-control border border-border p-3">
                <SessionFields value={session} onChange={(next) => setSessions(sessions.map((entry, at) => (at === index ? next : entry)))} />
                {sessions.length > 1 ? (
                  <Button size="sm" variant="ghost" onClick={() => setSessions(sessions.filter((_, at) => at !== index))}>{t("removeSession")}</Button>
                ) : null}
              </div>
            ))}
            {sessions.length < 20 ? (
              <Button size="sm" variant="outline" onClick={() => setSessions([...sessions, blankSession("", sessions[sessions.length - 1]?.serveDate ?? addDays(todayDay(), 30))])}>
                {t("addSession")}
              </Button>
            ) : null}
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>{t("cancel")}</Button>
            <Button onClick={() => void save()} disabled={busy}>{t("save")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
