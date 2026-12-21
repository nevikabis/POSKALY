import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CalendarX } from "@/components/icons/i/calendar-x";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleX } from "@/components/icons/filled/circle-x";
import { Eye } from "@/components/icons/filled/eye";
import { FileClock } from "@/components/icons/filled/file-clock";
import { FilePen } from "@/components/icons/i/file-pen";
import { Files } from "@/components/icons/i/files";
import { Inbox } from "@/components/icons/i/inbox";
import { MapPin } from "@/components/icons/i/map-pin";
import { PackageCheck } from "@/components/icons/i/package-check";
import { PackageSearch } from "@/components/icons/filled/package-search";
import { Search } from "@/components/icons/filled/search";
import { Send } from "@/components/icons/filled/send";
import { Wrench } from "@/components/icons/i/wrench";
import type { StatusEntry } from "@/lib/status-registry";

/**
 * CG3 W3-T5 (design/SV.md § Shared "Status maps"): the stages, quote states and visit states of a job card for K0 `StatusMark`:
 * family, lucide icon and the catalogue key `cg3Jobs.status.<state>`; the English is the fallback the screens pass (`*_WORDS`).
 */
export type JobStageKey = "received" | "diagnosing" | "awaiting_approval" | "waiting_parts" | "in_progress" | "ready" | "collected" | "cancelled";
export type JobQuoteStateKey = "draft" | "sent" | "viewed" | "approved" | "declined" | "expired" | "replaced";
export type JobVisitStateKey = "planned" | "on_site" | "done" | "missed" | "cancelled";

export const JOB_STAGES: Record<JobStageKey, StatusEntry> = {
  received: { family: "neutral", icon: Inbox, labelKey: "cg3Jobs.status.received" },
  diagnosing: { family: "info", icon: Search, labelKey: "cg3Jobs.status.diagnosing" },
  awaiting_approval: { family: "warning", icon: FileClock, labelKey: "cg3Jobs.status.awaitingApproval" },
  waiting_parts: { family: "warning", icon: PackageSearch, labelKey: "cg3Jobs.status.waitingParts" },
  in_progress: { family: "violet", icon: Wrench, labelKey: "cg3Jobs.status.inProgress" },
  ready: { family: "success", icon: PackageCheck, labelKey: "cg3Jobs.status.ready" },
  collected: { family: "neutral", icon: CircleCheck, labelKey: "cg3Jobs.status.collected" },
  cancelled: { family: "neutral", icon: CircleX, labelKey: "cg3Jobs.status.cancelled" },
};

export const JOB_STAGE_WORDS: Record<JobStageKey, string> = {
  received: "Received",
  diagnosing: "Diagnosing",
  awaiting_approval: "Awaiting approval",
  waiting_parts: "Waiting for parts",
  in_progress: "In progress",
  ready: "Ready",
  collected: "Collected",
  cancelled: "Cancelled",
};

export const JOB_QUOTE_STATES: Record<JobQuoteStateKey, StatusEntry> = {
  draft: { family: "neutral", icon: FilePen, labelKey: "cg3Jobs.quoteStatus.draft" },
  sent: { family: "info", icon: Send, labelKey: "cg3Jobs.quoteStatus.sent" },
  viewed: { family: "info", icon: Eye, labelKey: "cg3Jobs.quoteStatus.viewed" },
  approved: { family: "success", icon: CircleCheck, labelKey: "cg3Jobs.quoteStatus.approved" },
  declined: { family: "danger", icon: CircleX, labelKey: "cg3Jobs.quoteStatus.declined" },
  expired: { family: "neutral", icon: CalendarX, labelKey: "cg3Jobs.quoteStatus.expired" },
  replaced: { family: "neutral", icon: Files, labelKey: "cg3Jobs.quoteStatus.replaced" },
};

export const JOB_QUOTE_WORDS: Record<JobQuoteStateKey, string> = { draft: "Draft", sent: "Sent", viewed: "Viewed", approved: "Approved", declined: "Declined", expired: "Expired", replaced: "Replaced" };

export const JOB_VISIT_STATES: Record<JobVisitStateKey, StatusEntry> = {
  planned: { family: "info", icon: CalendarClock, labelKey: "cg3Jobs.visitStatus.planned" },
  on_site: { family: "violet", icon: MapPin, labelKey: "cg3Jobs.visitStatus.onSite" },
  done: { family: "success", icon: CircleCheck, labelKey: "cg3Jobs.visitStatus.done" },
  missed: { family: "danger", icon: CircleAlert, labelKey: "cg3Jobs.visitStatus.missed" },
  cancelled: { family: "neutral", icon: CircleX, labelKey: "cg3Jobs.visitStatus.cancelled" },
};

export const JOB_VISIT_WORDS: Record<JobVisitStateKey, string> = { planned: "Planned", on_site: "On site", done: "Done", missed: "Missed", cancelled: "Cancelled" };

/** The kanban lanes of SV14, in order (Collected and Cancelled are never lanes). */
export const BOARD_LANES: JobStageKey[] = ["received", "diagnosing", "awaiting_approval", "waiting_parts", "in_progress", "ready"];
