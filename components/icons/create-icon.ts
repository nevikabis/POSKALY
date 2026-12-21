import { createElement, forwardRef, type ComponentPropsWithoutRef, type ForwardRefExoticComponent, type RefAttributes } from "react";
import type { IconProps, LucideIcon } from "./types";

/**
 * The kit's icon wrapper (owner, 26 Nov 2026: lucide → Tabler). Every icon module in `i/` and `filled/` is one of
 * these: a lucide-shaped component (the props, the ref, the a11y default) that draws a Tabler glyph, outline unless
 * `filled` asks for the solid twin. The glyphs are Tabler's (MIT), copied into the modules as data by
 * tooling/codemods/tabler-icons.mjs and drawn here as Tabler's own components draw them (its classes and attributes).
 * Small and free of side effects: it only defines functions.
 */

/** Tabler's outline stroke here (Tabler's own default is 2; lucide's was 2 too, the kit draws lighter). */
export const ICON_STROKE = 1.75;

/** A glyph's elements: a path as its `d`, any other element as [tag, attributes]. */
export type IconNode = readonly (string | readonly [string, Readonly<Record<string, string | number>>])[];

/** lucide's rule: an icon is decorative (aria-hidden) unless it carries its own accessible name or role. */
function hasA11yProp(props: Record<string, unknown>): boolean {
  for (const key in props) {
    if (key.startsWith("aria-") || key === "role" || key === "title") return true;
  }
  return false;
}

function strokeOf(strokeWidth: string | number, size: string | number, absolute: boolean | undefined): string | number {
  return absolute ? (Number(strokeWidth) * 24) / Number(size) : strokeWidth;
}

function draw(element: IconNode[number]) {
  return typeof element === "string" ? createElement("path", { d: element }) : createElement(element[0], element[1]);
}

/**
 * A kit icon drawing Tabler's glyph `name` (`outline`), or its solid twin (`filled`, class `tabler-icon-<name>-filled`)
 * when asked and the module carries it.
 */
export function icon(name: string, outline: IconNode, filled: IconNode | null, displayName: string): LucideIcon {
  const Icon = forwardRef<SVGSVGElement, IconProps>(function Icon(
    { filled: wantsFilled = false, size = 24, strokeWidth = ICON_STROKE, absoluteStrokeWidth, color = "currentColor", className, children, ...rest },
    ref,
  ) {
    const solid = wantsFilled && filled !== null;
    const hidden = !children && !hasA11yProp(rest) ? { "aria-hidden": true as const } : null;
    const { title, ...attributes } = rest;
    return createElement(
      "svg",
      {
        ref,
        xmlns: "http://www.w3.org/2000/svg",
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        className: ["tabler-icon", `tabler-icon-${name}${solid ? "-filled" : ""}`, className].filter(Boolean).join(" "),
        ...(solid
          ? { fill: color, stroke: "none" }
          : { fill: "none", stroke: color, strokeWidth: strokeOf(strokeWidth, size, absoluteStrokeWidth), strokeLinecap: "round" as const, strokeLinejoin: "round" as const }),
        ...hidden,
        ...attributes,
      },
      title ? createElement("title", null, title) : null,
      ...(solid ? filled : outline).map(draw),
      children,
    );
  });
  Icon.displayName = displayName;
  return Icon;
}

/** The props lucide's own components take (the fallbacks below). */
type LucideGlyph = ForwardRefExoticComponent<
  Partial<Omit<ComponentPropsWithoutRef<"svg">, "stroke">> & { size?: string | number; strokeWidth?: string | number; absoluteStrokeWidth?: boolean; color?: string } & RefAttributes<SVGSVGElement>
>;

/** A kit icon still drawn by lucide (no sensible Tabler glyph): the kit's stroke, `filled` ignored. */
export function lucideFallback(glyph: LucideGlyph, name: string): LucideIcon {
  const Icon = forwardRef<SVGSVGElement, IconProps>(function Icon({ filled: _filled, strokeWidth = ICON_STROKE, ...rest }, ref) {
    return createElement(glyph, { ref, strokeWidth, ...rest });
  });
  Icon.displayName = name;
  return Icon;
}
