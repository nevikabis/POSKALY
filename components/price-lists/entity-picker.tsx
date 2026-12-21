"use client";

import { useEffect, useId, useRef, useState } from "react";
import { X } from "@/components/icons/i/x";
import { Button, PlainButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export interface EntityPick {
  id: string;
  name: string;
  hint?: string | null;
}

/**
 * CG3 W3-T12: a searchable single pick (a customer, a product, a group): a field that lists matches under it as the
 * person types. `selected` shows the choice with a clear button; `search("")` is called for the first results.
 */
export function EntityPicker({
  label,
  placeholder,
  search,
  selected,
  onPick,
  clearLabel,
  emptyText,
  disabled = false,
}: {
  label: string;
  placeholder: string;
  search: (term: string) => Promise<EntityPick[]>;
  selected: EntityPick | null;
  onPick: (pick: EntityPick | null) => void;
  clearLabel: string;
  emptyText: string;
  disabled?: boolean;
}) {
  const id = useId();
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<EntityPick[]>([]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const timer = setTimeout(() => {
      search(term.trim())
        .then((found) => live && setHits(found))
        .catch(() => live && setHits([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, term, search]);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  if (selected) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-small font-medium">{label}</span>
        <div className="flex h-10 items-center justify-between gap-2 rounded-control border border-border-strong bg-card px-3">
          <span className="truncate text-body">{selected.name}</span>
          {!disabled ? (
            <Button type="button" variant="quiet" size="icon-sm" aria-label={clearLabel} onClick={() => onPick(null)}>
              <X aria-hidden className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div ref={box} className="relative flex flex-col gap-1.5">
      <label htmlFor={id} className="text-small font-medium">
        {label}
      </label>
      <Input
        id={id}
        type="search"
        autoComplete="off"
        disabled={disabled}
        value={term}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setTerm(event.target.value);
          setOpen(true);
        }}
      />
      {open ? (
        <ul role="listbox" aria-label={label} className="absolute start-0 top-full z-30 mt-1 max-h-60 w-full overflow-y-auto rounded-control border border-border bg-card p-1 shadow-e3">
          {hits.length === 0 ? <li className="px-3 py-2 text-small text-ink-3">{emptyText}</li> : null}
          {hits.map((hit) => (
            <li key={hit.id} role="option" aria-selected={false}>
              <PlainButton
                type="button"
                className="flex w-full flex-col rounded-control px-3 py-2 text-start hover:bg-muted"
                onClick={() => {
                  onPick(hit);
                  setTerm("");
                  setOpen(false);
                }}
              >
                <span className="text-body">{hit.name}</span>
                {hit.hint ? <span className="text-caption text-ink-3">{hit.hint}</span> : null}
              </PlainButton>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
