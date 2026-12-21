"use client";

import * as React from "react";
import type { LucideIcon } from "@/components/icons/types";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";

/**
 * A record page with many tabs (a customer's, an employee's) shows them in the module sidebar's panel on
 * wide screens, under a back button, and keeps the horizontal strip for phones (where the sidebar is a
 * sheet). The page renders `<SidebarSectionNav>` inside its `<Tabs>` instead of the strip; it registers the
 * tabs here while it is on screen, and the shell (`DashboardSidebar`) shows them in place of the module's
 * menu. Leaving the page clears the registration.
 */

export interface SectionNavItem {
  key: string;
  label: string;
  icon?: LucideIcon;
  /** The strip trigger's test hook. */
  testId?: string;
  /**
   * The heading this item sits under in the sidebar ("Money"). Items of one group are listed together, in
   * order; the heading is drawn where the group changes. An item without one sits outside any group.
   */
  group?: string;
}

export interface SectionNavRegistration {
  /** The record's name, shown small under the back button. */
  title?: string;
  items: readonly SectionNavItem[];
  /** The chosen item's key. */
  value: string;
  onSelect: (key: string) => void;
}

/** Tabs at or above this number move into the sidebar. */
export const SECTION_NAV_MIN_ITEMS = 7;

const RegistrationContext = React.createContext<SectionNavRegistration | null>(null);
const RegisterContext = React.createContext<((registration: SectionNavRegistration | null) => void) | null>(null);

/** Mounted in the app layout around the sidebar and the page. */
export function SectionNavProvider({ children }: { children: React.ReactNode }) {
  const [registration, setRegistration] = React.useState<SectionNavRegistration | null>(null);
  return (
    <RegisterContext.Provider value={setRegistration}>
      <RegistrationContext.Provider value={registration}>{children}</RegistrationContext.Provider>
    </RegisterContext.Provider>
  );
}

/** The tabs a page has put in the sidebar, if any (read by the shell). */
export function useSectionNav(): SectionNavRegistration | null {
  return React.useContext(RegistrationContext);
}

/** The md breakpoint, where the sidebar stops being a sheet. */
const WIDE_QUERY = "(min-width: 768px)";

function useWide(): boolean {
  const [wide, setWide] = React.useState(false);
  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(WIDE_QUERY);
    const update = () => setWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return wide;
}

/**
 * The tab strip of a record page (inside its `<Tabs>`). With `minItems` or more tabs, on md+ screens the
 * tabs go to the module sidebar and the strip is hidden (`md:hidden`, still in the document); otherwise it
 * is the plain underline strip.
 */
export function SidebarSectionNav({
  items,
  value,
  onValueChange,
  title,
  minItems = SECTION_NAV_MIN_ITEMS,
}: {
  items: readonly SectionNavItem[];
  value: string;
  onValueChange: (key: string) => void;
  title?: string;
  minItems?: number;
}) {
  const register = React.useContext(RegisterContext);
  const wide = useWide();
  const inSidebar = register !== null && items.length >= minItems;

  const onValueChangeRef = React.useRef(onValueChange);
  React.useEffect(() => {
    onValueChangeRef.current = onValueChange;
  });

  React.useEffect(() => {
    if (!register || !inSidebar || !wide) return;
    register({ title, items, value, onSelect: (key) => onValueChangeRef.current(key) });
    return () => register(null);
  }, [register, inSidebar, wide, title, items, value]);

  return (
    <div className={inSidebar ? "md:hidden" : undefined}>
      <UnderlineTabsList>
        {items.map((entry) => (
          <UnderlineTabsTrigger key={entry.key} value={entry.key} icon={entry.icon} data-testid={entry.testId}>
            {entry.label}
          </UnderlineTabsTrigger>
        ))}
      </UnderlineTabsList>
    </div>
  );
}
