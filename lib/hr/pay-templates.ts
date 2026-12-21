import "server-only";

import { asc, eq } from "drizzle-orm";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { audit } from "@/lib/audit";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { PayTemplateItem, PayType } from "@/lib/hr/hr-values";
import { requirePayLineAccount } from "@/lib/hr/pay-accounts";
import { applyPayStructure, assertCanEditPay, type EmployeePayView } from "@/lib/hr/pay-rates";
import { isPayType, PAY_LIMITS, payItemProblems } from "@/lib/hr/pay-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { payTemplates } from "@/lib/pg/schema";

/**
 * Pay templates, or grades (docs/HRM_PLAN.md P23, registry HRM-003): a name,
 * a rate and the usual lines. Applying one to an employee fills in their rate
 * and lines from a day on (lib/hr/pay-rates.ts `applyPayStructure`); nothing
 * links them afterwards, so changing a template changes nobody's pay. A
 * template no longer used is switched off or removed.
 *
 * Who: `hr.view_pay` sees them, `hr.run_payroll` keeps them. The activity
 * log names the template, never its amounts (P34).
 */

export interface PayTemplateView {
  id: string;
  name: string;
  payType: PayType;
  amount: number;
  items: PayTemplateItem[];
  isActive: boolean;
}

export interface PayTemplateInput {
  name: string;
  payType: PayType;
  amount: number;
  items?: PayTemplateItem[];
  isActive?: boolean;
}

function assertCanView(viewer: Pick<AccountingViewer, "permissions">): void {
  if (!hasPermission(viewer.permissions, "hr.view_pay")) throw new AuthorizationError("You cannot see pay templates");
}

const viewOf = (row: typeof payTemplates.$inferSelect): PayTemplateView => ({
  id: row._id,
  name: row.name,
  payType: row.payType,
  amount: row.amount,
  items: row.items ?? [],
  isActive: row.isActive,
});

export async function listPayTemplates(viewer: AccountingViewer, { includeInactive = true } = {}): Promise<PayTemplateView[]> {
  assertCanView(viewer);
  const rows = await getDb()
    .select()
    .from(payTemplates)
    .where(includeInactive ? undefined : eq(payTemplates.isActive, true))
    .orderBy(asc(payTemplates.name), asc(payTemplates._id));
  return rows.map(viewOf);
}

async function loadTemplate(id: string) {
  const [row] = isValidId(id) ? await getDb().select().from(payTemplates).where(eq(payTemplates._id, id)).limit(1) : [];
  if (!row) throw new NotFoundError("Pay template");
  return row;
}

/** The template as it will be stored: names trimmed, amounts rounded, each line's account checked for its section. */
async function cleaned(input: PayTemplateInput, currency: string): Promise<Omit<typeof payTemplates.$inferInsert, "_id">> {
  const name = String(input.name ?? "").trim();
  if (!name) throw new ValidationError({ name: ["Name the template"] });
  if (name.length > PAY_LIMITS.templateName) throw new ValidationError({ name: [`At most ${PAY_LIMITS.templateName} characters`] });
  if (!isPayType(input.payType)) throw new ValidationError({ payType: ["Choose monthly, hourly or daily"] });
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!(amount >= 0)) throw new ValidationError({ amount: ["Enter the rate"] });
  const items = input.items ?? [];
  if (items.length > PAY_LIMITS.templateItems) throw new ValidationError({ items: [`At most ${PAY_LIMITS.templateItems} lines`] });
  const lines: PayTemplateItem[] = [];
  for (const [index, item] of items.entries()) {
    const problems = payItemProblems({ ...item, effectiveFrom: "2000-01-01" });
    const first = Object.entries(problems)[0];
    if (first) throw new ValidationError({ [`items.${index}.${first[0]}`]: [first[1]] });
    lines.push({
      section: item.section,
      name: item.name.trim(),
      calc: item.calc,
      value: item.calc === "fixed" ? quantizeToCurrency(Number(item.value), currency) : Math.round(Number(item.value) * 100) / 100,
      prorate: Boolean(item.prorate),
      accountId: await requirePayLineAccount(item.section, item.accountId, `items.${index}.accountId`),
    });
  }
  return { name, payType: input.payType, amount, items: lines, isActive: input.isActive ?? true };
}

export async function createPayTemplate(input: PayTemplateInput, actor: AccountingActor): Promise<PayTemplateView> {
  assertCanEditPay(actor);
  const { currency } = await accountingContext();
  const [row] = await getDb()
    .insert(payTemplates)
    .values(await cleaned(input, currency))
    .returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "payTemplate",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: { summary: `Pay template "${row!.name}" made (${row!.payType}, ${row!.items.length} ${row!.items.length === 1 ? "line" : "lines"})` },
  });
  return viewOf(row!);
}

export async function updatePayTemplate(id: string, input: Partial<PayTemplateInput>, actor: AccountingActor): Promise<PayTemplateView> {
  assertCanEditPay(actor);
  const before = await loadTemplate(id);
  const { currency } = await accountingContext();
  const next = await cleaned(
    {
      name: input.name ?? before.name,
      payType: input.payType ?? before.payType,
      amount: input.amount ?? before.amount,
      items: input.items ?? before.items,
      isActive: input.isActive ?? before.isActive,
    },
    currency,
  );
  const [row] = await getDb().update(payTemplates).set(next).where(eq(payTemplates._id, before._id)).returning();
  if (!row) throw new NotFoundError("Pay template");
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "payTemplate",
    resourceId: row._id,
    resourceName: row.name,
    changes: {
      summary: `Pay template "${row.name}" changed`,
      before: { name: before.name, payType: before.payType, lines: before.items.length, isActive: before.isActive },
      after: { name: row.name, payType: row.payType, lines: row.items.length, isActive: row.isActive },
    },
  });
  return viewOf(row);
}

export async function deletePayTemplate(id: string, actor: AccountingActor): Promise<void> {
  assertCanEditPay(actor);
  const before = await loadTemplate(id);
  await getDb().delete(payTemplates).where(eq(payTemplates._id, before._id));
  await audit(actor.audit, {
    action: "DELETE",
    resource: "payTemplate",
    resourceId: before._id,
    resourceName: before.name,
    changes: { summary: `Pay template "${before.name}" removed` },
  });
}

/** Fills an employee's rate and lines from the template, from a day on. */
export async function applyPayTemplate(employeeId: string, input: { templateId: string; effectiveFrom: string }, actor: AccountingActor): Promise<EmployeePayView> {
  assertCanEditPay(actor);
  const template = await loadTemplate(input.templateId);
  if (!template.isActive) throw new ValidationError({ templateId: [`"${template.name}" is switched off`] });
  return applyPayStructure(
    employeeId,
    {
      name: template.name,
      payType: template.payType,
      amount: template.amount,
      items: template.items.map((item) => ({ ...item, accountId: item.accountId ?? null })),
    },
    input.effectiveFrom,
    actor,
  );
}
