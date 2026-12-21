/**
 * BT Wave 3 Lane H6 (D-790): the room checklist's shapes and the finish's ticks, pure (housekeeping-checklist.tsx and its test).
 */

export interface ChecklistItem {
  id: string;
  roomTypeId: string;
  label: string;
  sortOrder: number;
}

export interface CheckDraft {
  ticked: boolean;
  note: string;
}

/** The finish's `checks`: every item, ticked or not, an unticked one's note when written (pure). */
export function ticksOf(items: readonly ChecklistItem[], drafts: Readonly<Record<string, CheckDraft>>): Array<{ itemId: string; ticked: boolean; note: string | null }> {
  return items.map((item) => {
    const draft = drafts[item.id];
    const note = draft && !draft.ticked && draft.note.trim() ? draft.note.trim().slice(0, 300) : null;
    return { itemId: item.id, ticked: draft?.ticked === true, note };
  });
}

/**
 * Whether this member may inspect or reopen a task: the supervisor's key, never their own cleaning for an inspection (pure).
 * HC lane D (D-813, HC-23): `ownSelf` (the hotel lets the owner inspect their own cleaning) shows it for one's own cleaning
 * too; the server refuses anyone but the owner.
 */
export function maySupervise(can: { supervise: boolean }, task: { doneBy: string | null }, userId: string, step: "inspect" | "reopen", ownSelf = false): boolean {
  if (!can.supervise) return false;
  return step === "reopen" || task.doneBy !== userId || ownSelf;
}
