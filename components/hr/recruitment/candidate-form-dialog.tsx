"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type { CandidateDuplicate, CandidateView, OpeningView } from "@/lib/hr/recruitment";
import { CANDIDATE_EMAIL_MAX, CANDIDATE_NAME_MAX, CANDIDATE_PHONE_MAX, CANDIDATE_SOURCE_MAX, stageRole } from "@/lib/hr/recruitment-rules";
import { stageLabel, useRecruitmentT } from "./recruitment-ui";

const NONE = "none";

interface Form {
  name: string;
  phone: string;
  email: string;
  source: string;
  openingId: string;
  stage: string;
  rating: string;
}

function formOf(candidate: CandidateView | null, openingId: string | null, stage: string): Form {
  return {
    name: candidate?.name ?? "",
    phone: candidate?.phone ?? "",
    email: candidate?.email ?? "",
    source: candidate?.source ?? "",
    openingId: candidate ? (candidate.openingId ?? NONE) : (openingId ?? NONE),
    stage: candidate?.stage ?? stage,
    rating: candidate?.rating ? String(candidate.rating) : NONE,
  };
}

/**
 * Adds a candidate, or changes one's details (docs/HRM2_PLAN.md §4.15, E4).
 * When the phone or email matches someone kept already the server answers
 * with who they are; the dialog shows them and asks before adding anyway.
 */
export function CandidateFormDialog({
  open,
  onOpenChange,
  candidate,
  openings,
  stages,
  defaultOpeningId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The candidate to change; a new one without. */
  candidate: CandidateView | null;
  openings: readonly OpeningView[];
  stages: readonly string[];
  defaultOpeningId?: string | null;
  onSaved: (candidate: CandidateView) => void;
}): ReactNode {
  const tSafe = useRecruitmentT();
  const steps = stages.filter((stage) => stageRole(stage) === null);
  const [form, setForm] = useState<Form>(() => formOf(candidate, defaultOpeningId ?? null, steps[0] ?? ""));
  const [duplicates, setDuplicates] = useState<CandidateDuplicate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const requestKey = useRequestKey("candidate");

  useEffect(() => {
    if (!open) return;
    setForm(formOf(candidate, defaultOpeningId ?? null, stages.find((stage) => stageRole(stage) === null) ?? ""));
    setDuplicates(null);
    requestKey.reset();
  }, [open, candidate, defaultOpeningId, stages, requestKey]);

  const set = (patch: Partial<Form>) => {
    setForm((current) => ({ ...current, ...patch }));
    if (patch.phone !== undefined || patch.email !== undefined) setDuplicates(null);
  };
  const usable = openings.filter((opening) => opening.status !== "closed" || opening.id === candidate?.openingId);

  const save = async (allowDuplicate: boolean) => {
    setBusy(true);
    const body = {
      name: form.name.trim(),
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      source: form.source.trim() || null,
      openingId: form.openingId === NONE ? null : form.openingId,
      rating: form.rating === NONE ? null : Number(form.rating),
      allowDuplicate,
    };
    try {
      const answer = candidate
        ? await apiClient.patch<{ candidate: CandidateView }>(`/api/hr/recruitment/candidates/${candidate.id}`, { ...body, version: candidate.version }, {
            headers: { "Idempotency-Key": requestKey.current() },
          })
        : await apiClient.post<{ candidate: CandidateView }>("/api/hr/recruitment/candidates", { ...body, stage: form.stage || undefined }, {
            headers: { "Idempotency-Key": requestKey.current() },
          });
      requestKey.settle();
      toast.success(candidate ? tSafe("hr.recruitment.candidate.saved", "Candidate saved") : tSafe("hr.recruitment.candidate.added", "Candidate added"));
      onSaved(answer.candidate);
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      if (error instanceof ApiClientError && error.code === "CANDIDATE_DUPLICATE") {
        setDuplicates(((error.details as { duplicates?: CandidateDuplicate[] } | undefined)?.duplicates ?? []) as CandidateDuplicate[]);
        requestKey.reset();
      } else {
        toast.error(describeApiError(error, tSafe("hr.recruitment.candidate.saveFailed", "The candidate was not saved")));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="hr-candidate-form">
        <DialogHeader>
          <DialogTitle>{candidate ? tSafe("hr.recruitment.candidate.editTitle", "Change the candidate") : tSafe("hr.recruitment.candidate.addTitle", "Add a candidate")}</DialogTitle>
          <DialogDescription>{tSafe("hr.recruitment.candidate.addHint", "Someone who applied or was put forward. There is no public application page: you type them in.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="hr-candidate-name" required>{tSafe("common.name", "Name")}</Label>
            <Input id="hr-candidate-name" value={form.name} maxLength={CANDIDATE_NAME_MAX} disabled={busy} onChange={(event) => set({ name: event.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-candidate-phone">{tSafe("hr.recruitment.candidate.phone", "Phone")}</Label>
            <Input id="hr-candidate-phone" type="tel" value={form.phone} maxLength={CANDIDATE_PHONE_MAX} disabled={busy} onChange={(event) => set({ phone: event.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-candidate-email">{tSafe("hr.recruitment.candidate.email", "Email")}</Label>
            <Input id="hr-candidate-email" type="email" value={form.email} maxLength={CANDIDATE_EMAIL_MAX} disabled={busy} onChange={(event) => set({ email: event.target.value })} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="hr-candidate-opening">{tSafe("hr.recruitment.candidate.opening", "Job opening")}</Label>
            <Select value={form.openingId} onValueChange={(value) => set({ openingId: value })} disabled={busy}>
              <SelectTrigger id="hr-candidate-opening" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{tSafe("hr.recruitment.candidate.noOpening", "No opening (keep on file)")}</SelectItem>
                {usable.map((opening) => (
                  <SelectItem key={opening.id} value={opening.id}>
                    {opening.title}
                    {opening.locationName ? ` · ${opening.locationName}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-candidate-source">{tSafe("hr.recruitment.candidate.source", "Source")}</Label>
            <Input
              id="hr-candidate-source"
              value={form.source}
              maxLength={CANDIDATE_SOURCE_MAX}
              placeholder={tSafe("hr.recruitment.candidate.sourceHint", "Referral, walk-in, job site…")}
              disabled={busy}
              onChange={(event) => set({ source: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-candidate-rating">{tSafe("hr.recruitment.candidate.rating", "Rating")}</Label>
            <Select value={form.rating} onValueChange={(value) => set({ rating: value })} disabled={busy}>
              <SelectTrigger id="hr-candidate-rating" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{tSafe("hr.recruitment.candidate.noRating", "Not rated")}</SelectItem>
                {[1, 2, 3, 4, 5].map((value) => (
                  <SelectItem key={value} value={String(value)}>
                    {"★".repeat(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!candidate ? (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="hr-candidate-stage">{tSafe("hr.recruitment.candidate.stage", "Stage")}</Label>
              <Select value={form.stage} onValueChange={(value) => set({ stage: value })} disabled={busy}>
                <SelectTrigger id="hr-candidate-stage" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {steps.map((stage) => (
                    <SelectItem key={stage} value={stage}>
                      {stageLabel(tSafe, stage)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
        </div>
        {duplicates && duplicates.length > 0 ? (
          <div className="rounded-lg border border-status-warning-line bg-status-warning-soft p-3 text-sm" data-testid="hr-candidate-duplicates">
            <p className="flex items-center gap-2 font-medium">
              <AlertTriangle className="h-4 w-4 text-status-warning-ink" />
              {tSafe("hr.recruitment.duplicates.title", "Someone with this phone or email is kept already")}
            </p>
            <ul className="mt-2 space-y-1">
              {duplicates.map((duplicate) => (
                <li key={`${duplicate.kind}-${duplicate.id}`}>
                  {duplicate.name}
                  {duplicate.detail ? <span className="text-muted-foreground"> · {duplicate.detail}</span> : null}
                  <span className="text-muted-foreground">
                    {" "}
                    ·{" "}
                    {duplicate.kind === "employee"
                      ? tSafe("hr.recruitment.duplicates.employee", "an employee")
                      : tSafe("hr.recruitment.duplicates.candidate", "a candidate")}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={busy || !form.name.trim()} onClick={() => void save(Boolean(duplicates?.length))}>
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {duplicates?.length
              ? tSafe("hr.recruitment.duplicates.saveAnyway", "Save anyway")
              : candidate
                ? tSafe("hr.recruitment.candidate.save", "Save")
                : tSafe("hr.recruitment.candidate.add", "Add candidate")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
