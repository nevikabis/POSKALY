"use client";

import { enqueueOutbox, offlineScope, readMetaSnapshot, saveMetaSnapshot } from "@/lib/pos/offline-db";
import type { ClockAction, ClockList, ClockListPerson } from "@/lib/hr/time-clock-rules";

/**
 * The time clock without a connection (docs/HRM_PLAN.md P11): the last list
 * of people the till saw is kept on the device, so a name can still be picked;
 * an event is queued in the till's outbox (`clock_event`) without a PIN, and
 * replayed when the connection is back, where it lands unconfirmed.
 */

/** The list as last seen online, kept beside the till's other snapshots. */
export interface CachedClockList extends ClockList {
  savedAt: string;
}

const scopeFor = (registerId: string) => `hr-clock:${offlineScope(registerId)}`;

/** Keeps the list for offline use; a browser that cannot store it simply has none. */
export async function saveClockList(registerId: string, list: ClockList): Promise<void> {
  try {
    await saveMetaSnapshot({ scope: scopeFor(registerId), savedAt: new Date().toISOString(), data: { ...list } });
  } catch {
    // Private window, blocked storage: offline clocking is simply not offered.
  }
}

export async function readClockList(registerId: string): Promise<CachedClockList | null> {
  try {
    const snapshot = await readMetaSnapshot(scopeFor(registerId));
    if (!snapshot) return null;
    const data = snapshot.data as Partial<ClockList>;
    if (!Array.isArray(data.people) || typeof data.timeZone !== "string") return null;
    return { locationId: String(data.locationId ?? ""), timeZone: data.timeZone, people: data.people as ClockListPerson[], savedAt: snapshot.savedAt };
  } catch {
    return null;
  }
}

/** Queues one clock event taken offline; replayed to POST /api/hr/clock with `offline: true`. */
export async function queueClockEvent(params: {
  registerId: string;
  person: Pick<ClockListPerson, "id" | "name">;
  action: ClockAction;
  at: Date;
  cashierId?: string;
}): Promise<void> {
  const clientRequestId = `clock-${crypto.randomUUID()}`;
  const at = params.at.toISOString();
  await enqueueOutbox({
    clientRequestId,
    scope: offlineScope(params.registerId),
    kind: "clock_event",
    payload: { employeeId: params.person.id, action: params.action, registerId: params.registerId, clientRequestId, offline: true, at },
    status: "pending",
    queuedAt: at,
    attempts: 0,
    ...(params.cashierId ? { cashierId: params.cashierId } : {}),
    employeeName: params.person.name,
    action: params.action,
    at,
  });
}

/** The cached list with one person's state moved on by an event taken offline, so the panel shows it. */
export async function noteOfflineEvent(registerId: string, employeeId: string, state: ClockListPerson["state"], at: Date): Promise<CachedClockList | null> {
  const cached = await readClockList(registerId);
  if (!cached) return null;
  const people = cached.people.map((person) =>
    person.id === employeeId ? { ...person, state, since: state === "out" ? null : at.toISOString() } : person,
  );
  const next = { ...cached, people };
  await saveClockList(registerId, next);
  return next;
}
