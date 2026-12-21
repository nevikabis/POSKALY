"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { RotateCw } from "@/components/icons/i/rotate-cw";
import { Trash2 } from "@/components/icons/i/trash-2";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CameraStage } from "@/components/document-capture/camera-stage";
import { CornerEditor } from "@/components/document-capture/corner-editor";
import { STAGE_HEIGHT } from "@/components/document-capture/stage";
import { useCameraStream } from "@/components/document-capture/use-camera-stream";
import { useCloseLabel } from "@/hooks/use-close-label";
import { DOCUMENT_ACCEPT, DOCUMENT_MAX_BYTES, MAX_PAGES } from "@/lib/document-capture/limits";
import { pagesPdf } from "@/lib/document-capture/pages-pdf";
import { drawJpeg, fitted } from "@/lib/document-capture/picture";
import { findPageIn, scanPage, turnPage } from "@/lib/document-capture/scan-canvas";
import { defaultQuad, isConvexQuad, type Quad } from "@/lib/document-capture/scan-math";

/**
 * POS-167 (D-872): the camera in a dialog, loaded only when a person presses Camera or Scan (capture-buttons.tsx).
 *
 * Camera: take a photo, look at it, take it again or use it.
 * Scan: take a page; its edges are looked for in the photo and the four corners put there (or near the picture's edges, with a
 * word asking for them to be moved); the corners are dragged or moved with the arrow keys; the page is straightened and its tones
 * stretched, colours kept; another page may follow (an ID's back). One page leaves as a JPEG, several as one PDF. The same dialog
 * takes a file an office scanner saved, since a browser cannot drive that scanner itself. What the dialog makes (`onDone`) is ready to
 * send; a file chosen in it (`onPicked`) is checked and made ready like any upload.
 *
 * The camera stops as soon as a picture is taken or the dialog closes, and every picture held here is let go with it. It may open
 * above another dialog or a sheet: closing it closes only itself, and nothing in it submits a form around the page's own.
 */

export type CaptureMode = "camera" | "scan";

interface Shot {
  blob: Blob;
  url: string;
  width: number;
  height: number;
}
interface Page extends Shot {
  id: number;
}

/** A file name from the paper's name: no folder marks, never empty. */
const baseName = (label: string) => label.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "document";

const stopHere = (event: { stopPropagation: () => void }) => event.stopPropagation();

export function CaptureDialog({ mode, label, multiple, onClose, onDone, onPicked, returnFocusTo }: { mode: CaptureMode; label: string; multiple: boolean; onClose: () => void; onDone: (files: File[]) => void; onPicked: (files: File[]) => void; returnFocusTo: () => HTMLElement | null }) {
  const t = useTranslations("documentCapture");
  const closeLabel = useCloseLabel();
  const scan = mode === "scan";
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  const [corners, setCorners] = useState<Quad>(() => defaultQuad());
  /** Whether the page's edges were found in the photo just taken: null while they are looked for. */
  const [found, setFound] = useState<boolean | null>(null);
  const [pages, setPages] = useState<Page[]>([]);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const urls = useRef(new Set<string>());
  const shots = useRef(0);
  const pageIds = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const alive = useRef(true);

  const full = pages.length >= MAX_PAGES;
  const { running, failure } = useCameraStream(video, !shot && !full);

  const keep = useCallback((blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urls.current.add(url);
    return url;
  }, []);
  const drop = useCallback((url: string) => {
    URL.revokeObjectURL(url);
    urls.current.delete(url);
  }, []);
  useEffect(() => {
    alive.current = true;
    const held = urls.current;
    return () => {
      alive.current = false;
      held.forEach((url) => URL.revokeObjectURL(url));
      held.clear();
    };
  }, []);

  const take = async () => {
    if (!video || !running) return;
    if (video.videoWidth === 0 || video.videoHeight === 0) return setProblem(t("problem.failed"));
    setProblem(null);
    try {
      const blob = await drawJpeg(video, video.videoWidth, video.videoHeight);
      if (!alive.current) return;
      const size = fitted(video.videoWidth, video.videoHeight);
      const taken = { blob, url: keep(blob), ...size };
      const own = ++shots.current;
      setShot(taken);
      setCorners(defaultQuad());
      setFound(null);
      if (!scan) return;
      // The page's edges are looked for while the photo is already shown; a photo taken again meanwhile is not touched.
      void findPageIn(blob).then(
        (quad) => {
          if (!alive.current || shots.current !== own) return;
          setCorners(quad ?? defaultQuad());
          setFound(quad !== null);
        },
        () => {
          if (alive.current && shots.current === own) setFound(false);
        },
      );
    } catch {
      if (alive.current) setProblem(t("problem.failed"));
    }
  };

  const retake = () => {
    shots.current += 1;
    if (shot) drop(shot.url);
    setShot(null);
    setProblem(null);
  };

  const addPage = async () => {
    if (!shot || working) return;
    setWorking(true);
    setProblem(null);
    try {
      const page = await scanPage(shot.blob, corners);
      if (!alive.current) return;
      setPages((all) => [...all, { ...page, id: ++pageIds.current, url: keep(page.blob) }]);
      retake();
    } catch {
      if (alive.current) setProblem(t("scan.pageFailed"));
    } finally {
      if (alive.current) setWorking(false);
    }
  };

  const removePage = (page: Page) => {
    drop(page.url);
    setPages((all) => all.filter((each) => each.id !== page.id));
    setProblem(null);
  };

  /** A quarter turn clockwise: the photo looked at, or one of the pages. */
  const turn = async (picture: Shot, put: (turned: Shot) => void) => {
    if (working) return;
    setWorking(true);
    setProblem(null);
    try {
      const turned = await turnPage(picture.blob);
      if (!alive.current) return;
      put({ ...turned, url: keep(turned.blob) });
      drop(picture.url);
    } catch {
      if (alive.current) setProblem(t("problem.failed"));
    } finally {
      if (alive.current) setWorking(false);
    }
  };

  const sendPhoto = () => {
    if (shot) onDone([new File([shot.blob], `${baseName(label)}.jpg`, { type: "image/jpeg" })]);
  };
  const sendPages = async () => {
    if (pages.length === 0 || working) return;
    setWorking(true);
    try {
      const file =
        pages.length === 1
          ? new File([pages[0]!.blob], `${baseName(label)}.jpg`, { type: "image/jpeg" })
          : new File([pagesPdf(await Promise.all(pages.map(async (page) => ({ jpeg: new Uint8Array(await page.blob.arrayBuffer()), width: page.width, height: page.height }))), label)], `${baseName(label)}.pdf`, { type: "application/pdf" });
      if (!alive.current) return;
      if (file.size > DOCUMENT_MAX_BYTES) setProblem(t("scan.tooBig"));
      else onDone([file]);
    } catch {
      if (alive.current) setProblem(t("problem.failed"));
    } finally {
      if (alive.current) setWorking(false);
    }
  };

  const valid = isConvexQuad(corners);
  /** The footer holds the main action of each view; with no camera and no page there is none. */
  const actions = shot !== null || (!full && !failure) || (scan && pages.length > 0);
  const adjusting = scan && shot !== null;
  const reviewing = !scan && shot !== null;
  const title = t(scan ? "scan.title" : "camera.title", { name: label });
  const description = adjusting ? t("scan.adjustHint") : reviewing ? t("camera.check") : scan ? t("scan.liveHint") : t("camera.hint");

  return (
    <>
      {/* The kit's dialog sits at z-50, under a sheet (80 and 90) and a confirm (100): a dialog opened from a drawer would have no
          dimmed ground and its buttons could not be pressed. This one sits above them (110, as the select and popover do), with
          its own ground, and a press on it closes the dialog as a press on the kit's own would. */}
      {createPortal(<div aria-hidden="true" className="fixed inset-0 z-[100] bg-scrim" data-document-capture-scrim="" />, document.body)}
      <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent
          showCloseButton={false}
          data-document-capture-dialog={mode}
          className="z-[110] max-h-[calc(100dvh-1.5rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 overflow-hidden p-4 sm:max-w-xl sm:p-5"
          onClick={stopHere}
          onKeyDown={stopHere}
          onCloseAutoFocus={(event) => {
            const opener = returnFocusTo();
            if (!opener) return;
            event.preventDefault();
            opener.focus({ preventScroll: true });
          }}
        >
          <DialogHeader className="pe-12 text-start">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="icon" className="absolute end-2 top-2 size-11">
                <X aria-hidden="true" />
                <span className="sr-only">{closeLabel}</span>
              </Button>
            </DialogClose>
          </DialogHeader>

          {/* Padded and pulled back out by the same 12 px: a corner at the picture's edge has half its handle outside the picture, and the scrolling box must not cut it. */}
          <div className="-m-3 min-h-0 space-y-3 overflow-x-hidden overflow-y-auto p-3">
            {adjusting ? (
              <>
                <CornerEditor src={shot.url} width={shot.width} height={shot.height} corners={corners} invalid={!valid} onChange={setCorners} />
                {valid ? (
                  <p role="status" className="text-small text-ink-2">
                    {found === null ? t("scan.finding") : found ? t("scan.found") : t("scan.notFound")}
                  </p>
                ) : (
                  <p role="alert" className="text-small text-destructive">
                    {t("scan.cornersCross")}
                  </p>
                )}
              </>
            ) : reviewing ? (
              // eslint-disable-next-line @next/next/no-img-element -- a picture in this tab's memory: the optimizer cannot read it
              <img src={shot.url} alt={t("camera.photoAlt")} className="mx-auto block max-w-full rounded-control object-contain" style={{ maxHeight: STAGE_HEIGHT }} />
            ) : full ? (
              <p role="status" className="text-small text-ink-2">
                {t("scan.full")}
              </p>
            ) : (
              <CameraStage setVideo={setVideo} running={running} failure={failure} onChooseFile={() => picker.current?.click()} />
            )}

            {scan && !shot ? (
              <>
                {pages.length > 0 ? (
                  <ol aria-label={t("scan.pages")} className="grid gap-2">
                    {pages.map((page, at) => (
                      <li key={page.id} className="flex items-center gap-3 rounded-control border border-border p-2">
                        {/* eslint-disable-next-line @next/next/no-img-element -- a picture in this tab's memory */}
                        <img src={page.url} alt="" className="h-16 w-12 shrink-0 rounded-sm bg-muted object-contain" />
                        <span className="min-w-0 flex-1 text-small">{t("scan.page", { n: at + 1 })}</span>
                        <Button type="button" variant="ghost" size="icon" className="size-11" disabled={working} aria-label={t("scan.turnPage", { n: at + 1 })} onClick={() => void turn(page, (turned) => setPages((all) => all.map((each) => (each.id === page.id ? { ...turned, id: page.id } : each))))}>
                          <RotateCw aria-hidden="true" />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" className="size-11" disabled={working} aria-label={t("scan.removePage", { n: at + 1 })} onClick={() => removePage(page)}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ol>
                ) : null}
                {/* Not beside pages already taken: a file chosen then would take their place. */}
                {failure || pages.length > 0 ? null : (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border pt-3">
                    <p className="min-w-0 flex-1 basis-48 text-small text-ink-2">{t("scan.scannerFile")}</p>
                    <Button type="button" variant="secondary" className="pointer-coarse:h-11" onClick={() => picker.current?.click()}>
                      {t("camera.chooseFile")}
                    </Button>
                  </div>
                )}
              </>
            ) : null}
            {problem ? (
              <p role="alert" className="text-small text-destructive">
                {problem}
              </p>
            ) : null}
            {working ? (
              <p role="status" className="text-small text-ink-2">
                {t("scan.working")}
              </p>
            ) : null}
            <input
              ref={picker}
              type="file"
              accept={DOCUMENT_ACCEPT}
              multiple={multiple}
              className="hidden"
              tabIndex={-1}
              aria-hidden="true"
              data-document-capture-picker=""
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = "";
                if (files.length > 0) onPicked(files);
              }}
            />
          </div>

          {actions ? <DialogFooter className="flex-row flex-wrap justify-end gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
            {adjusting ? (
              <>
                <Button type="button" variant="secondary" size="lg" disabled={working} onClick={retake}>
                  {t("camera.again")}
                </Button>
                <Button type="button" size="lg" loading={working} disabled={!valid} onClick={() => void addPage()}>
                  {t("scan.addPage")}
                </Button>
              </>
            ) : reviewing ? (
              <>
                <Button type="button" variant="ghost" size="icon" className="size-11 !flex-none" disabled={working} aria-label={t("camera.turn")} onClick={() => void turn(shot, setShot)}>
                  <RotateCw aria-hidden="true" />
                </Button>
                <Button type="button" variant="secondary" size="lg" disabled={working} onClick={retake}>
                  {t("camera.again")}
                </Button>
                <Button type="button" size="lg" disabled={working} onClick={sendPhoto}>
                  {t("camera.use")}
                </Button>
              </>
            ) : (
              <>
                {full || failure ? null : (
                  <Button type="button" variant={pages.length > 0 ? "secondary" : "default"} size="lg" disabled={!running} onClick={() => void take()}>
                    {scan ? t("scan.takePage", { n: pages.length + 1 }) : t("camera.take")}
                  </Button>
                )}
                {scan && pages.length > 0 ? (
                  <Button type="button" size="lg" loading={working} onClick={() => void sendPages()}>
                    {t("scan.usePages", { count: pages.length })}
                  </Button>
                ) : null}
              </>
            )}
          </DialogFooter> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
