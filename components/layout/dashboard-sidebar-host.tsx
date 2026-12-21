"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "@/hooks/use-locale-navigation";
import type { DashboardSidebarProps } from "@/components/layout/dashboard-sidebar";
import { isFullscreenPath } from "@/lib/navigation/fullscreen-paths";

/**
 * The shell's sidebar as the `(app)` layout mounts it. The full-screen pages (lib/navigation/fullscreen-paths.ts) show none, so the sidebar itself
 * (./dashboard-sidebar.tsx: the rail, the module list, the menu's icons) is a chunk of its own
 * (D-266): every other page renders it on the server and preloads the chunk with its HTML, as before, and the
 * till's first load no longer carries it. On a full-screen page the chunk is fetched once the page is idle, so
 * leaving the till for a back-office page draws the sidebar at once.
 *
 * The `import()` stays written inside `dynamic()`: only there does the build list it for the page's preload links
 * (react-loadable-manifest), so a back-office page fetches the chunk with its first scripts, not at hydration.
 */
const DashboardSidebar = dynamic(() => import("@/components/layout/dashboard-sidebar").then((module) => module.DashboardSidebar));
const loadDashboardSidebar = () => import("@/components/layout/dashboard-sidebar");

export function DashboardSidebarHost(props: DashboardSidebarProps) {
  const pathname = usePathname();
  const prefix = `/${props.locale}`;
  const basePath = pathname.startsWith(prefix) ? pathname.slice(prefix.length) || "/" : pathname;
  const fullscreen = isFullscreenPath(basePath);

  useEffect(() => {
    if (!fullscreen) return;
    const timer = window.setTimeout(() => void loadDashboardSidebar(), 5_000);
    return () => window.clearTimeout(timer);
  }, [fullscreen]);

  // The mark turns on the back office's look (globals.css, "The back office's look"), menus and dialogs included; the till has none.
  return fullscreen ? null : (
    <>
      <span hidden data-office-look="" />
      <DashboardSidebar {...props} />
    </>
  );
}
