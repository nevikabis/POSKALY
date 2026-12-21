import * as React from "react";

import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The one form frame (back-office plan B6; DESIGN A3): a 760 main column of section cards, a 320 side column for
 * status, organisation and the live total from 1280 up, and the form's one save bar under both, as wide as the two.
 * Below 1280 the side column drops under the main one. `wide` (1024) is for wizards and galleries. In the back office the
 * form starts at the page's gutter, under the title, as every page does (POS-107; `PAGE_WIDTHS.form` does the same).
 *
 *   <FormLayout side={<SettingsCard title="Settings">…</SettingsCard>} actionBar={<FormActionBar … />}>
 *     <FormSection title="Items" fullWidth>…the lines…</FormSection>
 *     <FormSection title="Details"><FormPair>…</FormPair></FormSection>
 *   </FormLayout>
 *
 * What is being sold or moved (Lines, Items) is the first section. Labels are always visible (D-24); defaults are
 * filled in (Status "Active", Kind "Goods", Group "No group"); only kit controls.
 */

export interface FormLayoutProps {
  /** The side column: one `SettingsCard`, then at most the live total. */
  side?: React.ReactNode;
  /** Below 1280, where the side column drops under the main one, it stands above it instead (who the document is for, before what is on it). */
  sideFirst?: boolean;
  /** The form's save bar (`FormActionBar`). It is placed under both columns. */
  actionBar?: React.ReactNode;
  /** 1024 wide instead of 760, for wizards and galleries. A form with a side column ignores it. */
  wide?: boolean;
  className?: string;
  children: React.ReactNode;
}

function FormLayout({ side, sideFirst = false, actionBar, wide = false, className, children }: FormLayoutProps) {
  return (
    <div
      data-slot="form-layout"
      data-side={side ? "true" : undefined}
      className={cn("mx-auto w-full office:mx-0", side ? "max-w-[760px] xl:max-w-[1104px]" : wide ? "max-w-[1024px]" : "max-w-[760px]", className)}
    >
      <div className={cn("grid gap-6", side && "xl:grid-cols-[minmax(0,760px)_320px]", actionBar && "mb-6")}>
        <div className="min-w-0 space-y-6">{children}</div>
        {side ? (
          <aside data-slot="form-side" className={cn("min-w-0 space-y-6 xl:sticky xl:top-6 xl:self-start", sideFirst && "max-xl:order-first")}>
            {side}
          </aside>
        ) : null}
      </div>
      {/* Straight into the root, no wrapper: a sticky bar moves only inside its parent, and the root is as tall as the
          whole form. The grid carries the margin above it. */}
      {actionBar}
    </div>
  );
}

export interface FormSectionProps {
  /** Title 3. */
  title: React.ReactNode;
  description?: React.ReactNode;
  /** A control at the title's end (an "Add line" button). */
  action?: React.ReactNode;
  /** Lines and tables use the card's whole width; fields stay in one 560 column. */
  fullWidth?: boolean;
  className?: string;
  children: React.ReactNode;
}

/** A section card of a form: Title 3 heading, fields in one 560 column (or the full width for lines). */
function FormSection({ title, description, action, fullWidth = false, className, children }: FormSectionProps) {
  return (
    <Card data-slot="form-section" className={cn("gap-4", className)}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
        {action ? <CardAction>{action}</CardAction> : null}
      </CardHeader>
      <CardContent className={cn("min-w-0", fullWidth ? "space-y-4" : "max-w-[560px] space-y-4")}>{children}</CardContent>
    </Card>
  );
}

/** Two short fields side by side (Bill date and Due date); one column below 480. Never for text areas or long labels. */
function FormPair({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("grid grid-cols-1 gap-4 min-[480px]:grid-cols-2", className)}>{children}</div>;
}

export interface SettingsCardProps {
  /** The card's heading ("Settings"). */
  title: React.ReactNode;
  description?: React.ReactNode;
  className?: string;
  /** `ToggleRow`s and short fields. They keep no border of their own; hairlines separate them. */
  children: React.ReactNode;
}

/**
 * The side column's one card of switches and short fields. Never one card per checkbox: rows share the card, with a
 * hairline between them.
 */
function SettingsCard({ title, description, className, children }: SettingsCardProps) {
  return (
    <Card data-slot="settings-card" className={cn("gap-2", className)}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="divide-y divide-border">{children}</CardContent>
    </Card>
  );
}

/**
 * Minimum widths of the narrow controls (back-office plan B6), so a value is never cut off ("09:00 P", "+…"): time 128,
 * number 96, select 240, phone code 96. Put the class on the control: `className={CONTROL_MIN_WIDTH.select}`. Long help
 * text goes under the field, not into the trigger.
 */
const CONTROL_MIN_WIDTH = {
  time: "min-w-32",
  number: "min-w-24",
  select: "min-w-60",
  phoneCode: "min-w-24",
} as const;

export { CONTROL_MIN_WIDTH, FormLayout, FormPair, FormSection, SettingsCard };
