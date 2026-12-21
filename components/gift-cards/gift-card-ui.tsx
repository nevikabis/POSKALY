"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { StatusBadge } from "@/components/common/status-badge";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { normalizeGiftCardCode, type GiftCardStatusLike } from "@/lib/gift-cards/gift-card-rules";
import type { GiftCardTxRow } from "@/lib/gift-cards/gift-cards";

type GiftCardTransactionKind = GiftCardTxRow["kind"];

/** A card status's name: "Spent" for a card with nothing left (`redeemed`). */
export function useGiftCardStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: GiftCardStatusLike) => {
      switch (status) {
        case "active":
          return tSafe("giftCards.status.active", "Active");
        case "redeemed":
          return tSafe("giftCards.status.redeemed", "Spent");
        case "void":
          return tSafe("giftCards.status.void", "Void");
        case "blocked":
          return tSafe("giftCards.status.blocked", "Blocked");
        default:
          return tSafe("giftCards.status.expired", "Expired");
      }
    },
    [tSafe],
  );
}

export function GiftCardStatusBadge({ status }: { status: GiftCardStatusLike }) {
  const label = useGiftCardStatusLabel();
  return <StatusBadge domain="giftCard" state={status} label={label(status)} />;
}

/** A history row's kind, and which way it moved the balance. An `issue` row names its source (R6). */
export function useGiftCardKindLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (kind: GiftCardTransactionKind, source?: GiftCardTxRow["source"]) => {
      switch (kind) {
        case "issue":
          if (source === "backoffice") return tSafe("giftCards.kind.issued", "Issued");
          if (source === "import") return tSafe("giftCards.kind.imported", "Imported");
          return tSafe("giftCards.kind.issue", "Sold");
        case "reload":
          return tSafe("giftCards.kind.reload", "Reloaded");
        case "redeem":
          return tSafe("giftCards.kind.redeem", "Spent");
        case "refund":
          return tSafe("giftCards.kind.refund", "Given back");
        case "expire":
          // R7: breakage, what the card held when its date passed.
          return tSafe("giftCards.kind.expire", "Expired (breakage)");
        default:
          return tSafe("giftCards.kind.void", "Voided");
      }
    },
    [tSafe],
  );
}

export const giftCardKindAdds = (kind: GiftCardTransactionKind) => kind === "issue" || kind === "reload" || kind === "refund";

/**
 * Whether a search box's text is probably a whole gift card code rather than
 * a card number or the last four of a code. A code is a bearer secret and the
 * list's search lives in the address bar, so such text is never searched for:
 * "Check a code" looks it up by POST instead. Codes are at least 12 random
 * characters; a card number is a short prefix and digits (`GC-000012`).
 */
export function looksLikeWholeCode(text: string): boolean {
  const normalized = normalizeGiftCardCode(text);
  if (normalized.length < 12) return false;
  if (/^\d+$/.test(normalized)) return true;
  return !/^[A-Za-z]*[\s\-/]*\d[\d\s\-/]*$/.test(text.trim());
}
