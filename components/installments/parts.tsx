"use client";

import type { ReactNode } from "react";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { Lock } from "@/components/icons/i/lock";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/common/empty-state";
import { PageShell } from "@/components/common/page-shell";
import { useSay } from "./format";

/**
 * CG3 W3-T2: the shared small parts of the installment screens: page frame, load error, label/value row, banner.
 * W5: the frame is the shell's (`PageShell`, B1): a form or settings page (760 or less) is the form width, every other
 * page the full list or record width; none picks a width or a padding of its own.
 */
export function PageFrame({ children, width = 1200, testid }: { children: ReactNode; width?: number; testid?: string }) {
  return (
    <PageShell width={width <= 760 ? "form" : "list"} {...(testid ? { "data-testid": testid } : {})}>
      {children}
    </PageShell>
  );
}

/** A failed read: 403 is the forbidden state, anything else a retry. */
export function LoadError({ message, status, onRetry, what }: { message: string; status?: number; onRetry?: () => void; what: string }) {
  const say = useSay();
  if (status === 403) {
    return <EmptyState kind="forbidden" icon={<Lock />} title={say("noAccess", "You do not have access to {page}", { page: what })} description={say("noAccessHelp", "Ask an owner or administrator for the installments permission.")} />;
  }
  return (
    <EmptyState
      kind="empty"
      icon={<CircleAlert />}
      tone="danger"
      title={say("loadFailed", "Could not load {what}", { what })}
      description={message || undefined}
      primary={onRetry ? <Button variant="outline" onClick={onRetry}>{say("retry", "Retry")}</Button> : undefined}
    />
  );
}

export function Row({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-body">
      <dt className="text-ink-2">{label}</dt>
      <dd className="text-end tabular-nums">{value}</dd>
    </div>
  );
}

const TONES = {
  info: "border-status-info-line bg-status-info-soft text-status-info-ink",
  warning: "border-status-warning-line bg-status-warning-soft text-status-warning-ink",
  danger: "border-status-danger-line bg-status-danger-soft text-status-danger-ink",
  success: "border-status-success-line bg-status-success-soft text-status-success-ink",
} as const;

export function Banner({ tone, children, action }: { tone: keyof typeof TONES; children: ReactNode; action?: ReactNode }) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={`flex flex-wrap items-center justify-between gap-3 rounded-control border px-4 py-3 text-small ${TONES[tone]}`}>
      <span>{children}</span>
      {action}
    </div>
  );
}

export function Card({ title, children, action, className }: { title?: ReactNode; children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <section className={`space-y-3 rounded-card border border-border bg-card p-5 shadow-card ${className ?? ""}`}>
      {title || action ? (
        <div className="flex items-center justify-between gap-2">
          {title ? <h2 className="text-title-2">{title}</h2> : <span />}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}
