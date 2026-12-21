"use client";

import * as React from "react";

/**
 * Where the header's tools go when a page gives them places of its own: the
 * till's rail (components/pos/pos-till-rail.tsx) holds the language,
 * notifications, settings and the account menu under its categories, and the
 * till's toolbar (components/pos/pos-search-bar.tsx) holds Today's summary
 * after its shortcuts button. While the rail does, the header leaves them out,
 * with its "Back to dashboard", which the rail carries too. No slots (every
 * other page): the header keeps them.
 *
 * The other way round, the account's row in the rail offers a line under the
 * name (`accountNoteSlot`), where the till puts the register it stands at.
 */
interface HeaderToolsSlot {
  slot: HTMLElement | null;
  setSlot: (element: HTMLElement | null) => void;
  toolbarSlot: HTMLElement | null;
  setToolbarSlot: (element: HTMLElement | null) => void;
  accountNoteSlot: HTMLElement | null;
  setAccountNoteSlot: (element: HTMLElement | null) => void;
}

const HeaderToolsSlotContext = React.createContext<HeaderToolsSlot>({
  slot: null,
  setSlot: () => undefined,
  toolbarSlot: null,
  setToolbarSlot: () => undefined,
  accountNoteSlot: null,
  setAccountNoteSlot: () => undefined,
});

export function HeaderToolsSlotProvider({ children }: { children: React.ReactNode }) {
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [toolbarSlot, setToolbarSlot] = React.useState<HTMLElement | null>(null);
  const [accountNoteSlot, setAccountNoteSlot] = React.useState<HTMLElement | null>(null);
  const value = React.useMemo(
    () => ({ slot, setSlot, toolbarSlot, setToolbarSlot, accountNoteSlot, setAccountNoteSlot }),
    [slot, toolbarSlot, accountNoteSlot],
  );
  return <HeaderToolsSlotContext.Provider value={value}>{children}</HeaderToolsSlotContext.Provider>;
}

export function useHeaderToolsSlot(): HeaderToolsSlot {
  return React.useContext(HeaderToolsSlotContext);
}
