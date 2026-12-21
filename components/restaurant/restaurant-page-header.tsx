"use client";

import type { ComponentType, ReactNode } from "react";
import { AlertCircle } from "@/components/icons/i/alert-circle";
import { MapPinOff } from "@/components/icons/i/map-pin-off";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import type { HeaderSecondary } from "@/components/common/header-actions";
import { PageHeader } from "@/components/common/page-header";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import type { BranchChoice } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";

/**
 * RST5 (D-330): the head of a restaurant set-up page: its title and what it is for, the branch it shows
 * (a floor plan and the kitchen stations are a branch's own; the picker is offered to someone who works at
 * more than one and puts the branch in the address, `?branch=`), and the page's actions. Web glow-up (W6-T9):
 * the kit's `PageHeader`; the branch picker leads the actions. `icon` stays for callers and is no longer drawn
 * (a page title carries no icon, DESIGN 4.7).
 */
export function RestaurantPageHeader({
  title,
  description,
  branches,
  branch,
  actions,
  secondary,
  more,
  primary,
}: {
  icon?: ComponentType<{ className?: string }>;
  title: string;
  description: string;
  /** Given for a page of a branch: the person's branches and the one shown (null while none is chosen). */
  branches?: readonly BranchChoice[];
  branch?: BranchChoice | null;
  actions?: ReactNode;
  /** At most two Secondary buttons (typed so), after the branch picker. */
  secondary?: HeaderSecondary;
  /** The ⋯ menu, between the actions and the Primary. */
  more?: ReactNode;
  /** The page's one Primary button, when it has one. */
  primary?: ReactNode;
}) {
  const offered = branches !== undefined && branches.length > 1;
  const hasActions = Boolean(offered || actions);
  return (
    <PageHeader
      title={title}
      description={description}
      secondary={secondary}
      more={more}
      primary={primary}
      actions={
        hasActions ? (
          <>
            {offered ? <BranchPicker branches={branches} branch={branch ?? null} /> : null}
            {actions}
          </>
        ) : null
      }
    />
  );
}

/**
 * The branch picker: offered to someone who works at more than one branch, it puts the branch in the address (`?branch=`).
 * With none chosen (the header's "All my branches") it asks for one. `className` sizes the select (the kitchen display's
 * 48 px bar makes it taller).
 */
export function BranchPicker({ branches, branch, className }: { branches: readonly BranchChoice[]; branch: BranchChoice | null; className?: string }) {
  const t = useTranslations("restaurant");
  const router = useRouter();
  const pathname = usePathname();
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="restaurant-branch" className="text-caption text-ink-3">
        {t("branch")}
      </Label>
      <NativeSelect
        id="restaurant-branch"
        className={cn("min-w-44", className)}
        value={branch?.id ?? ""}
        onChange={(event) => router.push(`${pathname}?branch=${encodeURIComponent(event.target.value)}`)}
        data-restaurant-branch=""
      >
        {branch ? null : (
          <option value="" disabled>
            {t("chooseBranchOption")}
          </option>
        )}
        {branches.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.name}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

/**
 * A page of a branch with no branch to show. `choose`: the person works at several and has picked none (the header's
 * "All my branches"): the picker above is the way on, and one line says so. Otherwise they work at none: nothing to set up.
 */
export function NoBranch({ choose = false }: { choose?: boolean }) {
  const t = useTranslations("restaurant");
  return (
    <div className="bg-card rounded-card shadow-card border" data-restaurant-no-branch={choose ? "choose" : ""}>
      <EmptyState kind="empty" icon={<MapPinOff />} title={choose ? t("chooseBranch") : t("noBranch")} size="sm" />
    </div>
  );
}

/** A read the page could not make: what the API said. */
export function ReadRefused({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="border-status-danger-line bg-status-danger-soft text-status-danger-ink rounded-card flex items-start gap-2 border p-4 text-small"
      data-restaurant-refused=""
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      {message}
    </p>
  );
}
