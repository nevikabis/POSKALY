"use client";

import { useEffect, useState } from "react";
import { describeApiError } from "@/lib/api/client";
import { pl } from "./pl-api";

/** One GET with loading, error and retry (the price-list and catalogue screens). `path` null: nothing to load. */
export function usePlList<T>(path: string | null) {
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data: T | null; message?: string }>({ status: "loading", data: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let live = true;
    setState((current) => ({ ...current, status: "loading" }));
    pl<T>(path)
      .then((data) => live && setState({ status: "ready", data }))
      .catch((error) => live && setState({ status: "error", data: null, message: describeApiError(error, "") }));
    return () => {
      live = false;
    };
  }, [path, tick]);
  return { ...state, retry: () => setTick((value) => value + 1), setData: (data: T) => setState({ status: "ready", data }) };
}
