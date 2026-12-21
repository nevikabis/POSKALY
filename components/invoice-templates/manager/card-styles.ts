/**
 * main-app's Invoice Settings card language (its Sliders page's), shared by
 * every card on Settings → Invoice templates: a template, a preset to start
 * from, and their loading placeholders.
 */

/** The card: a soft-cornered, lightly shadowed panel, its picture set in close to the edge. */
export const CARD_CLASS = "flex flex-col rounded-2xl border border-border bg-card p-3 shadow-sm";

/** A real card (not a loading placeholder) lifts a little on hover. */
export const CARD_HOVER_CLASS =
  "transition-[box-shadow,border-color,opacity,translate] hover:-translate-y-0.5 hover:shadow-md motion-reduce:hover:translate-y-0";

/** The words and buttons under a card's picture, a little in from the picture's edge. */
export const CARD_BODY_CLASS = "flex flex-1 flex-col px-1 pt-3";

/** A card's buttons, at its foot whatever the card holds above them. */
export const CARD_FOOTER_CLASS = "mt-auto space-y-2 pt-4";

/**
 * Cards side by side, as many as the page's own width takes (not the
 * window's): one on a phone, three across the settings column, more when wider.
 */
export const TEMPLATE_GRID_CLASS = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-5";

/** The picture's frame inside a card. */
export const THUMBNAIL_FRAME_CLASS = "block rounded-xl bg-muted/60 p-4";

/** The picture's height inside its frame. */
export const THUMBNAIL_HEIGHT_CLASS = "h-56";

/** A page in a picture: a hairline edge and a soft shadow, so it reads as paper. */
export const PAPER_SHADOW = "0 0 0 1px rgba(0,0,0,.08), 0 1px 2px rgba(0,0,0,.06), 0 6px 16px -4px rgba(0,0,0,.14)";

/** A card's buttons: the kit's small button, with no look of its own (one look per button type). */
export const PILL_BUTTON_CLASS = "";

/** The page's main action, in the page header: the kit's button as it is. */
export const PAGE_ACTION_CLASS = "";
