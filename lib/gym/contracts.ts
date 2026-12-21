import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, Money, Quantity, Rate } from "@/lib/port-shims/contracts";

/**
 * BT G Gym & Club (D-779; docs/business-types/09-gym-club.md rows 1 to 6). Three type-only features (F1, D-751), a gym's or
 * club's alone; another type's shop is 403 MODULE_DISABLED (CONTRACT_FEATURES):
 *
 * - `gym.*` → `gym.members`: member records and papers (`/api/v1/gym/members`), plan terms (couple, family, corporate,
 *   lifetime, guests: `/plan-terms`), a shared holding's members (`/memberships/:id/group`), transfers, security deposits
 *   (`/deposits`) and plan changes (`/memberships/:id/plan-change`, `/plan-changes`).
 * - `gym.fitness.*` → `gym.fitness`: measurements and the progress chart, workout and diet plans (`/api/v1/gym/fitness/*`).
 * - `gym.club.*` → `gym.club`: guest passes, events and registrations, committees, meetings, votes and applications
 *   (`/api/v1/gym/club/*`).
 *
 * Read with any `gym.*` key; written with `gym.members`, `gym.money`, `gym.fitness`, `gym.club` or `gym.committee`. Money
 * moves through the sale path (a guest fee, a ticket, a transfer fee and a new plan are sold at the till and the sale named)
 * or the gym's own ledger (deposits, a plan change's credit), posted after commit. Another branch's deposit, pass or event is
 * 404; another business's is never seen.
 */

const MEMBER = ["member"] as const;
const READ = ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const Text = (max: number) => z.string().trim().max(max);
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const NumberIn = z.union([z.number(), z.string().trim().regex(/^-?\d+(\.\d+)?$/)]);
const IdParams = z.object({ id: IdSchema });
const CustomerParams = z.object({ customerId: IdSchema });
const MembershipParams = z.object({ membershipId: IdSchema });
const Ref = z.object({ id: z.string(), name: z.string() });

export const GYM_MEMBER_TYPES = ["regular", "student", "corporate", "vip", "trial", "senior", "staff", "honorary", "other"] as const;
export const GYM_MEMBER_STATUSES = ["active", "suspended", "left"] as const;
// Gym & Club fixes (C12).
export const GYM_GENDERS = ["female", "male", "other", "not_said"] as const;
export const GYM_BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
export const GYM_PAPER_KINDS = ["nid", "passport", "birth_certificate", "photo", "medical", "form", "student_id", "employer_letter", "other"] as const;
export const GYM_PLAN_KINDS = ["individual", "couple", "family", "corporate"] as const;
export const GYM_GROUP_RELATIONS = ["holder", "spouse", "partner", "child", "parent", "sibling", "employee", "other"] as const;
export const GYM_DEPOSIT_STATUSES = ["held", "refunded", "forfeited", "settled"] as const;
export const GYM_GUEST_STATUSES = ["free", "due", "paid", "cancelled"] as const;
export const GYM_EVENT_KINDS = ["tournament", "class", "social", "seminar", "trip", "other"] as const;
export const GYM_EVENT_STATUSES = ["open", "closed", "cancelled", "done"] as const;
export const GYM_REGISTRATION_STATUSES = ["registered", "attended", "no_show", "cancelled", "waitlisted"] as const;
export const GYM_COMMITTEE_ROLES = ["president", "vice_president", "secretary", "joint_secretary", "treasurer", "member"] as const;
export const GYM_MEETING_STATUSES = ["scheduled", "held", "cancelled"] as const;
export const GYM_BALLOT_CHOICES = ["yes", "no", "abstain"] as const;
export const GYM_APPLICATION_STATUSES = ["pending", "approved", "rejected", "withdrawn"] as const;

const read = (action: string) => ({ action: `gym:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `gym:${action}:write`, preset: "moderate" as const });
const reader = (action: string) => ({ auth: MEMBER, permission: [...READ] as [string, ...string[]], rateLimit: read(action), tags: ["gym"] as const });
const writer = (action: string, permission: string | [string, ...string[]]) => ({ auth: MEMBER, permission, rateLimit: write(action), tags: ["gym"] as const });

// ------------------------------------------------------------------ member records

const PaperSchema = z.object({
  id: IdSchema,
  kind: z.enum(GYM_PAPER_KINDS),
  title: z.string(),
  fileUrl: z.string().nullable(),
  number: z.string().nullable(),
  expiresOn: Day.nullable(),
  expired: z.boolean(),
  status: z.enum(["active", "removed"]),
});

const MemberSchema = z.object({
  id: IdSchema,
  memberNo: z.string(),
  customer: z.object({ id: IdSchema, name: z.string(), phone: z.string().nullable(), email: z.string().nullable() }),
  memberType: z.enum(GYM_MEMBER_TYPES),
  photoUrl: z.string().nullable(),
  bloodGroup: z.enum(GYM_BLOOD_GROUPS).nullable(),
  occupation: z.string().nullable(),
  birthDate: Day.nullable(),
  gender: z.enum(GYM_GENDERS).nullable(),
  trainer: z.object({ id: IdSchema, name: z.string() }).nullable(),
  emergency: z.object({ name: z.string().nullable(), phone: z.string().nullable(), relation: z.string().nullable() }),
  nominee: z.object({ name: z.string().nullable(), relation: z.string().nullable(), phone: z.string().nullable() }),
  joinedOn: Day,
  medicalNote: z.string().nullable(),
  note: z.string().nullable(),
  status: z.enum(GYM_MEMBER_STATUSES),
  leftOn: Day.nullable(),
  updatedAt: InstantSchema,
});
const MemberDetailSchema = MemberSchema.extend({ papers: z.array(PaperSchema) });

const MemberBody = z.object({
  customerId: IdSchema.optional(),
  memberNo: NullableText(40).describe("Typed by hand; absent: the next from the counter (M00001)."),
  memberType: z.enum(GYM_MEMBER_TYPES).optional(),
  photoUrl: NullableText(1000),
  bloodGroup: z.enum(GYM_BLOOD_GROUPS).nullable().optional(),
  occupation: NullableText(120),
  birthDate: Day.nullable().optional(),
  gender: z.enum(GYM_GENDERS).nullable().optional(),
  trainerUserId: IdSchema.nullable().optional().describe("The member's own trainer (a staff member); null: none."),
  emergencyName: NullableText(200),
  emergencyPhone: NullableText(40),
  emergencyRelation: NullableText(60),
  nomineeName: NullableText(200),
  nomineeRelation: NullableText(60),
  nomineePhone: NullableText(40),
  joinedOn: Day.nullable().optional(),
  medicalNote: NullableText(500),
  note: NullableText(500),
});

export const gymMembersFindContract = defineRoute({
  id: "gym.members.find",
  method: "GET",
  path: "/api/v1/gym/members",
  ...reader("members"),
  querystring: z.object({ q: z.string().trim().max(80).optional(), status: z.enum([...GYM_MEMBER_STATUSES, "all"]).optional(), memberType: z.enum(GYM_MEMBER_TYPES).optional(), gender: z.enum(GYM_GENDERS).optional(), trainerUserId: IdSchema.optional(), limit: z.coerce.number().int().min(1).max(500).optional() }),
  summary: "Members by name, phone or member no.; the viewer's own trainees first",
  response: z.object({ members: z.array(MemberSchema) }),
});

export const gymMemberCreateContract = defineRoute({
  id: "gym.members.create",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/members",
  ...writer("members", "gym.members"),
  body: MemberBody.extend({ customerId: IdSchema }),
  summary: "Make a customer a member",
  description: "One member per customer (409 for a second); a typed member no. is unique in any case (409).",
  response: MemberDetailSchema,
});

// Gym & Club fixes (C16): the staff a member's trainer is picked from (an active account whose role holds `gym.fitness`).
export const gymTrainersContract = defineRoute({
  id: "gym.trainers.list",
  method: "GET",
  path: "/api/v1/gym/trainers",
  ...reader("members"),
  summary: "The staff who may train members",
  response: z.object({ trainers: z.array(z.object({ id: IdSchema, name: z.string() })) }),
});

export const gymMemberGetContract = defineRoute({ id: "gym.members.get", method: "GET", path: "/api/v1/gym/members/:id", ...reader("members"), params: IdParams, summary: "A member's record and papers", response: MemberDetailSchema });

export const gymMemberUpdateContract = defineRoute({ id: "gym.members.update", method: "PUT", path: "/api/v1/gym/members/:id", ...writer("members", "gym.members"), params: IdParams, body: MemberBody, summary: "Change a member's record", response: MemberDetailSchema });

export const gymMemberStatusContract = defineRoute({
  id: "gym.members.status",
  method: "POST",
  path: "/api/v1/gym/members/:id/status",
  ...writer("members", "gym.members"),
  params: IdParams,
  body: z.object({ status: z.enum(GYM_MEMBER_STATUSES) }),
  summary: "Suspend a member, bring them back or mark them left",
  response: MemberDetailSchema,
});

export const gymMemberOfCustomerContract = defineRoute({
  id: "gym.members.ofCustomer",
  method: "GET",
  path: "/api/v1/gym/customers/:customerId/member",
  auth: MEMBER,
  permission: [...READ, "pos.access"],
  rateLimit: read("members"),
  tags: ["gym"],
  params: CustomerParams,
  summary: "The member a customer is (null: not a member)",
  response: z.object({ member: MemberDetailSchema.nullable() }),
});

export const gymPaperAddContract = defineRoute({
  id: "gym.members.paperAdd",
  method: "POST",
  path: "/api/v1/gym/members/:id/papers",
  ...writer("members", "gym.members"),
  params: IdParams,
  body: z.object({ kind: z.enum(GYM_PAPER_KINDS), title: Text(160).min(1), fileUrl: NullableText(1000), number: NullableText(80), expiresOn: Day.nullable().optional() }),
  summary: "Add a paper (NID, medical, form, …) to a member",
  response: MemberDetailSchema,
});

export const gymPaperRemoveContract = defineRoute({ id: "gym.members.paperRemove", method: "POST", path: "/api/v1/gym/papers/:id/remove", ...writer("members", "gym.members"), params: IdParams, summary: "Remove a paper (kept as removed)", response: MemberDetailSchema });

// ------------------------------------------------------------------ plan terms, shared holdings, transfers

const PlanTermsSchema = z.object({
  planId: IdSchema,
  planName: z.string(),
  kind: z.enum(GYM_PLAN_KINDS),
  maxMembers: z.number().int(),
  lifetime: z.boolean(),
  guestQuotaPerMonth: z.number().int(),
  guestFee: Money.nullable(),
  guestProductId: IdSchema.nullable(),
  price: Money.nullable(),
});

export const gymPlanTermsListContract = defineRoute({
  id: "gym.planTerms.list",
  method: "GET",
  path: "/api/v1/gym/plan-terms",
  auth: MEMBER,
  permission: [...READ, "memberships.view"],
  rateLimit: read("plans"),
  tags: ["gym"],
  summary: "Every membership plan with its gym terms",
  response: z.object({ plans: z.array(PlanTermsSchema) }),
});

export const gymPlanTermsSaveContract = defineRoute({
  id: "gym.planTerms.save",
  method: "PUT",
  path: "/api/v1/gym/plan-terms/:planId",
  ...writer("plans", "gym.members"),
  params: z.object({ planId: IdSchema }),
  body: z.object({ kind: z.enum(GYM_PLAN_KINDS), maxMembers: z.number().int().min(1).max(500).nullable().optional(), lifetime: z.boolean().optional(), guestQuotaPerMonth: z.number().int().min(0).max(100).nullable().optional(), guestFee: NumberIn.nullable().optional(), guestProductId: IdSchema.nullable().optional() }),
  summary: "Set a plan as individual, couple, family, corporate or lifetime, and its guests",
  description: "Applies to holdings sold from now on. A guest fee above 0 names the product a guest pass is sold as.",
  response: PlanTermsSchema,
});

const GroupSchema = z.object({
  id: IdSchema,
  membershipId: IdSchema,
  planName: z.string(),
  kind: z.enum(GYM_PLAN_KINDS),
  payer: Ref,
  maxMembers: z.number().int(),
  activeMembers: z.number().int(),
  membership: z.object({ status: z.string(), startsOn: z.string(), endsOn: z.string(), lifetime: z.boolean(), saleId: IdSchema.nullable() }),
  members: z.array(z.object({ id: IdSchema, customerId: IdSchema, customerName: z.string(), relation: z.enum(GYM_GROUP_RELATIONS), addedOn: Day, removedOn: Day.nullable(), status: z.enum(["active", "removed"]) })),
});

export const gymGroupGetContract = defineRoute({ id: "gym.groups.get", method: "GET", path: "/api/v1/gym/memberships/:membershipId/group", ...reader("groups"), params: MembershipParams, summary: "A shared membership's members (404: not shared)", response: GroupSchema });

export const gymGroupsOfCustomerContract = defineRoute({ id: "gym.groups.ofCustomer", method: "GET", path: "/api/v1/gym/customers/:customerId/groups", ...reader("groups"), params: CustomerParams, summary: "The shared memberships a customer pays for or belongs to", response: z.object({ groups: z.array(GroupSchema) }) });

export const gymGroupAddContract = defineRoute({
  id: "gym.groups.add",
  method: "POST",
  path: "/api/v1/gym/memberships/:membershipId/group/members",
  ...writer("groups", "gym.members"),
  params: MembershipParams,
  body: z.object({ customerId: IdSchema, relation: z.enum(GYM_GROUP_RELATIONS).optional() }),
  summary: "Add a member to a shared membership",
  description: "409 `group_full` past the plan's most, `already_member`, `membership_ended`.",
  response: GroupSchema,
});

export const gymGroupRemoveContract = defineRoute({ id: "gym.groups.remove", method: "POST", path: "/api/v1/gym/group-members/:id/remove", ...writer("groups", "gym.members"), params: IdParams, summary: "Take a member off a shared membership", response: GroupSchema });

const TransferSchema = z.object({ id: IdSchema, membershipId: IdSchema, planName: z.string(), from: Ref, to: Ref, reason: z.string(), feeSaleId: IdSchema.nullable(), byName: z.string().nullable(), at: InstantSchema });

export const gymTransfersListContract = defineRoute({
  id: "gym.transfers.list",
  method: "GET",
  path: "/api/v1/gym/transfers",
  ...reader("transfers"),
  querystring: z.object({ membershipId: IdSchema.optional(), customerId: IdSchema.optional() }),
  summary: "Membership transfers (of a holding or a customer)",
  response: z.object({ transfers: z.array(TransferSchema) }),
});

export const gymTransferCreateContract = defineRoute({
  id: "gym.transfers.create",
  method: "POST",
  path: "/api/v1/gym/memberships/:membershipId/transfer",
  ...writer("transfers", "gym.members"),
  idempotency: "optional",
  params: MembershipParams,
  body: z.object({ toCustomerId: IdSchema, reason: Text(500).min(1), feeSaleId: IdSchema.nullable().optional() }),
  summary: "Hand a membership to another customer",
  response: TransferSchema,
});

// ------------------------------------------------------------------ deposits and plan changes

const DepositSchema = z.object({
  id: IdSchema,
  customer: Ref,
  membershipId: IdSchema.nullable(),
  planName: z.string().nullable(),
  purpose: z.string(),
  locationId: IdSchema,
  amount: Money,
  method: z.string(),
  refundedAmount: Money,
  forfeitedAmount: Money,
  heldAmount: Money,
  status: z.enum(GYM_DEPOSIT_STATUSES),
  settledAt: InstantSchema.nullable(),
  createdAt: InstantSchema,
});
const DepositEventSchema = z.object({ id: IdSchema, kind: z.string(), amount: Money, method: z.string().nullable(), note: z.string().nullable(), posted: z.boolean(), at: InstantSchema });

export const gymDepositsFindContract = defineRoute({
  id: "gym.deposits.find",
  method: "GET",
  path: "/api/v1/gym/deposits",
  ...reader("deposits"),
  querystring: z.object({ status: z.enum([...GYM_DEPOSIT_STATUSES, "all"]).optional(), customerId: IdSchema.optional(), q: z.string().trim().max(80).optional(), limit: z.coerce.number().int().min(1).max(1000).optional() }),
  summary: "Deposits held (and settled ones on request)",
  response: z.object({ deposits: z.array(DepositSchema), heldTotal: Money }),
});

export const gymDepositChargeContract = defineRoute({
  id: "gym.deposits.charge",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/deposits",
  ...writer("deposits", "gym.money"),
  idempotency: "optional",
  body: z.object({ customerId: IdSchema, membershipId: IdSchema.nullable().optional(), purpose: Text(160).min(1), amount: NumberIn, method: z.string().trim().min(1).max(40), locationId: IdSchema, registerSessionId: IdSchema.nullable().optional(), requestKey: NullableText(200) }),
  summary: "Take a member's security deposit (a liability, posted after commit)",
  response: DepositSchema,
});

// Gym & Club fixes (B11): the ways a deposit is paid or refunded: every money tender the shop switched on in Settings → Payments.
export const gymPayWaysContract = defineRoute({
  id: "gym.deposits.payWays",
  method: "GET",
  path: "/api/v1/gym/pay-ways",
  ...reader("deposits"),
  summary: "The ways to pay a deposit: the shop's switched-on money tenders",
  response: z.object({ payWays: z.array(z.string()) }),
});

export const gymDepositGetContract = defineRoute({ id: "gym.deposits.get", method: "GET", path: "/api/v1/gym/deposits/:id", ...reader("deposits"), params: IdParams, summary: "A deposit and its ledger rows", response: DepositSchema.extend({ events: z.array(DepositEventSchema) }) });

export const gymDepositRefundContract = defineRoute({
  id: "gym.deposits.refund",
  method: "POST",
  path: "/api/v1/gym/deposits/:id/refund",
  ...writer("deposits", "gym.money"),
  idempotency: "optional",
  params: IdParams,
  body: z.object({ amount: NumberIn.nullable().optional(), method: z.string().trim().max(40).nullable().optional(), registerSessionId: IdSchema.nullable().optional(), note: NullableText(500) }),
  summary: "Give a deposit back (all or part)",
  response: DepositSchema,
});

export const gymDepositForfeitContract = defineRoute({
  id: "gym.deposits.forfeit",
  method: "POST",
  path: "/api/v1/gym/deposits/:id/forfeit",
  ...writer("deposits", "gym.money"),
  idempotency: "optional",
  params: IdParams,
  body: z.object({ amount: NumberIn.nullable().optional(), note: Text(500).min(1) }),
  summary: "Keep a deposit (all or part), saying why",
  response: DepositSchema,
});

const PlanChangeQuoteSchema = z.object({
  membershipId: IdSchema,
  fromPlan: z.object({ id: z.string(), name: z.string(), price: Money.nullable() }),
  toPlan: z.object({ id: z.string(), name: z.string(), price: Money }),
  direction: z.enum(["upgrade", "downgrade", "same"]),
  daysLeft: z.number().int(),
  daysTotal: z.number().int(),
  credit: Money.describe("The unused part, given as store credit."),
  balance: Money.describe("What the new plan still costs after the credit (negative: credit left over)."),
});
const PlanChangeSchema = PlanChangeQuoteSchema.extend({
  id: IdSchema,
  customerId: IdSchema,
  status: z.enum(["credited", "completed"]),
  storeCreditId: z.string().nullable(),
  newMembershipId: IdSchema.nullable(),
  newSaleId: IdSchema.nullable(),
  reason: z.string().nullable(),
  byName: z.string().nullable(),
  at: InstantSchema,
});

export const gymPlanChangeQuoteContract = defineRoute({
  id: "gym.planChanges.quote",
  method: "GET",
  path: "/api/v1/gym/memberships/:membershipId/plan-change",
  ...reader("planChanges"),
  params: MembershipParams,
  querystring: z.object({ toPlanId: IdSchema }),
  summary: "What changing to another plan gives back and costs",
  response: PlanChangeQuoteSchema,
});

export const gymPlanChangeApplyContract = defineRoute({
  id: "gym.planChanges.apply",
  method: "POST",
  path: "/api/v1/gym/memberships/:membershipId/plan-change",
  ...writer("planChanges", "gym.money"),
  idempotency: "optional",
  params: MembershipParams,
  body: z.object({ toPlanId: IdSchema, reason: NullableText(500) }),
  summary: "Change plan: the old membership ends, its unused part becomes store credit",
  description: "Then sell the new plan at the till (the credit pays toward it) and complete the change with that sale. 409 `changed_already`, `lifetime`, `same_plan`, `membership_ended`.",
  response: PlanChangeSchema,
});

export const gymPlanChangeCompleteContract = defineRoute({
  id: "gym.planChanges.complete",
  method: "POST",
  path: "/api/v1/gym/plan-changes/:id/complete",
  ...writer("planChanges", "gym.money"),
  params: IdParams,
  body: z.object({ saleId: IdSchema }),
  summary: "Name the sale that sold the new plan",
  response: PlanChangeSchema,
});

export const gymPlanChangesListContract = defineRoute({
  id: "gym.planChanges.list",
  method: "GET",
  path: "/api/v1/gym/plan-changes",
  ...reader("planChanges"),
  querystring: z.object({ customerId: IdSchema.optional(), status: z.enum(["credited", "completed"]).optional() }),
  summary: "Plan changes, newest first",
  response: z.object({ changes: z.array(PlanChangeSchema) }),
});

// ------------------------------------------------------------------ fitness

const MeasurementSchema = z.object({
  id: IdSchema,
  customerId: IdSchema,
  measuredOn: Day,
  weightKg: Quantity.nullable(),
  heightCm: Quantity.nullable(),
  bmi: Quantity.nullable(),
  bmiCategory: z.enum(["underweight", "normal", "overweight", "obese"]).nullable(),
  bodyFatPercent: Rate.nullable(),
  chestCm: Quantity.nullable(),
  waistCm: Quantity.nullable(),
  hipCm: Quantity.nullable(),
  armCm: Quantity.nullable(),
  thighCm: Quantity.nullable(),
  photoUrls: z.array(z.string()),
  note: z.string().nullable(),
});
const ProgressSchema = z.object({
  field: z.enum(["weightKg", "bmi", "bodyFatPercent", "waistCm", "chestCm", "hipCm", "armCm", "thighCm"]),
  first: z.number().nullable(),
  latest: z.number().nullable(),
  change: z.number().nullable(),
  points: z.array(z.object({ day: Day, value: z.number() })),
});
const Measure = NumberIn.nullable().optional();

export const gymMeasurementsContract = defineRoute({
  id: "gym.fitness.measurements",
  method: "GET",
  path: "/api/v1/gym/fitness/customers/:customerId/measurements",
  ...reader("fitness"),
  params: CustomerParams,
  summary: "A member's measurements and the progress chart's series",
  response: z.object({ measurements: z.array(MeasurementSchema), progress: z.array(ProgressSchema) }),
});

export const gymMeasureContract = defineRoute({
  id: "gym.fitness.measure",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/fitness/customers/:customerId/measurements",
  ...writer("fitness", "gym.fitness"),
  params: CustomerParams,
  body: z.object({ measuredOn: Day.nullable().optional(), weightKg: Measure, heightCm: Measure, bodyFatPercent: Measure, chestCm: Measure, waistCm: Measure, hipCm: Measure, armCm: Measure, thighCm: Measure, photoUrls: z.array(z.string().max(1000)).max(8).optional(), note: NullableText(500) }),
  summary: "Record a measurement (BMI worked out; height carried from the last one)",
  response: MeasurementSchema,
});

export const gymMeasurementRemoveContract = defineRoute({ id: "gym.fitness.measurementRemove", method: "POST", path: "/api/v1/gym/fitness/measurements/:id/remove", ...writer("fitness", "gym.fitness"), params: IdParams, summary: "Remove a wrong measurement", response: z.object({ id: IdSchema }) });

const ExerciseBody = z.object({ dayLabel: Text(40), exercise: Text(160).min(1), sets: z.number().int().min(1).max(50), reps: Text(40).min(1), weightKg: NumberIn.nullable().optional(), restSeconds: z.number().int().min(0).max(3600).nullable().optional(), note: NullableText(300) });
const WorkoutSchema = z.object({
  id: IdSchema,
  customerId: IdSchema,
  name: z.string(),
  goal: z.string().nullable(),
  trainer: Ref.nullable(),
  startsOn: Day,
  endsOn: Day.nullable(),
  note: z.string().nullable(),
  status: z.enum(["active", "ended"]),
  exercises: z.array(z.object({ id: IdSchema, dayLabel: z.string(), position: z.number().int(), exercise: z.string(), sets: z.number().int(), reps: z.string(), weightKg: Quantity.nullable(), restSeconds: z.number().int().nullable(), note: z.string().nullable() })),
});
const WorkoutBody = z.object({ name: Text(160).min(1), goal: NullableText(300), trainerId: IdSchema.nullable().optional(), startsOn: Day.nullable().optional(), endsOn: Day.nullable().optional(), note: NullableText(1000), replaceActive: z.boolean().optional(), exercises: z.array(ExerciseBody).max(120) });

export const gymWorkoutsContract = defineRoute({ id: "gym.fitness.workouts", method: "GET", path: "/api/v1/gym/fitness/customers/:customerId/workouts", ...reader("fitness"), params: CustomerParams, summary: "A member's workout plans (active first)", response: z.object({ plans: z.array(WorkoutSchema) }) });
export const gymWorkoutCreateContract = defineRoute({ id: "gym.fitness.workoutCreate", method: "POST", status: 201, path: "/api/v1/gym/fitness/customers/:customerId/workouts", ...writer("fitness", "gym.fitness"), params: CustomerParams, body: WorkoutBody, summary: "Write a workout plan", response: WorkoutSchema });
export const gymWorkoutUpdateContract = defineRoute({ id: "gym.fitness.workoutUpdate", method: "PUT", path: "/api/v1/gym/fitness/workouts/:id", ...writer("fitness", "gym.fitness"), params: IdParams, body: WorkoutBody, summary: "Change a workout plan (its exercises replaced whole)", response: WorkoutSchema });
export const gymWorkoutEndContract = defineRoute({ id: "gym.fitness.workoutEnd", method: "POST", path: "/api/v1/gym/fitness/workouts/:id/end", ...writer("fitness", "gym.fitness"), params: IdParams, summary: "End a workout plan", response: WorkoutSchema });

const MealSchema = z.object({ time: z.string().nullable(), label: z.string(), items: z.string(), calories: z.number().int().nullable() });
const DietSchema = z.object({ id: IdSchema, customerId: IdSchema, name: z.string(), caloriesTarget: z.number().int().nullable(), proteinGrams: z.number().int().nullable(), startsOn: Day, endsOn: Day.nullable(), meals: z.array(MealSchema), mealCalories: z.number(), note: z.string().nullable(), status: z.enum(["active", "ended"]) });
const DietBody = z.object({
  name: Text(160).min(1),
  caloriesTarget: z.number().int().min(300).max(10000).nullable().optional(),
  proteinGrams: z.number().int().min(0).max(1000).nullable().optional(),
  startsOn: Day.nullable().optional(),
  endsOn: Day.nullable().optional(),
  note: NullableText(1000),
  replaceActive: z.boolean().optional(),
  meals: z.array(z.object({ time: NullableText(5), label: Text(60).min(1), items: Text(500).min(1), calories: z.number().int().min(0).max(5000).nullable().optional() })).max(12),
});

export const gymDietsContract = defineRoute({ id: "gym.fitness.diets", method: "GET", path: "/api/v1/gym/fitness/customers/:customerId/diets", ...reader("fitness"), params: CustomerParams, summary: "A member's diet plans (active first)", response: z.object({ plans: z.array(DietSchema) }) });
export const gymDietCreateContract = defineRoute({ id: "gym.fitness.dietCreate", method: "POST", status: 201, path: "/api/v1/gym/fitness/customers/:customerId/diets", ...writer("fitness", "gym.fitness"), params: CustomerParams, body: DietBody, summary: "Write a diet plan", response: DietSchema });
export const gymDietUpdateContract = defineRoute({ id: "gym.fitness.dietUpdate", method: "PUT", path: "/api/v1/gym/fitness/diets/:id", ...writer("fitness", "gym.fitness"), params: IdParams, body: DietBody, summary: "Change a diet plan", response: DietSchema });
export const gymDietEndContract = defineRoute({ id: "gym.fitness.dietEnd", method: "POST", path: "/api/v1/gym/fitness/diets/:id/end", ...writer("fitness", "gym.fitness"), params: IdParams, summary: "End a diet plan", response: DietSchema });

// ------------------------------------------------------------------ guests and events

const GuestPassSchema = z.object({ id: IdSchema, host: Ref, membershipId: IdSchema.nullable(), guestName: z.string(), guestPhone: z.string().nullable(), visitOn: Day, locationId: IdSchema, fee: Money, saleId: IdSchema.nullable(), status: z.enum(GYM_GUEST_STATUSES), note: z.string().nullable(), createdAt: InstantSchema });
const GuestQuotaSchema = z.object({ membershipId: IdSchema, planName: z.string(), quota: z.number().int(), used: z.number().int(), left: z.number().int(), fee: Money.nullable(), guestProductId: IdSchema.nullable() });

export const gymGuestsContract = defineRoute({
  id: "gym.club.guests",
  method: "GET",
  path: "/api/v1/gym/club/guests",
  ...reader("guests"),
  querystring: z.object({ day: Day.optional(), from: Day.optional(), to: Day.optional(), hostCustomerId: IdSchema.optional(), status: z.enum(GYM_GUEST_STATUSES).optional() }),
  summary: "Guest passes by day, period or host",
  response: z.object({ passes: z.array(GuestPassSchema) }),
});

export const gymGuestQuotaContract = defineRoute({
  id: "gym.club.guestQuota",
  method: "GET",
  path: "/api/v1/gym/club/guests/quota",
  ...reader("guests"),
  querystring: z.object({ hostCustomerId: IdSchema, day: Day.optional() }),
  summary: "What a member may still bring this month (null: no active membership)",
  response: z.object({ quota: GuestQuotaSchema.nullable() }),
});

export const gymGuestIssueContract = defineRoute({
  id: "gym.club.guestIssue",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/club/guests",
  ...writer("guests", "gym.club"),
  body: z.object({ hostCustomerId: IdSchema, guestName: Text(200).min(1), guestPhone: NullableText(40), visitOn: Day.nullable().optional(), locationId: IdSchema, note: NullableText(300) }),
  summary: "Give a member's guest a pass (free within the quota, else due)",
  description: "409 `not_member` (no active membership that day), `guest_quota` (the quota used and no fee beyond).",
  response: GuestPassSchema,
});

export const gymGuestPayContract = defineRoute({ id: "gym.club.guestPay", method: "POST", path: "/api/v1/gym/club/guests/:id/pay", ...writer("guests", "gym.club"), params: IdParams, body: z.object({ saleId: IdSchema }), summary: "A due pass paid by the till's sale of the guest product", response: GuestPassSchema });
export const gymGuestCancelContract = defineRoute({ id: "gym.club.guestCancel", method: "POST", path: "/api/v1/gym/club/guests/:id/cancel", ...writer("guests", "gym.club"), params: IdParams, summary: "Cancel a guest pass (a paid one is returned at the till)", response: GuestPassSchema });

const EventSchema = z.object({
  id: IdSchema,
  name: z.string(),
  kind: z.enum(GYM_EVENT_KINDS),
  code: z.string(),
  startsAt: InstantSchema,
  endsAt: InstantSchema.nullable(),
  locationId: IdSchema,
  venue: z.string().nullable(),
  capacity: z.number().int(),
  registeredCount: z.number().int(),
  placesLeft: z.number().int(),
  memberFee: Money,
  guestFee: Money.nullable(),
  ticketProductId: IdSchema.nullable(),
  description: z.string().nullable(),
  status: z.enum(GYM_EVENT_STATUSES),
});
const RegistrationSchema = z.object({
  id: IdSchema,
  eventId: IdSchema,
  customer: Ref.nullable(),
  guestName: z.string().nullable(),
  guestPhone: z.string().nullable(),
  ticketNo: z.string(),
  fee: Money,
  saleId: IdSchema.nullable(),
  paid: z.boolean(),
  status: z.enum(GYM_REGISTRATION_STATUSES),
  attendedAt: InstantSchema.nullable(),
});
const EventBody = z.object({
  name: Text(200).min(1),
  kind: z.enum(GYM_EVENT_KINDS).optional(),
  code: Text(20).min(1),
  startsAt: z.string().min(1),
  endsAt: z.string().nullable().optional(),
  locationId: IdSchema,
  venue: NullableText(200),
  capacity: z.number().int().min(1).max(100000),
  memberFee: NumberIn.nullable().optional(),
  guestFee: NumberIn.nullable().optional(),
  ticketProductId: IdSchema.nullable().optional(),
  description: NullableText(1000),
});

export const gymEventsContract = defineRoute({ id: "gym.club.events", method: "GET", path: "/api/v1/gym/club/events", ...reader("events"), querystring: z.object({ status: z.enum([...GYM_EVENT_STATUSES, "all"]).optional(), upcoming: z.coerce.boolean().optional() }), summary: "Events", response: z.object({ events: z.array(EventSchema) }) });
export const gymEventCreateContract = defineRoute({ id: "gym.club.eventCreate", method: "POST", status: 201, path: "/api/v1/gym/club/events", ...writer("events", "gym.club"), body: EventBody, summary: "Set up an event", response: EventSchema });
export const gymEventGetContract = defineRoute({ id: "gym.club.eventGet", method: "GET", path: "/api/v1/gym/club/events/:id", ...reader("events"), params: IdParams, summary: "An event and its registrations", response: EventSchema.extend({ registrations: z.array(RegistrationSchema) }) });
export const gymEventUpdateContract = defineRoute({ id: "gym.club.eventUpdate", method: "PUT", path: "/api/v1/gym/club/events/:id", ...writer("events", "gym.club"), params: IdParams, body: EventBody, summary: "Change an event (never below the places taken)", response: EventSchema });
export const gymEventStatusContract = defineRoute({ id: "gym.club.eventStatus", method: "POST", path: "/api/v1/gym/club/events/:id/status", ...writer("events", "gym.club"), params: IdParams, body: z.object({ status: z.enum(GYM_EVENT_STATUSES) }), summary: "Open, close, cancel or finish an event", response: EventSchema });
export const gymRegisterContract = defineRoute({
  id: "gym.club.register",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/club/events/:id/registrations",
  ...writer("events", "gym.club"),
  idempotency: "optional",
  params: IdParams,
  body: z.object({ customerId: IdSchema.nullable().optional(), guestName: NullableText(200), guestPhone: NullableText(40), waitlist: z.boolean().optional().describe("Gym & Club fixes (F25): put the person on the waiting list when the event is full.") }),
  summary: "Register a member or a guest (a ticket no. given), or put them on a full event's waiting list",
  description: "409 `event_full` (without `waitlist`), `event_closed`, `members_only`, `already_registered`. A cancellation moves the first on the waiting list in.",
  response: RegistrationSchema,
});
export const gymRegistrationPayContract = defineRoute({ id: "gym.club.registrationPay", method: "POST", path: "/api/v1/gym/club/registrations/:id/pay", ...writer("events", "gym.club"), params: IdParams, body: z.object({ saleId: IdSchema }), summary: "A ticket paid by the till's sale", response: RegistrationSchema });
export const gymAttendanceContract = defineRoute({ id: "gym.club.attendance", method: "POST", path: "/api/v1/gym/club/registrations/:id/attendance", ...writer("events", "gym.club"), params: IdParams, body: z.object({ status: z.enum(["attended", "no_show", "registered"]) }), summary: "Mark attendance at the door", response: RegistrationSchema });
export const gymRegistrationCancelContract = defineRoute({ id: "gym.club.registrationCancel", method: "POST", path: "/api/v1/gym/club/registrations/:id/cancel", ...writer("events", "gym.club"), params: IdParams, summary: "Give a place back", response: RegistrationSchema });

// ------------------------------------------------------------------ committee, meetings, votes, applications

const CommitteeSchema = z.object({
  id: IdSchema,
  name: z.string(),
  termStartsOn: Day,
  termEndsOn: Day,
  status: z.enum(["active", "ended"]),
  note: z.string().nullable(),
  members: z.array(z.object({ id: IdSchema, customerId: IdSchema, name: z.string(), role: z.enum(GYM_COMMITTEE_ROLES), status: z.enum(["active", "removed"]) })),
});
const CommitteeBody = z.object({ name: Text(160).min(1), termStartsOn: Day, termEndsOn: Day, note: NullableText(500) });
const VoteSchema = z.object({ id: IdSchema, motion: z.string(), applicationId: IdSchema.nullable(), status: z.enum(["open", "passed", "failed"]), yes: z.number().int(), no: z.number().int(), abstain: z.number().int(), ballots: z.array(z.object({ committeeMemberId: IdSchema, choice: z.enum(GYM_BALLOT_CHOICES) })), closedAt: InstantSchema.nullable() });
const MeetingSchema = z.object({ id: IdSchema, committeeId: IdSchema, title: z.string(), heldOn: Day, agenda: z.string().nullable(), minutes: z.string().nullable(), status: z.enum(GYM_MEETING_STATUSES), votes: z.array(VoteSchema) });
const MeetingBody = z.object({ title: Text(200).min(1), heldOn: Day, agenda: NullableText(2000), minutes: NullableText(8000), status: z.enum(GYM_MEETING_STATUSES).optional() });

export const gymCommitteesContract = defineRoute({ id: "gym.club.committees", method: "GET", path: "/api/v1/gym/club/committees", ...reader("committee"), summary: "Committees and their members", response: z.object({ committees: z.array(CommitteeSchema) }) });
export const gymCommitteeCreateContract = defineRoute({ id: "gym.club.committeeCreate", method: "POST", status: 201, path: "/api/v1/gym/club/committees", ...writer("committee", "gym.committee"), body: CommitteeBody, summary: "Set up a committee for a term", response: CommitteeSchema });
export const gymCommitteeUpdateContract = defineRoute({ id: "gym.club.committeeUpdate", method: "PUT", path: "/api/v1/gym/club/committees/:id", ...writer("committee", "gym.committee"), params: IdParams, body: CommitteeBody, summary: "Change a committee", response: CommitteeSchema });
export const gymCommitteeEndContract = defineRoute({ id: "gym.club.committeeEnd", method: "POST", path: "/api/v1/gym/club/committees/:id/end", ...writer("committee", "gym.committee"), params: IdParams, summary: "End a committee's term", response: CommitteeSchema });
export const gymCommitteeMemberAddContract = defineRoute({ id: "gym.club.committeeMemberAdd", method: "POST", path: "/api/v1/gym/club/committees/:id/members", ...writer("committee", "gym.committee"), params: IdParams, body: z.object({ customerId: IdSchema, role: z.enum(GYM_COMMITTEE_ROLES).optional() }), summary: "Put a member on the committee", response: CommitteeSchema });
export const gymCommitteeMemberRemoveContract = defineRoute({ id: "gym.club.committeeMemberRemove", method: "POST", path: "/api/v1/gym/club/committee-members/:id/remove", ...writer("committee", "gym.committee"), params: IdParams, summary: "Take a member off the committee", response: CommitteeSchema });
export const gymMeetingsContract = defineRoute({ id: "gym.club.meetings", method: "GET", path: "/api/v1/gym/club/committees/:id/meetings", ...reader("committee"), params: IdParams, summary: "A committee's meetings and votes", response: z.object({ meetings: z.array(MeetingSchema) }) });
export const gymMeetingCreateContract = defineRoute({ id: "gym.club.meetingCreate", method: "POST", status: 201, path: "/api/v1/gym/club/meetings", ...writer("committee", "gym.committee"), body: MeetingBody.extend({ committeeId: IdSchema }), summary: "Call a meeting", response: MeetingSchema });
export const gymMeetingUpdateContract = defineRoute({ id: "gym.club.meetingUpdate", method: "PUT", path: "/api/v1/gym/club/meetings/:id", ...writer("committee", "gym.committee"), params: IdParams, body: MeetingBody, summary: "Change a meeting (its minutes, held or cancelled)", response: MeetingSchema });
export const gymVoteOpenContract = defineRoute({ id: "gym.club.voteOpen", method: "POST", path: "/api/v1/gym/club/meetings/:id/votes", ...writer("committee", "gym.committee"), params: IdParams, body: z.object({ motion: Text(500).min(1), applicationId: IdSchema.nullable().optional() }), summary: "Put a motion to the vote (on an application: decides it when closed)", response: MeetingSchema });
export const gymBallotContract = defineRoute({ id: "gym.club.ballot", method: "POST", path: "/api/v1/gym/club/votes/:id/ballots", ...writer("committee", "gym.committee"), params: IdParams, body: z.object({ committeeMemberId: IdSchema, choice: z.enum(GYM_BALLOT_CHOICES) }), summary: "A committee member's ballot (changed until the vote closes)", response: MeetingSchema });
export const gymVoteCloseContract = defineRoute({ id: "gym.club.voteClose", method: "POST", path: "/api/v1/gym/club/votes/:id/close", ...writer("committee", "gym.committee"), params: IdParams, summary: "Close a vote: passed when yes beats no", response: MeetingSchema });

const ApplicationSchema = z.object({
  id: IdSchema,
  applicantName: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  customerId: IdSchema.nullable(),
  memberType: z.enum(GYM_MEMBER_TYPES),
  plan: Ref.nullable(),
  proposedBy: Ref.nullable(),
  secondedBy: Ref.nullable(),
  note: z.string().nullable(),
  status: z.enum(GYM_APPLICATION_STATUSES),
  decidedAt: InstantSchema.nullable(),
  decisionNote: z.string().nullable(),
  memberId: IdSchema.nullable(),
  createdAt: InstantSchema,
});

export const gymApplicationsContract = defineRoute({ id: "gym.club.applications", method: "GET", path: "/api/v1/gym/club/applications", ...reader("applications"), querystring: z.object({ status: z.enum([...GYM_APPLICATION_STATUSES, "all"]).optional() }), summary: "Membership applications (pending unless asked)", response: z.object({ applications: z.array(ApplicationSchema) }) });
export const gymApplicationSubmitContract = defineRoute({
  id: "gym.club.applicationSubmit",
  method: "POST",
  status: 201,
  path: "/api/v1/gym/club/applications",
  auth: MEMBER,
  permission: ["gym.club", "gym.members"],
  rateLimit: write("applications"),
  tags: ["gym"],
  body: z.object({ applicantName: Text(200).min(1), phone: NullableText(40), email: NullableText(200), customerId: IdSchema.nullable().optional(), memberType: z.enum(GYM_MEMBER_TYPES).optional(), planId: IdSchema.nullable().optional(), proposedByCustomerId: IdSchema.nullable().optional(), secondedByCustomerId: IdSchema.nullable().optional(), note: NullableText(1000) }),
  summary: "Take a membership application (proposed and seconded by active members)",
  response: ApplicationSchema,
});
export const gymApplicationGetContract = defineRoute({ id: "gym.club.applicationGet", method: "GET", path: "/api/v1/gym/club/applications/:id", ...reader("applications"), params: IdParams, summary: "An application", response: ApplicationSchema });
export const gymApplicationDecideContract = defineRoute({
  id: "gym.club.applicationDecide",
  method: "POST",
  path: "/api/v1/gym/club/applications/:id/decide",
  ...writer("applications", "gym.committee"),
  params: IdParams,
  body: z.object({ decision: z.enum(["approve", "reject"]), customerId: IdSchema.nullable().optional(), note: NullableText(500) }),
  summary: "Approve (the applicant becomes a member) or refuse",
  response: ApplicationSchema,
});
export const gymApplicationWithdrawContract = defineRoute({ id: "gym.club.applicationWithdraw", method: "POST", path: "/api/v1/gym/club/applications/:id/withdraw", auth: MEMBER, permission: ["gym.club", "gym.members", "gym.committee"], rateLimit: write("applications"), tags: ["gym"], params: IdParams, summary: "Withdraw a pending application", response: ApplicationSchema });

/** BT G Gym & Club's contracts. */
export const GYM_CONTRACTS = [
  gymMembersFindContract,
  gymTrainersContract,
  gymPayWaysContract,
  gymMemberCreateContract,
  gymMemberGetContract,
  gymMemberUpdateContract,
  gymMemberStatusContract,
  gymMemberOfCustomerContract,
  gymPaperAddContract,
  gymPaperRemoveContract,
  gymPlanTermsListContract,
  gymPlanTermsSaveContract,
  gymGroupGetContract,
  gymGroupsOfCustomerContract,
  gymGroupAddContract,
  gymGroupRemoveContract,
  gymTransfersListContract,
  gymTransferCreateContract,
  gymDepositsFindContract,
  gymDepositChargeContract,
  gymDepositGetContract,
  gymDepositRefundContract,
  gymDepositForfeitContract,
  gymPlanChangeQuoteContract,
  gymPlanChangeApplyContract,
  gymPlanChangeCompleteContract,
  gymPlanChangesListContract,
  gymMeasurementsContract,
  gymMeasureContract,
  gymMeasurementRemoveContract,
  gymWorkoutsContract,
  gymWorkoutCreateContract,
  gymWorkoutUpdateContract,
  gymWorkoutEndContract,
  gymDietsContract,
  gymDietCreateContract,
  gymDietUpdateContract,
  gymDietEndContract,
  gymGuestsContract,
  gymGuestQuotaContract,
  gymGuestIssueContract,
  gymGuestPayContract,
  gymGuestCancelContract,
  gymEventsContract,
  gymEventCreateContract,
  gymEventGetContract,
  gymEventUpdateContract,
  gymEventStatusContract,
  gymRegisterContract,
  gymRegistrationPayContract,
  gymAttendanceContract,
  gymRegistrationCancelContract,
  gymCommitteesContract,
  gymCommitteeCreateContract,
  gymCommitteeUpdateContract,
  gymCommitteeEndContract,
  gymCommitteeMemberAddContract,
  gymCommitteeMemberRemoveContract,
  gymMeetingsContract,
  gymMeetingCreateContract,
  gymMeetingUpdateContract,
  gymVoteOpenContract,
  gymBallotContract,
  gymVoteCloseContract,
  gymApplicationsContract,
  gymApplicationSubmitContract,
  gymApplicationGetContract,
  gymApplicationDecideContract,
  gymApplicationWithdrawContract,
] as const;
