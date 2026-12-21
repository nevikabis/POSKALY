"use client";

import { useTranslations } from "next-intl";
import { Camera } from "@/components/icons/i/camera";
import { Button } from "@/components/ui/button";
import type { CameraFailure } from "./camera-failure";
import { STAGE_HEIGHT } from "@/components/document-capture/stage";

/**
 * POS-167 (D-872): what the dialog shows of the camera: the live picture, whole inside its box (never cropped, never mirrored, so
 * words read the right way round), or why there is none and the way on: a file instead. The stream itself is
 * use-camera-stream.ts's; this only draws.
 */
export function CameraStage({ setVideo, running, failure, onChooseFile }: { setVideo: (element: HTMLVideoElement | null) => void; running: boolean; failure: CameraFailure | null; onChooseFile: () => void }) {
  const t = useTranslations("documentCapture.camera");
  if (failure) {
    return (
      <div role="alert" className="grid justify-items-center gap-3 rounded-control bg-muted px-4 py-8 text-center" data-camera-failed={failure}>
        <Camera aria-hidden="true" className="size-6 text-ink-2 opacity-60" />
        <p className="max-w-sm text-small text-pretty text-ink-2">{t(failure === "blocked" ? "blocked" : failure === "notFound" ? "notFound" : "failed")}</p>
        <Button type="button" variant="secondary" className="pointer-coarse:h-11" onClick={onChooseFile}>
          {t("chooseFile")}
        </Button>
      </div>
    );
  }
  return (
    <div className="relative mx-auto aspect-[4/3] w-full overflow-hidden rounded-control bg-media-bg" style={{ maxHeight: STAGE_HEIGHT }}>
      <video ref={setVideo} playsInline muted aria-label={t("viewLabel")} className="size-full object-contain" />
      {running ? null : (
        <p role="status" className="absolute inset-0 grid place-items-center text-small text-on-media">
          {t("starting")}
        </p>
      )}
    </div>
  );
}
