"use client";

import * as React from "react";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/**
 * A select written the way a native one is — `value`, `onChange(event)` and
 * `<option>` / `<optgroup>` children — but drawn as the app's own dropdown
 * (the Select's trigger and list), so every choice opens the same panel as
 * the menus and the period picker, not the browser's list.
 *
 * Like a native select, the field is as wide as its longest option and
 * stretches where one would (a grid cell, a column of fields). An option with
 * `value=""` that is `disabled` is the prompt: it shows, greyed, while nothing
 * is picked, and is left out of the list.
 */

type NativeSelectProps = Omit<
  React.ComponentProps<typeof SelectTrigger>,
  "value" | "defaultValue" | "onChange" | "children" | "dir"
> & {
  value?: string | number;
  defaultValue?: string | number;
  /** Called with `event.target.value`, as a native select's change is. */
  onChange?: React.ChangeEventHandler<HTMLSelectElement>;
  /** `<option>`s, `<optgroup>`s of them, or fragments and lists of both. */
  children?: React.ReactNode;
  name?: string;
  required?: boolean;
  /** Classes for the open list. */
  contentClassName?: string;
};

interface Choice {
  value: string;
  label: React.ReactNode;
  disabled: boolean;
}

interface ChoiceGroup {
  label?: React.ReactNode;
  choices: Choice[];
}

// The list keeps "" for "nothing picked", so an option whose value is ""
// goes into it under this one.
const EMPTY_VALUE = "__native-select-empty__";

type OptionProps = { value?: string | number; disabled?: boolean; children?: React.ReactNode };
type OptgroupProps = { label?: React.ReactNode; children?: React.ReactNode };

function textOf(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return "";
}

/** The options in order, in their groups; options outside any optgroup make groups without a name. */
function readGroups(children: React.ReactNode): ChoiceGroup[] {
  const groups: ChoiceGroup[] = [];
  let loose: ChoiceGroup | null = null;
  const walk = (nodes: React.ReactNode, group: ChoiceGroup | null) => {
    React.Children.forEach(nodes, (child) => {
      if (!React.isValidElement(child)) return;
      if (child.type === React.Fragment) {
        walk((child.props as { children?: React.ReactNode }).children, group);
      } else if (child.type === "optgroup" && !group) {
        const props = child.props as OptgroupProps;
        const named: ChoiceGroup = { label: props.label, choices: [] };
        groups.push(named);
        loose = null;
        walk(props.children, named);
      } else if (child.type === "option") {
        const props = child.props as OptionProps;
        let into = group ?? loose;
        if (!into) {
          into = loose = { choices: [] };
          groups.push(into);
        }
        into.choices.push({
          // An option without a value is worth its text, as a native one is.
          value: props.value === undefined ? textOf(props.children) : String(props.value),
          label: props.children,
          disabled: Boolean(props.disabled),
        });
      }
    });
  };
  walk(children, null);
  return groups;
}

function NativeSelect({
  value,
  defaultValue,
  onChange,
  children,
  name,
  required,
  disabled,
  size = "default",
  id,
  className,
  contentClassName,
  ...triggerProps
}: NativeSelectProps) {
  const groups = readGroups(children);
  const choices = groups.flatMap((group) => group.choices);
  const prompt = choices.find((choice) => choice.value === "" && choice.disabled);
  const listed = groups
    .map((group) => ({ ...group, choices: group.choices.filter((choice) => choice !== prompt) }))
    .filter((group) => group.choices.length > 0);

  // Uncontrolled, it starts at the first option it may show, as a native one does.
  const [own, setOwn] = React.useState(() =>
    defaultValue !== undefined ? String(defaultValue) : (choices.find((choice) => !choice.disabled)?.value ?? ""),
  );
  const current = value !== undefined ? String(value) : own;
  const selected = choices.find((choice) => choice.value === current && choice !== prompt);
  const shown = selected ? selected.label : current === "" ? prompt?.label : null;

  const pick = (next: string) => {
    // A pick of "" arrives as EMPTY_VALUE. A raw "" is the list echoing a value the page set before it had listed that option
    // (inside a form its hidden field reports it), not a choice: it must not reach onChange.
    if (next === "") return;
    const picked = next === EMPTY_VALUE ? "" : next;
    if (value === undefined) setOwn(picked);
    if (!onChange) return;
    const target = { value: picked, name: name ?? "", id: id ?? "" } as HTMLSelectElement;
    onChange({ target, currentTarget: target, type: "change" } as unknown as React.ChangeEvent<HTMLSelectElement>);
  };

  return (
    <Select
      // "" is the list's "nothing picked": the prompt shows, greyed.
      value={selected ? (selected.value === "" ? EMPTY_VALUE : selected.value) : ""}
      onValueChange={pick}
      disabled={disabled}
      name={name}
      required={required}
    >
      <SelectTrigger
        id={id}
        size={size}
        className={cn("inline-flex w-auto min-w-0 text-start", className)}
        {...triggerProps}
      >
        {/* Every option sits in the one cell, unseen, so the field is as
            wide as the longest, as a native select is. */}
        <span className="grid min-w-0 flex-1">
          {/* The wrapper takes the classes: the list's value part drops its own. */}
          <span className="col-start-1 row-start-1 truncate">
            <SelectValue placeholder={shown}>{shown}</SelectValue>
          </span>
          {choices.map((choice, index) => (
            <span
              key={index}
              aria-hidden
              className="invisible col-start-1 row-start-1 h-0 overflow-hidden whitespace-nowrap"
            >
              {choice.label}
            </span>
          ))}
        </span>
      </SelectTrigger>
      <SelectContent className={contentClassName}>
        {listed.map((group, groupIndex) => {
          const items = group.choices.map((choice, index) => (
            <SelectItem
              key={`${choice.value}-${index}`}
              value={choice.value === "" ? EMPTY_VALUE : choice.value}
              disabled={choice.disabled}
            >
              {choice.label}
            </SelectItem>
          ));
          return group.label !== undefined ? (
            <SelectGroup key={groupIndex}>
              <SelectLabel>{group.label}</SelectLabel>
              {items}
            </SelectGroup>
          ) : (
            <React.Fragment key={groupIndex}>{items}</React.Fragment>
          );
        })}
      </SelectContent>
    </Select>
  );
}

export { NativeSelect };
