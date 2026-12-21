import type { ReactNode } from "react";

import { PageHeader } from "@/components/common/page-header";

/**
 * A settings page's one header (B1, S-C-4): the kit's `PageHeader` (the page heading, Title 1, a line in Ink 2),
 * so a settings page looks and reads like every other page. `meta` is a short status beside the title, `children`
 * go under it (links out of the page, a note), and `primary` is the page's one blue button when it has one. A page
 * that holds a list passes its title to the table instead and renders no header of its own: never both.
 */
export function SettingsTabHeader(props: {
  title: string;
  description?: string;
  meta?: ReactNode;
  /** A small control that belongs to the page as a whole, such as its on/off switch: beside the title, in the header's action cluster. */
  control?: ReactNode;
  /** The page's one Primary, at the far right of the header. */
  primary?: ReactNode;
  className?: string;
  /** Under the title row: links out of the page, a note. */
  children?: ReactNode;
}) {
  return (
    <PageHeader
      title={props.title}
      description={props.description}
      status={props.meta}
      actions={props.control}
      primary={props.primary}
      className={props.className}
    >
      {props.children}
    </PageHeader>
  );
}
