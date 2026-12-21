"use client";

import { useId, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { CaptureButtons } from "@/components/document-capture/capture-buttons";
import { Eye } from "@/components/icons/i/eye";
import { FileText } from "@/components/icons/i/file-text";
import { Pencil } from "@/components/icons/i/pencil";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Image as PictureIcon } from "@/components/icons/i/image";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useBrowserOnline } from "@/hooks/use-client-value";
import { describeApiError } from "@/lib/api/client";
import { paperTitle, type PaperKind } from "@/lib/hotel/guest-papers-api";

// What is used rarely loads when it is used: the till's Rooms and the booking forms carry only the row.
const PaperViewer = dynamic(() => import("./paper-viewer").then((module) => module.PaperViewer), { ssr: false });
const PaperEditor = dynamic(() => import("./paper-editor").then((module) => module.PaperEditor), { ssr: false });

/** A paper as the row draws it, whether it is stored or waits in memory. */
export interface PaperLine {
  key: string;
  kind: PaperKind;
  name: string | null;
  contentType: string;
  /** A waiting picture's own small picture; a stored paper has none (each opening is logged, so nothing is loaded unasked). */
  thumb: string | null;
  mayOpen: boolean;
  mayChange: boolean;
  /** Stored papers are removed after a question; one in memory goes at once. */
  stored: boolean;
  /** Why it was not sent (waiting papers). */
  problem?: string | null;
}

export interface PapersPanelProps {
  lines: readonly PaperLine[];
  /** Show the three ways of adding. */
  mayAdd: boolean;
  /** Adding is stopped for another reason than rights (the limit): the words say which. */
  stopped?: string | null;
  /** The list is still being asked for. */
  loading?: boolean;
  /** The list could not be loaded: the words, and the way to try again. */
  loadProblem?: string | null;
  onRetryLoad?: () => void;
  /** A line above the papers: how many are on file, or when they are sent. */
  note?: string | null;
  /** The picture to add with; several may come at once. A refusal thrown is shown under the row. */
  onFiles: (files: File[]) => void | Promise<void>;
  /** The bytes to look at; a refusal thrown is shown under the row. */
  onOpen: (key: string) => Promise<Blob>;
  onSave: (key: string, change: { kind?: PaperKind; name?: string | null; file?: File }) => void | Promise<void>;
  onRemove: (key: string) => void | Promise<void>;
  /** Says "optional" beside the title: for a form where documents may be left out. */
  optional?: boolean;
  /** The title is a section's heading (a card), not a small label (a form). */
  heading?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * POS-167 (D-871): one look for a guest's documents, for the guest who exists (the API's list) and for the one not registered
 * yet (the papers wait in memory): the words "Documents" and "optional", the three ways of adding, then one line per paper: a small
 * mark, the kind and name, and Open, Edit and Remove as the rights allow. With no paper it is a line of words and a line of buttons.
 * Nothing in it submits the form around it.
 */
export function PapersPanel({ lines, mayAdd, stopped = null, loading = false, loadProblem = null, onRetryLoad, note = null, onFiles, onOpen, onSave, onRemove, optional = true, heading = false, className, children }: PapersPanelProps) {
  const t = useTranslations("hotelPapers");
  const labelId = useId();
  const online = useBrowserOnline();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ title: string; blob: Blob } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const kindWords = (kind: PaperKind) => t(`kinds.${kind}`);
  const titleOf = (line: PaperLine) => paperTitle(line.name, kindWords(line.kind));
  const removingLine = lines.find((line) => line.key === removing) ?? null;

  const work = async (key: string, fallback: string, job: () => void | Promise<unknown>) => {
    setBusy(key);
    setProblem(null);
    try {
      await job();
      return true;
    } catch (error) {
      setProblem(describeApiError(error, fallback));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const off = !online || busy !== null || loading;
  const adding = busy === "add";

  return (
    <section className={className} role="group" aria-labelledby={labelId} data-guest-papers="">
      <div className="flex flex-wrap items-baseline gap-x-2">
        {heading ? (
          <h3 id={labelId} className="text-body font-semibold">
            {t("title")}
          </h3>
        ) : (
          <span id={labelId} className="text-small font-medium text-ink">
            {t("title")}
          </span>
        )}
        {optional ? <span className="text-caption text-ink-3">{t("optional")}</span> : null}
      </div>
      {children}
      {note ? <p className="mt-1 text-small text-ink-2">{note}</p> : null}
      {loadProblem ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <p role="alert" className="text-small text-status-danger-ink">
            {loadProblem}
          </p>
          {onRetryLoad ? (
            <Button type="button" size="sm" variant="secondary" onClick={onRetryLoad}>
              {t("retry")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {mayAdd && !loadProblem ? (
        <div className="mt-2">
          <CaptureButtons label={t("captureName")} compact multiple disabled={off || stopped !== null} onFiles={(files) => void work("add", t("addFailed"), () => onFiles(files))} />
          {adding ? (
            <p role="status" className="mt-2 text-small text-ink-2">
              {t("adding")}
            </p>
          ) : null}
          {stopped ? <p className="mt-2 text-small text-ink-2">{stopped}</p> : null}
        </div>
      ) : null}
      {online ? null : <p className="mt-2 text-small text-ink-2">{t("offline")}</p>}
      {loading ? (
        <p role="status" className="mt-2 text-small text-ink-3">
          {t("loading")}
        </p>
      ) : null}
      {lines.length ? (
        <ul className="mt-2 divide-y divide-border">
          {lines.map((line) => {
            const title = titleOf(line);
            return (
              <li key={line.key} className="py-2" data-paper={line.key}>
                <div className="flex items-center gap-x-2.5">
                  <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-control bg-muted text-ink-3" aria-hidden="true">
                    {line.thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element -- a picture in this tab's memory: the optimizer cannot read it
                      <img src={line.thumb} alt="" className="size-full object-cover" />
                    ) : line.contentType.startsWith("image/") ? (
                      <PictureIcon className="size-5" />
                    ) : (
                      <FileText className="size-5" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 text-small">
                    <span className="font-medium text-ink">{kindWords(line.kind)}</span>
                    {line.name ? <span className="block break-words text-ink-2">{line.name}</span> : null}
                  </span>
                  <span className="flex shrink-0 items-center">
                    {line.mayOpen ? (
                      <Button type="button" size="icon" variant="ghost" className="pointer-coarse:size-11" loading={busy === `open:${line.key}`} disabled={off} aria-label={t("openOf", { title })} onClick={() => void work(`open:${line.key}`, t("openFailed"), async () => setViewing({ title, blob: await onOpen(line.key) }))}>
                        {busy === `open:${line.key}` ? null : <Eye aria-hidden="true" />}
                      </Button>
                    ) : null}
                    {line.mayChange ? (
                      <>
                        <Button type="button" size="icon" variant="ghost" className="pointer-coarse:size-11" disabled={off} aria-expanded={editing === line.key} aria-label={t("editOf", { title })} onClick={() => { setProblem(null); setEditing(editing === line.key ? null : line.key); }}>
                          <Pencil aria-hidden="true" />
                        </Button>
                        <Button type="button" size="icon" variant="destructive-quiet" className="pointer-coarse:size-11" disabled={off} aria-label={t("removeOf", { title })} onClick={() => (line.stored ? setRemoving(line.key) : void onRemove(line.key))}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </>
                    ) : null}
                  </span>
                </div>
                {line.problem ? (
                  <p role="alert" className="mt-1 text-small text-status-danger-ink">
                    {line.problem}
                  </p>
                ) : null}
                {editing === line.key ? (
                  <PaperEditor
                    kind={line.kind}
                    name={line.name}
                    disabled={!online}
                    onCancel={() => setEditing(null)}
                    onSave={async (change) => {
                      if (await work(`save:${line.key}`, t("saveFailed"), () => onSave(line.key, change))) setEditing(null);
                    }}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {problem ? (
        <p role="alert" className="mt-2 text-small text-status-danger-ink">
          {problem}
        </p>
      ) : null}
      {viewing ? <PaperViewer title={viewing.title} blob={viewing.blob} onClose={() => setViewing(null)} /> : null}
      {removing && removingLine ? (
        <ConfirmDialog
          open
          type="danger"
          title={t("removeTitle", { title: titleOf(removingLine) })}
          description={t("removeHint")}
          confirmText={t("remove")}
          cancelText={t("cancel")}
          loading={busy === `remove:${removing}`}
          onOpenChange={(open) => {
            if (!open) setRemoving(null);
          }}
          onConfirm={() => {
            const key = removing;
            void work(`remove:${key}`, t("removeFailed"), () => onRemove(key)).then(() => setRemoving(null));
          }}
        />
      ) : null}
    </section>
  );
}
