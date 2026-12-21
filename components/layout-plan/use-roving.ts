"use client";

import { useRef, useState, type KeyboardEvent } from "react";

/**
 * D8: the tables are one tab stop and the arrows move between them. `ids` are the tables that can be focused, in order
 * (faded ones are `inert` and left out). Put `containerProps` on the group and `item(id)` on each table's button.
 */
export function useRoving(ids: readonly string[]) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const current = active && ids.includes(active) ? active : (ids[0] ?? null);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const root = ref.current;
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-rt-roving]:not([inert])"));
    const index = nodes.findIndex((node) => node === document.activeElement);
    if (index < 0) return;
    const rtl = getComputedStyle(root).direction === "rtl";
    let target: HTMLElement | undefined;
    if (event.key === "Home") target = nodes[0];
    else if (event.key === "End") target = nodes[nodes.length - 1];
    else if (event.key === "ArrowRight") target = nodes[index + (rtl ? -1 : 1)];
    else if (event.key === "ArrowLeft") target = nodes[index + (rtl ? 1 : -1)];
    else {
      // Up and down: the nearest table in the next row above or below, by the middle of its box.
      const here = nodes[index]!.getBoundingClientRect();
      const down = event.key === "ArrowDown";
      const rows = nodes
        .map((node) => ({ node, box: node.getBoundingClientRect() }))
        .filter(({ box }) => (down ? box.top > here.top + 4 : box.top < here.top - 4));
      if (rows.length > 0) {
        const rowTop = down ? Math.min(...rows.map(({ box }) => box.top)) : Math.max(...rows.map(({ box }) => box.top));
        const middle = here.left + here.width / 2;
        target = rows
          .filter(({ box }) => Math.abs(box.top - rowTop) < 8)
          .sort((a, b) => Math.abs(a.box.left + a.box.width / 2 - middle) - Math.abs(b.box.left + b.box.width / 2 - middle))[0]?.node;
      }
    }
    if (!target) return;
    event.preventDefault();
    target.focus();
  };

  return {
    containerProps: { ref, onKeyDown },
    item: (id: string) => ({ "data-rt-roving": "", tabIndex: id === current ? 0 : -1, onFocus: () => setActive(id) }),
  };
}

export type Roving = ReturnType<typeof useRoving>;
