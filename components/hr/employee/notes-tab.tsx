"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Star } from "@/components/icons/filled/star";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { generateId } from "@/components/catalog/option-helpers";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmployeeNoteView } from "@/lib/hr/employee-note-store";
import { EMPLOYEE_NOTE_KINDS, type EmployeeNoteKind } from "@/lib/hr/hr-values";

const KIND_FALLBACK: Record<EmployeeNoteKind, string> = { note: "Note", warning: "Warning", praise: "Praise", review: "Review" };
const PAGE = 50;

/**
 * Notes on an employee (docs/HRM_PLAN.md P8): the same notes as the Team
 * page's Notes card, one store. Dated and signed, never edited or removed.
 * Warnings and reviews are written and read only with `hr.view_private`.
 */
export function EmployeeNotesTab({ employeeId, permissions }: EmployeeTabProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const canAdd = hasPermission(permissions, "hr.manage_employees");
  const privateKinds = hasPermission(permissions, "hr.view_private");
  const kinds = EMPLOYEE_NOTE_KINDS.filter((kind) => privateKinds || (kind !== "warning" && kind !== "review"));
  const [notes, setNotes] = useState<EmployeeNoteView[] | null>(null);
  const [total, setTotal] = useState(0);
  const [kind, setKind] = useState<EmployeeNoteKind>("note");
  const [rating, setRating] = useState(3);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  // i18n-prefix: hr.notes.kinds.
  const kindLabel = (value: EmployeeNoteKind) => tSafe(`hr.notes.kinds.${value}`, KIND_FALLBACK[value]);
  const dateTime = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  const load = useCallback(
    async (page: number) => {
      try {
        const result = await apiClient.get<{ items: EmployeeNoteView[]; total: number }>(`/api/hr/employees/${employeeId}/notes`, { query: { page, limit: PAGE } });
        setNotes((current) => (page === 1 ? result.items : [...(current ?? []), ...result.items]));
        setTotal(result.total);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.notes.loadFailed", "The notes could not be loaded")));
        setNotes((current) => current ?? []);
      }
    },
    [employeeId, tSafe],
  );
  useEffect(() => {
    void load(1);
  }, [load]);

  const add = async () => {
    if (!body.trim()) return;
    setBusy(true);
    try {
      const { note } = await apiClient.post<{ note: EmployeeNoteView }>(
        `/api/hr/employees/${employeeId}/notes`,
        { kind, body: body.trim(), ...(kind === "review" ? { rating } : {}) },
        { headers: { "Idempotency-Key": `note-${generateId()}` } },
      );
      setNotes((current) => [note, ...(current ?? [])]);
      setTotal((current) => current + 1);
      setBody("");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.notes.failed", "The note was not added")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-3" data-testid="hr-employee-notes">
      {canAdd ? (
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("hr.notes.addTitle", "Add a note")}</CardTitle>
            <CardDescription>{tSafe("hr.notes.hint", "Dated and signed. A note is never edited or removed; the Team page shows the same notes.")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-1.5">
              <Label htmlFor="note-kind">{tSafe("hr.notes.kind", "Kind")}</Label>
              <Select value={kind} onValueChange={(value) => setKind(value as EmployeeNoteKind)} disabled={busy}>
                <SelectTrigger id="note-kind" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {kinds.map((value) => (
                    <SelectItem key={value} value={value}>
                      {kindLabel(value)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {kind === "review" ? (
              <div className="grid gap-1.5">
                <Label>{tSafe("hr.notes.rating", "Score")}</Label>
                <div className="flex gap-1" role="radiogroup" aria-label={tSafe("hr.notes.rating", "Score")}>
                  {[1, 2, 3, 4, 5].map((value) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={rating === value}
                      aria-label={String(value)}
                      className="p-0.5"
                      onClick={() => setRating(value)}
                    >
                      <Star filled={value <= rating} className={value <= rating ? "h-5 w-5 text-amber-400" : "text-muted-foreground h-5 w-5"} />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <Textarea rows={4} maxLength={2000} value={body} disabled={busy} placeholder={tSafe("hr.notes.placeholder", "What happened…")} onChange={(event) => setBody(event.target.value)} />
            <div className="flex justify-end">
              <Button type="button" disabled={busy || !body.trim()} onClick={() => void add()}>
                {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                {tSafe("hr.notes.add", "Add note")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
      <div className={canAdd ? "space-y-3 lg:col-span-2" : "space-y-3 lg:col-span-3"}>
        {notes === null ? (
          <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
        ) : notes.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center text-sm">{tSafe("hr.notes.empty", "No notes yet.")}</p>
        ) : (
          <>
            <ul className="space-y-3">
              {notes.map((note) => (
                <li key={note.id} className="rounded-lg border p-3">
                  {note.kind !== "note" ? (
                    <Badge variant={note.kind === "warning" ? "destructive" : "secondary"} className="mb-1.5">
                      {kindLabel(note.kind)}
                      {note.kind === "review" && note.rating ? ` · ${note.rating}/5` : ""}
                    </Badge>
                  ) : null}
                  <p className="text-sm whitespace-pre-line">{note.body}</p>
                  <p className="text-muted-foreground mt-1 text-xs">
                    {note.authorName || "—"} · {dateTime(note.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
            {notes.length < total ? (
              <div className="flex justify-center">
                <Button type="button" variant="outline" size="sm" onClick={() => void load(Math.floor(notes.length / PAGE) + 1)}>
                  {tSafe("hr.notes.more", "Show older notes")}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
