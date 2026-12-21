"use client";

import { useShell } from "@/components/shell/shell-provider";

/**
 * Clinic port D (posmic CLN-D, D-944): the business type the till words itself for. The shell names it where the page handed it;
 * the till itself may only hold the type's open features, so a till with `clinic.records` open is a clinic's.
 */
export function useTillIndustry(): string | undefined {
  const shell = useShell();
  return shell.industry ?? (shell.features.includes("clinic.records") ? "clinic" : undefined);
}
