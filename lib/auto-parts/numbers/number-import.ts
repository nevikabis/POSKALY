import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { productPartNumbers, productRelations, products } from "@/lib/pg/schema";
import { ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { normalizeLookupCode } from "@/lib/catalog/barcodes";
import { addPartNumber, addRelation } from "@/lib/product-relations/product-relations";
import { normalizePartNumber } from "@/lib/product-relations/relation-rules";
import { chainSteps, isNumberKind, parseNumberImport, plannedSupersessions, type NumberImportLine, type NumberImportProblem } from "./number-chain-rules";

/**
 * BT Wave 2 Lane HP2 (D-750; 10-auto-parts.md "OEM, aftermarket ও supersession"): the bulk import of part numbers and
 * supersession chains, written through the shared base's writers (D-774 `addPartNumber`, `addRelation`), so every rule
 * they hold holds here: a circle refused under the business's advisory lock, one replacement per old part, the same
 * number on a part once.
 *
 * `dryRun` (the page's Preview) reads and checks without writing: which SKUs are unknown, which numbers the part already
 * has, which steps would close a circle. Applying writes line by line; a refused line is reported and the rest go on
 * (an import of 2,000 lines is not undone by one bad step). One BULK_ACTION audit row.
 */

export interface NumberImportResult {
  dryRun: boolean;
  lines: number;
  /** Numbers added (or that would be). */
  numbers: number;
  /** Supersession steps added (or that would be). */
  supersessions: number;
  alternates: number;
  /** Lines already true (the number held, the link kept). */
  unchanged: number;
  problems: NumberImportProblem[];
}

/** Each typed code's product: an SKU or barcode first, else a part number (the first part holding it). */
async function resolveCodes(codes: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const lookups = [...new Set(codes.map((code) => normalizeLookupCode(code)).filter(Boolean))];
  if (lookups.length) {
    const rows = await db
      .select({ id: products._id, sku: products.skuNormalized, barcode: products.barcodeNormalized })
      .from(products)
      .where(or(inArray(products.skuNormalized, lookups), inArray(products.barcodeNormalized, lookups)));
    for (const row of rows) {
      if (row.sku) out.set(`code:${row.sku}`, String(row.id));
      if (row.barcode && !out.has(`code:${row.barcode}`)) out.set(`code:${row.barcode}`, String(row.id));
    }
  }
  const numbers = [...new Set(codes.map((code) => normalizePartNumber(code)).filter(Boolean))];
  if (numbers.length) {
    const rows = await db
      .select({ productId: productPartNumbers.productId, number: productPartNumbers.numberNormalized })
      .from(productPartNumbers)
      .where(and(inArray(productPartNumbers.numberNormalized, numbers), eq(productPartNumbers.status, "active")));
    for (const row of rows) if (!out.has(`num:${row.number}`)) out.set(`num:${row.number}`, String(row.productId));
  }
  return out;
}

function productOfCode(found: ReadonlyMap<string, string>, code: string): string | null {
  return found.get(`code:${normalizeLookupCode(code)}`) ?? found.get(`num:${normalizePartNumber(code)}`) ?? null;
}

export async function importNumberChains(input: { text: string; dryRun?: boolean }, actor: { userId: string | null; audit: AuditContext }): Promise<NumberImportResult> {
  const dryRun = input.dryRun !== false;
  const parsed = parseNumberImport(input.text);
  if (parsed.lines.length === 0 && parsed.problems.length === 0) throw new ValidationError({ text: ["Paste at least one line: SKU,kind,value"] });
  const problems: NumberImportProblem[] = [...parsed.problems];
  const codes = parsed.lines.flatMap((line) => [line.sku, ...(line.kind === "chain" ? chainSteps(line.sku, line.value).flatMap((step) => [step.current, step.old]) : isNumberKind(line.kind) ? [] : [line.value])]);
  const found = await resolveCodes(codes);

  type Step = { line: number; current: string; old: string };
  const numberLines: Array<{ line: NumberImportLine; productId: string }> = [];
  const steps: Step[] = [];
  const alternates: Array<{ line: number; a: string; b: string }> = [];
  for (const line of parsed.lines) {
    const productId = productOfCode(found, line.sku);
    if (!productId) {
      problems.push({ line: line.line, message: `No product has the SKU or code ${line.sku}` });
      continue;
    }
    if (isNumberKind(line.kind)) numberLines.push({ line, productId });
    else if (line.kind === "alternate") {
      const other = productOfCode(found, line.value);
      if (!other) problems.push({ line: line.line, message: `No product has the code ${line.value}` });
      else if (other === productId) problems.push({ line: line.line, message: "A part is not its own alternate" });
      else alternates.push({ line: line.line, a: productId, b: other });
    } else {
      const pairs = line.kind === "chain" ? chainSteps(line.sku, line.value) : [{ current: line.sku, old: line.value }];
      for (const pair of pairs) {
        const current = productOfCode(found, pair.current);
        const old = productOfCode(found, pair.old);
        if (!current || !old) problems.push({ line: line.line, message: `No product has the code ${!current ? pair.current : pair.old}` });
        else if (current === old) problems.push({ line: line.line, message: "A part does not replace itself" });
        else steps.push({ line: line.line, current, old });
      }
    }
  }

  // What is kept already: the numbers on these parts, the chains, the alternates.
  const productIds = [...new Set([...numberLines.map((each) => each.productId), ...steps.flatMap((s) => [s.current, s.old]), ...alternates.flatMap((a) => [a.a, a.b])])];
  const heldNumbers = productIds.length
    ? await db.select({ productId: productPartNumbers.productId, number: productPartNumbers.numberNormalized }).from(productPartNumbers).where(and(inArray(productPartNumbers.productId, productIds), eq(productPartNumbers.status, "active")))
    : [];
  const held = new Set(heldNumbers.map((row) => `${row.productId}:${row.number}`));
  const links = await db
    .select({ kind: productRelations.kind, productId: productRelations.productId, relatedProductId: productRelations.relatedProductId })
    .from(productRelations)
    .where(and(eq(productRelations.status, "active"), inArray(productRelations.kind, ["supersedes", "alternate"])));
  const replacedBy = new Map<string, string>();
  const alternatePairs = new Set<string>();
  for (const link of links) {
    if (link.kind === "supersedes") replacedBy.set(String(link.relatedProductId), String(link.productId));
    else alternatePairs.add([String(link.productId), String(link.relatedProductId)].sort().join(":"));
  }

  const result: NumberImportResult = { dryRun, lines: parsed.lines.length, numbers: 0, supersessions: 0, alternates: 0, unchanged: 0, problems };
  const keptSteps = steps.filter((step) => replacedBy.get(step.old) === step.current);
  result.unchanged += keptSteps.length;
  const newSteps = steps.filter((step) => replacedBy.get(step.old) !== step.current);
  const stepProblems = plannedSupersessions(new Map(replacedBy), newSteps);
  const refusedLines = new Set(stepProblems.map((each) => each.line));
  problems.push(...stepProblems);

  for (const { line, productId } of numberLines) {
    const key = `${productId}:${normalizePartNumber(line.value)}`;
    if (held.has(key)) {
      result.unchanged += 1;
      continue;
    }
    held.add(key);
    if (!dryRun) {
      try {
        await addPartNumber(productId, { number: line.value, kind: line.kind as never, maker: line.maker });
      } catch (error) {
        problems.push({ line: line.line, message: messageOf(error) });
        continue;
      }
    }
    result.numbers += 1;
  }
  for (const step of newSteps) {
    if (refusedLines.has(step.line)) continue;
    if (!dryRun) {
      try {
        // The writer checks the circle again under its lock: a chain another person changed meanwhile is still refused.
        await addRelation({ kind: "supersedes", productId: step.current, relatedProductId: step.old, note: null }, { userId: actor.userId });
      } catch (error) {
        problems.push({ line: step.line, message: messageOf(error) });
        continue;
      }
    }
    result.supersessions += 1;
  }
  for (const pair of alternates) {
    const key = [pair.a, pair.b].sort().join(":");
    if (alternatePairs.has(key)) {
      result.unchanged += 1;
      continue;
    }
    alternatePairs.add(key);
    if (!dryRun) {
      try {
        await addRelation({ kind: "alternate", productId: pair.a, relatedProductId: pair.b, note: null }, { userId: actor.userId });
      } catch (error) {
        problems.push({ line: pair.line, message: messageOf(error) });
        continue;
      }
    }
    result.alternates += 1;
  }
  problems.sort((a, b) => a.line - b.line);
  if (!dryRun && result.numbers + result.supersessions + result.alternates > 0) {
    await audit(actor.audit, {
      action: "BULK_ACTION",
      resource: "product",
      changes: { summary: `Imported part numbers: ${result.numbers} numbers, ${result.supersessions} supersessions, ${result.alternates} alternates (${problems.length} lines refused)` },
    });
  }
  return result;
}

function messageOf(error: unknown): string {
  if (error instanceof ValidationError) {
    const errors = (error as { errors?: Record<string, string[]> }).errors;
    const first = errors ? Object.values(errors).flat()[0] : undefined;
    return first ?? error.message;
  }
  return error instanceof Error ? error.message : "Not saved";
}
