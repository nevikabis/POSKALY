import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { installmentContracts, installmentPayments, installmentPlans, products, type InstallmentContractRow, type InstallmentGoodsLineJson } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { MONEY_METHODS } from "@/lib/accounting/money-methods";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { ApiError, ConflictError, ValidationError } from "@/lib/api/errors";
import { createSystemAuditContext } from "@/lib/audit";
import { businessDay } from "@/lib/dates/business-time";
import { isValidId, newId } from "@/lib/ids";
import { verifyOperatorPin } from "@/lib/pos/operator";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import { registerTenderKind, type TenderSettleContext } from "@/lib/port-shims/tender-settlement";
import { findUploadedFile } from "@/lib/port-shims/uploads";
import { INSTALLMENT_KEYS, assertInstallmentsLicensed, assertInstallmentsOnPlan, type InstallmentActor } from "./installment-gate";
import { runChecksFor } from "./installment-checks";
import { defaultFirstDue, isDay, money, planFit, sumMoney } from "./installment-rules";
import { activateContractInTx, createContractInTx } from "./contract-store";
import { downPaymentDue } from "./contract-money";
import { planViewOf } from "./plan-store";
import {
  INSTALLMENT_CHARGE_EVENT,
  INSTALLMENT_PAYMENT_EVENT,
  appendEvent,
  lockContract,
  nextInstallmentNumber,
  queuePostings,
  readInstallmentSettings,
  type InstallmentClock,
  type PostingAsk,
} from "./installment-support";
import { INSTALLMENT_TENDER, type ActivationMeta, type TillInstallmentMeta } from "./installment-tender-kind";

/**
 * CG3 W3-T1 (G7.2, G7.3; F1 step 6, F2): the tender `installment`, in the open tender registry: the part of a sale that the
 * customer pays on an installment contract. Imported by `core/sales/tender-modules.ts` (W3-J wiring line), which every
 * sale path loads. The accounting is every tender's: the sale's journal debits the tender's account, the installment
 * receivable (`postings.ts` `tender()`: W3-J wiring line), and credits the revenue and the tax at the contract (Q2 = A).
 *
 * Two ways in:
 * - **The till** (IN16, F2): `{ kind: "installment", amount: the rest, meta: { planId, firstDueOn?, signatureFileId? |
 *   signedOnPaper, approval? } }` beside the tenders of the down payment. New business: the plan feature, the licence,
 *   IN14's "Offer installments at the till", a customer, every line installment-eligible, a plan that fits (no required
 *   documents, guarantor or security deposit: those need an application), the checks (a flag needs a colleague's PIN with
 *   `installments.approve`), a signature. Settled in the sale's transaction: the contract is made `current` with its
 *   schedule, the down payment recorded (posted by the sale itself), the fee charged.
 * - **The back office's down payment** (F1 step 6, `recordDownPayment`): `meta: { contractId, down }`, the whole goods'
 *   total on the tender. Settled in the sale's transaction: the contract is activated and the down payment is a payment
 *   row against it. Not new business: allowed after a licence lapse.
 *
 * A void reverses a contract with no payment but the till's down payment (cancelled, the fee taken back); one with
 * payments refuses the void (pay it off or write it off). A return of a contract's goods is refused while it is open.
 */

function tillMetaOf(meta: Record<string, unknown> | undefined): TillInstallmentMeta | null {
  if (!meta || typeof meta.planId !== "string") return null;
  return {
    planId: meta.planId,
    firstDueOn: typeof meta.firstDueOn === "string" ? meta.firstDueOn : null,
    signatureFileId: typeof meta.signatureFileId === "string" ? meta.signatureFileId : null,
    signedOnPaper: meta.signedOnPaper === true,
    approval: meta.approval && typeof meta.approval === "object" ? (meta.approval as { userId: string; pin: string }) : null,
  };
}

function activationMetaOf(meta: Record<string, unknown> | undefined): ActivationMeta | null {
  if (!meta || typeof meta.contractId !== "string" || !meta.down || typeof meta.down !== "object") return null;
  return { contractId: meta.contractId, down: meta.down as ActivationMeta["down"] };
}

function actorOfOperator(operator: { id: string; name: string; isOwner: boolean; permissions: string[]; locationIds: string[]; registerIds: string[] }): InstallmentActor {
  return {
    userId: isValidId(operator.id) ? operator.id : null,
    name: operator.name,
    permissions: operator.permissions,
    scope: scopeOf({ isOwner: operator.isOwner, locationIds: operator.locationIds, registerIds: operator.registerIds }),
    audit: { ...createSystemAuditContext(), ...(isValidId(operator.id) ? { userId: operator.id } : {}) } as never,
    kind: "member",
  };
}

async function clockAt(now: Date): Promise<InstallmentClock> {
  const { currency, timezone } = await accountingContext();
  return { currency, timezone, today: businessDay(now, timezone), now };
}

function refused(message: string, code: string, details: Record<string, unknown> = {}): ApiError {
  const error = new ApiError(message, 422, code);
  error.details = details;
  return error;
}

registerTenderKind({
  kind: INSTALLMENT_TENDER as never,
  online: true,
  requiresCustomer: true,
  drawer: false,
  reference: false,

  async validate(tender, context) {
    await assertInstallmentsOnPlan();
    const activation = activationMetaOf(tender.meta);
    if (activation) {
      if (!isValidId(activation.contractId)) throw new ValidationError("This installment contract was not found");
      const [contract] = await db.select().from(installmentContracts).where(eq(installmentContracts._id, activation.contractId)).limit(1);
      if (!contract) throw new ValidationError("This installment contract was not found");
      if (contract.status !== "awaiting_deposit") throw new ValidationError(`${contract.number} already has its down payment`);
      if (context.customer && context.customer.id !== contract.customerId) throw new ValidationError(`${contract.number} is another customer's`);
      return { kind: INSTALLMENT_TENDER as never, amount: contract.goodsTotal, meta: { contractId: contract._id, down: activation.down } };
    }
    const till = tillMetaOf(tender.meta);
    if (!till || !isValidId(till.planId)) throw new ValidationError("Choose an installment plan");
    if (context.offlineReplay) throw new ValidationError("Installments need a connection");
    await assertInstallmentsLicensed();
    const settings = await readInstallmentSettings(db);
    if (!settings.offerAtTill) throw new ValidationError("Installments are not offered at the till (Installments → Settings)");
    if (!hasPermission(context.operator.permissions, INSTALLMENT_KEYS.sell)) throw new ValidationError("You cannot sell on installments");
    const [plan] = await db.select().from(installmentPlans).where(eq(installmentPlans._id, till.planId)).limit(1);
    if (!plan) throw new ValidationError("This installment plan was not found");
    if (plan.securityDeposit > 0) throw refused("This plan takes a security deposit: use an application", "INSTALLMENT_PLAN_NEEDS_APPLICATION", { reason: "security_deposit" });
    const down = money(context.total - Number(tender.amount), context.currency);
    const fit = planFit(planViewOf(plan), { goodsTotal: context.total, downPayment: down, categoryIds: [], channel: "till" }, context.currency);
    if (!fit.fits) throw refused(`This plan does not fit this sale (${fit.reason})`, "INSTALLMENT_PLAN_DOES_NOT_FIT", { reason: fit.reason, ...fit.values });
    if (till.firstDueOn && !isDay(till.firstDueOn)) throw new ValidationError("Choose the first payment's date");
    if (!till.signedOnPaper) {
      if (!till.signatureFileId || !isValidId(till.signatureFileId) || !(await findUploadedFile(till.signatureFileId))) throw new ValidationError("The customer signs, or tick \"Signed on paper\"");
    }
    let approvedBy: string | null = null;
    const customerId = context.customer ? context.customer.id : null;
    if (!customerId) throw new ValidationError("Add a customer to sell on installments");
    const clock = await clockAt(new Date());
    const checks = await runChecksFor(plan, customerId, { financed: money(Number(tender.amount), context.currency) }, clock);
    if (!checks.passed && !hasPermission(context.operator.permissions, INSTALLMENT_KEYS.approve)) {
      if (!till.approval?.userId || !till.approval.pin) {
        throw refused("A check needs a manager's approval", "INSTALLMENT_APPROVAL_NEEDED", { checks: checks.checks.filter((check) => !check.passed), permission: INSTALLMENT_KEYS.approve });
      }
      const approver = await verifyOperatorPin({ operatorId: till.approval.userId, pin: till.approval.pin, registerId: null });
      if (!hasPermission(approver.permissions, INSTALLMENT_KEYS.approve)) throw refused("That colleague cannot approve installments", "APPROVAL_REFUSED");
      approvedBy = approver.id;
    }
    return {
      kind: INSTALLMENT_TENDER as never,
      amount: tender.amount,
      meta: { planId: plan._id, firstDueOn: till.firstDueOn ?? null, signatureFileId: till.signatureFileId ?? null, signedOnPaper: till.signedOnPaper === true, checks: checks.checks, approvedBy: approvedBy ?? (checks.passed ? null : context.operator.id) },
    };
  },

  async settle(tender, context) {
    if (tender.settlement && typeof tender.settlement.contractId === "string") return tender.settlement;
    const actor = actorOfOperator(context.operator as never);
    const clock = await clockAt(context.now);
    const activation = activationMetaOf(tender.meta);
    const postings = activation ? await settleActivation(context, activation, actor, clock) : await settleTill(context, tender.meta ?? {}, tender.amount, actor, clock);
    await queuePostings(context.tx, postings.asks);
    return { contractId: postings.contract._id, number: postings.contract.number, postings: postings.asks };
  },

  async reverse(tender, context) {
    const contractId = typeof tender.settlement?.contractId === "string" ? tender.settlement.contractId : null;
    if (!contractId) return;
    const contract = await lockContract(context.tx, contractId);
    const paid = await context.tx
      .select({ id: installmentPayments._id })
      .from(installmentPayments)
      .where(and(eq(installmentPayments.contractId, contract._id), eq(installmentPayments.postedBySale, false)))
      .limit(1);
    if (paid.length) throw new ConflictError(`${contract.number} has payments on it: pay it off or write it off instead of voiding the sale`);
    const asks: PostingAsk[] = [];
    if (contract.feeTotal > 0) {
      const event = await appendEvent(context.tx, { contractId: contract._id, kind: "fee_refunded", amount: contract.feeTotal, key: `fee_void:${contract._id}`, at: context.now, by: { userId: context.operator.id, name: context.operator.name }, data: { void: true } });
      if (event) asks.push({ event: INSTALLMENT_CHARGE_EVENT, id: event });
    }
    await context.tx
      .update(installmentContracts)
      .set({ status: "cancelled", cancelledAt: context.now, closeReason: `${context.sale.number} voided`, balance: 0, nextDueOn: null, daysLate: 0, version: contract.version + 1 })
      .where(eq(installmentContracts._id, contract._id));
    await appendEvent(context.tx, { contractId: contract._id, kind: "cancelled", note: `${context.sale.number} voided`, at: context.now, by: { userId: context.operator.id, name: context.operator.name } });
    await queuePostings(context.tx, asks);
  },
});

/** F1 step 6: the contract activated by its sale, the down payment recorded against it (posted on its own). */
async function settleActivation(context: TenderSettleContext, meta: ActivationMeta, actor: InstallmentActor, clock: InstallmentClock): Promise<{ contract: InstallmentContractRow; asks: PostingAsk[] }> {
  const tx = context.tx;
  const contract = await lockContract(tx, meta.contractId);
  const { contract: active, postings } = await activateContractInTx(tx, contract, String(context.sale._id), actor, clock);
  const due = downPaymentDue(contract, clock.currency);
  const paymentId = newId();
  const method = (MONEY_METHODS as readonly string[]).includes(meta.down.method) ? meta.down.method : "manual";
  await tx.insert(installmentPayments).values({
    _id: paymentId,
    number: await nextInstallmentNumber("payment", "IP-", { column: installmentPayments.number }),
    contractId: contract._id,
    kind: "down_payment",
    amount: due.total,
    method,
    accountId: meta.down.accountId,
    reference: meta.down.reference,
    paidOn: meta.down.paidOn,
    paidAt: new Date(meta.down.paidAt),
    channel: "backoffice",
    principalPart: due.down,
    feePart: due.fee,
    saleId: String(context.sale._id),
    postedBySale: false,
    idempotencyKey: meta.down.idempotencyKey,
    locationId: contract.locationId,
    createdBy: actor.userId,
    createdByName: actor.name.slice(0, 120) || null,
  });
  await tx
    .update(installmentContracts)
    .set({ paidTotal: money(active.paidTotal + due.down + due.fee, clock.currency), depositHeld: due.deposit })
    .where(eq(installmentContracts._id, contract._id));
  await appendEvent(tx, { contractId: contract._id, kind: "payment", amount: due.total, by: actor, at: clock.now, data: { paymentId, down: true, method } });
  return { contract: active, asks: [...postings, { event: INSTALLMENT_PAYMENT_EVENT, id: paymentId }] };
}

/** F2: the contract made at the till from the sale, `current` at once; the down payment is the sale's own tenders. */
async function settleTill(context: TenderSettleContext, meta: Record<string, unknown>, amount: number, actor: InstallmentActor, clock: InstallmentClock): Promise<{ contract: InstallmentContractRow; asks: PostingAsk[] }> {
  const tx: Tx = context.tx;
  const sale = context.sale;
  if (!sale.customerId) throw new ValidationError("Add a customer to sell on installments");
  const [plan] = await tx.select().from(installmentPlans).where(eq(installmentPlans._id, String(meta.planId))).limit(1);
  if (!plan) throw new ValidationError("This installment plan was not found");
  const productIds = [...new Set(sale.lines.map((line) => String(line.productId)))];
  const rows = productIds.length ? await tx.select({ id: products._id, eligible: products.installmentEligible, categoryId: products.categoryId }).from(products).where(inArray(products._id, productIds)) : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const notEligible = sale.lines.filter((line) => !byId.get(String(line.productId))?.eligible);
  if (notEligible.length) throw refused(`${notEligible.length} ${notEligible.length === 1 ? "item cannot" : "items cannot"} be sold on installments`, "INSTALLMENT_NOT_ELIGIBLE", { productIds: notEligible.map((line) => String(line.productId)) });
  const downPayment = money(sale.total - amount, clock.currency);
  const fit = planFit(planViewOf(plan), { goodsTotal: sale.total, downPayment, categoryIds: sale.lines.map((line) => byId.get(String(line.productId))?.categoryId ?? null), channel: "till" }, clock.currency);
  if (!fit.fits) throw refused(`This plan does not fit this sale (${fit.reason})`, "INSTALLMENT_PLAN_DOES_NOT_FIT", { reason: fit.reason, ...fit.values });
  const goods: InstallmentGoodsLineJson[] = sale.lines.map((line) => ({
    productId: String(line.productId),
    variantId: line.variantId ? String(line.variantId) : null,
    name: line.name,
    qty: line.qty,
    unitPrice: line.unitPrice,
    lineDiscount: null,
    lineTotal: money(Number((line as { total?: number }).total ?? line.unitPrice * line.qty), clock.currency),
    serial: Array.isArray((line as { serials?: string[] }).serials) ? ((line as { serials?: string[] }).serials![0] ?? null) : null,
  }));
  const firstDueOn = typeof meta.firstDueOn === "string" && isDay(meta.firstDueOn) && meta.firstDueOn > clock.today ? meta.firstDueOn : defaultFirstDue(clock.today, plan.frequency);
  const contract = await createContractInTx(
    tx,
    {
      plan,
      customerId: String(sale.customerId),
      locationId: String(sale.locationId),
      goods,
      goodsTotal: sale.total,
      downPayment,
      firstDueOn,
      channel: "till",
      signatureFileId: typeof meta.signatureFileId === "string" ? meta.signatureFileId : null,
      signedOnPaper: meta.signedOnPaper === true,
      approvedBy: typeof meta.approvedBy === "string" && isValidId(meta.approvedBy) ? meta.approvedBy : null,
    },
    actor,
    clock,
  );
  if (Array.isArray(meta.checks)) await appendEvent(tx, { contractId: contract._id, kind: "checked", by: actor, at: clock.now, data: { checks: meta.checks, approvedBy: meta.approvedBy ?? null } });
  const { contract: active, postings } = await activateContractInTx(tx, contract, String(sale._id), actor, clock);
  if (downPayment > 0) {
    // The down payment went through the drawer as the sale's tenders: on record here, posted by the sale's journal.
    const other = sale.tenders.find((entry) => (entry.method as string) !== INSTALLMENT_TENDER);
    const method = other && (MONEY_METHODS as readonly string[]).includes(other.method as string) ? (other.method as string) : "manual";
    await tx.insert(installmentPayments).values({
      _id: newId(),
      number: await nextInstallmentNumber("payment", "IP-", { column: installmentPayments.number }),
      contractId: contract._id,
      kind: "down_payment",
      amount: downPayment,
      method,
      accountId: null,
      paidOn: clock.today,
      paidAt: clock.now,
      channel: "till",
      principalPart: downPayment,
      saleId: String(sale._id),
      postedBySale: true,
      idempotencyKey: `sale:${String(sale._id)}:down`,
      locationId: contract.locationId,
      createdBy: actor.userId,
      createdByName: actor.name.slice(0, 120) || null,
    });
    await tx.update(installmentContracts).set({ paidTotal: sumMoney([active.paidTotal, downPayment], clock.currency) }).where(eq(installmentContracts._id, contract._id));
  }
  return { contract: active, asks: postings };
}

registerSaleHooks({
  name: "installments",
  onReturn: {
    async inTransaction({ sale, tx }) {
      const [contract] = await tx
        .select({ number: installmentContracts.number, status: installmentContracts.status })
        .from(installmentContracts)
        .where(eq(installmentContracts.saleId, String(sale._id)))
        .limit(1);
      if (contract && ["current", "late", "defaulted"].includes(contract.status)) {
        throw new ConflictError(`These goods are on installment contract ${contract.number}: pay it off, reschedule it or write it off before a return`);
      }
    },
  },
});

export {};
