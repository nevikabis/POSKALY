"use client";

import { useTranslations } from "next-intl";
import { describeApiError } from "@/lib/api/client";
import type { WaitingPapers } from "./use-waiting-papers";
import { PapersPanel, type PaperLine } from "./papers-panel";

/**
 * POS-167 (D-871): the same row for papers that wait in memory because the guest is not registered yet. Nothing is sent from here:
 * the booking's form sends them (`waiting.deliver`) once the guest is registered and the booking made. `mayAdd`: whether this person
 * may add papers at all (the booking's own rights); a paper that failed says why under its line.
 */
export function WaitingPapersRow({ waiting, mayAdd, sentWith = "booking", optional = true, className }: { waiting: WaitingPapers; mayAdd: boolean; /** What sends them: the booking, or the guest's own form. */ sentWith?: "booking" | "guest"; optional?: boolean; className?: string }) {
  const t = useTranslations("hotelPapers");
  if (!mayAdd && waiting.papers.length === 0) return null;
  const lines: PaperLine[] = waiting.papers.map((paper) => ({
    key: paper.key,
    kind: paper.kind,
    name: paper.name,
    contentType: paper.file.type,
    thumb: paper.thumb,
    mayOpen: true,
    mayChange: true,
    stored: false,
    problem: paper.problem ? describeApiError(paper.problem, t("addFailed")) : null,
  }));
  return (
    <PapersPanel
      className={className}
      optional={optional}
      lines={lines}
      mayAdd={mayAdd}
      note={mayAdd && waiting.papers.length ? t(`waitingNote.${sentWith}`) : null}
      onFiles={(files) => waiting.add(files)}
      onOpen={async (key) => {
        const paper = waiting.papers.find((entry) => entry.key === key);
        if (!paper) throw new Error("The paper is gone.");
        return paper.file;
      }}
      onSave={(key, change) => waiting.change(key, change)}
      onRemove={(key) => waiting.remove(key)}
    />
  );
}
