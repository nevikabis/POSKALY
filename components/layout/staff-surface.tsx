"use client";

import { useLayoutEffect } from "react";
import { useAppSettings } from "@/stores/app-settings";

/**
 * Marks the signed-in screens (the back office and the web till) as the staff surface: they wear the business's accent,
 * where a page a customer opens wears its brand colour (SettingsApplier reads the mark; lib/branding/look.ts). Drawn once in
 * the signed-in layout; leaving it, the mark goes back to the customer pages' own.
 */
export function StaffSurface() {
  const setSurface = useAppSettings((state) => state.setSurface);
  // Before the first paint, so a signed-in screen is never drawn in the brand colour for a moment.
  useLayoutEffect(() => {
    setSurface("staff");
    return () => setSurface("customer");
  }, [setSurface]);
  return null;
}
