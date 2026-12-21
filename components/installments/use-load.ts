"use client";

import { useCallback, useEffect, useState } from "react";
import { describeApiError } from "@/lib/api/client";

export type Load<T> = { state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; data: T };

/** CG3 W3-T2: read one thing and keep it; `reload` reads it again (after a change); a 403 and a 404 keep their status. */
export function useLoad<T>(read: (() => Promise<T>) | null, deps: ReadonlyArray<unknown>): { load: Load<T>; reload: () => void; set: (data: T) => void } {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!read) return;
    let live = true;
    setLoad((current) => (current.state === "ready" ? current : { state: "loading" }));
    read()
      .then((data) => live && setLoad({ state: "ready", data }))
      .catch((error: unknown) => {
        if (!live) return;
        const status = error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number" ? (error as { status: number }).status : undefined;
        setLoad({ state: "error", message: describeApiError(error, ""), ...(status !== undefined ? { status } : {}) });
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { load, reload: useCallback(() => setTick((value) => value + 1), []), set: (data: T) => setLoad({ state: "ready", data }) };
}
