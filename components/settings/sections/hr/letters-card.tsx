"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { generateId } from "@/components/catalog/option-helpers";
import { letterKindLabel } from "@/components/hr/employee/letter-ui";
import type { HrSettingsCardProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import { LETTER_KINDS, type LetterKind } from "@/lib/hr/hr-values";
import { LETTER_BODY_MAX, LETTER_NAME_MAX, PLACEHOLDER_GROUPS, templateNeedsPay, unknownPlaceholders } from "@/lib/hr/letter-rules";
import type { LetterTemplateView } from "@/lib/hr/letters";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { HrFeatureSwitchCard } from "./feature-switch-card";

const GROUP_FALLBACK: Record<keyof typeof PLACEHOLDER_GROUPS, string> = { business: "Business", employee: "Employee", pay: "Pay (needs the permission to see pay)" };

interface Draft {
  id: string | null;
  name: string;
  kind: LetterKind;
  body: string;
}

/** The template editor: a name, a kind, the wording, and the blanks to put in it at the cursor. */
function TemplateDialog({ draft, onClose, onSaved }: { draft: Draft | null; onClose: () => void; onSaved: () => void }): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const [name, setName] = useState("");
  const [kind, setKind] = useState<LetterKind>("other");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(() => generateId());
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!draft) return;
    setName(draft.name);
    setKind(draft.kind);
    setBody(draft.body);
    setRequestKey(generateId());
  }, [draft]);

  const insert = (placeholder: string) => {
    const token = `{{${placeholder}}}`;
    const element = area.current;
    const start = element?.selectionStart ?? body.length;
    const end = element?.selectionEnd ?? body.length;
    setBody(`${body.slice(0, start)}${token}${body.slice(end)}`);
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const unknown = unknownPlaceholders(body);
  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const values = { name: name.trim(), kind, body: body.trim() };
      if (draft.id) await apiClient.patch(`/api/hr/letter-templates/${draft.id}`, values);
      else await apiClient.post("/api/hr/letter-templates", { ...values, isActive: true }, { headers: { "Idempotency-Key": `letter-template-${requestKey}` } });
      toast.success(tSafe("admin.settings.hr.letters.saved", "Template saved"));
      onSaved();
      onClose();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("admin.settings.hr.letters.saveFailed", "The template was not saved")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={draft !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-testid="hr-letter-template-dialog">
        <DialogHeader>
          <DialogTitle>{draft?.id ? tSafe("admin.settings.hr.letters.editTitle", "Change the template") : tSafe("admin.settings.hr.letters.newTitle", "New template")}</DialogTitle>
          <DialogDescription>
            {tSafe("admin.settings.hr.letters.editorHint", "Write the letter once; the blanks in double braces are filled in for each person when a letter is issued.")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 md:grid-cols-[1fr_14rem]">
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="hr-letter-template-name" required>{tSafe("common.name", "Name")}</Label>
                <Input id="hr-letter-template-name" value={name} maxLength={LETTER_NAME_MAX} onChange={(event) => setName(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hr-letter-template-kind">{tSafe("hr.notes.kind", "Kind")}</Label>
                <Select value={kind} onValueChange={(value) => setKind(value as LetterKind)}>
                  <SelectTrigger id="hr-letter-template-kind" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LETTER_KINDS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {letterKindLabel(tSafe, value)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hr-letter-template-body" required>{tSafe("admin.settings.hr.letters.body", "Wording")}</Label>
              <Textarea id="hr-letter-template-body" ref={area} rows={16} value={body} maxLength={LETTER_BODY_MAX} onChange={(event) => setBody(event.target.value)} />
              {unknown.length > 0 ? (
                <p className="text-destructive text-xs">
                  {tSafe("admin.settings.hr.letters.unknown", "posify does not know these blanks: {list}", { list: unknown.map((entry) => `{{${entry}}}`).join(", ") })}
                </p>
              ) : templateNeedsPay(body) ? (
                <p className="text-muted-foreground text-xs">{tSafe("admin.settings.hr.letters.needsPayNote", "It shows pay: only people who may see pay can issue it.")}</p>
              ) : null}
            </div>
          </div>
          <div className="space-y-3" data-testid="hr-letter-placeholders">
            <p className="text-sm font-medium">{tSafe("admin.settings.hr.letters.blanks", "Blanks")}</p>
            {(Object.keys(PLACEHOLDER_GROUPS) as Array<keyof typeof PLACEHOLDER_GROUPS>).map((group) => (
              <div key={group} className="space-y-1">
                {/* i18n-prefix: admin.settings.hr.letters.groups. */}
                <p className="text-muted-foreground text-xs">{tSafe(`admin.settings.hr.letters.groups.${group}`, GROUP_FALLBACK[group])}</p>
                <div className="flex flex-wrap gap-1">
                  {PLACEHOLDER_GROUPS[group].map((placeholder) => (
                    <button
                      key={placeholder}
                      type="button"
                      className="bg-muted hover:bg-muted/70 rounded px-1.5 py-0.5 font-mono text-[11px]"
                      onClick={() => insert(placeholder)}
                    >
                      {`{{${placeholder}}}`}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void save()} disabled={busy || !name.trim() || !body.trim() || unknown.length > 0}>
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("admin.settings.hr.letters.save", "Save the template")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The letter templates, kept by their own API (`hr.manage_letters`), not by
 * the settings form: a template is saved on its own, at once. Until the
 * Letters switch is saved, the list says so.
 */
function LetterTemplates(): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const [templates, setTemplates] = useState<LetterTemplateView[] | null>(null);
  const [problem, setProblem] = useState<"off" | "permission" | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { templates: list } = await apiClient.get<{ templates: LetterTemplateView[] }>("/api/hr/letter-templates");
      setTemplates(list);
      setProblem(null);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "HR_FEATURE_OFF") setProblem("off");
      else if (error instanceof ApiClientError && error.status === 403) setProblem("permission");
      else toast.error(describeApiError(error, tSafe("hr.letters.templatesFailed", "The templates could not be loaded")));
      setTemplates([]);
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (template: LetterTemplateView, on: boolean) => {
    setBusy(template.id);
    try {
      await apiClient.patch(`/api/hr/letter-templates/${template.id}`, { isActive: on });
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("admin.settings.hr.letters.saveFailed", "The template was not saved")));
    } finally {
      setBusy(null);
    }
  };

  if (problem === "off") {
    return <p className="text-muted-foreground text-sm">{tSafe("admin.settings.hr.letters.saveFirst", "Save the settings to start keeping letter templates.")}</p>;
  }
  if (problem === "permission") {
    return <p className="text-muted-foreground text-sm">{tSafe("admin.settings.hr.letters.noPermission", "Letter templates are kept by people with the permission to manage letters.")}</p>;
  }
  return (
    <div className="space-y-3" data-testid="hr-letter-templates">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{tSafe("admin.settings.hr.letters.templates", "Templates")}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => setDraft({ id: null, name: "", kind: "other", body: "" })}>
          <Plus className="me-2 h-4 w-4" />
          {tSafe("admin.settings.hr.letters.newTitle", "New template")}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        {tSafe("admin.settings.hr.letters.samplesNote", "Five samples in English come switched off. Read them, change them to your own words, then switch them on.")}
      </p>
      {templates === null ? (
        <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
      ) : (
        <ul className="divide-y rounded-lg border">
          {templates.map((template) => (
            <li key={template.id} className="flex items-center justify-between gap-2 p-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <span className="truncate">{template.name}</span>
                  <Badge variant="outline">{letterKindLabel(tSafe, template.kind)}</Badge>
                  {template.needsPay ? <Badge variant="secondary">{tSafe("hr.letters.showsPay", "Shows pay")}</Badge> : null}
                  {template.sample ? <Badge variant="secondary">{tSafe("admin.settings.hr.letters.sample", "Sample")}</Badge> : null}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setDraft({ id: template.id, name: template.name, kind: template.kind, body: template.body })}>
                  <Pencil className="me-2 h-4 w-4" />
                  {tSafe("admin.settings.hr.letters.edit", "Change")}
                </Button>
                <Switch
                  checked={template.isActive}
                  disabled={busy !== null}
                  aria-label={tSafe("admin.settings.hr.letters.active", "Switched on")}
                  onCheckedChange={(on) => void toggle(template, on)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      <TemplateDialog draft={draft} onClose={() => setDraft(null)} onSaved={() => void load()} />
    </div>
  );
}

/**
 * Settings → HR → Letters (docs/HRM2_PLAN.md §4.12, Q22): the switch, and
 * under it the templates letters are issued from.
 */
export function HrLettersCard({ settings, updateField }: HrSettingsCardProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const hr = normalizeHrSettings(settings.hr);
  return (
    <HrFeatureSwitchCard
      testId="hr-letters-card"
      title={tSafe("hr.features.letters.title", "Letters")}
      description={tSafe("hr.features.letters.description", "Issue letters from your own templates (offer, appointment, confirmation, increment, experience and more), kept as a PDF on the employee's file.")}
      updateField={updateField}
      switches={[
        {
          path: "hr.letters.enabled",
          title: tSafe("hr.features.letters.switch", "Issue HR letters"),
          description: tSafe("hr.features.offNote", "Off: hidden everywhere. Anything already kept stays, and comes back when you switch it on."),
          checked: hr.letters.enabled,
        },
      ]}
    >
      <LetterTemplates />
    </HrFeatureSwitchCard>
  );
}
