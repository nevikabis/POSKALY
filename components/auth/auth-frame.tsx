/**
 * WD1: the classes the sign-in pages share: the card's surface and the accent text on it. Drawn from the theme's tokens
 * only, so dark mode and a business's own colour follow them.
 *
 * No "use client": a server page reads the class strings below as strings (a client module's exports reach the server as
 * references, not values).
 *
 * PSY-007 card N (D4): the frame only. The platform's back link, the split sign-up card and the business picker are not
 * Posify's (docs/port-v1.1/resync/N.md).
 */

/**
 * The card every sign-in page sits in (W6-P0, D-79 to D-86: no glow, no glass): the kit's card surface, a hairline and the
 * card shadow, roomier than the back office's. Spread over the kit's `Card` (`className`).
 */
export const AUTH_CARD_CLASS = "gap-7 rounded-card border-border bg-card py-8 shadow-card sm:px-3";

/**
 * Text in the theme's primary on the card: the primary itself on a light card; lifted toward white on a
 * dark one, where the primary is under 3.5 to 1 against the card (WCAG AA asks 4.5 for small text).
 */
export const AUTH_ACCENT_TEXT_CLASS = "text-action-ink dark:text-[color-mix(in_oklch,var(--primary),white_35%)]";

/** A link inside the card's text. */
export const AUTH_LINK_CLASS = `font-semibold underline-offset-4 hover:underline ${AUTH_ACCENT_TEXT_CLASS}`;

/** The brand mark's tile: the theme's primary, flat (D-79 to D-91: no gradient, glow or ring). */
export const BRAND_MARK_CLASS = "grid place-items-center rounded-2xl bg-primary font-bold text-primary-foreground";
