import { and, asc, desc, eq, gte, ilike, inArray, lte, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, hotelAgentCommissions, hotelAgents, hotelReservations, locations, type HotelAgentKind, type HotelAgentRow, type HotelCommissionBasis } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { clean, failIf, idOrNotFound, isDay, isId, moneyOk, problemsBag, requireBranch, round4, shopToday, textOrNull, wholeIn } from "../hotel-access";
import { isDeskTender } from "../money/hotel-money-postings";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import { actorIdOf, AGENT_READERS, auditOf, CHANNEL_KEYS, requireChannelKey, type HotelChannelActor } from "../channels/channel-access";
import { AGENT_COMMISSION_EVENT } from "./agent-commissions";
import { statementTotals, type StatementTotals } from "./commission-rules";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): travel agents, companies and OTAs as hotel parties (`hotel_agents`): commission (percent of
 * the room revenue or fixed per room-night), payment terms, the customer the rate plans name for them. A booking names its agent
 * (`hotel_reservations.agent_id`, H1's create); the commission accrues at check-out (./agent-commissions.ts); the statement shows
 * the bookings, room-nights, revenue, commission accrued, paid and due; a payment is recorded once per request key and posted
 * after commit (Dr agent commission payable / Cr the tender).
 *
 * `hotel.agents` writes; reading the list (to pick an agent on a booking) any hotel reader too. Rows are archived, never
 * deleted.
 */

const NAME_KEY = "hotel_agents_name_key";
const REQUEST_KEY = "hotel_agent_commissions_request_key";
const KINDS: readonly HotelAgentKind[] = ["agent", "company", "ota"];
const BASES: readonly HotelCommissionBasis[] = ["percent", "per_night", "none"];

export interface AgentInput {
  kind?: HotelAgentKind;
  name: string;
  customerId?: string | null;
  commissionBasis?: HotelCommissionBasis;
  commissionPercent?: number;
  commissionPerNight?: number;
  paymentTermsDays?: number;
  phone?: string | null;
  email?: string | null;
  note?: string | null;
}

export interface AgentView {
  id: string;
  kind: HotelAgentKind;
  name: string;
  customerId: string | null;
  customerName: string | null;
  commissionBasis: HotelCommissionBasis;
  commissionPercent: number;
  commissionPerNight: number;
  paymentTermsDays: number;
  phone: string | null;
  email: string | null;
  note: string | null;
  status: "active" | "archived";
  createdAt: string;
}

function viewOf(row: HotelAgentRow, customerName: string | null): AgentView {
  return {
    id: row._id,
    kind: row.kind,
    name: row.name,
    customerId: row.customerId ?? null,
    customerName,
    commissionBasis: row.commissionBasis,
    commissionPercent: row.commissionPercent,
    commissionPerNight: row.commissionPerNight,
    paymentTermsDays: row.paymentTermsDays,
    phone: row.phone ?? null,
    email: row.email ?? null,
    note: row.note ?? null,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

async function customerNames(ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, [...ids]));
  return new Map(rows.map((row) => [row.id, row.name]));
}

export function agentProblems(input: AgentInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (input.kind !== undefined && !KINDS.includes(input.kind)) add("kind", "Agent, company or OTA");
  const name = clean(input.name);
  if (!name) add("name", "The agent's name");
  else if (name.length > 160) add("name", "At most 160 characters");
  if (input.customerId !== undefined && input.customerId !== null && !isId(input.customerId)) add("customerId", "Pick the customer");
  if (input.commissionBasis !== undefined && !BASES.includes(input.commissionBasis)) add("commissionBasis", "Percent, per room-night or none");
  if (input.commissionPercent !== undefined && !(typeof input.commissionPercent === "number" && input.commissionPercent >= 0 && input.commissionPercent <= 100)) add("commissionPercent", "0 to 100");
  if (input.commissionPerNight !== undefined && !moneyOk(input.commissionPerNight)) add("commissionPerNight", "A price of 0 or more");
  if (input.paymentTermsDays !== undefined && !wholeIn(input.paymentTermsDays, 0, 365)) add("paymentTermsDays", "0 to 365 days");
  if (clean(input.phone).length > 40) add("phone", "At most 40 characters");
  if (clean(input.email).length > 160) add("email", "At most 160 characters");
  if (clean(input.note).length > 500) add("note", "At most 500 characters");
  const basis = input.commissionBasis ?? "percent";
  if (basis === "percent" && input.commissionPercent === undefined) add("commissionPercent", "The commission percent");
  if (basis === "per_night" && input.commissionPerNight === undefined) add("commissionPerNight", "The commission per room-night");
  return problems;
}

export async function findAgents(query: { q?: string; kind?: HotelAgentKind; status?: "active" | "archived" }, viewer: HotelChannelActor): Promise<AgentView[]> {
  requireChannelKey(viewer, AGENT_READERS);
  const conditions = [eq(hotelAgents.status, query.status ?? "active")];
  if (query.kind) conditions.push(eq(hotelAgents.kind, query.kind));
  const q = clean(query.q);
  if (q) conditions.push(or(ilike(hotelAgents.name, `%${q.replace(/[%_\\]/g, (char) => `\\${char}`)}%`), ilike(hotelAgents.phone, `%${q}%`))!);
  const rows = await db.select().from(hotelAgents).where(and(...conditions)).orderBy(asc(hotelAgents.name)).limit(500);
  const names = await customerNames(rows.map((row) => row.customerId).filter((id): id is string => Boolean(id)));
  return rows.map((row) => viewOf(row, row.customerId ? (names.get(row.customerId) ?? null) : null));
}

export async function readAgent(id: string, viewer: HotelChannelActor): Promise<AgentView> {
  requireChannelKey(viewer, AGENT_READERS);
  const agentId = idOrNotFound(id, "Agent not found");
  const [row] = await db.select().from(hotelAgents).where(eq(hotelAgents._id, agentId)).limit(1);
  if (!row) throw new NotFoundError("Agent not found");
  const names = await customerNames(row.customerId ? [row.customerId] : []);
  return viewOf(row, row.customerId ? (names.get(row.customerId) ?? null) : null);
}

export async function saveAgent(id: string | null, input: AgentInput, actor: HotelChannelActor): Promise<AgentView> {
  requireChannelKey(actor, CHANNEL_KEYS.agents);
  failIf(agentProblems(input));
  const customerId = input.customerId ? input.customerId.toLowerCase() : null;
  if (customerId) {
    const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
  }
  const basis = input.commissionBasis ?? "percent";
  const values = {
    kind: input.kind ?? "agent",
    name: clean(input.name),
    customerId,
    commissionBasis: basis,
    commissionPercent: basis === "percent" ? round4(input.commissionPercent ?? 0) : 0,
    commissionPerNight: basis === "per_night" ? round4(input.commissionPerNight ?? 0) : 0,
    paymentTermsDays: input.paymentTermsDays ?? 30,
    phone: textOrNull(input.phone),
    email: textOrNull(input.email)?.toLowerCase() ?? null,
    note: textOrNull(input.note),
    updatedAt: new Date(),
  };
  let agentId = id ? idOrNotFound(id, "Agent not found") : null;
  try {
    await withTransaction("hotel.agent.save", async (tx) => {
      if (agentId) {
        const [row] = await tx.select().from(hotelAgents).where(eq(hotelAgents._id, agentId)).limit(1).for("update");
        if (!row) throw new NotFoundError("Agent not found");
        if (row.status !== "active") throw new ConflictError("This agent is archived");
        await tx.update(hotelAgents).set(values).where(eq(hotelAgents._id, agentId));
      } else {
        const [row] = await tx.insert(hotelAgents).values(values).returning({ id: hotelAgents._id });
        agentId = row!.id;
      }
      await audit(auditOf(actor), { action: id ? "UPDATE" : "CREATE", resource: "hotelAgent", resourceId: agentId!, resourceName: values.name, metadata: { kind: values.kind, basis, percent: values.commissionPercent, perNight: values.commissionPerNight } }, { tx });
    });
  } catch (error) {
    if (uniqueViolationConstraint(error) === NAME_KEY) throw new ValidationError({ name: ["An agent with this name exists"] });
    throw error;
  }
  return readAgent(agentId!, actor);
}

export async function setAgentStatus(id: string, status: "active" | "archived", actor: HotelChannelActor): Promise<AgentView> {
  requireChannelKey(actor, CHANNEL_KEYS.agents);
  const agentId = idOrNotFound(id, "Agent not found");
  try {
    await withTransaction("hotel.agent.status", async (tx) => {
      const [row] = await tx.select().from(hotelAgents).where(eq(hotelAgents._id, agentId)).limit(1).for("update");
      if (!row) throw new NotFoundError("Agent not found");
      if (row.status === status) return;
      await tx.update(hotelAgents).set({ status, updatedAt: new Date() }).where(eq(hotelAgents._id, agentId));
      await audit(auditOf(actor), { action: "UPDATE", resource: "hotelAgent", resourceId: agentId, resourceName: row.name, metadata: { status } }, { tx });
    });
  } catch (error) {
    if (uniqueViolationConstraint(error) === NAME_KEY) throw new ConflictError("An active agent has this name: rename one first");
    throw error;
  }
  return readAgent(agentId, actor);
}

export interface AgentStatementLine {
  id: string;
  kind: "accrual" | "payment";
  at: string;
  reservationId: string | null;
  reservationNumber: string | null;
  arrival: string | null;
  departure: string | null;
  nights: number;
  revenue: number;
  amount: number;
  dueDay: string | null;
  method: string | null;
  reference: string | null;
}

export interface AgentStatement {
  agent: AgentView;
  fromDay: string | null;
  toDay: string | null;
  totals: StatementTotals;
  /** What is owed before `fromDay` (accrued less paid). */
  openingDue: number;
  lines: AgentStatementLine[];
  /** Open bookings through the agent not yet checked out (no commission yet). */
  upcoming: Array<{ reservationId: string; number: string; arrival: string; departure: string; status: string; roomTotal: number }>;
}

/** The agent's bookings, room-nights, revenue, commission accrued, paid and due, over a period of entry days (all when none). */
export async function agentStatement(id: string, query: { fromDay?: string; toDay?: string }, actor: HotelChannelActor): Promise<AgentStatement> {
  requireChannelKey(actor, CHANNEL_KEYS.agents);
  const agent = await readAgent(id, actor);
  const { problems, add } = problemsBag();
  if (query.fromDay !== undefined && !isDay(query.fromDay)) add("fromDay", "A day as YYYY-MM-DD");
  if (query.toDay !== undefined && !isDay(query.toDay)) add("toDay", "A day as YYYY-MM-DD");
  failIf(problems);
  const rows = await db
    .select({ entry: hotelAgentCommissions, number: hotelReservations.number, arrival: hotelReservations.arrival, departure: hotelReservations.departure })
    .from(hotelAgentCommissions)
    .leftJoin(hotelReservations, eq(hotelReservations._id, hotelAgentCommissions.reservationId))
    .where(eq(hotelAgentCommissions.agentId, agent.id))
    .orderBy(asc(hotelAgentCommissions.createdAt), asc(hotelAgentCommissions._id));
  const visible = rows.filter((row) => canAccessLocation(actor.scope, row.entry.locationId));
  const dayOf = (at: Date) => at.toISOString().slice(0, 10);
  const before = visible.filter((row) => query.fromDay && dayOf(row.entry.createdAt) < query.fromDay);
  const inside = visible.filter((row) => (!query.fromDay || dayOf(row.entry.createdAt) >= query.fromDay) && (!query.toDay || dayOf(row.entry.createdAt) <= query.toDay));
  const entryOf = (row: (typeof rows)[number]) => ({ kind: row.entry.kind, amount: row.entry.amount, nights: row.entry.nights, revenue: row.entry.revenue, dueDay: row.entry.dueDay ?? null });
  const today = await shopToday();
  const opening = statementTotals(before.map(entryOf), today);
  const upcomingRows = await db
    .select()
    .from(hotelReservations)
    .where(and(eq(hotelReservations.agentId, agent.id), inArray(hotelReservations.status, ["hold", "confirmed", "in_house"])))
    .orderBy(asc(hotelReservations.arrival))
    .limit(200);
  return {
    agent,
    fromDay: query.fromDay ?? null,
    toDay: query.toDay ?? null,
    totals: statementTotals(inside.map(entryOf), today),
    openingDue: round4(opening.accrued - opening.paid),
    lines: inside.map((row) => ({
      id: row.entry._id,
      kind: row.entry.kind,
      at: row.entry.createdAt.toISOString(),
      reservationId: row.entry.reservationId ?? null,
      reservationNumber: row.number ?? null,
      arrival: row.arrival ?? null,
      departure: row.departure ?? null,
      nights: row.entry.nights,
      revenue: row.entry.revenue,
      amount: row.entry.amount,
      dueDay: row.entry.dueDay ?? null,
      method: row.entry.method ?? null,
      reference: row.entry.reference ?? null,
    })),
    upcoming: upcomingRows
      .filter((row) => canAccessLocation(actor.scope, row.locationId))
      .map((row) => ({ reservationId: row._id, number: row.number, arrival: row.arrival, departure: row.departure, status: row.status, roomTotal: row.roomTotal })),
  };
}

export interface CommissionPaymentInput {
  locationId: string;
  amount: number;
  method: string;
  reference?: string | null;
  note?: string | null;
  requestKey?: string | null;
}

/** Records a payment of the agent's commission (once per request key) and posts it after commit. Answers the statement. */
export async function payAgentCommission(id: string, input: CommissionPaymentInput, actor: HotelChannelActor): Promise<AgentStatement> {
  requireChannelKey(actor, CHANNEL_KEYS.agents);
  const agentId = idOrNotFound(id, "Agent not found");
  const { problems, add } = problemsBag();
  if (!isId(input.locationId)) add("locationId", "Pick the branch");
  if (!moneyOk(input.amount) || !(input.amount > 0)) add("amount", "An amount above 0");
  if (!isDeskTender(input.method)) add("method", "Cash, card, bank, bKash, Nagad or another tender that moves money");
  if (clean(input.reference).length > 120) add("reference", "At most 120 characters");
  if (input.requestKey !== undefined && input.requestKey !== null && !/^[A-Za-z0-9_:-]{8,200}$/.test(input.requestKey)) add("requestKey", "Not a request key");
  failIf(problems);
  const locationId = input.locationId.toLowerCase();
  requireBranch(actor, locationId);
  if (input.requestKey) {
    const [made] = await db.select({ id: hotelAgentCommissions._id }).from(hotelAgentCommissions).where(eq(hotelAgentCommissions.requestKey, input.requestKey)).limit(1);
    if (made) return agentStatement(agentId, {}, actor);
  }
  try {
    await withTransaction("hotel.agent.pay", async (tx) => {
      const [agent] = await tx.select().from(hotelAgents).where(eq(hotelAgents._id, agentId)).limit(1).for("update");
      if (!agent) throw new NotFoundError("Agent not found");
      const [location] = await tx.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
      if (!location) throw new ValidationError({ locationId: ["Branch not found"] });
      const [row] = await tx
        .insert(hotelAgentCommissions)
        .values({ agentId, kind: "payment", locationId, amount: round4(input.amount), method: input.method, reference: textOrNull(input.reference)?.slice(0, 120) ?? null, note: textOrNull(input.note)?.slice(0, 500) ?? null, requestKey: input.requestKey ?? null, createdBy: actorIdOf(actor) })
        .returning({ id: hotelAgentCommissions._id });
      await enqueueAccountingPost(tx, AGENT_COMMISSION_EVENT, row!.id);
      await audit(auditOf(actor), { action: "UPDATE", resource: "hotelAgent", resourceId: agentId, resourceName: agent.name, metadata: { event: "commission_paid", amount: round4(input.amount), method: input.method } }, { tx });
    });
  } catch (error) {
    if (!(input.requestKey && uniqueViolationConstraint(error) === REQUEST_KEY)) throw error;
  }
  return agentStatement(agentId, {}, actor);
}

/** The agents' bookings in a period (the reservations list filter's helper for the statement page). */
export async function agentBookings(id: string, query: { fromDay?: string; toDay?: string }, actor: HotelChannelActor) {
  requireChannelKey(actor, AGENT_READERS);
  const agentId = idOrNotFound(id, "Agent not found");
  const conditions = [eq(hotelReservations.agentId, agentId)];
  if (query.fromDay && isDay(query.fromDay)) conditions.push(gte(hotelReservations.arrival, query.fromDay));
  if (query.toDay && isDay(query.toDay)) conditions.push(lte(hotelReservations.arrival, query.toDay));
  const rows = await db.select().from(hotelReservations).where(and(...conditions)).orderBy(desc(hotelReservations.arrival)).limit(500);
  return rows.filter((row) => canAccessLocation(actor.scope, row.locationId));
}
