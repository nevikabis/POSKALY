"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check } from "@/components/icons/i/check";
import { Hand } from "@/components/icons/i/hand";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Send } from "@/components/icons/i/send";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { generateId } from "@/components/catalog/option-helpers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type { OpenShiftClaimStatus, OpenShiftStatus } from "@/lib/hr/hr-values";
import type { BranchOpenShifts, OpenShiftClaimView, OpenShiftView } from "@/lib/hr/open-shifts";
import { OPEN_SHIFT_LABEL_MAX, OPEN_SHIFT_NEEDED_MAX, OPEN_SHIFT_NOTE_MAX, managerMayAssign, type OpenShiftIneligible } from "@/lib/hr/open-shifts-rules";
import { MAX_BREAK_MINUTES, parseMinute, shiftTimeText, shiftTimesProblem } from "@/lib/hr/roster-rules";
import { useDayFormat } from "./roster-ui";

/**
 * On the roster: the week's open shifts (docs/HRM2_PLAN.md §4.16, Q24). A
 * manager (`hr.manage_roster`) makes one (times, break, how many people),
 * posts it, sees who asked and why someone may not take it, and gives a
 * place (the roster makes their published shift) or turns a request down.
 * Everyone else with `hr.view` sees what is posted. My work's tab shares the
 * words.
 */

// i18n-prefix: hr.openShifts.status.
const STATUS_FALLBACK: Record<OpenShiftStatus, string> = { draft: "Draft", posted: "Posted", filled: "Filled", cancelled: "Cancelled" };
const STATUS_CLASS: Record<OpenShiftStatus, string> = {
  draft: "border-dashed",
  posted: "border-transparent bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  filled: "border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  cancelled: "border-transparent bg-muted text-muted-foreground",
};
// i18n-prefix: hr.openShifts.claims.
const CLAIM_FALLBACK: Record<OpenShiftClaimStatus, string> = { asked: "Asked", assigned: "Given", declined: "Not given", withdrawn: "Taken back" };
// i18n-prefix: hr.openShifts.reasons.
const REASON_FALLBACK: Record<OpenShiftIneligible, string> = {
  not_employed: "Not employed on that day",
  not_their_branch: "Does not work at this branch",
  on_leave: "On leave that day",
  busy: "Already on a shift at that time",
  unavailable: "Said they cannot work then",
  labour: "It would cross a working-hours limit",
  started: "The shift has started",
};

/** The open shift screens' words. */
export function useOpenShiftText() {
  const tSafe = useFallbackTranslator(useTranslations());
  return {
    tSafe,
    status: (value: OpenShiftStatus) => tSafe(`hr.openShifts.status.${value}`, STATUS_FALLBACK[value]),
    claim: (value: OpenShiftClaimStatus) => tSafe(`hr.openShifts.claims.${value}`, CLAIM_FALLBACK[value]),
    reason: (value: OpenShiftIneligible) => tSafe(`hr.openShifts.reasons.${value}`, REASON_FALLBACK[value]),
  };
}

export function OpenShiftStatusBadge({ status }: { status: OpenShiftStatus }) {
  const text = useOpenShiftText();
  return (
    <Badge variant="outline" className={STATUS_CLASS[status]}>
      {text.status(status)}
    </Badge>
  );
}

export function RosterOpenShifts({ locationId, weekStart, canManage, onChanged }: { locationId: string; weekStart: string; canManage: boolean; onChanged: () => void }): ReactNode {
  const text = useOpenShiftText();
  const { tSafe } = text;
  const { long } = useDayFormat();
  const [data, setData] = useState<BranchOpenShifts | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<BranchOpenShifts>("/api/hr/open-shifts", { query: { locationId, week: weekStart } }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.openShifts.loadFailed", "The open shifts could not be loaded")));
    }
  }, [locationId, weekStart, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (key: string, path: string, body: Record<string, unknown>, done: string, changesRoster: boolean) => {
    setBusy(key);
    try {
      await apiClient.post(path, body, { headers: { "Idempotency-Key": `open-shift-${generateId()}` } });
      toast.success(done);
      await load();
      if (changesRoster) onChanged();
    } catch (error) {
      const reason = error instanceof ApiClientError ? (error.details?.reason as OpenShiftIneligible | undefined) : undefined;
      toast.error(reason ? text.reason(reason) : describeApiError(error, tSafe("hr.openShifts.failed", "That did not work")));
      await load();
    } finally {
      setBusy(null);
    }
  };

  if (!data) return null;
  if (!canManage && data.openShifts.length === 0) return null;

  return (
    <section className="space-y-3 rounded-md border p-4" data-testid="roster-open-shifts">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Hand className="h-4 w-4" />
          {tSafe("hr.openShifts.title", "Open shifts")}
          <span className="text-muted-foreground text-xs font-normal">
            {data.assign === "first"
              ? tSafe("hr.openShifts.assignFirst", "The first one who may take it gets it")
              : tSafe("hr.openShifts.assignManager", "A manager picks among those who ask")}
          </span>
        </h3>
        {canManage ? (
          <Button type="button" size="sm" variant="outline" onClick={() => setCreating(true)} data-testid="open-shift-new">
            <Plus className="me-1.5 h-4 w-4" />
            {tSafe("hr.openShifts.new", "Open shift")}
          </Button>
        ) : null}
      </div>
      {data.openShifts.length === 0 ? <p className="text-muted-foreground text-sm">{tSafe("hr.openShifts.none", "No open shift this week.")}</p> : null}
      <ul className="divide-y">
        {data.openShifts.map((open) => (
          <li key={open.id} className="space-y-2 py-2" data-testid={`roster-open-shift-${open.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5 text-sm">
                <p className="font-medium">{`${long(open.day)} · ${shiftTimeText(open, open.timeZone)}`}</p>
                {open.label ? <p>{open.label}</p> : null}
                {open.note ? <p className="text-muted-foreground italic">{open.note}</p> : null}
                <p className="text-muted-foreground text-xs">{tSafe("hr.openShifts.given", "{assigned} of {needed} given", { assigned: open.assigned, needed: open.needed })}</p>
              </div>
              <div className="flex items-center gap-2">
                <OpenShiftStatusBadge status={open.status} />
                {canManage && open.status === "draft" ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void act(`${open.id}-post`, `/api/hr/open-shifts/${open.id}/post`, { version: open.version }, tSafe("hr.openShifts.posted", "Posted: those who may take it are told"), false)}
                  >
                    {busy === `${open.id}-post` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Send className="me-2 h-4 w-4" />}
                    {tSafe("hr.openShifts.post", "Post")}
                  </Button>
                ) : null}
                {canManage && (open.status === "draft" || open.status === "posted") ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => void act(`${open.id}-cancel`, `/api/hr/open-shifts/${open.id}/cancel`, { version: open.version }, tSafe("hr.openShifts.cancelled", "Open shift cancelled"), false)}
                  >
                    {busy === `${open.id}-cancel` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <X className="me-2 h-4 w-4" />}
                    {tSafe("hr.openShifts.cancel", "Cancel")}
                  </Button>
                ) : null}
              </div>
            </div>
            {canManage && open.claims.length > 0 ? (
              <ul className="bg-muted/40 space-y-1 rounded-md p-2 text-sm">
                {open.claims.map((claim) => (
                  <ClaimRow key={claim.id} claim={claim} open={open} busy={busy} onAct={act} />
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      {canManage ? (
        <OpenShiftDialog
          open={creating}
          locationId={locationId}
          weekStart={weekStart}
          onOpenChange={setCreating}
          onSaved={() => {
            setCreating(false);
            void load();
          }}
        />
      ) : null}
    </section>
  );
}

function ClaimRow({
  claim,
  open,
  busy,
  onAct,
}: {
  claim: OpenShiftClaimView;
  open: OpenShiftView;
  busy: string | null;
  onAct: (key: string, path: string, body: Record<string, unknown>, done: string, changesRoster: boolean) => Promise<void>;
}) {
  const text = useOpenShiftText();
  const { tSafe } = text;
  const waiting = claim.status === "asked" && open.status === "posted";
  return (
    <li className="flex flex-wrap items-center justify-between gap-2" data-testid={`open-shift-claim-${claim.id}`}>
      <span>
        <span className="font-medium">{claim.name}</span>
        <span className="text-muted-foreground"> · {text.claim(claim.status)}</span>
        {waiting && claim.ineligible ? <span className="ms-2 text-xs text-amber-700 dark:text-amber-400">{text.reason(claim.ineligible)}</span> : null}
      </span>
      {waiting ? (
        <span className="flex gap-1">
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || !managerMayAssign(claim.ineligible)}
            onClick={() => void onAct(`${claim.id}-assign`, `/api/hr/open-shift-claims/${claim.id}/assign`, {}, tSafe("hr.openShifts.assigned", "Given: the shift is on the roster"), true)}
          >
            {busy === `${claim.id}-assign` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Check className="me-2 h-4 w-4" />}
            {tSafe("hr.openShifts.assign", "Give")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void onAct(`${claim.id}-decline`, `/api/hr/open-shift-claims/${claim.id}/decline`, {}, tSafe("hr.openShifts.declined", "Turned down"), false)}
          >
            {busy === `${claim.id}-decline` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <X className="me-2 h-4 w-4" />}
            {tSafe("hr.openShifts.decline", "Turn down")}
          </Button>
        </span>
      ) : null}
    </li>
  );
}

/** A new open shift: day, times, break, how many people, label and note; post it at once or keep it a draft. */
function OpenShiftDialog({
  open,
  locationId,
  weekStart,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  locationId: string;
  weekStart: string;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { tSafe } = useOpenShiftText();
  const requestKey = useRequestKey("hr-open-shift");
  const [day, setDay] = useState(weekStart);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [breakMinutes, setBreakMinutes] = useState(0);
  const [needed, setNeeded] = useState(1);
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [post, setPost] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    requestKey.reset();
    setDay(weekStart);
    setLabel("");
    setNote("");
  }, [open, weekStart, requestKey]);

  const startMinute = parseMinute(start);
  const endMinute = parseMinute(end);
  const problem = startMinute !== null && endMinute !== null ? shiftTimesProblem({ startMinute, endMinute, breakMinutes }) : "same_time";

  const save = async () => {
    if (startMinute === null || endMinute === null || problem || !day) return;
    setBusy(true);
    try {
      await apiClient.post(
        "/api/hr/open-shifts",
        { locationId, day, startMinute, endMinute, breakMinutes, needed, label: label.trim() || null, note: note.trim() || null, post },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(post ? tSafe("hr.openShifts.posted", "Posted: those who may take it are told") : tSafe("hr.openShifts.saved", "Saved as a draft"));
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.openShifts.saveFailed", "The open shift was not saved")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg" data-testid="open-shift-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.openShifts.dialog.title", "New open shift")}</DialogTitle>
          <DialogDescription>{tSafe("hr.openShifts.dialog.description", "A shift with nobody on it yet. Those who work at this branch and are free then may ask for it from My work.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="open-shift-day" required>{tSafe("hr.openShifts.dialog.day", "Day it starts")}</Label>
            <DateField id="open-shift-day" value={day} onChange={setDay} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="open-shift-start" required>{tSafe("hr.openShifts.dialog.start", "Starts")}</Label>
            <Input id="open-shift-start" type="time" step={300} value={start} onChange={(event) => setStart(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="open-shift-end" required>{tSafe("hr.openShifts.dialog.end", "Ends")}</Label>
            <Input id="open-shift-end" type="time" step={300} value={end} onChange={(event) => setEnd(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="open-shift-break">{tSafe("hr.openShifts.dialog.break", "Unpaid break (minutes)")}</Label>
            <NumberInput id="open-shift-break" min={0} max={MAX_BREAK_MINUTES} step={5} value={breakMinutes} whenEmpty={0} onValueChange={(next) => setBreakMinutes(Math.round(next ?? 0))} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="open-shift-needed" required>{tSafe("hr.openShifts.dialog.needed", "People needed")}</Label>
            <NumberInput id="open-shift-needed" min={1} max={OPEN_SHIFT_NEEDED_MAX} step={1} value={needed} whenEmpty="keep" onValueChange={(next) => next !== undefined && setNeeded(Math.round(next))} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="open-shift-label">{tSafe("hr.openShifts.dialog.label", "Label (optional)")}</Label>
            <Input id="open-shift-label" maxLength={OPEN_SHIFT_LABEL_MAX} value={label} onChange={(event) => setLabel(event.target.value)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="open-shift-note">{tSafe("hr.openShifts.dialog.note", "Note (optional)")}</Label>
            <Textarea id="open-shift-note" rows={2} maxLength={OPEN_SHIFT_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
          <div className="flex items-center gap-2 sm:col-span-2">
            <Checkbox id="open-shift-post" checked={post} onCheckedChange={(value) => setPost(value === true)} />
            <Label htmlFor="open-shift-post">{tSafe("hr.openShifts.dialog.postNow", "Post it now")}</Label>
          </div>
        </div>
        {problem === "break_too_long" ? <p className="text-destructive text-sm">{tSafe("hr.openShifts.dialog.breakTooLong", "The break is as long as the shift.")}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {tSafe("hr.openShifts.dialog.close", "Close")}
          </Button>
          <Button type="button" disabled={busy || problem !== null || !day} onClick={() => void save()} data-testid="open-shift-save">
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {post ? tSafe("hr.openShifts.post", "Post") : tSafe("hr.openShifts.dialog.saveDraft", "Save draft")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
