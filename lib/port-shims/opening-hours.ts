import type { Executor } from "@/lib/pg/transaction";
import { branchTimeZone } from "@/lib/hr/hr-time-server";

/**
 * BT port wave 5: posmic's branch opening hours (`locations.opening_hours`). Posify's branches have no opening hours
 * yet, so every branch reads "not set": booking is not narrowed and the queue board closes only when no counter is open.
 */

export interface TimeInterval {
  start: Date;
  end: Date;
}

export interface OpenNow {
  open: boolean;
  closesAt: string | null;
  opensAt: string | null;
}

export interface BranchHours {
  locationId: string;
  hours: null;
  timeZone: string;
  now: OpenNow | null;
}

export async function readBranchHours(locationId: string, _options: { executor?: Executor; now?: Date } = {}): Promise<BranchHours> {
  return { locationId, hours: null, timeZone: await branchTimeZone(locationId), now: null };
}

export async function branchOpeningWindows<T>(_locationId: string, _range: T, _zone: string, _executor?: Executor): Promise<T[] | null> {
  return null;
}
