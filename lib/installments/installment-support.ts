import "./installment-accounting";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  installmentContracts,
  installmentEvents,
  installmentScheduleLines,
  installmentSettings,
  type InstallmentContractRow,
  type InstallmentContractStatus,
  type InstallmentEventKind,
  type InstallmentLineRow,
  type InstallmentReminderChannel,
  type InstallmentSettingsRow,
} from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { postEventSafely } from "@/lib/accounting/post-events";
import { postingsQueued, queuePosting } from "@/lib/port-shims/posting-queue";
import { NotFoundError } from "@/lib/api/errors";
import { businessDay } from "@/lib/dates/business-time";
import { emitEvent, type EventType } from "@/lib/port-shims/events";
import { newId } from "@/lib/ids";
import { nextDocumentNumber, normalizeNumberPrefix, type NumberSource } from "@/lib/numbering";
import { balanceOf, contractStatusFrom, daysLateOf, nextDueOf, sumMoney, type LineMoney } from "./installment-rules";
import type { InstallmentActor } from "./installment-gate";

/**
 * CG3 W3-T1: what the installment services share: the shop's clock and currency, the settings row, numbers, the history
 * (`installment_events`), a contract's lock and its summary columns, the postings handed to the accounting job and the
 * events (`installment.due|overdue|paid|payment_reversed`).
 */

export interface InstallmentClock {
  currency: string;
  timezone: string;
  today: string;
  now: Date;
}

export async function installmentClock(now: Date = new Date()): Promise<InstallmentClock> {
  const { currency, timezone } = await accountingContext();
  return { currency, timezone, today: businessDay(now, timezone), now };
}

// ── Settings (IN14) ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface InstallmentSettingsView {
  remindBefore: boolean;
  remindOnDay: boolean;
  remindLate3: boolean;
  remindLate7: boolean;
  channels: InstallmentReminderChannel[];
  defaultAfterDays: number;
  lateFeeHour: number;
  signOnReschedule: boolean;
  contractTerms: string | null;
  tillPlanId: string | null;
  offerAtTill: boolean;
  contractPrefix: string;
  applicationPrefix: string;
  version: number;
}

export const DEFAULT_INSTALLMENT_SETTINGS: InstallmentSettingsView = {
  remindBefore: true,
  remindOnDay: true,
  remindLate3: true,
  remindLate7: true,
  channels: ["sms"],
  defaultAfterDays: 90,
  lateFeeHour: 6,
  signOnReschedule: true,
  contractTerms: null,
  tillPlanId: null,
  offerAtTill: true,
  contractPrefix: "IC-",
  applicationPrefix: "IA-",
  version: 0,
};

export function settingsViewOf(row: InstallmentSettingsRow | undefined | null): InstallmentSettingsView {
  if (!row) return DEFAULT_INSTALLMENT_SETTINGS;
  return {
    remindBefore: row.remindBefore,
    remindOnDay: row.remindOnDay,
    remindLate3: row.remindLate3,
    remindLate7: row.remindLate7,
    channels: [...(row.channels ?? [])],
    defaultAfterDays: row.defaultAfterDays,
    lateFeeHour: row.lateFeeHour,
    signOnReschedule: row.signOnReschedule,
    contractTerms: row.contractTerms ?? null,
    tillPlanId: row.tillPlanId ?? null,
    offerAtTill: row.offerAtTill,
    contractPrefix: row.contractPrefix,
    applicationPrefix: row.applicationPrefix,
    version: row.version,
  };
}

export async function readInstallmentSettings(executor: Executor = getDb()): Promise<InstallmentSettingsView> {
  const [row] = await executor.select().from(installmentSettings).limit(1);
  return settingsViewOf(row);
}

// ── Numbers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const NUMBER_WIDTH = 4;

/** "IC-0042", "IA-0017", "IP-0001": each kind its own counter per prefix, seeded from the stored numbers. */
export async function nextInstallmentNumber(kind: "contract" | "application" | "payment", prefix: string, seedFrom?: NumberSource): Promise<string> {
  const fallback = kind === "contract" ? "IC-" : kind === "application" ? "IA-" : "IP-";
  return nextDocumentNumber({ kind: `installment_${kind}`, prefix: normalizeNumberPrefix(prefix, fallback), width: NUMBER_WIDTH, ...(seedFrom ? { seedFrom } : {}) });
}

// ── History ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface EventInput {
  contractId?: string | null;
  applicationId?: string | null;
  lineId?: string | null;
  kind: InstallmentEventKind;
  amount?: number | null;
  /** A claim made once: a second row with the same key is not written (and `appendEvent` answers null). */
  key?: string | null;
  note?: string | null;
  data?: Record<string, unknown>;
  by?: Pick<InstallmentActor, "userId" | "name"> | null;
  at?: Date;
}

export async function appendEvent(tx: Executor, input: EventInput): Promise<string | null> {
  const id = newId();
  const rows = await tx
    .insert(installmentEvents)
    .values({
      _id: id,
      contractId: input.contractId ?? null,
      applicationId: input.applicationId ?? null,
      lineId: input.lineId ?? null,
      kind: input.kind,
      amount: input.amount ?? null,
      key: input.key ?? null,
      note: input.note ? input.note.slice(0, 1000) : null,
      data: input.data ?? {},
      byUserId: input.by?.userId ?? null,
      byName: input.by?.name ? input.by.name.slice(0, 120) : null,
      at: input.at ?? new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: installmentEvents._id });
  return rows[0]?.id ?? null;
}

// ── Contracts and lines ─────────────────────────────────────────────────────────────────────────────────────────────

export async function lockContract(tx: Tx, id: string): Promise<InstallmentContractRow> {
  const [row] = await tx.select().from(installmentContracts).where(eq(installmentContracts._id, id)).limit(1).for("update");
  if (!row) throw new NotFoundError("Contract");
  return row;
}

export async function contractLines(executor: Executor, contractId: string): Promise<InstallmentLineRow[]> {
  return executor.select().from(installmentScheduleLines).where(eq(installmentScheduleLines.contractId, contractId)).orderBy(asc(installmentScheduleLines.scheduleVersion), asc(installmentScheduleLines.number));
}

export function lineMoneyOf(row: InstallmentLineRow): LineMoney {
  return {
    id: row._id,
    number: row.number,
    dueOn: row.dueOn,
    principal: row.principal,
    fee: row.fee,
    lateFee: row.lateFee,
    paidPrincipal: row.paidPrincipal,
    paidFee: row.paidFee,
    paidLateFee: row.paidLateFee,
    waivedFee: row.waivedFee,
    waivedLateFee: row.waivedLateFee,
    status: row.status,
    lateFeeChargedAt: row.lateFeeChargedAt ?? null,
  };
}

export interface ContractSummary {
  status: InstallmentContractStatus;
  balance: number;
  nextDueOn: string | null;
  daysLate: number;
  /** The status moved this time (the caller writes its history and events). */
  changed: boolean;
  previous: InstallmentContractStatus;
}

/**
 * Re-reads the contract's lines in `tx` and writes its summary columns (balance, next due, days late, status, the closing
 * instants). Every money write ends with it, inside its own transaction.
 */
export async function refreshContract(tx: Tx, contract: InstallmentContractRow, clock: InstallmentClock, defaultAfterDays: number, extra: Partial<typeof installmentContracts.$inferInsert> = {}): Promise<ContractSummary> {
  const lines = (await contractLines(tx, contract._id)).map(lineMoneyOf);
  const balance = balanceOf(lines, clock.currency);
  const status = contractStatusFrom((extra.status as InstallmentContractStatus | undefined) ?? contract.status, lines, { today: clock.today, defaultAfterDays }, clock.currency);
  const daysLate = status === "paid" || status === "written_off" || status === "cancelled" ? 0 : daysLateOf(lines, clock.today, clock.currency);
  const nextDueOn = status === "paid" || status === "written_off" || status === "cancelled" ? null : nextDueOf(lines, clock.currency);
  const changed = status !== contract.status;
  await tx
    .update(installmentContracts)
    .set({
      ...extra,
      status,
      balance,
      daysLate,
      nextDueOn,
      ...(changed && status === "paid" ? { paidAt: clock.now } : {}),
      ...(changed && status === "defaulted" ? { defaultedAt: clock.now } : {}),
      version: contract.version + 1,
      updatedAt: clock.now,
    })
    .where(eq(installmentContracts._id, contract._id));
  return { status, balance, nextDueOn, daysLate, changed, previous: contract.status };
}

export async function liveLineRows(executor: Executor, contractId: string, version: number): Promise<InstallmentLineRow[]> {
  return executor
    .select()
    .from(installmentScheduleLines)
    .where(and(eq(installmentScheduleLines.contractId, contractId), eq(installmentScheduleLines.scheduleVersion, version)))
    .orderBy(asc(installmentScheduleLines.dueOn), asc(installmentScheduleLines.number));
}

export function sum(values: readonly number[], currency: string): number {
  return sumMoney(values, currency);
}

// ── Postings and events ─────────────────────────────────────────────────────────────────────────────────────────────

/** The accounting events of installments (registered in `core/accounting/post-events.ts` by W3-J). */
export const INSTALLMENT_PAYMENT_EVENT = "installment_payment";
export const INSTALLMENT_CHARGE_EVENT = "installment_charge";

export type PostingAsk = { event: typeof INSTALLMENT_PAYMENT_EVENT | typeof INSTALLMENT_CHARGE_EVENT; id: string };

/** Queues the postings in `tx` inside a request; elsewhere the caller runs `postAfterCommit` with the same list. */
export async function queuePostings(tx: Tx, asks: readonly PostingAsk[]): Promise<void> {
  for (const ask of asks) await queuePosting(tx, ask.event, ask.id);
}

export async function postAfterCommit(asks: readonly PostingAsk[]): Promise<void> {
  if (postingsQueued()) return;
  for (const ask of asks) await postEventSafely(ask.event, ask.id);
}

export async function emitInstallmentEvent(tx: Executor, type: "installment.due" | "installment.overdue" | "installment.paid" | "installment.payment_reversed", contract: Pick<InstallmentContractRow, "_id" | "number" | "customerId" | "locationId">, data: Record<string, unknown> = {}): Promise<void> {
  await emitEvent(tx, { channel: "dashboard", type, id: contract._id, data: { number: contract.number, customerId: contract.customerId, locationId: contract.locationId, ...data } });
}
