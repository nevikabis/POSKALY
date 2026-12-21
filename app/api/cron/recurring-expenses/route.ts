import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron/health";
import { runRecurringExpenses } from "@/lib/expenses/recurring-expenses";
import { notifyRecurringExpenses } from "@/lib/notifications/instant-events";

/**
 * Repeating expenses: each template's copies that have fallen due, each on
 * the day it was due (a run that missed a month catches it up). Safe to run
 * twice: one copy per template per day, held by a unique index.
 */
export const GET = withCronRun("recurring-expenses", async () => {
  const { copies, ...result } = await runRecurringExpenses();
  // N1: the people who keep the expenses hear what was recorded for them.
  await notifyRecurringExpenses({ created: copies, day: new Date().toISOString().slice(0, 10) });
  return NextResponse.json({ success: true, data: { ...result, copies: copies.length } });
});
