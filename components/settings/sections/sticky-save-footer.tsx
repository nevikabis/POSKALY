"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ActionBar } from "@/components/common/action-bar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A settings page's save bar: the kit's one `ActionBar` with Discard (ghost) and the Primary (back-office plan B3).
 * It is the last child of the page's column, so it is as wide as the column.
 */
export function StickySaveFooter({
  label,
  isSaving,
  isDirty,
  disabled,
  onSave,
  onDiscard,
  children,
  className,
}: {
  label: string;
  isSaving: boolean;
  isDirty?: boolean;
  disabled?: boolean;
  onSave: () => void | Promise<unknown>;
  /** Shows a Discard button. Pass it only where it undoes every edit the bar counts. */
  onDiscard?: () => void;
  children?: ReactNode;
  className?: string;
}) {
  const t = useTranslations("admin.settings.saveBar");

  // The bar appears once there is something to save and stays through the
  // save. It used to sit there all the time as a see-through strip with one
  // disabled button, floating over the page's last rows and covering the
  // last switch. A caller that tracks no dirty state (`isDirty` left out)
  // still gets it always.
  if (isDirty === false && !isSaving) return null;

  const isDisabled = disabled ?? (isSaving || isDirty === false);

  // One bar per page: a save reloads every section from the server, so a page
  // that edits two sections saves both through one bar (Security does).
  return (
    <ActionBar
      note={isDirty !== undefined ? t("unsaved") : undefined}
      className={cn("animate-in fade-in-0 slide-in-from-bottom-2 duration-200", className)}
    >
      {children}
      {onDiscard ? (
        <Button type="button" variant="ghost" className="pointer-coarse:h-11" disabled={isSaving} onClick={onDiscard}>
          {t("discard")}
        </Button>
      ) : null}
      <Button type="button" variant="primary" className="pointer-coarse:h-11" loading={isSaving} disabled={isDisabled} onClick={() => onSave()}>
        {label}
      </Button>
    </ActionBar>
  );
}
