import { CalendarCheck } from "@/components/icons/i/calendar-check";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CalendarX } from "@/components/icons/i/calendar-x";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CirclePlay } from "@/components/icons/i/circle-play";
import { CircleX } from "@/components/icons/i/circle-x";
import { Clock } from "@/components/icons/filled/clock";
import { Hourglass } from "@/components/icons/filled/hourglass";
import { ListOrdered } from "@/components/icons/i/list-ordered";
import { Lock } from "@/components/icons/i/lock";
import { Send } from "@/components/icons/filled/send";
import { Undo2 } from "@/components/icons/i/undo-2";
import { UserCheck } from "@/components/icons/i/user-check";
import { UserX } from "@/components/icons/i/user-x";
import type { StatusEntry } from "@/lib/status-registry";

/**
 * CG3 W3-T4 (SV Shared, status maps): the appointment, deposit, change-request and waiting-list states for K0 `StatusMark`:
 * family, icon and word key (`cg3Appointments.status.<state>`); `*_WORDS` are the English the screens pass as the fallback.
 */
export const APPOINTMENT_STATES: Record<string, StatusEntry> = {
  requested: { family: "warning", icon: Hourglass, labelKey: "cg3Appointments.status.requested" },
  confirmed: { family: "info", icon: CalendarCheck, labelKey: "cg3Appointments.status.confirmed" },
  checked_in: { family: "cyan", icon: UserCheck, labelKey: "cg3Appointments.status.checkedIn" },
  in_progress: { family: "violet", icon: CirclePlay, labelKey: "cg3Appointments.status.inProgress" },
  completed: { family: "success", icon: CircleCheck, labelKey: "cg3Appointments.status.completed" },
  no_show: { family: "danger", icon: UserX, labelKey: "cg3Appointments.status.noShow" },
  cancelled: { family: "neutral", icon: CircleX, labelKey: "cg3Appointments.status.cancelled" },
};
export const APPOINTMENT_STATE_WORDS: Record<string, string> = { requested: "Requested", confirmed: "Confirmed", checked_in: "Checked in", in_progress: "In progress", completed: "Completed", no_show: "No-show", cancelled: "Cancelled" };

export const DEPOSIT_STATES: Record<string, StatusEntry> = {
  due: { family: "warning", icon: Clock, labelKey: "cg3Appointments.deposit.due" },
  paid: { family: "success", icon: CircleCheck, labelKey: "cg3Appointments.deposit.paid" },
  kept: { family: "neutral", icon: Lock, labelKey: "cg3Appointments.deposit.kept" },
  refunded: { family: "neutral", icon: Undo2, labelKey: "cg3Appointments.deposit.refunded" },
};
export const DEPOSIT_STATE_WORDS: Record<string, string> = { due: "Deposit due", paid: "Deposit paid", kept: "Deposit kept", refunded: "Deposit refunded" };

export const CHANGE_REQUEST_STATES: Record<string, StatusEntry> = {
  open: { family: "warning", icon: Clock, labelKey: "cg3Appointments.request.open" },
  accepted: { family: "success", icon: CircleCheck, labelKey: "cg3Appointments.request.accepted" },
  declined: { family: "neutral", icon: CircleX, labelKey: "cg3Appointments.request.declined" },
  expired: { family: "neutral", icon: CalendarX, labelKey: "cg3Appointments.request.expired" },
};
export const CHANGE_REQUEST_WORDS: Record<string, string> = { open: "Open", accepted: "Accepted", declined: "Declined", expired: "Expired" };

export const WAITLIST_STATES: Record<string, StatusEntry> = {
  waiting: { family: "info", icon: ListOrdered, labelKey: "cg3Appointments.waitlist.waiting" },
  offered: { family: "warning", icon: Send, labelKey: "cg3Appointments.waitlist.offered" },
  booked: { family: "success", icon: CalendarCheck, labelKey: "cg3Appointments.waitlist.booked" },
  expired: { family: "neutral", icon: CalendarX, labelKey: "cg3Appointments.waitlist.expired" },
};
export const WAITLIST_WORDS: Record<string, string> = { waiting: "Waiting", offered: "Offered", booked: "Booked", expired: "Expired" };

/** The object tile of an appointment: cyan `CalendarClock` (SV Shared, P8). */
export const APPOINTMENT_TILE_ICON = CalendarClock;
