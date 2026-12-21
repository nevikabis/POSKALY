"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { CaptureButtons } from "@/components/document-capture/capture-buttons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { PAPER_KINDS, type PaperKind } from "@/lib/hotel/guest-papers-api";

/**
 * POS-167 (D-871): a paper changed in its own line: its kind, its name (empty: the kind's words show) and its file (Replace, the three
 * ways). Only what changed is handed to `onSave`. It sits inside the booking forms, so nothing here submits: Enter in the name saves
 * the paper, not the booking. Loaded only when Edit is pressed.
 */
export function PaperEditor({ kind, name, disabled, onSave, onCancel }: { kind: PaperKind; name: string | null; disabled: boolean; onSave: (change: { kind?: PaperKind; name?: string | null; file?: File }) => void | Promise<void>; onCancel: () => void }) {
  const t = useTranslations("hotelPapers");
  const id = useId();
  const [nextKind, setNextKind] = useState<PaperKind>(kind);
  const [nextName, setNextName] = useState(name ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const typed = nextName.trim() || null;
    const change = { ...(nextKind !== kind ? { kind: nextKind } : {}), ...(typed !== (name?.trim() || null) ? { name: typed } : {}), ...(file ? { file } : {}) };
    if (Object.keys(change).length === 0) return onCancel();
    setSaving(true);
    try {
      await onSave(change);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-2 space-y-3 rounded-control border border-border bg-subtle p-3" data-paper-editor="">
      <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-kind`}>{t("editor.kind")}</Label>
          <NativeSelect id={`${id}-kind`} value={nextKind} onChange={(event) => setNextKind(event.target.value as PaperKind)}>
            {PAPER_KINDS.map((value) => (
              <option key={value} value={value}>
                {t(`kinds.${value}`)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-name`}>{t("editor.name")}</Label>
          <Input
            id={`${id}-name`}
            value={nextName}
            maxLength={120}
            autoComplete="off"
            placeholder={t(`kinds.${nextKind}`)}
            onChange={(event) => setNextName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              event.stopPropagation();
              if (!saving && !disabled) void save();
            }}
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <CaptureButtons label={nextName.trim() || t(`kinds.${nextKind}`)} replace compact disabled={disabled || saving} onFiles={(files) => setFile(files[0] ?? null)} />
        {file ? <p className="break-words text-small text-ink-2">{t("editor.newFile", { name: file.name })}</p> : null}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={saving} onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button type="button" loading={saving} disabled={disabled} onClick={() => void save()}>
          {t("save")}
        </Button>
      </div>
    </div>
  );
}
