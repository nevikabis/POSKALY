import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { registerTenderKind } from "@/lib/sales/tenders";
import { BUILTIN_TENDER_KINDS } from "@/lib/sales/tender-kinds";

/**
 * The tender kinds T1 ships: cash, card, bank and manual. None holds a
 * balance, so none settles or reverses anything: the money is a fact at the
 * counter. Card, bank and manual take an optional reference (a slip number, a
 * transfer id); the drawer counts cash alone.
 *
 * Imported through lib/sales/tender-modules.ts, which every sale path loads.
 */
for (const meta of BUILTIN_TENDER_KINDS) {
  registerTenderKind({
    ...meta,
    validate(tender) {
      if (meta.cash) return tender;
      const reference = String(tender.reference ?? "").trim();
      if (reference.length > 120) throw new ValidationError("A payment reference is at most 120 characters");
      return { ...tender, reference: reference || undefined };
    },
  });
}
