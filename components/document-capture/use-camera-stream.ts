"use client";

import { useEffect, useState } from "react";
import { cameraFailureOf, type CameraFailure } from "./camera-failure";

/** Shows a stream in a <video>, or lets go of it. */
function show(video: HTMLVideoElement, stream: MediaStream | null) {
  video.srcObject = stream;
}

/**
 * POS-167 (D-872): the camera in a <video>, for as long as `active` is true. It asks for the back camera where there is one, and
 * lets every track go the moment `active` turns false, the element goes or the dialog does (the camera's light goes out).
 */
export function useCameraStream(video: HTMLVideoElement | null, active: boolean): { running: boolean; failure: CameraFailure | null } {
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<CameraFailure | null>(null);

  useEffect(() => {
    if (!video || !active) return;
    let stream: MediaStream | null = null;
    let left = false;
    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("unavailable");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 2560 }, height: { ideal: 1920 } }, audio: false });
        if (left) return stream.getTracks().forEach((track) => track.stop());
        show(video, stream);
        await video.play();
        if (!left) setRunning(true);
      } catch (error) {
        if (!left) setFailure(cameraFailureOf(error));
      }
    };
    void start();
    return () => {
      left = true;
      stream?.getTracks().forEach((track) => track.stop());
      show(video, null);
      setRunning(false);
    };
  }, [video, active]);

  return { running, failure };
}
