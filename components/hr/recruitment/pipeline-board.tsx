"use client";

import { useState, type DragEvent, type ReactNode } from "react";
import { FileText } from "@/components/icons/i/file-text";
import { Star } from "@/components/icons/filled/star";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { CandidateView } from "@/lib/hr/recruitment";
import { boardColumns, moveProblem, stageRole } from "@/lib/hr/recruitment-rules";
import { CandidateStatusBadge, stageLabel, useRecruitmentT } from "./recruitment-ui";

const DRAG_TYPE = "application/x-posify-candidate";

/**
 * The pipeline board (docs/HRM2_PLAN.md §4.15): Settings → HR's stages as
 * columns, a card per candidate. A card is dragged to another column, or
 * opened to move it from its menu (keyboard and touch). Dropped on the hired
 * column it opens Hire, on the rejected column Reject; candidates left in a
 * stage no longer in the list show in a last column of their own.
 */
export function PipelineBoard({
  stages,
  candidates,
  canHire,
  onOpen,
  onDrop,
}: {
  stages: readonly string[];
  candidates: readonly CandidateView[];
  canHire: boolean;
  onOpen: (candidate: CandidateView) => void;
  /** A card dropped on a stage it may move to. */
  onDrop: (candidate: CandidateView, stage: string) => void;
}): ReactNode {
  const tSafe = useRecruitmentT();
  const [dragging, setDragging] = useState<CandidateView | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const columns = boardColumns(stages, candidates);

  const accepts = (stage: string, orphan: boolean) => {
    if (!dragging || orphan) return false;
    if (stageRole(stage) === "hired" && !canHire) return false;
    const problem = moveProblem({ stage: dragging.stage, employeeId: dragging.employeeId, rejectedReason: dragging.status === "rejected" ? "x" : null, erasedAt: dragging.erased ? "x" : null }, stage, stages);
    return problem === null || problem === "use_hire" || (problem === "use_reject" && dragging.status === "active");
  };

  const drop = (event: DragEvent, stage: string, orphan: boolean) => {
    event.preventDefault();
    setOver(null);
    if (dragging && accepts(stage, orphan)) onDrop(dragging, stage);
    setDragging(null);
  };

  return (
    <div className="-mx-1 overflow-x-auto pb-2" data-testid="hr-recruitment-board">
      <div className="flex min-w-max gap-3 px-1">
        {columns.map((column) => {
          const key = column.orphan ? "__orphan" : column.stage;
          return (
            <section
              key={key}
              aria-label={stageLabel(tSafe, column.stage)}
              className={cn(
                "bg-muted/40 flex w-64 shrink-0 flex-col rounded-xl border transition-colors",
                over === key && accepts(column.stage, column.orphan) && "border-primary bg-primary/5",
              )}
              onDragOver={(event) => {
                if (!accepts(column.stage, column.orphan)) return;
                event.preventDefault();
                setOver(key);
              }}
              onDragLeave={() => setOver((current) => (current === key ? null : current))}
              onDrop={(event) => drop(event, column.stage, column.orphan)}
            >
              <header className="flex items-center justify-between gap-2 border-b px-3 py-2">
                <h3 className="truncate text-sm font-medium">{stageLabel(tSafe, column.stage)}</h3>
                <Badge variant="secondary">{column.candidates.length}</Badge>
              </header>
              <ul className="flex min-h-24 flex-col gap-2 p-2">
                {column.candidates.map((candidate) => (
                  <li key={candidate.id}>
                    <button
                      type="button"
                      draggable={candidate.status !== "hired" && !candidate.erased}
                      onDragStart={(event) => {
                        event.dataTransfer.setData(DRAG_TYPE, candidate.id);
                        event.dataTransfer.effectAllowed = "move";
                        setDragging(candidate);
                      }}
                      onDragEnd={() => {
                        setDragging(null);
                        setOver(null);
                      }}
                      onClick={() => onOpen(candidate)}
                      className={cn(
                        "bg-card hover:border-primary/50 w-full rounded-lg border p-2.5 text-start shadow-xs transition-colors",
                        candidate.status !== "active" && "opacity-75",
                      )}
                      data-testid="hr-candidate-card"
                    >
                      <p className="truncate text-sm font-medium">{candidate.name}</p>
                      {candidate.openingTitle ? <p className="text-muted-foreground truncate text-xs">{candidate.openingTitle}</p> : null}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                        <CandidateStatusBadge candidate={candidate} />
                        {candidate.rating ? (
                          <span className="inline-flex items-center gap-0.5 text-status-warning-ink">
                            <Star filled className="h-3 w-3" />
                            {candidate.rating}
                          </span>
                        ) : null}
                        {candidate.score !== null ? (
                          <span className="text-muted-foreground">{tSafe("hr.recruitment.board.score", "Score {score}", { score: candidate.score })}</span>
                        ) : null}
                        {candidate.cv ? <FileText className="text-muted-foreground h-3 w-3" aria-label={tSafe("hr.recruitment.cv.title", "CV")} /> : null}
                      </div>
                    </button>
                  </li>
                ))}
                {column.candidates.length === 0 ? <li className="text-muted-foreground px-1 py-3 text-center text-xs">{tSafe("hr.recruitment.board.empty", "Nobody here")}</li> : null}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
