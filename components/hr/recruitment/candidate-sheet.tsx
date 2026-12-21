"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { ExternalLink } from "@/components/icons/i/external-link";
import { FileSignature } from "@/components/icons/i/file-signature";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MessageSquarePlus } from "@/components/icons/i/message-square-plus";
import { Pencil } from "@/components/icons/i/pencil";
import { Trash2 } from "@/components/icons/i/trash-2";
import { UserCheck } from "@/components/icons/i/user-check";
import { UserX } from "@/components/icons/i/user-x";
import { Users } from "@/components/icons/i/users";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useRequestKey } from "@/hooks/use-request-key";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { EMPLOYEE_DOCUMENT_ACCEPT } from "@/lib/hr/employee-document-rules";
import type { HrFeature } from "@/lib/hr/hr-features";
import type { CandidateDetail, CandidateEventView, CandidateView, RecruitmentForm } from "@/lib/hr/recruitment";
import { CANDIDATE_NOTE_MAX, stageRole } from "@/lib/hr/recruitment-rules";
import { HireDialog, InterviewDialog, OfferLetterDialog, RejectDialog } from "./candidate-actions";
import { CandidateStatusBadge, formatDayTime, stageLabel, useRecruitmentT, type Translate } from "./recruitment-ui";

/** Sends the CV; throws the server's own words when it is refused. */
async function uploadCv(candidateId: string, file: File, fallback: string): Promise<CandidateView> {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch(`/api/hr/recruitment/candidates/${candidateId}/cv`, { method: "POST", body });
  const json = (await response.json().catch(() => null)) as { success?: boolean; message?: string; errors?: Record<string, string[]>; data?: { candidate?: CandidateView } } | null;
  const candidate = json?.data?.candidate;
  if (!response.ok || !json?.success || !candidate) throw new Error(Object.values(json?.errors ?? {})[0]?.[0] || json?.message || fallback);
  return candidate;
}

function eventText(tSafe: Translate, event: CandidateEventView): string {
  if (event.offerTitle !== null) return tSafe("hr.recruitment.history.offer", "Offer letter made: {title}", { title: event.offerTitle });
  if (event.kind === "interview") {
    return event.score === null
      ? tSafe("hr.recruitment.history.interview", "Interview")
      : tSafe("hr.recruitment.history.interviewScore", "Interview, scored {score}", { score: event.score });
  }
  if (event.kind === "note") return tSafe("hr.recruitment.history.note", "Note");
  if (!event.fromStage) return tSafe("hr.recruitment.history.added", "Added in {stage}", { stage: stageLabel(tSafe, event.toStage ?? "") });
  return tSafe("hr.recruitment.history.moved", "{from} → {to}", { from: stageLabel(tSafe, event.fromStage), to: stageLabel(tSafe, event.toStage ?? "") });
}

/**
 * One candidate (docs/HRM2_PLAN.md §4.15): their details and CV, where they
 * stand, and what can be done: move them, note something, record an
 * interview, make an offer letter, hire, reject. Their history underneath.
 */
export function CandidateSheet({
  candidateId,
  onOpenChange,
  stages,
  forms,
  permissions,
  features,
  onChanged,
  onEdit,
  initialAction,
  refresh = 0,
}: {
  candidateId: string | null;
  /** Opens with this action started: a card dropped on the hired column opens Hire. */
  initialAction?: "hire" | null;
  /** Bumped when the details were changed elsewhere: the panel reads them again. */
  refresh?: number;
  onOpenChange: (open: boolean) => void;
  stages: readonly string[];
  forms: readonly RecruitmentForm[];
  permissions: readonly string[];
  features: readonly HrFeature[];
  onChanged: () => void;
  onEdit: (candidate: CandidateView) => void;
}): ReactNode {
  const tSafe = useRecruitmentT();
  const locale = useLocale();
  const { confirm } = useConfirmation();
  const [candidate, setCandidate] = useState<CandidateDetail | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"reject" | "interview" | "hire" | "offer" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const noteKey = useRequestKey("candidate-note");
  const moveKey = useRequestKey("candidate-move");
  const canHire = hasPermission(permissions, "hr.manage_employees");
  const canOffer = features.includes("letters") && hasPermission(permissions, "hr.manage_letters");

  const load = useCallback(async () => {
    if (!candidateId) return;
    try {
      setCandidate((await apiClient.get<{ candidate: CandidateDetail }>(`/api/hr/recruitment/candidates/${candidateId}`)).candidate);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.recruitment.candidate.loadFailed", "The candidate could not be loaded")));
      onOpenChange(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `refresh` asks for a fresh read.
  }, [candidateId, onOpenChange, tSafe, refresh]);

  useEffect(() => {
    setCandidate(null);
    setNote("");
    void load();
  }, [load]);

  // Started once per opening of the sheet, never again after a reload.
  const started = useRef<string | null>(null);
  useEffect(() => {
    if (!initialAction || !candidate || candidate.id !== candidateId || started.current === candidateId) return;
    started.current = candidateId;
    if (candidate.status === "active") setDialog(initialAction);
  }, [initialAction, candidate, candidateId]);
  useEffect(() => {
    if (candidateId === null) started.current = null;
  }, [candidateId]);

  const changed = async () => {
    await load();
    onChanged();
  };

  const move = async (stage: string) => {
    if (!candidate) return;
    setBusy("move");
    try {
      await apiClient.post(`/api/hr/recruitment/candidates/${candidate.id}/move`, { stage, version: candidate.version }, { headers: { "Idempotency-Key": moveKey.current() } });
      moveKey.settle();
      await changed();
    } catch (error) {
      moveKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.recruitment.board.moveFailed", "The candidate was not moved")));
    } finally {
      setBusy(null);
    }
  };

  const pickStage = (stage: string) => {
    const role = stageRole(stage);
    if (role === "hired") setDialog("hire");
    else if (role === "rejected") setDialog("reject");
    else void move(stage);
  };

  const addNote = async () => {
    if (!candidate || !note.trim()) return;
    setBusy("note");
    try {
      await apiClient.post(`/api/hr/recruitment/candidates/${candidate.id}/events`, { kind: "note", note: note.trim() }, { headers: { "Idempotency-Key": noteKey.current() } });
      noteKey.settle();
      setNote("");
      await changed();
    } catch (error) {
      noteKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.recruitment.note.failed", "The note was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const sendCv = async (file: File | undefined) => {
    if (!candidate || !file) return;
    setBusy("cv");
    try {
      await uploadCv(candidate.id, file, tSafe("hr.recruitment.cv.failed", "The CV was not kept"));
      toast.success(tSafe("hr.recruitment.cv.saved", "CV kept"));
      await changed();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tSafe("hr.recruitment.cv.failed", "The CV was not kept"));
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const removeCv = async () => {
    if (!candidate) return;
    const sure = await confirm({
      title: tSafe("hr.recruitment.cv.removeTitle", "Remove the CV?"),
      description: tSafe("hr.recruitment.cv.removeHint", "The file is deleted from storage."),
      confirmText: tSafe("hr.recruitment.cv.remove", "Remove"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!sure) return;
    setBusy("cv");
    try {
      await apiClient.delete(`/api/hr/recruitment/candidates/${candidate.id}/cv`);
      await changed();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.recruitment.cv.removeFailed", "The CV was not removed")));
    } finally {
      setBusy(null);
    }
  };

  const active = candidate?.status === "active" && !candidate.erased;
  const rejected = candidate?.status === "rejected" && !candidate.erased;

  return (
    <Sheet open={candidateId !== null} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg" data-testid="hr-candidate-sheet">
        {!candidate ? (
          <div className="flex h-40 items-center justify-center">
            <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
          </div>
        ) : (
          <>
            <SheetHeader>
              <SheetTitle className="flex flex-wrap items-center gap-2">
                {candidate.name}
                <CandidateStatusBadge candidate={candidate} />
              </SheetTitle>
              <SheetDescription>{candidate.openingTitle ?? tSafe("hr.recruitment.candidate.noOpening", "No opening (keep on file)")}</SheetDescription>
            </SheetHeader>
            <div className="space-y-5 px-4 pb-6">
              {candidate.status === "hired" && candidate.employeeId ? (
                <Link href={`/hr/employees/${candidate.employeeId}`} className="text-action-ink inline-flex items-center gap-1 text-sm hover:underline">
                  <ExternalLink className="h-4 w-4" />
                  {tSafe("hr.recruitment.candidate.openFile", "Open their HR file ({code})", { code: candidate.employeeCode ?? "" })}
                </Link>
              ) : null}
              {rejected && candidate.rejectedReason ? (
                <p className="text-muted-foreground text-sm">
                  {tSafe("hr.recruitment.candidate.rejectedBecause", "Rejected: {reason}", { reason: candidate.rejectedReason })}
                </p>
              ) : null}

              <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">{tSafe("hr.recruitment.candidate.phone", "Phone")}</dt>
                <dd className="break-all">{candidate.phone ?? "—"}</dd>
                <dt className="text-muted-foreground">{tSafe("hr.recruitment.candidate.email", "Email")}</dt>
                <dd className="break-all">{candidate.email ?? "—"}</dd>
                <dt className="text-muted-foreground">{tSafe("hr.recruitment.candidate.source", "Source")}</dt>
                <dd>{candidate.source ?? "—"}</dd>
                <dt className="text-muted-foreground">{tSafe("hr.recruitment.candidate.rating", "Rating")}</dt>
                <dd>{candidate.rating ? "★".repeat(candidate.rating) : "—"}</dd>
                <dt className="text-muted-foreground">{tSafe("hr.recruitment.candidate.stage", "Stage")}</dt>
                <dd>{stageLabel(tSafe, candidate.stage)}</dd>
              </dl>

              {!candidate.erased && candidate.status !== "hired" ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => onEdit(candidate)}>
                    <Pencil className="me-2 h-4 w-4" />
                    {tSafe("hr.recruitment.candidate.edit", "Change details")}
                  </Button>
                  {active ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => setDialog("interview")}>
                      <Users className="me-2 h-4 w-4" />
                      {tSafe("hr.recruitment.interview.open", "Record interview")}
                    </Button>
                  ) : null}
                  {active && canOffer ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => setDialog("offer")}>
                      <FileSignature className="me-2 h-4 w-4" />
                      {tSafe("hr.recruitment.offer.open", "Offer letter")}
                    </Button>
                  ) : null}
                  {active && canHire ? (
                    <Button type="button" size="sm" onClick={() => setDialog("hire")} data-testid="hr-candidate-hire-button">
                      <UserCheck className="me-2 h-4 w-4" />
                      {tSafe("hr.recruitment.hire.open", "Hire")}
                    </Button>
                  ) : null}
                  {active ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => setDialog("reject")}>
                      <UserX className="me-2 h-4 w-4" />
                      {tSafe("hr.recruitment.reject.open", "Reject")}
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {(active || rejected) && !candidate.erased ? (
                <div className="space-y-1.5">
                  <Label htmlFor="hr-candidate-move">{active ? tSafe("hr.recruitment.board.moveTo", "Move to") : tSafe("hr.recruitment.board.takeBack", "Take back to")}</Label>
                  <Select value="" onValueChange={pickStage} disabled={busy !== null}>
                    <SelectTrigger id="hr-candidate-move" className="w-full">
                      <SelectValue placeholder={tSafe("hr.recruitment.board.pickStage", "Pick a stage")} />
                    </SelectTrigger>
                    <SelectContent>
                      {stages
                        .filter((stage) => (active ? stage !== candidate.stage : stageRole(stage) === null))
                        .filter((stage) => canHire || stageRole(stage) !== "hired")
                        .map((stage) => (
                          <SelectItem key={stage} value={stage}>
                            {stageLabel(tSafe, stage)}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              {!candidate.erased && candidate.status !== "hired" ? (
                <div className="space-y-2">
                  <p className="text-sm font-medium">{tSafe("hr.recruitment.cv.title", "CV")}</p>
                  {candidate.cv ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <a className="text-action-ink inline-flex items-center gap-1 hover:underline" href={`/api/hr/recruitment/candidates/${candidate.id}/cv`} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="h-4 w-4" />
                        {candidate.cv.name}
                      </a>
                      <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void removeCv()}>
                        <Trash2 className="me-2 h-4 w-4" />
                        {tSafe("hr.recruitment.cv.remove", "Remove")}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-muted-foreground text-sm">{tSafe("hr.recruitment.cv.none", "No CV kept. A PDF or a picture, kept privately.")}</p>
                  )}
                  <input ref={fileInput} type="file" className="hidden" accept={EMPLOYEE_DOCUMENT_ACCEPT} onChange={(event) => void sendCv(event.target.files?.[0])} />
                  <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => fileInput.current?.click()}>
                    {busy === "cv" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <FileUp className="me-2 h-4 w-4" />}
                    {candidate.cv ? tSafe("hr.recruitment.cv.replace", "Replace the CV") : tSafe("hr.recruitment.cv.add", "Add a CV")}
                  </Button>
                </div>
              ) : null}

              {!candidate.erased ? (
                <div className="space-y-2">
                  <Label htmlFor="hr-candidate-note">{tSafe("hr.recruitment.note.title", "Add a note")}</Label>
                  <Textarea id="hr-candidate-note" rows={3} value={note} maxLength={CANDIDATE_NOTE_MAX} disabled={busy !== null} onChange={(event) => setNote(event.target.value)} />
                  <Button type="button" size="sm" variant="outline" disabled={busy !== null || !note.trim()} onClick={() => void addNote()}>
                    <MessageSquarePlus className="me-2 h-4 w-4" />
                    {tSafe("hr.recruitment.note.save", "Save the note")}
                  </Button>
                </div>
              ) : null}

              <div className="space-y-2">
                <p className="text-sm font-medium">{tSafe("hr.recruitment.history.title", "History")}</p>
                <ul className="space-y-3" data-testid="hr-candidate-history">
                  {candidate.events.map((event) => (
                    <li key={event.id} className="border-s-2 ps-3 text-sm">
                      <p className="font-medium">{eventText(tSafe, event)}</p>
                      {event.scores && Object.keys(event.scores).length > 0 ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {Object.entries(event.scores).map(([name, score]) => (
                            <Badge key={name} variant="outline">
                              {name}: {score}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                      {event.note && event.offerTitle === null ? <p className="text-muted-foreground mt-1 whitespace-pre-wrap">{event.note}</p> : null}
                      <p className="text-muted-foreground mt-1 text-xs">
                        {formatDayTime(event.createdAt, locale)}
                        {event.by ? ` · ${event.by}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </>
        )}
        <RejectDialog candidate={dialog === "reject" ? candidate : null} onOpenChange={() => setDialog(null)} onDone={() => void changed()} />
        <InterviewDialog candidate={dialog === "interview" ? candidate : null} forms={forms} onOpenChange={() => setDialog(null)} onDone={() => void changed()} />
        <HireDialog candidate={dialog === "hire" ? candidate : null} onOpenChange={() => setDialog(null)} onDone={() => void changed()} />
        <OfferLetterDialog candidate={dialog === "offer" ? candidate : null} onOpenChange={() => setDialog(null)} onDone={() => void changed()} />
      </SheetContent>
    </Sheet>
  );
}
