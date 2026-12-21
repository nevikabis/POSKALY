import type { ResolvedTaxGroup, TaxComponent } from "@/lib/tax/tax-groups";

/**
 * A rate change set ahead (G5): a TaxRate may carry one coming change — the
 * new percent (a fixed rate's new amount, G4) and the instant it starts (the
 * first instant of a business day, so "from 1 July" means from midnight
 * where the business is). Until then sales charge the current rate; from then
 * on the new one, with no one awake at midnight to switch it.
 *
 * The change may also end (G20, `scheduledUntil`): a tax holiday, a cut for
 * three months. While it lasts the new rate is charged; from the end the
 * rate's own is back, again with nobody switching it.
 *
 * Every reader asks these functions which rate is in force at a moment, so
 * a change is right the instant it starts even before the stored row is
 * moved over (lib/tax/tax-admin.ts `applyDueTaxRates`). The till carries the
 * coming change in its offline snapshot (`TaxComponent.next`) and switches by
 * its own clock. Pure and client-safe.
 */

export interface ScheduledRateFields {
  /** Percent charged now. */
  rate: number;
  /** A fixed rate's amount per unit charged now (G4). */
  amount?: number | null;
  /** Percent charged from `scheduledFrom`. */
  scheduledRate?: number | null;
  /** A fixed rate's amount per unit from `scheduledFrom`. */
  scheduledAmount?: number | null;
  scheduledFrom?: Date | string | null;
  /** When the change ends and the rate's own is back (G20); none: it stays. */
  scheduledUntil?: Date | string | null;
}

const instant = (value: Date | string | null | undefined): Date | null => {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The instant a scheduled change starts, or null when there is none (or it is unreadable). */
export function scheduledStart(row: Pick<ScheduledRateFields, "scheduledRate" | "scheduledAmount" | "scheduledFrom">): Date | null {
  if (!finite(row.scheduledRate) && !finite(row.scheduledAmount)) return null;
  return instant(row.scheduledFrom);
}

/** The instant a scheduled change ends (G20), or null when it stays. */
export function scheduledEnd(row: Pick<ScheduledRateFields, "scheduledUntil">): Date | null {
  return instant(row.scheduledUntil);
}

/** Whether the scheduled change is the one charged at `at`. */
function changeInForce(row: ScheduledRateFields, at: Date): boolean {
  const from = scheduledStart(row);
  if (!from || from.getTime() > at.getTime()) return false;
  const until = scheduledEnd(row);
  return !until || at.getTime() < until.getTime();
}

/** The percent in force at `at`: the scheduled one while its change lasts. */
export function rateInForce(row: ScheduledRateFields, at: Date = new Date()): number {
  return changeInForce(row, at) && finite(row.scheduledRate) ? Number(row.scheduledRate) : Number(row.rate);
}

/** A fixed rate's amount per unit in force at `at` (G4); null for a rate with none. */
export function amountInForce(row: ScheduledRateFields, at: Date = new Date()): number | null {
  if (changeInForce(row, at) && finite(row.scheduledAmount)) return Number(row.scheduledAmount);
  return finite(row.amount) ? Number(row.amount) : null;
}

/**
 * The next switch after `at`, or null: the change still ahead (with its end,
 * when it has one), or, while a temporary change lasts, the rate's own coming
 * back at its end.
 */
export function pendingRateChange(
  row: ScheduledRateFields,
  at: Date = new Date(),
): { rate: number; amount?: number; from: Date; until?: Date } | null {
  const from = scheduledStart(row);
  if (!from) return null;
  const until = scheduledEnd(row);
  if (from.getTime() > at.getTime()) {
    return {
      rate: finite(row.scheduledRate) ? Number(row.scheduledRate) : Number(row.rate),
      ...(finite(row.scheduledAmount) ? { amount: Number(row.scheduledAmount) } : finite(row.amount) ? { amount: Number(row.amount) } : {}),
      from,
      ...(until ? { until } : {}),
    };
  }
  if (until && until.getTime() > at.getTime()) {
    return { rate: Number(row.rate), ...(finite(row.amount) ? { amount: Number(row.amount) } : {}), from: until };
  }
  return null;
}

/**
 * The group as charged at `at`: each rate whose coming change has started
 * (and not ended) charges the new rate. The same object back when nothing
 * changes, so a caller's lookups stay cheap.
 */
export function taxGroupAt<T extends Pick<ResolvedTaxGroup, "components">>(group: T, at: Date = new Date()): T {
  const time = at.getTime();
  const due = (component: TaxComponent) => {
    if (!component.next) return false;
    const from = new Date(component.next.from).getTime();
    if (!Number.isFinite(from) || from > time) return false;
    const until = component.next.until ? new Date(component.next.until).getTime() : NaN;
    return !(Number.isFinite(until) && until <= time);
  };
  if (!group.components.some(due)) return group;
  return {
    ...group,
    components: group.components.map((component) => {
      if (!due(component)) return component;
      const { next, ...rest } = component;
      return { ...rest, rate: next!.rate, ...(typeof next!.fixed === "number" ? { fixed: next!.fixed } : {}) };
    }),
  };
}
