/**
 * Tells a hardware barcode scanner apart from a person at the keyboard
 * (main-app's lib/pos/hardware-scanner.ts). To the browser a USB or Bluetooth
 * scanner is a keyboard: it types the code a few milliseconds per character
 * and presses Enter. Speed gives it away, so the register can read a scan
 * wherever focus happens to be — and never binds bare Enter itself.
 */

/** A longer pause ends the burst, and the next key starts a new one. */
const MAX_KEY_GAP_MS = 100;
/** The average time per key a burst must stay under (Bluetooth scanners send in packets). */
const MAX_AVERAGE_KEY_MS = 50;
/** Shorter bursts are left alone. */
const MIN_CODE_LENGTH = 4;

export type ScanKeyResult =
  /** Not part of a scan, or not yet provably so. Let the key through. */
  | { type: "pass" }
  /** A character arriving at scanner speed in the middle of a burst. */
  | { type: "burst" }
  /** The Enter that ends a scan, with the code that came before it. */
  | { type: "scan"; code: string };

export type ScanKey = Pick<KeyboardEvent, "key" | "timeStamp" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing">;

const PASS: ScanKeyResult = { type: "pass" };
const BURST: ScanKeyResult = { type: "burst" };

export function createScanDetector() {
  let buffer = "";
  let startedAt = 0;
  let lastKeyAt = 0;

  const reset = () => {
    buffer = "";
  };

  const push = (event: ScanKey): ScanKeyResult => {
    // A scanner holds Shift for capital letters; it sends no other modifier.
    if (event.key === "Shift") return PASS;
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) {
      reset();
      return PASS;
    }
    const continues = buffer !== "" && event.timeStamp - lastKeyAt <= MAX_KEY_GAP_MS;
    if (event.key === "Enter") {
      const code = buffer;
      reset();
      const isScan = continues && code.length >= MIN_CODE_LENGTH && (event.timeStamp - startedAt) / code.length <= MAX_AVERAGE_KEY_MS;
      return isScan ? { type: "scan", code } : PASS;
    }
    // Arrows, Tab, function keys: no code contains them.
    if (event.key.length !== 1) {
      reset();
      return PASS;
    }
    if (!continues) {
      // A first character proves nothing yet, so it passes.
      buffer = event.key;
      startedAt = event.timeStamp;
      lastKeyAt = event.timeStamp;
      return PASS;
    }
    buffer += event.key;
    lastKeyAt = event.timeStamp;
    return (event.timeStamp - startedAt) / (buffer.length - 1) <= MAX_AVERAGE_KEY_MS ? BURST : PASS;
  };

  return { push, reset };
}
