import { Ban } from "@/components/icons/i/ban";
import { BadgeCheck } from "@/components/icons/filled/badge-check";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CircleMinus } from "@/components/icons/i/circle-minus";
import { CircleX } from "@/components/icons/filled/circle-x";
import { Clock } from "@/components/icons/filled/clock";
import { FilePen } from "@/components/icons/i/file-pen";
import { Hourglass } from "@/components/icons/filled/hourglass";
import { OctagonX } from "@/components/icons/i/octagon-x";
import type { StatusEntry } from "@/lib/status-registry";
import { SCHEDULE_LINE_STATES, type ScheduleLineState } from "@/components/patterns/schedule-table";
import type { ApplicationStatusKey, ContractStatusKey, LineStateKey } from "./installments-client";

/**
 * CG3 W3-T2 (design/IN-DG.md, Rules: Statuses): the application and contract states for K0 `StatusMark` (family, lucide icon,
 * catalogue key `cg3In.status.<state>`); `*_WORDS` are the English fallback the screens pass. Schedule lines use K2 only:
 * `lineStateOf` maps the server's line state onto K2's seven (a superseded line is drawn behind "Show earlier schedule").
 */
export const INSTALLMENT_APPLICATION_STATES: Record<ApplicationStatusKey, StatusEntry> = {
  draft: { family: "neutral", icon: FilePen, labelKey: "cg3In.status.draft" },
  submitted: { family: "info", icon: Clock, labelKey: "cg3In.status.submitted" },
  approved: { family: "success", icon: CircleCheck, labelKey: "cg3In.status.approved" },
  declined: { family: "danger", icon: CircleX, labelKey: "cg3In.status.declined" },
  withdrawn: { family: "neutral", icon: CircleMinus, labelKey: "cg3In.status.withdrawn" },
};
export const INSTALLMENT_APPLICATION_WORDS: Record<ApplicationStatusKey, string> = { draft: "Draft", submitted: "Waiting for approval", approved: "Approved", declined: "Declined", withdrawn: "Withdrawn" };

export const INSTALLMENT_CONTRACT_STATES: Record<ContractStatusKey, StatusEntry> = {
  awaiting_deposit: { family: "info", icon: Hourglass, labelKey: "cg3In.status.awaitingDeposit" },
  current: { family: "success", icon: CircleCheck, labelKey: "cg3In.status.current" },
  late: { family: "danger", icon: CircleAlert, labelKey: "cg3In.status.late" },
  defaulted: { family: "danger", icon: OctagonX, labelKey: "cg3In.status.defaulted" },
  paid: { family: "success", icon: BadgeCheck, labelKey: "cg3In.status.paid" },
  written_off: { family: "neutral", icon: Ban, labelKey: "cg3In.status.writtenOff" },
  cancelled: { family: "neutral", icon: CircleMinus, labelKey: "cg3In.status.cancelled" },
};
/** P3A (D-669): a payment reversed (kept on the contract's payment list, marked). */
export const REVERSED_PAYMENT_STATE: StatusEntry = { family: "neutral", icon: Ban, labelKey: "cg3In.payment.reversed" };
export const INSTALLMENT_CONTRACT_WORDS: Record<ContractStatusKey, string> = { awaiting_deposit: "Waiting for down payment", current: "Current", late: "Late", defaulted: "Defaulted", paid: "Paid off", written_off: "Written off", cancelled: "Cancelled" };

/** The server's line state onto K2's seven (`superseded` keeps its own flag on the line). */
export function lineStateOf(state: LineStateKey): ScheduleLineState {
  return state === "superseded" ? "waived" : (state in SCHEDULE_LINE_STATES ? state : "upcoming") as ScheduleLineState;
}

export const PAYMENT_KIND_WORDS: Record<string, string> = { payment: "Payment", down_payment: "Down payment", payoff: "Early payoff", recovery: "Recovered after write-off", deposit: "Security deposit", deposit_refund: "Deposit returned" };
export const CHANNEL_WORDS: Record<string, string> = { backoffice: "Back office", till: "Till", portal: "Portal", android: "Android", link: "Payment link" };
export const METHOD_WORDS: Record<string, string> = { cash: "Cash", card: "Card", bank: "Bank transfer", bkash: "bKash", nagad: "Nagad", manual: "Manual", paymate: "PayMate" };
