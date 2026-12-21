"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addPaper, type PaperKind } from "@/lib/hotel/guest-papers-api";
import { sendPapers, type WaitingPaper } from "@/lib/hotel/waiting-papers";

/**
 * POS-167 (D-871): the papers of a guest not registered yet, held in memory until the booking is made. `newKind` is the kind a paper
 * added from now on takes (the ID kind chosen in the form). Every change reads the latest list from a ref, so a send that runs
 * after an await never works from a stale one.
 */
export interface WaitingPapers {
  papers: readonly WaitingPaper[];
  add: (files: File[]) => void;
  change: (key: string, change: { kind?: PaperKind; name?: string | null; file?: File }) => void;
  remove: (key: string) => void;
  /** Sends what waits to a registered guest, one by one; what is sent leaves the list. Returns how many are left. With no guest nothing is sent and all are left. */
  deliver: (guestId: string | null) => Promise<number>;
  clear: () => void;
}

const thumbOf = (file: File): string | null => (file.type.startsWith("image/") ? URL.createObjectURL(file) : null);
const releaseThumb = (paper: WaitingPaper) => {
  if (paper.thumb) URL.revokeObjectURL(paper.thumb);
};

export function useWaitingPapers(newKind: PaperKind): WaitingPapers {
  const [papers, setPapers] = useState<readonly WaitingPaper[]>([]);
  const latest = useRef<readonly WaitingPaper[]>([]);
  const counter = useRef(0);

  const commit = useCallback((next: readonly WaitingPaper[]) => {
    latest.current = next;
    setPapers(next);
  }, []);

  // The pictures are let go with the screen.
  useEffect(() => () => latest.current.forEach(releaseThumb), []);

  const add = useCallback(
    (files: File[]) => commit([...latest.current, ...files.map((file): WaitingPaper => ({ key: `paper-${++counter.current}`, kind: newKind, name: null, file, thumb: thumbOf(file), problem: null }))]),
    [commit, newKind],
  );
  const change = useCallback(
    (key: string, patch: { kind?: PaperKind; name?: string | null; file?: File }) =>
      commit(
        latest.current.map((paper) => {
          if (paper.key !== key) return paper;
          if (patch.file) releaseThumb(paper);
          return { ...paper, ...(patch.kind ? { kind: patch.kind } : {}), ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.file ? { file: patch.file, thumb: thumbOf(patch.file), problem: null } : {}) };
        }),
      ),
    [commit],
  );
  const remove = useCallback(
    (key: string) => {
      latest.current.filter((paper) => paper.key === key).forEach(releaseThumb);
      commit(latest.current.filter((paper) => paper.key !== key));
    },
    [commit],
  );
  const clear = useCallback(() => {
    latest.current.forEach(releaseThumb);
    commit([]);
  }, [commit]);
  const deliver = useCallback(
    async (guestId: string | null) => {
      if (guestId === null) return latest.current.length;
      const { sent, failed } = await sendPapers(latest.current, (paper) => addPaper(guestId, { kind: paper.kind, name: paper.name, file: paper.file }));
      const problems = new Map(failed.map((entry) => [entry.key, entry.error]));
      // Read again: the list may have changed while the files went.
      latest.current.filter((paper) => sent.includes(paper.key)).forEach(releaseThumb);
      commit(latest.current.filter((paper) => !sent.includes(paper.key)).map((paper) => (problems.has(paper.key) ? { ...paper, problem: problems.get(paper.key) } : paper)));
      return failed.length;
    },
    [commit],
  );

  return useMemo(() => ({ papers, add, change, remove, deliver, clear }), [papers, add, change, remove, deliver, clear]);
}
