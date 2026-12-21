import { useState } from "react";
import { BOARD_COLUMNS, type BoardColumn } from "@/lib/restaurant/kitchen-board";
import { useHydrated } from "@/hooks/use-client-value";
import { store, stored } from "./device-storage";

const COLUMN_KEY = "posify.kitchen.column";
const DENSITY_KEY = "posify.kitchen.density";

/** How big the cards are: compact (as many tickets as a tablet holds), or large for a screen high on a wall. */
export type Density = "compact" | "large";

function columnOf(value: string | null): BoardColumn | null {
  return (BOARD_COLUMNS as readonly (string | null)[]).includes(value) ? (value as BoardColumn) : null;
}

/**
 * POS-032: the two choices a screen remembers for itself (a per-device choice, like the station and the sound): which
 * column a narrow screen shows (New by default) and how big the cards are. POS-143: Compact by default; a screen that kept
 * the old "comfortable" starts compact too. Read once the page is hydrated, so the first paint matches the server's; a
 * browser that keeps nothing holds the choice for the visit.
 */
export function useBoardPrefs() {
  const hydrated = useHydrated();
  const [chosenColumn, setChosenColumn] = useState<BoardColumn | undefined>(undefined);
  const [chosenDensity, setChosenDensity] = useState<Density | undefined>(undefined);
  const column = chosenColumn ?? (hydrated ? columnOf(stored(COLUMN_KEY)) : null) ?? "new";
  const density: Density = chosenDensity ?? (hydrated && stored(DENSITY_KEY) === "large" ? "large" : "compact");
  return {
    column,
    density,
    chooseColumn: (next: BoardColumn) => {
      setChosenColumn(next);
      store(COLUMN_KEY, next);
    },
    chooseDensity: (next: Density) => {
      setChosenDensity(next);
      store(DENSITY_KEY, next);
    },
  };
}
