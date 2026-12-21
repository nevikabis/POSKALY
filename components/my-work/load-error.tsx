"use client";

import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { IdCard } from "@/components/icons/i/id-card";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError } from "@/lib/api/client";

/** Every My work read finds the person's HR file first, and the server answers 404 when they have none. */
export const isMissingHrFile = (failure: unknown): boolean => failure instanceof ApiClientError && failure.status === 404;

/**
 * What a My work tab shows when its read fails: a login with no HR file gets the next step (who adds it), any other
 * failure says what the server said. Both are the kit's `EmptyState`, so no tab draws a bare bordered line.
 */
export function MyWorkLoadError({ message, noFile }: { message: string; noFile: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return noFile ? (
    <EmptyState
      kind="empty"
      icon={<IdCard />}
      title={tSafe("myWork.noFile.title", "You have no HR file yet")}
      description={tSafe("myWork.noFile.description", "A manager adds it under Employees. Your shifts, hours and pay show here once it exists.")}
    />
  ) : (
    <EmptyState kind="error" title={message} />
  );
}
