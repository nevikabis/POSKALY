/**
 * BT Wave 2 Lane H3 (D-785): the PMS figures, pure (no database), so the report, the screens and the tests agree.
 *
 *   room-nights        the rooms × the nights of the period
 *   out of order       the room-nights a room was out of order and not sold (never counted as available)
 *   available          room-nights − out of order
 *   sold               the active room-night rows of the period, whatever their booking's status (hold, confirmed, in house,
 *                      checked out: a night counts by its active row; released rows never count)
 *   revenue            the sold rows' posted amounts (the room rate with its extras, as each night was posted)
 *   occupancy %        sold ÷ available × 100       (0 when nothing is available)
 *   ADR                revenue ÷ sold               (average daily rate; 0 when nothing is sold)
 *   RevPAR             revenue ÷ available          (revenue per available room-night; 0 when nothing is available)
 *
 * Money is rounded to 4 places (the money columns), occupancy to 2 places.
 */

export interface PmsCounts {
  roomNights: number;
  outOfOrderNights: number;
  soldNights: number;
  revenue: number;
}

export interface PmsFigures extends PmsCounts {
  availableNights: number;
  occupancyPercent: number;
  adr: number;
  revpar: number;
}

const round = (value: number, places: number) => {
  const factor = 10 ** places;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};

export function pmsFigures(counts: PmsCounts): PmsFigures {
  const availableNights = Math.max(0, counts.roomNights - counts.outOfOrderNights);
  return {
    ...counts,
    revenue: round(counts.revenue, 4),
    availableNights,
    occupancyPercent: availableNights > 0 ? round((counts.soldNights / availableNights) * 100, 2) : 0,
    adr: counts.soldNights > 0 ? round(counts.revenue / counts.soldNights, 4) : 0,
    revpar: availableNights > 0 ? round(counts.revenue / availableNights, 4) : 0,
  };
}

/** Adds counts (the whole hotel from its branches, a period from its days). */
export function sumCounts(list: readonly PmsCounts[]): PmsCounts {
  return list.reduce((sum, next) => ({ roomNights: sum.roomNights + next.roomNights, outOfOrderNights: sum.outOfOrderNights + next.outOfOrderNights, soldNights: sum.soldNights + next.soldNights, revenue: sum.revenue + next.revenue }), { roomNights: 0, outOfOrderNights: 0, soldNights: 0, revenue: 0 });
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The nights of a period: from `fromDay` up to, not including, `toDay`. */
export function nightsOf(fromDay: string, toDay: string): string[] {
  const nights: string[] = [];
  for (let night = fromDay; night < toDay && nights.length < 1000; night = addDays(night, 1)) nights.push(night);
  return nights;
}

/** The nights of the period a set of out-of-order windows covers (`untilDay` is the day back; null ends open). */
export function windowNights(windows: ReadonlyArray<{ fromDay: string | null; untilDay: string | null }>, fromDay: string, toDay: string): Set<string> {
  const covered = new Set<string>();
  for (const window of windows) {
    const start = window.fromDay && window.fromDay > fromDay ? window.fromDay : fromDay;
    const end = window.untilDay && window.untilDay < toDay ? window.untilDay : toDay;
    for (const night of nightsOf(start, end)) covered.add(night);
  }
  return covered;
}
