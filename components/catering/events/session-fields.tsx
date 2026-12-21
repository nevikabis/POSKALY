"use client";

import { useTranslations } from "next-intl";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";

/**
 * BT C1 Catering (D-805): a session's fields as a form holds them (the name, day, serving and end time, venue and address,
 * guests expected and guaranteed, a note), shared by the new event and the add or change session dialogs.
 */

export interface SessionDraft {
  name: string;
  serveDate: string;
  serveAt: string;
  endsAt: string;
  venue: string;
  address: string;
  guestsExpected: string;
  guestsGuaranteed: string;
  note: string;
}

export const blankSession = (name: string, serveDate: string): SessionDraft => ({ name, serveDate, serveAt: "19:00", endsAt: "", venue: "", address: "", guestsExpected: "", guestsGuaranteed: "", note: "" });

const count = (value: string): number => Number(value.replace(/\D/g, "") || 0);

/** The body the API takes for a session. */
export function sessionBody(draft: SessionDraft) {
  return {
    name: draft.name.trim(),
    serveDate: draft.serveDate,
    serveAt: draft.serveAt,
    endsAt: draft.endsAt || null,
    venue: draft.venue.trim() || null,
    address: draft.address.trim() || null,
    guestsExpected: count(draft.guestsExpected),
    guestsGuaranteed: draft.guestsGuaranteed.trim() === "" ? null : count(draft.guestsGuaranteed),
    note: draft.note.trim() || null,
  };
}

export function SessionFields({ value, onChange, dayLocked }: { value: SessionDraft; onChange: (next: SessionDraft) => void; dayLocked?: boolean }) {
  const t = useTranslations("catering.c1.session");
  const set = (patch: Partial<SessionDraft>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <label className="space-y-1">
        <span className="text-ink-3">{t("name")}</span>
        <Input value={value.name} maxLength={80} placeholder={t("namePlaceholder")} onChange={(event) => set({ name: event.target.value })} />
      </label>
      <label className="space-y-1">
        <span className="text-ink-3">{t("day")}</span>
        <DateField disabled={dayLocked} value={value.serveDate} onChange={(day) => set({ serveDate: day })} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="text-ink-3">{t("serveAt")}</span>
          <Input type="time" value={value.serveAt} onChange={(event) => set({ serveAt: event.target.value })} />
        </label>
        <label className="space-y-1">
          <span className="text-ink-3">{t("endsAt")}</span>
          <Input type="time" value={value.endsAt} onChange={(event) => set({ endsAt: event.target.value })} />
        </label>
      </div>
      <label className="space-y-1">
        <span className="text-ink-3">{t("venue")}</span>
        <Input value={value.venue} maxLength={160} onChange={(event) => set({ venue: event.target.value })} />
      </label>
      <label className="space-y-1 sm:col-span-2">
        <span className="text-ink-3">{t("address")}</span>
        <Input value={value.address} maxLength={500} onChange={(event) => set({ address: event.target.value })} />
      </label>
      <label className="space-y-1">
        <span className="text-ink-3">{t("guestsExpected")}</span>
        <Input inputMode="numeric" value={value.guestsExpected} onChange={(event) => set({ guestsExpected: event.target.value.replace(/\D/g, "") })} />
      </label>
      <label className="space-y-1">
        <span className="text-ink-3">{t("guestsGuaranteed")}</span>
        <Input inputMode="numeric" value={value.guestsGuaranteed} placeholder={t("notYet")} onChange={(event) => set({ guestsGuaranteed: event.target.value.replace(/\D/g, "") })} />
      </label>
      <label className="space-y-1">
        <span className="text-ink-3">{t("note")}</span>
        <Input value={value.note} maxLength={1000} onChange={(event) => set({ note: event.target.value })} />
      </label>
    </div>
  );
}
