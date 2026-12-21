"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Camera } from "@/components/icons/i/camera";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { ScanLine } from "@/components/icons/i/scan-line";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

type BarcodeDetectorResult = { rawValue?: string };
type BarcodeDetectorInstance = { detect: (source: HTMLVideoElement) => Promise<BarcodeDetectorResult[]> };
type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => BarcodeDetectorInstance;
type ScannerControls = { stop: () => void };

type BarcodeCameraDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScan: (code: string, source: "camera") => void;
  isResolving?: boolean;
};

const BARCODE_FORMATS = ["aztec", "code_128", "code_39", "code_93", "codabar", "data_matrix", "ean_13", "ean_8", "itf", "pdf417", "qr_code", "upc_a", "upc_e"];

function getBarcodeDetector() {
  return (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
}

function cameraErrorKey(err: unknown): "blocked" | "notFound" | "busy" | "generic" {
  const name = (err as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "blocked";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "notFound";
  if (name === "NotReadableError") return "busy";
  return "generic";
}

/** Scan with the device camera: the browser's BarcodeDetector, else ZXing (main-app's barcode-camera-dialog). */
export function BarcodeCameraDialog({ open, onOpenChange, onScan, isResolving }: BarcodeCameraDialogProps) {
  const t = useTranslations("pos.camera");
  // Held in state: the <video> renders inside a portalled DialogContent, so a ref is still null when a start effect keyed on `open` fires.
  const [videoEl, setVideoEl] = React.useState<HTMLVideoElement | null>(null);
  const lastScanRef = React.useRef<{ code: string; at: number } | null>(null);
  const [mode, setMode] = React.useState<"native" | "zxing" | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);

  const onScanRef = React.useRef(onScan);
  React.useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const emitScan = React.useCallback((code: string) => {
    const trimmed = code.trim();
    if (!trimmed) return;
    const now = Date.now();
    const last = lastScanRef.current;
    if (last && last.code === trimmed && now - last.at < 900) return;
    lastScanRef.current = { code: trimmed, at: now };
    onScanRef.current(trimmed, "camera");
  }, []);

  React.useEffect(() => {
    if (!open || !videoEl) return;
    const video = videoEl;
    let stopped = false;
    let frameId = 0;
    const acquired: { stream: MediaStream | null; controls: ScannerControls | null } = { stream: null, controls: null };
    const release = () => {
      acquired.controls?.stop();
      acquired.controls = null;
      acquired.stream?.getTracks().forEach((track) => track.stop());
      acquired.stream = null;
      video.srcObject = null;
    };

    async function startNativeScanner(Detector: BarcodeDetectorConstructor) {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      acquired.stream = stream;
      if (stopped) return release();
      video.srcObject = stream;
      await video.play();
      if (stopped) return release();
      const detector = new Detector({ formats: BARCODE_FORMATS });
      setMode("native");
      const scanFrame = async () => {
        if (stopped) return;
        try {
          const results = await detector.detect(video);
          const code = results.find((result) => result.rawValue)?.rawValue;
          if (code) emitScan(code);
        } catch {
          // Keep the loop alive; individual frames can fail on motion.
        }
        if (stopped) return;
        frameId = window.requestAnimationFrame(scanFrame);
      };
      frameId = window.requestAnimationFrame(scanFrame);
    }

    async function startZxingScanner() {
      const { BrowserMultiFormatReader } = await import("@zxing/browser");
      if (stopped) return;
      const reader = new BrowserMultiFormatReader();
      const controls = await reader.decodeFromVideoDevice(undefined, video, (result) => {
        const code = result?.getText();
        if (code) emitScan(code);
      });
      acquired.controls = controls;
      if (stopped) return release();
      setMode("zxing");
    }

    async function start() {
      setError(null);
      setMode(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(t("errors.unavailable"));
        return;
      }
      try {
        const Detector = getBarcodeDetector();
        if (Detector) {
          try {
            await startNativeScanner(Detector);
            return;
          } catch {
            if (stopped) return;
            release();
          }
        }
        await startZxingScanner();
      } catch (err) {
        if (stopped) return;
        release();
        setError(t(`errors.${cameraErrorKey(err)}`));
      }
    }

    void start();
    return () => {
      stopped = true;
      if (frameId) window.cancelAnimationFrame(frameId);
      release();
      setMode(null);
      setError(null);
    };
  }, [attempt, emitScan, open, videoEl, t]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-4 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ScanLine className="h-5 w-5" />
            {t("title")}
          </DialogTitle>
          <DialogDescription>{mode === "native" ? t("native") : mode === "zxing" ? t("zxing") : error ? t("unavailable") : t("starting")}</DialogDescription>
        </DialogHeader>
        <div className="relative overflow-hidden rounded-md border bg-black aspect-[4/3]">
          <video ref={setVideoEl} muted playsInline className="h-full w-full object-cover" />
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="h-36 w-56 rounded-md border-2 border-white/80 shadow-[0_0_0_999px_rgba(0,0,0,0.28)]" />
          </div>
          <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground">
            {isResolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
            {isResolving ? t("resolving") : t("ready")}
          </div>
        </div>
        {error ? (
          <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <TriangleAlert className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          {error ? (
            <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
              <RotateCcw className="h-4 w-4" />
              {t("tryAgain")}
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("close")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
