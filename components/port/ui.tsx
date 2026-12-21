"use client";

import * as React from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Badge as PosifyBadge } from "@/components/ui/badge";
import { Button as PosifyButton } from "@/components/ui/button";
import { Label as PosifyLabel } from "@/components/ui/label";
import { formatCurrency } from "@/lib/intl/money";

/**
 * BT port: posmic's UI kit (packages/ui) on top of Posify's components, for the screens a wave ports: the variants and
 * props posmic's Button, Label and Badge have and Posify's lack, and the few names Posify does not export.
 */

type PosifyButtonProps = React.ComponentProps<typeof PosifyButton>;
type PosmicVariant = "primary" | "quiet" | "destructive-quiet" | NonNullable<PosifyButtonProps["variant"]>;

export type ButtonProps = Omit<PosifyButtonProps, "variant"> & { variant?: PosmicVariant | null; loading?: boolean };

const VARIANT: Record<string, PosifyButtonProps["variant"]> = { primary: "default", quiet: "ghost", "destructive-quiet": "ghost" };

export function Button({ variant, loading, disabled, children, ...props }: ButtonProps) {
  const mapped = variant ? (VARIANT[variant] ?? (variant as PosifyButtonProps["variant"])) : undefined;
  // asChild: Slot takes exactly one child, so no spinner beside it.
  if (props.asChild) {
    return (
      <PosifyButton variant={mapped} disabled={disabled || loading} {...props}>
        {children}
      </PosifyButton>
    );
  }
  return (
    <PosifyButton variant={mapped} disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
      {children}
    </PosifyButton>
  );
}

export function PlainButton(props: React.ComponentProps<"button">) {
  return <button data-slot="plain-button" {...props} />;
}

export function Label({ required, children, ...props }: React.ComponentProps<typeof PosifyLabel> & { required?: boolean }) {
  return (
    <PosifyLabel {...props}>
      {children}
      {required ? (
        <span className="text-destructive" aria-hidden>
          *
        </span>
      ) : null}
    </PosifyLabel>
  );
}

type PosifyBadgeProps = React.ComponentProps<typeof PosifyBadge>;
const BADGE: Record<string, PosifyBadgeProps["variant"]> = { success: "default", neutral: "secondary", warning: "outline", info: "secondary" };

export function Badge({ variant, ...props }: Omit<PosifyBadgeProps, "variant"> & { variant?: string | null }) {
  return <PosifyBadge variant={variant ? (BADGE[variant] ?? (variant as PosifyBadgeProps["variant"])) : undefined} {...props} />;
}

export const TABS_LIST_CLASS = "bg-muted text-ink-2 inline-flex h-11 w-fit max-w-full items-center justify-center gap-0.5 rounded-full p-1";
export const TABS_TRIGGER_CLASS =
  "group/tab text-ink-2 hover:text-foreground data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-e1 inline-flex h-full min-h-0 flex-1 items-center justify-center gap-2 rounded-full border border-transparent px-3 text-small font-medium whitespace-nowrap outline-none disabled:pointer-events-none [&_svg]:shrink-0";

export function formatMoneyOf(amount: number, currency: string | null | undefined): string {
  const code = currency?.trim();
  if (code) return formatCurrency(amount, code);
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number.isFinite(amount) ? amount : 0);
}
