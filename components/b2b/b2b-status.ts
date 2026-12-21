import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleSlash } from "@/components/icons/i/circle-slash";
import { CircleX } from "@/components/icons/filled/circle-x";
import { Hourglass } from "@/components/icons/filled/hourglass";
import { Mail } from "@/components/icons/filled/mail";
import { MessageSquareQuote } from "@/components/icons/filled/message-square-quote";
import type { LucideIcon } from "@/components/icons/types";
import type { StatusEntry } from "@/lib/status-registry";

/**
 * CG3 W3-T10: the `portal_user` and `b2b_request` status domains (COM.md, Rules for every screen), drawn by K0 `StatusMark`
 * from these maps until a join moves them into the registry. Icon, word and colour family, never colour alone.
 */

const entry = (family: StatusEntry["family"], icon: LucideIcon, key: string): StatusEntry => ({ family, icon, labelKey: `cg3B2b.status.${key}` });

export const PORTAL_USER_STATUS: Record<"invited" | "active" | "off", StatusEntry> = {
  invited: entry("info", Mail, "invited"),
  active: entry("success", CircleCheck, "active"),
  off: entry("neutral", CircleSlash, "off"),
};

export const B2B_REQUEST_STATUS: Record<"awaiting_approval" | "quote_requested" | "approved" | "rejected", StatusEntry> = {
  awaiting_approval: entry("warning", Hourglass, "awaitingApproval"),
  quote_requested: entry("info", MessageSquareQuote, "quoteRequested"),
  approved: entry("success", CircleCheck, "approved"),
  rejected: entry("danger", CircleX, "rejected"),
};
