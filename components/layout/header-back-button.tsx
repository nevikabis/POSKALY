"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/hooks/use-locale-navigation";
import { confirmLeaveSettings } from "@/components/settings/settings-leave-check";
import { startNavigationProgress } from "@/components/layout/navigation-progress";
import { nextBackTrail } from "@/lib/navigation/back-trail";
import { cn } from "@/lib/utils";

/** The pages this tab has shown, oldest first; a reload starts it afresh. */
let trail: string[] = [];

/**
 * Records every page the header is shown on. Renders nothing; kept apart from
 * the button because the dashboard, which has no button, is still a page to
 * come back to.
 */
export function BackTrailRecorder({ path }: { path: string }) {
  const search = useSearchParams()?.toString() ?? "";

  React.useEffect(() => {
    trail = nextBackTrail(trail, search ? `${path}?${search}` : path);
  }, [path, search]);

  return null;
}

interface HeaderBackButtonProps {
  /** Where to go when this tab has no earlier page (`backFallbackHref`). */
  fallbackHref: string;
  className?: string;
}

/**
 * The header's back arrow, between the sidebar button and the search: to the
 * page this one was opened from, with the filters it had then.
 */
export function HeaderBackButton({ fallbackHref, className }: HeaderBackButtonProps) {
  const t = useTranslations("common");
  const router = useRouter();

  const goBack = async () => {
    const target = trail.at(-2) ?? fallbackHref;
    // A push is no link click, so a settings page with unsaved edits is
    // asked here rather than by its own link guard.
    if (!(await confirmLeaveSettings(target))) return;
    startNavigationProgress();
    router.push(target);
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("size-9 text-muted-foreground hover:text-action-ink", className)}
      onClick={() => void goBack()}
      aria-label={t("back")}
      title={t("back")}
    >
      <ArrowLeft className="h-5 w-5 rtl:-scale-x-100" aria-hidden />
    </Button>
  );
}
