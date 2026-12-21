/**
 * The kit's icons (owner, 26 Nov 2026: lucide → Tabler, tmp/ref/ICONS-TABS.md): one module per icon, so a
 * route ships only the icons it imports. Each icon keeps the lucide name the code always used and draws the
 * closest Tabler glyph by meaning, with its solid twin when Tabler ships one:
 *
 *   import { Home } from "@/components/icons/i/home";            // i/<the lucide name in kebab case>.ts: outline only
 *   import { Star } from "@/components/icons/filled/star";       // the same icon, able to draw its solid twin
 *   import type { LucideIcon } from "@/components/icons/types";  // the types, here
 *
 * `i/` draws the outline whatever `filled` says. `filled/` (only for the icons Tabler ships a solid twin for) adds
 * the twin, so a file that draws an icon filled imports it from there: directly (`<Star filled />`), or by
 * handing it to a host that fills it (the chosen segmented tab, a solid icon tile or stat badge, a status glyph
 * of a filled family, the navigation's current page). The solid glyphs are as heavy as the outlines, so a route
 * ships them only where it can show one. `tooling/codemods/lucide-to-tabler.mjs --check` finds a file that
 * draws an `i/` icon filled.
 *
 * There is no barrel: `@/components/icons` itself does not resolve, and the lint refuses it (a barrel put
 * every icon in one chunk). The modules are written, never edited: manifest.json says which Tabler glyph (and
 * twin) each name draws, and `node tooling/codemods/tabler-icons.mjs` writes i/ and filled/ from it, the glyphs
 * copied in as data (Tabler's, MIT; create-icon.ts draws them as Tabler does). To add an icon, add its line to
 * manifest.json and run it (`--check` says when a module is stale). Nothing imports `lucide-react`
 * outside this folder (ESLint `no-restricted-imports` in web, admin and ui); `i/equal-approximately.ts` keeps
 * lucide for the one name with no Tabler match. `tooling/codemods/lucide-to-tabler.mjs` moves lucide imports
 * (and any barrel import) to the per-icon modules.
 *
 * Outline or filled (owner, 26 Nov 2026: "use filled and stroked icons where applicable, keeping UX,
 * visual contrast and hierarchy in mind"). Every icon takes `filled?: boolean` (default false = outline,
 * stroke 1.75); an icon with no solid twin stays outline. Use `filled` only where it adds meaning:
 * - Navigation: the rail's modules are solid all the time (owner, 29 Nov 2026, "make the left sidebar icon filled as
 *   Timely"); the current one shows by its pill and the accent, not by its fill. Where Tabler has no solid twin the
 *   rail draws a close glyph that has one (web: components/layout/nav-icons.ts, console: components/nav-icons.ts).
 *   The module sidebar's pages and the settings menu stay outline (owner, 30 Nov 2026, POS-067).
 * - Current or selected state: the chosen segmented tab, a starred star, the chosen view toggle, a bell that has
 *   unread notifications.
 * - Solid badges and status glyphs on colour: the Overview's solid round stat badges, status icons in
 *   tables and pills (success check, warning, danger, info circles) where a filled glyph reads better at
 *   14–16px, the notification count bell.
 * - A primary button's leading icon may stay outline (the button already carries the weight).
 * - Everything else stays outline: toolbars, menus, list rows, form fields, empty states, secondary and
 *   quiet buttons.
 * Contrast: a filled icon on a soft tile takes the tile's ink; on a solid badge, the badge's foreground.
 */
import type { ComponentPropsWithoutRef, ForwardRefExoticComponent, RefAttributes } from "react";

/** Ask for the solid twin. Outline (false) is the default; an icon without a filled twin stays outline. */
export interface IconFill {
  filled?: boolean;
}

/** The props every kit icon takes: lucide's (className, size, strokeWidth, absoluteStrokeWidth, color, aria-*, data-*) plus `filled`. */
export interface IconProps extends Partial<Omit<ComponentPropsWithoutRef<"svg">, "stroke">>, IconFill {
  size?: string | number;
  strokeWidth?: string | number;
  absoluteStrokeWidth?: boolean;
  color?: string;
  title?: string;
}

/** A kit icon component. Named as lucide named it so every `LucideIcon` type use keeps compiling. */
export type LucideIcon = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>;
/** lucide's name for the props. */
export type LucideProps = IconProps;
/** The kit's own name for an icon component. */
export type IconComponent = LucideIcon;
