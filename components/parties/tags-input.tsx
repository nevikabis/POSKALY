"use client";

import { useState, type KeyboardEvent } from "react";
import { X } from "@/components/icons/i/x";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { MAX_TAG_LENGTH, MAX_TAGS, normalizeTags } from "@/lib/parties/contact";

/**
 * Tags as chips: type one and press comma (or leave the box) to add it; a
 * chip's × takes it off. "VIP" and "vip" are one tag. Enter adds a tag and
 * never submits the form around it.
 */
export function TagsInput({
  value,
  onChange,
  placeholder,
  disabled,
  id,
  removeLabel,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  /** "Remove {tag}" for the chip's button. */
  removeLabel: (tag: string) => string;
}) {
  const [draft, setDraft] = useState("");

  const commit = (text: string) => {
    if (!text.trim()) return;
    onChange(normalizeTags([...value, ...text.split(",")]));
    setDraft("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      commit(draft);
    } else if (event.key === "Backspace" && !draft && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div className="space-y-2">
      {value.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {value.map((tag) => (
            <Badge key={tag} variant="secondary" className="gap-1 pr-1">
              {tag}
              {disabled ? null : (
                <button
                  type="button"
                  className="hover:bg-muted rounded-full p-0.5"
                  aria-label={removeLabel(tag)}
                  onClick={() => onChange(value.filter((entry) => entry !== tag))}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </Badge>
          ))}
        </div>
      ) : null}
      <Input
        id={id}
        value={draft}
        maxLength={MAX_TAG_LENGTH * 2}
        disabled={disabled || value.length >= MAX_TAGS}
        placeholder={placeholder}
        onChange={(event) => {
          const next = event.target.value;
          if (next.includes(",")) commit(next);
          else setDraft(next);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => commit(draft)}
      />
    </div>
  );
}
