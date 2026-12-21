import { roundQuantity } from "@/lib/till-core/money";
import { LAUNDRY_MACHINE_TYPES, type LaundryBatchDepartment, type LaundryMachineType } from "@/lib/pg/schema";

/**
 * BT Wave 2 Lane L2 (D-783, 11-laundry.md "Machine register"): the pure rules of a machine and the batch it runs (no
 * database), shared by the services and the unit tests.
 *
 * - A batch's department takes its own kind of machine: wash a washer, dry clean a dry-cleaning machine, dry a dryer.
 * - A load weighs what the person typed, else the sum of its garments' weights when every one was weighed (null: not known,
 *   and then the capacity cannot be checked).
 * - A load over the machine's capacity is refused (a machine without a capacity takes any load).
 */

export const isMachineType = (value: unknown): value is LaundryMachineType => typeof value === "string" && (LAUNDRY_MACHINE_TYPES as readonly string[]).includes(value);

/** The machine types a batch of this department may run in. */
export function machineTypesFor(department: LaundryBatchDepartment): LaundryMachineType[] {
  if (department === "wash") return ["wash"];
  if (department === "dry_clean") return ["dry_clean"];
  return ["dry"];
}

/** The load in kg: the typed weight, else every garment's weight added (null when one is missing or none given). */
export function batchLoad(typed: number | null | undefined, garmentWeights: ReadonlyArray<number | null>): number | null {
  if (typed !== null && typed !== undefined) return Number.isFinite(typed) && typed > 0 ? roundQuantity(typed) : null;
  if (garmentWeights.length === 0 || garmentWeights.some((weight) => weight === null || !(weight > 0))) return null;
  return roundQuantity(garmentWeights.reduce<number>((sum, weight) => sum + (weight ?? 0), 0));
}

/** Why the load may not go in this machine (null: it may). */
export function capacityRefusal(machine: { name: string; capacityKg: number | null }, load: number | null): string | null {
  if (load === null || machine.capacityKg === null) return null;
  if (load > machine.capacityKg) return `${machine.name} takes at most ${machine.capacityKg} kg: this load is ${load} kg`;
  return null;
}

/** Why the machine does not suit the batch (null: it does). */
export function machineTypeRefusal(machine: { name: string; machineType: LaundryMachineType }, department: LaundryBatchDepartment): string | null {
  return machineTypesFor(department).includes(machine.machineType) ? null : `${machine.name} is a ${machine.machineType.replace("_", " ")} machine, not for ${department.replace("_", " ")}`;
}
