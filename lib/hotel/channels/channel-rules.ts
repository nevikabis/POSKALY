/**
 * BT Wave 3 Lane H4 Hotel (D-788): the channel manager's rules, pure: an inbound booking's rooms through the mappings, the
 * nights a change marks for the push (coalesced per channel, room type and night), a night's availability and restrictions,
 * and the reconciliation of the channel's bookings with ours.
 */

export interface MappingRow {
  channelId: string;
  kind: "room_type" | "rate_plan";
  roomTypeId: string;
  ratePlanId: string | null;
  channelCode: string;
}

export interface MappedLine {
  roomTypeId: string;
  ratePlanId: string | null;
  adults: number;
  children: number;
}

/** The channel's rooms as our room types and rate plans; every code no mapping knows is named in `unmapped`. */
export function mapInboundRooms(
  channelId: string,
  rooms: ReadonlyArray<{ roomCode: string; rateCode: string | null; adults: number; children: number }>,
  mappings: readonly MappingRow[],
): { lines: MappedLine[]; unmapped: string[] } {
  const own = mappings.filter((row) => row.channelId === channelId);
  const byCode = (kind: MappingRow["kind"], code: string) => own.find((row) => row.kind === kind && row.channelCode.toLowerCase() === code.trim().toLowerCase()) ?? null;
  const lines: MappedLine[] = [];
  const unmapped: string[] = [];
  for (const room of rooms) {
    const type = byCode("room_type", room.roomCode);
    if (!type) {
      unmapped.push(`room ${room.roomCode}`);
      continue;
    }
    let ratePlanId: string | null = null;
    if (room.rateCode) {
      const plan = byCode("rate_plan", room.rateCode);
      if (!plan || plan.roomTypeId !== type.roomTypeId) {
        unmapped.push(`rate ${room.rateCode}`);
        continue;
      }
      ratePlanId = plan.ratePlanId;
    }
    lines.push({ roomTypeId: type.roomTypeId, ratePlanId, adults: room.adults, children: room.children });
  }
  return { lines, unmapped };
}

export interface PushKey {
  channelId: string;
  roomTypeId: string;
  night: string;
}

/**
 * The (channel, room type, night) rows a change marks: every channel mapping the room type, each night once, from today on
 * (a past night is not sold). Coalesced: a booking that touches the same type and night twice marks it once.
 */
export function pushKeysFor(changes: ReadonlyArray<{ roomTypeId: string; night: string }>, mappedTypes: ReadonlyArray<{ channelId: string; roomTypeId: string }>, today: string): PushKey[] {
  const keys = new Map<string, PushKey>();
  for (const change of changes) {
    if (change.night < today) continue;
    for (const mapped of mappedTypes) {
      if (mapped.roomTypeId !== change.roomTypeId) continue;
      const key = `${mapped.channelId}|${change.roomTypeId}|${change.night}`;
      if (!keys.has(key)) keys.set(key, { channelId: mapped.channelId, roomTypeId: change.roomTypeId, night: change.night });
    }
  }
  return [...keys.values()].sort((a, b) => a.channelId.localeCompare(b.channelId) || a.roomTypeId.localeCompare(b.roomTypeId) || a.night.localeCompare(b.night));
}

/** Dirty rows grouped for the push: one batch per channel and room type, nights in order. */
export function batchesOf<T extends PushKey>(rows: readonly T[]): Array<{ channelId: string; roomTypeId: string; rows: T[] }> {
  const groups = new Map<string, { channelId: string; roomTypeId: string; rows: T[] }>();
  for (const row of rows) {
    const key = `${row.channelId}|${row.roomTypeId}`;
    const group = groups.get(key) ?? { channelId: row.channelId, roomTypeId: row.roomTypeId, rows: [] };
    if (!group.rows.some((existing) => existing.night === row.night)) group.rows.push(row);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.rows.sort((a, b) => a.night.localeCompare(b.night));
  return [...groups.values()];
}

export interface TypeRoom {
  id: string;
  outOfOrder: boolean;
  outOfOrderFrom: string | null;
  outOfOrderUntil: string | null;
}

const outOfOrderOn = (room: TypeRoom, night: string) => room.outOfOrder && (room.outOfOrderFrom === null || night >= room.outOfOrderFrom) && (room.outOfOrderUntil === null || night <= room.outOfOrderUntil);

/** Rooms of a type free on a night: in service and no active night taken. */
export function freeRoomsOn(rooms: readonly TypeRoom[], taken: ReadonlyMap<string, ReadonlySet<string>>, night: string): number {
  return rooms.filter((room) => !outOfOrderOn(room, night) && !(taken.get(room.id)?.has(night) ?? false)).length;
}

// ------------------------------------------------------------------ reconciliation

export type ReconcileProblem = "dates" | "amount" | "status" | "payout_missing" | "payout_amount" | "prepaid_missing";

export interface ReconcileInput {
  channel: { arrival: string; departure: string; total: number; status: "active" | "cancelled"; prepaid: boolean; commission: number };
  ours: { arrival: string; departure: string; roomTotal: number; status: string } | null;
  /** The folio's `ota_prepaid` amount recorded for the booking (0: none). */
  otaPrepaid: number;
  /** The OTA's payouts recorded for the booking (gross). */
  payoutsGross: number;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

/**
 * What does not match between the channel's booking and ours: dates; the amount (the channel's total against our room
 * total); the status (cancelled at one end, open at the other); for a prepaid booking, the folio's prepaid amount missing or
 * the OTA's payout missing (after our stay ended) or different from the gross.
 */
export function reconcileProblems(input: ReconcileInput, today: string): ReconcileProblem[] {
  const problems: ReconcileProblem[] = [];
  const ours = input.ours;
  const channelCancelled = input.channel.status === "cancelled";
  const oursCancelled = !ours || ours.status === "cancelled" || ours.status === "no_show";
  if (channelCancelled !== oursCancelled) problems.push("status");
  if (ours && !channelCancelled && !oursCancelled) {
    if (ours.arrival !== input.channel.arrival || ours.departure !== input.channel.departure) problems.push("dates");
    if (input.channel.total > 0 && !near(ours.roomTotal, input.channel.total)) problems.push("amount");
  }
  if (input.channel.prepaid && !channelCancelled && ours) {
    const stayed = ours.status === "in_house" || ours.status === "checked_out";
    if (stayed && !(input.otaPrepaid > 0)) problems.push("prepaid_missing");
    if (ours.departure < today && ours.status === "checked_out" && !(input.payoutsGross > 0)) problems.push("payout_missing");
    if (input.payoutsGross > 0 && input.otaPrepaid > 0 && !near(input.payoutsGross, input.otaPrepaid)) problems.push("payout_amount");
  }
  return problems;
}
