"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { PagePrimary } from "@/components/common/section-page";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordLead, RecordList, RecordLoading, RecordRows } from "@/components/common/record-list";
import { Users } from "@/components/icons/i/users";
import { PersonAvatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, hPut, ID_KINDS, num, type Guest, type GuestDetail } from "@/lib/hotel/hotel-api";
import { existingGuestOf, fieldProblemsOf, type DuplicateGroup } from "@/lib/hotel/hotel-booking-api";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import { paperKindOfId } from "@/lib/hotel/guest-papers-api";
import { GuestPapers } from "./papers/guest-papers";
import { useWaitingPapers } from "./papers/use-waiting-papers";
import { WaitingPapersRow } from "./papers/waiting-papers";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * BT H1 Hotel (D-781): the guest register: find a guest by name, phone or email (or document number with hotel.guest_ids),
 * register or change one (identity document, nationality, photo, VIP), and read their stays. Without hotel.guest_ids the
 * document number shows masked and its fields are not offered.
 *
 * HC lane C (D-812, HC-07, Q8): one guest per document (kind, issuing country, the number written plainly): an NID, birth
 * certificate or driving licence takes the shop's country when none is written, a passport must say its country; a document
 * registered already answers with that guest, offered to open instead. The old duplicates (registered before) are listed to
 * merge: the guest kept takes the others' stays and missing details (hotel.guest_ids).
 */

interface Draft {
  fullName: string;
  phone: string;
  email: string;
  gender: string;
  dateOfBirth: string;
  nationality: string;
  idKind: string;
  idNumber: string;
  idCountry: string;
  idExpiry: string;
  photoUrl: string;
  idImageUrl: string;
  address: string;
  company: string;
  vip: boolean;
  vipNote: string;
  note: string;
}

const EMPTY: Draft = { fullName: "", phone: "", email: "", gender: "", dateOfBirth: "", nationality: "BD", idKind: "", idNumber: "", idCountry: "", idExpiry: "", photoUrl: "", idImageUrl: "", address: "", company: "", vip: false, vipNote: "", note: "" };

const draftOf = (guest: Guest): Draft => ({
  fullName: guest.fullName,
  phone: guest.phone ?? "",
  email: guest.email ?? "",
  gender: guest.gender ?? "",
  dateOfBirth: guest.dateOfBirth ?? "",
  nationality: guest.nationality ?? "",
  idKind: guest.idKind ?? "",
  idNumber: guest.idNumber ?? "",
  idCountry: guest.idCountry ?? "",
  idExpiry: guest.idExpiry ?? "",
  photoUrl: guest.photoUrl ?? "",
  idImageUrl: guest.idImageUrl ?? "",
  address: guest.address ?? "",
  company: guest.company ?? "",
  vip: guest.vip,
  vipNote: guest.vipNote ?? "",
  note: guest.note ?? "",
});

const orNull = (value: string) => (value.trim() ? value.trim() : null);

export function GuestsSection({ can, onOpen }: { can: HotelCan; onOpen: (id: string) => void }) {
  const t = useTranslations("hotel.guests");
  const tg = useTranslations("hotel.guestDocuments");
  const money = useCurrencyFormatter();
  const [q, setQ] = useState("");
  const [vipOnly, setVipOnly] = useState(false);
  const [guests, setGuests] = useState<Guest[] | null>(null);
  const [detail, setDetail] = useState<GuestDetail | null>(null);
  const [draft, setDraft] = useState<{ id: string | null; values: Draft } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [existing, setExisting] = useState<{ id: string; name: string } | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[] | null>(null);
  const [merging, setMerging] = useState(false);
  const mayWrite = can.reserve || can.setup;
  // D-871 (POS-167, hotel port T4): a new guest's papers wait here and go after Save; the guest saved is kept when some do not.
  const tp = useTranslations("hotelPapers");
  const waiting = useWaitingPapers(paperKindOfId(draft?.values.idKind));
  const mayAddPapers = can.reserve || can.setup || can.frontDesk;
  const seesPapers = can.guestIds || mayAddPapers;

  const loadDuplicates = async () => {
    try {
      setDuplicates((await hGet<{ groups: DuplicateGroup[] }>("/guest-duplicates")).groups);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  // Q8: the guest kept takes each other guest of the group, one merge at a time (the server archives each merged one).
  const mergeInto = async (group: DuplicateGroup, keepId: string) => {
    setMerging(true);
    try {
      let kept: GuestDetail | null = null;
      for (const guest of group.guests.filter((entry) => entry.id !== keepId)) kept = await hPost<GuestDetail>(`/guests/${keepId}/merge`, { mergeId: guest.id });
      if (kept) setDetail(kept);
      toast.success(tg("merged"));
      await loadDuplicates();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tg("mergeFailed")));
    } finally {
      setMerging(false);
    }
  };

  const load = useCallback(async () => {
    try {
      setGuests((await hGet<{ guests: Guest[] }>("/guests", { q: q.trim() || undefined, vip: vipOnly ? "true" : undefined })).guests);
    } catch (error) {
      setGuests([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [q, vipOnly, t]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load]);

  const open = async (id: string) => {
    try {
      setDetail(await hGet<GuestDetail>(`/guests/${id}`));
      setDraft(null);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const save = async () => {
    if (!draft) return;
    const values = draft.values;
    const body = {
      fullName: values.fullName.trim(),
      phone: orNull(values.phone),
      email: orNull(values.email),
      gender: values.gender || null,
      dateOfBirth: values.dateOfBirth || null,
      nationality: orNull(values.nationality)?.toUpperCase() ?? null,
      ...(can.guestIds ? { idKind: values.idKind || null, idNumber: orNull(values.idNumber), idCountry: orNull(values.idCountry)?.toUpperCase() ?? null, idExpiry: values.idExpiry || null, idImageUrl: orNull(values.idImageUrl) } : {}),
      photoUrl: orNull(values.photoUrl),
      address: orNull(values.address),
      company: orNull(values.company),
      vip: values.vip,
      vipNote: orNull(values.vipNote),
      note: orNull(values.note),
    };
    setErrors({});
    setExisting(null);
    try {
      const saved = draft.id ? await hPut<GuestDetail>(`/guests/${draft.id}`, body) : await hPost<GuestDetail>("/guests", body);
      const left = waiting.papers.length ? await waiting.deliver(saved.guest.id) : 0;
      if (left > 0) {
        // The guest is saved: the form stays open on them (Save again is a change, never a second guest) and says what did not go.
        setDraft({ id: saved.guest.id, values });
        setErrors({ form: tp("held.dialog", { count: left }) });
        await load();
        return;
      }
      setDetail(saved);
      setDraft(null);
      toast.success(t("saved"));
      await load();
    } catch (error) {
      // HC-07: the document is another guest's: offer to open them instead.
      const other = existingGuestOf(error);
      if (other) {
        setExisting(other);
        setErrors({ idNumber: tg("taken", { name: other.name }) });
        return;
      }
      setErrors(fieldProblemsOf(error));
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const field = (key: keyof Draft, label: string, props: { type?: "date"; className?: string } = {}) => {
    if (!draft) return null;
    const id = `hotel-guest-${key}`;
    const set = (value: string) => setDraft({ ...draft, values: { ...draft.values, [key]: value } });
    return (
      <FormField id={id} label={label} error={errors[key]} className={props.className}>
        {props.type === "date" ? (
          <DateField id={id} clearable yearPicker startMonth={new Date(1900, 0)} invalid={Boolean(errors[key])} value={String(draft.values[key])} onChange={set} />
        ) : (
          <Input id={id} aria-invalid={Boolean(errors[key])} value={String(draft.values[key])} onChange={(event) => set(event.target.value)} />
        )}
      </FormField>
    );
  };
  const filtered = Boolean(q.trim() || vipOnly);
  const clear = () => {
    setQ("");
    setVipOnly(false);
  };
  const closeForm = () => {
    setDraft(null);
    setErrors({});
    setExisting(null);
    waiting.clear();
  };

  return (
    <div className="space-y-4" data-testid="hotel-guests">
      <PagePrimary>{mayWrite ? <Button onClick={() => { setDetail(null); setErrors({}); setExisting(null); setDraft({ id: null, values: { ...EMPTY } }); }}>{t("add")}</Button> : null}</PagePrimary>
      <FiltersBar
        onClear={filtered ? clear : undefined}
        end={
          <>
            {mayWrite && can.guestIds ? <Button variant="ghost" onClick={() => (duplicates ? setDuplicates(null) : void loadDuplicates())}>{duplicates ? tg("hideDuplicates") : tg("showDuplicates")}</Button> : null}
          </>
        }
      >
        <SearchField label={t("search")} value={q} onChange={setQ} />
        <label className="flex items-center gap-2 text-small text-ink-2">
          <Checkbox checked={vipOnly} onCheckedChange={setVipOnly} />
          {t("vipOnly")}
        </label>
      </FiltersBar>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <section className="min-w-0">
          {guests && guests.length === 0 ? (
            filtered ? (
              <EmptyState kind="filtered" icon={<Users />} title={t("noMatch")} />
            ) : (
              <EmptyState kind="empty" icon={<Users />} title={t("empty")} description={t("emptyText")} />
            )
          ) : (
            <RecordList columns={[{ key: "guest", head: t("heads.guest"), width: "minmax(0,1fr)" }]} aria-busy={!guests}>
              {guests ? (
                <RecordRows>
                  {guests.map((guest) => (
                    <li key={guest.id}>
                      <button type="button" className={cn(RECORD_ROW, "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", detail?.guest.id === guest.id && "bg-action-soft")} onClick={() => void open(guest.id)}>
                        <RecordLead mark={<PersonAvatar name={guest.fullName} />}>
                          <span className="block truncate text-body font-semibold text-ink">{guest.fullName} {guest.vip ? <Badge variant="violet">{t("vip")}</Badge> : null}</span>
                          <span className="block truncate text-caption font-normal text-ink-3">{[guest.phone, guest.idKind ? `${t(`idKinds.${guest.idKind}`)} ${guest.idNumber ?? ""}` : null, guest.nationality].filter(Boolean).join(" · ")}</span>
                        </RecordLead>
                      </button>
                    </li>
                  ))}
                </RecordRows>
              ) : <RecordLoading rows={8} face />}
            </RecordList>
          )}
        </section>
        <section className="min-w-0 space-y-4">
          {detail ? (
            <div className="space-y-3" data-testid="hotel-guest-detail">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-title-3 font-semibold text-ink">{detail.guest.fullName} {detail.guest.vip ? <Badge variant="violet">{t("vip")}</Badge> : null}</h2>
                {mayWrite ? <Button variant="secondary" onClick={() => setDraft({ id: detail.guest.id, values: draftOf(detail.guest) })}>{t("edit")}</Button> : null}
              </div>
              <p className="text-small text-ink-2">
                {[detail.guest.phone, detail.guest.email, detail.guest.nationality, detail.guest.idKind ? `${t(`idKinds.${detail.guest.idKind}`)} ${detail.guest.idNumber ?? ""}` : null, detail.guest.company].filter(Boolean).join(" · ")}
              </p>
              {detail.guest.vipNote ? <p className="text-small">{detail.guest.vipNote}</p> : null}
              {seesPapers ? <GuestPapers guestId={detail.guest.id} newKind={paperKindOfId(detail.guest.idKind)} optional={false} heading /> : null}
              <p className="text-small text-ink-2">{t("summary", { stays: detail.summary.stays, nights: detail.summary.nights, total: money(num(detail.summary.roomTotal)) })}</p>
              {detail.stays.length === 0 ? (
                <EmptyState kind="empty" variant="inline" title={t("noStays")} />
              ) : (
                <RecordList columns={[{ key: "stay", head: t("heads.stay"), width: "minmax(0,1fr)" }]}>
                  <RecordRows>
                    {detail.stays.map((stay) => (
                      <li key={stay.reservationId}>
                        <button type="button" className={cn(RECORD_ROW, "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")} onClick={() => onOpen(stay.reservationId)}>
                          <RecordLead>
                            <span className="block truncate"><span className="font-semibold text-ink">{stay.number}</span> · {stay.arrival} → {stay.departure}</span>
                            <span className="block truncate text-caption font-normal text-ink-3">{t(`roles.${stay.role}`)} · {t(`statuses.${stay.status}`)}</span>
                          </RecordLead>
                          <span className="font-semibold tabular-nums text-ink">{money(num(stay.roomTotal))}</span>
                        </button>
                      </li>
                    ))}
                  </RecordRows>
                </RecordList>
              )}
            </div>
          ) : (
            <EmptyState kind="empty" variant="inline" title={t("pickGuest")} />
          )}
        </section>
      </div>
      {duplicates ? (
        <FormDialog size="lg" title={tg("duplicatesTitle", { count: duplicates.length })} onClose={() => setDuplicates(null)} testId="hotel-guest-duplicates" foot={<Button variant="secondary" onClick={() => setDuplicates(null)}>{tg("hideDuplicates")}</Button>}>
          {duplicates.length === 0 ? <EmptyState kind="empty" variant="inline" title={tg("noDuplicates")} /> : null}
          {duplicates.map((group) => (
            <FormSection key={group.key} title={`${t(`idKinds.${group.idKind}`)} · ${group.key.split(":").slice(1).join(" ")}`}>
              {group.guests.map((guest) => (
                <div key={guest.id} className="flex flex-wrap items-center justify-between gap-2">
                  <button type="button" className="text-start hover:underline" onClick={() => void open(guest.id)}>
                    {guest.fullName}
                    <span className="text-ink-3"> · {[guest.phone, tg("stays", { count: guest.stays }), guest.createdAt.slice(0, 10)].filter(Boolean).join(" · ")}</span>
                  </button>
                  <Button variant="secondary" disabled={merging} onClick={() => void mergeInto(group, guest.id)}>{tg("keepThis")}</Button>
                </div>
              ))}
            </FormSection>
          ))}
        </FormDialog>
      ) : null}
      {draft ? (
        <FormDialog
          size="lg"
          title={draft.id ? t("edit") : t("add")}
          onClose={closeForm}
          testId="hotel-guest-form"
          foot={
            <>
              <Button variant="secondary" onClick={closeForm}>{t("cancel")}</Button>
              <Button disabled={!draft.values.fullName.trim()} onClick={() => void save()}>{t("save")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              {field("fullName", t("fullName"), { className: "sm:col-span-2" })}
              {field("phone", t("phone"))}
              {field("email", t("email"))}
              <FormField id="hotel-guest-gender" label={t("gender")}>
                <NativeSelect id="hotel-guest-gender" value={draft.values.gender} onChange={(event) => setDraft({ ...draft, values: { ...draft.values, gender: event.target.value } })}>
                  <option value="">—</option>
                  {(["male", "female", "other"] as const).map((value) => <option key={value} value={value}>{t(`genders.${value}`)}</option>)}
                </NativeSelect>
              </FormField>
              {field("dateOfBirth", t("dateOfBirth"), { type: "date" })}
              {field("nationality", t("nationality"))}
              {field("company", t("company"))}
              {can.guestIds ? (
                <>
                  <FormField id="hotel-guest-idKind" label={t("idKind")}>
                    <NativeSelect id="hotel-guest-idKind" value={draft.values.idKind} onChange={(event) => setDraft({ ...draft, values: { ...draft.values, idKind: event.target.value } })}>
                      <option value="">—</option>
                      {ID_KINDS.map((value) => <option key={value} value={value}>{t(`idKinds.${value}`)}</option>)}
                    </NativeSelect>
                  </FormField>
                  {field("idNumber", t("idNumber"))}
                  {field("idCountry", draft.values.idKind === "passport" ? tg("countryPassport") : draft.values.idKind === "nid" || draft.values.idKind === "birth_certificate" || draft.values.idKind === "driving_licence" ? tg("countryShop") : t("idCountry"))}
                  {existing ? (
                    <div className="flex flex-wrap items-center gap-2 text-small sm:col-span-2" data-testid="hotel-guest-existing">
                      <span>{tg("takenHint", { name: existing.name })}</span>
                      <Button variant="secondary" onClick={() => void open(existing.id)}>{tg("openExisting", { name: existing.name })}</Button>
                    </div>
                  ) : null}
                  {field("idExpiry", t("idExpiry"), { type: "date" })}
                  {field("idImageUrl", t("idImageUrl"), { className: "sm:col-span-2" })}
                </>
              ) : (
                <p className="text-small text-ink-3 sm:col-span-2">{t("idHidden")}</p>
              )}
              {field("photoUrl", t("photoUrl"), { className: "sm:col-span-2" })}
              {field("address", t("address"), { className: "sm:col-span-2" })}
            </div>
            {draft.id && seesPapers ? <GuestPapers guestId={draft.id} newKind={paperKindOfId(draft.values.idKind)} /> : null}
            {!draft.id || waiting.papers.length ? <WaitingPapersRow waiting={waiting} mayAdd={!draft.id && mayAddPapers} sentWith="guest" /> : null}
            {errors.form ? <p className="text-small text-status-danger-ink" role="alert">{errors.form}</p> : null}
          </FormSection>
          <FormSection>
            <label className="flex items-center gap-2 text-small">
              <Checkbox checked={draft.values.vip} onCheckedChange={(checked) => setDraft({ ...draft, values: { ...draft.values, vip: checked } })} />
              {t("vip")}
            </label>
            {draft.values.vip ? field("vipNote", t("vipNote")) : null}
            <Textarea aria-label={t("note")} placeholder={t("note")} value={draft.values.note} onChange={(event) => setDraft({ ...draft, values: { ...draft.values, note: event.target.value } })} />
          </FormSection>
        </FormDialog>
      ) : null}
    </div>
  );
}
