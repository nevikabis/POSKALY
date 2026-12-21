import { and, eq, inArray } from "drizzle-orm";
import { ctrEventSessions, ctrPackageItems, ctrPackageSections, ctrPackages, ctrSessionMenuLines, productVariants, products } from "@/lib/pg/schema";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { failIf, isId, moneyOk, problemsBag, round4, textOrNull, type CateringActor } from "../catering-actor";
import { choiceProblems, type SectionChoice } from "../packages/package-rules";
import type { CateringEventView } from "./event-read";
import { menuTotal, packageQty, sessionGuests } from "./event-rules";
import { changeEvent, requireEditable, sessionOf } from "./events";
import { recordChangeInTx, touchEventInTx } from "./event-status";

/**
 * BT C1 Catering (D-805; §৪ `ctr_session_menu_lines`): a session's menu, replaced as a whole.
 *
 * - A **package** (priced per guest; a typed price per guest replaces the package's for this session) with the dishes
 *   chosen for its sections, each section between its fewest and most. The package line counts the guests, at least the
 *   package's fewest; each chosen dish is a line of the package (its portion per guest kept for C3's cooking plan) at its
 *   extra price per guest (0: in the package).
 * - An **extra**: something sold apart (a dessert counter, soft drinks), its quantity and price per piece.
 *
 * The replaced lines are written to the event's history (`menu`, before and after). A menu changed after the terms were
 * accepted makes a new quotation due (the event's `requoteDue`).
 */

export interface MenuPackageInput {
  packageId: string;
  /** A price per guest for this session (none: the package's). */
  unitPrice?: number | null;
  choices: readonly SectionChoice[];
}

export interface MenuExtraInput {
  productId: string;
  variantId?: string | null;
  qty: number;
  unitPrice: number;
  note?: string | null;
}

export interface MenuInput {
  version?: number | null;
  packages: readonly MenuPackageInput[];
  extras?: readonly MenuExtraInput[] | null;
  reason?: string | null;
}

const MAX_LINES = 200;

export function menuProblems(input: MenuInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  const packages = Array.isArray(input?.packages) ? input.packages : null;
  const extras = input?.extras ?? [];
  if (!packages) add("packages", "Send the session's packages (none: an empty list)");
  if (!Array.isArray(extras)) add("extras", "Send the session's extras (none: an empty list)");
  if (!packages || !Array.isArray(extras)) return problems;
  if (packages.length > 10) add("packages", "At most 10 packages a session");
  const seen = new Set<string>();
  packages.forEach((pkg, index) => {
    if (!isId(pkg?.packageId)) add(`packages.${index}.packageId`, "Choose the package");
    else if (seen.has(pkg.packageId.toLowerCase())) add(`packages.${index}.packageId`, "Each package once a session");
    else seen.add(pkg.packageId.toLowerCase());
    if (pkg?.unitPrice !== undefined && pkg.unitPrice !== null && !moneyOk(pkg.unitPrice)) add(`packages.${index}.unitPrice`, "Enter the price for one guest");
    if (!Array.isArray(pkg?.choices)) add(`packages.${index}.choices`, "Send the dishes chosen");
    else
      pkg.choices.forEach((choice: SectionChoice, choiceIndex: number) => {
        if (!isId(choice?.sectionId) || !isId(choice?.productId) || (choice.variantId && !isId(choice.variantId))) add(`packages.${index}.choices.${choiceIndex}`, "Choose a dish of the section");
      });
  });
  if (extras.length > 50) add("extras", "At most 50 extras a session");
  extras.forEach((extra, index) => {
    if (!isId(extra?.productId)) add(`extras.${index}.productId`, "Choose the item");
    if (extra?.variantId && !isId(extra.variantId)) add(`extras.${index}.variantId`, "Choose the item's variant");
    if (!(typeof extra?.qty === "number" && Number.isFinite(extra.qty) && extra.qty > 0 && extra.qty <= 1_000_000)) add(`extras.${index}.qty`, "Enter how many");
    if (!moneyOk(extra?.unitPrice)) add(`extras.${index}.unitPrice`, "Enter the price of one");
  });
  const lines = packages.reduce((sum, pkg) => sum + 1 + (Array.isArray(pkg?.choices) ? pkg.choices.length : 0), 0) + extras.length;
  if (lines > MAX_LINES) add("packages", `At most ${MAX_LINES} menu lines a session`);
  return problems;
}

export async function setSessionMenu(sessionId: string, input: MenuInput, actor: CateringActor): Promise<CateringEventView> {
  failIf(menuProblems(input));
  const session = await sessionOf(sessionId);
  return changeEvent("catering.session.menu", session.eventId, actor, input.version, async (tx, row) => {
    requireEditable(row);
    const [current] = await tx.select().from(ctrEventSessions).where(eq(ctrEventSessions._id, session._id)).limit(1).for("update");
    if (!current) throw new NotFoundError("Session");
    if (current.status !== "planned") throw new ConflictError(current.status === "served" ? "This session was served" : "This session is cancelled");
    const guests = sessionGuests({ guestsExpected: current.guestsExpected, guestsGuaranteed: current.guestsGuaranteed ?? null });

    const packagesBefore = await tx.select({ packageId: ctrSessionMenuLines.packageId }).from(ctrSessionMenuLines).where(eq(ctrSessionMenuLines.sessionId, current._id));
    const packageIds = input.packages.map((pkg) => pkg.packageId.toLowerCase());
    const pkgs = packageIds.length ? await tx.select().from(ctrPackages).where(inArray(ctrPackages._id, packageIds)) : [];
    const sections = packageIds.length ? await tx.select().from(ctrPackageSections).where(and(inArray(ctrPackageSections.packageId, packageIds), eq(ctrPackageSections.status, "active"))) : [];
    const items = packageIds.length ? await tx.select().from(ctrPackageItems).where(and(inArray(ctrPackageItems.packageId, packageIds), eq(ctrPackageItems.status, "active"))) : [];
    const problems: Record<string, string[]> = {};
    const lines: Array<typeof ctrSessionMenuLines.$inferInsert> = [];
    let sortOrder = 0;
    input.packages.forEach((sent, index) => {
      const packageId = sent.packageId.toLowerCase();
      const pkg = pkgs.find((entry) => entry._id === packageId);
      if (!pkg) {
        (problems[`packages.${index}.packageId`] ??= []).push("Package not found");
        return;
      }
      // An archived package stays on a menu that already had it; a new menu cannot take it.
      if (pkg.status !== "active" && !packagesBefore.some((line) => line.packageId === packageId)) {
        (problems[`packages.${index}.packageId`] ??= []).push("This package is archived");
        return;
      }
      const choices = sent.choices.map((choice) => ({ sectionId: choice.sectionId.toLowerCase(), productId: choice.productId.toLowerCase(), variantId: choice.variantId ? choice.variantId.toLowerCase() : null }));
      const ownSections = sections
        .filter((section) => section.packageId === packageId)
        .map((section) => ({
          id: section._id,
          name: section.name,
          minChoose: section.minChoose,
          maxChoose: section.maxChoose,
          items: items.filter((item) => item.sectionId === section._id).map((item) => ({ productId: item.productId, variantId: item.variantId ?? null })),
        }));
      const wrong = choiceProblems(ownSections, choices);
      if (wrong.length) {
        (problems[`packages.${index}.choices`] ??= []).push(...wrong);
        return;
      }
      lines.push({
        _id: newId(),
        sessionId: current._id,
        kind: "package",
        packageId,
        productId: pkg.productId,
        portionPerGuest: 0,
        qty: packageQty(guests, pkg.minGuests),
        unitPrice: sent.unitPrice === undefined || sent.unitPrice === null ? Number(pkg.pricePerGuest) : round4(sent.unitPrice),
        sortOrder: sortOrder++,
      });
      for (const choice of choices) {
        const item = items.find((entry) => entry.sectionId === choice.sectionId && entry.productId === choice.productId && (entry.variantId ?? null) === choice.variantId)!;
        lines.push({
          _id: newId(),
          sessionId: current._id,
          kind: "dish",
          packageId,
          sectionId: choice.sectionId,
          productId: item.productId,
          variantId: item.variantId ?? null,
          portionPerGuest: Number(item.portionPerGuest),
          qty: guests,
          unitPrice: Number(item.extraPrice),
          sortOrder: sortOrder++,
        });
      }
    });
    const extras = input.extras ?? [];
    if (extras.length) {
      const productIds = [...new Set(extras.map((extra) => extra.productId.toLowerCase()))];
      const found = await tx.select({ id: products._id }).from(products).where(inArray(products._id, productIds));
      const variantIds = extras.filter((extra) => extra.variantId).map((extra) => extra.variantId!.toLowerCase());
      const variants = variantIds.length ? await tx.select({ id: productVariants._id, productId: productVariants.productId }).from(productVariants).where(inArray(productVariants._id, variantIds)) : [];
      extras.forEach((extra, index) => {
        const productId = extra.productId.toLowerCase();
        const variantId = extra.variantId ? extra.variantId.toLowerCase() : null;
        if (!found.some((product) => product.id === productId)) (problems[`extras.${index}.productId`] ??= []).push("Item not found");
        else if (variantId && variants.find((variant) => variant.id === variantId)?.productId !== productId) (problems[`extras.${index}.variantId`] ??= []).push("Not this item's variant");
        else lines.push({ _id: newId(), sessionId: current._id, kind: "extra", productId, variantId, portionPerGuest: 0, qty: extra.qty, unitPrice: round4(extra.unitPrice), note: textOrNull(extra.note, 300), sortOrder: sortOrder++ });
      });
    }
    if (Object.keys(problems).length) throw new ValidationError(problems);

    const before = await tx.select().from(ctrSessionMenuLines).where(eq(ctrSessionMenuLines.sessionId, current._id));
    const summary = (rows: ReadonlyArray<{ kind: string; productId: string; qty: number | string; unitPrice: number | string }>) => ({
      lines: rows.map((line) => ({ kind: line.kind, productId: line.productId, qty: Number(line.qty), unitPrice: Number(line.unitPrice) })),
      total: menuTotal(rows.map((line) => ({ kind: line.kind as "package", qty: Number(line.qty), unitPrice: Number(line.unitPrice) }))),
    });
    // A menu is one document of the session: replaced whole, the old one kept in the history.
    await tx.delete(ctrSessionMenuLines).where(eq(ctrSessionMenuLines.sessionId, current._id));
    if (lines.length) await tx.insert(ctrSessionMenuLines).values(lines);
    await touchEventInTx(tx, row._id);
    const reason = textOrNull(input.reason, 300);
    const detail = { before: summary(before), after: summary(lines.map((line) => ({ kind: line.kind, productId: line.productId, qty: line.qty as number, unitPrice: (line.unitPrice ?? 0) as number }))) };
    await recordChangeInTx(tx, { eventId: row._id, sessionId: current._id, kind: "menu", detail, reason }, actor);
    if (row.termsId) {
      await audit(actor.audit, { action: "UPDATE", resource: "cateringEvent", resourceId: row._id, resourceName: row.number, changes: { before: { total: detail.before.total }, after: { total: detail.after.total }, summary: `Event ${row.number}: ${current.name} menu changed after the terms were accepted` } }, { tx });
    }
  });
}

