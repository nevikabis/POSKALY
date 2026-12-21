/**
 * BT Wave 3 Lane H6 (D-790): a room checklist's pure rules (no database), shared by the services, the screens and the tests.
 *
 * A room type has a checklist ("Towels ×4", "Minibar counted", "AC remote"). Finishing a cleaning ticks it: every item of
 * the room's type gets one row for the round (an item the housekeeper did not send is not ticked); an item not ticked is
 * missing, with what they wrote. The missing items are listed in the finish step's note so the supervisor sees them.
 */

export interface ChecklistTick {
  itemId: string;
  ticked: boolean;
  note?: string | null;
}

export interface ChecklistItemLike {
  id: string;
  label: string;
}

const isHexId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{24}$/i.test(value);

/** The problems of a finish's ticks, by field (pure). */
export function tickProblems(ticks: readonly ChecklistTick[] | undefined): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  const add = (field: string, message: string) => (problems[field] ??= []).push(message);
  if (ticks === undefined) return problems;
  if (!Array.isArray(ticks) || ticks.length > 100) {
    add("checks", "At most 100 items");
    return problems;
  }
  const seen = new Set<string>();
  ticks.forEach((tick, index) => {
    if (!isHexId(tick?.itemId)) add(`checks.${index}.itemId`, "Not a checklist item");
    else if (seen.has(tick.itemId.toLowerCase())) add(`checks.${index}.itemId`, "Ticked twice");
    else seen.add(tick.itemId.toLowerCase());
    if (typeof tick?.ticked !== "boolean") add(`checks.${index}.ticked`, "Yes or no");
    if (typeof tick?.note === "string" && tick.note.trim().length > 300) add(`checks.${index}.note`, "At most 300 characters");
  });
  return problems;
}

export interface ChecklistRow {
  itemId: string;
  label: string;
  ticked: boolean;
  note: string | null;
}

/**
 * The rows a finish writes, one per item of the checklist, and the missing items' line (null when every item is ticked or
 * there is no checklist). A tick naming an item not on the room's checklist is refused (`unknown`). Pure.
 */
export function checklistOutcome(items: readonly ChecklistItemLike[], ticks: readonly ChecklistTick[]): { rows: ChecklistRow[]; missing: string | null; unknown: string[] } {
  const byId = new Map(ticks.map((tick) => [tick.itemId.toLowerCase(), tick]));
  const known = new Set(items.map((item) => item.id.toLowerCase()));
  const unknown = ticks.map((tick) => tick.itemId.toLowerCase()).filter((id) => !known.has(id));
  const rows = items.map((item) => {
    const tick = byId.get(item.id.toLowerCase());
    const note = typeof tick?.note === "string" && tick.note.trim() ? tick.note.trim().replace(/\s+/g, " ").slice(0, 300) : null;
    return { itemId: item.id.toLowerCase(), label: item.label, ticked: tick?.ticked === true, note };
  });
  const gaps = rows.filter((row) => !row.ticked).map((row) => (row.note ? `${row.label} (${row.note})` : row.label));
  return { rows, missing: gaps.length ? `Missing: ${gaps.join(", ")}`.slice(0, 1000) : null, unknown };
}

/** The problems of a checklist item's words (pure). */
export function itemLabelProblem(label: unknown): string | null {
  const words = typeof label === "string" ? label.trim().replace(/\s+/g, " ") : "";
  if (!words) return "What is checked";
  if (words.length > 120) return "At most 120 characters";
  return null;
}
