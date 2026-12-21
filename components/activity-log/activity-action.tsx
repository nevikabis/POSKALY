"use client";

import { Ban } from "@/components/icons/i/ban";
import { BadgeCheck } from "@/components/icons/i/badge-check";
import { CheckCircle } from "@/components/icons/i/check-circle";
import { CircleDot } from "@/components/icons/i/circle-dot";
import { CreditCard } from "@/components/icons/i/credit-card";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { KeyRound } from "@/components/icons/i/key-round";
import { Layers } from "@/components/icons/i/layers";
import { LockKeyhole } from "@/components/icons/i/lock-keyhole";
import { LogIn } from "@/components/icons/i/log-in";
import { LogOut } from "@/components/icons/i/log-out";
import { OctagonAlert } from "@/components/icons/i/octagon-alert";
import { PauseCircle } from "@/components/icons/i/pause-circle";
import { PlusCircle } from "@/components/icons/i/plus-circle";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Send } from "@/components/icons/i/send";
import { Shield } from "@/components/icons/i/shield";
import { ShieldAlert } from "@/components/icons/i/shield-alert";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { ShieldX } from "@/components/icons/i/shield-x";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { Upload } from "@/components/icons/i/upload";
import { UserCog } from "@/components/icons/i/user-cog";
import { XCircle } from "@/components/icons/i/x-circle";
import type { LucideIcon } from "@/components/icons/types";
import { Badge } from "@/components/ui/badge";
import { useActivityLabels } from "@/components/activity-log/activity-labels";
import { cn } from "@/lib/utils";

/**
 * How an audit action is drawn, in one place.
 *
 * An action is never shown by colour alone: the badge carries an icon and its
 * name, so a red "Sign-in failed" and a red "Deleted" are told apart without
 * seeing red. One icon per event class: money moving (payment, refund) has to
 * be distinguishable at a glance from an ordinary field edit.
 *
 * Keyed on the stored string and not on `AuditAction`: an action added to
 * `config/audit.config.ts` renders with the fallback until it gets a line here,
 * rather than failing to compile or drawing nothing.
 */

type BadgeVariant = "default" | "outline" | "secondary" | "destructive";

interface ActionStyle {
  icon: LucideIcon;
  variant: BadgeVariant;
  /** Extra classes for the badge, where its variant is not the colour wanted. */
  badgeClassName?: string;
}

const ACTION_STYLES: Record<string, ActionStyle> = {
  CREATE: { icon: PlusCircle, variant: "default" },
  UPDATE: { icon: FileText, variant: "secondary" },
  DELETE: { icon: XCircle, variant: "destructive" },
  LOGIN: { icon: LogIn, variant: "outline" },
  LOGOUT: { icon: LogOut, variant: "outline" },
  LOGIN_FAILED: { icon: ShieldX, variant: "destructive" },
  PASSWORD_CHANGE: { icon: KeyRound, variant: "secondary" },
  PASSWORD_RESET: { icon: LockKeyhole, variant: "secondary" },
  TWO_FACTOR_CHANGE: { icon: ShieldCheck, variant: "secondary" },
  SETTINGS_CHANGE: { icon: SlidersHorizontal, variant: "secondary" },
  STATUS_CHANGE: { icon: CheckCircle, variant: "secondary" },
  // Amber, and deliberately not the check a normal transition gets: someone
  // stepped outside the workflow here, and the row should say so at a glance
  // rather than blend into the ones that followed the rules.
  STATUS_OVERRIDE: {
    icon: ShieldAlert,
    variant: "outline",
    badgeClassName:
      "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  ROLE_CHANGE: { icon: UserCog, variant: "secondary" },
  PERMISSION_CHANGE: { icon: Shield, variant: "secondary" },
  APPROVAL: { icon: BadgeCheck, variant: "default" },
  REJECTION: { icon: Ban, variant: "destructive" },
  SUSPENSION: { icon: PauseCircle, variant: "destructive" },
  PAYMENT: { icon: CreditCard, variant: "default" },
  REFUND: { icon: RotateCcw, variant: "destructive" },
  EXPORT: { icon: Download, variant: "outline" },
  IMPORT: { icon: Upload, variant: "outline" },
  BULK_ACTION: { icon: Layers, variant: "secondary" },
  INVITE_SENT: { icon: Send, variant: "secondary" },
};

const FALLBACK_STYLE: ActionStyle = { icon: CircleDot, variant: "outline" };

function styleOf(action: string | undefined): ActionStyle {
  return (action && ACTION_STYLES[action]) || FALLBACK_STYLE;
}

/**
 * The action's icon, with no size or colour of its own: the badge sets both.
 * What the row is about matters once: a created *sale* is a bag, any other
 * record a plus.
 */
function actionIcon(action: string, resource: string | undefined) {
  const Icon = action === "CREATE" && resource === "sale" ? ShoppingBag : styleOf(action).icon;
  return <Icon aria-hidden="true" />;
}

/** The action as a badge: icon and name, coloured by what kind of action it is. */
export function ActivityActionBadge({
  action,
  resource,
  className,
}: {
  action: string;
  resource?: string;
  className?: string;
}) {
  const labels = useActivityLabels();
  const style = styleOf(action);

  return (
    <Badge variant={style.variant} className={cn(style.badgeClassName, className)}>
      {actionIcon(action, resource)}
      {labels.action(action)}
    </Badge>
  );
}

/** A red marker with its word: a failure is never conveyed by colour alone. */
export function FailedMarker({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-red-300 bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300">
      <OctagonAlert aria-hidden="true" className="h-3 w-3" />
      {label}
    </span>
  );
}
