"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { describeApiError } from "@/lib/api/client";
import { addPaper, changePaper, loadPapers, openPaper, removePaper, type GuestPapers as GuestPapersAnswer, type PaperKind } from "@/lib/hotel/guest-papers-api";
import { PapersPanel, type PaperLine } from "./papers-panel";

/**
 * POS-167 (D-871): the documents of a guest who is registered: the API's list (what this person may see), adding by Upload, Camera or
 * Scan, and Open, Edit and Remove as the API says they may. Nothing of a stored paper is loaded until Open is pressed.
 *
 * `mayOpen` false: no Open, and the line says how many papers are on file and that they may be added, not opened; only the papers this
 * person added lately are listed. `mayAdd` false: no buttons. A new paper takes `newKind`, the kind of the ID chosen in the form.
 */
export function GuestPapers({ guestId, newKind = "nid", optional = true, heading = false, className }: { guestId: string; newKind?: PaperKind; optional?: boolean; heading?: boolean; className?: string }) {
  const t = useTranslations("hotelPapers");
  const [answer, setAnswer] = useState<GuestPapersAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    let current = true;
    setAnswer(null);
    setProblem(null);
    loadPapers(guestId)
      .then((found) => current && setAnswer(found))
      .catch((error: unknown) => current && setProblem(describeApiError(error, t("loadFailed"))));
    return () => {
      current = false;
    };
  }, [guestId, turn, t]);

  const retry = useCallback(() => setTurn((value) => value + 1), []);
  if (answer && !answer.mayAdd && !answer.mayOpen && answer.count === 0) return null;

  const lines: PaperLine[] = (answer?.documents ?? []).map((paper) => ({ key: paper.id, kind: paper.kind, name: paper.name, contentType: paper.contentType, thumb: null, mayOpen: answer?.mayOpen ?? false, mayChange: paper.mayChange, stored: true }));

  return (
    <PapersPanel
      className={className}
      optional={optional}
      heading={heading}
      lines={lines}
      mayAdd={answer?.mayAdd ?? true}
      loading={answer === null && problem === null}
      loadProblem={problem}
      onRetryLoad={retry}
      note={answer && !answer.mayOpen && answer.count > 0 ? t("onFile", { count: answer.count }) : null}
      stopped={answer && answer.count >= answer.limit ? t("full", { limit: answer.limit }) : null}
      onFiles={async (files) => {
        let first: unknown = null;
        for (const file of files) {
          try {
            const added = await addPaper(guestId, { kind: newKind, name: null, file });
            setAnswer((now) => (now ? { ...now, documents: [...now.documents, added], count: now.count + 1 } : now));
          } catch (error) {
            first ??= error;
          }
        }
        if (first) throw first;
      }}
      onOpen={async (key) => (await openPaper(guestId, key)).blob}
      onSave={async (key, change) => {
        const changed = await changePaper(guestId, key, change);
        setAnswer((now) => (now ? { ...now, documents: now.documents.map((paper) => (paper.id === key ? changed : paper)) } : now));
      }}
      onRemove={async (key) => {
        await removePaper(guestId, key);
        setAnswer((now) => (now ? { ...now, documents: now.documents.filter((paper) => paper.id !== key), count: Math.max(0, now.count - 1) } : now));
      }}
    />
  );
}
