"use client";

import { formatDistanceToNow } from "date-fns";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Archive } from "@/components/icons/i/archive";
import { Bell } from "@/components/icons/i/bell";
import { Clock } from "@/components/icons/i/clock";
import { Coins } from "@/components/icons/i/coins";
import { ExternalLink } from "@/components/icons/i/external-link";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Monitor } from "@/components/icons/i/monitor";
import { PackageMinus } from "@/components/icons/i/package-minus";
import { PackageX } from "@/components/icons/i/package-x";
import { Receipt } from "@/components/icons/i/receipt";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Repeat } from "@/components/icons/i/repeat";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Wallet } from "@/components/icons/i/wallet";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";

/**
 * One notification as the bell's drawer and the notifications page show it
 * (moved out of the drawer by N1 so both render the same row).
 */

export type TSafe = ReturnType<typeof useFallbackTranslator>;

export interface NotificationRecord {
  _id: string;
  type: string;
  title: string;
  message: string;
  link?: string;
  data?: Record<string, unknown>;
  isRead: boolean;
  isArchived?: boolean;
  createdAt: string;
}

/** Icon and colour per event type; `notifications.types.<type>` names it. */
export function getNotificationVisual(type: string) {
  const visualMap = {
    low_stock: { icon: AlertTriangle, className: "bg-red-500/10 text-red-700", label: "Inventory" },
    purchase_due: { icon: ShoppingCart, className: "bg-amber-500/10 text-amber-700", label: "Purchasing" },
    bill_due: { icon: Receipt, className: "bg-violet-500/10 text-violet-700", label: "Bills" },
    customer_due: { icon: Wallet, className: "bg-orange-500/10 text-orange-700", label: "Customer due" },
    register_left_open: { icon: Monitor, className: "bg-sky-500/10 text-sky-700", label: "Register" },
    oversold: { icon: PackageMinus, className: "bg-red-500/10 text-red-700", label: "Oversold" },
    sync_needs_review: { icon: RefreshCw, className: "bg-cyan-500/10 text-cyan-700", label: "Sync" },
    cron_stale: { icon: Clock, className: "bg-amber-500/10 text-amber-700", label: "Background jobs" },
    store_credit_expiring: { icon: Coins, className: "bg-emerald-500/10 text-emerald-700", label: "Store credit" },
    recurring_expense: { icon: Repeat, className: "bg-indigo-500/10 text-indigo-700", label: "Expenses" },
    out_of_stock: { icon: PackageX, className: "bg-red-500/10 text-red-700", label: "Out of stock" },
    system: { icon: Info, className: "bg-slate-500/10 text-slate-700", label: "System" },
  } satisfies Record<string, { icon: typeof Bell; className: string; label: string }>;

  const key = (type in visualMap ? type : "system") as keyof typeof visualMap;
  return { ...visualMap[key], key };
}

export function NotificationListSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" className="divide-y divide-border/30">
      <span className="sr-only">{label}</span>
      {Array.from({ length: 5 }).map((_, index) => (
        <div key={index} className="flex gap-3 px-4 py-4 sm:px-5">
          <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="space-y-2 pe-5 sm:pe-8">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-3.5 w-4/5" />
              <Skeleton className="h-3 w-28" />
            </div>
            <div className="flex items-center gap-1.5">
              <Skeleton className="h-8 w-20 rounded-full" />
              <Skeleton className="h-8 w-8 rounded-full" />
              <Skeleton className="h-8 w-8 rounded-full" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function NotificationItem({
  notification,
  pending,
  onOpen,
  onArchive,
  onDelete,
  tSafe,
}: {
  notification: NotificationRecord;
  pending: boolean;
  onOpen: () => void;
  onArchive: () => void;
  onDelete: () => void;
  tSafe: TSafe;
}) {
  const visual = getNotificationVisual(notification.type);
  const Icon = visual.icon;
  const createdAt = new Date(notification.createdAt);
  const timeAgo = Number.isNaN(createdAt.getTime()) ? "" : formatDistanceToNow(createdAt, { addSuffix: true });
  const label = tSafe(`notifications.types.${visual.key}`, visual.label);

  return (
    <div
      className={cn(
        "group relative px-4 py-4 transition-colors hover:bg-muted/30 sm:px-5",
        !notification.isRead && "bg-primary/[0.035]",
      )}
    >
      {!notification.isRead && (
        <div className="absolute end-4 top-5 h-2.5 w-2.5 rounded-full bg-primary sm:end-5" />
      )}

      <div className="flex gap-3">
        <Avatar className="h-10 w-10 shrink-0">
          <AvatarFallback className={cn("text-sm font-medium", visual.className)}>
            <Icon className="h-5 w-5" />
          </AvatarFallback>
        </Avatar>

        <div className="min-w-0 flex-1 space-y-2.5">
          <button type="button" onClick={onOpen} className="block w-full text-start">
            <div className="pe-5 sm:pe-8">
              <p className={cn("line-clamp-2 text-sm text-foreground", !notification.isRead && "font-semibold")}>
                {notification.title}
              </p>
              <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{notification.message}</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {timeAgo && <span>{timeAgo}</span>}
                {timeAgo && <span>·</span>}
                <span>{label}</span>
              </div>
            </div>
          </button>

          <div className="flex flex-wrap items-center gap-1.5">
            {notification.link && (
              <Button variant="outline" size="sm" className="h-8 rounded-full px-3 text-xs font-medium" onClick={onOpen}>
                <ExternalLink className="h-3.5 w-3.5" />
                {tSafe("notifications.openLink", "Open")}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              title={
                notification.isArchived
                  ? tSafe("notifications.unarchive", "Unarchive")
                  : tSafe("notifications.archive", "Archive")
              }
              aria-label={
                notification.isArchived
                  ? tSafe("notifications.unarchive", "Unarchive")
                  : tSafe("notifications.archive", "Archive")
              }
              onClick={onArchive}
              disabled={pending}
            >
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-full text-muted-foreground hover:bg-muted hover:text-destructive"
              title={tSafe("notifications.delete", "Delete")}
              aria-label={tSafe("notifications.delete", "Delete")}
              onClick={onDelete}
              disabled={pending}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
