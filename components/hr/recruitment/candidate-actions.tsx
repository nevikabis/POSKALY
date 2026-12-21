"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { generateId } from "@/components/catalog/option-helpers";
import { printLetterPage } from "@/components/hr/employee/letter-ui";
import { EmployeeWorkFields, workChanges, type WorkForm } from "@/components/hr/employees/employee-form";
import { useEmployeeLookups } from "@/components/hr/employees/employee-ui";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmployeeView } from "@/lib/hr/employee-view";
import { LETTER_BODY_MAX, LETTER_TITLE_MAX } from "@/lib/hr/letter-rules";
import type { LetterTemplateView } from "@/lib/hr/letters";
import type { CandidateDetail, CandidateView, RecruitmentForm } from "@/lib/hr/recruitment";
import { CANDIDATE_NOTE_MAX, FREE_SCALE_MAX, INTERVIEW_CRITERION_MAX, REJECT_REASON_MAX } from "@/lib/hr/recruitment-rules";
import { useRecruitmentT } from "./recruitment-ui";

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Reject

/** Rejects a candidate, with the reason (kept on them, never in the activity log). */
export function RejectDialog({
  candidate,
  onOpenChange,
  onDone,
}: {
  candidate: Pick<CandidateView, "id" | "name" | "version"> | null;
  onOpenChange: (open: boolean) => void;
  onDone: (candidate: CandidateView) => void;
}): ReactNode {
  const tSafe = useRecruitmentT();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const requestKey = useRequestKey("candidate-reject");
  useEffect(() => {
    if (candidate) {
      setReason("");
      requestKey.reset();
    }
  }, [candidate, requestKey]);

  const reject = async () => {
    if (!candidate) return;
    setBusy(true);
    try {
      const answer = await apiClient.post<{ candidate: CandidateView }>(
        `/api/hr/recruitment/candidates/${candidate.id}/reject`,
        { reason: reason.trim(), version: candidate.version },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(tSafe("hr.recruitment.reject.done", "{name} was rejected", { name: candidate.name }));
      onDone(answer.candidate);
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.recruitment.reject.failed", "The candidate was not rejected")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={candidate !== null} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="sm:max-w-md" data-testid="hr-candidate-reject">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.recruitment.reject.title", "Reject {name}?", { name: candidate?.name ?? "" })}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.recruitment.reject.hint", "Say why, for your own records. If Settings → HR erases rejected candidates, their details go after the months set there.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="hr-candidate-reject-reason" required>{tSafe("hr.recruitment.reject.reason", "Reason")}</Label>
          <Textarea id="hr-candidate-reject-reason" rows={3} value={reason} maxLength={REJECT_REASON_MAX} disabled={busy} onChange={(event) => setReason(event.target.value)} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" variant="destructive" disabled={busy || !reason.trim()} onClick={() => void reject()}>
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.recruitment.reject.confirm", "Reject")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Interview

const OWN = "own";

interface Row {
  key: string;
  name: string;
  score: string;
}

/**
 * Records an interview: scores by criterion, either an appraisal form's
 * criteria on its scale or criteria typed in here scored 1 to 5, and a note.
 */
export function InterviewDialog({
  candidate,
  forms,
  onOpenChange,
  onDone,
}: {
  candidate: Pick<CandidateView, "id" | "name"> | null;
  forms: readonly RecruitmentForm[];
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}): ReactNode {
  const tSafe = useRecruitmentT();
  const [formId, setFormId] = useState(OWN);
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const requestKey = useRequestKey("candidate-interview");
  const form = forms.find((entry) => entry.id === formId) ?? null;
  const scaleMax = form?.scaleMax ?? FREE_SCALE_MAX;

  const pickForm = useCallback(
    (id: string) => {
      setFormId(id);
      const picked = forms.find((entry) => entry.id === id);
      setRows(picked ? picked.criteria.map((criterion) => ({ key: generateId(), name: criterion.name, score: "" })) : [{ key: generateId(), name: "", score: "" }]);
    },
    [forms],
  );

  useEffect(() => {
    if (!candidate) return;
    setNote("");
    requestKey.reset();
    pickForm(forms[0]?.id ?? OWN);
  }, [candidate, forms, pickForm, requestKey]);

  const scores = Object.fromEntries(rows.filter((row) => row.name.trim() && row.score).map((row) => [row.name.trim(), Number(row.score)]));
  const scored = Object.keys(scores).length;

  const save = async () => {
    if (!candidate) return;
    setBusy(true);
    try {
      await apiClient.post(
        `/api/hr/recruitment/candidates/${candidate.id}/events`,
        { kind: "interview", formId: form?.id ?? null, scores, note: note.trim() || null },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(tSafe("hr.recruitment.interview.saved", "Interview recorded"));
      onDone();
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.recruitment.interview.failed", "The interview was not recorded")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={candidate !== null} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="hr-candidate-interview">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.recruitment.interview.title", "Interview with {name}", { name: candidate?.name ?? "" })}</DialogTitle>
          <DialogDescription>{tSafe("hr.recruitment.interview.hint", "Score what you looked for. Scores and notes are never written to the activity log.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="hr-interview-form">{tSafe("hr.recruitment.interview.form", "Score on")}</Label>
            <Select value={formId} onValueChange={pickForm} disabled={busy}>
              <SelectTrigger id="hr-interview-form" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {forms.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {entry.name}
                  </SelectItem>
                ))}
                <SelectItem value={OWN}>{tSafe("hr.recruitment.interview.ownCriteria", "My own criteria (1 to 5)")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            {rows.map((row, index) => (
              <div key={row.key} className="flex items-center gap-2">
                {form ? (
                  <p className="min-w-0 flex-1 truncate text-sm">{row.name}</p>
                ) : (
                  <Input
                    aria-label={tSafe("hr.recruitment.interview.criterion", "Criterion")}
                    placeholder={tSafe("hr.recruitment.interview.criterionHint", "Criterion, e.g. Communication")}
                    className="min-w-0 flex-1"
                    value={row.name}
                    maxLength={INTERVIEW_CRITERION_MAX}
                    disabled={busy}
                    onChange={(event) => setRows(rows.map((entry, at) => (at === index ? { ...entry, name: event.target.value } : entry)))}
                  />
                )}
                <Select value={row.score} onValueChange={(value) => setRows(rows.map((entry, at) => (at === index ? { ...entry, score: value } : entry)))} disabled={busy}>
                  <SelectTrigger className="w-24" aria-label={tSafe("hr.recruitment.interview.score", "Score")}>
                    <SelectValue placeholder="–" />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: scaleMax }, (_, at) => String(at + 1)).map((value) => (
                      <SelectItem key={value} value={value}>
                        {value} / {scaleMax}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!form ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={tSafe("hr.recruitment.interview.removeCriterion", "Remove criterion")}
                    disabled={busy || rows.length === 1}
                    onClick={() => setRows(rows.filter((_, at) => at !== index))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                ) : null}
              </div>
            ))}
            {!form ? (
              <Button type="button" variant="outline" size="sm" disabled={busy || rows.length >= 20} onClick={() => setRows([...rows, { key: generateId(), name: "", score: "" }])}>
                <Plus className="me-2 h-4 w-4" />
                {tSafe("hr.recruitment.interview.addCriterion", "Add a criterion")}
              </Button>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-interview-note">{tSafe("hr.recruitment.interview.note", "Notes")}</Label>
            <Textarea id="hr-interview-note" rows={4} value={note} maxLength={CANDIDATE_NOTE_MAX} disabled={busy} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={busy || (scored === 0 && !note.trim())} onClick={() => void save()}>
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.recruitment.interview.save", "Record the interview")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Hire

function hireForm(candidate: CandidateDetail, homeLocationId: string): WorkForm {
  return {
    code: "",
    name: candidate.name,
    legalGivenName: "",
    legalFamilyName: "",
    phone: candidate.phone ?? "",
    email: candidate.email ?? "",
    jobTitle: candidate.opening?.title ?? "",
    departmentId: candidate.opening?.departmentId ?? "",
    managerId: "",
    managerLabel: "",
    homeLocationId: candidate.opening?.locationId ?? homeLocationId,
    otherLocationIds: [],
    employmentType: candidate.opening?.employmentType ?? "full_time",
    hireDate: today(),
    payFrequency: "monthly",
    workDays: [1, 2, 3, 4, 5],
    overtimeEligible: true,
    emergencyName: "",
    emergencyPhone: "",
    emergencyRelation: "",
  };
}

/**
 * "Hire": the Add employee form, filled in from the candidate and their
 * opening. Saving makes their HR file the way Add employee does (the
 * joining checklist, probation while it is on) and moves their CV onto it.
 */
export function HireDialog({
  candidate,
  onOpenChange,
  onDone,
}: {
  candidate: CandidateDetail | null;
  onOpenChange: (open: boolean) => void;
  onDone: (result: { candidate: CandidateView; employee: EmployeeView }) => void;
}): ReactNode {
  const tSafe = useRecruitmentT();
  const { branches, departments } = useEmployeeLookups();
  const fallbackBranch = branches.find((branch) => branch.isDefault)?.id ?? branches[0]?.id ?? "";
  const [form, setForm] = useState<WorkForm | null>(null);
  const [busy, setBusy] = useState(false);
  const requestKey = useRequestKey("candidate-hire");

  useEffect(() => {
    if (!candidate) return setForm(null);
    setForm(hireForm(candidate, ""));
    requestKey.reset();
  }, [candidate, requestKey]);

  const shown = useMemo(() => (form ? { ...form, homeLocationId: form.homeLocationId || fallbackBranch } : null), [form, fallbackBranch]);
  const valid = Boolean(shown?.name.trim() && shown.homeLocationId && shown.hireDate);

  const hire = async () => {
    if (!candidate || !shown) return;
    setBusy(true);
    try {
      const body = workChanges(shown, null);
      if (!shown.code.trim()) delete body.code;
      const result = await apiClient.post<{ candidate: CandidateView; employee: EmployeeView }>(
        `/api/hr/recruitment/candidates/${candidate.id}/hire`,
        { ...body, version: candidate.version },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(tSafe("hr.recruitment.hire.done", "{name} was hired as {code}", { name: result.employee.name, code: result.employee.code }));
      onDone(result);
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.recruitment.hire.failed", "The candidate was not hired")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={candidate !== null} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="hr-candidate-hire">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.recruitment.hire.title", "Hire {name}", { name: candidate?.name ?? "" })}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.recruitment.hire.hint", "This makes their HR file, as Add employee does: the joining checklist and, if switched on, probation. Their CV moves to the file's documents.")}
          </DialogDescription>
        </DialogHeader>
        {shown ? (
          <EmployeeWorkFields form={shown} onChange={setForm} branches={branches} departments={departments} disabled={busy} section="essentials" idPrefix="hire-candidate" />
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={busy || !valid} onClick={() => void hire()}>
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.recruitment.hire.confirm", "Hire and make the HR file")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// The offer letter

/** Opens a PDF handed back as base64 in a new tab. */
function openPdf(base64: string): void {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * An offer letter from the letter templates (Settings → HR → Letters), filled
 * in with the candidate's name, the job and the start day. The words can be
 * changed for this letter, the pay typed in. It opens as a PDF, or prints
 * where the server cannot make PDFs; their history notes it was made.
 */
export function OfferLetterDialog({
  candidate,
  onOpenChange,
  onDone,
}: {
  candidate: Pick<CandidateView, "id" | "name"> | null;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}): ReactNode {
  const tSafe = useRecruitmentT();
  const [templates, setTemplates] = useState<LetterTemplateView[] | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [startsOn, setStartsOn] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestKey = useRequestKey("candidate-offer");

  const preview = useCallback(
    async (id: string, day: string) => {
      setTemplateId(id);
      if (!id || !candidate) return;
      setLoading(true);
      try {
        const { preview: filled } = await apiClient.get<{ preview: { title: string; body: string } }>(`/api/hr/recruitment/candidates/${candidate.id}/offer`, {
          query: day ? { templateId: id, startsOn: day } : { templateId: id },
        });
        setTitle(filled.title);
        setBody(filled.body);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.recruitment.offer.previewFailed", "The letter could not be filled in")));
        setTemplateId("");
      } finally {
        setLoading(false);
      }
    },
    [candidate, tSafe],
  );

  useEffect(() => {
    if (!candidate) return;
    requestKey.reset();
    setTemplateId("");
    setStartsOn("");
    setTitle("");
    setBody("");
    setTemplates(null);
    void (async () => {
      try {
        const { templates: list } = await apiClient.get<{ templates: LetterTemplateView[] }>("/api/hr/letter-templates", { query: { active: 1 } });
        setTemplates(list);
        const offer = list.find((template) => template.kind === "offer");
        if (offer) await preview(offer.id, "");
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.recruitment.offer.templatesFailed", "The letter templates could not be loaded")));
        setTemplates([]);
      }
    })();
  }, [candidate, preview, requestKey, tSafe]);

  const make = async () => {
    if (!candidate) return;
    setBusy(true);
    try {
      const { letter } = await apiClient.post<{ letter: { title: string; html: string; pdf: string | null } }>(
        `/api/hr/recruitment/candidates/${candidate.id}/offer`,
        { templateId, title: title.trim(), body: body.trim(), startsOn: startsOn || null },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      if (letter.pdf) openPdf(letter.pdf);
      else printLetterPage(letter.html, letter.title);
      toast.success(tSafe("hr.recruitment.offer.made", "Offer letter made"));
      onDone();
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.recruitment.offer.failed", "The offer letter was not made")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={candidate !== null} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="hr-candidate-offer">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.recruitment.offer.title", "Offer letter for {name}", { name: candidate?.name ?? "" })}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.recruitment.offer.hint", "Filled in from a letter template. Type the offered pay into the letter: a candidate has no pay on file yet. Once hired, letters are issued and kept from their HR file.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hr-offer-template" required>{tSafe("hr.recruitment.offer.template", "Template")}</Label>
              {templates !== null && templates.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {tSafe("hr.recruitment.offer.noTemplates", "No letter template is switched on. Switch one on in Settings → HR → Letters.")}
                </p>
              ) : (
                <Select value={templateId} onValueChange={(value) => void preview(value, startsOn)} disabled={templates === null || busy}>
                  <SelectTrigger id="hr-offer-template" className="w-full">
                    <SelectValue placeholder={tSafe("hr.recruitment.offer.pickTemplate", "Pick a template")} />
                  </SelectTrigger>
                  <SelectContent>
                    {(templates ?? []).map((template) => (
                      <SelectItem key={template.id} value={template.id}>
                        {template.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hr-offer-starts">{tSafe("hr.recruitment.offer.startsOn", "Start day")}</Label>
              <DateField
                id="hr-offer-starts"
                value={startsOn}
                disabled={busy}
                onChange={(value) => {
                  setStartsOn(value ?? "");
                  if (templateId) void preview(templateId, value ?? "");
                }}
              />
            </div>
          </div>
          {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
          {templateId && !loading ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="hr-offer-title" required>{tSafe("hr.recruitment.offer.letterTitle", "Title")}</Label>
                <Input id="hr-offer-title" value={title} maxLength={LETTER_TITLE_MAX} disabled={busy} onChange={(event) => setTitle(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hr-offer-body" required>{tSafe("hr.recruitment.offer.body", "Letter")}</Label>
                <Textarea id="hr-offer-body" rows={14} value={body} maxLength={LETTER_BODY_MAX} disabled={busy} onChange={(event) => setBody(event.target.value)} />
              </div>
            </>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={busy || loading || !templateId || !title.trim() || !body.trim()} onClick={() => void make()}>
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.recruitment.offer.make", "Make the letter")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
