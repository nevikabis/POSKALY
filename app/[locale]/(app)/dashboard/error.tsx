"use client";

import { useEffect, useTransition } from "react";
import { useTranslations } from "next-intl";
import { RotateCw } from "@/components/icons/i/rotate-cw";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/hooks/use-locale-navigation";
import { cn } from "@/lib/utils";

/**
 * The dashboard when the page itself could not be read (its widgets fail one
 * by one, in place: components/dashboard/widget-boundary.tsx). The sidebar
 * and the top bar stay; "Try again" reads the page afresh.
 */
export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations();
  const router = useRouter();
  const [retrying, startRetry] = useTransition();

  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center py-10" data-testid="dashboard-error">
      <div role="alert" className="rounded-card border-border bg-card shadow-card w-full max-w-md border">
        <EmptyState
          kind="empty"
          icon={<TriangleAlert />}
          tone="warning"
          title={t("errors.serverError")}
          description={
            <>
              {t("errors.serverErrorDescription")}
              {error.digest ? <span className="rounded-control bg-subtle text-caption text-ink-3 mt-3 block px-2 py-1 font-mono">{error.digest}</span> : null}
            </>
          }
          primary={
            <Button
              type="button"
              variant="primary"
              disabled={retrying}
              onClick={() =>
                startRetry(() => {
                  router.refresh();
                  reset();
                })
              }
            >
              <RotateCw className={cn("size-4", retrying && "animate-spin")} aria-hidden />
              {t("common.tryAgain")}
            </Button>
          }
        />
      </div>
    </div>
  );
}
