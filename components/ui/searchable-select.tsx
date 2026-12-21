"use client";

import * as React from "react";
import { Check } from "@/components/icons/i/check";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { Search } from "@/components/icons/i/search";

import { cn } from "@/lib/utils";
import { Input, fieldClasses } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";

interface SearchableSelectOption {
  value: string;
  label: string;
  /** Optional element rendered to the left of the label (e.g. a flag). */
  icon?: React.ReactNode;
  /** Extra text matched by the search box in addition to label/value. */
  keywords?: string;
  /** POS-090: a muted second line under the label (a row that says more than its name: a product's SKU, category and price). */
  description?: React.ReactNode;
  /** POS-090: shown at the end of the row, before the tick (a chip, a figure). */
  trailing?: React.ReactNode;
  /**
   * posify-cloud (AU, D-398): the language the label is written in (a
   * language named in its own words: "বাংলা", "日本語"), so it is read
   * aloud and drawn as that language.
   */
  lang?: string;
}

interface SearchableSelectProps {
  options: SearchableSelectOption[];
  value?: string;
  onValueChange: (value: string) => void;
  /** Id for the trigger, so an outer <Label htmlFor> can point at it. */
  id?: string;
  /**
   * Accessible name for the trigger. Needed wherever the field's label is
   * drawn outside the button (e.g. a floating label), which leaves the button
   * itself named only by whichever option happens to be selected.
   */
  ariaLabel?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  /** Optional icon rendered on the left of the trigger. */
  icon?: React.ReactNode;
  /** Classes for the trigger button. */
  className?: string;
  /** Classes for the popover content. */
  contentClassName?: string;
  /** Render the selected option's label. Defaults to the option label. */
  renderValue?: (option: SearchableSelectOption) => React.ReactNode;
  /**
   * Custom trigger element. When provided it replaces the default bordered
   * button (e.g. a compact icon-only button in a header). It is wrapped in
   * `PopoverTrigger asChild`, so it must forward props/ref to a single child.
   */
  trigger?: React.ReactNode;
  /** Popover alignment. Defaults to "start". */
  align?: "start" | "center" | "end";
  /**
   * Set inside a Dialog. The list is portaled outside the dialog, whose scroll
   * lock then swallows the wheel over it — a list longer than its box could
   * not be scrolled. A modal popover takes the lock over for itself.
   */
  modal?: boolean;
  /**
   * posify-cloud (AU, D-398): open as soon as it mounts, its search box
   * focused: for a list loaded only once its trigger is pressed (the sign-in
   * pages' language picker), so that press still opens it.
   */
  defaultOpen?: boolean;
  /**
   * Take the matching over. Called with what is typed, and with "" when the
   * list closes; `options` is then shown exactly as given, so the parent
   * answers by passing the matches. For a list too long to hand over whole
   * (searched on the server), or one whose values are ids nobody types —
   * the built-in match reads `value` too.
   */
  onSearch?: (query: string) => void;
  /**
   * POS-090: for choosing several, one after another: the list stays open after a pick (the parent takes the picked
   * ones out of `options`) and the box keeps what was typed.
   */
  keepOpen?: boolean;
  /**
   * POS-090: draw at most this many rows (rows with a picture or a chip are dear to draw by the thousand); the
   * search narrows the rest. `limitHint` is the line shown under them when some were left out.
   */
  maxOptions?: number;
  limitHint?: string;
}

/**
 * A select with a built-in search box, built on Popover + a filtered list.
 * Reusable drop-in for long option lists (countries, dial codes, etc.).
 */
export function SearchableSelect({
  options,
  value,
  onValueChange,
  id,
  ariaLabel,
  placeholder = "Select",
  searchPlaceholder = "Search...",
  emptyText = "No results found",
  disabled,
  icon,
  className,
  contentClassName,
  renderValue,
  trigger,
  align = "start",
  modal = false,
  defaultOpen = false,
  onSearch,
  keepOpen = false,
  maxOptions,
  limitHint,
}: SearchableSelectProps) {
  const [open, setOpen] = React.useState(defaultOpen);
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const listboxId = React.useId();
  const searchRef = React.useRef<HTMLInputElement>(null);

  const selected = React.useMemo(
    () => options.find((o) => o.value === value),
    [options, value],
  );

  const matchedByParent = Boolean(onSearch);
  const matched = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || matchedByParent) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        o.keywords?.toLowerCase().includes(q),
    );
  }, [options, query, matchedByParent]);
  const filtered = React.useMemo(
    () => (maxOptions !== undefined && matched.length > maxOptions ? matched.slice(0, maxOptions) : matched),
    [matched, maxOptions],
  );
  const leftOut = matched.length - filtered.length;

  // Closing clears the search (below, during render). A parent doing the
  // matching has to hear of it too, and only an event handler may tell it.
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next && query) onSearch?.("");
  };

  // Reset the search each time the popover closes.
  useApplyOnChange([open], () => {
    if (!open) setQuery("");
  });

  // Keyboard focus (aria-activedescendant) restarts at the top whenever the
  // list changes under it.
  useApplyOnChange([query, open], () => {
    setActiveIndex(0);
  });

  const activeOptionId =
    open && filtered.length > 0
      ? `${listboxId}-option-${Math.min(activeIndex, filtered.length - 1)}`
      : undefined;

  React.useEffect(() => {
    if (!activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView({
      block: "nearest",
    });
  }, [activeOptionId]);

  const selectOption = (option: SearchableSelectOption) => {
    onValueChange(option.value);
    if (!keepOpen) changeOpen(false);
  };

  const handleSearchKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (filtered.length === 0) return;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActiveIndex((index) => Math.min(index + 1, filtered.length - 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActiveIndex((index) => Math.max(index - 1, 0));
        break;
      case "Home":
        event.preventDefault();
        setActiveIndex(0);
        break;
      case "End":
        event.preventDefault();
        setActiveIndex(filtered.length - 1);
        break;
      case "Enter": {
        // Select the highlighted option instead of submitting the outer form.
        event.preventDefault();
        const option = filtered[Math.min(activeIndex, filtered.length - 1)];
        if (option) selectOption(option);
        break;
      }
    }
  };

  return (
    <Popover open={open} onOpenChange={changeOpen} modal={modal}>
      <PopoverTrigger asChild>
        {trigger ?? (
          <button
            id={id}
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            aria-haspopup="listbox"
            aria-expanded={open}
            className={cn(
              fieldClasses,
              "flex h-(--field-h) w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 whitespace-nowrap",
              className,
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              {icon}
              <span
                className={cn(
                  "line-clamp-1 text-start",
                  !selected && "text-ink-3",
                )}
              >
                {selected
                  ? renderValue
                    ? renderValue(selected)
                    : selected.label
                  : placeholder}
              </span>
            </span>
            <ChevronDown className="size-4 shrink-0 text-ink-3" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align={align}
        className={cn(
          "w-[var(--radix-popover-trigger-width)] min-w-[12rem] rounded-control border-border p-0 shadow-e2",
          contentClassName,
        )}
        onOpenAutoFocus={(e) => {
          // Focus the search input, not the first item — here rather than
          // with `autoFocus`, which fires before this popover's focus scope
          // exists: inside a Dialog, the dialog's trap took focus straight
          // back to the trigger and typing went nowhere.
          e.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <div className="flex items-center gap-2 border-b px-3">
          <Search className="size-4 shrink-0 text-ink-3" />
          <Input
            ref={searchRef}
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              onSearch?.(e.target.value);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder={searchPlaceholder}
            // `!`: the storefront's theme gives every input its field border
            // (globals.css), and this one sits borderless in the panel's row.
            className="h-10 border-0! bg-transparent px-0 shadow-none focus-visible:ring-0"
          />
        </div>
        <div
          id={listboxId}
          role="listbox"
          className="max-h-60 overflow-y-auto p-1"
        >
          {filtered.length === 0 ? (
            <p className="px-2 py-6 text-center text-body text-ink-3">
              {emptyText}
            </p>
          ) : (
            filtered.map((option, index) => {
              const isSelected = option.value === value;
              const isActive = index === Math.min(activeIndex, filtered.length - 1);
              return (
                <button
                  key={option.value}
                  id={`${listboxId}-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => selectOption(option)}
                  onMouseMove={() => setActiveIndex(index)}
                  className={cn(
                    "flex min-h-[34px] w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-start text-body outline-none hover:bg-muted focus:bg-muted",
                    isActive && "bg-muted",
                    isSelected && "font-medium",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {option.icon}
                    <span className="min-w-0">
                      <span className="line-clamp-1" lang={option.lang}>
                        {option.label}
                      </span>
                      {option.description ? <span className="line-clamp-1 block text-small font-normal text-ink-2">{option.description}</span> : null}
                    </span>
                  </span>
                  {option.trailing ? <span className="shrink-0">{option.trailing}</span> : null}
                  {isSelected && <Check className="size-4 shrink-0 text-action-ink" />}
                </button>
              );
            })
          )}
          {leftOut > 0 && limitHint ? <p className="px-2 py-2 text-center text-small text-ink-3">{limitHint}</p> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
