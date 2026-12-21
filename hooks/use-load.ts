"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClientError, describeApiError } from "@/lib/api/client";

/** CG3: the loading, error and ready states the automations, developers and digital goods screens share. */
export type Load<T> = { state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; data: T };

/**
 * Runs `fetcher` now and whenever `deps` change; the second value runs it again, keeping what is shown until it answers.
 * `deps` are the values the fetch depends on (ids, filters, a version: plain values), compared by their JSON: React's
 * hooks lint takes no spread dependency list, so the change is a key. The fetcher run is the latest one given.
 */
export function useLoad<T>(fetcher: () => Promise<T>, deps: readonly unknown[], fallback = "Could not load this"): [Load<T>, () => void] {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  const latest = useRef(0);
  const current = useRef(fetcher);
  useEffect(() => {
    current.current = fetcher;
  });
  const key = JSON.stringify(deps);
  const run = useCallback(
    (quiet: boolean) => {
      const mine = ++latest.current;
      if (!quiet) setLoad({ state: "loading" });
      current
        .current()
        .then((data) => mine === latest.current && setLoad({ state: "ready", data }))
        .catch((error) => mine === latest.current && setLoad({ state: "error", message: describeApiError(error, fallback), ...(error instanceof ApiClientError ? { status: error.status } : {}) }));
    },
    [fallback],
  );
  useEffect(() => {
    run(false);
  }, [run, key]);
  return [load, () => run(true)];
}
