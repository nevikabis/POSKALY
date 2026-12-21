import "server-only";
import { isValidId } from "@/lib/ids";

import { eq } from "drizzle-orm";
import {
  nextDocumentNumber,
  normalizeNumberPrefix,
  type NextDocumentNumberOptions,
} from "@/lib/numbering";
import { getDb } from "@/lib/pg/client";
import { locations } from "@/lib/pg/schema";
import {
  documentNumbering,
  numberingUsesBranchCode,
  type DocumentNumbering,
  type NumberedDocument,
} from "@/lib/settings/sections/numbering";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * What lib/numbering.ts's counter takes besides the number's own parts: where
 * numbers of this kind are stored (`seedFrom`) and the caller's transaction.
 * Passed through untouched, so the counter's options are its own to change.
 */
type CounterOptions = Omit<NextDocumentNumberOptions, "kind" | "prefix" | "width">;

/**
 * The next number of a document kind, as Settings → Numbering says: its
 * prefix and padding, one atomic counter per kind and prefix (lib/numbering.ts).
 *
 * Every numbered document takes its number here: T1's sale and return, G2's
 * customer receipt, P1's purchase order, goods receipt, bill, payment and
 * purchase return (debit note),
 * G1's journal, I1's transfer, adjustment and count, L1's gift card.
 *
 * ```ts
 * const number = await nextDocumentNumberFor("po", {
 *   seedFrom: { column: purchaseOrders.number },
 * });
 * // A POS sale rung up at a register with its own receipt prefix:
 * const saleNumber = await nextDocumentNumberFor("sale", {
 *   prefix: register.receiptPrefix,
 *   seedFrom: { column: sales.number },
 * });
 * ```
 *
 * `seedFrom` names where numbers of this kind are stored, so a counter made
 * for a new prefix starts after the highest number already carrying it.
 * The counter runs outside any transaction the caller holds: a sale that
 * rolls back leaves a gap, never a duplicate. A caller may pass its
 * transaction instead (gift card audit R12, G15: the gift cards a sale or the
 * back office mints): the number is then taken in it and given back if it
 * aborts or is retried, so no gap — but every transaction taking a number of
 * that kind waits on the others until it commits. A sale's own number, a
 * return's and the rest stay outside: every till takes them all day, and none
 * may queue behind another till's sale for one. Both go to lib/numbering.ts
 * as given (`CounterOptions`).
 */
export async function nextDocumentNumberFor(
  kind: NumberedDocument,
  options: CounterOptions & {
    /** A register's receipt prefix (or another override); empty uses the setting's. */
    prefix?: string | null;
    /**
     * The branch the document belongs to. With Settings → Numbering "Branch
     * code in numbers" on and a branch that has a code, the number carries it
     * after the prefix (SAL-MALL-000001), counted per branch: the prefix is
     * the counter's key. A register's own prefix still wins at the till.
     */
    locationId?: string | null;
    /** The settings already read in this request; read once here otherwise. */
    settings?: Pick<ISettingsData, "numbering">;
  } = {},
): Promise<string> {
  const { prefix: requestedPrefix, locationId, settings, ...counter } = options;
  const source = settings ?? (await getSettingsLean());
  const numbering = documentNumbering(source.numbering, kind);
  let prefix = requestedPrefix?.trim()
    ? normalizeNumberPrefix(requestedPrefix, numbering.prefix)
    : numbering.prefix;
  if (!requestedPrefix?.trim() && locationId && numberingUsesBranchCode(source.numbering)) {
    const code = await branchCodeOf(locationId);
    if (code) prefix = `${numbering.prefix}${code}-`;
  }
  return nextDocumentNumber({
    ...counter,
    kind,
    prefix,
    width: numbering.padding,
  });
}

/** A branch's code for its document numbers ("" without one). */
async function branchCodeOf(locationId: string): Promise<string> {
  if (!isValidId(locationId)) return "";
  const [branch] = await getDb()
    .select({ code: locations.code })
    .from(locations)
    .where(eq(locations._id, locationId))
    .limit(1);
  return branch?.code?.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "") ?? "";
}

/** One kind's prefix and padding, from the settings given or this request's read. */
export async function documentNumberingFor(
  kind: NumberedDocument,
  settings?: Pick<ISettingsData, "numbering">,
): Promise<DocumentNumbering> {
  const source = settings ?? (await getSettingsLean());
  return documentNumbering(source.numbering, kind);
}
