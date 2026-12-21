"use client";

import { useEffect, useState } from "react";
import { call } from "./screen-client";

export interface BranchOption {
  id: string;
  name: string;
}

interface LocationAnswer {
  locations?: Array<{ id: string; name: string; isActive?: boolean; kind?: string }>;
}

/**
 * CG3 W4-T8: the branches the signed-in person works at (the copied `GET /api/locations`, which already shows a person
 * only the ones in their scope), for the queue pages' branch pickers. The choice is kept per page in this browser.
 */
export function useBranches(): { branches: BranchOption[]; ready: boolean } {
  const [state, setState] = useState<{ branches: BranchOption[]; ready: boolean }>({ branches: [], ready: false });
  useEffect(() => {
    let live = true;
    call<LocationAnswer>("/api/locations")
      .then((answer) => {
        if (live) setState({ ready: true, branches: (answer.locations ?? []).filter((place) => place.isActive !== false && place.kind !== "warehouse").map((place) => ({ id: place.id, name: place.name })) });
      })
      .catch(() => {
        if (live) setState({ ready: true, branches: [] });
      });
    return () => {
      live = false;
    };
  }, []);
  return state;
}

export function keptChoice(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function keepChoice(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Not kept on this device.
  }
}
