"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { StickyNote } from "@/components/icons/i/sticky-note";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { NOTE_BODY_MAX } from "@/lib/parties/contact";
import type { PartyNoteRow } from "@/lib/parties/party-notes";

/**
 * A customer's or a supplier's signed notes: newest first, each with who
 * wrote it and when, and a box to add one. There is no edit and no delete:
 * a note is the record of what happened (the server refuses both anyway).
 */
export function NotesPanel({
  notesUrl,
  notes,
  onAdded,
  canWrite,
}: {
  /** `/api/customers/:id/notes` or `/api/suppliers/:id/notes`. */
  notesUrl: string;
  notes: PartyNoteRow[];
  onAdded: (note: PartyNoteRow) => void;
  canWrite: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const dateTime = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  const add = async () => {
    const text = body.trim();
    if (!text) return;
    setSaving(true);
    try {
      const { note } = await apiClient.post<{ note: PartyNoteRow }>(notesUrl, { body: text }, {
        headers: { "Idempotency-Key": `note-${crypto.randomUUID()}` },
      });
      onAdded(note);
      setBody("");
      toast.success(tSafe("parties.notes.added", "Note added"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("parties.notes.addFailed", "The note was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <StickyNote className="h-4 w-4" />
          {tSafe("parties.notes.title", "Notes")}
        </CardTitle>
        <CardDescription>
          {tSafe("parties.notes.description", "Signed and dated. A note is never edited or deleted.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {canWrite ? (
          <div className="space-y-2">
            <Textarea
              value={body}
              maxLength={NOTE_BODY_MAX}
              rows={3}
              placeholder={tSafe("parties.notes.placeholder", "Write a note…")}
              onChange={(event) => setBody(event.target.value)}
              data-testid="note-body"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground text-xs tabular-nums">
                {body.length}/{NOTE_BODY_MAX}
              </span>
              <Button type="button" size="sm" disabled={saving || !body.trim()} onClick={() => void add()}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {tSafe("parties.notes.add", "Add note")}
              </Button>
            </div>
          </div>
        ) : null}
        {notes.length === 0 ? (
          <p className="text-muted-foreground rounded-md border border-dashed p-6 text-center text-sm">{tSafe("parties.notes.empty", "No notes yet.")}</p>
        ) : (
          <ul className="divide-y">
            {notes.map((note) => (
              <li key={note.id} className="py-3 first:pt-0">
                <p className="whitespace-pre-wrap break-words text-sm">{note.body}</p>
                <p className="text-muted-foreground mt-1 text-xs">
                  {tSafe("parties.notes.signed", "{name}, {date}", { name: note.authorName, date: dateTime(note.createdAt) })}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
