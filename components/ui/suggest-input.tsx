"use client";

import * as React from "react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * A text field with earlier answers offered under it — what `<input list>`
 * and a `<datalist>` give, drawn as the app's dropdown instead of the
 * browser's. Typing narrows the list; any text may still be typed.
 */
export function SuggestInput({
  suggestions,
  value,
  onValueChange,
  onKeyDown,
  onBlur,
  onClick,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "list" | "value" | "onChange"> & {
  suggestions: readonly string[];
  value: string;
  onValueChange: (value: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(-1);
  const anchorRef = React.useRef<HTMLInputElement>(null);
  const listId = React.useId();
  const term = value.trim().toLowerCase();
  const shown = suggestions.filter((entry) => entry !== value && entry.toLowerCase().includes(term));
  const showing = open && shown.length > 0;
  const activeIndex = Math.min(active, shown.length - 1);

  const pick = (entry: string) => {
    onValueChange(entry);
    setOpen(false);
    setActive(-1);
  };

  return (
    <Popover open={showing} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Input
          ref={anchorRef}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showing}
          aria-controls={showing ? listId : undefined}
          aria-activedescendant={showing && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          value={value}
          onChange={(event) => {
            onValueChange(event.target.value);
            setOpen(true);
            setActive(-1);
          }}
          // Opened by a click, typing or the arrow keys, not by focus alone (a dialog's first field).
          onClick={(event) => {
            setOpen(true);
            onClick?.(event);
          }}
          onBlur={(event) => {
            setOpen(false);
            setActive(-1);
            onBlur?.(event);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
              if (shown.length === 0) return;
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((activeIndex + step + shown.length) % shown.length);
              return;
            }
            // Enter on a lit answer takes it; otherwise it is the field's own (a form's submit, say).
            if (event.key === "Enter" && showing && activeIndex >= 0) {
              event.preventDefault();
              pick(shown[activeIndex]!);
              return;
            }
            onKeyDown?.(event);
          }}
          {...props}
        />
      </PopoverAnchor>
      <PopoverContent
        id={listId}
        role="listbox"
        align="start"
        // The field keeps the focus, even on a click in the list or its
        // scrollbar: typing goes on while the list is open.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (anchorRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
        className="max-h-60 w-(--radix-popover-trigger-width) min-w-[8rem] overflow-y-auto rounded-control border-border p-1 shadow-e2"
      >
        {shown.map((entry, index) => (
          <button
            key={entry}
            id={`${listId}-${index}`}
            type="button"
            role="option"
            aria-selected={index === activeIndex}
            tabIndex={-1}
            onMouseMove={() => setActive(index)}
            onClick={() => pick(entry)}
            className={cn(
              "flex min-h-[34px] w-full cursor-pointer items-center rounded-lg px-2 py-1.5 text-start text-body outline-hidden hover:bg-muted",
              index === activeIndex && "bg-muted",
            )}
          >
            <span className="truncate">{entry}</span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
