"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCloseLabel } from "@/hooks/use-close-label";

const stopHere = (event: { stopPropagation: () => void }) => event.stopPropagation();

/**
 * POS-167 (D-871): a guest's paper shown from memory: a picture fitted to the screen, or a PDF in a frame with a way to open it in a
 * tab of its own (phones draw no PDF in a frame). The bytes came with the Open press and are not kept: the address made for them is
 * let go as the viewer closes, and the panel drops the file with it. Loaded only when a paper is opened.
 *
 * It opens above a sheet and a confirm, with a ground of its own (as capture-dialog.tsx does), and closing it closes only itself.
 */
export function PaperViewer({ title, blob, onClose }: { title: string; blob: Blob; onClose: () => void }) {
  const t = useTranslations("hotelPapers");
  const closeLabel = useCloseLabel();
  const [url, setUrl] = useState<string | null>(null);
  const isPdf = blob.type === "application/pdf";

  useEffect(() => {
    const made = URL.createObjectURL(blob);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob]);

  return (
    <>
      {createPortal(<div aria-hidden="true" className="fixed inset-0 z-[100] bg-scrim" data-paper-viewer-scrim="" />, document.body)}
      <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent showCloseButton={false} data-paper-viewer="" className="z-[110] max-h-[calc(100dvh-1.5rem)] grid-rows-[auto_minmax(0,1fr)] gap-3 overflow-hidden p-4 sm:max-w-3xl sm:p-5" onClick={stopHere} onKeyDown={stopHere}>
          <DialogHeader className="pe-12 text-start">
            <DialogTitle className="break-words">{title}</DialogTitle>
            <DialogDescription className="sr-only">{title}</DialogDescription>
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="icon" className="absolute end-2 top-2 size-11">
                <X aria-hidden="true" />
                <span className="sr-only">{closeLabel}</span>
              </Button>
            </DialogClose>
          </DialogHeader>
          <div className="min-h-0 space-y-3 overflow-auto">
            {url ? (
              isPdf ? (
                <>
                  <iframe src={url} title={title} className="h-[70dvh] w-full rounded-control border border-border max-sm:hidden" />
                  <p className="text-small text-ink-2 sm:hidden">{t("viewer.pdfHere")}</p>
                  <Button asChild variant="secondary">
                    <a href={url} target="_blank" rel="noopener noreferrer">
                      {t("viewer.newTab")}
                    </a>
                  </Button>
                </>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element -- a picture in this tab's memory: the optimizer cannot read it
                <img src={url} alt={title} className="mx-auto block max-h-[calc(100dvh-9rem)] max-w-full rounded-control object-contain" />
              )
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
