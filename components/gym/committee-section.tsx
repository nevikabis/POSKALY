"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PagePrimary } from "@/components/common/section-page";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { Users } from "@/components/icons/i/users";
import type { PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymGet, gymPost, gymPut, todayLocal, type Application, type Committee, type Meeting } from "@/lib/gym/gym-api";
import type { GymCan } from "./gym-page";
import { CustomerField, DialogActions } from "./gym-ui";

/**
 * BT G Gym & Club (D-779, 09 row 6): the committee: its term and members by role, its meetings (agenda, minutes, held or
 * cancelled) and the votes taken at them: each committee member's ballot, then closing the vote (passed when yes beats no).
 * A vote on a pending application decides it when it closes.
 */

/** Gym & Club fixes (F26): a term's end, one year after its start (the same day a year on; 29 Feb ends on 28 Feb). Pure. */
export function termEndFor(start: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return "";
  const [year, month, day] = start.split("-").map(Number) as [number, number, number];
  const next = new Date(Date.UTC(year + 1, month - 1, day));
  if (next.getUTCMonth() !== month - 1) next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

const ROLES = ["president", "vice_president", "secretary", "joint_secretary", "treasurer", "member"] as const;

export function CommitteeSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.committee");
  const [committees, setCommittees] = useState<Committee[] | null>(null);
  const [draft, setDraft] = useState<{ name: string; termStartsOn: string; termEndsOn: string } | null>(null);
  const [adder, setAdder] = useState<{ committeeId: string; customer: PickedCustomer | null; role: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = (await gymGet<{ committees: Committee[] }>("/club/committees")).committees;
      setCommittees(list);
      setOpenId((current) => current ?? list.find((row) => row.status === "active")?.id ?? null);
    } catch (error) {
      setCommittees([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      setDraft(null);
      setAdder(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  return (
    <section className="space-y-3" data-testid="gym-committee">
      <PagePrimary>{can.committee && !draft ? <Button onClick={() => setDraft({ name: "", termStartsOn: todayLocal(), termEndsOn: termEndFor(todayLocal()) })}>{t("add")}</Button> : null}</PagePrimary>
      {draft ? (
        <FormDialog size="sm" testId="gym-committee-form" title={t("add")} onClose={() => setDraft(null)} foot={<DialogActions cancel={t("cancel")} verb={t("save")} onCancel={() => setDraft(null)} disabled={!draft.name.trim() || !draft.termEndsOn || !draft.termStartsOn} missing={!draft.name.trim() ? t("missingName") : !draft.termStartsOn ? t("missingStart") : !draft.termEndsOn ? t("missingEnd") : null} onConfirm={() => void act(() => gymPost("/club/committees", draft))} />}>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-committee-name" label={t("name")} className="sm:col-span-2"><Input id="gym-committee-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></FormField>
              <FormField id="gym-committee-starts" label={t("termStarts")}><DateField id="gym-committee-starts" value={draft.termStartsOn} onChange={(value) => setDraft({ ...draft, termStartsOn: value, termEndsOn: !draft.termEndsOn || draft.termEndsOn === termEndFor(draft.termStartsOn) ? termEndFor(value) : draft.termEndsOn })} /></FormField>
              <FormField id="gym-committee-ends" label={t("termEnds")}><DateField id="gym-committee-ends" value={draft.termEndsOn} onChange={(value) => setDraft({ ...draft, termEndsOn: value })} /></FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}
      {adder ? (
        <FormDialog size="sm" testId="gym-committee-member-form" title={t("addMember")} onClose={() => setAdder(null)} foot={<DialogActions cancel={t("cancel")} verb={t("addMember")} onCancel={() => setAdder(null)} disabled={!adder.customer} onConfirm={() => void act(() => gymPost(`/club/committees/${adder.committeeId}/members`, { customerId: adder.customer!.id, role: adder.role }))} />}>
          <FormSection>
            <CustomerField value={adder.customer} onChange={(customer) => setAdder({ ...adder, customer })} />
            <FormField id="gym-committee-role" label={t("role")}>
              <NativeSelect id="gym-committee-role" value={adder.role} onChange={(event) => setAdder({ ...adder, role: event.target.value })}>
                {ROLES.map((value) => <option key={value} value={value}>{t(`roles.${value}`)}</option>)}
              </NativeSelect>
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
      {(committees ?? []).map((committee) => (
        <div key={committee.id} className="space-y-3 rounded-card border border-border bg-card p-4 shadow-card">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-body font-semibold">{committee.name}</h2>
            <span className="text-small text-ink-3">{committee.termStartsOn} – {committee.termEndsOn}</span>
            {committee.status === "ended" ? <Badge>{t("ended")}</Badge> : null}
            <span className="ms-auto flex gap-1">
              <Button size="sm" variant="secondary" onClick={() => setOpenId(openId === committee.id ? null : committee.id)}>{openId === committee.id ? t("hideMeetings") : t("meetings")}</Button>
              {can.committee && committee.status === "active" ? <Button size="sm" variant="quiet" onClick={() => void act(() => gymPost(`/club/committees/${committee.id}/end`))}>{t("end")}</Button> : null}
            </span>
          </div>
          <ul className="space-y-1 text-small">
            {committee.members.filter((row) => row.status === "active").map((row) => (
              <li key={row.id} className="flex items-center gap-2">
                <span className="font-medium">{t(`roles.${row.role}`)}:</span> {row.name}
                {can.committee && committee.status === "active" ? <Button size="sm" variant="quiet" onClick={() => void act(() => gymPost(`/club/committee-members/${row.id}/remove`))}>{t("remove")}</Button> : null}
              </li>
            ))}
          </ul>
          {can.committee && committee.status === "active" ? (
            <Button size="sm" variant="secondary" onClick={() => setAdder({ committeeId: committee.id, customer: null, role: "member" })}>{t("addMember")}</Button>
          ) : null}
          {openId === committee.id ? <Meetings committee={committee} can={can} /> : null}
        </div>
      ))}
      {committees && committees.length === 0 ? <EmptyState kind="empty" icon={<Users />} title={t("empty")} /> : null}
    </section>
  );
}

function Meetings({ committee, can }: { committee: Committee; can: GymCan }) {
  const t = useTranslations("gym.committee");
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [draft, setDraft] = useState<{ title: string; heldOn: string; agenda: string } | null>(null);
  const [minutes, setMinutes] = useState<{ id: string; text: string } | null>(null);
  const [motion, setMotion] = useState<{ meetingId: string; text: string; applicationId: string } | null>(null);
  const [voter, setVoter] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const [list, pending] = await Promise.all([gymGet<{ meetings: Meeting[] }>(`/club/committees/${committee.id}/meetings`), gymGet<{ applications: Application[] }>("/club/applications", { status: "pending" })]);
      setMeetings(list.meetings);
      setApplications(pending.applications);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [committee.id, t]);
  useEffect(() => void load(), [load]);

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      setDraft(null);
      setMinutes(null);
      setMotion(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const active = committee.members.filter((row) => row.status === "active");
  return (
    <div className="space-y-3 border-t border-border pt-3">
      {can.committee && committee.status === "active" && !draft ? <Button size="sm" onClick={() => setDraft({ title: "", heldOn: todayLocal(), agenda: "" })}>{t("callMeeting")}</Button> : null}
      {draft ? (
        <FormDialog size="sm" testId="gym-meeting-form" title={t("callMeeting")} onClose={() => setDraft(null)} foot={<DialogActions cancel={t("cancel")} verb={t("save")} onCancel={() => setDraft(null)} disabled={!draft.title.trim()} onConfirm={() => void act(() => gymPost("/club/meetings", { committeeId: committee.id, title: draft.title, heldOn: draft.heldOn, agenda: draft.agenda.trim() || null }))} />}>
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-meeting-title" label={t("title")}><Input id="gym-meeting-title" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></FormField>
              <FormField id="gym-meeting-day" label={t("heldOn")}><DateField id="gym-meeting-day" value={draft.heldOn} onChange={(value) => setDraft({ ...draft, heldOn: value })} /></FormField>
              <FormField id="gym-meeting-agenda" label={t("agenda")} className="sm:col-span-2"><Input id="gym-meeting-agenda" value={draft.agenda} onChange={(event) => setDraft({ ...draft, agenda: event.target.value })} /></FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}
      {minutes ? (
        <FormDialog size="sm" testId="gym-minutes-form" title={t("minutes")} onClose={() => setMinutes(null)} foot={<DialogActions cancel={t("cancel")} verb={t("save")} onCancel={() => setMinutes(null)} onConfirm={() => { const meeting = meetings.find((row) => row.id === minutes.id); if (meeting) void act(() => gymPut(`/club/meetings/${meeting.id}`, { title: meeting.title, heldOn: meeting.heldOn, agenda: meeting.agenda, minutes: minutes.text || null })); }} />}>
          <FormSection>
            <Textarea rows={6} aria-label={t("minutes")} autoFocus value={minutes.text} onChange={(event) => setMinutes({ ...minutes, text: event.target.value })} />
          </FormSection>
        </FormDialog>
      ) : null}
      {motion ? (
        <FormDialog size="sm" testId="gym-motion-form" title={t("newVote")} onClose={() => setMotion(null)} foot={<DialogActions cancel={t("cancel")} verb={t("putToVote")} onCancel={() => setMotion(null)} disabled={!motion.text.trim()} onConfirm={() => void act(() => gymPost(`/club/meetings/${motion.meetingId}/votes`, { motion: motion.text, applicationId: motion.applicationId || null }))} />}>
          <FormSection>
            <FormField id="gym-motion-text" label={t("motion")}><Input id="gym-motion-text" value={motion.text} onChange={(event) => setMotion({ ...motion, text: event.target.value })} /></FormField>
            <FormField id="gym-motion-application" label={t("application")}>
              <NativeSelect id="gym-motion-application" value={motion.applicationId} onChange={(event) => setMotion({ ...motion, applicationId: event.target.value, text: motion.text || (applications.find((row) => row.id === event.target.value) ? t("admitMotion", { name: applications.find((row) => row.id === event.target.value)!.applicantName }) : "") })}>
                <option value="">{t("noApplication")}</option>
                {applications.map((row) => <option key={row.id} value={row.id}>{row.applicantName}</option>)}
              </NativeSelect>
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
      {meetings.map((meeting) => (
        <div key={meeting.id} className="space-y-2 rounded-field border border-border p-3 text-small">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{meeting.heldOn} · {meeting.title}</span>
            <Badge>{t(`meetingStatuses.${meeting.status}`)}</Badge>
            {can.committee ? (
              <span className="ms-auto flex gap-1">
                {meeting.status === "scheduled" ? <Button size="sm" variant="quiet" onClick={() => void act(() => gymPut(`/club/meetings/${meeting.id}`, { title: meeting.title, heldOn: meeting.heldOn, agenda: meeting.agenda, minutes: meeting.minutes, status: "held" }))}>{t("markHeld")}</Button> : null}
                {meeting.status === "scheduled" ? <Button size="sm" variant="quiet" onClick={() => void act(() => gymPut(`/club/meetings/${meeting.id}`, { title: meeting.title, heldOn: meeting.heldOn, agenda: meeting.agenda, minutes: meeting.minutes, status: "cancelled" }))}>{t("cancelMeeting")}</Button> : null}
                <Button size="sm" variant="secondary" onClick={() => setMinutes({ id: meeting.id, text: meeting.minutes ?? "" })}>{t("minutes")}</Button>
              </span>
            ) : null}
          </div>
          {meeting.agenda ? <p className="text-ink-3">{meeting.agenda}</p> : null}
          {meeting.minutes ? <p className="whitespace-pre-wrap">{meeting.minutes}</p> : null}
          {meeting.votes.map((vote) => (
            <div key={vote.id} className="rounded-field bg-muted p-2">
              <p>
                <span className="font-medium">{vote.motion}</span> <Badge>{t(`voteStatuses.${vote.status}`)}</Badge> <span className="text-ink-3">{t("count", { yes: vote.yes, no: vote.no, abstain: vote.abstain })}</span>
              </p>
              {can.committee && vote.status === "open" ? (
                <div className="mt-1 flex flex-wrap items-end gap-1">
                  <NativeSelect className="h-8" aria-label={t("voter")} value={voter[vote.id] ?? active[0]?.id ?? ""} onChange={(event) => setVoter({ ...voter, [vote.id]: event.target.value })}>
                    {active.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                  </NativeSelect>
                  {(["yes", "no", "abstain"] as const).map((choice) => (
                    <Button key={choice} size="sm" variant="secondary" onClick={() => void act(() => gymPost(`/club/votes/${vote.id}/ballots`, { committeeMemberId: voter[vote.id] ?? active[0]?.id, choice }))}>{t(`choices.${choice}`)}</Button>
                  ))}
                  <Button size="sm" onClick={() => void act(() => gymPost(`/club/votes/${vote.id}/close`))}>{t("closeVote")}</Button>
                </div>
              ) : null}
            </div>
          ))}
          {can.committee && meeting.status !== "cancelled" ? (
            <Button size="sm" variant="secondary" onClick={() => setMotion({ meetingId: meeting.id, text: "", applicationId: "" })}>{t("newVote")}</Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
