"use client";

import { useRef, useState } from "react";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Paperclip } from "@/components/icons/i/paperclip";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast-notification";
import { useAccountingLabels } from "@/components/accounting/accounting-ui";
import { apiClient, describeApiError } from "@/lib/api/client";
import {
  JOURNAL_ATTACHMENT_ACCEPT,
  journalAttachmentsUrl,
  journalAttachmentUrl,
  type JournalAttachmentView,
} from "@/lib/accounting/journal-attachment-rules";

/** The files a journal keeps at most (models/journal-attachment.model.ts). */
const LIMIT = 10;

/** "1.2 MB", "340 KB". */
function sizeOf(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Sends one file to a journal; throws the server's own words when it is refused.
 * Shared with the new-journal form, which sends its files once the journal is posted.
 */
export async function uploadJournalAttachment(journalId: string, file: File, fallback: string): Promise<JournalAttachmentView> {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch(journalAttachmentsUrl(journalId), { method: "POST", body });
  const json = (await response.json().catch(() => null)) as {
    success?: boolean;
    message?: string;
    errors?: Record<string, string[]>;
    data?: { attachment?: JournalAttachmentView };
  } | null;
  const attachment = json?.data?.attachment;
  if (!response.ok || !json?.success || !attachment) {
    throw new Error(Object.values(json?.errors ?? {})[0]?.[0] || json?.message || fallback);
  }
  return attachment;
}

/**
 * A journal's files: the slip, invoice or photo behind the entry. Anyone who
 * sees the journal opens them; `accounting.journal` adds and removes them.
 */
export function JournalAttachments({
  journalId,
  initial,
  canEdit,
}: {
  journalId: string;
  initial: JournalAttachmentView[];
  canEdit: boolean;
}) {
  const { t, tSafe } = useAccountingLabels();
  const [attachments, setAttachments] = useState(initial);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState<JournalAttachmentView | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    const room = LIMIT - attachments.length;
    const picked = Array.from(files).slice(0, Math.max(0, room));
    if (files.length > picked.length) {
      toast.error(tSafe("accounting.attachments.tooMany", "A journal keeps at most {count} files", { count: LIMIT }));
    }
    for (const file of picked) {
      try {
        const attachment = await uploadJournalAttachment(journalId, file, tSafe("accounting.attachments.uploadFailed", "The file was not added"));
        setAttachments((current) => [...current, attachment]);
      } catch (error) {
        toast.error(`${file.name}: ${error instanceof Error ? error.message : tSafe("accounting.attachments.uploadFailed", "The file was not added")}`);
      }
    }
    setUploading(false);
    if (input.current) input.current.value = "";
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await apiClient.delete(journalAttachmentUrl(journalId, removing.id));
      setAttachments((current) => current.filter((entry) => entry.id !== removing.id));
      toast.success(tSafe("accounting.attachments.removed", "{name} was removed", { name: removing.name }));
      setRemoving(null);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.attachments.removeFailed", "The file was not removed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="journal-attachments">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>{tSafe("accounting.attachments.title", "Attachments")}</CardTitle>
          <CardDescription>
            {tSafe("accounting.attachments.hint", "The slip, invoice or photo behind this entry. PDF, PNG, JPG or WebP, up to 10 MB each.")}
          </CardDescription>
        </div>
        {canEdit ? (
          <>
            <input
              ref={input}
              type="file"
              accept={JOURNAL_ATTACHMENT_ACCEPT}
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(event) => void upload(event.target.files)}
            />
            <Button type="button" variant="secondary" size="sm" disabled={uploading || attachments.length >= LIMIT} onClick={() => input.current?.click()}>
              {uploading ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Paperclip className="me-1.5 h-4 w-4" />}
              {tSafe("accounting.attachments.add", "Attach a file")}
            </Button>
          </>
        ) : null}
      </CardHeader>
      <CardContent className="p-0">
        {attachments.length === 0 ? (
          <p className="px-6 pb-6 text-sm text-muted-foreground">{tSafe("accounting.attachments.empty", "No files yet.")}</p>
        ) : (
          <ul className="divide-y border-t">
            {attachments.map((attachment) => (
              <li key={attachment.id} className="flex items-center gap-3 px-6 py-2.5 text-sm">
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <a
                    href={journalAttachmentUrl(journalId, attachment.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block truncate font-medium text-action-ink hover:underline"
                  >
                    {attachment.name}
                  </a>
                  <p className="text-xs text-muted-foreground">
                    {sizeOf(attachment.size)} · {attachment.createdAt.slice(0, 10)}
                    {attachment.uploadedBy ? ` · ${attachment.uploadedBy}` : ""}
                  </p>
                </div>
                {canEdit ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setRemoving(attachment)}
                    aria-label={tSafe("accounting.attachments.remove", "Remove {name}", { name: attachment.name })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? null : setRemoving(null))}
        onConfirm={() => void remove()}
        loading={busy}
        title={tSafe("accounting.attachments.removeTitle", "Remove {name}?", { name: removing?.name ?? "" })}
        description={tSafe("accounting.attachments.removeBody", "The file is deleted. The journal stays as it is, and the activity log keeps who removed it.")}
        confirmText={tSafe("accounting.attachments.removeConfirm", "Remove")}
        cancelText={t("common.cancel")}
      />
    </Card>
  );
}
