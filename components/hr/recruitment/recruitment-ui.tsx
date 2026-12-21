"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CandidateView, OpeningView, RecruitmentForm } from "@/lib/hr/recruitment";
import { isDefaultStage, type CandidateStatus, type DefaultStage } from "@/lib/hr/recruitment-rules";

/**
 * The pieces HR → Recruitment's screens share (docs/HRM2_PLAN.md §4.15): the
 * names of the starting stages in the reader's language (a stage the owner
 * typed shows as typed), the status badge, and the one load of openings,
 * candidates and the stages every tab reads.
 */

export type Translate = ReturnType<typeof useFallbackTranslator>;

export function useRecruitmentT(): Translate {
  return useFallbackTranslator(useTranslations());
}

const STAGE_FALLBACK: Record<DefaultStage, string> = {
  applied: "Applied",
  screening: "Screening",
  interview: "Interview",
  offer: "Offer",
  hired: "Hired",
  rejected: "Rejected",
};

/** A stage as the reader sees it. */
export function stageLabel(tSafe: Translate, stage: string): string {
  if (!stage) return tSafe("hr.recruitment.board.orphan", "Not in your stages");
  // i18n-prefix: hr.recruitment.stages.
  return isDefaultStage(stage) ? tSafe(`hr.recruitment.stages.${stage}`, STAGE_FALLBACK[stage]) : stage;
}

const STATUS_FALLBACK: Record<CandidateStatus, string> = { active: "In the running", hired: "Hired", rejected: "Rejected" };

export function statusLabel(tSafe: Translate, status: CandidateStatus): string {
  // i18n-prefix: hr.recruitment.status.
  return tSafe(`hr.recruitment.status.${status}`, STATUS_FALLBACK[status]);
}

export function CandidateStatusBadge({ candidate }: { candidate: Pick<CandidateView, "status" | "erased"> }): ReactNode {
  const tSafe = useRecruitmentT();
  if (candidate.erased) return <Badge variant="outline">{tSafe("hr.recruitment.erased", "Details erased")}</Badge>;
  if (candidate.status === "active") return null;
  return <Badge variant={candidate.status === "hired" ? "default" : "secondary"}>{statusLabel(tSafe, candidate.status)}</Badge>;
}

export interface RecruitmentMeta {
  stages: string[];
  eraseAfterMonths: number | null;
  forms: RecruitmentForm[];
  byStage: Record<string, number>;
}

/** Openings, candidates and the stages, loaded together and reloaded after each change. */
export function useRecruitmentData() {
  const tSafe = useRecruitmentT();
  const [meta, setMeta] = useState<RecruitmentMeta | null>(null);
  const [openings, setOpenings] = useState<OpeningView[]>([]);
  const [candidates, setCandidates] = useState<CandidateView[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      const [nextMeta, nextOpenings, nextCandidates] = await Promise.all([
        apiClient.get<RecruitmentMeta>("/api/hr/recruitment/meta"),
        apiClient.get<{ openings: OpeningView[] }>("/api/hr/recruitment/openings"),
        apiClient.get<{ candidates: CandidateView[] }>("/api/hr/recruitment/candidates"),
      ]);
      setMeta(nextMeta);
      setOpenings(nextOpenings.openings);
      setCandidates(nextCandidates.candidates);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.recruitment.loadFailed", "Recruitment could not be loaded")));
    } finally {
      setLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { meta, openings, candidates, loading, reload };
}

/** A day as the reader writes it. */
export function formatDayTime(value: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}
