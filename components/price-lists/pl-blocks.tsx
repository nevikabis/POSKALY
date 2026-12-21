"use client";

import { Button } from "@/components/restaurant/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { usePlText } from "./pl-text";

export function TableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2 rounded-card border border-border bg-card p-4" aria-busy="true">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-11 w-full" />
      ))}
    </div>
  );
}

export function ErrorBlock({ message, onRetry, title }: { message?: string; onRetry: () => void; title?: string }) {
  const pt = usePlText();
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-body text-status-danger-ink">
      <span>{message || title || pt("common.loadFailed", "This did not load.")}</span>
      <Button variant="secondary" size="sm" onClick={onRetry}>
        {pt("common.retry", "Retry")}
      </Button>
    </div>
  );
}
