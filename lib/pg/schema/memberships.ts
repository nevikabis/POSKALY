import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, rate, timestamps , table } from "../columns";
import { products } from "./catalog";
import { users as staff } from "./identity";
import { priceLists } from "./price-lists";
import { customers } from "./parties";
import { sales } from "./sales";
import { HOLDING_EVENT_KINDS, HOLDING_KINDS, MAX_PACKAGE_ITEM_USES, MAX_PLAN_MONTHS, MEMBERSHIP_STATUSES, MEMBER_BENEFIT_KINDS, PACKAGE_STATUSES, PLAN_DESCRIPTION_MAX, PLAN_NAME_MAX, REDEMPTION_KINDS } from "../vocab/sales/memberships";
import type { HeldPackageItemJson, HoldingEventKind, HoldingKind, IncludedItemJson, MemberBenefitKind, MemberBenefitsJson, MemberDiscountScope, MembershipStatus, PackageStatus, RedemptionKind } from "../vocab/sales/memberships";

/**
 * CG3 W3-T6 (G8.4, G13.1; Q46, D-526): memberships and prepaid packages in one model.
 *
 * Two kinds of plan, both sold as a service product (one sale line), both held by a customer afterwards:
 *
 * - **A package** (`package_plans` + `package_plan_items`): visits or items used over time ("10 x Haircut"). Selling the
 *   line makes a `customer_packages` row for the customer (the holding: its items with their uses, its end date, the price
 *   paid). Every use is one row of `package_redemptions`, an append-only ledger (a use, or the give-back of a use when the
 *   line is returned): once per sale line, idempotent on the line. Revenue is deferred at the sale and recognised by use
 *   (`deferred-revenue.ts` recognition mode `usage`): price x uses / total uses, the last use taking the remainder.
 * - **A membership** (`membership_plans` + `memberships`): member prices for a period (a price list or a discount, and a
 *   points multiplier) and, optionally, items included each period (they become a `customer_packages` row with
 *   `membership_id`). Revenue is recognised evenly over the period (the plain time schedule).
 *
 * What a holding gives is copied onto it at the sale (`benefits`, `items`): a change to the plan applies to new sales only.
 * A plan is put off sale, never deleted; a holding ends (`expired`, `cancelled`, `used_up`), never deleted.
 * `membership_events` is the holding's history (bought, used, extended, paused, reminded).
 */

// CG3 W3-T6: the vocabulary (browser-safe: packages/db/src/vocab/sales/memberships.ts).
export * from "../vocab/sales/memberships";


const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const packagePlans = table(
  "package_plans",
  {
    _id: idPk(),
    name: varchar({ length: PLAN_NAME_MAX }).notNull(),
    description: varchar({ length: PLAN_DESCRIPTION_MAX }),
    /** The service product the plan is sold as (one sale line); null until the plan has made it. */
    productId: idRef(),
    /** Months after purchase; null: never expires. */
    validMonths: integer(),
    /** Gym & Club fixes (C13): days after purchase instead (a day pass: 1); null: by `validMonths`. Never both. */
    validDays: integer(),
    /** Days before the end a reminder goes out; null: none. */
    remindDaysBefore: integer(),
    isOnSale: boolean().notNull().default(true),
    sellInPortal: boolean().notNull().default(false),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("package_plans_name_key").on(sql`lower(${t.name})`),
    uniqueIndex("package_plans_product_key").on(t.productId).where(sql`${t.productId} is not null`),
    index("package_plans_sale_idx").on(t.isOnSale, t.updatedAt),
    check("package_plans_name_check", sql`btrim(${t.name}) <> ''`),
    check("package_plans_valid_months_check", sql`${t.validMonths} is null or ${t.validMonths} between 1 and ${sql.raw(String(MAX_PLAN_MONTHS))}`),
    check("package_plans_valid_days_check", sql`${t.validDays} is null or (${t.validDays} between 1 and 3650 and ${t.validMonths} is null)`),
    check("package_plans_remind_check", sql`${t.remindDaysBefore} is null or ${t.remindDaysBefore} between 1 and 365`),
    check("package_plans_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "package_plans_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "package_plans_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "package_plans_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [staff.id] }),
  ],
);

export const packagePlanItems = table(
  "package_plan_items",
  {
    _id: idPk(),
    packagePlanId: idRef().notNull(),
    position: integer().notNull().default(0),
    productId: idRef().notNull(),
    /** Null: the product, every variant. */
    variantId: idRef(),
    uses: integer().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("package_plan_items_item_key").on(t.packagePlanId, t.productId, sql`coalesce(${t.variantId}, '')`),
    index("package_plan_items_product_idx").on(t.productId),
    check("package_plan_items_uses_check", sql`${t.uses} between 1 and ${sql.raw(String(MAX_PACKAGE_ITEM_USES))}`),
    foreignKey({ name: "package_plan_items_plan_id_fkey", columns: [t.packagePlanId], foreignColumns: [packagePlans._id] }).onDelete("cascade"),
    foreignKey({ name: "package_plan_items_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const membershipPlans = table(
  "membership_plans",
  {
    _id: idPk(),
    name: varchar({ length: PLAN_NAME_MAX }).notNull(),
    description: varchar({ length: PLAN_DESCRIPTION_MAX }),
    productId: idRef(),
    /** The period, in months. */
    lengthMonths: integer().notNull(),
    remindDaysBefore: integer(),
    benefitKind: text().$type<MemberBenefitKind>().notNull().default("none"),
    /** `benefit_kind` price_list: the list members are priced from (a W2-T4 price list). */
    priceListId: idRef(),
    /** `benefit_kind` discount: this percent off, for the scope. */
    discountPercent: rate(),
    discountScope: text().$type<MemberDiscountScope>(),
    discountCategoryIds: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Loyalty points earned at this multiple (1: as everyone). */
    pointsMultiplier: rate().notNull().default(1),
    /** Items included each period (`IncludedItemJson[]`): they become a package held with the membership. */
    includedItems: jsonb().$type<IncludedItemJson[]>().notNull().default(sql`'[]'::jsonb`),
    isOnSale: boolean().notNull().default(true),
    sellInPortal: boolean().notNull().default(false),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("membership_plans_name_key").on(sql`lower(${t.name})`),
    uniqueIndex("membership_plans_product_key").on(t.productId).where(sql`${t.productId} is not null`),
    index("membership_plans_sale_idx").on(t.isOnSale, t.updatedAt),
    check("membership_plans_name_check", sql`btrim(${t.name}) <> ''`),
    check("membership_plans_length_check", sql`${t.lengthMonths} between 1 and ${sql.raw(String(MAX_PLAN_MONTHS))}`),
    check("membership_plans_remind_check", sql`${t.remindDaysBefore} is null or ${t.remindDaysBefore} between 1 and 365`),
    check("membership_plans_benefit_check", oneOf(t.benefitKind, MEMBER_BENEFIT_KINDS)),
    check(
      "membership_plans_benefit_shape_check",
      sql`(${t.benefitKind} = 'none') or (${t.benefitKind} = 'price_list' and ${t.priceListId} is not null) or (${t.benefitKind} = 'discount' and ${t.discountPercent} > 0 and ${t.discountPercent} <= 100 and ${t.discountScope} is not null)`,
    ),
    check("membership_plans_scope_check", sql`${t.discountScope} is null or ${t.discountScope} in ('services', 'categories', 'everything')`),
    check("membership_plans_points_check", sql`${t.pointsMultiplier} >= 1 and ${t.pointsMultiplier} <= 10`),
    check("membership_plans_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "membership_plans_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "membership_plans_price_list_id_fkey", columns: [t.priceListId], foreignColumns: [priceLists._id] }),
    foreignKey({ name: "membership_plans_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "membership_plans_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [staff.id] }),
  ],
);

/** A customer's membership: one period of one plan. */
export const memberships = table(
  "memberships",
  {
    _id: idPk(),
    planId: idRef().notNull(),
    /** The plan's name when sold (a rename never changes what a receipt said). */
    planName: varchar({ length: PLAN_NAME_MAX }).notNull(),
    customerId: idRef().notNull(),
    saleId: idRef().notNull(),
    /** The sale line sold; with `ordinal` (a line of qty 2 makes two) it is the sale's own key. */
    saleLineId: idRef().notNull(),
    ordinal: integer().notNull().default(1),
    saleNumber: varchar({ length: 40 }).notNull(),
    locationId: idRef().notNull(),
    /** What the customer paid, net of tax. */
    value: money().notNull().default(0),
    startsOn: date({ mode: "string" }).notNull(),
    endsOn: date({ mode: "string" }).notNull(),
    status: text().$type<MembershipStatus>().notNull().default("active"),
    /** While paused: when; resuming moves `ends_on` by the days paused. */
    pausedAt: at(),
    /** Gym & Club fixes (C14): a pause's last day, when given; the daily job resumes it once the day has passed. */
    pauseUntil: date({ mode: "string" }),
    benefits: jsonb().$type<MemberBenefitsJson>().notNull(),
    /** Money saved by member prices and points earned at the multiple, so far (the pricing seam adds to them). */
    savedTotal: money().notNull().default(0),
    pointsEarned: integer().notNull().default(0),
    remindedAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("memberships_sale_line_key").on(t.saleLineId, t.ordinal),
    index("memberships_customer_idx").on(t.customerId, t.status, t.endsOn),
    index("memberships_plan_idx").on(t.planId, t.status),
    index("memberships_ending_idx").on(t.status, t.endsOn),
    check("memberships_status_check", oneOf(t.status, MEMBERSHIP_STATUSES)),
    check("memberships_dates_check", sql`${t.endsOn} >= ${t.startsOn}`),
    check("memberships_paused_check", sql`(${t.status} = 'paused') = (${t.pausedAt} is not null)`),
    check("memberships_value_check", sql`${t.value} >= 0 and ${t.savedTotal} >= 0 and ${t.pointsEarned} >= 0`),
    foreignKey({ name: "memberships_plan_id_fkey", columns: [t.planId], foreignColumns: [membershipPlans._id] }),
    foreignKey({ name: "memberships_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "memberships_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
  ],
);

/** A customer's package: what is left of what they bought, or a membership's included items for a period. */
export const customerPackages = table(
  "customer_packages",
  {
    _id: idPk(),
    /** Null for the items a membership includes (`membership_id` names it). */
    packagePlanId: idRef(),
    membershipId: idRef(),
    name: varchar({ length: PLAN_NAME_MAX }).notNull(),
    customerId: idRef().notNull(),
    saleId: idRef().notNull(),
    saleLineId: idRef().notNull(),
    ordinal: integer().notNull().default(1),
    saleNumber: varchar({ length: 40 }).notNull(),
    locationId: idRef().notNull(),
    /** The price paid, net of tax: what the uses recognise. */
    value: money().notNull().default(0),
    /** Recognised as income so far (the sum of its redemptions' values that were posted). */
    recognised: money().notNull().default(0),
    totalUses: integer().notNull(),
    usedUses: integer().notNull().default(0),
    items: jsonb().$type<HeldPackageItemJson[]>().notNull(),
    startsOn: date({ mode: "string" }).notNull(),
    /** Null: never expires. */
    endsOn: date({ mode: "string" }),
    status: text().$type<PackageStatus>().notNull().default("active"),
    /** The revenue schedule (mode `usage`) the sale made; null for a free package. */
    scheduleId: idRef(),
    remindedAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("customer_packages_sale_line_key").on(t.saleLineId, t.ordinal, sql`coalesce(${t.membershipId}, '')`),
    index("customer_packages_customer_idx").on(t.customerId, t.status, t.endsOn),
    index("customer_packages_plan_idx").on(t.packagePlanId, t.status),
    index("customer_packages_ending_idx").on(t.status, t.endsOn).where(sql`${t.endsOn} is not null`),
    check("customer_packages_status_check", oneOf(t.status, PACKAGE_STATUSES)),
    check("customer_packages_uses_check", sql`${t.totalUses} > 0 and ${t.usedUses} >= 0 and ${t.usedUses} <= ${t.totalUses}`),
    check("customer_packages_value_check", sql`${t.value} >= 0 and ${t.recognised} >= 0 and ${t.recognised} <= ${t.value}`),
    check("customer_packages_dates_check", sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
    check("customer_packages_source_check", sql`${t.packagePlanId} is not null or ${t.membershipId} is not null`),
    check("customer_packages_items_check", sql`jsonb_typeof(${t.items}) = 'array'`),
    foreignKey({ name: "customer_packages_plan_id_fkey", columns: [t.packagePlanId], foreignColumns: [packagePlans._id] }),
    foreignKey({ name: "customer_packages_membership_id_fkey", columns: [t.membershipId], foreignColumns: [memberships._id] }),
    foreignKey({ name: "customer_packages_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "customer_packages_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
  ],
);

/**
 * Every use of a package, and every give-back (append-only). A use is once per sale line (`sale_line_id`); a give-back names
 * the use it undoes (`reverses_id`), once. `value` is the revenue the use recognises (price x uses / total uses, cut from the
 * running total so the uses add up to the price exactly); `recognised_at` is set when the accounting job has posted it.
 */
export const packageRedemptions = table(
  "package_redemptions",
  {
    _id: idPk(),
    packageId: idRef().notNull(),
    customerId: idRef().notNull(),
    kind: text().$type<RedemptionKind>().notNull().default("use"),
    productId: idRef().notNull(),
    variantId: idRef(),
    /** Uses taken (the sale line's quantity); positive for both kinds. */
    uses: integer().notNull(),
    saleId: idRef(),
    saleLineId: idRef(),
    saleNumber: varchar({ length: 40 }),
    /** The appointment the use was booked with (W3-T3), when it came from one. */
    appointmentId: idRef(),
    reversesId: idRef(),
    /** Revenue this use recognises (a give-back: what it takes back). */
    value: money().notNull().default(0),
    usedAfter: integer().notNull(),
    leftAfter: integer().notNull(),
    recognisedAt: at(),
    byUserId: idRef(),
    byName: varchar({ length: 200 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("package_redemptions_use_line_key").on(t.saleLineId).where(sql`${t.kind} = 'use' and ${t.saleLineId} is not null`),
    uniqueIndex("package_redemptions_give_back_key").on(t.reversesId).where(sql`${t.kind} = 'give_back'`),
    index("package_redemptions_package_idx").on(t.packageId, t.createdAt),
    index("package_redemptions_unposted_idx").on(t.createdAt).where(sql`${t.recognisedAt} is null and ${t.value} > 0`),
    check("package_redemptions_kind_check", oneOf(t.kind, REDEMPTION_KINDS)),
    check("package_redemptions_uses_check", sql`${t.uses} > 0 and ${t.usedAfter} >= 0 and ${t.leftAfter} >= 0`),
    check("package_redemptions_reverses_check", sql`(${t.kind} = 'give_back') = (${t.reversesId} is not null)`),
    check("package_redemptions_value_check", sql`${t.value} >= 0`),
    foreignKey({ name: "package_redemptions_package_id_fkey", columns: [t.packageId], foreignColumns: [customerPackages._id] }),
    foreignKey({ name: "package_redemptions_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "package_redemptions_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
  ],
);

/** A holding's history: bought, used, given back, extended, paused, resumed, cancelled, expired, reminded (K14). */
export const membershipEvents = table(
  "membership_events",
  {
    _id: idPk(),
    holdingKind: text().$type<HoldingKind>().notNull(),
    holdingId: idRef().notNull(),
    customerId: idRef().notNull(),
    kind: text().$type<HoldingEventKind>().notNull(),
    /** The line the history shows ("Used 1 x Haircut at Till · S-10512"). */
    summary: varchar({ length: 500 }).notNull(),
    reason: varchar({ length: 500 }),
    byUserId: idRef(),
    byName: varchar({ length: 200 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("membership_events_holding_idx").on(t.holdingKind, t.holdingId, t.createdAt),
    index("membership_events_customer_idx").on(t.customerId, t.createdAt),
    check("membership_events_holding_kind_check", oneOf(t.holdingKind, HOLDING_KINDS)),
    check("membership_events_kind_check", oneOf(t.kind, HOLDING_EVENT_KINDS)),
    foreignKey({ name: "membership_events_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);
