import { randomBytes } from "node:crypto";
import { addDays, businessDay, businessMinuteOfDay } from "@/lib/dates/business-time";

/**
 * CG3 W4-T8 (OPS-D4 to OPS-D7): the queue's pure rules, shared by the services and their tests. No database.
 */

export const QUEUE_LIMITS = {
  /** A branch's letters: A to Z. */
  maxServices: 26,
  maxCounters: 40,
  /** A ticket number is 1 to 9999 a service and day. */
  maxSeq: 9999,
  /** A phone page and the board read this many waiting tickets of "Next". */
  boardNext: 8,
  boardNowServing: 6,
  consoleNext: 5,
} as const;

export const TERMINAL_TICKET_STATUSES = ["served", "no_show", "left"] as const;
export const LIVE_TICKET_STATUSES = ["waiting", "called", "serving"] as const;

/** "A-042": the letter, a dash, the number padded to three digits. */
export function ticketLabel(letter: string, seq: number): string {
  return `${letter}-${String(seq).padStart(3, "0")}`;
}

/** What the voice says: "Ticket A 42, counter 3" (letter and number apart, no leading zeros). */
export function spokenTicket(label: string): string {
  const [letter, number] = label.split("-");
  return `${letter ?? ""} ${Number(number ?? 0)}`.trim();
}

/** `HH:MM` as minutes since midnight. */
export function resetMinutes(resetAt: string): number {
  const [hours, minutes] = resetAt.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

/**
 * The queue's day: the business day, started again at the branch's reset time. Before the reset time of a day, it is
 * still yesterday's queue ("00:00": the calendar day).
 */
export function queueDay(now: Date, timeZone: string, resetAt: string): string {
  const day = businessDay(now, timeZone);
  return businessMinuteOfDay(now, timeZone) < resetMinutes(resetAt) ? addDays(day, -1) : day;
}

/** A public ticket's secret: 24 URL-safe characters. */
export function newTicketToken(): string {
  return randomBytes(18).toString("base64url");
}

/** Minutes a customer can expect: those ahead share the service's open counters. */
export function estimateWaitMinutes(ahead: number, avgMinutes: number, openCounters: number): number {
  if (ahead <= 0) return 0;
  return Math.ceil((ahead * avgMinutes) / Math.max(1, openCounters));
}

/** The waiting line of a service is "slow" past twice its average (OPS-D6: warning ink). */
export function waitIsLong(longestWaitMinutes: number, avgMinutes: number): boolean {
  return longestWaitMinutes > avgMinutes * 2;
}

export type TicketAction = "call" | "recall" | "no_show" | "serve" | "transfer" | "leave";

const ALLOWED: Record<TicketAction, readonly string[]> = {
  call: ["waiting"],
  recall: ["called"],
  no_show: ["called", "serving"],
  serve: ["called", "serving"],
  transfer: ["waiting", "called", "serving"],
  leave: ["waiting"],
};

export function mayDo(action: TicketAction, status: string): boolean {
  return ALLOWED[action].includes(status);
}

/** A called ticket nobody came for lapses after the branch's minutes (the sweep marks it no-show). */
export function calledTicketLapsed(calledAt: Date, noShowMinutes: number, now: Date): boolean {
  return now.getTime() - calledAt.getTime() >= noShowMinutes * 60_000;
}

/** The letter a new service takes when none is asked for: the first free one. */
export function firstFreeLetter(used: readonly string[]): string | null {
  const taken = new Set(used.map((letter) => letter.toUpperCase()));
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    if (!taken.has(letter)) return letter;
  }
  return null;
}

/** "HH:MM" check for the settings. */
export function isClockTime(value: unknown): value is string {
  return typeof value === "string" && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
}
