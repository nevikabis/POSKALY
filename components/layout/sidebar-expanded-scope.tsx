"use client";

import * as React from "react";
import { SidebarContext } from "@/components/ui/sidebar";

/**
 * What a folded sidebar's floating card (the rail's flyout, PSY-010) draws inside: the sidebar as it reads when open. A menu in the card is the
 * docked panel's own, and reads `useSidebar()` to tell the icon-only rail from the panel; the card is the panel's room, so it answers "expanded".
 * Outside a sidebar it draws its children as they are.
 */
export function SidebarExpandedScope({ children }: { children: React.ReactNode }) {
  const parent = React.useContext(SidebarContext);
  const value = React.useMemo(() => (parent ? { ...parent, state: "expanded" as const, open: true, isMobile: false } : null), [parent]);
  return value ? <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider> : <>{children}</>;
}
