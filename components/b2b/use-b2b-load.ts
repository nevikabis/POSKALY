"use client";

import { useCallback, useEffect, useState } from "react";
import { describeApiError } from "@/lib/api/client";
import { b2b } from "./b2b-api";

export type LoadState<T> = { status: "loading"; data: null; message?: undefined } | { status: "ready"; data: T; message?: undefined } | { status: "error"; data: null; message: string };

/** GET one path and keep the answer; `reload` reads it again (after a change). A 403 is its own state. */
export function useB2bLoad<T>(path: string | null): LoadState<T> & { reload: () => void; forbidden: boolean } {
  const [state, setState] = useState<LoadState<T>>({ status: "loading", data: null });
  const [forbidden, setForbidden] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    b2b<T>(path)
      .then((data) => {
        if (!live) return;
        setForbidden(false);
        setState({ status: "ready", data });
      })
      .catch((error: unknown) => {
        if (!live) return;
        const status = error && typeof error === "object" && "status" in error ? (error as { status: unknown }).status : null;
        setForbidden(status === 403);
        setState({ status: "error", data: null, message: describeApiError(error, "") });
      });
    return () => {
      live = false;
    };
  }, [path, tick]);
  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { ...state, reload, forbidden };
}
