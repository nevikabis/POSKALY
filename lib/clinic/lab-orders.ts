import { and, asc, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { categories, clinicalEncounters, customers, doctorProfiles, employees, labOrderItems, labOrders, products, saleLines, type LabItemStatus, type LabOrderStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "@/lib/access/scope";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertAppointmentBranch, assertId, employeeOfUser, staffIdOrNull } from "@/lib/appointments/appointment-actor";
import { findUploadedFile, fileKindOf } from "@/lib/port-shims/uploads";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { ticketPhoneOf } from "@/lib/queue/queue-tickets";
import { assertClinicOnPlan, CLINIC_KEYS, mayClinic, requireClinicKey, staffNames, type ClinicActor } from "./clinic-access";

/**
 * BT T3 Clinic (D-756): lab orders (db/schema/clinical-records.ts).
 *
 * - Ordered (`clinic.order_tests`) by the doctor from a visit, or at the desk for an outside prescription: lab-test services
 *   of the shop, each at its price then. The ordering doctor is the visit's (or the person ordering, when they are one).
 * - Billed once: `labCart` answers the unbilled tests for the till; the sale names the order (`labOrderId`) and, in its own
 *   transaction, `billLabItemsOfSale` writes `sale_id` on the items it charged (an item is never charged twice: the write
 *   takes only an item still unbilled). A test not billed may be cancelled; a billed one comes back only as a refund.
 * - The lab (`clinic.lab_results`): collected, resulted (text, or a stored PDF, or both; again until released), released.
 *   A test with a fee is released only once billed (409). The release texts the patient once (after commit, never raised).
 * - Who sees what: the lab and the clinicians (`clinic.view_records`) read results; the desk sees the tests and the bill only.
 *
 * CLN-B (D-942), from the clinic QA:
 * - One bill per patient: `labCartOfPatient` answers every unbilled test of a patient (or of one visit), each line naming its
 *   order; the sale names every order (`labOrderIds`) and `billLabItemsOfSale` bills each test once across them, writing the
 *   sale line that charged it. "Bill the visit" puts the consultation and the visit's tests in that one cart.
 * - A return that takes back a line that charged a test marks the test refunded (`refundLabItemsOfReturn`, the return's
 *   transaction): the lab neither results nor releases it (409 `refunded`). A voided sale gives its tests back to "To bill"
 *   (`unbillLabItemsOfVoid`). The doctors' settlement keeps reading refunds off the sale lines.
 * - The release says whether a text really went: `notifiedAt` is written only when one was queued (`texted`, `textNote`).
 * - The tests to order: the shop's services, those filed under a lab category first (`labTestChoices`).
 */

export interface LabItemView {
  id: string;
  productId: string;
  name: string;
  price: number;
  status: LabItemStatus;
  billed: boolean;
  saleId: string | null;
  collectedAt: Date | null;
  /** Null for someone who may not read results. */
  resultText: string | null;
  resultFileId: string | null;
  resultedAt: Date | null;
  resultedBy: string | null;
  releasedAt: Date | null;
  notifiedAt: Date | null;
  /** CLN-B (D-942): a return took the charge back; the lab neither results nor releases it. */
  refunded: boolean;
  refundedAt: Date | null;
}

export interface LabOrderView {
  id: string;
  customerId: string;
  customerName: string;
  locationId: string;
  encounterId: string | null;
  orderedByEmployeeId: string | null;
  orderedByName: string | null;
  status: LabOrderStatus;
  note: string | null;
  createdAt: Date;
  tests: LabItemView[];
  /** What the unbilled tests come to. */
  unbilled: number;
}

export interface LabCart {
  /** The first order of the cart (the till's sale names every one of `labOrderIds`). */
  labOrderId: string;
  /** CLN-B (D-942): every order the cart's tests come from. */
  labOrderIds: string[];
  customerId: string;
  locationId: string;
  lines: Array<{ labOrderId: string; labOrderItemId: string; productId: string; name: string; qty: 1; unitPrice: number }>;
}

type OrderRow = typeof labOrders.$inferSelect;
type ItemRow = typeof labOrderItems.$inferSelect;

const MAX_TESTS = 40;
const round = (value: number) => Math.round(value * 10000) / 10000;

const READERS = [CLINIC_KEYS.orderTests, CLINIC_KEYS.labResults, CLINIC_KEYS.viewRecords] as const;

async function viewsOf(actor: ClinicActor, orders: readonly OrderRow[], executor: Executor = getDb()): Promise<LabOrderView[]> {
  if (orders.length === 0) return [];
  const ids = orders.map((order) => order._id);
  const [items, people, doctors, displayNames] = await Promise.all([
    executor.select().from(labOrderItems).where(inArray(labOrderItems.orderId, ids)).orderBy(asc(labOrderItems.position)),
    executor.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, [...new Set(orders.map((order) => order.customerId))])),
    executor.select({ id: employees._id, name: employees.name }).from(employees).where(inArray(employees._id, [...new Set(orders.flatMap((order) => (order.orderedByEmployeeId ? [order.orderedByEmployeeId] : [])))].concat(["-"]))),
    executor.select({ id: doctorProfiles.employeeId, name: doctorProfiles.displayName }).from(doctorProfiles).where(inArray(doctorProfiles.employeeId, [...new Set(orders.flatMap((order) => (order.orderedByEmployeeId ? [order.orderedByEmployeeId] : [])))].concat(["-"]))),
  ]);
  const names = await staffNames(items.map((item) => item.resultedBy));
  const readsResults = mayClinic(actor, CLINIC_KEYS.labResults) || mayClinic(actor, CLINIC_KEYS.viewRecords);
  const customerName = new Map(people.map((row) => [row.id, row.name]));
  const doctorName = new Map(doctors.map((row) => [row.id, row.name]));
  for (const row of displayNames) if (row.name) doctorName.set(row.id, row.name);
  return orders.map((order) => {
    const mine = items.filter((item) => item.orderId === order._id);
    return {
      id: order._id,
      customerId: order.customerId,
      customerName: customerName.get(order.customerId) ?? "",
      locationId: order.locationId,
      encounterId: order.encounterId ?? null,
      orderedByEmployeeId: order.orderedByEmployeeId ?? null,
      orderedByName: order.orderedByEmployeeId ? (doctorName.get(order.orderedByEmployeeId) ?? null) : null,
      status: order.status,
      note: order.note ?? null,
      createdAt: order.createdAt,
      unbilled: round(mine.filter((item) => item.status !== "cancelled" && item.saleId === null).reduce((sum, item) => sum + item.price, 0)),
      tests: mine.map((item) => ({
        id: item._id,
        productId: item.productId,
        name: item.name,
        price: item.price,
        status: item.status,
        billed: item.saleId !== null,
        saleId: item.saleId ?? null,
        collectedAt: item.collectedAt ?? null,
        resultText: readsResults ? (item.resultText ?? null) : null,
        resultFileId: readsResults ? (item.resultFileId ?? null) : null,
        resultedAt: item.resultedAt ?? null,
        resultedBy: item.resultedBy ? (names.get(item.resultedBy) ?? null) : null,
        releasedAt: item.releasedAt ?? null,
        notifiedAt: item.notifiedAt ?? null,
        refunded: item.refundedAt !== null && item.refundedAt !== undefined,
        refundedAt: item.refundedAt ?? null,
      })),
    };
  });
}

async function orderRow(actor: ClinicActor, id: string, executor: Executor = getDb()): Promise<OrderRow> {
  const [row] = await executor.select().from(labOrders).where(eq(labOrders._id, assertId(id, "id"))).limit(1);
  if (!row) throw new NotFoundError("Lab order");
  assertAppointmentBranch(actor, row.locationId);
  return row;
}

async function itemRow(actor: ClinicActor, id: string): Promise<{ item: ItemRow; order: OrderRow }> {
  const [item] = await getDb().select().from(labOrderItems).where(eq(labOrderItems._id, assertId(id, "id"))).limit(1);
  if (!item) throw new NotFoundError("Lab test");
  return { item, order: await orderRow(actor, item.orderId) };
}

/** One order (`clinic.order_tests`, `clinic.lab_results` or `clinic.view_records`). */
export async function getLabOrder(actor: ClinicActor, id: string): Promise<LabOrderView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, READERS, "You cannot see lab orders");
  return (await viewsOf(actor, [await orderRow(actor, id)]))[0]!;
}

export interface LabOrderQuery {
  customerId?: string | null;
  encounterId?: string | null;
  locationId?: string | null;
  /** `open`: the lab's work list; `unbilled`: what the desk has still to charge. */
  state?: "open" | "unbilled" | "all";
  limit?: number;
}

/** Orders, newest first: by patient, by visit, the lab's open work or the desk's unbilled. */
export async function listLabOrders(actor: ClinicActor, query: LabOrderQuery = {}): Promise<LabOrderView[]> {
  await assertClinicOnPlan();
  requireClinicKey(actor, READERS, "You cannot see lab orders");
  const where: SQL[] = [];
  if (query.customerId) where.push(eq(labOrders.customerId, assertId(query.customerId, "customerId")));
  if (query.encounterId) where.push(eq(labOrders.encounterId, assertId(query.encounterId, "encounterId")));
  if (query.locationId) {
    const locationId = assertId(query.locationId, "locationId");
    assertAppointmentBranch(actor, locationId);
    where.push(eq(labOrders.locationId, locationId));
  } else if (actor.scope.locationIds) where.push(inArray(labOrders.locationId, [...actor.scope.locationIds, "-"]));
  if (query.state === "open") where.push(eq(labOrders.status, "open"));
  if (query.state === "unbilled") {
    where.push(ne(labOrders.status, "cancelled"));
    where.push(sql`exists (select 1 from ${labOrderItems} where ${labOrderItems.orderId} = ${labOrders._id} and ${labOrderItems.saleId} is null and ${labOrderItems.status} <> 'cancelled' and ${labOrderItems.price} > 0)`);
  }
  const rows = await getDb()
    .select()
    .from(labOrders)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(labOrders.createdAt))
    .limit(Math.min(200, Math.max(1, query.limit ?? 50)));
  return viewsOf(actor, rows);
}

export interface LabOrderInput {
  /** From a visit: its patient, branch and doctor. */
  encounterId?: string | null;
  /** At the desk (an outside prescription): the patient and the branch. */
  customerId?: string | null;
  locationId?: string | null;
  /** The doctor who asked (a desk order may name one); a visit's doctor otherwise. */
  orderedByEmployeeId?: string | null;
  tests: string[];
  note?: string | null;
}

/** Orders tests (`clinic.order_tests`): each a lab-test service at its price now. */
export async function createLabOrder(actor: ClinicActor, input: LabOrderInput): Promise<LabOrderView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.orderTests, "You cannot order lab tests");
  const problems: Record<string, string[]> = {};
  let customerId: string;
  let locationId: string;
  let encounterId: string | null = null;
  let orderedByEmployeeId: string | null = null;
  if (input.encounterId) {
    encounterId = assertId(input.encounterId, "encounterId");
    const [visit] = await getDb().select().from(clinicalEncounters).where(eq(clinicalEncounters._id, encounterId)).limit(1);
    if (!visit) throw new NotFoundError("Visit record");
    assertAppointmentBranch(actor, visit.locationId);
    if (visit.status === "void") throw new ConflictError("This record was voided", { status: visit.status });
    customerId = visit.customerId;
    locationId = visit.locationId;
    orderedByEmployeeId = visit.doctorEmployeeId ?? null;
  } else {
    if (!input.customerId) problems.customerId = ["Choose a patient"];
    if (!input.locationId) problems.locationId = ["Choose the branch"];
    if (Object.keys(problems).length > 0) throw new ValidationError(problems);
    customerId = assertId(input.customerId, "customerId");
    locationId = assertId(input.locationId, "locationId");
    assertAppointmentBranch(actor, locationId);
    const [customer] = await getDb().select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new ValidationError({ customerId: ["Choose a patient"] });
  }
  if (input.orderedByEmployeeId) {
    orderedByEmployeeId = assertId(input.orderedByEmployeeId, "orderedByEmployeeId");
    const [doctor] = await getDb().select({ id: employees._id }).from(employees).where(eq(employees._id, orderedByEmployeeId)).limit(1);
    if (!doctor) problems.orderedByEmployeeId = ["Choose a doctor"];
  } else if (!orderedByEmployeeId) {
    const me = await employeeOfUser(actor.userId);
    if (me && (await getDb().select({ id: doctorProfiles._id }).from(doctorProfiles).where(and(eq(doctorProfiles.employeeId, me), eq(doctorProfiles.isActive, true))).limit(1)).length > 0) orderedByEmployeeId = me;
  }
  const tests = (input.tests ?? []).map((id) => String(id ?? "").toLowerCase());
  if (tests.length === 0) problems.tests = ["Choose at least one test"];
  else if (tests.length > MAX_TESTS) problems.tests = [`At most ${MAX_TESTS} tests`];
  else if (new Set(tests).size !== tests.length) problems.tests = ["A test is chosen twice"];
  const note = typeof input.note === "string" && input.note.trim() ? input.note.trim() : null;
  if (note && note.length > 500) problems.note = ["At most 500 characters"];
  const found = tests.length ? await getDb().select({ id: products._id, name: products.name, price: products.price, kind: products.kind, status: products.status }).from(products).where(inArray(products._id, tests.map((id, index) => (/^[0-9a-f]{24}$/.test(id) ? id : `-${index}`)))) : [];
  const byId = new Map(found.map((row) => [row.id, row]));
  tests.forEach((id, index) => {
    const product = byId.get(id);
    if (!product || product.kind !== "service" || product.status === "archived") problems[`tests.${index}`] = ["Choose one of your tests (a service)"];
  });
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const createdBy = await staffIdOrNull(actor.userId);
  const id = await withTransaction("clinic.lab.order", async (tx) => {
    const [order] = await tx.insert(labOrders).values({ customerId, locationId, encounterId, orderedByEmployeeId, note, createdBy }).returning({ id: labOrders._id });
    await tx.insert(labOrderItems).values(tests.map((testId, position) => ({ orderId: order!.id, position, productId: testId, name: byId.get(testId)!.name.slice(0, 300), price: byId.get(testId)!.price })));
    return order!.id;
  });
  return (await viewsOf(actor, [await orderRow(actor, id)]))[0]!;
}

/** Pure: an order's status from its tests: cancelled when all are, completed when each is released, cancelled or refunded (CLN-B). */
export function orderStatusOf(items: ReadonlyArray<{ status: LabItemStatus; refundedAt: Date | null }>): LabOrderStatus {
  if (items.every((item) => item.status === "cancelled")) return "cancelled";
  return items.every((item) => item.status === "released" || item.status === "cancelled" || item.refundedAt !== null) ? "completed" : "open";
}

/** The order is done when every test is released, cancelled or refunded, cancelled when all are cancelled. */
async function settleOrderStatus(tx: Tx, orderId: string): Promise<void> {
  const items = await tx.select({ status: labOrderItems.status, refundedAt: labOrderItems.refundedAt }).from(labOrderItems).where(eq(labOrderItems.orderId, orderId));
  const status = orderStatusOf(items);
  await tx.update(labOrders).set({ status }).where(and(eq(labOrders._id, orderId), ne(labOrders.status, status)));
}

async function moveItem(actor: ClinicActor, id: string, allowed: readonly LabItemStatus[], set: (item: ItemRow) => Partial<typeof labOrderItems.$inferInsert>, words: string, refusesRefunded = true): Promise<LabOrderView> {
  const { item, order } = await itemRow(actor, id);
  await withTransaction("clinic.lab.item", async (tx) => {
    const [row] = await tx.select().from(labOrderItems).where(eq(labOrderItems._id, item._id)).for("update").limit(1);
    if (!row || !allowed.includes(row.status)) throw new ConflictError(`${words}: the test is ${row?.status ?? "gone"}`, { status: row?.status ?? null });
    // CLN-B (D-942): a refunded test is not worked any more (its charge was taken back).
    if (row.refundedAt && refusesRefunded) throw new ConflictError(`${words}: ${row.name} was refunded`, { itemId: row._id, reason: "refunded" });
    await tx.update(labOrderItems).set({ ...set(row), updatedAt: new Date() }).where(eq(labOrderItems._id, row._id));
    await settleOrderStatus(tx, order._id);
  });
  return (await viewsOf(actor, [await orderRow(actor, order._id)]))[0]!;
}

/** The sample was taken (`clinic.lab_results`). */
export async function collectLabItem(actor: ClinicActor, id: string, options: { now?: Date } = {}): Promise<LabOrderView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.labResults, "You cannot work the lab");
  const now = options.now ?? new Date();
  return moveItem(actor, id, ["ordered"], () => ({ status: "collected", collectedAt: now, collectedBy: actor.userId }), "It cannot be marked collected");
}

/** The result: text, a stored PDF, or both; again until released (`clinic.lab_results`). */
export async function resultLabItem(actor: ClinicActor, id: string, input: { resultText?: string | null; resultFileId?: string | null }, options: { now?: Date } = {}): Promise<LabOrderView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.labResults, "You cannot enter lab results");
  const now = options.now ?? new Date();
  const problems: Record<string, string[]> = {};
  const resultText = typeof input.resultText === "string" && input.resultText.trim() ? input.resultText.trim() : null;
  if (resultText && resultText.length > 4000) problems.resultText = ["At most 4000 characters"];
  let resultFileId: string | null = null;
  if (input.resultFileId) {
    const file = await findUploadedFile(String(input.resultFileId));
    if (!file || file.status !== "stored" || fileKindOf(file.contentType) !== "document") problems.resultFileId = ["Upload the report as a PDF first"];
    else resultFileId = file._id;
  }
  if (!resultText && !resultFileId && !problems.resultFileId) problems.resultText = ["Write the result or attach the report"];
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return moveItem(actor, id, ["ordered", "collected", "resulted"], (row) => ({ status: "resulted", resultText, resultFileId, resultedAt: now, resultedBy: actor.userId, collectedAt: row.collectedAt ?? now, collectedBy: row.collectedBy ?? actor.userId }), "It cannot take a result");
}

/** A test not yet billed (`clinic.order_tests`). */
export async function cancelLabItem(actor: ClinicActor, id: string, options: { now?: Date } = {}): Promise<LabOrderView> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.orderTests, "You cannot cancel lab tests");
  const now = options.now ?? new Date();
  const { item } = await itemRow(actor, id);
  if (item.saleId) throw new ConflictError("This test is billed: refund it from the sale instead", { saleId: item.saleId });
  return moveItem(actor, id, ["ordered", "collected"], (row) => {
    if (row.saleId) throw new ConflictError("This test is billed: refund it from the sale instead", { saleId: row.saleId });
    return { status: "cancelled", cancelledAt: now };
  }, "It cannot be cancelled", false);
}

export const labReadyText = (input: { tests: readonly string[]; store: string }): string => {
  const names = input.tests.length > 3 ? `${input.tests.slice(0, 3).join(", ")} and ${input.tests.length - 3} more` : input.tests.join(", ");
  return `Your test report${input.tests.length > 1 ? "s" : ""} (${names}) ${input.tests.length > 1 ? "are" : "is"} ready at ${input.store}.`;
};

/** CLN-B (D-942): what became of the patient's text on a release: `sent` or `queued` texts went (the tests are marked notified). */
export type LabTextNote = "sent" | "queued" | "sms_off" | "no_phone" | "failed" | "none";

export type LabReleaseResult = LabOrderView & {
  /** CLN-B (D-942): true only when a text to the patient was really queued (and `notifiedAt` written). */
  texted: boolean;
  textNote: LabTextNote;
};

/**
 * Releases the resulted tests of an order, or those named (`clinic.lab_results`): a test with a fee only once billed (409), a
 * refunded one never (409 `refunded`). The patient is texted once for what this release made ready; the answer says whether
 * the text went (CLN-B, D-942: with SMS off nothing is queued and nothing is marked notified).
 */
export async function releaseLabItems(actor: ClinicActor, orderId: string, input: { itemIds?: string[] } = {}, options: { now?: Date } = {}): Promise<LabReleaseResult> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.labResults, "You cannot release lab results");
  const now = options.now ?? new Date();
  const order = await orderRow(actor, orderId);
  const named = input.itemIds?.map((id) => assertId(id, "itemIds")) ?? null;
  const released = await withTransaction("clinic.lab.release", async (tx) => {
    const items = await tx.select().from(labOrderItems).where(eq(labOrderItems.orderId, order._id)).orderBy(asc(labOrderItems.position)).for("update");
    const chosen = items.filter((item) => (named ? named.includes(item._id) : item.status === "resulted" && !item.refundedAt));
    if (named && chosen.length !== named.length) throw new ValidationError({ itemIds: ["Not tests of this order"] });
    if (chosen.length === 0) throw new ConflictError("No result is ready to release");
    for (const item of chosen) {
      if (item.refundedAt) throw new ConflictError(`${item.name} was refunded: it is not released`, { itemId: item._id, reason: "refunded" });
      if (item.status !== "resulted") throw new ConflictError(`${item.name} is ${item.status}: only a test with its result is released`, { itemId: item._id, status: item.status });
      if (item.price > 0 && !item.saleId) throw new ConflictError(`${item.name} is not paid yet: bill it at the till first`, { itemId: item._id, reason: "not_billed" });
    }
    await tx.update(labOrderItems).set({ status: "released", releasedAt: now, releasedBy: actor.userId, updatedAt: now }).where(inArray(labOrderItems._id, chosen.map((item) => item._id)));
    await settleOrderStatus(tx, order._id);
    return chosen;
  });
  const textNote = await textLabReady(order, released, now);
  const view = (await viewsOf(actor, [await orderRow(actor, order._id)]))[0]!;
  return { ...view, texted: textNote === "sent" || textNote === "queued", textNote };
}

/** Pure (CLN-B, D-942): what a send's outcome means for the patient: a row queued (sent, retrying, or one queued before) is a text that went. */
export function labTextNoteOf(outcome: { status: "sent" | "retrying" | "failed" | "duplicate" }): LabTextNote {
  if (outcome.status === "sent" || outcome.status === "duplicate") return "sent";
  if (outcome.status === "retrying") return "queued";
  return "failed";
}

/**
 * After commit: "Your test report (CBC) is ready at …" to the patient's phone. CLN-B (D-942): the tests are marked notified
 * only when the text was really queued (SMS on and verified, a phone, the send not refused); answers what happened. Never raised.
 */
async function textLabReady(order: OrderRow, items: readonly ItemRow[], now: Date): Promise<LabTextNote> {
  try {
    const [customer] = await getDb().select({ phone: customers.phone }).from(customers).where(eq(customers._id, order.customerId)).limit(1);
    const settings = await getSettingsLean();
    const phone = await ticketPhoneOf(customer?.phone ?? null, { lenient: true });
    if (!phone) return "no_phone";
    const { isSmsReady } = await import("@/lib/sms/sms-verification");
    if (!isSmsReady(settings as Parameters<typeof isSmsReady>[0])) return "sms_off";
    const store = String(settings.general?.storeName || "").trim() || "the clinic";
    const { sendSms } = await import("@/lib/sms/sms");
    const outcome = await sendSms({ to: phone, body: labReadyText({ tests: items.map((item) => item.name), store }), category: "lab-released", dedupeKey: `lab-released:${items.map((item) => item._id).sort().join(",")}`, maxAttempts: 2, settings });
    const note = labTextNoteOf(outcome);
    if (note === "sent" || note === "queued") await getDb().update(labOrderItems).set({ notifiedAt: now }).where(and(inArray(labOrderItems._id, items.map((item) => item._id)), isNull(labOrderItems.notifiedAt)));
    return note;
  } catch (error) {
    console.warn("A lab text could not be sent:", error instanceof Error ? error.message : error);
    return "failed";
  }
}

const cartOf = (orders: readonly OrderRow[], items: readonly ItemRow[]): LabCart => {
  const used = orders.filter((order) => items.some((item) => item.orderId === order._id));
  const first = used[0]!;
  return {
    labOrderId: first._id,
    labOrderIds: used.map((order) => order._id),
    customerId: first.customerId,
    locationId: first.locationId,
    lines: items.map((item) => ({ labOrderId: item.orderId, labOrderItemId: item._id, productId: item.productId, name: item.name, qty: 1 as const, unitPrice: item.price })),
  };
};

const unbilledOf = (orderIds: readonly string[]) =>
  getDb()
    .select()
    .from(labOrderItems)
    .where(and(inArray(labOrderItems.orderId, [...orderIds, "-"]), isNull(labOrderItems.saleId), ne(labOrderItems.status, "cancelled")))
    .orderBy(asc(labOrderItems.position));

/** The unbilled tests of an order as the till's cart (`clinic.order_tests`); 409 when nothing is left to bill. */
export async function labCart(actor: ClinicActor, orderId: string): Promise<LabCart> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.orderTests, "You cannot bill lab tests");
  const order = await orderRow(actor, orderId);
  const items = await unbilledOf([order._id]);
  if (items.length === 0) throw new ConflictError("Every test of this order is billed or cancelled");
  return cartOf([order], items);
}

/**
 * CLN-B (D-942): every unbilled test of a patient at a branch as one till cart (`clinic.order_tests`): Lab → To bill's one bill
 * per patient, or (`encounterId`) the tests of one visit for "Bill the visit". Oldest order first; each line names its order.
 * 409 when nothing is left to bill.
 */
export async function labCartOfPatient(actor: ClinicActor, input: { customerId: string; locationId?: string | null; encounterId?: string | null }): Promise<LabCart> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.orderTests, "You cannot bill lab tests");
  const where: SQL[] = [eq(labOrders.customerId, assertId(input.customerId, "customerId")), ne(labOrders.status, "cancelled")];
  if (input.encounterId) where.push(eq(labOrders.encounterId, assertId(input.encounterId, "encounterId")));
  if (input.locationId) {
    const locationId = assertId(input.locationId, "locationId");
    assertAppointmentBranch(actor, locationId);
    where.push(eq(labOrders.locationId, locationId));
  } else if (actor.scope.locationIds) where.push(inArray(labOrders.locationId, [...actor.scope.locationIds, "-"]));
  const orders = await getDb().select().from(labOrders).where(and(...where)).orderBy(asc(labOrders.createdAt), asc(labOrders._id)).limit(100);
  // One till sells at one branch: the first order's branch decides, the others' tests wait for their own bill.
  const branch = orders[0]?.locationId;
  const here = orders.filter((order) => order.locationId === branch);
  const rank = new Map(here.map((order, index) => [order._id, index]));
  const items = (await unbilledOf(here.map((order) => order._id))).sort((a, b) => rank.get(a.orderId)! - rank.get(b.orderId)! || a.position - b.position);
  if (items.length === 0) throw new ConflictError("Every test of this patient is billed or cancelled");
  return cartOf(here, items);
}

/** What a sale bills: the orders it names, and (CLN-B, D-942) the exact tests its cart carried. */
export interface LabBilling {
  orderIds?: readonly string[];
  itemIds?: readonly string[];
}

/**
 * In the sale's transaction: the unbilled tests the sale charged take its id and the line that charged them (a line of the
 * same product, one test per unit). Named tests (`itemIds`, the till's cart) come first and must still be unbilled: one
 * billed by another sale, or cancelled, refuses this one (409), so no test is charged twice. Then the named orders' other
 * unbilled tests, by product, from what the sale has left. Only an item still unbilled is written, so a second sale charges
 * nothing again. An order of another customer (when the sale names one) bills nothing. Answers how many were billed.
 */
export async function billLabItemsOfSale(tx: Tx, what: string | LabBilling, saleId: string, customerId: string | null, now: Date = new Date()): Promise<number> {
  const billing: LabBilling = typeof what === "string" ? { orderIds: [what] } : what;
  const itemIds = [...new Set((billing.itemIds ?? []).map((id) => id.toLowerCase()))];
  const lines = await tx.select({ id: saleLines._id, productId: saleLines.productId, qty: saleLines.qty }).from(saleLines).where(eq(saleLines.saleId, saleId)).orderBy(asc(saleLines.position));
  // Each unit of a line can pay one test: the line ids, one per unit, by product.
  const units = new Map<string, string[]>();
  for (const line of lines) if (line.productId) units.set(line.productId, [...(units.get(line.productId) ?? []), ...Array.from({ length: Math.max(0, Math.floor(Number(line.qty))) }, () => line.id)]);
  const take: Array<{ id: string; lineId: string }> = [];
  const named = itemIds.length ? await tx.select().from(labOrderItems).where(inArray(labOrderItems._id, itemIds)).for("update") : [];
  const orderIds = [...new Set([...(billing.orderIds ?? []).map((id) => id.toLowerCase()), ...named.map((item) => item.orderId)])];
  const orders = new Map((orderIds.length ? await tx.select().from(labOrders).where(inArray(labOrders._id, orderIds)) : []).map((order) => [order._id, order]));
  const mine = (orderId: string) => {
    const order = orders.get(orderId);
    return Boolean(order && order.status !== "cancelled" && (!customerId || order.customerId === customerId));
  };
  for (const id of itemIds) {
    const item = named.find((row) => row._id === id);
    if (!item || !mine(item.orderId)) continue;
    if (item.status === "cancelled") throw new ConflictError(`${item.name} was cancelled: take it off the sale`, { itemId: item._id, reason: "cancelled" });
    if (item.saleId) throw new ConflictError(`${item.name} is already billed: take it off the sale`, { itemId: item._id, saleId: item.saleId, reason: "billed" });
    const lineId = units.get(item.productId)?.shift();
    if (lineId) take.push({ id: item._id, lineId });
  }
  const rest = orderIds.filter(mine);
  if (rest.length > 0) {
    const items = await tx
      .select()
      .from(labOrderItems)
      .where(and(inArray(labOrderItems.orderId, rest), isNull(labOrderItems.saleId), ne(labOrderItems.status, "cancelled")))
      .orderBy(asc(labOrderItems.createdAt), asc(labOrderItems.orderId), asc(labOrderItems.position))
      .for("update");
    for (const item of items) {
      if (take.some((row) => row.id === item._id)) continue;
      const lineId = units.get(item.productId)?.shift();
      if (lineId) take.push({ id: item._id, lineId });
    }
  }
  let written = 0;
  for (const row of take) {
    const done = await tx.update(labOrderItems).set({ saleId, billedAt: now, saleLineId: row.lineId, updatedAt: now }).where(and(eq(labOrderItems._id, row.id), isNull(labOrderItems.saleId))).returning({ id: labOrderItems._id });
    written += done.length;
  }
  return written;
}

/**
 * CLN-B (D-942), in the return's transaction: each returned unit of a line that charged a test refunds one of its tests (the
 * line's own first, then, for a test billed before lines were written, one of the same product on that sale); not yet
 * released ones first. A refunded test is neither resulted nor released. Answers how many were refunded.
 */
export async function refundLabItemsOfReturn(tx: Tx, saleReturn: { _id: string; saleId: string; lines: ReadonlyArray<{ saleLineId: string; productId: string; qty: number }> }, now: Date = new Date()): Promise<number> {
  const items = await tx
    .select()
    .from(labOrderItems)
    .where(and(eq(labOrderItems.saleId, saleReturn.saleId), isNull(labOrderItems.refundedAt)))
    .orderBy(asc(labOrderItems.createdAt), asc(labOrderItems.position))
    .for("update");
  if (items.length === 0) return 0;
  const order = (rows: ItemRow[]) => [...rows].sort((a, b) => Number(a.status === "released") - Number(b.status === "released"));
  const refunded: ItemRow[] = [];
  for (const line of saleReturn.lines) {
    let left = Math.floor(Number(line.qty));
    const open = (row: ItemRow) => !refunded.includes(row);
    const candidates = [...order(items.filter((row) => open(row) && row.saleLineId === line.saleLineId)), ...order(items.filter((row) => open(row) && row.saleLineId === null && Boolean(line.productId) && row.productId === line.productId))];
    for (const row of candidates) {
      if (left <= 0) break;
      refunded.push(row);
      left -= 1;
    }
  }
  if (refunded.length === 0) return 0;
  await tx.update(labOrderItems).set({ refundedAt: now, refundId: saleReturn._id, updatedAt: now }).where(and(inArray(labOrderItems._id, refunded.map((row) => row._id)), isNull(labOrderItems.refundedAt)));
  for (const orderId of new Set(refunded.map((row) => row.orderId))) await settleOrderStatus(tx, orderId);
  return refunded.length;
}

/**
 * CLN-B (D-942), in the void's transaction: a voided sale charged nothing, so its tests go back to "To bill" (unbilled, not
 * refunded). Answers how many.
 */
export async function unbillLabItemsOfVoid(tx: Tx, saleId: string, now: Date = new Date()): Promise<number> {
  const rows = await tx
    .update(labOrderItems)
    .set({ saleId: null, billedAt: null, saleLineId: null, refundedAt: null, refundId: null, updatedAt: now })
    .where(eq(labOrderItems.saleId, saleId))
    .returning({ id: labOrderItems._id, orderId: labOrderItems.orderId });
  for (const orderId of new Set(rows.map((row) => row.orderId))) await settleOrderStatus(tx, orderId);
  return rows.length;
}

/** A lab category's name: "Lab test", "Lab tests", "Laboratory", "Pathology", "Diagnostics", "Investigations". Pure. */
export const isLabCategoryName = (name: string | null | undefined): boolean => /\blab\b|\blabs\b|laborator|patholog|diagnos|investigation|radiolog|imaging/i.test(String(name ?? ""));

export interface LabTestChoice {
  id: string;
  name: string;
  price: number;
  /** Filed under a lab category (or one below it): offered first. */
  lab: boolean;
}

/**
 * CLN-B (D-942): what "Order tests" offers (`clinic.order_tests`): the shop's active services, those filed under a lab category
 * (or a category below one) first, then the others (still findable), each by name. At most 300.
 */
export async function labTestChoices(actor: ClinicActor): Promise<LabTestChoice[]> {
  await assertClinicOnPlan();
  requireClinicKey(actor, CLINIC_KEYS.orderTests, "You cannot order lab tests");
  const rows = await getDb()
    .select({ id: products._id, name: products.name, price: products.price, categoryId: products.categoryId })
    .from(products)
    .where(and(eq(products.kind, "service"), eq(products.status, "active")))
    .orderBy(asc(products.name))
    .limit(300);
  const tree = await getDb().select({ id: categories._id, name: categories.name, parentId: categories.parentId }).from(categories);
  const byId = new Map(tree.map((row) => [row.id, row]));
  const lab = (categoryId: string | null): boolean => {
    for (let id = categoryId, depth = 0; id && depth < 8; depth += 1) {
      const row = byId.get(id);
      if (!row) return false;
      if (isLabCategoryName(row.name)) return true;
      id = row.parentId ?? null;
    }
    return false;
  };
  const choices = rows.map((row) => ({ id: row.id, name: row.name, price: row.price, lab: lab(row.categoryId ?? null) }));
  return [...choices.filter((row) => row.lab), ...choices.filter((row) => !row.lab)];
}

/** A lab report PDF's file id, for someone who may read results (`clinic.lab_results` or `clinic.view_records`). */
export async function labReportFileId(actor: ClinicActor, itemId: string): Promise<string> {
  await assertClinicOnPlan();
  requireClinicKey(actor, [CLINIC_KEYS.labResults, CLINIC_KEYS.viewRecords], "You cannot read lab results");
  const { item } = await itemRow(actor, itemId);
  if (!item.resultFileId) throw new NotFoundError("Report");
  return item.resultFileId;
}

/** Whether a branch is the person's (used by the timeline to keep another branch's orders out). */
export const labBranchVisible = (actor: ClinicActor, locationId: string) => canAccessLocation(actor.scope, locationId);
