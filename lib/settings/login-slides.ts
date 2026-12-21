/**
 * The sign-in page's slides (Settings → Branding → Logos, `general.loginSlides*`): the bounds the API checks
 * (lib/settings/sections/general.ts), the page reads with (lib/settings/public-settings.ts) and the form offers.
 * Client-safe: no server module.
 */

/** No limit is set on how many slides a business adds; this bound only keeps the settings row a sane size. */
export const MAX_LOGIN_SLIDES = 50;

/** How long each slide stays, in seconds. */
export const LOGIN_SLIDE_SECONDS = { min: 2, max: 60, default: 5 } as const;

/** How the next slide comes in: pushed in from the end side, or faded over the last. */
export const LOGIN_SLIDE_TRANSITIONS = ["slide", "fade"] as const;
export type LoginSlideTransition = (typeof LOGIN_SLIDE_TRANSITIONS)[number];
