import postcss, { type ChildNode } from "postcss";
import { SaxesParser, type SaxesAttributeNS } from "saxes";
import { SVG_CONTENT_TYPE, SVG_UPLOAD_MAX_BYTES } from "@/lib/media-upload/vector-contract";
import { pictureSize, startsAsPicture, type PictureType } from "./picture-size";

/**
 * SVG logos and icons (the owner's request of 2026-11-29): the sanitizer every uploaded SVG passes before anything is
 * kept. It replaces R3.7's "never SVG" (D-130) for the logo and icon places only; the general upload still refuses one.
 * (Here, RC-4: the logo and icon keep the sanitized SVG beside their PNG, lib/media-upload/vector-upload.ts; any
 * other SVG upload, lib/media-upload/upload-file.ts, is sanitized and drawn the same way and keeps the PNG only.)
 *
 * How it works: the file is read by a strict XML parser (saxes, the parser jsdom uses), so a file that is not
 * well-formed XML is refused at its first error, and nothing here expands an entity (saxes knows the five XML ones and
 * no DTD: a reference to a declared entity is "undefined", so the file is refused, and the DOCTYPE itself is never
 * written out). The output is then WRITTEN from what the parser understood, never copied from the input: an element
 * or an attribute is written only when it is on the lists below, and every value is escaped. So a trick that makes
 * one parser read a file differently from another cannot carry markup through: whatever the browser later reads is
 * what this module wrote.
 *
 * What never comes out:
 *   - `<script>`, `<foreignObject>`, the animation elements (they can set an `href` after the fact), `<metadata>`,
 *     and any element that is not SVG's own (another namespace, or a name not on the list), each with what it holds;
 *   - every `on…` attribute, and every attribute not on the list;
 *   - an `href` / `xlink:href` that leaves the file: only `#id` stays, and on `<image>` a `data:` address of a PNG,
 *     JPEG, GIF or WebP picture whose bytes start as one. `<use>` and `<image>` without such an address go whole;
 *     `<a>` goes and what it wraps stays;
 *   - in CSS (`<style>`, `style="…"`, and the presentation attributes): `url(…)` to anything but `#id`, `@import`,
 *     `@font-face` and every other at-rule but the layout ones, `expression()`, `image-set()` and their kind, and
 *     anything written with a backslash escape (which could spell any of these);
 *   - the DOCTYPE with its entities, comments, processing instructions (`<?xml-stylesheet?>`) and the XML declaration.
 *
 * What is refused whole: a file that is not well-formed, not UTF-8, not an `<svg>` of SVG's namespace, larger than
 * {@link SVG_UPLOAD_MAX_BYTES} (as sent, or once written), nested past {@link SVG_MAX_DEPTH}, left with nothing to
 * draw, asking for more than {@link SVG_MAX_DRAWN_ELEMENTS} elements once its references are followed (a part
 * named in a style sheet counts as it does when named in an attribute; a fill, a stroke or a marker counts for every
 * shape inside the group that names it, and for the shapes a `<use>` that names it draws; a marker counts once per
 * vertex of each shape that wears it; an embedded picture counts by its pixels), a filter of more than {@link SVG_MAX_FILTER_PRIMITIVES}
 * primitives, or an embedded picture larger than {@link SVG_MAX_PICTURE_SIDE} pixels on a side.
 *
 * Pure: no I/O. The upload services (./vector-uploads.ts, the platform's brand images) call it, then render the PNG
 * from its output (./svg-raster.ts), which is the second check that the result is a drawable SVG.
 */

/** The largest SVG taken, and the largest sanitized SVG kept (escaping can make the output longer than the input): the contract's. */
export { SVG_UPLOAD_MAX_BYTES };
/** How deep elements may nest: a logo exported from a drawing tool nests a few dozen at most. */
export const SVG_MAX_DEPTH = 100;
/**
 * How many elements a file may draw once every `<use>`, paint, mask, marker and filter it names is followed. A file can
 * name one shape ten times, that group ten times, and so on: a few hundred bytes that ask a renderer for millions of
 * shapes (the renderer here gives up after 500,000, seven seconds later; a browser tab just hangs).
 */
export const SVG_MAX_DRAWN_ELEMENTS = 50_000;
/**
 * How many primitives one `<filter>` may chain. A renderer keeps every primitive's result until the chain ends (about
 * 4 MB each at the size a logo is drawn): 800 blurs in a row took 3.4 GB. A drop shadow is two or three primitives, a
 * glow four, and the heaviest filter a drawing tool writes for a logo is under ten.
 */
export const SVG_MAX_FILTER_PRIMITIVES = 32;
/**
 * The largest an embedded picture may be on either side. A PNG of 20000 x 20000 pixels at one bit each is 65 KB as a
 * file and 3.7 GB once drawn. A logo embedded in an SVG is a few hundred pixels across, and 4096 x 4096 is already
 * 64 MB unpacked.
 */
export const SVG_MAX_PICTURE_SIDE = 4096;
/** An embedded picture counts as this many pixels per element drawn: a 1000 x 1000 logo weighs 245 elements, a picture at the limit 4097. */
export const SVG_PICTURE_PIXELS_PER_ELEMENT = 4096;

export { SVG_CONTENT_TYPE };

export type SvgRefusalReason =
  | "empty"
  | "too_large"
  | "encoding"
  | "malformed"
  | "not_svg"
  | "too_deep"
  | "too_complex"
  | "picture_too_large"
  | "nothing_drawn";

const REFUSAL_MESSAGES: Record<SvgRefusalReason, string> = {
  empty: "The file is empty.",
  too_large: `An SVG may be at most ${SVG_UPLOAD_MAX_BYTES / 1024} KB. Simplify it or export it smaller.`,
  encoding: "The SVG is not UTF-8 text. Save it as UTF-8 and upload it again.",
  malformed: "This file is not a well-formed SVG. Export it again from your drawing tool as a plain SVG.",
  not_svg: "This file is not an SVG image.",
  too_deep: "This SVG nests its shapes too deeply. Export it again as a plain SVG.",
  too_complex: "This SVG repeats its shapes too many times to draw. Simplify it and upload it again.",
  picture_too_large: `This SVG contains a picture larger than ${SVG_MAX_PICTURE_SIDE} x ${SVG_MAX_PICTURE_SIDE} pixels. Shrink the picture or export the logo as plain shapes.`,
  nothing_drawn: "This SVG draws nothing that can be kept. Export the logo as plain shapes and upload it again.",
};

/** An SVG the sanitizer does not take, and why. */
export class SvgRefusedError extends Error {
  readonly reason: SvgRefusalReason;
  /** The parser's own words for a file that is not well-formed (a line and what was wrong); for logs, not for people. */
  readonly detail: string | null;

  constructor(reason: SvgRefusalReason, detail: string | null = null) {
    super(REFUSAL_MESSAGES[reason]);
    this.name = "SvgRefusedError";
    this.reason = reason;
    this.detail = detail;
  }
}

export interface SanitizedSvg {
  /** The SVG as it is kept and served: UTF-8, no declaration, only what the lists allow. */
  svg: string;
  /** What was taken out, each kind once, sorted (`element:script`, `attribute:onload`, `href:use`, `css`, `doctype`). */
  removed: string[];
}

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";

/** The elements written out. Anything else of SVG's goes with what it holds. */
const ELEMENTS: ReadonlySet<string> = new Set([
  "svg", "g", "defs", "symbol", "use", "switch", "title", "desc",
  "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "text", "tspan", "textPath", "image",
  "linearGradient", "radialGradient", "stop", "pattern", "clipPath", "mask", "marker",
  "filter", "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feConvolveMatrix", "feDiffuseLighting",
  "feDisplacementMap", "feDistantLight", "feDropShadow", "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR",
  "feGaussianBlur", "feImage", "feMerge", "feMergeNode", "feMorphology", "feOffset", "fePointLight", "feSpecularLighting",
  "feSpotLight", "feTile", "feTurbulence",
  "style",
]);

/** A link around a drawing: the link goes, the drawing stays. */
const UNWRAPPED: ReadonlySet<string> = new Set(["a"]);
/** The elements that draw: a file left with none of them is refused. */
const DRAWN: ReadonlySet<string> = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "image", "use"]);
/** The elements whose text is kept (SVG ignores text anywhere else). */
const TEXT_PARENTS: ReadonlySet<string> = new Set(["text", "tspan", "textPath", "title", "desc"]);
/** The elements that are nothing without an address: dropped whole when theirs is not kept. */
const NEEDS_HREF: ReadonlySet<string> = new Set(["use", "image"]);
/** The elements whose address may be an embedded picture. */
const EMBEDS_PICTURE: ReadonlySet<string> = new Set(["image", "feImage"]);

/** Attributes whose value is CSS (a paint, a filter, a font): kept when the value is safe CSS. */
const PRESENTATION_ATTRIBUTES: ReadonlySet<string> = new Set([
  "alignment-baseline", "baseline-shift", "clip", "clip-path", "clip-rule", "color", "color-interpolation",
  "color-interpolation-filters", "color-rendering", "direction", "display", "dominant-baseline", "enable-background",
  "fill", "fill-opacity", "fill-rule", "filter", "flood-color", "flood-opacity", "font-family", "font-size",
  "font-size-adjust", "font-stretch", "font-style", "font-variant", "font-weight", "glyph-orientation-horizontal",
  "glyph-orientation-vertical", "image-rendering", "isolation", "kerning", "letter-spacing", "lighting-color", "marker",
  "marker-end", "marker-mid", "marker-start", "mask", "mask-type", "mix-blend-mode", "opacity", "overflow", "paint-order",
  "pointer-events", "shape-rendering", "stop-color", "stop-opacity", "stroke", "stroke-dasharray", "stroke-dashoffset",
  "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity", "stroke-width", "text-anchor",
  "text-decoration", "text-rendering", "transform", "transform-box", "transform-origin", "unicode-bidi", "vector-effect",
  "visibility", "word-spacing", "writing-mode",
]);

/** Attributes that are numbers, names and lists: geometry, references by name, the filters' own. */
const PLAIN_ATTRIBUTES: ReadonlySet<string> = new Set([
  "id", "class", "lang", "role", "aria-label", "aria-hidden", "aria-labelledby", "aria-describedby", "systemLanguage",
  "version", "baseProfile", "viewBox", "preserveAspectRatio", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry",
  "width", "height", "d", "points", "pathLength", "dx", "dy", "rotate", "textLength", "lengthAdjust", "startOffset", "method",
  "spacing", "side", "gradientUnits", "gradientTransform", "spreadMethod", "fx", "fy", "fr", "offset", "patternUnits",
  "patternContentUnits", "patternTransform", "clipPathUnits", "maskUnits", "maskContentUnits", "markerUnits", "markerWidth",
  "markerHeight", "refX", "refY", "orient", "filterUnits", "primitiveUnits", "in", "in2", "result", "mode", "type", "values",
  "tableValues", "slope", "intercept", "amplitude", "exponent", "operator", "k1", "k2", "k3", "k4", "order", "kernelMatrix",
  "divisor", "bias", "targetX", "targetY", "edgeMode", "kernelUnitLength", "preserveAlpha", "surfaceScale",
  "diffuseConstant", "specularConstant", "specularExponent", "limitingConeAngle", "pointsAtX", "pointsAtY", "pointsAtZ",
  "azimuth", "elevation", "z", "scale", "xChannelSelector", "yChannelSelector", "stdDeviation", "radius", "baseFrequency",
  "numOctaves", "seed", "stitchTiles",
]);

// ── CSS ──

/** `url(#id)`, quoted or not: the one address CSS may name, a part of the same file. */
const LOCAL_CSS_URL = /url\(\s*(?:"#[^"\s()]+"|'#[^'\s()]+'|#[^\s"'()]+)\s*\)/gi;
/** The ids a piece of safe CSS names (`url(#id)`). */
const CSS_REFERENCE = /url\(\s*["']?#([^\s"'()]+)["']?\s*\)/gi;
/** Functions that fetch or run: every other way CSS has of naming an address, and old Internet Explorer's script. */
const FETCHING_CSS_FUNCTION = /(?:^|[^a-z0-9_-])(?:-[a-z]+-)?(?:image|image-set|cross-fade|element|expression|paint|src)\s*\(/i;
const CSS_PROPERTY_NAME = /^-{0,2}[a-z][a-z0-9-]*$/i;
/** Old browsers ran script from these two. */
const SCRIPTING_CSS_PROPERTIES: ReadonlySet<string> = new Set(["behavior", "-moz-binding"]);
/** A shape's outline set from CSS (`d: path(…)`) is not read for its vertices, which markers are weighed by: it is left to the `d` attribute. */
const UNCOUNTED_CSS_PROPERTIES: ReadonlySet<string> = new Set(["d"]);
/** The properties whose `url(#id)` is drawn at each vertex of a shape, not once. They are inherited. */
const MARKER_PROPERTIES: ReadonlySet<string> = new Set(["marker", "marker-start", "marker-mid", "marker-end"]);
/** The properties whose `url(#id)` is a paint server (a gradient, a pattern) drawn for every shape. They are inherited. */
const PAINT_PROPERTIES: ReadonlySet<string> = new Set(["fill", "stroke"]);
/** The at-rules kept: they arrange rules and fetch nothing. `@import`, `@font-face`, `@namespace` and the rest go. */
const CSS_AT_RULES: ReadonlySet<string> = new Set(["media", "supports", "keyframes", "-webkit-keyframes", "container", "layer"]);

/**
 * Whether a piece of CSS (a value, a selector, an at-rule's conditions) names no address outside the file and runs
 * nothing. A backslash is refused outright: an escape can spell `url(` or `@import` in a way no pattern here reads.
 */
export function isSafeCss(text: string): boolean {
  if (text.includes("\\") || text.includes("/*")) return false;
  if (/url\s*\(/i.test(text.replace(LOCAL_CSS_URL, ""))) return false;
  if (FETCHING_CSS_FUNCTION.test(text)) return false;
  return !/(?:java|vb)script\s*:/i.test(text);
}

/** Whether the text can be written between braces without changing where a rule ends. */
const closesNoBlock = (text: string) => !/[{};]/.test(text);

function safeDeclaration(node: ChildNode): string | null {
  if (node.type !== "decl") return null;
  const property = node.prop.trim();
  const lowered = property.toLowerCase();
  if (!CSS_PROPERTY_NAME.test(property) || SCRIPTING_CSS_PROPERTIES.has(lowered) || UNCOUNTED_CSS_PROPERTIES.has(lowered)) return null;
  if (!closesNoBlock(node.value)) return null;
  // Read as one text, name and value together: `javascript:alert(1)` parses as a property called "javascript".
  const declaration = `${property}:${node.value.trim()}${node.important ? "!important" : ""}`;
  return isSafeCss(declaration) ? declaration : null;
}

/**
 * The parts of the file a declaration draws with: its `url(#id)`s, apart by how they are drawn. A paint and a marker are
 * inherited: a group that names one draws it on every shape inside it.
 */
interface References {
  /** A mask, a filter, a clip: drawn once for the element that wears it, and not handed on. */
  uses: string[];
  /** A fill or a stroke that is a paint server: drawn for every shape that wears it or sits inside what does. */
  paints: string[];
  /** A marker: drawn at every vertex of every shape that wears it or sits inside what does. */
  markers: string[];
}

/** The parts a written declaration (`property:value`) names. */
function declarationReferences(declaration: string): References {
  const colon = declaration.indexOf(":");
  const ids = [...declaration.slice(colon + 1).matchAll(CSS_REFERENCE)].map((match) => match[1]!);
  const property = declaration.slice(0, colon).trim().toLowerCase();
  if (MARKER_PROPERTIES.has(property)) return { uses: [], paints: [], markers: ids };
  if (PAINT_PROPERTIES.has(property)) return { uses: [], paints: ids, markers: [] };
  return { uses: ids, paints: [], markers: [] };
}

/**
 * Which elements a style rule reaches, as far as its last compound selector tells (what comes before it only narrows
 * the rule): an element of one class, an element of one name, or any element at all. A selector that is anything but
 * a name and classes (`*`, `[a=b]`, `:not(.x)`, `&`) reaches any element: the count may be too high, never too low.
 */
type RuleSubject = { kind: "any" } | { kind: "class"; name: string } | { kind: "tag"; name: string };
const ANY_ELEMENT: RuleSubject = { kind: "any" };
const NAME_AND_CLASSES = /^([a-zA-Z][\w-]*)?((?:\.[\w-]+)*)$/;

function subjectsOf(selector: string): RuleSubject[] {
  return selector.split(",").map((one): RuleSubject => {
    const compound = one.trim().split(/[\s>+~]+/).pop() ?? "";
    const match = compound === "" ? null : NAME_AND_CLASSES.exec(compound);
    if (!match) return ANY_ELEMENT;
    // A compound of several classes is indexed under its first: an element of the others only is counted too, never missed.
    if (match[2]) return { kind: "class", name: match[2].slice(1).split(".")[0]! };
    if (match[1]) return { kind: "tag", name: match[1] };
    return ANY_ELEMENT;
  });
}

/** One style rule's draws, and whom they are for. */
interface SheetRule extends References {
  subject: RuleSubject;
}

/** The at-rules whose rules keep their own selectors; inside any other (`@keyframes`) a rule reaches any element. */
const LAYOUT_AT_RULES: ReadonlySet<string> = new Set(["media", "supports", "container", "layer"]);

/**
 * Writes the rules that are safe, from what postcss understood of them (never its copy of the source text), and
 * records into `sheet` which parts each declaration draws with. `subjects` is who the declarations at this level are for.
 */
function writeRules(nodes: readonly ChildNode[], removed: Set<string>, sheet: SheetRule[], subjects: readonly RuleSubject[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "comment") continue;
    if (node.type === "decl") {
      const declaration = safeDeclaration(node);
      if (declaration) {
        out += `${declaration};`;
        const { uses, paints, markers } = declarationReferences(declaration);
        if (uses.length > 0 || paints.length > 0 || markers.length > 0) for (const subject of subjects) sheet.push({ subject, uses, paints, markers });
      } else removed.add("css");
    } else if (node.type === "rule") {
      if (isSafeCss(node.selector) && !/[{}]/.test(node.selector)) out += `${node.selector.trim()}{${writeRules(node.nodes, removed, sheet, subjectsOf(node.selector))}}`;
      else removed.add("css");
    } else if (node.type === "atrule") {
      const name = node.name.toLowerCase();
      if (CSS_AT_RULES.has(name) && node.nodes && isSafeCss(node.params) && closesNoBlock(node.params)) {
        out += `@${name} ${node.params.trim()}{${writeRules(node.nodes, removed, sheet, LAYOUT_AT_RULES.has(name) ? subjects : [ANY_ELEMENT])}}`;
      } else removed.add("css");
    }
  }
  return out;
}

/**
 * A `<style>` element's text with everything unsafe taken out; "" when nothing safe is left or it does not parse. What
 * the kept rules draw with is added to `sheet`.
 */
function sanitizeStylesheet(css: string, removed: Set<string>, sheet: SheetRule[]): string {
  let written: string;
  const rules: SheetRule[] = [];
  try {
    written = writeRules(postcss.parse(css).nodes, removed, rules, [ANY_ELEMENT]);
  } catch {
    removed.add("css");
    return "";
  }
  // The whole sheet once more, as one text: what was written piece by piece must still read as safe together.
  if (!isSafeCss(written) || /@(?:import|font-face|namespace|charset)/i.test(written)) {
    removed.add("css");
    return "";
  }
  sheet.push(...rules);
  return written;
}

/** A `style="…"` attribute's declarations that are safe, or null when none is (or it holds anything but declarations). */
function sanitizeInlineStyle(value: string, removed: Set<string>): string | null {
  let nodes: readonly ChildNode[];
  try {
    const root = postcss.parse(`a{${value}}`);
    const rule = root.nodes.length === 1 ? root.nodes[0] : undefined;
    if (!rule || rule.type !== "rule" || rule.selector !== "a") throw new Error("not a declaration list");
    nodes = rule.nodes;
  } catch {
    removed.add("css");
    return null;
  }
  const kept: string[] = [];
  for (const node of nodes) {
    if (node.type === "comment") continue;
    const declaration = safeDeclaration(node);
    if (declaration) kept.push(declaration);
    else removed.add("css");
  }
  return kept.length > 0 ? kept.join(";") : null;
}

// ── Addresses ──

/** `#id`: a part of the same file. */
const LOCAL_REFERENCE = /^#[^\s#"'<>\\()]+$/;
const PICTURE_DATA_URL = /^data:image\/(png|jpeg|jpg|gif|webp);base64,([a-z0-9+/=\s]+)$/i;

/** What an `href` is kept as: the address as written out, and for an embedded picture its size in pixels. */
type KeptAddress = { kind: "kept"; address: string; pixels: number } | { kind: "oversized" } | null;

/**
 * The address as it is kept (`#id`, or an embedded picture's `data:` address without its line breaks), or null when it
 * is not kept. A picture must start as its type says, have a header that tells its size, and be at most
 * {@link SVG_MAX_PICTURE_SIDE} on each side: its size is read from the header, as decoding it is what costs.
 */
function safeAddress(element: string, value: string): KeptAddress {
  const address = value.trim();
  if (LOCAL_REFERENCE.test(address)) return element === "image" ? null : { kind: "kept", address, pixels: 0 };
  if (!EMBEDS_PICTURE.has(element)) return null;
  const picture = PICTURE_DATA_URL.exec(address);
  if (!picture) return null;
  const declared = picture[1]!.toLowerCase();
  const type: PictureType = declared === "jpg" ? "jpeg" : (declared as PictureType);
  const base64 = picture[2]!.replace(/\s+/g, "");
  const bytes = Buffer.from(base64, "base64");
  if (!startsAsPicture(type, bytes)) return null;
  const size = pictureSize(type, bytes);
  if (!size || size.width === 0 || size.height === 0) return null;
  if (size.width > SVG_MAX_PICTURE_SIDE || size.height > SVG_MAX_PICTURE_SIDE) return { kind: "oversized" };
  return { kind: "kept", address: `data:image/${type};base64,${base64}`, pixels: size.width * size.height };
}

// ── Writing ──

const escapeText = (text: string) => text.replace(/[&<>\r]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\r": "&#13;" })[char]!);
const escapeAttribute = (text: string) =>
  text.replace(/[&<>"\t\n\r]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\t": "&#9;", "\n": "&#10;", "\r": "&#13;" })[char]!);

/** Numbers as a path's `d` or a `points` list writes them (`-1.5e3`, `.5`, `1.`). */
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

/**
 * An upper bound on the vertices a marker is drawn at: every vertex of a path needs at least one number, and a closing
 * `z` is a vertex of its own, so the numbers and the `z`s together can not be fewer. Not exact (a command's several
 * numbers are one vertex), and that is the safe side.
 */
function verticesOf(element: string, outline: string): number {
  switch (element) {
    case "line":
      return 2;
    case "polyline":
    case "polygon":
      return Math.max(1, Math.ceil((outline.match(NUMBER)?.length ?? 0) / 2) + 1);
    case "path":
      return Math.max(1, (outline.match(NUMBER)?.length ?? 0) + (outline.match(/[zZ]/g)?.length ?? 0));
    default:
      return 1;
  }
}

interface KeptAttributes extends References {
  /** ` name="value"` for each attribute kept. */
  text: string;
  hasAddress: boolean;
  /** The parts an `href` names: what a `<use>` draws, what a pattern or a gradient takes its content from. */
  hrefs: string[];
  id: string | null;
  classes: string[];
  /** The pixels of the picture an `href` embeds, 0 for none. */
  pixels: number;
  oversizedPicture: boolean;
  /** How many times a marker is drawn on this element: once per vertex of its outline. */
  vertices: number;
}

/** The attributes of one element that are kept, and the parts of the file they draw with (a `<use>`'s target, a paint, a mask, a filter, a marker). */
function keptAttributes(element: string, attributes: Record<string, SaxesAttributeNS>, removed: Set<string>): KeptAttributes {
  let text = "";
  let hasAddress = false;
  let id: string | null = null;
  let classes: string[] = [];
  let pixels = 0;
  let oversizedPicture = false;
  let outline = "";
  const hrefs: string[] = [];
  const uses: string[] = [];
  const paints: string[] = [];
  const markers: string[] = [];
  const keep = (name: string, value: string) => {
    text += ` ${name}="${escapeAttribute(value)}"`;
  };
  /** An attribute or style whose value is CSS: `declarations` are `property:value` each. */
  const keepCss = (name: string, value: string, declarations: readonly string[]) => {
    keep(name, value);
    for (const declaration of declarations) {
      const found = declarationReferences(declaration);
      uses.push(...found.uses);
      paints.push(...found.paints);
      markers.push(...found.markers);
    }
  };
  for (const attribute of Object.values(attributes)) {
    const { uri, local, value } = attribute;
    // The namespaces are written once, on the root, by this module.
    if (uri === XMLNS_NS) continue;
    if ((uri === "" || uri === XLINK_NS) && local === "href") {
      const kept = safeAddress(element, value);
      if (kept === null) removed.add(`href:${element}`);
      else if (kept.kind === "oversized") oversizedPicture = true;
      else {
        keep(uri === XLINK_NS ? "xlink:href" : "href", kept.address);
        hasAddress = true;
        pixels += kept.pixels;
        if (kept.address.startsWith("#")) hrefs.push(kept.address.slice(1));
      }
    } else if (uri === XML_NS && (local === "space" || local === "lang")) keep(`xml:${local}`, value);
    else if (uri !== "") removed.add(`attribute:${attribute.name}`);
    else if (local === "style") {
      const style = sanitizeInlineStyle(value, removed);
      // A kept value holds no `;` inside a declaration (a declaration that did was refused), so splitting on it is exact.
      if (style !== null) keepCss("style", style, style.split(";"));
    } else if (PRESENTATION_ATTRIBUTES.has(local)) {
      if (isSafeCss(value)) keepCss(local, value, [`${local}:${value}`]);
      else removed.add("css");
    } else if (PLAIN_ATTRIBUTES.has(local)) {
      keep(local, value);
      if (local === "id") id = value;
      else if (local === "class") classes = value.split(/\s+/).filter(Boolean);
      else if (local === "d" || local === "points") outline = value;
    } else removed.add(`attribute:${/^on/i.test(local) ? "on*" : local}`);
  }
  return { text, hasAddress, hrefs, id, classes, pixels, oversizedPicture, vertices: verticesOf(element, outline), uses, paints, markers };
}

/**
 * One element of the file as a renderer will meet it: what it costs by itself, what it holds, and the parts of the
 * file it draws with. Kept as a tree until the whole file is read, because a style sheet can come after the elements
 * it paints.
 */
interface Part extends References {
  name: string;
  id: string | null;
  classes: string[];
  /** The element that holds it (null for the root). */
  parent: Part | null;
  /** The elements it counts as by itself: 1, and a picture's pixels besides. */
  cost: number;
  /** How many times a marker is drawn on it. */
  vertices: number;
  /** The parts its `href` names (a `<use>`'s target). */
  hrefs: string[];
  children: Part[];
}

/** The style sheets' draws, by who they are for; only parts that are in the file. */
interface SheetIndex {
  any: References;
  byClass: Map<string, References>;
  byTag: Map<string, References>;
}

function indexSheet(rules: readonly SheetRule[], byId: ReadonlyMap<string, Part>): SheetIndex {
  const empty = (): References => ({ uses: [], paints: [], markers: [] });
  const index: SheetIndex = { any: empty(), byClass: new Map(), byTag: new Map() };
  const present = (ids: readonly string[]) => ids.filter((id) => byId.has(id));
  for (const rule of rules) {
    let target: References;
    if (rule.subject.kind === "any") target = index.any;
    else {
      const map = rule.subject.kind === "class" ? index.byClass : index.byTag;
      target = map.get(rule.subject.name) ?? empty();
      map.set(rule.subject.name, target);
    }
    target.uses.push(...present(rule.uses));
    target.paints.push(...present(rule.paints));
    target.markers.push(...present(rule.markers));
  }
  for (const group of [index.any, ...index.byClass.values(), ...index.byTag.values()]) {
    group.uses = [...new Set(group.uses)];
    group.paints = [...new Set(group.paints)];
    group.markers = [...new Set(group.markers)];
  }
  return index;
}

/** What an element passes down: the paints and the markers it is drawn with, which what it holds is drawn with too. */
interface Inherited {
  paints: readonly string[];
  markers: readonly string[];
  /** The two lists as one text, to tell one situation from another. */
  key: string;
}

const NOTHING_INHERITED: Inherited = { paints: [], markers: [], key: "" };
/** The elements a paint is drawn for. A marker is drawn on the ones that have vertices. */
const PAINTED: ReadonlySet<string> = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text"]);
const MARKED: ReadonlySet<string> = new Set(["path", "line", "polyline", "polygon"]);

/** `inherited` with `own` added; `inherited` itself when `own` adds nothing. */
function passedOn(inherited: Inherited, own: Pick<References, "paints" | "markers">): Inherited {
  const joined = (base: readonly string[], more: readonly string[]) => {
    const all = new Set(base);
    for (const id of more) all.add(id);
    return all.size === base.length ? base : [...all];
  };
  const paints = joined(inherited.paints, own.paints);
  const markers = joined(inherited.markers, own.markers);
  if (paints === inherited.paints && markers === inherited.markers) return inherited;
  return { paints, markers, key: `${paints.join(",")}|${markers.join(",")}` };
}

/**
 * How many elements the root draws once every reference is followed, counted no further than one past the limit. A
 * part that names itself, directly or through others, adds nothing the second time (a renderer draws no loop).
 *
 * What a part is drawn with is what its own attributes name and what the style sheets name for it. A paint and a
 * marker are inherited, as in a renderer: a group's fill is drawn on every shape inside the group, and a `<use>`'s
 * on every shape of the part it names. A marker is drawn at each vertex of a shape, so it counts that many times.
 * A part that is drawn with something it then overrides is counted as if it were not: too high, never too low.
 */
function drawnElements(root: Part, byId: ReadonlyMap<string, Part>, sheet: readonly SheetRule[]): number {
  const ceiling = SVG_MAX_DRAWN_ELEMENTS + 1;
  /** A part's weight by what it was drawn with: a named part is read once for each way it is met. */
  const known = new Map<string, number>();
  const open = new Set<string>();
  const index = indexSheet(sheet, byId);
  const present = (ids: readonly string[]) => ids.filter((id) => byId.has(id));
  const own = new Map<Part, References>();
  /** What a part names itself and what the style sheets name for it, of parts that are in the file. */
  const ownOf = (part: Part): References => {
    const before = own.get(part);
    if (before) return before;
    const sources = [part, index.any, ...part.classes.map((name) => index.byClass.get(name)), index.byTag.get(part.name)];
    const found: References = { uses: [], paints: [], markers: [] };
    for (const source of sources) {
      if (!source) continue;
      found.uses.push(...present(source.uses));
      found.paints.push(...present(source.paints));
      found.markers.push(...present(source.markers));
    }
    own.set(part, found);
    return found;
  };
  const lexical = new Map<Part, Inherited>();
  /** What a part inherits from the elements that hold it. */
  const inheritedOf = (part: Part): Inherited => {
    if (!part.parent) return NOTHING_INHERITED;
    const before = lexical.get(part);
    if (before) return before;
    const found = passedOn(inheritedOf(part.parent), ownOf(part.parent));
    lexical.set(part, found);
    return found;
  };
  /** A named part, as it is drawn on its own (a paint server, a marker, a filter): with what its own parents pass down. */
  const weighId = (id: string): number => weighNamed(id, null);
  /** A named part drawn by an element that names it by `href`: with what that element passes down. */
  const weighNamed = (id: string, inherited: Inherited | null): number => {
    const target = byId.get(id);
    if (!target || open.has(id)) return 0;
    const key = inherited ? `${id}@${inherited.key}` : id;
    const before = known.get(key);
    if (before !== undefined) return before;
    const counted = weigh(target, inherited ?? inheritedOf(target));
    known.set(key, counted);
    return counted;
  };
  const weigh = (part: Part, inherited: Inherited): number => {
    const entered = part.id !== null && !open.has(part.id);
    if (entered) open.add(part.id!);
    try {
      let total = part.cost;
      const add = (amount: number) => {
        total = Math.min(ceiling, total + amount);
        return total >= ceiling;
      };
      const mine = ownOf(part);
      const passed = passedOn(inherited, mine);
      for (const child of part.children) if (add(weigh(child, passed))) return ceiling;
      for (const id of mine.uses) if (add(weighId(id))) return ceiling;
      for (const id of part.hrefs) if (add(weighNamed(id, passed))) return ceiling;
      if (PAINTED.has(part.name)) for (const id of passed.paints) if (add(weighId(id))) return ceiling;
      if (MARKED.has(part.name)) for (const id of passed.markers) if (add(weighId(id) * part.vertices)) return ceiling;
      return total;
    } finally {
      if (entered) open.delete(part.id!);
    }
  };
  try {
    return weigh(root, NOTHING_INHERITED);
  } catch (error) {
    // A chain of references thousands of parts long: too deep to follow, so too much to draw.
    if (error instanceof RangeError) return ceiling;
    throw error;
  }
}

/** The bytes as UTF-8 text without a byte-order mark; refuses UTF-16 and bytes that are not UTF-8. */
function textOf(input: Buffer | Uint8Array | string): string {
  if (typeof input === "string") return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(input);
  } catch {
    throw new SvgRefusedError("encoding");
  }
}

type Frame = ({ mode: "keep" } & Part) | { mode: "unwrap" } | { mode: "style"; css: string[] };

/** The SVG with everything that is not a drawing taken out; throws {@link SvgRefusedError} for a file that is not one. */
export function sanitizeSvg(input: Buffer | Uint8Array | string): SanitizedSvg {
  const size = typeof input === "string" ? Buffer.byteLength(input, "utf8") : input.length;
  if (size === 0) throw new SvgRefusedError("empty");
  if (size > SVG_UPLOAD_MAX_BYTES) throw new SvgRefusedError("too_large");
  const source = textOf(input);

  const removed = new Set<string>();
  const out: string[] = [];
  /** An opening tag is written without its end until the next thing says whether it has content (`<path …/>`). */
  let openPending = false;
  const write = (text: string) => {
    if (openPending) out.push(">");
    openPending = false;
    out.push(text);
  };
  const stack: Frame[] = [];
  let depth = 0;
  /** How deep inside a dropped element the parser is: nothing is written until it is 0 again. */
  let skipping = 0;
  let drawn = 0;
  let rootSeen = false;
  /** The named parts of the file (the first of a name), and what the style sheets draw with. */
  const partsById = new Map<string, Part>();
  const sheet: SheetRule[] = [];
  /** The first reason to refuse the file (once set, nothing more is written), and the whole file as a part. */
  const state: { refusal: SvgRefusedError | null; root: Part | null } = { refusal: null, root: null };
  const refuse = (reason: SvgRefusalReason, detail: string | null = null) => {
    state.refusal ??= new SvgRefusedError(reason, detail);
  };
  /** The nearest element being written (a link that was unwrapped is not one). */
  const writtenParent = () => {
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const frame = stack[index]!;
      if (frame.mode !== "unwrap") return frame;
    }
    return null;
  };

  // XML 1.0 whatever the file declares: 1.1 lets control characters through as references.
  const parser = new SaxesParser({ xmlns: true, position: true, forceXMLVersion: true, defaultXMLVersion: "1.0" });
  parser.on("error", (error) => refuse("malformed", error.message));
  parser.on("doctype", () => removed.add("doctype"));
  parser.on("comment", () => removed.add("comment"));
  parser.on("processinginstruction", (instruction) => removed.add(`instruction:${instruction.target}`));
  parser.on("opentag", (tag) => {
    if (state.refusal) return;
    depth += 1;
    if (depth > SVG_MAX_DEPTH) return refuse("too_deep");
    if (skipping > 0) {
      skipping += 1;
      return;
    }
    if (!rootSeen) {
      rootSeen = true;
      if (tag.uri !== SVG_NS || tag.local !== "svg") return refuse("not_svg");
    }
    const drop = (what: string) => {
      removed.add(what);
      skipping = 1;
    };
    const parent = writtenParent();
    // A style sheet holds text only.
    if (parent?.mode === "style") return drop(`element:${tag.name}`);
    if (tag.uri !== SVG_NS) return drop(`element:${tag.name}`);
    if (UNWRAPPED.has(tag.local)) {
      removed.add(`element:${tag.local}`);
      stack.push({ mode: "unwrap" });
      return;
    }
    if (!ELEMENTS.has(tag.local)) return drop(`element:${tag.local}`);
    if (tag.local === "style") {
      stack.push({ mode: "style", css: [] });
      return;
    }
    const attributes = keptAttributes(tag.local, tag.attributes, removed);
    if (attributes.oversizedPicture) return refuse("picture_too_large");
    if (NEEDS_HREF.has(tag.local) && !attributes.hasAddress) return drop(`element:${tag.local}`);
    if (DRAWN.has(tag.local)) drawn += 1;
    const namespaces = stack.length === 0 ? ` xmlns="${SVG_NS}" xmlns:xlink="${XLINK_NS}"` : "";
    write(`<${tag.local}${namespaces}${attributes.text}`);
    openPending = true;
    stack.push({
      mode: "keep",
      name: tag.local,
      id: attributes.id,
      classes: attributes.classes,
      cost: 1 + Math.floor(attributes.pixels / SVG_PICTURE_PIXELS_PER_ELEMENT),
      vertices: attributes.vertices,
      hrefs: attributes.hrefs,
      uses: attributes.uses,
      paints: attributes.paints,
      markers: attributes.markers,
      parent: null,
      children: [],
    });
  });
  parser.on("closetag", () => {
    if (state.refusal) return;
    depth -= 1;
    if (skipping > 0) {
      skipping -= 1;
      return;
    }
    const frame = stack.pop();
    if (!frame || frame.mode === "unwrap") return;
    if (frame.mode === "style") {
      const css = sanitizeStylesheet(frame.css.join(""), removed, sheet);
      if (css) write(`<style>${escapeText(css)}</style>`);
      return;
    }
    if (openPending) {
      out.push("/>");
      openPending = false;
    } else out.push(`</${frame.name}>`);
    if (frame.name === "filter" && frame.children.filter((child) => child.name.startsWith("fe")).length > SVG_MAX_FILTER_PRIMITIVES) return refuse("too_complex");
    // What it draws counts for whatever holds it, and for whatever names it.
    if (frame.id !== null && !partsById.has(frame.id)) partsById.set(frame.id, frame);
    const parent = writtenParent();
    if (parent?.mode === "keep") {
      parent.children.push(frame);
      frame.parent = parent;
    } else if (!parent) state.root = frame;
  });
  const onText = (text: string) => {
    if (state.refusal || skipping > 0) return;
    const parent = writtenParent();
    if (!parent) return;
    if (parent.mode === "style") parent.css.push(text);
    else if (parent.mode === "keep" && TEXT_PARENTS.has(parent.name)) write(escapeText(text));
  };
  parser.on("text", onText);
  parser.on("cdata", onText);

  try {
    parser.write(source).close();
  } catch (error) {
    refuse("malformed", error instanceof Error ? error.message : String(error));
  }
  if (state.refusal) throw state.refusal;
  if (!rootSeen) throw new SvgRefusedError("not_svg");
  if (drawn === 0) throw new SvgRefusedError("nothing_drawn");
  if (state.root && drawnElements(state.root, partsById, sheet) > SVG_MAX_DRAWN_ELEMENTS) throw new SvgRefusedError("too_complex");

  const svg = out.join("");
  if (Buffer.byteLength(svg, "utf8") > SVG_UPLOAD_MAX_BYTES) throw new SvgRefusedError("too_large");
  return { svg, removed: [...removed].sort() };
}
