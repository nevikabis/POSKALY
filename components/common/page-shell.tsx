import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * The page widths of the back office (docs/web-glow-up/DESIGN.md §3.6, B1): three, and no page picks its own.
 * - `list`: full width inside the shell's gutter (tables, boards, reports).
 * - `form`: 760 centred (forms and settings); in the back office 960 from the gutter, in line with every other page (POS-106).
 * - `wide`: 1024 centred, for the few forms that hold a wizard or a gallery.
 * - `record`: full width; the record's own columns come from `RecordLayout` (a 320 rail beside the main column).
 */
export const PAGE_WIDTHS = {
  list: "w-full",
  form: "mx-auto w-full max-w-[760px] office:mx-0 office:max-w-[960px]",
  wide: "mx-auto w-full max-w-[1024px] office:mx-0",
  record: "w-full",
} as const;

export type PageWidth = keyof typeof PAGE_WIDTHS;

export interface PageShellProps extends React.ComponentProps<"div"> {
  /** One of the three widths. Default `list`. */
  width?: PageWidth;
}

/**
 * The one frame of a page's content: the width, and 24px between the header and what follows. The page's own
 * padding and the H1's 24px under the top bar come from the app shell's `main`, so a page adds no wrapper of its
 * own (no `max-w-*`, no `px-*`).
 */
function PageShell({ width = "list", className, ...props }: PageShellProps) {
  return <div data-slot="page-shell" data-width={width} className={cn("min-w-0 space-y-6", PAGE_WIDTHS[width], className)} {...props} />;
}

export { PageShell };
