"use client";

import { useState, type ReactNode } from "react";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * The overview's "Store is open" (dashboard v3): a pill that opens the
 * store's state and the viewer's own shift — its way back to the till and,
 * for a drawer left from an earlier day, the warning to count and close it,
 * with the pill marked amber until they do. The shift's rows are drawn on
 * the server and passed in.
 */
export function StoreStatusDialog({
  open,
  label,
  detail,
  attention,
  shiftTitle,
  drawersLink,
  children,
}: {
  /** Any drawer open at the branches shown. */
  open: boolean;
  label: string;
  /** "2 of 3 drawers open". */
  detail: string;
  /** Said when the viewer's own drawer was left open from an earlier day; empty otherwise. */
  attention: string;
  shiftTitle: string;
  drawersLink: string;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setShown(true)}
        aria-haspopup="dialog"
        title={attention || detail}
        className="group focus-visible:ring-ring/50 shrink-0 rounded-full focus-visible:ring-[3px] focus-visible:outline-none"
        data-testid="dashboard-store"
      >
        {/* The phone's dot chip on the Overview hero (W6-T1, light since 24 Nov): green dot while a drawer is open, grey when none is. */}
        <Badge
          variant="chip"
          dot={open ? "success" : "neutral"}
          className={cn(
            "text-small text-ink group-hover:bg-subtle h-8 gap-2 px-3 transition-colors",
            attention && "border-status-warning",
          )}
        >
          {label}
          {attention ? (
            <span className="bg-status-warning size-2 rounded-full" data-testid="dashboard-store-attention">
              <span className="sr-only">{attention}</span>
            </span>
          ) : null}
        </Badge>
      </button>
      <Dialog open={shown} onOpenChange={setShown}>
        <DialogContent className="sm:max-w-xl" data-testid="dashboard-store-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className={cn("size-2.5 rounded-full", open ? "bg-status-success ring-status-success-soft ring-[3px]" : "bg-status-neutral")} aria-hidden />
              {label}
            </DialogTitle>
            <DialogDescription>{detail}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-caption text-ink-3 font-medium">{shiftTitle}</p>
            {children}
          </div>
          <Link
            href="/sales/register-sessions?status=open"
            onClick={() => setShown(false)}
            className="text-small text-action-ink inline-flex items-center gap-1 self-start font-medium hover:underline"
          >
            {drawersLink}
            <ArrowRight className="size-3.5 rtl:-scale-x-100" aria-hidden />
          </Link>
        </DialogContent>
      </Dialog>
    </>
  );
}
