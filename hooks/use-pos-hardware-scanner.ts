"use client";

import { useEffect, useEffectEvent, type RefObject } from "react";
import { createScanDetector } from "@/lib/pos/hardware-scanner";

interface UsePOSHardwareScannerOptions {
  /** Off while there is no terminal to scan into (the register is locked). */
  enabled: boolean;
  /** The product search box: a scan typed into it still counts as a scan. */
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** Called once per scan. `inSearch` means the code landed in the search box and is still there. */
  onScan: (code: string, inSearch: boolean) => void;
}

function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable;
}

/**
 * Reads a hardware barcode scanner wherever focus is on the POS screen
 * (main-app's hook; memory `pos-hardware-scanner-focus-bug`). A scanner types
 * the code and presses Enter; with focus on a button, that Enter used to
 * click it again. Text fields are left to themselves except the search box;
 * elsewhere every character after the first and the Enter that ends the scan
 * are swallowed, so no button, shortcut or dialog acts on them.
 */
export function usePOSHardwareScanner({ enabled, searchInputRef, onScan }: UsePOSHardwareScannerOptions) {
  const handleScan = useEffectEvent(onScan);

  useEffect(() => {
    if (!enabled) return;
    const detector = createScanDetector();
    const onKeyDown = (event: KeyboardEvent) => {
      const inSearch = searchInputRef.current !== null && event.target === searchInputRef.current;
      if (!inSearch && isTextField(event.target)) {
        detector.reset();
        return;
      }
      const result = detector.push(event);
      if (result.type === "pass") return;
      if (result.type === "burst") {
        if (!inSearch) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      handleScan(result.code, inSearch);
    };
    // Capture phase on window runs ahead of every other key handler.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, searchInputRef]);
}
