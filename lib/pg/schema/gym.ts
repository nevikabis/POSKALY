import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, qty, rate, timestamps , table } from "../columns";
import { users as staff } from "./identity";
import { membershipPlans, memberships } from "./memberships";
import { customers } from "./parties";
import { products } from "./catalog";

/**
 * BT G Gym & Club (D-779; docs/business-types/09-gym-club.md). Three type-only features (F1, D-751), a gym's or club's alone:
 *
 * `gym.members` (rows 1 to 3 of 09):
 * - `gym_members`: a customer as a member: member no. (taken in the transaction, `M00001`), photo, emergency contact, blood
 *   group, occupation, membership type (student, corporate, VIP, trial, …), the nominee. One per customer. Left, never deleted.
 * - `gym_member_papers`: a member's papers (NID, photo, medical, form, …) as a file with its expiry. Removed is `removed`.
 * - `gym_plan_terms`: what a membership plan is beyond its period: individual, couple, family or corporate (with its most
 *   members), lifetime (no expiry), the guests a member may bring a month and the fee beyond. One per plan.
 * - `gym_member_groups` and `gym_group_members`: a couple's, family's or company's membership: the holding, who paid (a
 *   company buyer), and each member (their own member pricing, D-779). A member removed is `removed`.
 * - `gym_transfers`: a membership handed to another customer (append-only history).
 * - `gym_deposits`: a member's security deposit, a liability until refunded or kept; `gym_money_events` is the append-only
 *   ledger every money move of this feature writes (deposit charge, refund, forfeit; a plan change's credit), each posted
 *   once by the accounting job (`gym_money:<event>`) after the transaction commits.
 * - `gym_plan_changes`: an upgrade or downgrade: the unused part of the old membership given as store credit, the new plan
 *   then sold at the till through the sale path, the change completed when its sale is linked.
 *
 * `gym.fitness` (row 4): `gym_measurements` (weight, height, BMI, body fat, girths, photos), `gym_workout_plans` and
 * `gym_workout_exercises` (exercises with sets and reps by day), `gym_diet_plans` (meals as JSON).
 *
 * `gym.club` (rows 5 and 6): `gym_guest_passes` (a member's guest, within the plan's quota or for a fee sold at the till),
 * `gym_events` and `gym_event_registrations` (capacity, ticket no., fee through a sale, attendance), `gym_committees`,
 * `gym_committee_members`, `gym_meetings`, `gym_votes` and `gym_vote_ballots` (one ballot per committee member), and
 * `gym_member_applications` (proposed, seconded, approved into a member or refused).
 */

export const GYM_MEMBER_TYPES = ["regular", "student", "corporate", "vip", "trial", "senior", "staff", "honorary", "other"] as const;
export type GymMemberType = (typeof GYM_MEMBER_TYPES)[number];
// Gym & Club fixes (C12): a member's gender, for ladies' hours; `not_said` when they did not say.
export const GYM_GENDERS = ["female", "male", "other", "not_said"] as const;
export type GymGender = (typeof GYM_GENDERS)[number];
export const GYM_MEMBER_STATUSES = ["active", "suspended", "left"] as const;
export type GymMemberStatus = (typeof GYM_MEMBER_STATUSES)[number];
export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];
export const GYM_PAPER_KINDS = ["nid", "passport", "birth_certificate", "photo", "medical", "form", "student_id", "employer_letter", "other"] as const;
export type GymPaperKind = (typeof GYM_PAPER_KINDS)[number];
export const GYM_ROW_STATUSES = ["active", "removed"] as const;
export type GymRowStatus = (typeof GYM_ROW_STATUSES)[number];
export const GYM_PLAN_KINDS = ["individual", "couple", "family", "corporate"] as const;
export type GymPlanKind = (typeof GYM_PLAN_KINDS)[number];
export const GYM_GROUP_RELATIONS = ["holder", "spouse", "partner", "child", "parent", "sibling", "employee", "other"] as const;
export type GymGroupRelation = (typeof GYM_GROUP_RELATIONS)[number];
export const GYM_DEPOSIT_STATUSES = ["held", "refunded", "forfeited", "settled"] as const;
export type GymDepositStatus = (typeof GYM_DEPOSIT_STATUSES)[number];
export const GYM_MONEY_EVENT_KINDS = ["deposit_charge", "deposit_refund", "deposit_forfeit", "change_credit"] as const;
export type GymMoneyEventKind = (typeof GYM_MONEY_EVENT_KINDS)[number];
export const GYM_PLAN_CHANGE_DIRECTIONS = ["upgrade", "downgrade", "same"] as const;
export type GymPlanChangeDirection = (typeof GYM_PLAN_CHANGE_DIRECTIONS)[number];
export const GYM_PLAN_CHANGE_STATUSES = ["credited", "completed"] as const;
export type GymPlanChangeStatus = (typeof GYM_PLAN_CHANGE_STATUSES)[number];
export const GYM_PLAN_STATUSES = ["active", "ended"] as const;
export type GymPlanStatus = (typeof GYM_PLAN_STATUSES)[number];
export const GYM_GUEST_STATUSES = ["free", "due", "paid", "cancelled"] as const;
export type GymGuestStatus = (typeof GYM_GUEST_STATUSES)[number];
export const GYM_EVENT_KINDS = ["tournament", "class", "social", "seminar", "trip", "other"] as const;
export type GymEventKind = (typeof GYM_EVENT_KINDS)[number];
export const GYM_EVENT_STATUSES = ["open", "closed", "cancelled", "done"] as const;
export type GymEventStatus = (typeof GYM_EVENT_STATUSES)[number];
// Gym & Club fixes (F25): `waitlisted` waits for a place of a full event; a cancellation moves the first one in.
export const GYM_REGISTRATION_STATUSES = ["registered", "attended", "no_show", "cancelled", "waitlisted"] as const;
export type GymRegistrationStatus = (typeof GYM_REGISTRATION_STATUSES)[number];
export const GYM_COMMITTEE_ROLES = ["president", "vice_president", "secretary", "joint_secretary", "treasurer", "member"] as const;
export type GymCommitteeRole = (typeof GYM_COMMITTEE_ROLES)[number];
export const GYM_MEETING_STATUSES = ["scheduled", "held", "cancelled"] as const;
export type GymMeetingStatus = (typeof GYM_MEETING_STATUSES)[number];
export const GYM_VOTE_STATUSES = ["open", "passed", "failed"] as const;
export type GymVoteStatus = (typeof GYM_VOTE_STATUSES)[number];
export const GYM_BALLOT_CHOICES = ["yes", "no", "abstain"] as const;
export type GymBallotChoice = (typeof GYM_BALLOT_CHOICES)[number];
export const GYM_APPLICATION_STATUSES = ["pending", "approved", "rejected", "withdrawn"] as const;
export type GymApplicationStatus = (typeof GYM_APPLICATION_STATUSES)[number];

/** A meal of a diet plan. */
export interface GymMealJson {
  time: string | null;
  label: string;
  items: string;
  calories: number | null;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value.replace(/'/g, "''")}'`).join(", "))})`;
const nullOrOneOf = (column: unknown, values: readonly string[]) => sql`${column} is null or ${column} in (${sql.raw(values.map((value) => `'${value.replace(/'/g, "''")}'`).join(", "))})`;

// ------------------------------------------------------------------ gym.members

export const gymMembers = table(
  "gym_members",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    memberNo: varchar({ length: 40 }).notNull(),
    memberType: text().$type<GymMemberType>().notNull().default("regular"),
    photoUrl: varchar({ length: 1000 }),
    bloodGroup: text().$type<BloodGroup>(),
    occupation: varchar({ length: 120 }),
    birthDate: date({ mode: "string" }),
    /** Gym & Club fixes (C12): null until asked. */
    gender: text().$type<GymGender>(),
    /** Gym & Club fixes (C16): the member's own trainer, a staff member (personal training stays a package of sessions). */
    trainerUserId: idRef(),
    emergencyName: varchar({ length: 200 }),
    emergencyPhone: varchar({ length: 40 }),
    emergencyRelation: varchar({ length: 60 }),
    /** Row 6: who receives the member's rights (a club's share, a refundable bond) on their death. */
    nomineeName: varchar({ length: 200 }),
    nomineeRelation: varchar({ length: 60 }),
    nomineePhone: varchar({ length: 40 }),
    joinedOn: date({ mode: "string" }).notNull(),
    medicalNote: varchar({ length: 500 }),
    note: varchar({ length: 500 }),
    status: text().$type<GymMemberStatus>().notNull().default("active"),
    leftOn: date({ mode: "string" }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_members_customer_id_key").on(t.customerId),
    uniqueIndex("gym_members_member_no_key").on(sql`lower(${t.memberNo})`),
    index("gym_members_status_idx").on(t.status, t.memberType),
    index("gym_members_trainer_idx").on(t.trainerUserId).where(sql`${t.trainerUserId} is not null`),
    check("gym_members_gender_check", nullOrOneOf(t.gender, GYM_GENDERS)),
    check("gym_members_type_check", oneOf(t.memberType, GYM_MEMBER_TYPES)),
    check("gym_members_status_check", oneOf(t.status, GYM_MEMBER_STATUSES)),
    check("gym_members_blood_group_check", nullOrOneOf(t.bloodGroup, BLOOD_GROUPS)),
    check("gym_members_left_check", sql`(${t.status} = 'left') = (${t.leftOn} is not null)`),
    check("gym_members_member_no_check", sql`btrim(${t.memberNo}) <> ''`),
    foreignKey({ name: "gym_members_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "gym_members_trainer_user_id_fkey", columns: [t.trainerUserId], foreignColumns: [staff.id] }),
  ],
);

export const gymMemberPapers = table(
  "gym_member_papers",
  {
    _id: idPk(),
    memberId: idRef().notNull(),
    kind: text().$type<GymPaperKind>().notNull(),
    title: varchar({ length: 160 }).notNull(),
    fileUrl: varchar({ length: 1000 }),
    number: varchar({ length: 80 }),
    expiresOn: date({ mode: "string" }),
    status: text().$type<GymRowStatus>().notNull().default("active"),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("gym_member_papers_member_idx").on(t.memberId, t.status),
    index("gym_member_papers_expiry_idx").on(t.expiresOn).where(sql`${t.status} = 'active' and ${t.expiresOn} is not null`),
    check("gym_member_papers_kind_check", oneOf(t.kind, GYM_PAPER_KINDS)),
    check("gym_member_papers_status_check", oneOf(t.status, GYM_ROW_STATUSES)),
    foreignKey({ name: "gym_member_papers_member_id_fkey", columns: [t.memberId], foreignColumns: [gymMembers._id] }),
  ],
);

export const gymPlanTerms = table(
  "gym_plan_terms",
  {
    _id: idPk(),
    planId: idRef().notNull(),
    kind: text().$type<GymPlanKind>().notNull().default("individual"),
    /** Members the holding covers, the holder counted (individual 1, couple 2). */
    maxMembers: smallint().notNull().default(1),
    /** No expiry: the holding's end is the far day `9999-12-31` (core's LIFETIME_ENDS_ON), shown as "Lifetime". */
    lifetime: boolean().notNull().default(false),
    /** Guests a member may bring free each calendar month (0: none free). */
    guestQuotaPerMonth: smallint().notNull().default(0),
    /** A guest beyond the quota pays this (sold at the till); null: no guest beyond the quota. */
    guestFee: money(),
    /** The service product a paid guest pass is sold as. */
    guestProductId: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_plan_terms_plan_id_key").on(t.planId),
    check("gym_plan_terms_kind_check", oneOf(t.kind, GYM_PLAN_KINDS)),
    check(
      "gym_plan_terms_members_check",
      sql`(${t.kind} = 'individual' and ${t.maxMembers} = 1) or (${t.kind} = 'couple' and ${t.maxMembers} = 2) or (${t.kind} in ('family', 'corporate') and ${t.maxMembers} between 2 and 500)`,
    ),
    check("gym_plan_terms_guest_check", sql`${t.guestQuotaPerMonth} between 0 and 100 and (${t.guestFee} is null or ${t.guestFee} >= 0)`),
    foreignKey({ name: "gym_plan_terms_plan_id_fkey", columns: [t.planId], foreignColumns: [membershipPlans._id] }),
    foreignKey({ name: "gym_plan_terms_guest_product_id_fkey", columns: [t.guestProductId], foreignColumns: [products._id] }),
  ],
);

export const gymMemberGroups = table(
  "gym_member_groups",
  {
    _id: idPk(),
    membershipId: idRef().notNull(),
    kind: text().$type<GymPlanKind>().notNull(),
    /** Who paid: the holder, or the company that bought it for its staff. */
    payerCustomerId: idRef().notNull(),
    maxMembers: smallint().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_member_groups_membership_id_key").on(t.membershipId),
    index("gym_member_groups_payer_idx").on(t.payerCustomerId),
    check("gym_member_groups_kind_check", sql`${t.kind} in ('couple', 'family', 'corporate')`),
    check("gym_member_groups_max_check", sql`${t.maxMembers} between 2 and 500`),
    foreignKey({ name: "gym_member_groups_membership_id_fkey", columns: [t.membershipId], foreignColumns: [memberships._id] }),
    foreignKey({ name: "gym_member_groups_payer_customer_id_fkey", columns: [t.payerCustomerId], foreignColumns: [customers._id] }),
  ],
);

export const gymGroupMembers = table(
  "gym_group_members",
  {
    _id: idPk(),
    groupId: idRef().notNull(),
    customerId: idRef().notNull(),
    relation: text().$type<GymGroupRelation>().notNull().default("other"),
    addedOn: date({ mode: "string" }).notNull(),
    removedOn: date({ mode: "string" }),
    status: text().$type<GymRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_group_members_active_key").on(t.groupId, t.customerId).where(sql`${t.status} = 'active'`),
    index("gym_group_members_customer_idx").on(t.customerId, t.status),
    check("gym_group_members_relation_check", oneOf(t.relation, GYM_GROUP_RELATIONS)),
    check("gym_group_members_status_check", oneOf(t.status, GYM_ROW_STATUSES)),
    check("gym_group_members_removed_check", sql`(${t.status} = 'removed') = (${t.removedOn} is not null)`),
    foreignKey({ name: "gym_group_members_group_id_fkey", columns: [t.groupId], foreignColumns: [gymMemberGroups._id] }),
    foreignKey({ name: "gym_group_members_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const gymTransfers = table(
  "gym_transfers",
  {
    _id: idPk(),
    membershipId: idRef().notNull(),
    fromCustomerId: idRef().notNull(),
    toCustomerId: idRef().notNull(),
    reason: varchar({ length: 500 }).notNull(),
    /** A transfer fee sold at the till, when the shop charges one. */
    feeSaleId: idRef(),
    byUserId: idRef(),
    byName: varchar({ length: 200 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("gym_transfers_membership_idx").on(t.membershipId, t.createdAt),
    index("gym_transfers_customer_idx").on(t.toCustomerId),
    check("gym_transfers_parties_check", sql`${t.fromCustomerId} <> ${t.toCustomerId}`),
    foreignKey({ name: "gym_transfers_membership_id_fkey", columns: [t.membershipId], foreignColumns: [memberships._id] }),
    foreignKey({ name: "gym_transfers_from_customer_id_fkey", columns: [t.fromCustomerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "gym_transfers_to_customer_id_fkey", columns: [t.toCustomerId], foreignColumns: [customers._id] }),
  ],
);

export const gymDeposits = table(
  "gym_deposits",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    membershipId: idRef(),
    purpose: varchar({ length: 160 }).notNull(),
    locationId: idRef().notNull(),
    amount: money().notNull(),
    method: varchar({ length: 40 }).notNull(),
    refundedAmount: money().notNull().default(0),
    forfeitedAmount: money().notNull().default(0),
    status: text().$type<GymDepositStatus>().notNull().default("held"),
    /** A retry of the same charge answers the deposit already taken. */
    requestKey: varchar({ length: 200 }),
    settledAt: at(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("gym_deposits_customer_idx").on(t.customerId, t.status),
    index("gym_deposits_status_idx").on(t.status, t.createdAt),
    uniqueIndex("gym_deposits_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("gym_deposits_status_check", oneOf(t.status, GYM_DEPOSIT_STATUSES)),
    check("gym_deposits_amount_check", sql`${t.amount} > 0 and ${t.refundedAmount} >= 0 and ${t.forfeitedAmount} >= 0 and ${t.refundedAmount} + ${t.forfeitedAmount} <= ${t.amount}`),
    foreignKey({ name: "gym_deposits_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "gym_deposits_membership_id_fkey", columns: [t.membershipId], foreignColumns: [memberships._id] }),
  ],
);

export const gymPlanChanges = table(
  "gym_plan_changes",
  {
    _id: idPk(),
    fromMembershipId: idRef().notNull(),
    toPlanId: idRef().notNull(),
    customerId: idRef().notNull(),
    direction: text().$type<GymPlanChangeDirection>().notNull(),
    daysLeft: integer().notNull(),
    daysTotal: integer().notNull(),
    /** The unused part of the old membership, given as store credit. */
    credit: money().notNull(),
    /** The new plan's price when changed. */
    newPrice: money().notNull(),
    /** What the customer still pays at the till (price less credit; negative: credit left over). */
    balance: money().notNull(),
    storeCreditId: idRef(),
    locationId: idRef().notNull(),
    newMembershipId: idRef(),
    newSaleId: idRef(),
    status: text().$type<GymPlanChangeStatus>().notNull().default("credited"),
    reason: varchar({ length: 500 }),
    byUserId: idRef(),
    byName: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_plan_changes_from_key").on(t.fromMembershipId),
    index("gym_plan_changes_customer_idx").on(t.customerId, t.createdAt),
    check("gym_plan_changes_direction_check", oneOf(t.direction, GYM_PLAN_CHANGE_DIRECTIONS)),
    check("gym_plan_changes_status_check", oneOf(t.status, GYM_PLAN_CHANGE_STATUSES)),
    check("gym_plan_changes_days_check", sql`${t.daysTotal} > 0 and ${t.daysLeft} between 0 and ${t.daysTotal}`),
    check("gym_plan_changes_money_check", sql`${t.credit} >= 0 and ${t.newPrice} >= 0`),
    check("gym_plan_changes_completed_check", sql`(${t.status} = 'completed') = (${t.newMembershipId} is not null)`),
    foreignKey({ name: "gym_plan_changes_from_membership_id_fkey", columns: [t.fromMembershipId], foreignColumns: [memberships._id] }),
    foreignKey({ name: "gym_plan_changes_to_plan_id_fkey", columns: [t.toPlanId], foreignColumns: [membershipPlans._id] }),
    foreignKey({ name: "gym_plan_changes_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

/** Every money move of `gym.members` (append-only), each posted once (`gym_money:<id>`). */
export const gymMoneyEvents = table(
  "gym_money_events",
  {
    _id: idPk(),
    kind: text().$type<GymMoneyEventKind>().notNull(),
    depositId: idRef(),
    planChangeId: idRef(),
    customerId: idRef().notNull(),
    amount: money().notNull(),
    /** The tender (deposit charge and refund); null for a forfeit and a plan change's credit. */
    method: varchar({ length: 40 }),
    locationId: idRef().notNull(),
    registerSessionId: idRef(),
    note: varchar({ length: 500 }),
    actorId: idRef(),
    postedAt: at(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("gym_money_events_deposit_idx").on(t.depositId, t.createdAt),
    index("gym_money_events_unposted_idx").on(t.createdAt).where(sql`${t.postedAt} is null`),
    check("gym_money_events_kind_check", oneOf(t.kind, GYM_MONEY_EVENT_KINDS)),
    check("gym_money_events_amount_check", sql`${t.amount} > 0`),
    check("gym_money_events_source_check", sql`(${t.kind} = 'change_credit' and ${t.planChangeId} is not null) or (${t.kind} <> 'change_credit' and ${t.depositId} is not null)`),
    foreignKey({ name: "gym_money_events_deposit_id_fkey", columns: [t.depositId], foreignColumns: [gymDeposits._id] }),
    foreignKey({ name: "gym_money_events_plan_change_id_fkey", columns: [t.planChangeId], foreignColumns: [gymPlanChanges._id] }),
  ],
);

// ------------------------------------------------------------------ gym.fitness

export const gymMeasurements = table(
  "gym_measurements",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    measuredOn: date({ mode: "string" }).notNull(),
    weightKg: qty(),
    heightCm: qty(),
    /** Worked out from weight and height when both are given (kg / m²). */
    bmi: qty(),
    bodyFatPercent: rate(),
    chestCm: qty(),
    waistCm: qty(),
    hipCm: qty(),
    armCm: qty(),
    thighCm: qty(),
    photoUrls: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    note: varchar({ length: 500 }),
    byUserId: idRef(),
    status: text().$type<GymRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    index("gym_measurements_customer_idx").on(t.customerId, t.measuredOn),
    check("gym_measurements_status_check", oneOf(t.status, GYM_ROW_STATUSES)),
    check("gym_measurements_ranges_check", sql`(${t.weightKg} is null or ${t.weightKg} between 1 and 500) and (${t.heightCm} is null or ${t.heightCm} between 30 and 300) and (${t.bodyFatPercent} is null or ${t.bodyFatPercent} between 1 and 80)`),
    check("gym_measurements_photos_check", sql`jsonb_typeof(${t.photoUrls}) = 'array'`),
    foreignKey({ name: "gym_measurements_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const gymWorkoutPlans = table(
  "gym_workout_plans",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    name: varchar({ length: 160 }).notNull(),
    goal: varchar({ length: 300 }),
    trainerId: idRef(),
    startsOn: date({ mode: "string" }).notNull(),
    endsOn: date({ mode: "string" }),
    note: varchar({ length: 1000 }),
    status: text().$type<GymPlanStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    index("gym_workout_plans_customer_idx").on(t.customerId, t.status),
    check("gym_workout_plans_status_check", oneOf(t.status, GYM_PLAN_STATUSES)),
    check("gym_workout_plans_dates_check", sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
    foreignKey({ name: "gym_workout_plans_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "gym_workout_plans_trainer_id_fkey", columns: [t.trainerId], foreignColumns: [staff.id] }),
  ],
);

export const gymWorkoutExercises = table(
  "gym_workout_exercises",
  {
    _id: idPk(),
    planId: idRef().notNull(),
    /** "Day 1", "Monday", "Push". */
    dayLabel: varchar({ length: 40 }).notNull(),
    position: smallint().notNull().default(0),
    exercise: varchar({ length: 160 }).notNull(),
    sets: smallint().notNull(),
    reps: varchar({ length: 40 }).notNull(),
    weightKg: qty(),
    restSeconds: smallint(),
    note: varchar({ length: 300 }),
    ...timestamps(),
  },
  (t) => [
    index("gym_workout_exercises_plan_idx").on(t.planId, t.dayLabel, t.position),
    check("gym_workout_exercises_sets_check", sql`${t.sets} between 1 and 50 and (${t.restSeconds} is null or ${t.restSeconds} between 0 and 3600)`),
    foreignKey({ name: "gym_workout_exercises_plan_id_fkey", columns: [t.planId], foreignColumns: [gymWorkoutPlans._id] }).onDelete("cascade"),
  ],
);

export const gymDietPlans = table(
  "gym_diet_plans",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    name: varchar({ length: 160 }).notNull(),
    caloriesTarget: integer(),
    proteinGrams: integer(),
    startsOn: date({ mode: "string" }).notNull(),
    endsOn: date({ mode: "string" }),
    meals: jsonb().$type<GymMealJson[]>().notNull().default(sql`'[]'::jsonb`),
    note: varchar({ length: 1000 }),
    byUserId: idRef(),
    status: text().$type<GymPlanStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    index("gym_diet_plans_customer_idx").on(t.customerId, t.status),
    check("gym_diet_plans_status_check", oneOf(t.status, GYM_PLAN_STATUSES)),
    check("gym_diet_plans_dates_check", sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
    check("gym_diet_plans_numbers_check", sql`(${t.caloriesTarget} is null or ${t.caloriesTarget} between 300 and 10000) and (${t.proteinGrams} is null or ${t.proteinGrams} between 0 and 1000)`),
    check("gym_diet_plans_meals_check", sql`jsonb_typeof(${t.meals}) = 'array'`),
    foreignKey({ name: "gym_diet_plans_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

// ------------------------------------------------------------------ gym.club

export const gymGuestPasses = table(
  "gym_guest_passes",
  {
    _id: idPk(),
    /** The member who brings the guest. */
    hostCustomerId: idRef().notNull(),
    membershipId: idRef(),
    guestName: varchar({ length: 200 }).notNull(),
    guestPhone: varchar({ length: 40 }),
    visitOn: date({ mode: "string" }).notNull(),
    locationId: idRef().notNull(),
    fee: money().notNull().default(0),
    saleId: idRef(),
    status: text().$type<GymGuestStatus>().notNull(),
    note: varchar({ length: 300 }),
    byUserId: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("gym_guest_passes_host_idx").on(t.hostCustomerId, t.visitOn),
    index("gym_guest_passes_day_idx").on(t.visitOn),
    check("gym_guest_passes_status_check", oneOf(t.status, GYM_GUEST_STATUSES)),
    check("gym_guest_passes_fee_check", sql`${t.fee} >= 0 and (${t.status} <> 'free' or ${t.fee} = 0) and (${t.status} not in ('due', 'paid') or ${t.fee} > 0) and (${t.status} <> 'paid' or ${t.saleId} is not null)`),
    foreignKey({ name: "gym_guest_passes_host_customer_id_fkey", columns: [t.hostCustomerId], foreignColumns: [customers._id] }),
  ],
);

export const gymEvents = table(
  "gym_events",
  {
    _id: idPk(),
    name: varchar({ length: 200 }).notNull(),
    kind: text().$type<GymEventKind>().notNull().default("other"),
    code: varchar({ length: 20 }).notNull(),
    startsAt: at().notNull(),
    endsAt: at(),
    locationId: idRef().notNull(),
    venue: varchar({ length: 200 }),
    capacity: integer().notNull(),
    memberFee: money().notNull().default(0),
    guestFee: money(),
    /** The service product a ticket is sold as at the till (a fee above 0). */
    ticketProductId: idRef(),
    description: varchar({ length: 1000 }),
    status: text().$type<GymEventStatus>().notNull().default("open"),
    registeredCount: integer().notNull().default(0),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_events_code_key").on(sql`lower(${t.code})`),
    index("gym_events_starts_idx").on(t.status, t.startsAt),
    check("gym_events_kind_check", oneOf(t.kind, GYM_EVENT_KINDS)),
    check("gym_events_status_check", oneOf(t.status, GYM_EVENT_STATUSES)),
    check("gym_events_capacity_check", sql`${t.capacity} between 1 and 100000 and ${t.registeredCount} >= 0 and ${t.registeredCount} <= ${t.capacity}`),
    check("gym_events_fee_check", sql`${t.memberFee} >= 0 and (${t.guestFee} is null or ${t.guestFee} >= 0)`),
    check("gym_events_dates_check", sql`${t.endsAt} is null or ${t.endsAt} >= ${t.startsAt}`),
    foreignKey({ name: "gym_events_ticket_product_id_fkey", columns: [t.ticketProductId], foreignColumns: [products._id] }),
  ],
);

export const gymEventRegistrations = table(
  "gym_event_registrations",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    /** A member (a customer), or a guest by name. */
    customerId: idRef(),
    guestName: varchar({ length: 200 }),
    guestPhone: varchar({ length: 40 }),
    ticketNo: varchar({ length: 40 }).notNull(),
    fee: money().notNull().default(0),
    saleId: idRef(),
    status: text().$type<GymRegistrationStatus>().notNull().default("registered"),
    attendedAt: at(),
    byUserId: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_event_registrations_ticket_key").on(t.eventId, t.ticketNo),
    uniqueIndex("gym_event_registrations_member_key").on(t.eventId, t.customerId).where(sql`${t.customerId} is not null and ${t.status} <> 'cancelled'`),
    index("gym_event_registrations_event_idx").on(t.eventId, t.status),
    check("gym_event_registrations_status_check", oneOf(t.status, GYM_REGISTRATION_STATUSES)),
    check("gym_event_registrations_who_check", sql`${t.customerId} is not null or ${t.guestName} is not null`),
    check("gym_event_registrations_attended_check", sql`(${t.status} = 'attended') = (${t.attendedAt} is not null)`),
    check("gym_event_registrations_fee_check", sql`${t.fee} >= 0`),
    foreignKey({ name: "gym_event_registrations_event_id_fkey", columns: [t.eventId], foreignColumns: [gymEvents._id] }),
    foreignKey({ name: "gym_event_registrations_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const gymCommittees = table(
  "gym_committees",
  {
    _id: idPk(),
    name: varchar({ length: 160 }).notNull(),
    termStartsOn: date({ mode: "string" }).notNull(),
    termEndsOn: date({ mode: "string" }).notNull(),
    status: text().$type<GymPlanStatus>().notNull().default("active"),
    note: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    index("gym_committees_term_idx").on(t.status, t.termStartsOn),
    check("gym_committees_status_check", oneOf(t.status, GYM_PLAN_STATUSES)),
    check("gym_committees_term_check", sql`${t.termEndsOn} > ${t.termStartsOn}`),
  ],
);

export const gymCommitteeMembers = table(
  "gym_committee_members",
  {
    _id: idPk(),
    committeeId: idRef().notNull(),
    customerId: idRef().notNull(),
    role: text().$type<GymCommitteeRole>().notNull().default("member"),
    status: text().$type<GymRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_committee_members_active_key").on(t.committeeId, t.customerId).where(sql`${t.status} = 'active'`),
    check("gym_committee_members_role_check", oneOf(t.role, GYM_COMMITTEE_ROLES)),
    check("gym_committee_members_status_check", oneOf(t.status, GYM_ROW_STATUSES)),
    foreignKey({ name: "gym_committee_members_committee_id_fkey", columns: [t.committeeId], foreignColumns: [gymCommittees._id] }),
    foreignKey({ name: "gym_committee_members_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const gymMeetings = table(
  "gym_meetings",
  {
    _id: idPk(),
    committeeId: idRef().notNull(),
    title: varchar({ length: 200 }).notNull(),
    heldOn: date({ mode: "string" }).notNull(),
    agenda: varchar({ length: 2000 }),
    minutes: varchar({ length: 8000 }),
    status: text().$type<GymMeetingStatus>().notNull().default("scheduled"),
    ...timestamps(),
  },
  (t) => [
    index("gym_meetings_committee_idx").on(t.committeeId, t.heldOn),
    check("gym_meetings_status_check", oneOf(t.status, GYM_MEETING_STATUSES)),
    foreignKey({ name: "gym_meetings_committee_id_fkey", columns: [t.committeeId], foreignColumns: [gymCommittees._id] }),
  ],
);

export const gymVotes = table(
  "gym_votes",
  {
    _id: idPk(),
    meetingId: idRef().notNull(),
    motion: varchar({ length: 500 }).notNull(),
    /** A membership application the motion decides (approve on passing, refuse on failing). */
    applicationId: idRef(),
    status: text().$type<GymVoteStatus>().notNull().default("open"),
    yesCount: integer().notNull().default(0),
    noCount: integer().notNull().default(0),
    abstainCount: integer().notNull().default(0),
    closedAt: at(),
    ...timestamps(),
  },
  (t) => [
    index("gym_votes_meeting_idx").on(t.meetingId),
    check("gym_votes_status_check", oneOf(t.status, GYM_VOTE_STATUSES)),
    check("gym_votes_closed_check", sql`(${t.status} = 'open') = (${t.closedAt} is null)`),
    check("gym_votes_counts_check", sql`${t.yesCount} >= 0 and ${t.noCount} >= 0 and ${t.abstainCount} >= 0`),
    foreignKey({ name: "gym_votes_meeting_id_fkey", columns: [t.meetingId], foreignColumns: [gymMeetings._id] }),
  ],
);

export const gymVoteBallots = table(
  "gym_vote_ballots",
  {
    _id: idPk(),
    voteId: idRef().notNull(),
    committeeMemberId: idRef().notNull(),
    choice: text().$type<GymBallotChoice>().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("gym_vote_ballots_member_key").on(t.voteId, t.committeeMemberId),
    check("gym_vote_ballots_choice_check", oneOf(t.choice, GYM_BALLOT_CHOICES)),
    foreignKey({ name: "gym_vote_ballots_vote_id_fkey", columns: [t.voteId], foreignColumns: [gymVotes._id] }),
    foreignKey({ name: "gym_vote_ballots_committee_member_id_fkey", columns: [t.committeeMemberId], foreignColumns: [gymCommitteeMembers._id] }),
  ],
);

export const gymMemberApplications = table(
  "gym_member_applications",
  {
    _id: idPk(),
    applicantName: varchar({ length: 200 }).notNull(),
    phone: varchar({ length: 40 }),
    email: varchar({ length: 200 }),
    /** The customer, once there is one (chosen or made when approved). */
    customerId: idRef(),
    memberType: text().$type<GymMemberType>().notNull().default("regular"),
    planId: idRef(),
    proposedByCustomerId: idRef(),
    secondedByCustomerId: idRef(),
    note: varchar({ length: 1000 }),
    status: text().$type<GymApplicationStatus>().notNull().default("pending"),
    decidedBy: idRef(),
    decidedAt: at(),
    decisionNote: varchar({ length: 500 }),
    memberId: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("gym_member_applications_status_idx").on(t.status, t.createdAt),
    check("gym_member_applications_status_check", oneOf(t.status, GYM_APPLICATION_STATUSES)),
    check("gym_member_applications_type_check", oneOf(t.memberType, GYM_MEMBER_TYPES)),
    check("gym_member_applications_decided_check", sql`(${t.status} in ('approved', 'rejected')) = (${t.decidedAt} is not null)`),
    check("gym_member_applications_member_check", sql`(${t.status} = 'approved') = (${t.memberId} is not null)`),
    check("gym_member_applications_sponsors_check", sql`${t.proposedByCustomerId} is null or ${t.secondedByCustomerId} is null or ${t.proposedByCustomerId} <> ${t.secondedByCustomerId}`),
    foreignKey({ name: "gym_member_applications_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "gym_member_applications_plan_id_fkey", columns: [t.planId], foreignColumns: [membershipPlans._id] }),
    foreignKey({ name: "gym_member_applications_member_id_fkey", columns: [t.memberId], foreignColumns: [gymMembers._id] }),
  ],
);
