"use client";

import { useRef, useState, type ComponentType } from "react";
import { useTranslations } from "next-intl";
import { Camera } from "@/components/icons/i/camera";
import { ScanLine } from "@/components/icons/i/scan-line";
import { Upload } from "@/components/icons/i/upload";
import { Button } from "@/components/ui/button";
import type { CaptureDialog, CaptureMode } from "@/components/document-capture/capture-dialog";
import { DOCUMENT_ACCEPT } from "@/lib/document-capture/limits";
import { cn } from "@/lib/utils";

/**
 * POS-167 (D-872): one paper, three ways in: Upload (the device's picker), Camera (one photo, looked at before it is used) and
 * Scan (the camera made into a scanner: the page's edges found, straightened, readable, several pages in one file; or the file an
 * office scanner saved). This file is only the three buttons and the picker: it is in the till's first load, so the dialog, the
 * camera, the scan maths and the PDF code load when a person presses Camera or Scan, and the picture code when a file arrives.
 *
 * `onFiles` gets files ready to send: a picture as a JPEG of at most 2400 px, a PDF as it is, each at most 10 MB. A file that cannot
 * be used is said by this component, under the buttons. Nothing is kept on the device: the dialog lets go of its pictures when it
 * closes and the files go only to `onFiles`.
 */
export interface CaptureButtonsProps {
  /** The paper's name: it names the dialog, the buttons for a screen reader, and the files. */
  label: string;
  onFiles: (files: File[]) => void;
  /** Upload (and a scanner's file) may bring several; Camera and Scan make one file. */
  multiple?: boolean;
  disabled?: boolean;
  /** For a narrow form: the three buttons stay in one row down to 320 px. */
  compact?: boolean;
  /** The paper is already there: the group says Replace. */
  replace?: boolean;
  className?: string;
}

type DialogComponent = ComponentType<React.ComponentProps<typeof CaptureDialog>>;

export function CaptureButtons({ label, onFiles, multiple = false, disabled = false, compact = false, replace = false, className }: CaptureButtonsProps) {
  const t = useTranslations("documentCapture");
  const picker = useRef<HTMLInputElement>(null);
  const buttons = useRef<Partial<Record<"upload" | CaptureMode, HTMLButtonElement | null>>>({});
  const group = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [dialog, setDialog] = useState<{ mode: CaptureMode; Dialog: DialogComponent } | null>(null);
  const [opening, setOpening] = useState<CaptureMode | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const receive = async (chosen: File[]) => {
    const files = multiple ? chosen : chosen.slice(0, 1);
    if (files.length === 0 || preparing) return;
    setProblem(null);
    setPreparing(true);
    try {
      const { readyFile, DocumentFileError } = await import("@/lib/document-capture/picture");
      const ready: File[] = [];
      try {
        for (const file of files) ready.push(await readyFile(file));
      } catch (error) {
        setProblem(t(`problem.${error instanceof DocumentFileError ? error.problem : "failed"}`));
        return;
      }
      onFiles(ready);
    } catch {
      setProblem(t("problem.failed"));
    } finally {
      setPreparing(false);
    }
  };

  const open = async (mode: CaptureMode) => {
    opener.current = buttons.current[mode] ?? null;
    setProblem(null);
    setOpening(mode);
    try {
      const { CaptureDialog: Dialog } = await import("@/components/document-capture/capture-dialog");
      setDialog({ mode, Dialog });
    } catch {
      setProblem(t("loadFailed"));
    } finally {
      setOpening(null);
    }
  };

  const off = disabled || opening !== null;
  const button = "min-w-0 px-2 pointer-coarse:h-11 sm:px-3";
  const Dialog = dialog?.Dialog;
  const name = (way: "upload" | CaptureMode) => t(`wayOf.${way}`, { name: label });

  return (
    <div className={cn("min-w-0", className)} data-document-capture="">
      <div ref={group} tabIndex={-1} role="group" aria-label={t(replace ? "replaceOf" : "addOf", { name: label })} className={cn("grid grid-cols-3 gap-2 outline-none", !compact && "sm:inline-grid sm:grid-cols-[repeat(3,auto)]")}>
        <Button
          ref={(element) => {
            buttons.current.upload = element;
          }}
          type="button"
          variant="secondary"
          className={button}
          disabled={off}
          aria-label={name("upload")}
          onClick={() => {
            opener.current = buttons.current.upload ?? null;
            picker.current?.click();
          }}
        >
          <Upload aria-hidden="true" />
          {t("way.upload")}
        </Button>
        {(
          [
            ["camera", Camera],
            ["scan", ScanLine],
          ] as const
        ).map(([mode, Icon]) => (
          <Button
            key={mode}
            ref={(element) => {
              buttons.current[mode] = element;
            }}
            type="button"
            variant="secondary"
            className={button}
            disabled={off}
            loading={opening === mode}
            aria-label={name(mode)}
            onClick={() => void open(mode)}
          >
            <Icon aria-hidden="true" />
            {t(`way.${mode}`)}
          </Button>
        ))}
      </div>
      <input
        ref={picker}
        type="file"
        accept={DOCUMENT_ACCEPT}
        multiple={multiple}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-document-capture-upload=""
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          void receive(files);
        }}
      />
      {preparing ? (
        <p role="status" className="mt-2 text-small text-ink-2">
          {t("preparing")}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="mt-2 text-small text-destructive">
          {problem}
        </p>
      ) : null}
      {dialog && Dialog ? (
        <Dialog
          mode={dialog.mode}
          label={label}
          multiple={multiple}
          returnFocusTo={() => (opener.current && !opener.current.disabled ? opener.current : group.current)}
          onClose={() => setDialog(null)}
          onDone={(files) => {
            setDialog(null);
            onFiles(files);
          }}
          onPicked={(files) => {
            setDialog(null);
            void receive(files);
          }}
        />
      ) : null}
    </div>
  );
}
