"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CalendarX } from "@/components/icons/i/calendar-x";
import { Check } from "@/components/icons/i/check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { X } from "@/components/icons/i/x";
import { generateId } from "@/components/catalog/option-helpers";
import { AvailabilityForm, AvailabilityStatusBadge, useAvailabilityText, type AvailabilityDraft } from "@/components/my-work/availability-tab";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { AvailabilityView, BranchAvailability } from "@/lib/hr/availability";

/**
 * On the roster: availability (docs/HRM2_PLAN.md §4.16). The week's windows
 * of the branch's people, and for a manager (`hr.manage_roster`) what waits
 * for approval and a form to enter it for someone, usually someone without
 * a login. The cells of the grid carry the yellow mark (roster-content.tsx);
 * the publish check warns, never refuses.
 */
export function RosterAvailabilityLayer({ locationId, weekStart, onChanged }: { locationId: string; weekStart: string; onChanged?: () => void }): ReactNode {
  const text = useAvailabilityText();
  const { tSafe } = text;
  const requestKey = useRequestKey("hr-availability");
  const [data, setData] = useState<BranchAvailability | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [employeeId, setEmployeeId] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<BranchAvailability>("/api/hr/availability", { query: { locationId, week: weekStart } }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.availability.loadFailed", "Availability could not be loaded")));
    }
  }, [locationId, weekStart, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (entry: AvailabilityView, decision: "approved" | "rejected") => {
    setBusy(`${entry.id}-${decision}`);
    try {
      await apiClient.post(`/api/hr/availability/${entry.id}/decide`, { decision }, { headers: { "Idempotency-Key": `availability-decide-${generateId()}` } });
      toast.success(decision === "approved" ? tSafe("hr.availability.approved", "Approved") : tSafe("hr.availability.rejected", "Not approved"));
      await load();
      onChanged?.();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.availability.decideFailed", "It was not decided")));
      await load();
    } finally {
      setBusy(null);
    }
  };

  const remove = async (entry: AvailabilityView) => {
    setBusy(entry.id);
    try {
      await apiClient.post(`/api/hr/availability/${entry.id}/remove`, {}, { headers: { "Idempotency-Key": `availability-remove-${entry.id}` } });
      toast.success(tSafe("hr.availability.removed", "Removed"));
      await load();
      onChanged?.();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.availability.removeFailed", "It was not removed")));
    } finally {
      setBusy(null);
    }
  };

  const add = async (draft: AvailabilityDraft): Promise<boolean> => {
    if (!employeeId) return false;
    setBusy("add");
    try {
      await apiClient.post("/api/hr/availability", { ...draft, employeeId }, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      requestKey.reset();
      toast.success(tSafe("hr.availability.added", "Saved: the roster shows it"));
      setAdding(false);
      await load();
      onChanged?.();
      return true;
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.availability.addFailed", "It was not saved")));
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!data) return null;
  if (!data.canManage && data.entries.length === 0) return null;

  const row = (entry: AvailabilityView, actions: ReactNode) => (
    <li key={entry.id} className="flex flex-wrap items-start justify-between gap-3 py-2" data-testid={`roster-availability-${entry.id}`}>
      <div className="space-y-0.5 text-sm">
        <p>
          <span className="font-medium">{entry.employeeName}</span>
          <span className="text-muted-foreground">{` · ${text.kind(entry.kind)} · ${text.when(entry)}`}</span>
        </p>
        {entry.note ? <p className="text-muted-foreground italic">{entry.note}</p> : null}
      </div>
      <div className="flex items-center gap-2">{actions}</div>
    </li>
  );

  return (
    <section className="space-y-3 rounded-md border p-4" data-testid="roster-availability">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <CalendarX className="h-4 w-4" />
          {tSafe("hr.availability.title", "Availability")}
          {data.pending.length > 0 ? <Badge variant="secondary">{data.pending.length}</Badge> : null}
        </h3>
        {data.canManage && data.people.length > 0 ? (
          <Button type="button" size="sm" variant="outline" onClick={() => setAdding(true)} data-testid="availability-new">
            <Plus className="me-1.5 h-4 w-4" />
            {tSafe("hr.availability.enterFor", "Enter for someone")}
          </Button>
        ) : null}
      </div>

      {data.pending.length > 0 ? (
        <div className="space-y-1">
          <p className="text-sm font-medium">{tSafe("hr.availability.waiting", "Waiting for approval")}</p>
          <ul className="divide-y">
            {data.pending.map((entry) =>
              row(
                entry,
                <>
                  <Button type="button" size="sm" disabled={busy !== null} onClick={() => void decide(entry, "approved")}>
                    {busy === `${entry.id}-approved` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Check className="me-2 h-4 w-4" />}
                    {tSafe("hr.availability.approve", "Approve")}
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(entry, "rejected")}>
                    {busy === `${entry.id}-rejected` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <X className="me-2 h-4 w-4" />}
                    {tSafe("hr.availability.reject", "Do not approve")}
                  </Button>
                </>,
              ),
            )}
          </ul>
        </div>
      ) : null}

      <div className="space-y-1">
        <p className="text-sm font-medium">{tSafe("hr.availability.thisWeek", "In force this week")}</p>
        {data.entries.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.availability.noneThisWeek", "Nobody said they cannot work this week.")}</p>
        ) : (
          <ul className="divide-y">
            {data.entries.map((entry) =>
              row(
                entry,
                <>
                  <AvailabilityStatusBadge status={entry.status} />
                  {data.canManage ? (
                    <Button type="button" size="icon" variant="ghost" disabled={busy !== null} aria-label={tSafe("hr.availability.remove", "Remove")} onClick={() => void remove(entry)}>
                      {busy === entry.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                    </Button>
                  ) : null}
                </>,
              ),
            )}
          </ul>
        )}
      </div>

      <Dialog open={adding} onOpenChange={(open) => (busy ? undefined : setAdding(open))}>
        <DialogContent className="sm:max-w-lg" data-testid="availability-dialog">
          <DialogHeader>
            <DialogTitle>{tSafe("hr.availability.enterFor", "Enter for someone")}</DialogTitle>
            <DialogDescription>{tSafe("hr.availability.enterForDescription", "For someone who cannot enter it themselves. It counts at once.")}</DialogDescription>
          </DialogHeader>
          <AvailabilityForm busy={busy === "add"} onSubmit={add}>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="availability-person" required>{tSafe("hr.availability.person", "Person")}</Label>
              <NativeSelect id="availability-person" value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}>
                <option value="">{tSafe("hr.availability.pickPerson", "Choose a person")}</option>
                {data.people.map((person) => (
                  <option key={person._id} value={person._id}>
                    {person.hasLogin ? person.name : tSafe("hr.availability.noLogin", "{name} (no login)", { name: person.name })}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </AvailabilityForm>
        </DialogContent>
      </Dialog>
    </section>
  );
}
