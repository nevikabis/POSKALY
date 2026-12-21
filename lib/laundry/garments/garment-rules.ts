import { LAUNDRY_DEPARTMENTS, type LaundryDepartment, type LaundryGarmentStatus, type LaundryLiability, type LaundryQcState, type LaundrySettlement } from "@/lib/pg/schema";

/**
 * BT L Laundry (D-780): the pure rules of a garment's way through the shop (no database), shared by the services and the
 * unit tests.
 *
 * A garment carries its route's departments, copied at intake. `stageIndex` is where it is: -1 before the first department,
 * `stages.length` once it left the last. Moving on closes the department it is in and opens the next; leaving the last makes
 * it ready, and that needs a passed QC when the shop asks for it (`qcRequired`). A failed QC sends it back to the route's
 * first washing department (wash or dry clean; the first department when the route has neither) for another pass.
 */

/** The routes a laundry starts with (Settings → Laundry changes them). */
export const DEFAULT_ROUTES: ReadonlyArray<{ name: string; stages: LaundryDepartment[] }> = Object.freeze([
  { name: "Wash and fold", stages: ["sorting", "wash", "dry", "fold", "qc", "packing"] },
  { name: "Wash and iron", stages: ["sorting", "wash", "dry", "iron", "qc", "packing"] },
  { name: "Dry clean", stages: ["sorting", "spotting", "dry_clean", "press", "qc", "packing"] },
  { name: "Iron only", stages: ["iron", "qc", "packing"] },
]);

export const isDepartment = (value: unknown): value is LaundryDepartment => typeof value === "string" && (LAUNDRY_DEPARTMENTS as readonly string[]).includes(value);

/** A route's departments, checked: 1 to 12 known departments, none twice. Null and the reason when not. */
export function checkStages(value: unknown): { stages: LaundryDepartment[] } | { problem: string } {
  if (!Array.isArray(value) || value.length === 0) return { problem: "Name at least one department" };
  if (value.length > 12) return { problem: "At most 12 departments" };
  const stages: LaundryDepartment[] = [];
  for (const entry of value) {
    if (!isDepartment(entry)) return { problem: `Unknown department: ${String(entry)}` };
    if (stages.includes(entry)) return { problem: `${entry} is named twice` };
    stages.push(entry);
  }
  return { stages };
}

export interface GarmentPosition {
  stages: readonly LaundryDepartment[];
  stageIndex: number;
  status: LaundryGarmentStatus;
  qcState: LaundryQcState;
}

export type MoveAnswer =
  | { ok: true; nextIndex: number; department: LaundryDepartment | null; becomesReady: boolean }
  | { ok: false; reason: string };

/** Where "move on" takes the garment, or why it cannot go. */
export function nextMove(garment: GarmentPosition, qcRequired: boolean): MoveAnswer {
  if (garment.status !== "received" && garment.status !== "in_process") return { ok: false, reason: `The garment is ${garment.status.replace("_", " ")}` };
  const nextIndex = garment.stageIndex + 1;
  if (nextIndex < garment.stages.length) {
    const department = garment.stages[nextIndex]!;
    // Leaving QC needs its pass (a fail already sent it back).
    if (garment.stageIndex >= 0 && garment.stages[garment.stageIndex] === "qc" && garment.qcState !== "passed") return { ok: false, reason: "Record the quality check first" };
    return { ok: true, nextIndex, department, becomesReady: false };
  }
  if (qcRequired && garment.qcState !== "passed") return { ok: false, reason: "Record a passed quality check before the garment is ready" };
  return { ok: true, nextIndex: garment.stages.length, department: null, becomesReady: true };
}

/** Where a failed QC (or a failed batch) sends the garment back to: the first wash or dry clean, else the first department. */
export function rewashIndex(stages: readonly LaundryDepartment[]): number {
  const at = stages.findIndex((stage) => stage === "wash" || stage === "dry_clean");
  return at >= 0 ? at : 0;
}

/** The top-up a job needs to reach its minimum order (0 when the lines reach it or there is no minimum). */
export function minimumTopUp(linesTotal: number, minimum: number): number {
  if (!(minimum > 0)) return 0;
  const gap = Math.round((minimum - linesTotal) * 10_000) / 10_000;
  return gap > 0 ? gap : 0;
}

/** A batch's cost per garment (to 4 places); 0 for an empty batch. */
export function costPerGarment(totalCost: number, garments: number): number {
  if (!(garments > 0) || !(totalCost > 0)) return 0;
  return Math.round((totalCost / garments) * 10_000) / 10_000;
}

/** A complaint's decision, checked: who is liable decides whether anything is paid, and how. */
export function checkSettlement(input: { liability: LaundryLiability; compensation: number; settlement: LaundrySettlement }): string | null {
  if (!Number.isFinite(input.compensation) || input.compensation < 0) return "Compensation is an amount of at least 0";
  if (input.liability === "customer" || input.liability === "none") {
    if (input.compensation > 0 || input.settlement !== "none") return "Nothing is paid when the shop is not liable";
    return null;
  }
  if (input.compensation > 0 && input.settlement === "none") return "Choose how the compensation is paid: cash or store credit";
  if (input.compensation === 0 && input.settlement !== "none") return "Give the amount to pay";
  return null;
}

/** May a garment leave the shop now: ready (QC passed when asked), not lost, not already gone. */
export function deliveryRefusal(garment: { number: string; status: LaundryGarmentStatus; qcState: LaundryQcState }, qcRequired: boolean): string | null {
  if (garment.status === "delivered") return `${garment.number} was already handed over`;
  if (garment.status === "lost" || garment.status === "void") return `${garment.number} is ${garment.status}`;
  if (qcRequired && garment.qcState !== "passed") return `${garment.number} has not passed its quality check`;
  if (garment.status !== "ready") return `${garment.number} is not ready yet`;
  return null;
}
