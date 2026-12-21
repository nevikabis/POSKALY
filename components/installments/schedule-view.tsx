"use client";

import type { ScheduleLine } from "@/components/patterns/schedule-table";
import { daysFromToday, formatDay, num, type Say } from "./format";
import type { PlannedLine, ScheduleLineRow } from "./installments-client";
import { lineStateOf } from "./statuses";

type Fp = (amount: number) => string;

/** K2 lines from a server preview (nothing paid yet): the fee, when there is one, is its own line under the payment (no money is added here). */
export function plannedLines(lines: readonly PlannedLine[], fp: Fp, locale: string, say: Say): ScheduleLine[] {
  return lines.map((line) => ({
    id: `p${line.number}`,
    number: line.number,
    dueDate: formatDay(line.dueOn, locale, true),
    amount: fp(num(line.principal)),
    paid: fp(0),
    balance: fp(num(line.principal)),
    state: "upcoming" as const,
    ...(num(line.fee) > 0 ? { fees: [{ id: `f${line.number}`, label: say("schedule.fee", "Fee"), amount: fp(num(line.fee)) }] } : {}),
  }));
}

/** K2 lines from a contract's (or the portal's) schedule rows. */
export function contractLines(lines: readonly ScheduleLineRow[], fp: Fp, locale: string, say: Say): ScheduleLine[] {
  return lines.map((line) => {
    const state = lineStateOf(line.state);
    const away = daysFromToday(line.dueOn);
    const dueNote = state === "late" || line.daysLate > 0 ? say("dueNote.late", "{n} days late", { n: line.daysLate }) : state === "upcoming" && away > 0 ? say("dueNote.in", "in {n} days", { n: away }) : undefined;
    return {
      id: line.id,
      number: line.number,
      dueDate: formatDay(line.dueOn, locale, true),
      ...(dueNote ? { dueNote } : {}),
      amount: fp(num(line.amount)),
      paid: fp(num(line.paid)),
      balance: fp(num(line.balance)),
      state,
      ...(line.daysLate > 0 ? { daysLate: line.daysLate } : {}),
      ...(line.paidAt ? { paidOn: formatDay(line.paidAt, locale, true) } : {}),
      ...(line.next ? { next: true } : {}),
      ...(num(line.lateFee) > 0 ? { fees: [{ id: `l${line.id}`, label: say("schedule.lateFee", "Late fee"), amount: fp(num(line.lateFee)) }] } : {}),
      ...(line.superseded || line.state === "superseded" ? { superseded: true } : {}),
    };
  });
}
