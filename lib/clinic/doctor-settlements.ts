import { and, desc, eq, gte, inArray, isNotNull, lte, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointmentItems, appointments, doctorProfiles, doctorSettlements, employees, labOrderItems, labOrders, saleLines, saleReturnLines, saleReturns, sales, type SettlementLineJson } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertId, staffIdOrNull } from "@/lib/appointments/appointment-actor";
import { auditAppointment } from "@/lib/appointments/appointment-audit";
import { isMonth, monthBounds } from "@/lib/dates/business-time";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { assertClinicOnPlan, CLINIC_KEYS, requireClinicKey, type ClinicActor } from "./clinic-access";

/**
 * BT T3 Clinic (D-756): a doctor's monthly share and what the clinic keeps (db/schema/clinical-records.ts `doctor_settlements`).
 *
 * - What counts: the doctor's consultations and other services (the sale lines of the appointments the till billed, of a
 *   product the doctor did on that appointment) and the tests they ordered (the sale lines that billed their lab orders),
 *   each at what it sold for: the line net of its discount and its share of the sale's, before tax, per unit the doctor's.
 * - When: billed in the month by the sale's time; a refund in the month by the refund's time, whatever month the sale was
 *   (a refund of a month already closed comes off the next one). A voided sale counts nothing.
 * - The rule: the profile's consultation and lab percents (none: 0). Share = Σ (billed − refunded) × rate, per line, to the
 *   cent; retained = billed − refunds − share. The figures balance by construction and the table's CHECK holds them.
 * - Close (`clinic.settlements`): the month's statement frozen with its lines (one per doctor and month while not void);
 *   paid with a reference; a closing voided (with what it said kept) lets the month be closed again.
 */

export interface StatementLine extends SettlementLineJson {
  soldAt: Date | null;
}

export interface DoctorStatement {
  employeeId: string;
  doctorName: string;
  month: string;
  consultationRate: number;
  labRate: number;
  consultationBilled: number;
  labBilled: number;
  refunds: number;
  share: number;
  retained: number;
  lines: StatementLine[];
  /** The month's closing, when there is one (not void). */
  settlement: SettlementView | null;
}

export interface SettlementView {
  id: string;
  employeeId: string;
  doctorName: string;
  month: string;
  consultationBilled: number;
  labBilled: number;
  refunds: number;
  share: number;
  retained: number;
  status: "closed" | "paid" | "void";
  closedAt: Date;
  paidAt: Date | null;
  paidReference: string | null;
}

const cents = (value: number) => Math.round(value * 100) / 100;

/** The share of each line and the month's totals. Pure: the statement and the closing call it alike. */
export function settle(lines: ReadonlyArray<Omit<SettlementLineJson, "share">>, rates: { consultation: number; lab: number }): { lines: SettlementLineJson[]; consultationBilled: number; labBilled: number; refunds: number; share: number; retained: number } {
  const out = lines.map((line) => ({ ...line, billed: cents(line.billed), refunded: cents(line.refunded), share: cents((line.billed - line.refunded) * ((line.kind === "lab" ? rates.lab : rates.consultation) / 100)) }));
  const sum = (pick: (line: SettlementLineJson) => number) => cents(out.reduce((total, line) => total + pick(line), 0));
  const consultationBilled = sum((line) => (line.kind === "consultation" ? line.billed : 0));
  const labBilled = sum((line) => (line.kind === "lab" ? line.billed : 0));
  const refunds = sum((line) => line.refunded);
  const share = sum((line) => line.share);
  return { lines: out, consultationBilled, labBilled, refunds, share, retained: cents(consultationBilled + labBilled - refunds - share) };
}

interface DoctorLine {
  kind: "consultation" | "lab";
  saleId: string;
  saleNumber: string;
  soldAt: Date;
  saleLineId: string;
  name: string;
  /** The line's net per unit times the doctor's units on it. */
  amount: number;
  /** The doctor's units over the line's. */
  part: number;
}

/** Every sale line counted for the doctor among `saleIds` (or the month's sales), with its amount and the doctor's part. */
async function doctorLines(employeeId: string, where: { from: Date; to: Date } | { saleLineIds: string[] }): Promise<DoctorLine[]> {
  const db = getDb();
  const saleWhere = "from" in where ? and(gte(sales.soldAt, where.from), lte(sales.soldAt, where.to), ne(sales.status, "voided")) : and(inArray(saleLines._id, [...where.saleLineIds, "-"]), ne(sales.status, "voided"));
  // Consultations: the appointment's items of this doctor, by product, on the sale that billed the appointment.
  const consult = await db
    .select({ saleId: sales._id, saleNumber: sales.number, soldAt: sales.soldAt, lineId: saleLines._id, name: saleLines.name, amount: saleLines.amount, saleDiscount: saleLines.saleDiscount, qty: saleLines.qty, units: sql<number>`count(${appointmentItems._id})::int` })
    .from(saleLines)
    .innerJoin(sales, eq(sales._id, saleLines.saleId))
    .innerJoin(appointments, eq(appointments.saleId, sales._id))
    .innerJoin(appointmentItems, and(eq(appointmentItems.appointmentId, appointments._id), eq(appointmentItems.productId, saleLines.productId), eq(appointmentItems.employeeId, employeeId)))
    .where(saleWhere)
    .groupBy(sales._id, sales.number, sales.soldAt, saleLines._id, saleLines.name, saleLines.amount, saleLines.saleDiscount, saleLines.qty);
  // Tests: the items of this doctor's lab orders the sale billed, by product.
  const lab = await db
    .select({ saleId: sales._id, saleNumber: sales.number, soldAt: sales.soldAt, lineId: saleLines._id, name: saleLines.name, amount: saleLines.amount, saleDiscount: saleLines.saleDiscount, qty: saleLines.qty, units: sql<number>`count(${labOrderItems._id})::int` })
    .from(saleLines)
    .innerJoin(sales, eq(sales._id, saleLines.saleId))
    .innerJoin(labOrderItems, and(eq(labOrderItems.saleId, sales._id), eq(labOrderItems.productId, saleLines.productId)))
    .innerJoin(labOrders, and(eq(labOrders._id, labOrderItems.orderId), eq(labOrders.orderedByEmployeeId, employeeId)))
    .where(saleWhere)
    .groupBy(sales._id, sales.number, sales.soldAt, saleLines._id, saleLines.name, saleLines.amount, saleLines.saleDiscount, saleLines.qty);
  const toLine = (kind: DoctorLine["kind"]) => (row: (typeof consult)[number]): DoctorLine => {
    const qty = Number(row.qty) || 1;
    const part = Math.min(1, row.units / qty);
    return { kind, saleId: row.saleId, saleNumber: row.saleNumber, soldAt: row.soldAt, saleLineId: row.lineId, name: row.name, amount: (row.amount - row.saleDiscount) * part, part };
  };
  return [...consult.map(toLine("consultation")), ...lab.map(toLine("lab"))];
}

async function doctorOf(employeeId: string): Promise<{ name: string; consultation: number; lab: number }> {
  const [person] = await getDb()
    .select({ name: employees.name, displayName: doctorProfiles.displayName, consultation: doctorProfiles.consultationSharePct, lab: doctorProfiles.labSharePct })
    .from(employees)
    .leftJoin(doctorProfiles, eq(doctorProfiles.employeeId, employees._id))
    .where(eq(employees._id, employeeId))
    .limit(1);
  if (!person) throw new NotFoundError("Doctor");
  return { name: person.displayName || person.name, consultation: person.consultation ?? 0, lab: person.lab ?? 0 };
}

function viewOf(row: typeof doctorSettlements.$inferSelect, doctorName: string): SettlementView {
  return { id: row._id, employeeId: row.employeeId, doctorName, month: row.month.slice(0, 7), consultationBilled: row.consultationBilled, labBilled: row.labBilled, refunds: row.refunds, share: row.share, retained: row.retained, status: row.status, closedAt: row.closedAt, paidAt: row.paidAt ?? null, paidReference: row.paidReference ?? null };
}

async function liveSettlement(employeeId: string, month: string) {
  const [row] = await getDb().select().from(doctorSettlements).where(and(eq(doctorSettlements.employeeId, employeeId), eq(doctorSettlements.month, `${month}-01`), ne(doctorSettlements.status, "void"))).limit(1);
  return row ?? null;
}

/** The month's statement as it stands now (`clinic.settlements`); with its closing when there is one. */
export async function doctorStatement(actor: ClinicActor, employeeIdInput: string, month: string): Promise<DoctorStatement> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.settlements, "You cannot see doctors' settlements");
  const employeeId = assertId(employeeIdInput, "employeeId");
  if (!isMonth(month)) throw new ValidationError({ month: ["Not a month (YYYY-MM)"] });
  const doctor = await doctorOf(employeeId);
  const zone = await businessTimeZone();
  const range = monthBounds(month, zone);
  const billed = await doctorLines(employeeId, range);
  // Refunds given in the month, of any of the doctor's lines.
  const refundRows = await getDb()
    .select({ saleLineId: saleReturnLines.saleLineId, amount: sql<number>`sum(${saleReturnLines.amount})::float8` })
    .from(saleReturnLines)
    .innerJoin(saleReturns, eq(saleReturns._id, saleReturnLines.returnId))
    .where(and(gte(saleReturns.returnedAt, range.from), lte(saleReturns.returnedAt, range.to)))
    .groupBy(saleReturnLines.saleLineId);
  const refundedLineIds = refundRows.map((row) => row.saleLineId);
  const known = new Map(billed.map((line) => [line.saleLineId, line]));
  const earlier = refundedLineIds.some((id) => !known.has(id)) ? await doctorLines(employeeId, { saleLineIds: refundedLineIds.filter((id) => !known.has(id)) }) : [];
  for (const line of earlier) known.set(line.saleLineId, line);
  const refundOf = new Map(refundRows.map((row) => [row.saleLineId, Number(row.amount)]));
  const raw: Array<Omit<SettlementLineJson, "share"> & { soldAt: Date }> = [];
  for (const line of billed) raw.push({ kind: line.kind, saleId: line.saleId, saleNumber: line.saleNumber, saleLineId: line.saleLineId, name: line.name, billed: line.amount, refunded: (refundOf.get(line.saleLineId) ?? 0) * line.part, soldAt: line.soldAt });
  for (const line of earlier) {
    if (!refundOf.has(line.saleLineId)) continue;
    raw.push({ kind: line.kind, saleId: line.saleId, saleNumber: line.saleNumber, saleLineId: line.saleLineId, name: line.name, billed: 0, refunded: refundOf.get(line.saleLineId)! * line.part, soldAt: line.soldAt });
  }
  raw.sort((a, b) => a.soldAt.getTime() - b.soldAt.getTime() || a.saleLineId.localeCompare(b.saleLineId));
  const result = settle(raw, { consultation: doctor.consultation, lab: doctor.lab });
  const closing = await liveSettlement(employeeId, month);
  return {
    employeeId,
    doctorName: doctor.name,
    month,
    consultationRate: doctor.consultation,
    labRate: doctor.lab,
    consultationBilled: result.consultationBilled,
    labBilled: result.labBilled,
    refunds: result.refunds,
    share: result.share,
    retained: result.retained,
    lines: result.lines.map((line, index) => ({ ...line, soldAt: raw[index]!.soldAt })),
    settlement: closing ? viewOf(closing, doctor.name) : null,
  };
}

/** The doctors with a profile and their month: each one's totals and closing (`clinic.settlements`). */
export async function doctorSettlementsOfMonth(actor: ClinicActor, month: string): Promise<DoctorStatement[]> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.settlements, "You cannot see doctors' settlements");
  if (!isMonth(month)) throw new ValidationError({ month: ["Not a month (YYYY-MM)"] });
  const doctors = await getDb().select({ id: doctorProfiles.employeeId }).from(doctorProfiles).where(isNotNull(doctorProfiles.employeeId));
  const out: DoctorStatement[] = [];
  for (const doctor of doctors) out.push(await doctorStatement(actor, doctor.id, month));
  return out.sort((a, b) => a.doctorName.localeCompare(b.doctorName));
}

/** Closes the doctor's month with its statement as it stands (`clinic.settlements`); 409 when it is closed already. */
export async function closeDoctorMonth(actor: ClinicActor, employeeIdInput: string, month: string): Promise<SettlementView> {
  const statement = await doctorStatement(actor, employeeIdInput, month);
  if (statement.settlement) throw new ConflictError(`${statement.doctorName}'s ${month} is closed already`, { settlementId: statement.settlement.id });
  const closedBy = await staffIdOrNull(actor.userId);
  const row = await withTransaction("clinic.settlement.close", async (tx) => {
    const [made] = await tx
      .insert(doctorSettlements)
      .values({
        employeeId: statement.employeeId,
        month: `${month}-01`,
        consultationBilled: statement.consultationBilled,
        labBilled: statement.labBilled,
        refunds: statement.refunds,
        share: statement.share,
        retained: statement.retained,
        consultationRate: statement.consultationRate,
        labRate: statement.labRate,
        lines: statement.lines.map(({ soldAt: _soldAt, ...line }) => line),
        closedBy,
      })
      .onConflictDoNothing()
      .returning();
    if (!made) throw new ConflictError(`${statement.doctorName}'s ${month} is closed already`);
    await auditAppointment(actor, "CREATE", { area: "staff", id: statement.employeeId, name: statement.doctorName, changes: { summary: `Closed ${statement.doctorName}'s ${month}: share ${statement.share}, retained ${statement.retained}` }, metadata: { doctorSettlement: made._id, month } }, tx);
    return made;
  });
  return viewOf(row, statement.doctorName);
}

async function settlementRow(id: string) {
  const [row] = await getDb().select().from(doctorSettlements).where(eq(doctorSettlements._id, assertId(id, "id"))).limit(1);
  if (!row) throw new NotFoundError("Settlement");
  return row;
}

/** Marks a closed month paid, with the payment's reference (`clinic.settlements`). */
export async function payDoctorSettlement(actor: ClinicActor, id: string, input: { reference?: string | null }, options: { now?: Date } = {}): Promise<SettlementView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.settlements, "You cannot settle doctors");
  const row = await settlementRow(id);
  if (row.status !== "closed") throw new ConflictError(`This settlement is ${row.status}`, { status: row.status });
  const reference = typeof input.reference === "string" && input.reference.trim() ? input.reference.trim() : null;
  if (reference && reference.length > 120) throw new ValidationError({ reference: ["At most 120 characters"] });
  const now = options.now ?? new Date();
  const paidBy = await staffIdOrNull(actor.userId);
  const doctor = await doctorOf(row.employeeId);
  const updated = await withTransaction("clinic.settlement.pay", async (tx) => {
    const [done] = await tx.update(doctorSettlements).set({ status: "paid", paidAt: now, paidBy, paidReference: reference, updatedAt: now }).where(and(eq(doctorSettlements._id, row._id), eq(doctorSettlements.status, "closed"))).returning();
    if (!done) throw new ConflictError("This settlement was changed by someone else. Reload it.");
    await auditAppointment(actor, "STATUS_CHANGE", { area: "staff", id: row.employeeId, name: doctor.name, changes: { before: { status: "closed" }, after: { status: "paid" } }, metadata: { doctorSettlement: row._id, month: row.month.slice(0, 7) } }, tx);
    return done;
  });
  return viewOf(updated, doctor.name);
}

/** Voids a closing not yet paid, so the month may be closed again (`clinic.settlements`). */
export async function voidDoctorSettlement(actor: ClinicActor, id: string, options: { now?: Date } = {}): Promise<SettlementView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.settlements, "You cannot settle doctors");
  const row = await settlementRow(id);
  if (row.status !== "closed") throw new ConflictError(row.status === "paid" ? "This settlement is paid: it stands" : "This settlement was voided already", { status: row.status });
  const now = options.now ?? new Date();
  const voidedBy = await staffIdOrNull(actor.userId);
  const doctor = await doctorOf(row.employeeId);
  const updated = await withTransaction("clinic.settlement.void", async (tx) => {
    const [done] = await tx.update(doctorSettlements).set({ status: "void", voidedAt: now, voidedBy, updatedAt: now }).where(and(eq(doctorSettlements._id, row._id), eq(doctorSettlements.status, "closed"))).returning();
    if (!done) throw new ConflictError("This settlement was changed by someone else. Reload it.");
    await auditAppointment(actor, "STATUS_CHANGE", { area: "staff", id: row.employeeId, name: doctor.name, changes: { before: { status: "closed" }, after: { status: "void" } }, metadata: { doctorSettlement: row._id, month: row.month.slice(0, 7) } }, tx);
    return done;
  });
  return viewOf(updated, doctor.name);
}

/** A doctor's closings, newest first (`clinic.settlements`). */
export async function listDoctorSettlements(actor: ClinicActor, employeeIdInput: string): Promise<SettlementView[]> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.settlements, "You cannot see doctors' settlements");
  const employeeId = assertId(employeeIdInput, "employeeId");
  const doctor = await doctorOf(employeeId);
  const rows = await getDb().select().from(doctorSettlements).where(eq(doctorSettlements.employeeId, employeeId)).orderBy(desc(doctorSettlements.month), desc(doctorSettlements.closedAt));
  return rows.map((row) => viewOf(row, doctor.name));
}
