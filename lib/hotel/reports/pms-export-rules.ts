/**
 * BT Wave 3 Lane H6 (D-790): how a report period becomes the PMS reports' window (pure). The report path's period is
 * inclusive (`from` to `to`); the PMS reports read `fromDay` up to, not including, `toDay`, at most 366 nights. A longer period
 * reads its last 366 nights (`cut`); none reads the month to today.
 */

const addDay = (day: string, days: number): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const nightsBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export const PMS_MAX_NIGHTS = 366;

export function pmsWindow(period: { from: string; to: string } | null, today: string): { fromDay: string; toDay: string; cut: boolean } {
  const from = period?.from ?? `${today.slice(0, 8)}01`;
  const toDay = addDay(period?.to ?? today, 1);
  if (nightsBetween(from, toDay) > PMS_MAX_NIGHTS) return { fromDay: addDay(toDay, -PMS_MAX_NIGHTS), toDay, cut: true };
  if (toDay <= from) return { fromDay: from, toDay: addDay(from, 1), cut: false };
  return { fromDay: from, toDay, cut: false };
}
