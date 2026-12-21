"use client";

import { useCallback, useEffect, useState } from "react";
import { Archive } from "@/components/icons/i/archive";
import { ArchiveRestore } from "@/components/icons/i/archive-restore";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useTranslations } from "next-intl";
import { TableFrame } from "@/components/common/table-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { HR_COLOURS, type HrColour } from "@/lib/hr/hr-values";
import { MAX_BREAK_MINUTES, TEMPLATE_NAME_MAX, minuteText, parseMinute, shiftTimesProblem } from "@/lib/hr/roster-rules";
import type { ShiftTemplateRow } from "@/lib/hr/shift-templates";
import { cn } from "@/lib/utils";
import { COLOUR_FALLBACK, COLOUR_SWATCH } from "./roster-ui";

interface Draft {
  id: string | null;
  name: string;
  start: string;
  end: string;
  breakMinutes: number;
  colour: HrColour;
}

const EMPTY: Draft = { id: null, name: "", start: "08:00", end: "16:00", breakMinutes: 30, colour: "blue" };

/**
 * The shift templates (P17): "Morning 08:00–16:00", with a break and one of
 * eight colours. Archived templates stay on the shifts made from them but are
 * no longer offered; removing one leaves its shifts as they are.
 */
export function ShiftTemplatesDialog({ open, onOpenChange, onChanged }: { open: boolean; onOpenChange: (open: boolean) => void; onChanged: () => void }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const requestKey = useRequestKey("hr-shift-template");
  const [templates, setTemplates] = useState<ShiftTemplateRow[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTemplates(await apiClient.get<ShiftTemplateRow[]>("/api/hr/shift-templates", { query: { all: "1" } }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.roster.templates.loadFailed", "The templates could not be loaded")));
    }
  }, [tSafe]);

  useEffect(() => {
    if (open) {
      setDraft(null);
      void load();
    }
  }, [open, load]);

  const startMinute = draft ? parseMinute(draft.start) : null;
  const endMinute = draft ? parseMinute(draft.end) : null;
  const problem =
    draft && startMinute !== null && endMinute !== null ? shiftTimesProblem({ startMinute, endMinute, breakMinutes: draft.breakMinutes }) : "same_time";

  const save = async () => {
    if (!draft || startMinute === null || endMinute === null || problem || !draft.name.trim()) return;
    setBusy("save");
    const body = { name: draft.name.trim(), startMinute, endMinute, breakMinutes: draft.breakMinutes, colour: draft.colour };
    try {
      const headers = { "Idempotency-Key": requestKey.current() };
      if (draft.id) await apiClient.patch(`/api/hr/shift-templates/${draft.id}`, body, { headers });
      else await apiClient.post("/api/hr/shift-templates", body, { headers });
      requestKey.settle();
      toast.success(tSafe("hr.roster.templates.saved", "Template saved"));
      setDraft(null);
      await load();
      onChanged();
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.roster.templates.saveFailed", "The template was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const setActive = async (template: ShiftTemplateRow, isActive: boolean) => {
    setBusy(template._id);
    try {
      await apiClient.patch(`/api/hr/shift-templates/${template._id}`, { isActive });
      await load();
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.roster.templates.saveFailed", "The template was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (template: ShiftTemplateRow) => {
    setBusy(template._id);
    try {
      await apiClient.delete(`/api/hr/shift-templates/${template._id}`);
      toast.success(tSafe("hr.roster.templates.removed", "Template removed; its shifts keep their times"));
      await load();
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.roster.templates.removeFailed", "The template was not removed")));
    } finally {
      setBusy(null);
    }
  };

  const edit = (template: ShiftTemplateRow) => {
    requestKey.reset();
    setDraft({
      id: template._id,
      name: template.name,
      start: minuteText(template.startMinute),
      end: minuteText(template.endMinute),
      breakMinutes: template.breakMinutes,
      colour: template.colour,
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-2xl" data-testid="roster-templates-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.roster.templates.title", "Shift templates")}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.roster.templates.description", "Ready-made times for the shift dialog. Changing a template never moves a shift already on the roster.")}
          </DialogDescription>
        </DialogHeader>

        {templates === null ? (
          <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : templates.length === 0 && !draft ? (
          <p className="text-muted-foreground py-2 text-sm">{tSafe("hr.roster.templates.empty", "No templates yet. Add one, such as Morning 08:00–16:00.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.roster.templates.name", "Name")}</TableHead>
                <TableHead>{tSafe("hr.roster.templates.times", "Times")}</TableHead>
                <TableHead className="text-right">{tSafe("hr.roster.templates.breakShort", "Break")}</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {templates.map((template) => (
                <TableRow key={template._id} className={cn(!template.isActive && "opacity-60")}>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <span className={cn("h-3 w-3 shrink-0 rounded-full", COLOUR_SWATCH[template.colour])} />
                      {template.name}
                      {!template.isActive ? <Badge variant="outline">{tSafe("hr.roster.templates.archived", "Archived")}</Badge> : null}
                    </span>
                  </TableCell>
                  <TableCell className="tabular-nums">{`${minuteText(template.startMinute)}–${minuteText(template.endMinute)}`}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {tSafe("hr.roster.templates.minutes", "{count} min", { count: template.breakMinutes })}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button type="button" size="icon" variant="ghost" aria-label={tSafe("hr.roster.templates.edit", "Edit")} disabled={busy !== null} onClick={() => edit(template)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={template.isActive ? tSafe("hr.roster.templates.archive", "Archive") : tSafe("hr.roster.templates.restore", "Restore")}
                        disabled={busy !== null}
                        onClick={() => void setActive(template, !template.isActive)}
                      >
                        {template.isActive ? <Archive className="h-4 w-4" /> : <ArchiveRestore className="h-4 w-4" />}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="text-destructive"
                        aria-label={tSafe("hr.roster.templates.remove", "Remove")}
                        disabled={busy !== null}
                        onClick={() => void remove(template)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}

        {draft ? (
          <div className="space-y-3 rounded-md border p-3" data-testid="roster-template-form">
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="space-y-1.5 sm:col-span-4">
                <Label htmlFor="template-name" required>{tSafe("hr.roster.templates.name", "Name")}</Label>
                <Input
                  id="template-name"
                  maxLength={TEMPLATE_NAME_MAX}
                  value={draft.name}
                  placeholder={tSafe("hr.roster.templates.nameHint", "e.g. Morning")}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="template-start" required>{tSafe("hr.roster.dialog.start", "Starts")}</Label>
                <Input id="template-start" type="time" step={300} value={draft.start} onChange={(event) => setDraft({ ...draft, start: event.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="template-end" required>{tSafe("hr.roster.dialog.end", "Ends")}</Label>
                <Input id="template-end" type="time" step={300} value={draft.end} onChange={(event) => setDraft({ ...draft, end: event.target.value })} />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="template-break">{tSafe("hr.roster.dialog.break", "Unpaid break (minutes)")}</Label>
                <NumberInput
                  id="template-break"
                  min={0}
                  max={MAX_BREAK_MINUTES}
                  value={draft.breakMinutes}
                  whenEmpty={0}
                  onValueChange={(next) => setDraft({ ...draft, breakMinutes: next ?? 0 })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{tSafe("hr.roster.templates.colour", "Colour")}</Label>
              <div className="flex flex-wrap gap-2">
                {HR_COLOURS.map((colour) => (
                  <button
                    key={colour}
                    type="button"
                    aria-label={tSafe(`hr.roster.colours.${colour}`, COLOUR_FALLBACK[colour])}
                    aria-pressed={draft.colour === colour}
                    title={tSafe(`hr.roster.colours.${colour}`, COLOUR_FALLBACK[colour])}
                    className={cn("h-7 w-7 rounded-full ring-offset-2", COLOUR_SWATCH[colour], draft.colour === colour && "ring-primary ring-2")}
                    onClick={() => setDraft({ ...draft, colour })}
                  />
                ))}
              </div>
            </div>
            {problem === "same_time" && startMinute !== null && endMinute !== null ? (
              <p className="text-destructive text-sm">{tSafe("hr.roster.dialog.sameTime", "The end must differ from the start.")}</p>
            ) : null}
            {problem === "break_too_long" ? <p className="text-destructive text-sm">{tSafe("hr.roster.dialog.breakTooLong", "The break is as long as the shift.")}</p> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={busy !== null} onClick={() => setDraft(null)}>
                {t("common.cancel")}
              </Button>
              <Button type="button" disabled={busy !== null || problem !== null || !draft.name.trim()} onClick={() => void save()}>
                {busy === "save" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
                {t("common.save")}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                requestKey.reset();
                setDraft({ ...EMPTY });
              }}
            >
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("hr.roster.templates.add", "Add template")}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
