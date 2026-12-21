"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ActionBarProps {
  /** Slides in when something changed, out when it did not. Default true. */
  visible?: boolean;
  /** On the start side, for example "3 unsaved changes", or why Save is off. */
  note?: React.ReactNode;
  /** On the end side: Cancel or Discard (ghost), then the Primary. */
  children: React.ReactNode;
  className?: string;
}

/**
 * The one save bar of every form and settings page (back-office plan B3; DESIGN U2, A3 and A4).
 *
 * It is sticky, not fixed: it rides the bottom of the viewport while the form above it is on screen and settles at
 * the form's end, so it is exactly as wide as the column it is placed in (760, or 760 plus the 320 side column) and
 * needs no offsets for a sidebar. Put it as the last child of that column. `bg-card`, a top border, elevation 1,
 * 12/16 padding. It slides in with the standard motion and, when hidden, is out of the tab order; reduced motion
 * makes the slide instant.
 *
 * Create pages keep it visible with Save disabled and the reason in `note`; edit and settings pages show it only
 * after a change. `FormActionBar` below is that rule with its buttons.
 */
function ActionBar({ visible = true, note, children, className }: ActionBarProps) {
  const root = React.useRef<HTMLDivElement>(null);
  // Whether focus is on one of the bar's own buttons (a button that is hidden loses focus without a blur we can read).
  const focusInside = React.useRef(false);

  // The bar goes down after Save or Discard: focus must not fall to the page body. It moves to the form's first field,
  // else the page heading, so a keyboard user can carry on from the top of what they just saved.
  React.useEffect(() => {
    if (visible || !focusInside.current) return;
    focusInside.current = false;
    const frame = root.current?.closest("[data-slot=form-layout]") ?? root.current?.closest("form") ?? document;
    const field = frame.querySelector<HTMLElement>(
      "input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [role=combobox]:not([disabled])",
    );
    const target = field ?? document.querySelector<HTMLElement>("h1");
    if (!target) return;
    if (!field && !target.hasAttribute("tabindex")) target.tabIndex = -1;
    target.focus();
  }, [visible]);

  return (
    <div
      ref={root}
      onFocus={() => {
        focusInside.current = true;
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) focusInside.current = false;
      }}
      data-slot="action-bar"
      data-state={visible ? "visible" : "hidden"}
      aria-hidden={visible ? undefined : true}
      className={cn(
        "sticky bottom-0 z-20",
        "transition-[transform,opacity,visibility] duration-(--motion-base) ease-standard motion-reduce:transition-none",
        visible ? "visible translate-y-0 opacity-100" : "pointer-events-none invisible translate-y-4 opacity-0",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border bg-card px-4 py-3 shadow-e1">
        <div aria-live="polite" className="min-w-0 text-small text-ink-2">
          {visible ? note : null}
        </div>
        <div className="ms-auto flex shrink-0 items-center justify-end gap-2">{children}</div>
      </div>
    </div>
  );
}

export interface FormActionBarProps {
  /**
   * `create`: the bar always shows; Save is off until the form can be saved, and `reason` says why not.
   * `edit`: the bar shows after a change and stays through the save; `note` counts the changes.
   */
  mode: "create" | "edit";
  /** Something changed since the form loaded. Edit pages show the bar only while this is true or a save runs. */
  dirty?: boolean;
  /**
   * An edit page whose changes cannot all be seen (parts of the form keep their own state): the bar stays and Save
   * is never gated on `dirty`. Prefer tracking changes; this is the honest fallback, not the rule.
   */
  alwaysShow?: boolean;
  saving?: boolean;
  /** Whether the form may be saved now. Default true. */
  canSave?: boolean;
  /** Create pages: why Save is off ("Add a name to continue"). Shown on the start side while `canSave` is false. */
  reason?: React.ReactNode;
  /** Edit pages: what is waiting ("2 unsaved changes"). */
  note?: React.ReactNode;
  saveLabel: React.ReactNode;
  /** "Cancel" on create pages, "Discard" on edit pages. */
  cancelLabel: React.ReactNode;
  /** Click handler. Left out, Save is a submit button of the enclosing `<form>`. */
  onSave?: () => void;
  /** Cancel or Discard. Left out, the button is not drawn. */
  onCancel?: () => void;
  /** `data-testid` of the Save button, for the tests and the e2e suites that press it by id. */
  saveTestId?: string;
  className?: string;
}

/**
 * The save bar as a form page uses it: Cancel or Discard (ghost), then the Primary at 36 high. One Primary per bar;
 * nothing else goes in it. Same rules as `ActionBar`: last child of the form's column, no Save in the page header.
 */
function FormActionBar({
  mode,
  dirty = false,
  alwaysShow = false,
  saving = false,
  canSave = true,
  reason,
  note,
  saveLabel,
  cancelLabel,
  onSave,
  onCancel,
  saveTestId,
  className,
}: FormActionBarProps) {
  const visible = mode === "create" || alwaysShow || dirty || saving;
  const blocked = !canSave || (mode === "edit" && !alwaysShow && !dirty);
  const text = !canSave && reason ? reason : note;
  return (
    <ActionBar visible={visible} note={text} className={className}>
      {onCancel ? (
        <Button type="button" variant="ghost" className="pointer-coarse:h-11" disabled={saving} onClick={onCancel}>
          {cancelLabel}
        </Button>
      ) : null}
      <Button
        type={onSave ? "button" : "submit"}
        variant="primary"
        className="pointer-coarse:h-11"
        loading={saving}
        disabled={blocked}
        onClick={onSave}
        data-testid={saveTestId}
      >
        {saveLabel}
      </Button>
    </ActionBar>
  );
}

export { ActionBar, FormActionBar };
