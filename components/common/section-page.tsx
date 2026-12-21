"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PageHeader, type PageHeaderProps } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { cn } from "@/lib/utils";

/** `undefined` outside a SectionPage; `null` inside one until its header slot has mounted. */
const PrimarySlot = createContext<HTMLElement | null | undefined>(undefined);

/** A section without a main button leaves no gap for one under the title on a phone. */
const NO_EMPTY_PRIMARY = "[&_div:has(>[data-slot=page-primary]:empty)]:hidden [&_[data-slot=page-header-actions]:has(>:only-child>[data-slot=page-primary]:empty)]:hidden";

/** The title row is as tall as the main button (36), so a section without one keeps its tabs where the others have them (from sm up; a phone drops the button under the title). */
const TITLE_ROW_HEIGHT = "sm:[&>div:first-child]:min-h-9";

/**
 * A page that shows one of a business type's sections (PSY-007): the frame and the header, whose main button the open section
 * gives from its own code with `PagePrimary`.
 *
 * `<SectionPage title={t(`tabs.${section}`)} testId="gym-page">{section === "members" ? <MembersSection /> : null}</SectionPage>`
 */
export function SectionPage({ testId, width, className, children, ...header }: Omit<PageHeaderProps, "primary" | "children"> & { testId?: string; width?: "list" | "form"; children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <PageShell width={width} data-testid={testId}>
      <PageHeader {...header} className={cn(NO_EMPTY_PRIMARY, TITLE_ROW_HEIGHT, className)} primary={<div ref={setSlot} data-slot="page-primary" className="max-sm:[&>*]:w-full sm:contents" />} />
      <PrimarySlot value={slot}>{children}</PrimarySlot>
    </PageShell>
  );
}

/**
 * The page's one filled button, drawn in its header (top right; full width under the title on a phone) and kept by the section whose
 * state it changes. Outside a `SectionPage` it stands where it is written.
 *
 * `<PagePrimary>{can.members ? <Button onClick={() => setAdding(true)}>Add member</Button> : null}</PagePrimary>`
 */
export function PagePrimary({ children }: { children: ReactNode }) {
  const slot = useContext(PrimarySlot);
  if (slot === undefined) return children;
  // Inside a SectionPage the button waits for its slot, so it is drawn once in the header and never first in the page body.
  return slot ? createPortal(children, slot) : null;
}
