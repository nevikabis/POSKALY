"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useReloadOnFocus } from "@/lib/auto-parts/use-reload-on-focus";
import { apGet } from "./auto-parts-api";

type Query = Record<string, string | number | boolean | null | undefined>;

/**
 * One read of the auto parts API for a list page (POS-107 3D), the way `useGymRead` does it for the gym: the answer, what the read
 * threw (for `EmptyState failure`), and `reload`, which also runs when the person comes back to the tab. An answer for an older
 * query than the latest is dropped. `enabled: false` waits and leaves `data` null.
 *
 * `const { data, failure, reload } = useAutoPartsRead<{ fleets: FleetSummary[] }>("/fleets")`
 */
export function useAutoPartsRead<T>(path: string, query?: Query, enabled = true): { data: T | null; failure: unknown; reload: () => Promise<void> } {
  const latest = useRef(0);
  const key = JSON.stringify(query ?? {});
  // What the answer was for: another path, query or switch reads as nothing yet (no reset inside the effect).
  const token = `${enabled}|${path}|${key}`;
  const [read, setRead] = useState<{ token: string; data: T | null; failure: unknown } | null>(null);

  const reload = useCallback((): Promise<void> => {
    if (!enabled) return Promise.resolve();
    const mine = ++latest.current;
    return apGet<T>(path, JSON.parse(key) as Query).then(
      (answer) => {
        if (mine === latest.current) setRead({ token, data: answer, failure: null });
      },
      (error: unknown) => {
        // A failed re-read keeps what was shown, as before.
        if (mine === latest.current) setRead((now) => ({ token, data: now?.token === token ? now.data : null, failure: error }));
      },
    );
  }, [path, key, enabled, token]);

  useEffect(() => {
    void reload();
  }, [reload]);
  useReloadOnFocus(reload);
  const current = read?.token === token ? read : null;
  return { data: current?.data ?? null, failure: current?.failure ?? null, reload };
}
