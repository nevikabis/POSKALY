import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { GYM_PLAN_KINDS, gymPlanTerms, membershipPlans, products, type GymPlanKind } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { NotFoundError } from "../../api/errors";
import { failIf, idOrNotFound, numberIn, optionalId, problemsBag, READ_GYM, requireAny, WRITE_MEMBERS, type GymViewer } from "../gym-access";

/**
 * BT G Gym & Club (D-779, 09 row 2): what a membership plan is beyond its period (`gym_plan_terms`, one per plan):
 *
 * - **kind**: individual (one member), couple (two), family or corporate (2 to 500 members, the holder counted). A shared
 *   plan's sale makes a group (member-groups.ts): the buyer pays, the members each get the member price.
 * - **lifetime**: no expiry. The holding's end is the far day {@link LIFETIME_ENDS_ON} (the memberships schema keeps an end
 *   date on every holding; nothing ends on it, no reminder reaches it), shown as "Lifetime". The plan's own length stays the
 *   period its revenue is recognised over.
 * - **guests**: how many a member may bring free each calendar month, and the fee beyond (sold at the till as the guest
 *   product; null: no guest beyond the quota). guest-passes.ts reads them.
 *
 * A plan without terms is an individual plan with an end date and no free guests: what memberships always sold.
 */

export const LIFETIME_ENDS_ON = "9999-12-31";
export const isLifetimeEnd = (endsOn: string | null | undefined): boolean => endsOn === LIFETIME_ENDS_ON;

export interface PlanTermsView {
  planId: string;
  planName: string;
  kind: GymPlanKind;
  maxMembers: number;
  lifetime: boolean;
  guestQuotaPerMonth: number;
  guestFee: number | null;
  guestProductId: string | null;
  /** The plan's product price (what a sale charges for it now); null until the plan made its product. */
  price: number | null;
}

const DEFAULT_TERMS = { kind: "individual" as GymPlanKind, maxMembers: 1, lifetime: false, guestQuotaPerMonth: 0, guestFee: null, guestProductId: null };

/** The terms of a plan inside a transaction (the sale hook, a guest pass); the defaults when none were saved. */
export async function termsOfPlan(planId: string, executor: Executor = db): Promise<Omit<PlanTermsView, "planName" | "price"> & { saved: boolean }> {
  const [row] = await executor.select().from(gymPlanTerms).where(eq(gymPlanTerms.planId, planId)).limit(1);
  if (!row) return { planId, ...DEFAULT_TERMS, saved: false };
  return { planId, kind: row.kind, maxMembers: row.maxMembers, lifetime: row.lifetime, guestQuotaPerMonth: row.guestQuotaPerMonth, guestFee: row.guestFee ?? null, guestProductId: row.guestProductId ?? null, saved: true };
}

/** Every membership plan with its terms (the defaults for a plan with none). */
export async function listPlanTerms(viewer: GymViewer): Promise<PlanTermsView[]> {
  requireAny(viewer, [...READ_GYM, "memberships.view"]);
  const rows = await db
    .select({ plan: { id: membershipPlans._id, name: membershipPlans.name }, terms: gymPlanTerms, price: products.price })
    .from(membershipPlans)
    .leftJoin(gymPlanTerms, eq(gymPlanTerms.planId, membershipPlans._id))
    .leftJoin(products, eq(products._id, membershipPlans.productId))
    .orderBy(asc(membershipPlans.name));
  return rows.map((row) => ({
    planId: row.plan.id,
    planName: row.plan.name,
    kind: row.terms?.kind ?? DEFAULT_TERMS.kind,
    maxMembers: row.terms?.maxMembers ?? DEFAULT_TERMS.maxMembers,
    lifetime: row.terms?.lifetime ?? false,
    guestQuotaPerMonth: row.terms?.guestQuotaPerMonth ?? 0,
    guestFee: row.terms?.guestFee ?? null,
    guestProductId: row.terms?.guestProductId ?? null,
    price: row.price ?? null,
  }));
}

export async function readPlanTerms(planId: string, viewer: GymViewer): Promise<PlanTermsView> {
  const id = idOrNotFound(planId, "Membership plan");
  const found = (await listPlanTerms(viewer)).find((row) => row.planId === id);
  if (!found) throw new NotFoundError("Membership plan");
  return found;
}

export interface PlanTermsInput {
  kind: GymPlanKind;
  maxMembers?: number | null;
  lifetime?: boolean;
  guestQuotaPerMonth?: number | null;
  guestFee?: number | string | null;
  guestProductId?: string | null;
}

/** Save a plan's terms (applies to holdings sold from now on). */
export async function savePlanTerms(planId: string, input: PlanTermsInput, viewer: GymViewer): Promise<PlanTermsView> {
  requireAny(viewer, WRITE_MEMBERS);
  const id = idOrNotFound(planId, "Membership plan");
  const { problems, add } = problemsBag();
  if (!(GYM_PLAN_KINDS as readonly string[]).includes(input.kind)) add("kind", "Individual, couple, family or corporate");
  const asked = numberIn(input.maxMembers, "maxMembers", { min: 1, max: 500 }, add);
  const maxMembers = input.kind === "individual" ? 1 : input.kind === "couple" ? 2 : (asked ?? 4);
  if ((input.kind === "family" || input.kind === "corporate") && maxMembers < 2) add("maxMembers", "2 to 500 members");
  const guestQuotaPerMonth = numberIn(input.guestQuotaPerMonth, "guestQuotaPerMonth", { min: 0, max: 100 }, add) ?? 0;
  if (!Number.isInteger(guestQuotaPerMonth)) add("guestQuotaPerMonth", "A whole number");
  const guestFee = numberIn(input.guestFee, "guestFee", { min: 0, max: 1e12 }, add);
  const guestProductId = optionalId(input.guestProductId, "guestProductId", add);
  if (guestFee !== null && guestFee > 0 && !guestProductId) add("guestProductId", "The product a paid guest pass is sold as");
  failIf(problems);
  const [plan] = await db.select({ id: membershipPlans._id }).from(membershipPlans).where(eq(membershipPlans._id, id)).limit(1);
  if (!plan) throw new NotFoundError("Membership plan");
  if (guestProductId) {
    const [product] = await db.select({ id: products._id }).from(products).where(eq(products._id, guestProductId)).limit(1);
    if (!product) failIf({ guestProductId: ["That product was not found"] });
  }
  const values = { kind: input.kind, maxMembers, lifetime: input.lifetime === true, guestQuotaPerMonth, guestFee, guestProductId, updatedAt: new Date() };
  await db.insert(gymPlanTerms).values({ planId: id, ...values }).onConflictDoUpdate({ target: [gymPlanTerms.planId], set: values });
  return readPlanTerms(id, viewer);
}
