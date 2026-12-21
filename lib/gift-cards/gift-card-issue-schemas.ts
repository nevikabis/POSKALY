import * as z from "zod";
import { DAY_PATTERN } from "@/lib/dates/business-time";
import { GIFT_CARD_IMPORT_LIMITS, GIFT_CARD_ISSUE_PURPOSES, GIFT_CARD_NOTE_MAX } from "@/lib/gift-cards/gift-card-issue";

/** The bodies of R6's routes: a card issued from the back office, and an import's rows. */

export const IssueGiftCardSchema = z.object({
  amount: z.number().positive().max(1_000_000_000),
  purpose: z.enum(GIFT_CARD_ISSUE_PURPOSES),
  customerId: z.string().regex(/^[0-9a-f]{24}$/i).nullable().optional(),
  recipientEmail: z.string().trim().max(320).nullable().optional(),
  note: z.string().trim().max(GIFT_CARD_NOTE_MAX).nullable().optional(),
  /** A business day; null: never; absent: the settings' default. */
  expiresOn: z.string().regex(DAY_PATTERN).nullable().optional(),
});

/** One row as the page read it from the file (the server checks every cell again). */
const ImportRowSchema = z.object({
  row: z.number().int().min(1).max(1_000_000),
  code: z.string().max(200).default(""),
  balance: z.string().max(40).default(""),
  expiresAt: z.string().max(40).default(""),
  customer: z.string().max(320).default(""),
  note: z.string().max(2000).default(""),
});

export const GiftCardImportPreviewSchema = z.object({
  rows: z.array(ImportRowSchema).min(1).max(GIFT_CARD_IMPORT_LIMITS.rows),
});

export const GiftCardImportBatchSchema = z.object({
  batchId: z.string().trim().min(8).max(80),
  rows: z.array(ImportRowSchema).min(1).max(GIFT_CARD_IMPORT_LIMITS.batch),
});
