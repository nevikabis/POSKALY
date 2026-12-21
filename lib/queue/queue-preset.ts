import { eq, sql } from "drizzle-orm";
import { locations, queueCounters, queueServices } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * BT T1 (D-752): a trade's walk-in queue, ready at the main branch: the services a customer takes a token for and the
 * counters that call them (a salon's "Walk-in" service at the "Front desk"). Written by the installer while the branch
 * has never had a queue service, archived ones included, so a second run, an owner's own set-up or an owner who
 * archived the starter is never written over. Data only: the owner renames, pauses or archives them in Settings › Queue.
 * Counters start closed, as a counter the owner adds does; staff open them when they sit down.
 */

export interface PresetQueueService {
  /** One capital letter, unique among the preset's services (the token reads "W-001"). */
  letter: string;
  name: string;
  /** How long one customer takes, 1 to 240 minutes (the wait shown on the token). */
  avgMinutes: number;
}

export interface PresetQueueCounter {
  name: string;
  /** What the board shows, up to 8 characters. */
  boardLabel: string;
  /** The letters of the preset's services this counter calls. */
  services: readonly string[];
}

export interface QueuePreset {
  services: readonly PresetQueueService[];
  counters: readonly PresetQueueCounter[];
}

/** What is wrong with a queue preset, by the rules of Settings › Queue (queue-setup.ts). */
export function queuePresetProblems(preset: QueuePreset): string[] {
  const problems: string[] = [];
  const letters = new Set<string>();
  if (preset.services.length === 0) problems.push("a queue names no service");
  if (preset.services.length > 26) problems.push("a queue has more than 26 services");
  for (const service of preset.services) {
    if (!/^[A-Z]$/.test(service.letter)) problems.push(`queue service "${service.name}" needs one capital letter`);
    if (letters.has(service.letter)) problems.push(`queue service "${service.name}" repeats the letter ${service.letter}`);
    letters.add(service.letter);
    if (!service.name.trim() || service.name.length > 80) problems.push(`queue service "${service.name}" needs a name of up to 80 characters`);
    if (!Number.isInteger(service.avgMinutes) || service.avgMinutes < 1 || service.avgMinutes > 240) problems.push(`queue service "${service.name}" takes ${service.avgMinutes} minutes: 1 to 240`);
  }
  for (const counter of preset.counters) {
    if (!counter.name.trim() || counter.name.length > 80) problems.push(`queue counter "${counter.name}" needs a name of up to 80 characters`);
    if (!counter.boardLabel.trim() || counter.boardLabel.length > 8) problems.push(`queue counter "${counter.name}" needs a board label of up to 8 characters`);
    if (counter.services.length === 0) problems.push(`queue counter "${counter.name}" calls no service`);
    for (const letter of counter.services) if (!letters.has(letter)) problems.push(`queue counter "${counter.name}" calls ${letter}, which the queue does not have`);
  }
  return problems;
}

/**
 * The queue at the business's main branch, in the caller's transaction (its scope), while the branch has never had a
 * queue service. Answers the rows it made (0: a branch with a queue of its own, or no main branch).
 */
export async function applyQueuePreset(preset: QueuePreset, executor: Executor): Promise<{ created: number }> {
  const [branch] = await executor.select({ id: locations._id }).from(locations).where(eq(locations.isDefault, true)).limit(1);
  if (!branch) return { created: 0 };
  const [had] = await executor.select({ n: sql<number>`count(*)::int` }).from(queueServices).where(eq(queueServices.locationId, branch.id));
  if ((had?.n ?? 0) > 0) return { created: 0 };
  const made = await executor
    .insert(queueServices)
    .values(preset.services.map((service, position) => ({ locationId: branch.id, letter: service.letter, name: service.name.trim(), avgMinutes: service.avgMinutes, position })))
    .returning({ _id: queueServices._id, letter: queueServices.letter });
  const idOf = new Map(made.map((row) => [row.letter, row._id]));
  let created = made.length;
  if (preset.counters.length > 0) {
    const counters = await executor
      .insert(queueCounters)
      .values(
        preset.counters.map((counter) => ({
          locationId: branch.id,
          name: counter.name.trim(),
          boardLabel: counter.boardLabel.trim(),
          serviceIds: counter.services.map((letter) => idOf.get(letter)).filter((id): id is string => id !== undefined),
        })),
      )
      .returning({ _id: queueCounters._id });
    created += counters.length;
  }
  return { created };
}
