"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateField } from "@/components/ui/date-field";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { PagePrimary } from "@/components/common/section-page";
import { Users } from "@/components/icons/i/users";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { gymGet, gymPost, gymPut, type Group, type Member, type Transfer } from "@/lib/gym/gym-api";
import Link from "@/components/language/link";
import { tillLinkFor } from "@/lib/pos/till-handoff-link";
import type { GymCan } from "./gym-page";
import { MemberCardPanel } from "./member-card-panel";
import { TableFrame } from "@/components/common/table-frame";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * BT G Gym & Club (D-779, 09 rows 1 to 3): members: the list (name, phone, member no.), making a customer a member, and a
 * member's card: the record (photo, type, blood group, occupation, emergency contact, nominee), papers, the shared
 * memberships they pay for or belong to (add or take off a member) and a membership's transfer to another customer.
 */

export const MEMBER_TYPES = ["regular", "student", "corporate", "vip", "trial", "senior", "staff", "honorary", "other"] as const;
const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
const PAPER_KINDS = ["nid", "passport", "birth_certificate", "photo", "medical", "form", "student_id", "employer_letter", "other"] as const;
const RELATIONS = ["spouse", "partner", "child", "parent", "sibling", "employee", "other"] as const;
// Gym & Club fixes (C12).
export const GENDERS = ["female", "male", "other", "not_said"] as const;

type Trainer = { id: string; name: string };

/** Gym & Club fixes (C16): the staff a trainer is picked from (gym.trainers.list). */
function useTrainers(): Trainer[] {
  const [trainers, setTrainers] = useState<Trainer[]>([]);
  useEffect(() => {
    let live = true;
    void gymGet<{ trainers: Trainer[] }>("/trainers")
      .then((answer) => live && setTrainers(answer.trainers))
      .catch(() => live && setTrainers([]));
    return () => {
      live = false;
    };
  }, []);
  return trainers;
}

interface Holding {
  id: string;
  kind: "membership" | "package";
  planName: string;
  endsOn: string | null;
  status: string;
}

export function MembersSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.members");
  const [word, setWord] = useState("");
  const [status, setStatus] = useState<"active" | "suspended" | "left" | "all">("active");
  const [gender, setGender] = useState("");
  const [trainerId, setTrainerId] = useState("");
  const trainers = useTrainers();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [adding, setAdding] = useState<{ customer: PickedCustomer | null; memberType: string; memberNo: string; gender: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const filtered = Boolean(word.trim() || status !== "active" || gender || trainerId);
  const clear = () => {
    setWord("");
    setStatus("active");
    setGender("");
    setTrainerId("");
  };

  const load = useCallback(async () => {
    try {
      setMembers((await gymGet<{ members: Member[] }>("/members", { q: word.trim(), status, ...(gender ? { gender } : {}), ...(trainerId ? { trainerUserId: trainerId } : {}) })).members);
    } catch (error) {
      setMembers([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [word, status, gender, trainerId, t]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 200);
    return () => clearTimeout(timer);
  }, [load]);

  // Gym & Club fixes (B10): `/gym/members?customer=<id>` (the till's "Add the other members") opens that customer's member card.
  useEffect(() => {
    const customerId = new URLSearchParams(window.location.search).get("customer");
    if (!customerId || !/^[0-9a-f]{24}$/i.test(customerId)) return;
    void gymGet<{ member: Member | null }>(`/customers/${customerId}/member`)
      .then((answer) => {
        if (answer.member) setOpenId(answer.member.id);
      })
      .catch(() => undefined);
  }, []);

  const create = async () => {
    if (!adding?.customer) return;
    try {
      const member = await gymPost<Member>("/members", { customerId: adding.customer.id, memberType: adding.memberType, memberNo: adding.memberNo.trim() || null, gender: adding.gender || null });
      setAdding(null);
      setOpenId(member.id);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  return (
    <section className="space-y-3" data-testid="gym-members">
      <PagePrimary>{can.members ? <Button onClick={() => setAdding({ customer: null, memberType: "regular", memberNo: "", gender: "" })}>{t("add")}</Button> : null}</PagePrimary>
      <FiltersBar onClear={filtered ? clear : undefined}>
        <SearchField label={t("search")} value={word} onChange={setWord} />
        <NativeSelect aria-label={t("status")} value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
          {(["active", "suspended", "left", "all"] as const).map((value) => <option key={value} value={value}>{t(`statuses.${value}`)}</option>)}
        </NativeSelect>
        <NativeSelect aria-label={t("gender")} value={gender} onChange={(event) => setGender(event.target.value)}>
          <option value="">{t("anyGender")}</option>
          {GENDERS.map((value) => <option key={value} value={value}>{t(`genders.${value}`)}</option>)}
        </NativeSelect>
        {trainers.length > 0 ? (
          <NativeSelect aria-label={t("trainer")} value={trainerId} onChange={(event) => setTrainerId(event.target.value)}>
            <option value="">{t("anyTrainer")}</option>
            {trainers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </NativeSelect>
        ) : null}
      </FiltersBar>
      {adding ? (
        <div className="flex flex-wrap items-end gap-2 rounded-card border border-border p-3 bg-card shadow-card">
          <div className="min-w-[240px]"><CustomerPicker value={adding.customer} onChange={(customer) => setAdding({ ...adding, customer })} /></div>
          <NativeSelect aria-label={t("type")} value={adding.memberType} onChange={(event) => setAdding({ ...adding, memberType: event.target.value })}>
            {MEMBER_TYPES.map((value) => <option key={value} value={value}>{t(`types.${value}`)}</option>)}
          </NativeSelect>
          <Input className="w-36" aria-label={t("memberNo")} placeholder={t("memberNoAuto")} value={adding.memberNo} onChange={(event) => setAdding({ ...adding, memberNo: event.target.value })} />
          <NativeSelect aria-label={t("gender")} value={adding.gender} onChange={(event) => setAdding({ ...adding, gender: event.target.value })}>
            <option value="">{t("gender")}</option>
            {GENDERS.map((value) => <option key={value} value={value}>{t(`genders.${value}`)}</option>)}
          </NativeSelect>
          <Button disabled={!adding.customer} onClick={() => void create()}>{t("save")}</Button>
          <Button variant="ghost" onClick={() => setAdding(null)}>{t("cancel")}</Button>
        </div>
      ) : null}
      {members && members.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<Users />} title={t("noMatch")} />
        ) : (
          <EmptyState kind="empty" icon={<Users />} title={t("empty")} description={t("emptyText")} />
        )
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{t("memberNo")}</TableHead>
              <TableHead>{t("name")}</TableHead>
              <TableHead>{t("phone")}</TableHead>
              <TableHead>{t("type")}</TableHead>
              <TableHead>{t("trainer")}</TableHead>
              <TableHead>{t("joined")}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(members ?? []).map((row) => (
              <TableRow key={row.id}>
                <TableCell className="font-medium">{row.memberNo}</TableCell>
                <TableCell>{row.customer.name}</TableCell>
                <TableCell>{row.customer.phone ?? "—"}</TableCell>
                <TableCell>{t(`types.${row.memberType}`)} {row.status !== "active" ? <Badge variant="warning">{t(`statuses.${row.status}`)}</Badge> : null}</TableCell>
                <TableCell>{row.trainer?.name ?? "—"}</TableCell>
                <TableCell>{row.joinedOn}</TableCell>
                <TableCell className="text-end"><Button size="sm" variant="secondary" onClick={() => setOpenId(openId === row.id ? null : row.id)}>{openId === row.id ? t("close") : t("open")}</Button></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
      {openId ? <MemberCard id={openId} can={can} onChanged={load} /> : null}
    </section>
  );
}

function MemberCard({ id, can, onChanged }: { id: string; can: GymCan; onChanged: () => Promise<void> }) {
  const t = useTranslations("gym.members");
  const trainers = useTrainers();
  const [member, setMember] = useState<Member | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [groups, setGroups] = useState<Group[]>([]);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [paper, setPaper] = useState<{ kind: string; title: string; fileUrl: string; expiresOn: string } | null>(null);
  const [adder, setAdder] = useState<{ membershipId: string; customer: PickedCustomer | null; relation: string } | null>(null);
  const [transfer, setTransfer] = useState<{ membershipId: string; customer: PickedCustomer | null; reason: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const read = await gymGet<Member>(`/members/${id}`);
      setMember(read);
      setDraft({
        memberType: read.memberType,
        photoUrl: read.photoUrl ?? "",
        bloodGroup: read.bloodGroup ?? "",
        occupation: read.occupation ?? "",
        birthDate: read.birthDate ?? "",
        gender: read.gender ?? "",
        trainerUserId: read.trainer?.id ?? "",
        emergencyName: read.emergency.name ?? "",
        emergencyPhone: read.emergency.phone ?? "",
        emergencyRelation: read.emergency.relation ?? "",
        nomineeName: read.nominee.name ?? "",
        nomineeRelation: read.nominee.relation ?? "",
        nomineePhone: read.nominee.phone ?? "",
        medicalNote: read.medicalNote ?? "",
      });
      const [groupAnswer, holdingAnswer, transferAnswer] = await Promise.all([
        gymGet<{ groups: Group[] }>(`/customers/${read.customer.id}/groups`),
        apiClient.get<{ holdings: Holding[] }>(`/api/customers/${read.customer.id}/memberships`).catch(() => ({ holdings: [] as Holding[] })),
        gymGet<{ transfers: Transfer[] }>("/transfers", { customerId: read.customer.id }),
      ]);
      setGroups(groupAnswer.groups);
      setHoldings((holdingAnswer.holdings ?? []).filter((row) => row.kind === "membership"));
      setTransfers(transferAnswer.transfers);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [id, t]);
  useEffect(() => void load(), [load]);

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      await load();
      await onChanged();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  if (!member) return null;
  const field = (key: string, label: string, type = "text") => (
    <label className="flex flex-col gap-1 text-small">
      <span className="text-ink-3">{label}</span>
      <Input type={type} disabled={!can.members} value={draft[key] ?? ""} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
    </label>
  );
  const nullable = (key: string) => (draft[key]?.trim() ? draft[key]!.trim() : null);

  return (
    <div className="space-y-4 rounded-card border border-border p-4 bg-card shadow-card" data-testid="gym-member-card">
      <div className="flex flex-wrap items-center gap-3">
        {member.photoUrl ? <img src={member.photoUrl} alt="" className="h-16 w-16 rounded-full object-cover" /> : null}
        <div>
          <p className="text-h4 font-semibold">{member.customer.name} · {member.memberNo}</p>
          <p className="text-small text-ink-3">
            {t("joinedOn", { day: member.joinedOn })}
            {member.gender ? ` · ${t(`genders.${member.gender}`)}` : ""}
            {member.trainer ? ` · ${t("trainerIs", { name: member.trainer.name })}` : ""}
          </p>
        </div>
        {/* Gym & Club fixes (B5): the till opens with this member attached, for a plan or a day pass. */}
        <Button asChild size="sm" variant="secondary">
          <Link href={tillLinkFor({ customerId: member.customer.id })}>{t("sellPlan")}</Link>
        </Button>
        {can.members ? (
          <div className="ms-auto flex gap-1">
            {member.status !== "active" ? <Button size="sm" variant="secondary" onClick={() => void act(() => gymPost(`/members/${id}/status`, { status: "active" }))}>{t("reactivate")}</Button> : null}
            {member.status === "active" ? <Button size="sm" variant="ghost" onClick={() => void act(() => gymPost(`/members/${id}/status`, { status: "suspended" }))}>{t("suspend")}</Button> : null}
            {member.status !== "left" ? <Button size="sm" variant="ghost" onClick={() => void act(() => gymPost(`/members/${id}/status`, { status: "left" }))}>{t("markLeft")}</Button> : null}
          </div>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-small">
          <span className="text-ink-3">{t("type")}</span>
          <NativeSelect disabled={!can.members} value={draft.memberType} onChange={(event) => setDraft({ ...draft, memberType: event.target.value })}>
            {MEMBER_TYPES.map((value) => <option key={value} value={value}>{t(`types.${value}`)}</option>)}
          </NativeSelect>
        </label>
        <label className="flex flex-col gap-1 text-small">
          <span className="text-ink-3">{t("bloodGroup")}</span>
          <NativeSelect disabled={!can.members} value={draft.bloodGroup} onChange={(event) => setDraft({ ...draft, bloodGroup: event.target.value })}>
            <option value="">—</option>
            {BLOOD_GROUPS.map((value) => <option key={value} value={value}>{value}</option>)}
          </NativeSelect>
        </label>
        <label className="flex flex-col gap-1 text-small">
          <span className="text-ink-3">{t("gender")}</span>
          <NativeSelect disabled={!can.members} value={draft.gender} onChange={(event) => setDraft({ ...draft, gender: event.target.value })}>
            <option value="">—</option>
            {GENDERS.map((value) => <option key={value} value={value}>{t(`genders.${value}`)}</option>)}
          </NativeSelect>
        </label>
        <label className="flex flex-col gap-1 text-small">
          <span className="text-ink-3">{t("trainer")}</span>
          <NativeSelect disabled={!can.members} value={draft.trainerUserId} onChange={(event) => setDraft({ ...draft, trainerUserId: event.target.value })}>
            <option value="">{t("noTrainer")}</option>
            {member.trainer && !trainers.some((row) => row.id === member.trainer!.id) ? <option value={member.trainer.id}>{member.trainer.name}</option> : null}
            {trainers.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </NativeSelect>
        </label>
        {field("occupation", t("occupation"))}
        {field("birthDate", t("birthDate"), "date")}
        {field("photoUrl", t("photoUrl"))}
        {field("medicalNote", t("medicalNote"))}
        {field("emergencyName", t("emergencyName"))}
        {field("emergencyPhone", t("emergencyPhone"))}
        {field("emergencyRelation", t("emergencyRelation"))}
        {field("nomineeName", t("nomineeName"))}
        {field("nomineeRelation", t("nomineeRelation"))}
        {field("nomineePhone", t("nomineePhone"))}
      </div>
      {can.members ? (
        <Button
          onClick={() =>
            void act(() =>
              gymPut(`/members/${id}`, {
                memberType: draft.memberType,
                photoUrl: nullable("photoUrl"),
                bloodGroup: nullable("bloodGroup"),
                occupation: nullable("occupation"),
                birthDate: nullable("birthDate"),
                gender: nullable("gender"),
                trainerUserId: nullable("trainerUserId"),
                emergencyName: nullable("emergencyName"),
                emergencyPhone: nullable("emergencyPhone"),
                emergencyRelation: nullable("emergencyRelation"),
                nomineeName: nullable("nomineeName"),
                nomineeRelation: nullable("nomineeRelation"),
                nomineePhone: nullable("nomineePhone"),
                medicalNote: nullable("medicalNote"),
              }),
            )
          }
        >
          {t("save")}
        </Button>
      ) : null}

      {/* BT Wave 2 G2 (D-782): the member card (Lane S's tag), printed and scanned, and the last visits. */}
      <MemberCardPanel customerId={member.customer.id} canIssue={can.members} />

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <h3 className="font-semibold">{t("papers")}</h3>
          {can.members && !paper ? <Button size="sm" variant="secondary" onClick={() => setPaper({ kind: "nid", title: "", fileUrl: "", expiresOn: "" })}>{t("addPaper")}</Button> : null}
        </div>
        {paper ? (
          <div className="flex flex-wrap items-end gap-2">
            <NativeSelect aria-label={t("paperKind")} value={paper.kind} onChange={(event) => setPaper({ ...paper, kind: event.target.value })}>
              {PAPER_KINDS.map((value) => <option key={value} value={value}>{t(`paperKinds.${value}`)}</option>)}
            </NativeSelect>
            <Input className="w-48" aria-label={t("paperTitle")} placeholder={t("paperTitle")} value={paper.title} onChange={(event) => setPaper({ ...paper, title: event.target.value })} />
            <Input className="w-64" aria-label={t("fileUrl")} placeholder={t("fileUrl")} value={paper.fileUrl} onChange={(event) => setPaper({ ...paper, fileUrl: event.target.value })} />
            <DateField className="w-44" placeholder={t("expiresOn")} value={paper.expiresOn} onChange={(value) => setPaper({ ...paper, expiresOn: value })} clearable clearLabel={t("expiresOn")} />
            <Button size="sm" disabled={!paper.title.trim()} onClick={() => void act(async () => { await gymPost(`/members/${id}/papers`, { kind: paper.kind, title: paper.title, fileUrl: paper.fileUrl.trim() || null, expiresOn: paper.expiresOn || null }); setPaper(null); })}>{t("save")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setPaper(null)}>{t("cancel")}</Button>
          </div>
        ) : null}
        <ul className="space-y-1 text-small">
          {(member.papers ?? []).filter((row) => row.status === "active").map((row) => (
            <li key={row.id} className="flex items-center gap-2">
              <span>{t(`paperKinds.${row.kind}`)}: {row.fileUrl ? <a className="underline" href={row.fileUrl} target="_blank" rel="noreferrer">{row.title}</a> : row.title}</span>
              {row.expiresOn ? <span className={row.expired ? "text-destructive" : "text-ink-3"}>{t("expires", { day: row.expiresOn })}</span> : null}
              {can.members ? <Button size="sm" variant="ghost" onClick={() => void act(() => gymPost(`/papers/${row.id}/remove`))}>{t("remove")}</Button> : null}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-2">
        <h3 className="font-semibold">{t("shared")}</h3>
        {groups.length === 0 ? <p className="text-small text-ink-3">{t("noShared")}</p> : null}
        {groups.map((group) => (
          <div key={group.id} className="rounded-control border border-border p-2 text-small">
            <p className="font-medium">
              {group.planName} · {t(`kinds.${group.kind}`)} · {t("seats", { used: group.activeMembers, max: group.maxMembers })} · {t("payer", { name: group.payer.name })} {group.membership.lifetime ? <Badge>{t("lifetime")}</Badge> : <span className="text-ink-3">{t("endsOn", { day: group.membership.endsOn })}</span>}
            </p>
            <ul className="mt-1 space-y-1">
              {group.members.filter((row) => row.status === "active").map((row) => (
                <li key={row.id} className="flex items-center gap-2">
                  {row.customerName} <span className="text-ink-3">{t(`relations.${row.relation}`)}</span>
                  {can.members ? <Button size="sm" variant="ghost" onClick={() => void act(() => gymPost(`/group-members/${row.id}/remove`))}>{t("remove")}</Button> : null}
                </li>
              ))}
            </ul>
            {can.members && group.activeMembers < group.maxMembers ? (
              adder?.membershipId === group.membershipId ? (
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <div className="min-w-[220px]"><CustomerPicker value={adder.customer} onChange={(customer) => setAdder({ ...adder, customer })} /></div>
                  <NativeSelect aria-label={t("relation")} value={adder.relation} onChange={(event) => setAdder({ ...adder, relation: event.target.value })}>
                    {RELATIONS.map((value) => <option key={value} value={value}>{t(`relations.${value}`)}</option>)}
                  </NativeSelect>
                  <Button size="sm" disabled={!adder.customer} onClick={() => void act(async () => { await gymPost(`/memberships/${group.membershipId}/group/members`, { customerId: adder.customer!.id, relation: adder.relation }); setAdder(null); })}>{t("addToGroup")}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setAdder(null)}>{t("cancel")}</Button>
                </div>
              ) : (
                <Button className="mt-2" size="sm" variant="secondary" onClick={() => setAdder({ membershipId: group.membershipId, customer: null, relation: group.kind === "corporate" ? "employee" : "spouse" })}>{t("addToGroup")}</Button>
              )
            ) : null}
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <h3 className="font-semibold">{t("transfers")}</h3>
        {can.members && holdings.length > 0 ? (
          transfer ? (
            <div className="flex flex-wrap items-end gap-2">
              <NativeSelect aria-label={t("membership")} value={transfer.membershipId} onChange={(event) => setTransfer({ ...transfer, membershipId: event.target.value })}>
                {holdings.map((row) => <option key={row.id} value={row.id}>{row.planName}</option>)}
              </NativeSelect>
              <div className="min-w-[220px]"><CustomerPicker value={transfer.customer} onChange={(customer) => setTransfer({ ...transfer, customer })} /></div>
              <Input className="w-64" aria-label={t("reason")} placeholder={t("reason")} value={transfer.reason} onChange={(event) => setTransfer({ ...transfer, reason: event.target.value })} />
              <Button size="sm" disabled={!transfer.customer || !transfer.reason.trim()} onClick={() => void act(async () => { await gymPost(`/memberships/${transfer.membershipId}/transfer`, { toCustomerId: transfer.customer!.id, reason: transfer.reason }); setTransfer(null); })}>{t("transfer")}</Button>
              <Button size="sm" variant="ghost" onClick={() => setTransfer(null)}>{t("cancel")}</Button>
            </div>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => setTransfer({ membershipId: holdings[0]!.id, customer: null, reason: "" })}>{t("transferStart")}</Button>
          )
        ) : null}
        <ul className="space-y-1 text-small">
          {transfers.map((row) => <li key={row.id}>{t("transferLine", { plan: row.planName, from: row.from.name, to: row.to.name, day: row.at.slice(0, 10) })} <span className="text-ink-3">{row.reason}</span></li>)}
        </ul>
      </div>
    </div>
  );
}
