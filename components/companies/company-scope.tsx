"use client";

import type { ReactNode } from "react";

/**
 * BT port wave 2: posmic's franchise field locks (head office locks a price for its branches). Posify is one shop
 * with no head office, so no field is ever locked.
 */
export function useFieldLock(_key: string): { locked: boolean; mark: ReactNode; help: ReactNode } {
  return { locked: false, mark: null, help: null };
}
