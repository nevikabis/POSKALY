"use client";

import { useCallback, useEffect, useState } from "react";
import { b2b, refusalCode } from "../b2b-api";

export type PublicGet<T> = { status: "loading" } | { status: "ready"; data: T } | { status: "forbidden" } | { status: "error"; code: string | null };

/** GET one of the company's pages' answers; `reload` reads it again. A 403 B2B_ROLE_REFUSED is its own state ("Only approvers can see this page"). */
export function usePublicGet<T>(path: string): PublicGet<T> & { reload: () => void } {
  const [state, setState] = useState<PublicGet<T>>({ status: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    b2b<T>(path)
      .then((data) => live && setState({ status: "ready", data }))
      .catch((error: unknown) => {
        if (!live) return;
        const code = refusalCode(error);
        setState(code === "B2B_ROLE_REFUSED" ? { status: "forbidden" } : { status: "error", code });
      });
    return () => {
      live = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { ...state, reload };
}
