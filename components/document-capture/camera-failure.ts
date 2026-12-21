/**
 * POS-167 (D-872), hotel port T4: why the camera did not start, as posmic's components/pos/use-barcode-camera.ts says it (posify's
 * barcode camera keeps its own words). `blocked`: the browser or the site refused. `notFound`: no camera. `busy`: another app holds
 * it. `unavailable`: this browser cannot. `stopped`: it was running and ended.
 */
export type CameraFailure = "blocked" | "notFound" | "busy" | "unavailable" | "stopped";

export function cameraFailureOf(err: unknown): CameraFailure {
  const name = (err as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "blocked";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "notFound";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "unavailable";
}
