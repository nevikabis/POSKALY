import { RESTAURANT_LIMITS } from "@/lib/restaurant/restaurant-values";
import type { ModifierGroup } from "./restaurant-view";

/**
 * RST5 (D-330): a modifier group as its dialog edits it, the body it sends (`POST /api/restaurant/modifiers`,
 * `PUT /api/restaurant/modifiers/:id`) and what the dialog says is wrong before sending: the server's rules
 * (lib/restaurant/modifiers.ts `checkGroup`), so a person hears them while typing. The server still
 * decides; its refusal is said in the dialog too. Pure.
 *
 * A price change is typed and sent as a decimal string (a route takes one or a number): no float arithmetic in
 * between. A group read comes with the change as a number, which is spelled back the way a person types it. An option the group has that is taken out of the list is switched off by the server (it may be
 * on a sale), so the dialog offers "switch off" for those and "remove" only for a new one.
 */

export interface OptionDraft {
  /** The row's key while editing: the option's id, or a fresh one for a new option. */
  key: string;
  /** The option the group has; null for a new one. */
  id: string | null;
  name: string;
  /** As typed: "", "50", "-10.5". */
  priceDelta: string;
  isActive: boolean;
}

export interface GroupDraft {
  name: string;
  minSelect: number;
  /** Null: no limit. */
  maxSelect: number | null;
  isActive: boolean;
  options: OptionDraft[];
}

export interface GroupBody {
  name: string;
  minSelect: number;
  maxSelect: number | null;
  isActive: boolean;
  options: Array<{ id?: string; name: string; priceDelta: string; isActive: boolean }>;
}

/** What is wrong, by field: `name`, `minSelect`, `maxSelect`, `options`, `options.<key>.name`, `options.<key>.priceDelta`. */
export type GroupProblem =
  | "nameMissing"
  | "nameTooLong"
  | "minTooHigh"
  | "maxBelowMin"
  | "maxOutOfRange"
  | "noOptions"
  | "tooManyOptions"
  | "optionNameMissing"
  | "optionNameTooLong"
  | "optionNameTwice"
  | "priceDeltaInvalid";

export type GroupProblems = Record<string, GroupProblem>;

let fresh = 0;
/** A key for a new option's row, unique in the page. */
export function newOptionKey(): string {
  fresh += 1;
  return `new-${fresh}`;
}

export function emptyOption(): OptionDraft {
  return { key: newOptionKey(), id: null, name: "", priceDelta: "", isActive: true };
}

/** The dialog's draft of a group: the group's own, or a new one asking for one choice of two empty options. */
export function draftOfGroup(group?: ModifierGroup | null): GroupDraft {
  if (!group) return { name: "", minSelect: 0, maxSelect: 1, isActive: true, options: [emptyOption(), emptyOption()] };
  return {
    name: group.name,
    minSelect: group.minSelect,
    maxSelect: group.maxSelect,
    isActive: group.isActive,
    options: group.options.map((option) => ({ key: option.id, id: option.id, name: option.name, priceDelta: trimAmount(String(option.priceDelta)), isActive: option.isActive })),
  };
}

/** "50.0000" → "50", "-10.5000" → "-10.5", "0.0000" → "": the wire's four places as a person types them. */
export function trimAmount(amount: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(amount)) return amount;
  const [whole, fraction = ""] = amount.split(".");
  const kept = fraction.replace(/0+$/, "");
  const text = kept ? `${whole}.${kept}` : whole!;
  return /^-?0$/.test(text) ? "" : text;
}

/** A price change as typed: empty (no change), or a signed amount of at most four places inside the bound. */
const AMOUNT = /^-?\d{1,10}(\.\d{1,4})?$/;

function amountOk(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return true;
  return AMOUNT.test(trimmed) && Math.abs(Number(trimmed)) <= RESTAURANT_LIMITS.priceDelta;
}

/** The options a line can be given: the ones switched on. */
export function offeredCount(draft: Pick<GroupDraft, "options">): number {
  return draft.options.filter((option) => option.isActive).length;
}

export function groupProblems(draft: GroupDraft): GroupProblems {
  const problems: GroupProblems = {};
  const name = draft.name.trim();
  if (!name) problems.name = "nameMissing";
  else if (name.length > RESTAURANT_LIMITS.groupName) problems.name = "nameTooLong";

  if (draft.options.length === 0) problems.options = "noOptions";
  else if (draft.options.length > RESTAURANT_LIMITS.optionsPerGroup) problems.options = "tooManyOptions";
  const seen = new Set<string>();
  for (const option of draft.options) {
    const optionName = option.name.trim();
    if (!optionName) problems[`options.${option.key}.name`] = "optionNameMissing";
    else if (optionName.length > RESTAURANT_LIMITS.optionName) problems[`options.${option.key}.name`] = "optionNameTooLong";
    else if (seen.has(optionName.toLowerCase())) problems[`options.${option.key}.name`] = "optionNameTwice";
    seen.add(optionName.toLowerCase());
    if (!amountOk(option.priceDelta)) problems[`options.${option.key}.priceDelta`] = "priceDeltaInvalid";
  }

  const { select } = RESTAURANT_LIMITS;
  if (draft.minSelect > Math.min(select, offeredCount(draft))) problems.minSelect = "minTooHigh";
  if (draft.maxSelect !== null) {
    if (draft.maxSelect < 1 || draft.maxSelect > select) problems.maxSelect = "maxOutOfRange";
    else if (draft.maxSelect < draft.minSelect) problems.maxSelect = "maxBelowMin";
  }
  return problems;
}

/** The body the dialog sends, from a draft with no problems. */
export function groupBodyOf(draft: GroupDraft): GroupBody {
  return {
    name: draft.name.trim(),
    minSelect: draft.minSelect,
    maxSelect: draft.maxSelect,
    isActive: draft.isActive,
    options: draft.options.map((option) => ({
      ...(option.id ? { id: option.id } : {}),
      name: option.name.trim(),
      priceDelta: option.priceDelta.trim() === "" ? "0" : option.priceDelta.trim(),
      isActive: option.isActive,
    })),
  };
}

/** The body that switches a group on or off as it stands (the route takes the whole group). */
export function toggledGroupBody(group: ModifierGroup, isActive: boolean): GroupBody {
  return groupBodyOf({ ...draftOfGroup(group), isActive });
}

/** The list moved: the option at `from` to `to`. */
export function moveOption(options: readonly OptionDraft[], from: number, to: number): OptionDraft[] {
  if (from === to || from < 0 || to < 0 || from >= options.length || to >= options.length) return [...options];
  const next = [...options];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}
