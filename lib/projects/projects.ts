import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  costCentres,
  customerProjects,
  customerReceipts,
  customers,
  deliveries,
  projectCosts,
  projectLinks,
  quotations,
  saleLines,
  sales,
  salesOrders,
  type ProjectCostKind,
  type ProjectDocKind,
  type ProjectStatus,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId, newId } from "@/lib/ids";
import { nextDocumentNumber } from "@/lib/numbering";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { tradeTypeLabel } from "@/lib/customers/trade-types";
import { projectFigures, projectProblems, PROJECT_COST_KINDS, type ProjectFigures } from "./project-rules";

/**
 * BT Lane H Hardware (D-776; 00-shared-foundations.md "Customer project", 08-hardware.md "Project accounting"): a customer's
 * job (a house being built, a site), a shared feature any shop may switch on (Settings → Inventory "Customer projects";
 * hardware starts with it on).
 *
 * A project (`PRJ-…`) belongs to one customer. Its documents are linked to it: quotations, sales orders, deliveries, sales
 * (invoices) and customer receipts (payments), each of the project's customer, each in one project at a time (linking it to
 * another moves it). A linked sales order brings its deliveries and the sales that invoiced them without linking each. The
 * project's own costs (labour hired, a crane, transport paid out) are typed on it and voided, never deleted. Its optional
 * cost centre is the books' dimension its expenses are read by (cost-centres; nothing is posted from here).
 *
 * The statement (`projectStatement`): what was quoted, ordered, delivered and invoiced, what was paid and what is still
 * owed (the sales' dues), the cost (the goods' cost when they left, less what came back, plus the project's own costs),
 * and the profit (the invoiced amount before tax, less returns, less the cost). Reads always answer; a write while the
 * switch is off is 400.
 */

export const PROJECTS_OFF_MESSAGE = "Customer projects are switched off in Settings → Inventory";
export const PROJECT_PREFIX = "PRJ-";
const KIND = "customerProject";

export interface ProjectView {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  /** BT HP2 (D-750): the customer's trade type (Contractor, Builder, Engineer…) and its label; null: none. */
  tradeType: string | null;
  tradeTypeLabel: string | null;
  name: string;
  siteAddress: string | null;
  status: ProjectStatus;
  budget: number | null;
  startOn: string | null;
  endOn: string | null;
  costCentreId: string | null;
  costCentreName: string | null;
  note: string | null;
  createdAt: string;
}

export interface ProjectInput {
  customerId?: string;
  name: string;
  siteAddress?: string | null;
  budget?: number | null;
  startOn?: string | null;
  endOn?: string | null;
  costCentreId?: string | null;
  note?: string | null;
  status?: ProjectStatus;
}

type Actor = { userId: string };

export async function projectsOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).customerProjects === true;
}

async function assertProjectsOn(): Promise<void> {
  if (!(await projectsOn())) throw new ValidationError(PROJECTS_OFF_MESSAGE);
}

const projectColumns = {
  project: customerProjects,
  customerName: customers.name,
  tradeType: customers.tradeType,
  costCentreName: costCentres.name,
};

function viewOf(row: { project: typeof customerProjects.$inferSelect; customerName: string | null; tradeType?: string | null; costCentreName: string | null }): ProjectView {
  const p = row.project;
  return {
    id: String(p._id),
    number: p.number,
    customerId: String(p.customerId),
    customerName: row.customerName ?? "",
    tradeType: row.tradeType ?? null,
    tradeTypeLabel: row.tradeType ? tradeTypeLabel(row.tradeType) : null,
    name: p.name,
    siteAddress: p.siteAddress ?? null,
    status: p.status,
    budget: p.budget === null || p.budget === undefined ? null : Number(p.budget),
    startOn: p.startOn ?? null,
    endOn: p.endOn ?? null,
    costCentreId: p.costCentreId ? String(p.costCentreId) : null,
    costCentreName: row.costCentreName ?? null,
    note: p.note ?? null,
    createdAt: p.createdAt.toISOString(),
  };
}

function projectsQuery(executor: Executor, where: SQL | undefined) {
  return executor
    .select(projectColumns)
    .from(customerProjects)
    .innerJoin(customers, eq(customers._id, customerProjects.customerId))
    .leftJoin(costCentres, eq(costCentres._id, customerProjects.costCentreId))
    .where(where);
}

export async function readProject(projectId: string, executor: Executor = db): Promise<ProjectView> {
  if (!isValidId(projectId)) throw new NotFoundError("Project not found");
  const [row] = await projectsQuery(executor, eq(customerProjects._id, projectId.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Project not found");
  return viewOf(row);
}

export async function listProjects(query: { customerId?: string | null; status?: ProjectStatus | "any" | null; q?: string | null; tradeType?: string | null; limit?: number | null }): Promise<ProjectView[]> {
  const where: Array<SQL | undefined> = [];
  // BT HP2 (D-750): the projects of one trade's customers (every Contractor's sites).
  if (query.tradeType) where.push(eq(customers.tradeType, query.tradeType.trim().toLowerCase()));
  if (query.customerId) {
    if (!isValidId(query.customerId)) return [];
    where.push(eq(customerProjects.customerId, query.customerId.toLowerCase()));
  }
  if (query.status && query.status !== "any") where.push(eq(customerProjects.status, query.status));
  const q = query.q?.trim();
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    where.push(or(ilike(customerProjects.name, like), ilike(customerProjects.number, like), ilike(customers.name, like), ilike(customerProjects.siteAddress, like)));
  }
  const limit = Math.min(Math.max(Math.trunc(Number(query.limit ?? 100)), 1), 500);
  const rows = await projectsQuery(db, and(...where)).orderBy(desc(customerProjects.createdAt)).limit(limit);
  return rows.map(viewOf);
}

async function checkRefs(input: ProjectInput, tx: Tx, customerId: string | null): Promise<void> {
  if (customerId) {
    const [customer] = await tx.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
  }
  if (input.costCentreId) {
    if (!isValidId(input.costCentreId)) throw new ValidationError({ costCentreId: ["Cost centre not found"] });
    const [centre] = await tx.select({ id: costCentres._id, active: costCentres.isActive }).from(costCentres).where(eq(costCentres._id, input.costCentreId.toLowerCase())).limit(1);
    if (!centre) throw new ValidationError({ costCentreId: ["Cost centre not found"] });
    if (!centre.active) throw new ValidationError({ costCentreId: ["The cost centre is inactive"] });
  }
}

const valuesOf = (input: ProjectInput) => ({
  name: input.name.trim().slice(0, 200),
  siteAddress: input.siteAddress?.trim().slice(0, 500) || null,
  budget: input.budget === undefined || input.budget === null ? null : Math.round(Number(input.budget) * 100) / 100,
  startOn: input.startOn || null,
  endOn: input.endOn || null,
  costCentreId: input.costCentreId ? input.costCentreId.toLowerCase() : null,
  note: input.note?.trim().slice(0, 1000) || null,
});

export async function createProject(input: ProjectInput, actor: Actor): Promise<ProjectView> {
  await assertProjectsOn();
  const problems = projectProblems(input, { needsCustomer: true });
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return withTransaction("projects.create", async (tx: Tx) => {
    const customerId = input.customerId!.toLowerCase();
    await checkRefs(input, tx, customerId);
    const id = newId();
    await tx.insert(customerProjects).values({
      _id: id,
      number: await nextDocumentNumber({ kind: KIND, prefix: PROJECT_PREFIX, seedFrom: { column: customerProjects.number }, tx }),
      customerId,
      status: "open",
      ...valuesOf(input),
      createdBy: actor.userId,
    });
    return readProject(id, tx);
  });
}

/** Edit a project (its customer stays: its documents are that customer's). A closed or cancelled one may be reopened. */
export async function updateProject(projectId: string, input: ProjectInput, actor: Actor): Promise<ProjectView> {
  await assertProjectsOn();
  const problems = projectProblems(input, { needsCustomer: false });
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  void actor;
  return withTransaction("projects.update", async (tx: Tx) => {
    const current = await readProject(projectId, tx);
    if (input.customerId && input.customerId.toLowerCase() !== current.customerId) throw new ValidationError({ customerId: ["A project keeps its customer"] });
    await checkRefs(input, tx, null);
    const status = input.status ?? current.status;
    await tx
      .update(customerProjects)
      .set({ ...valuesOf(input), status, closedAt: status === "closed" || status === "cancelled" ? new Date() : null, updatedAt: new Date() })
      .where(eq(customerProjects._id, current.id));
    return readProject(current.id, tx);
  });
}

/** The customer a document is of, and whether it exists (a delivery: its order's customer). */
async function docCustomer(docKind: ProjectDocKind, docId: string, executor: Executor): Promise<string | null> {
  if (docKind === "sale") {
    const [row] = await executor.select({ customerId: sales.customerId }).from(sales).where(eq(sales._id, docId)).limit(1);
    if (!row) throw new NotFoundError("Sale not found");
    return row.customerId ? String(row.customerId) : null;
  }
  if (docKind === "quotation") {
    const [row] = await executor.select({ customerId: quotations.customerId }).from(quotations).where(eq(quotations._id, docId)).limit(1);
    if (!row) throw new NotFoundError("Quotation not found");
    return row.customerId ? String(row.customerId) : null;
  }
  if (docKind === "sales_order") {
    const [row] = await executor.select({ customerId: salesOrders.customerId }).from(salesOrders).where(eq(salesOrders._id, docId)).limit(1);
    if (!row) throw new NotFoundError("Sales order not found");
    return String(row.customerId);
  }
  if (docKind === "delivery") {
    const [row] = await executor.select({ customerId: salesOrders.customerId }).from(deliveries).innerJoin(salesOrders, eq(salesOrders._id, deliveries.orderId)).where(eq(deliveries._id, docId)).limit(1);
    if (!row) throw new NotFoundError("Delivery not found");
    return String(row.customerId);
  }
  const [row] = await executor.select({ customerId: customerReceipts.customerId }).from(customerReceipts).where(eq(customerReceipts._id, docId)).limit(1);
  if (!row) throw new NotFoundError("Payment not found");
  return String(row.customerId);
}

/** Link a document of the project's customer to the project (moved from another project when it was in one). */
/** A document's id by its number (`INV-0012`, `DN-0031`), as the person reads it. */
async function docIdByNumber(docKind: ProjectDocKind, number: string, executor: Executor): Promise<string> {
  const wanted = number.trim();
  const same = (column: unknown) => sql`upper(${column}) = upper(${wanted})`;
  const rows =
    docKind === "sale"
      ? await executor.select({ id: sales._id }).from(sales).where(same(sales.number)).limit(1)
      : docKind === "quotation"
        ? await executor.select({ id: quotations._id }).from(quotations).where(same(quotations.number)).limit(1)
        : docKind === "sales_order"
          ? await executor.select({ id: salesOrders._id }).from(salesOrders).where(same(salesOrders.number)).limit(1)
          : docKind === "delivery"
            ? await executor.select({ id: deliveries._id }).from(deliveries).where(same(deliveries.number)).limit(1)
            : await executor.select({ id: customerReceipts._id }).from(customerReceipts).where(same(customerReceipts.number)).limit(1);
  const row = rows[0];
  if (!row) throw new NotFoundError("Document not found");
  return String(row.id);
}

export async function linkProjectDocument(projectId: string, input: { docKind: ProjectDocKind; docId?: string | null; docNumber?: string | null }, actor: Actor): Promise<ProjectStatementView> {
  await assertProjectsOn();
  if (input.docId && !isValidId(input.docId)) throw new NotFoundError("Document not found");
  if (!input.docId && !input.docNumber?.trim()) throw new ValidationError({ docNumber: ["Enter the document's number"] });
  await withTransaction("projects.link", async (tx: Tx) => {
    const docId = input.docId ? input.docId.toLowerCase() : await docIdByNumber(input.docKind, input.docNumber!, tx);
    const project = await readProject(projectId, tx);
    if (project.status === "cancelled") throw new ConflictError("The project is cancelled");
    const customerId = await docCustomer(input.docKind, docId, tx);
    if (customerId !== project.customerId) throw new ValidationError({ docId: ["The document is another customer's"] });
    await tx
      .insert(projectLinks)
      .values({ _id: newId(), projectId: project.id, docKind: input.docKind, docId, linkedBy: actor.userId })
      .onConflictDoUpdate({ target: [projectLinks.docKind, projectLinks.docId], set: { projectId: project.id, linkedBy: actor.userId, updatedAt: new Date() } });
  });
  return projectStatement(projectId);
}

/** The project a document is linked to (its badge on the document's page), or null. */
export async function projectOfDocument(docKind: ProjectDocKind, docId: string): Promise<ProjectView | null> {
  if (!isValidId(docId)) return null;
  const [link] = await db.select({ projectId: projectLinks.projectId }).from(projectLinks).where(and(eq(projectLinks.docKind, docKind), eq(projectLinks.docId, docId.toLowerCase()))).limit(1);
  return link ? readProject(String(link.projectId)) : null;
}

export interface ProjectCostView {
  id: string;
  kind: ProjectCostKind;
  day: string;
  description: string;
  amount: number;
  status: "active" | "void";
}

export async function addProjectCost(projectId: string, input: { kind?: ProjectCostKind; day: string; description: string; amount: number }, actor: Actor): Promise<ProjectStatementView> {
  await assertProjectsOn();
  const errors: Record<string, string[]> = {};
  if (input.kind && !(PROJECT_COST_KINDS as readonly string[]).includes(input.kind)) errors.kind = ["Choose material, labour, transport, equipment or other"];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.day ?? ""))) errors.day = ["A day as YYYY-MM-DD"];
  if (!input.description?.trim()) errors.description = ["Say what the cost was"];
  if (!(Number(input.amount) > 0)) errors.amount = ["The cost is more than nothing"];
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
  await withTransaction("projects.cost", async (tx: Tx) => {
    const project = await readProject(projectId, tx);
    if (project.status === "cancelled") throw new ConflictError("The project is cancelled");
    await tx.insert(projectCosts).values({
      _id: newId(),
      projectId: project.id,
      kind: input.kind ?? "other",
      day: input.day,
      description: input.description.trim().slice(0, 300),
      amount: Math.round(Number(input.amount) * 100) / 100,
      createdBy: actor.userId,
    });
  });
  return projectStatement(projectId);
}

export async function voidProjectCost(projectId: string, costId: string, actor: Actor): Promise<ProjectStatementView> {
  await assertProjectsOn();
  if (!isValidId(costId)) throw new NotFoundError("Cost not found");
  const project = await readProject(projectId);
  const result = await db
    .update(projectCosts)
    .set({ status: "void", voidedAt: new Date(), voidedBy: actor.userId, updatedAt: new Date() })
    .where(and(eq(projectCosts._id, costId.toLowerCase()), eq(projectCosts.projectId, project.id)))
    .returning({ id: projectCosts._id });
  if (result.length === 0) throw new NotFoundError("Cost not found");
  return projectStatement(project.id);
}

export interface ProjectDocRow {
  kind: ProjectDocKind;
  id: string;
  number: string;
  status: string;
  total: number;
  due: number | null;
  at: string;
  /** Brought in by a linked sales order (its delivery, or the sale that invoiced it), not linked itself. */
  viaOrder: boolean;
}

export interface ProjectStatementView {
  project: ProjectView;
  documents: ProjectDocRow[];
  costs: ProjectCostView[];
  figures: ProjectFigures;
}

const iso = (value: Date | string | null | undefined) => (value instanceof Date ? value.toISOString() : value ? String(value) : "");

/** The project's statement; see the module comment. */
export async function projectStatement(projectId: string): Promise<ProjectStatementView> {
  const project = await readProject(projectId);
  const links = await db.select({ docKind: projectLinks.docKind, docId: projectLinks.docId }).from(projectLinks).where(eq(projectLinks.projectId, project.id));
  const idsOf = (kind: ProjectDocKind) => links.filter((link) => link.docKind === kind).map((link) => String(link.docId));
  const orderIds = idsOf("sales_order");

  const [quoteRows, orderRows, deliveryRows, receiptRows, costRows] = await Promise.all([
    idsOf("quotation").length ? db.select({ id: quotations._id, number: quotations.number, status: quotations.status, total: quotations.total, at: quotations.createdAt }).from(quotations).where(inArray(quotations._id, idsOf("quotation"))) : [],
    orderIds.length ? db.select({ id: salesOrders._id, number: salesOrders.number, status: salesOrders.status, total: salesOrders.total, at: salesOrders.createdAt }).from(salesOrders).where(inArray(salesOrders._id, orderIds)) : [],
    idsOf("delivery").length || orderIds.length
      ? db
          .select({ id: deliveries._id, number: deliveries.number, status: deliveries.status, orderId: deliveries.orderId, invoiceSaleId: deliveries.invoiceSaleId, at: deliveries.createdAt })
          .from(deliveries)
          .where(or(idsOf("delivery").length ? inArray(deliveries._id, idsOf("delivery")) : undefined, orderIds.length ? inArray(deliveries.orderId, orderIds) : undefined))
      : [],
    idsOf("payment").length ? db.select({ id: customerReceipts._id, number: customerReceipts.number, status: customerReceipts.status, amount: customerReceipts.amount, at: customerReceipts.receivedAt }).from(customerReceipts).where(inArray(customerReceipts._id, idsOf("payment"))) : [],
    db.select().from(projectCosts).where(eq(projectCosts.projectId, project.id)).orderBy(asc(projectCosts.day), asc(projectCosts.createdAt)),
  ]);
  const linkedDeliveries = new Set(idsOf("delivery"));
  const saleIds = new Set(idsOf("sale"));
  const viaOrderSales = new Set<string>();
  for (const delivery of deliveryRows) {
    if (delivery.invoiceSaleId && !saleIds.has(String(delivery.invoiceSaleId))) viaOrderSales.add(String(delivery.invoiceSaleId));
  }
  const allSaleIds = [...saleIds, ...viaOrderSales];
  const saleRows = allSaleIds.length
    ? await db
        .select({ id: sales._id, number: sales.number, status: sales.status, total: sales.total, tax: sales.tax, due: sales.due, paid: sales.paidAmount, returnedTotal: sales.returnedTotal, at: sales.soldAt })
        .from(sales)
        .where(inArray(sales._id, allSaleIds))
    : [];
  const lineRows = allSaleIds.length
    ? await db
        .select({ saleId: saleLines.saleId, qty: saleLines.qty, returnedQty: saleLines.returnedQty, unitCost: saleLines.unitCost, amount: saleLines.amount, saleDiscount: saleLines.saleDiscount, taxable: saleLines.taxable, status: sales.status })
        .from(saleLines)
        .innerJoin(sales, eq(sales._id, saleLines.saleId))
        .where(inArray(saleLines.saleId, allSaleIds))
    : [];

  const documents: ProjectDocRow[] = [
    ...quoteRows.map((row) => ({ kind: "quotation" as const, id: String(row.id), number: row.number, status: String(row.status), total: Number(row.total), due: null, at: iso(row.at), viaOrder: false })),
    ...orderRows.map((row) => ({ kind: "sales_order" as const, id: String(row.id), number: row.number, status: String(row.status), total: Number(row.total), due: null, at: iso(row.at), viaOrder: false })),
    ...deliveryRows.map((row) => ({ kind: "delivery" as const, id: String(row.id), number: row.number, status: String(row.status), total: 0, due: null, at: iso(row.at), viaOrder: !linkedDeliveries.has(String(row.id)) })),
    ...saleRows.map((row) => ({ kind: "sale" as const, id: String(row.id), number: row.number, status: String(row.status), total: Number(row.total), due: Number(row.due), at: iso(row.at), viaOrder: viaOrderSales.has(String(row.id)) })),
    ...receiptRows.map((row) => ({ kind: "payment" as const, id: String(row.id), number: String(row.number), status: String(row.status), total: Number(row.amount), due: null, at: iso(row.at), viaOrder: false })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const costs: ProjectCostView[] = costRows.map((row) => ({ id: String(row._id), kind: row.kind, day: row.day, description: row.description, amount: Number(row.amount), status: row.status }));
  const figures = projectFigures({
    budget: project.budget,
    quotations: quoteRows.filter((row) => !["declined", "cancelled"].includes(String(row.status))).map((row) => Number(row.total)),
    orders: orderRows.filter((row) => row.status !== "cancelled").map((row) => Number(row.total)),
    sales: saleRows.map((row) => ({ status: String(row.status), total: Number(row.total), paid: Number(row.paid), due: Number(row.due), returnedTotal: Number(row.returnedTotal) })),
    lines: lineRows.map((row) => ({ saleStatus: String(row.status), qty: Number(row.qty), returnedQty: Number(row.returnedQty), unitCost: row.unitCost === null ? null : Number(row.unitCost), net: row.taxable !== null && row.taxable !== undefined ? Number(row.taxable) : Number(row.amount) - Number(row.saleDiscount ?? 0) })),
    payments: receiptRows.filter((row) => row.status !== "reversed").map((row) => Number(row.amount)),
    costs: costs.filter((cost) => cost.status === "active").map((cost) => cost.amount),
  });
  return { project, documents, costs, figures };
}

/** The open projects' count by customer (the customer page's badge). */
export async function openProjectCount(customerId: string): Promise<number> {
  if (!isValidId(customerId)) return 0;
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(customerProjects).where(and(eq(customerProjects.customerId, customerId.toLowerCase()), eq(customerProjects.status, "open")));
  return Number(row?.count ?? 0);
}
