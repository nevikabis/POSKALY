import { normalizePartNumber, PART_NUMBER_KINDS, RELATION_LIMITS, supersessionCycle, type PartNumberKind } from "@/lib/product-relations/relation-rules";

/**
 * BT Wave 2 Lane HP2 (D-750; 10-auto-parts.md "OEM, aftermarket ও supersession"): the bulk import of part numbers and
 * supersession chains, its pure half (the page's preview and the server read the same lines).
 *
 * One line a fact, comma or tab separated, a header line optional:
 *
 *   SKU,kind,value[,maker]
 *   BP-FZ-22,oem,04465-KWB-901,Yamaha        a number the part is known by (oem, aftermarket, old, maker)
 *   BP-FZ-22,supersedes,BP-FZ-18             the part replaces an older one (its SKU, barcode or one of its numbers)
 *   BP-FZ-22,alternate,BP-FZ-22-BOSCH        another part sold in its place (OEM ↔ aftermarket)
 *   BP-FZ-22,chain,BP-FZ-14 > BP-FZ-18       the whole chain up to this part, oldest first: one `supersedes` per step
 *
 * A step that would turn the chain back on itself is refused (that line alone); so is a second replacement of the same old
 * part. At most 2,000 lines.
 */

export const NUMBER_IMPORT_KINDS = [...PART_NUMBER_KINDS, "supersedes", "alternate", "chain"] as const;
export type NumberImportKind = (typeof NUMBER_IMPORT_KINDS)[number];
export const NUMBER_IMPORT_LIMIT = 2_000;

export interface NumberImportLine {
  /** The line's number in the text (1-based), for the report. */
  line: number;
  sku: string;
  kind: NumberImportKind;
  value: string;
  maker: string | null;
}

export interface NumberImportProblem {
  line: number;
  message: string;
}

const HEADER = /^\s*sku\s*[,\t]\s*kind\b/i;

/** Splits the pasted text into lines; the ones that cannot be read come back as problems. */
export function parseNumberImport(text: string): { lines: NumberImportLine[]; problems: NumberImportProblem[] } {
  const lines: NumberImportLine[] = [];
  const problems: NumberImportProblem[] = [];
  const raw = String(text ?? "").split(/\r?\n/);
  raw.forEach((source, index) => {
    const line = index + 1;
    if (!source.trim() || source.trim().startsWith("#") || (index === 0 && HEADER.test(source))) return;
    const cells = source.split(source.includes("\t") ? "\t" : ",").map((cell) => cell.trim());
    const [sku = "", kindText = "", value = "", maker = ""] = cells;
    const kind = kindText.toLowerCase() as NumberImportKind;
    if (!sku) return void problems.push({ line, message: "The SKU is missing" });
    if (!NUMBER_IMPORT_KINDS.includes(kind)) return void problems.push({ line, message: `The kind is one of ${NUMBER_IMPORT_KINDS.join(", ")}` });
    if (!value) return void problems.push({ line, message: "The value is missing" });
    if ((PART_NUMBER_KINDS as readonly string[]).includes(kind)) {
      if (!normalizePartNumber(value)) return void problems.push({ line, message: "The number has no letters or digits" });
      if (value.length > RELATION_LIMITS.number) return void problems.push({ line, message: `A number of at most ${RELATION_LIMITS.number} characters` });
    }
    if (maker.length > RELATION_LIMITS.maker) return void problems.push({ line, message: `A maker of at most ${RELATION_LIMITS.maker} characters` });
    lines.push({ line, sku, kind, value, maker: maker || null });
  });
  if (lines.length > NUMBER_IMPORT_LIMIT) problems.push({ line: lines[NUMBER_IMPORT_LIMIT]!.line, message: `At most ${NUMBER_IMPORT_LIMIT} lines at a time` });
  return { lines: lines.slice(0, NUMBER_IMPORT_LIMIT), problems };
}

/** A `chain` line's steps (oldest first, the line's own part last) as `[current, old]` pairs. */
export function chainSteps(sku: string, value: string): Array<{ current: string; old: string }> {
  const parts = [...value.split(">").map((each) => each.trim()).filter(Boolean), sku.trim()];
  const steps: Array<{ current: string; old: string }> = [];
  for (let i = 1; i < parts.length; i += 1) steps.push({ current: parts[i]!, old: parts[i - 1]! });
  return steps;
}

export function isNumberKind(kind: NumberImportKind): kind is PartNumberKind {
  return (PART_NUMBER_KINDS as readonly string[]).includes(kind);
}

/**
 * The preview's check of the supersession steps in order against the chains already kept (`replacedBy`: old → current):
 * each step that would close a circle, or give an old part a second replacement, is a problem; the others are added to the
 * map as they would be, so a later line sees them.
 */
export function plannedSupersessions(replacedBy: Map<string, string>, steps: ReadonlyArray<{ line: number; current: string; old: string }>): NumberImportProblem[] {
  const problems: NumberImportProblem[] = [];
  for (const step of steps) {
    const held = replacedBy.get(step.old);
    if (held === step.current) continue;
    if (held) {
      problems.push({ line: step.line, message: "That old part already has a replacement: void it first" });
      continue;
    }
    if (supersessionCycle(replacedBy, step.current, step.old)) {
      problems.push({ line: step.line, message: "The chain would go round in a circle" });
      continue;
    }
    replacedBy.set(step.old, step.current);
  }
  return problems;
}
