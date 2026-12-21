import type { StatusFamily } from "@/lib/status-registry";
import type { JobListItem, SlaChip } from "./jobs-client";

/** The SLA chip's family and words (SV Shared): "{n} h left" neutral, under 25% left warning, "Breached {n} h ago" danger. */
export function slaLook(sla: SlaChip, t: (key: string, fallback: string, values?: Record<string, string | number>) => string): { label: string; family: StatusFamily } | null {
  if (sla.kind === "none") return null;
  if (sla.kind === "breached") return { label: t("cg3Jobs.sla.breached", "Breached {n} h ago", { n: sla.hours ?? 1 }), family: "danger" };
  return { label: t("cg3Jobs.sla.left", "{n} h left", { n: sla.hours ?? 1 }), family: sla.kind === "warning" ? "warning" : "neutral" };
}

/** What the lane drops are allowed from: the plain moves of the people doing the work (core job-rules.ts `MOVES`). */
export const LANE_ALLOWED_FROM: Record<string, string[]> = {
  received: [],
  diagnosing: ["received"],
  awaiting_approval: [],
  waiting_parts: ["diagnosing", "in_progress"],
  in_progress: ["received", "diagnosing", "waiting_parts"],
  ready: ["diagnosing", "waiting_parts", "in_progress"],
};

export const isOpenJob = (job: Pick<JobListItem, "stage">) => job.stage !== "collected" && job.stage !== "cancelled";
