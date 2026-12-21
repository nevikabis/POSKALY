import type { NoticeEvent, NoticeValues } from "./messaging";

/**
 * BT port wave 5: posmic's notice catalogue words (branch version, business default, built-in) and its connected
 * channels (WhatsApp, Telegram). Posify has neither: no catalogue text is found, so the caller's own built-in words are
 * sent, and nothing goes to connected channels.
 */

export interface LaneText {
  text: string;
  subject?: string;
}

export async function laneNoticeText(_input: { event: NoticeEvent; channel: "sms" | "email"; customerId: string; locationId: string | null; values: NoticeValues }): Promise<LaneText | null> {
  return null;
}

export async function laneSendConnected(_input: { event: NoticeEvent; customerId: string; locationId: string | null; values: NoticeValues; dedupeKey: string; now?: Date }): Promise<void> {}

/**
 * BT port wave 4: posmic's module notices (`queueModuleNotice`: a job card's or contract's notice to connected channels,
 * WhatsApp and Telegram). Posify has no connected channels, so nothing is queued; the module's own SMS still goes.
 */
export async function queueModuleNotice(_input: { notice: string; id: string; ref?: string | null }): Promise<boolean> {
  return false;
}

/** posmic notice-catalogue `noticeDay`: a business day as "Tue, 3 Dec". */
export function noticeDay(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(date);
}

/** BT port wave 6: posmic `queueModuleNoticeInTx`, the module notice queued in the caller's transaction. Nothing is queued (as `queueModuleNotice`). */
export async function queueModuleNoticeInTx(_tx: unknown, _input: { notice: string; id: string; ref?: string | null }): Promise<boolean> {
  return false;
}

/** posmic module-notices `reminderRef`: one reminder per holding kind and business day. */
export function reminderRef(kind: string, day: string): string {
  return `${kind}:${day}`;
}

/** posmic notice-templates `noticeIsOn`: Posify has no per-notice switches, so every notice is on. */
export async function noticeIsOn(_notice: string): Promise<boolean> {
  return true;
}
