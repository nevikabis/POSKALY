import "server-only";

import type { Executor } from "@/lib/pg/transaction";

/**
 * BT port shim for posmic packages/core/src/events/emit.ts. Posmic writes an event row and wakes its tailers
 * (tills, KDS, dashboards over SSE). Posify has no event tail: an emit is accepted and dropped, with the call
 * shape kept so ported code compiles unchanged. A wave that needs live pushes (restaurant KDS, wave 8) replaces
 * this file with a real table and tailer.
 */

export type EventType = string;

export interface EmitEventInput {
  channel: string;
  type: EventType;
  /** The subject's id. */
  id: string;
  data?: Record<string, unknown>;
  occurredAt?: Date;
}

export interface EmittedEvent {
  eventId: number;
  channel: string;
  type: EventType;
  occurredAt: Date;
}

export function channelOf(kind: string, id: string): string {
  return `${kind}:${id}`;
}

export async function emitEvents(_tx: Executor, inputs: readonly EmitEventInput[]): Promise<EmittedEvent[]> {
  return inputs.map((input) => ({ eventId: 0, channel: input.channel, type: input.type, occurredAt: input.occurredAt ?? new Date() }));
}

export async function emitEvent(tx: Executor, input: EmitEventInput): Promise<EmittedEvent> {
  const [emitted] = await emitEvents(tx, [input]);
  return emitted!;
}
