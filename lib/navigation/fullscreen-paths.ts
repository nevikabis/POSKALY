/**
 * The pages that take the whole screen and draw no menu: the POS terminal. The shell's sidebar and header leave them out
 * (components/layout/dashboard-sidebar-host.tsx, dashboard-header.tsx), and a rail item must never land on one while the
 * module has another page, or its other pages could not be reached from the menu (POS-095). The shop's own spelling: no
 * locale prefix. One list.
 *
 * PSY-007: Posmic also lists its kitchen display here. Posify's draws inside the shell, so the list stays as it was.
 */
export const FULLSCREEN_PATHS: ReadonlySet<string> = new Set(["/pos"]);

/** Whether `pathname` (the shop's own spelling, no trailing slash) is a full-screen page. */
export function isFullscreenPath(pathname: string): boolean {
  return FULLSCREEN_PATHS.has(pathname);
}
