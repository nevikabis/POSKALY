"use client";

import { toast } from "@/components/ui/toast-notification";
import { PERMISSION_LABELS, permissionLabelKey } from "@/lib/access/permission-labels";
import type { UnmetDependency } from "@/lib/access/permission-dependencies";

type FallbackTranslate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

/**
 * The warning a role save answers (roles review 6): the keys that do nothing
 * as saved. A save goes through either way; this only says so.
 */
export function toastUnmetDependencies(warnings: readonly UnmetDependency[] | undefined, tSafe: FallbackTranslate, locale?: string) {
  if (!warnings?.length) return;
  const labels = warnings.map(({ key }) => tSafe(permissionLabelKey(key), PERMISSION_LABELS[key] ?? key));
  let keys: string;
  try {
    keys = new Intl.ListFormat(locale, { type: "conjunction" }).format(labels);
  } catch {
    keys = labels.join(", ");
  }
  toast.warning(tSafe("roles.grid.savedWithUnmet", "Saved, but these do nothing yet: {keys}", { keys }));
}
