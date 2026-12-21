import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { USER_ACCOUNT_STATUSES } from "../../../config/app.config";
import { AUDIT_ACTIONS, AUDIT_RESOURCES, type AuditAction, type AuditResource } from "../../../config/audit.config";
import type { RoleHomePage } from "../../access/home-page";
import type { RoleLimits } from "../../access/role-limits";
import type { SummaryValues } from "../../activity-log/summary";
import type { PasswordTokenChannel, PasswordTokenPurpose } from "../../auth/password-tokens";
import type { PhoneOtpPurpose } from "../../auth/phone-otp";
import type { DashboardFocus } from "../../dashboard/widgets";
import type { EmailDeliveryStatus } from "../../email/email-delivery-status";
import { NOTIFICATION_TYPES, type NotificationType } from "../../notifications/notification-types";
import {
  REPORT_SCHEDULE_FORMATS,
  REPORT_SCHEDULE_PERIODS,
  type ReportScheduleFormat,
  type ReportScheduleFrequency,
  type ReportSchedulePeriod,
} from "../../reports/report-schedule-values";
import type { SmsDeliveryStatus } from "../../sms/sms-delivery-status";
import { at, idPk, idRef, rate, table, timestamps } from "../columns";
import { locations, registers } from "./catalog";

/**
 * The identity domain: who signs in, what they may do, the business's
 * settings, and the app's own records of what happened (audit log,
 * notifications, outgoing email and SMS, sign-in throttling, job runs).
 *
 * Mongo model → table:
 * - User (models/user.model.ts, collection `user`) → `users`, shared with
 *   Better Auth. Its arrays became child tables, because each is filtered on
 *   (who holds a role, who works at a branch) and each names a row a
 *   foreign key can guard (a branch, till or role in use cannot be deleted):
 *   `locationIds` → `user_locations`, `registerIds` → `user_registers`,
 *   `extraRoleIds` → `user_extra_roles`, `branchRoles` → `user_branch_roles`.
 *   No rows is what an empty or absent array was. `noteEntries` (history,
 *   shown only on the staff page) → JSONB. `posPin` → `pos_pin_*` columns, so
 *   the till's guarded "count a wrong PIN" update stays one atomic UPDATE;
 *   `signInExtension` → `sign_in_extension_*` columns, so its dates stay
 *   dates. `preferences` and `salesTargets` → JSONB.
 * - Better Auth's own collections (session, account, verification,
 *   twoFactor, rateLimit) → `auth_sessions`, `auth_accounts`,
 *   `auth_verifications`, `auth_two_factors`, `auth_rate_limits`.
 * - Role → `roles`. `permissions`, `dismissedPresetKeys`, `catalogueKeys` →
 *   `text[]`; `limits` and `signInHours` → JSONB.
 * - Settings → `settings`: one row, each section a JSONB column
 *   (docs/POSTGRESQL_MIGRATION.md §4.3).
 * - AuditLog → `audit_logs`. `changes` became `changes_*` columns: the list
 *   reads the summary and never `before`/`after`, which can be large, and
 *   searches `changes_summary`.
 * - Notification → `notifications`, EmailDelivery → `email_deliveries`,
 *   SmsDelivery → `sms_deliveries`, IdempotencyRecord →
 *   `idempotency_records`, LoginAttempt → `login_attempts`, PasswordReset →
 *   `password_resets`, PhoneOtp → `phone_otps`, RateLimitCounter →
 *   `rate_limit_counters`, CronRun → `cron_runs`.
 * - `Mixed` fields → JSONB: audit `changes.before`/`after`/`summaryValues`
 *   and `metadata`, email `attachments`/`headers`, idempotency
 *   `responseHeaders`, notification `data`.
 *
 * Better Auth (lib/auth/auth.ts). The six tables hold what its CLI generates
 * for this config (`auth@1.6.33 generate`, Drizzle, pg; checked 2026-10-24;
 * 1.7.15's generator writes the same, checked 2026-11-01, so the upgrade
 * needed no migration): the same properties, defaults, unique keys, indexes
 * and cascades. Where they differ, on purpose:
 * - The table names. The CLI's `user` is a reserved word in SQL and its
 *   `account` sits beside the books' `ledger_accounts`. T4.1 hands the
 *   adapter the tables by model name, which is all it reads:
 *   `drizzleAdapter(db, { provider: "pg", schema: { user: users,
 *   session: authSessions, account: authAccounts, verification:
 *   authVerifications, twoFactor: authTwoFactors, rateLimit: authRateLimits } })`.
 * - Ids are `varchar(24)` 24-hex strings (D9), not Better Auth's 32
 *   characters, so T4.1 sets `advanced.database.generateId` to `newId`
 *   (lib/ids.ts). Times are `timestamptz`.
 * - `users.is_owner`, `status` and `two_factor_enabled` are NOT NULL, as
 *   their mongoose defaults made them; the adapter always writes them.
 *   `updated_at` has a default everywhere (`timestamps()`).
 * - `users` also holds posify's own columns; each has a default or may be
 *   null, so Better Auth's insert, which knows none of them, still works.
 *
 * The key of these six is the property `id`, as the CLI has it, not `_id`:
 * the adapter reads `table.id` by that name, and Better Auth cannot rename it.
 * So unlike every other table, user rows carry `id`; a service handing a user
 * to a page that reads `_id` maps it.
 *
 * What mongoose did that a table does not:
 * - Defaults Mongo filled on read (a settings section, a sub-document) are
 *   filled by the service. `trim`, `lowercase`, `maxlength` and `match` stay in
 *   the services and zod, as today. `enum`, `min` and `max` are CHECKs. An
 *   enum's list comes from the code: imported where its module loads without
 *   `@/` paths (user status, audit actions and resources, notification
 *   types), else written out with `allOf`, which fails the typecheck until it
 *   names every value of the code's type. Either way, a value added to one of
 *   those lists needs a migration in the same change.
 * - `select: false` (`posPin`, `noteEntries`): Drizzle selects every column,
 *   so a read of `users` names its columns, and never returns the
 *   `pos_pin_*` ones to a page.
 * - `timestamps: false` writes (roles' `assignedAt`, `limits`, sign-in hours,
 *   preset keys): `updated_at` moves on every Drizzle update, so those
 *   updates set `updatedAt` to itself (`sql\`${roles.updatedAt}\``).
 * - TTL indexes: PostgreSQL deletes nothing by itself. T4.3's cleanup job
 *   deletes audit_logs past 730 days (the append-only trigger allows only
 *   that), notifications past 90, email/sms deliveries past 90 or once
 *   `expires_at` passes, idempotency records past 24 hours, login attempts a
 *   day after `updated_at`, password resets a day after `expires_at`, phone
 *   codes 24 hours after `expires_at`, rate-limit counters at `reset_at`. Each
 *   of those columns keeps an index for the job.
 *
 * Foreign keys to another domain's tables (a staff member's branches and
 * tills) were wired by T3.7, NO ACTION as the comments say. Any id column
 * without one is left out on purpose, and says why.
 *
 * `audit_logs` is write-once: a trigger refuses every UPDATE, and every
 * DELETE but that of a row past the 730-day retention (lib/pg/migrations, the
 * append-only migration), as models/audit-log.model.ts refused them.
 *
 * CRM 2 (docs/CRM_PLAN.md §13.5 I, migration `crm2`) adds `push_devices`
 * (P51) and `report_schedules` (P49), both staff-only.
 */

/**
 * A literal list that must name every value of `T`, or it does not compile:
 * the database's copy of a list whose module cannot be loaded here (it imports
 * through `@/` paths, which drizzle-kit cannot resolve; types are erased).
 */
function allOf<T extends string>() {
  return <const V extends readonly T[]>(
    values: V & ([Exclude<T, V[number]>] extends [never] ? unknown : { missing: Exclude<T, V[number]> }),
  ): V => values;
}

/**
 * `column IN ('a', 'b', …)` for a CHECK, the database's copy of a mongoose
 * `enum`; a null passes, as an absent field did. The values are the code's
 * constants, never input, and are refused unless plain.
 */
function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  const odd = values.find((value) => !/^[A-Za-z0-9_]+$/.test(value));
  if (odd !== undefined) throw new Error(`Not a plain enum value: ${JSON.stringify(odd)}`);
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

/** lib/access/home-page.ts ROLE_HOME_PAGES */
const ROLE_HOME_PAGES = allOf<RoleHomePage>()(["dashboard", "pos"]);
/** lib/dashboard/widgets.ts DASHBOARD_FOCUSES ("auto" is a role with none) */
const DASHBOARD_FOCUSES = allOf<DashboardFocus>()(["overview", "till", "stock", "purchasing", "finance", "hr"]);

// ============================================
// Staff accounts (Better Auth's `user`)
// ============================================

/** One dated note on a staff record (`users.noteEntries`), signed by whoever wrote it. Dates are ISO strings in JSON. */
export interface UserNoteEntryJson {
  _id: string;
  body: string;
  authorId: string;
  /** The author's name when they wrote it: a removed author still reads. */
  authorName: string;
  createdAt: string;
}

/**
 * A staff account; Better Auth's `user`. See the file comment for why the key
 * is `id` here. The account holder's branches, tills and extra roles are the
 * `user_*` tables below.
 */
export const users = table(
  "users",
  {
    id: idPk(),
    name: text().notNull(),
    email: text().notNull(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    /** Storage key of `image` when it is a photo the person uploaded (lib/account/profile-photo.ts). */
    imageKey: text(),
    /** The main role. The Owner may hold none: `isOwner` outranks it. */
    roleId: idRef().references(() => roles._id),
    isOwner: boolean().notNull().default(false),
    status: text().$type<(typeof USER_ACCOUNT_STATUSES)[number]>().notNull().default("active"),
    twoFactorEnabled: boolean().notNull().default(false),
    // The register PIN (lib/pos/operator.ts): scrypt hash and salt, never
    // read for a page. All three of hash, salt and setAt or none of them.
    posPinHash: text(),
    posPinSalt: text(),
    posPinSetAt: at(),
    posPinFailedAttempts: integer().notNull().default(0),
    posPinLockedUntil: at(),
    preferences: jsonb().$type<{ language?: string }>().notNull().default({}),
    jobTitle: text(),
    /** G12: percent of net sales paid as commission; null for none. */
    commissionRate: rate(),
    /** Cashier dashboard audit R5: net sales to ring up a day, a week and a month; null for none. */
    salesTargets: jsonb().$type<{ daily?: number; weekly?: number; monthly?: number }>(),
    /** N1: the number text notifications go to. */
    phone: text(),
    /** G8: the number the holder proved with a texted code (E.164); counts only while it equals `phone`. */
    phoneVerified: text(),
    phoneVerifiedAt: at(),
    /** M2: add-only notes, newest last. Not read by the session or the lists. */
    noteEntries: jsonb().$type<UserNoteEntryJson[]>().notNull().default([]),
    /** Roles review 14: from this instant they cannot sign in; null is no end. */
    accessEndsAt: at(),
    accessEndWarnedFor: at(),
    accessEndLoggedFor: at(),
    // Roles review 12: a manager's one-time leave to be signed in outside the
    // role's hours. All four or none. The grantor is a signed snapshot (id and
    // name), so no key: deleting that manager must not touch this row.
    signInExtensionUntil: at(),
    signInExtensionGrantedById: idRef(),
    signInExtensionGrantedByName: text(),
    signInExtensionGrantedAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("users_email_key").on(t.email),
    // The team list sorts by createdAt, optionally filtered by role or status.
    // `nullsFirst` throughout: it is what `ORDER BY … DESC` means, and an
    // index ordered otherwise cannot serve that sort.
    index("users_created_at_idx").on(t.createdAt.desc().nullsFirst()),
    index("users_role_id_created_at_idx").on(t.roleId, t.createdAt.desc().nullsFirst()),
    index("users_status_idx").on(t.status),
    // The staff-access job looks for end dates coming up or just passed.
    index("users_access_ends_at_idx").on(t.accessEndsAt).where(sql`${t.accessEndsAt} is not null`),
    // "Is there an owner?" (install lock, the ≥1 active owner rule).
    index("users_is_owner_idx").on(t.isOwner).where(sql`${t.isOwner}`),
    // G8: one account per recovery number.
    uniqueIndex("users_phone_verified_key").on(t.phoneVerified).where(sql`${t.phoneVerified} is not null`),
    check("users_status_check", oneOf(t.status, USER_ACCOUNT_STATUSES)),
    check("users_commission_rate_check", sql`${t.commissionRate} between 0 and 100`),
    check(
      "users_pos_pin_check",
      sql`(${t.posPinHash} is null) = (${t.posPinSalt} is null) and (${t.posPinHash} is null) = (${t.posPinSetAt} is null)`,
    ),
    check(
      "users_sign_in_extension_check",
      sql`(${t.signInExtensionUntil} is null) = (${t.signInExtensionGrantedById} is null) and (${t.signInExtensionUntil} is null) = (${t.signInExtensionGrantedAt} is null) and (${t.signInExtensionUntil} is null) = (${t.signInExtensionGrantedByName} is null)`,
    ),
  ],
);

/**
 * The branches a staff account may work at (`User.locationIds`). No rows is
 * every branch. `position` keeps the order the list was saved in.
 */
export const userLocations = table(
  "user_locations",
  {
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // No action: a branch someone works at cannot be deleted, as lib/locations/references.ts refuses today.
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "user_locations_location_id_fkey" }),
    position: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.locationId] }),
    // Who works at a branch (the salesperson picker, the staff list's filter).
    index("user_locations_location_id_idx").on(t.locationId),
  ],
);

/** The tills a staff account may work at (`User.registerIds`). No rows is every till. */
export const userRegisters = table(
  "user_registers",
  {
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // No action: a till someone is assigned to cannot be deleted, as today.
    registerId: idRef()
      .notNull()
      .references((): AnyPgColumn => registers._id, { name: "user_registers_register_id_fkey" }),
    position: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.registerId] }), index("user_registers_register_id_idx").on(t.registerId)],
);

/**
 * Roles review 20: the roles carried beside the main one, at most five and
 * never the main one (the service's rules). No rows is one role only.
 */
export const userExtraRoles = table(
  "user_extra_roles",
  {
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: idRef()
      .notNull()
      .references(() => roles._id),
    position: integer().notNull(),
  },
  // Who holds a role as an extra one (the role list's counts, a role's holders).
  (t) => [primaryKey({ columns: [t.userId, t.roleId] }), index("user_extra_roles_role_id_idx").on(t.roleId)],
);

/**
 * G6 (branch scope audit): at a branch listed here, the till rights come
 * from this role instead of the main one. One till role per branch.
 */
export const userBranchRoles = table(
  "user_branch_roles",
  {
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // No action, as user_locations.
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "user_branch_roles_location_id_fkey" }),
    roleId: idRef()
      .notNull()
      .references(() => roles._id),
    position: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.locationId] }), index("user_branch_roles_role_id_idx").on(t.roleId)],
);

// ============================================
// Better Auth's own tables
// ============================================

/** Better Auth's `session`. `client` is the session's audience (lib/auth/session-audience.ts). */
export const authSessions = table(
  "auth_sessions",
  {
    id: idPk(),
    expiresAt: at().notNull(),
    token: text().notNull(),
    ...timestamps(),
    ipAddress: text(),
    userAgent: text(),
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    client: text(),
  },
  (t) => [uniqueIndex("auth_sessions_token_key").on(t.token), index("auth_sessions_user_id_idx").on(t.userId)],
);

/** Better Auth's `account`: a way to sign in. posify has only email and password (`password` is its hash). */
export const authAccounts = table(
  "auth_accounts",
  {
    id: idPk(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: at(),
    refreshTokenExpiresAt: at(),
    scope: text(),
    password: text(),
    ...timestamps(),
  },
  (t) => [index("auth_accounts_user_id_idx").on(t.userId)],
);

/** Better Auth's `verification`: short-lived values (the two-factor plugin's codes among them). */
export const authVerifications = table(
  "auth_verifications",
  {
    id: idPk(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: at().notNull(),
    ...timestamps(),
  },
  (t) => [index("auth_verifications_identifier_idx").on(t.identifier)],
);

/** The two-factor plugin's `twoFactor`: the TOTP secret and backup codes, both stored encrypted by Better Auth. */
export const authTwoFactors = table(
  "auth_two_factors",
  {
    id: idPk(),
    secret: text().notNull(),
    backupCodes: text().notNull(),
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    verified: boolean().default(true),
    failedVerificationCount: integer().default(0),
    lockedUntil: at(),
  },
  (t) => [index("auth_two_factors_secret_idx").on(t.secret), index("auth_two_factors_user_id_idx").on(t.userId)],
);

/** Better Auth's `rateLimit` (`rateLimit.storage: "database"`); `lastRequest` is epoch milliseconds. */
export const authRateLimits = table(
  "auth_rate_limits",
  {
    id: idPk(),
    key: text().notNull(),
    count: integer().notNull(),
    lastRequest: bigint({ mode: "number" }).notNull(),
  },
  (t) => [uniqueIndex("auth_rate_limits_key_key").on(t.key)],
);

// ============================================
// Roles
// ============================================

/**
 * A named set of permissions, held through `users.role_id`, `user_extra_roles`
 * and `user_branch_roles`; none of the three lets a held role be deleted.
 * The system presets' `slug` never changes.
 */
export const roles = table(
  "roles",
  {
    _id: idPk(),
    name: text().notNull(),
    slug: text().notNull(),
    description: text(),
    permissions: text().array().notNull().default([]),
    isSystem: boolean().notNull().default(false),
    /** Where its holders land after signing in; null is the dashboard. */
    homePage: text().$type<RoleHomePage>(),
    /** Which job its holders' dashboard is laid out for; null ("auto") picks one from the keys. */
    dashboardFocus: text().$type<DashboardFocus>(),
    /** When an account was last given this role, so a delete racing that assignment conflicts with it. */
    assignedAt: at(),
    /** Roles review 7: given to nobody new; whoever holds it keeps it. */
    archivedAt: at(),
    /** Roles review 3: preset keys the owner chose not to add after an upgrade; null until one is. */
    dismissedPresetKeys: text().array(),
    /** Roles review 3: the catalogue as it stood when the role was last saved. */
    catalogueKeys: text().array(),
    /** Roles review 11: the role's limits at the till; null or a missing key is the business default. */
    limits: jsonb().$type<RoleLimits>(),
    limitsUpdatedAt: at(),
    /** Roles review 12: the weekly times its holders may be signed in, on the business's clock; null is any time. */
    signInHours: jsonb().$type<{ enabled: boolean; windows: Array<{ day: number; from: string; to: string }> }>(),
    /** Roles review 13: its holders must set up two-step verification first. */
    requireTwoFactor: boolean(),
    securityUpdatedAt: at(),
    /** HRM P36: its holders sign in only in their published shift (± the margin) or while clocked in; only while HR is on. */
    signInByRoster: boolean().notNull().default(false),
    signInRosterMarginMinutes: integer().notNull().default(30),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("roles_slug_key").on(t.slug),
    check("roles_home_page_check", oneOf(t.homePage, ROLE_HOME_PAGES)),
    check("roles_dashboard_focus_check", oneOf(t.dashboardFocus, DASHBOARD_FOCUSES)),
    check("roles_sign_in_roster_margin_minutes_check", sql`${t.signInRosterMarginMinutes} between 0 and 240`),
  ],
);

// ============================================
// Settings
// ============================================

/**
 * One section's stored values. Its shape, defaults and validation live in
 * code (models/settings.model.ts today, lib/settings/sections/*), and every
 * reader fills a missing key from the defaults, as Mongo's sub-schemas did.
 */
type SettingsSection = Record<string, unknown>;

/**
 * The business's settings: exactly one row, its `key` always "singleton".
 * Each section (Settings → its tab) is a JSONB column; a section added later
 * is a new column with default `{}`.
 *
 * Inside the JSON, ids are strings. Two of them name rows another table
 * would key: `pos.quickKeys` (products) and
 * `accounting.branchCashAccounts[].locationId` (a branch, whose deletion it
 * blocks today). JSON cannot hold a foreign key, so the services keep
 * checking those, as lib/locations/references.ts does now.
 */
export const settings = table(
  "settings",
  {
    _id: idPk(),
    key: text().notNull().default("singleton"),
    general: jsonb().$type<SettingsSection>().notNull().default({}),
    appearance: jsonb().$type<SettingsSection>().notNull().default({}),
    email: jsonb().$type<SettingsSection>().notNull().default({}),
    sms: jsonb().$type<SettingsSection>().notNull().default({}),
    maintenance: jsonb().$type<SettingsSection>().notNull().default({}),
    security: jsonb().$type<SettingsSection>().notNull().default({}),
    storage: jsonb().$type<SettingsSection>().notNull().default({}),
    tax: jsonb().$type<SettingsSection>().notNull().default({}),
    numbering: jsonb().$type<SettingsSection>().notNull().default({}),
    receipt: jsonb().$type<SettingsSection>().notNull().default({}),
    tenders: jsonb().$type<SettingsSection>().notNull().default({}),
    pos: jsonb().$type<SettingsSection>().notNull().default({}),
    inventory: jsonb().$type<SettingsSection>().notNull().default({}),
    loyalty: jsonb().$type<SettingsSection>().notNull().default({}),
    giftCards: jsonb().$type<SettingsSection>().notNull().default({}),
    accounting: jsonb().$type<SettingsSection>().notNull().default({}),
    notifications: jsonb().$type<SettingsSection>().notNull().default({}),
    /** Settings → Quotations: the switch, the days, the terms, the prices a sale takes (docs/QUOTATION_PLAN.md P15). */
    quotations: jsonb().$type<SettingsSection>().notNull().default({}),
    /** HRM: the HR switch and its rules (lib/settings/sections/hr.ts, docs/HRM_PLAN.md §4.15). */
    hr: jsonb().$type<SettingsSection>().notNull().default({}),
    /** CRM: quiet hours, the offer limits, the opt-out line, history kept, the Coupons switch (docs/CRM_PLAN.md §4.9). */
    marketing: jsonb().$type<SettingsSection>().notNull().default({}),
    /** BT port wave 8: Settings → Restaurant (lib/settings/sections/restaurant.ts). */
    restaurant: jsonb().$type<SettingsSection>().notNull().default({}),
    /** BT port wave 5: Appointments' policies, staff levels and booking pages (lib/appointments/appointment-settings.ts). */
    appointments: jsonb().$type<SettingsSection>().notNull().default({}),
    /**
     * BT port wave 0: the shop's one business type (lib/business-type/catalogue.ts), chosen in /install and locked
     * from then on. Written only by setBusinessType() (lib/business-type); never in the settings PUT. Null: not
     * installed yet.
     */
    businessType: text(),
    /** When the type was locked (the install, or the migration for a shop installed before it). */
    businessTypeLockedAt: at(),
    /** Set once by the install wizard; it hard-locks /install. Never in the settings PUT. */
    installedAt: at(),
    /** The wizard's short lease while it creates the owner (lib/install/status.ts). */
    installClaimedAt: at(),
    /**
     * How many times the settings API has saved each section: a save goes
     * through only while the sections it writes still hold the count it read.
     * A section's key is absent until its first save.
     */
    sectionRevisions: jsonb().$type<Partial<Record<string, number>>>().notNull().default({}),
    updatedBy: text(),
    ...timestamps(),
  },
  // The unique key and the CHECK together allow one row, no more.
  (t) => [uniqueIndex("settings_key_key").on(t.key), check("settings_key_check", sql`${t.key} = 'singleton'`)],
);

// ============================================
// Activity log
// ============================================

/**
 * One administrative action: write-once (T3.7's trigger refuses UPDATE and
 * DELETE, except deleting rows past the 730-day retention).
 *
 * `user_id` is a plain key (no action): the rows in a person's name are their
 * records (lib/access/staff-records.ts), so an account that has any is
 * suspended, never deleted, as today. Refusing the delete updates no row,
 * so the trigger has nothing to refuse.
 */
export const auditLogs = table(
  "audit_logs",
  {
    _id: idPk(),
    action: text().$type<AuditAction>().notNull(),
    resource: text().$type<AuditResource>().notNull(),
    /** Not always an id of ours: some resources are named by a key. */
    resourceId: text(),
    resourceName: text(),
    userId: idRef().references(() => users.id),
    userEmail: text(),
    /** The actor's role at the time. */
    userRole: text(),
    // `changes` (IAuditLog), one column per key.
    changesBefore: jsonb().$type<Record<string, unknown>>(),
    changesAfter: jsonb().$type<Record<string, unknown>>(),
    changesFields: text().array(),
    /** The English summary, searched by the Activity log. */
    changesSummary: text(),
    /** The same summary as a message under `activityLog.summaries.`, so a reader gets it in their language. */
    changesSummaryKey: text(),
    changesSummaryValues: jsonb().$type<SummaryValues>(),
    /** ip, userAgent, requestId, method, path, and any context of the action's own. */
    metadata: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    success: boolean().notNull().default(true),
    errorMessage: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("audit_logs_user_id_created_at_idx").on(t.userId, t.createdAt.desc().nullsFirst()),
    index("audit_logs_resource_resource_id_created_at_idx").on(
      t.resource,
      t.resourceId,
      t.createdAt.desc().nullsFirst(),
    ),
    index("audit_logs_action_created_at_idx").on(t.action, t.createdAt.desc().nullsFirst()),
    index("audit_logs_resource_action_created_at_idx").on(t.resource, t.action, t.createdAt.desc().nullsFirst()),
    index("audit_logs_success_created_at_idx").on(t.success, t.createdAt.desc().nullsFirst()),
    // The lists sort by createdAt, newest first, then id: one request often
    // writes several rows in the same millisecond. It serves the retention
    // cleanup too.
    index("audit_logs_created_at_id_idx").on(t.createdAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    // The schema enums refused an unlisted action or resource at write time;
    // so do these (config/audit.config.ts).
    check("audit_logs_action_check", oneOf(t.action, AUDIT_ACTIONS)),
    check("audit_logs_resource_check", oneOf(t.resource, AUDIT_RESOURCES)),
  ],
);

// ============================================
// Notifications and outgoing messages
// ============================================

/** The bell's inbox: one row per person per event, gone after 90 days. */
export const notifications = table(
  "notifications",
  {
    _id: idPk(),
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text().$type<NotificationType>().notNull(),
    title: text().notNull(),
    message: text().notNull(),
    /** App-relative (`/purchasing/orders/…`) or absolute; the drawer adds the locale. */
    link: text(),
    data: jsonb().$type<Record<string, unknown>>(),
    /** One event reaches one person once: `${type}:${subject}` (lib/notifications/dispatch.ts). */
    dedupeKey: text(),
    isRead: boolean().notNull().default(false),
    isArchived: boolean().notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index("notifications_user_id_created_at_idx").on(t.userId, t.createdAt.desc().nullsFirst()),
    index("notifications_user_id_is_read_idx").on(t.userId, t.isRead),
    index("notifications_user_id_is_archived_created_at_idx").on(
      t.userId,
      t.isArchived,
      t.createdAt.desc().nullsFirst(),
    ),
    index("notifications_user_id_updated_at_idx").on(t.userId, t.updatedAt.desc().nullsFirst()),
    uniqueIndex("notifications_user_id_dedupe_key_key").on(t.userId, t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
    // Retention: 90 days.
    index("notifications_created_at_idx").on(t.createdAt),
    check("notifications_type_check", oneOf(t.type, NOTIFICATION_TYPES)),
  ],
);

/**
 * CRM 2 P51: a browser a staff member gets push notifications in (Web Push),
 * web only: posify has no app of its own and never pushes to a customer.
 * The endpoint is the browser's; `p256dh` and
 * `auth` encrypt a message to it. Goes with the account; turned off
 * (`is_active`) when the browser refuses it or its sign-in is revoked.
 */
export const pushDevices = table(
  "push_devices",
  {
    _id: idPk(),
    userId: idRef()
      .notNull()
      .references(() => users.id, { name: "push_devices_user_id_fkey", onDelete: "cascade" }),
    endpoint: text().notNull(),
    p256dh: text().notNull(),
    auth: text().notNull(),
    /** When the browser says the subscription runs out, in epoch milliseconds; null: no end given. */
    expirationTime: bigint({ mode: "number" }),
    /** The sign-in that registered it: revoking that session turns it off. */
    sessionId: text(),
    locale: text(),
    userAgent: text(),
    isActive: boolean().notNull().default(true),
    lastSeenAt: at().notNull().defaultNow(),
    failedAt: at(),
    failureReason: text(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("push_devices_endpoint_key").on(t.endpoint),
    index("push_devices_user_id_is_active_idx").on(t.userId, t.isActive),
    index("push_devices_session_id_idx").on(t.sessionId).where(sql`${t.sessionId} is not null`),
    check("push_devices_failure_reason_check", sql`${t.failureReason} is null or char_length(${t.failureReason}) <= 500`),
  ],
);

/**
 * CRM 2 P49: a report sent by itself (Reports → "Send regularly"): which
 * report with which filters, the period each run covers, how often and at
 * which hour (the business's clock), PDF or CSV, and to which staff. Each run
 * is made with the recipient's own permissions and branches, so someone who
 * may not see the report gets nothing; recipients are only ever staff.
 */
export const reportSchedules = table(
  "report_schedules",
  {
    _id: idPk(),
    /** The report's key in lib/reports/report-catalog.ts. */
    reportKey: text().notNull(),
    filters: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    period: text().$type<ReportSchedulePeriod>().notNull(),
    frequency: jsonb().$type<ReportScheduleFrequency>().notNull(),
    hour: integer().notNull(),
    recipientUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    format: text().$type<ReportScheduleFormat>().notNull(),
    isActive: boolean().notNull().default(true),
    lastSentAt: at(),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "report_schedules_created_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    // The hourly cron's pick.
    index("report_schedules_is_active_hour_idx").on(t.isActive, t.hour),
    check("report_schedules_period_check", oneOf(t.period, REPORT_SCHEDULE_PERIODS)),
    check("report_schedules_format_check", oneOf(t.format, REPORT_SCHEDULE_FORMATS)),
    check("report_schedules_hour_check", sql`${t.hour} between 0 and 23`),
  ],
);

/** models/email-delivery.model.ts */
const EMAIL_DELIVERY_STATUSES = allOf<EmailDeliveryStatus>()([
  "queued",
  "sending",
  "retrying",
  "sent",
  "failed",
  "cancelled",
]);

/** One queued email and its delivery attempts (lib/email). */
export const emailDeliveries = table(
  "email_deliveries",
  {
    _id: idPk(),
    to: text().notNull(),
    subject: text().notNull(),
    from: text(),
    replyTo: text(),
    html: text(),
    text: text(),
    /** `content` is base64: JSON holds no bytes, where Mongo kept a Buffer. */
    attachments: jsonb().$type<Array<{ filename: string; content: string; contentType?: string }>>(),
    category: text().notNull().default("transactional"),
    /** Extra SMTP headers, held with the job so a retry sends the same message. */
    headers: jsonb().$type<Record<string, string>>(),
    /** One email per event per recipient; only notifications set it. */
    dedupeKey: text(),
    status: text().$type<(typeof EMAIL_DELIVERY_STATUSES)[number]>().notNull().default("queued"),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(4),
    nextAttemptAt: at(),
    lastAttemptAt: at(),
    sentAt: at(),
    lastError: text(),
    /** The mail server refused the recipient for good: the address is dead. */
    hardBounce: boolean(),
    providerMessageId: text(),
    /**
     * CRM (P19): the customer's message history row this email is, so its
     * delivery moves that row too. No foreign key: this row goes after 90
     * days, the history stays for months.
     */
    customerMessageId: idRef(),
    expiresAt: at(),
    ...timestamps(),
  },
  (t) => [
    index("email_deliveries_to_idx").on(t.to),
    index("email_deliveries_category_idx").on(t.category),
    index("email_deliveries_status_next_attempt_at_created_at_idx").on(t.status, t.nextAttemptAt, t.createdAt),
    uniqueIndex("email_deliveries_dedupe_key_key").on(t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
    // Retention: 90 days, or when `expires_at` passes.
    index("email_deliveries_created_at_idx").on(t.createdAt),
    index("email_deliveries_expires_at_idx").on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
    check("email_deliveries_status_check", oneOf(t.status, EMAIL_DELIVERY_STATUSES)),
  ],
);

/** models/sms-delivery.model.ts */
const SMS_DELIVERY_STATUSES = allOf<SmsDeliveryStatus>()([
  "queued",
  "sending",
  "retrying",
  "sent",
  "delivered",
  "undelivered",
  "failed",
]);
/** The model's `provider` enum (a literal union there). */
const SMS_PROVIDERS = ["twilio", "http"] as const;

/**
 * One queued text and its delivery. `sent` means the provider accepted it;
 * `delivered`, `undelivered` and a later `failed` are the carrier's verdict,
 * posted back to the delivery-receipt webhook.
 */
export const smsDeliveries = table(
  "sms_deliveries",
  {
    _id: idPk(),
    /** E.164. */
    to: text().notNull(),
    body: text().notNull(),
    category: text().notNull().default("notification"),
    /** One text per event per recipient. */
    dedupeKey: text(),
    status: text().$type<(typeof SMS_DELIVERY_STATUSES)[number]>().notNull().default("queued"),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(4),
    nextAttemptAt: at(),
    lastAttemptAt: at(),
    sentAt: at(),
    deliveredAt: at(),
    /** G8: "http" is the generic gateway (Settings → SMS). */
    provider: text().$type<(typeof SMS_PROVIDERS)[number]>().notNull().default("twilio"),
    providerMessageId: text(),
    /** Billable segments, as the provider counted them. */
    segments: integer(),
    errorCode: text(),
    lastError: text(),
    /** CRM (P19): the customer's message history row this text is; no foreign key, as on `email_deliveries`. */
    customerMessageId: idRef(),
    expiresAt: at(),
    ...timestamps(),
  },
  (t) => [
    index("sms_deliveries_to_idx").on(t.to),
    index("sms_deliveries_category_idx").on(t.category),
    index("sms_deliveries_status_next_attempt_at_created_at_idx").on(t.status, t.nextAttemptAt, t.createdAt),
    uniqueIndex("sms_deliveries_dedupe_key_key").on(t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
    // How a delivery receipt finds its row.
    uniqueIndex("sms_deliveries_provider_message_id_key")
      .on(t.providerMessageId)
      .where(sql`${t.providerMessageId} is not null`),
    // Retention: 90 days, or when `expires_at` passes.
    index("sms_deliveries_created_at_idx").on(t.createdAt),
    index("sms_deliveries_expires_at_idx").on(t.expiresAt).where(sql`${t.expiresAt} is not null`),
    check("sms_deliveries_status_check", oneOf(t.status, SMS_DELIVERY_STATUSES)),
    check("sms_deliveries_provider_check", oneOf(t.provider, SMS_PROVIDERS)),
  ],
);

// ============================================
// Requests, sign-in throttling, tokens, jobs
// ============================================

/** IDEMPOTENCY_STATUS in models/idempotency-record.model.ts (its type is not exported). */
const IDEMPOTENCY_STATUSES = ["in_progress", "done"] as const;

/**
 * One request that must not run twice, and the answer a retry gets
 * (lib/api-next/idempotency.ts). `scope` is whose key it is. Lives a day.
 */
export const idempotencyRecords = table(
  "idempotency_records",
  {
    _id: idPk(),
    scope: text().notNull(),
    key: text().notNull(),
    /** The endpoint the key was first used on (`checkout.orders.place`). */
    routeId: text().notNull(),
    /** sha256 of the parsed request body: a key reused for another body is refused. */
    requestHash: text().notNull(),
    status: text().$type<(typeof IDEMPOTENCY_STATUSES)[number]>().notNull(),
    /** When the request now running took the key; a long-dead one is taken over. */
    lockedAt: at().notNull(),
    responseStatus: integer(),
    /** The answer's JSON, exactly as it was sent. */
    responseBody: text(),
    responseHeaders: jsonb().$type<Record<string, string>>(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    // The insert that claims a key is refused for the second request by this index.
    uniqueIndex("idempotency_records_scope_key_key").on(t.scope, t.key),
    // Retention: 24 hours.
    index("idempotency_records_created_at_idx").on(t.createdAt),
    check("idempotency_records_status_check", oneOf(t.status, IDEMPOTENCY_STATUSES)),
  ],
);

/**
 * Failed sign-in counters behind "Max login attempts" and "Lockout duration"
 * (lib/login-lockout.ts, which does every change atomically). Gone a day after
 * the last change.
 */
export const loginAttempts = table(
  "login_attempts",
  {
    _id: idPk(),
    /** `<email>|<client ip>`. */
    identifier: text().notNull(),
    attempts: integer().notNull().default(0),
    lastAttempt: at().notNull().defaultNow(),
    lockedUntil: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("login_attempts_identifier_key").on(t.identifier),
    // Retention: a day after `updated_at`.
    index("login_attempts_updated_at_idx").on(t.updatedAt),
  ],
);

/** models/password-reset.model.ts */
const PASSWORD_TOKEN_PURPOSES = allOf<PasswordTokenPurpose>()(["reset", "invite"]);
const PASSWORD_TOKEN_CHANNELS = allOf<PasswordTokenChannel>()(["email", "sms"]);

/**
 * A password link or texted recovery: only the token's sha256 is kept. A
 * reset lives an hour, an invite seven days (PASSWORD_TOKEN_LIFETIME_MS); the
 * row is deleted a day after it expires.
 */
export const passwordResets = table(
  "password_resets",
  {
    _id: idPk(),
    userId: idRef()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** sha256 of the raw token in the link. */
    token: text().notNull(),
    purpose: text().$type<(typeof PASSWORD_TOKEN_PURPOSES)[number]>().notNull().default("reset"),
    /** G8: how the holder proved they own the account; null is an emailed link. */
    channel: text().$type<(typeof PASSWORD_TOKEN_CHANNELS)[number]>(),
    // The model's default: a reset's hour. Every write sets it.
    expiresAt: at()
      .notNull()
      .default(sql`now() + interval '1 hour'`),
    used: boolean().notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index("password_resets_user_id_idx").on(t.userId),
    index("password_resets_token_idx").on(t.token),
    // Retention: a day after `expires_at`.
    index("password_resets_expires_at_idx").on(t.expiresAt),
    check("password_resets_purpose_check", oneOf(t.purpose, PASSWORD_TOKEN_PURPOSES)),
    check("password_resets_channel_check", oneOf(t.channel, PASSWORD_TOKEN_CHANNELS)),
  ],
);

/** models/phone-otp.model.ts */
const PHONE_OTP_PURPOSES = allOf<PhoneOtpPurpose>()(["recovery", "verify"]);

/**
 * G8: one texted code (lib/auth/phone-otp.ts); only a keyed hash of it is
 * kept. Deleted a day after it expires.
 *
 * Its user key cascades, as password links do. Today staffRecords
 * (lib/access/staff-records.ts) counts a code as one of the person's records,
 * because PhoneOtp is missing from its NOT_THEIR_WORK list; T4.1, porting
 * that list, decides whether it should.
 */
export const phoneOtps = table(
  "phone_otps",
  {
    _id: idPk(),
    /** E.164. */
    phone: text().notNull(),
    purpose: text().$type<(typeof PHONE_OTP_PURPOSES)[number]>().notNull(),
    /** The account it is for: the verifying holder, or the account a recovery number belongs to. */
    userId: idRef().references(() => users.id, { onDelete: "cascade" }),
    codeHash: text().notNull(),
    /** Wrong tries so far; the code dies at `maxAttempts`. */
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(5),
    expiresAt: at().notNull(),
    /** Spent by a right answer, or replaced by a newer code. */
    consumedAt: at(),
    ip: text(),
    ...timestamps(),
  },
  (t) => [
    // The live code of a number, and how many were sent in the last hour.
    index("phone_otps_phone_purpose_created_at_idx").on(t.phone, t.purpose, t.createdAt.desc().nullsFirst()),
    // Retention: 24 hours after `expires_at`.
    index("phone_otps_expires_at_idx").on(t.expiresAt),
    check("phone_otps_purpose_check", oneOf(t.purpose, PHONE_OTP_PURPOSES)),
  ],
);

/**
 * The shared rate limiter's counters (lib/rate-limit.ts): one row per caller
 * per window, so every app instance counts against the same limit. The key
 * is the row's identity, as `counters.name` is: the Mongo `_id` was never
 * read.
 */
export const rateLimitCounters = table(
  "rate_limit_counters",
  {
    /** `<identifier>:<window start>`. */
    key: text().primaryKey(),
    count: integer().notNull().default(0),
    /** When this window ends; the row is deleted then. Every read compares against it. */
    resetAt: at().notNull(),
  },
  (t) => [index("rate_limit_counters_reset_at_idx").on(t.resetAt)],
);

const CRON_RUN_STATUSES = ["ok", "failed"] as const;

/**
 * The last time each background job ran, written by the job itself;
 * lib/cron/health.ts raises the ones gone quiet. One row per job, keyed by
 * its route slug: the Mongo `_id` was never read.
 */
export const cronRuns = table(
  "cron_runs",
  {
    /** Route slug, e.g. "messaging-outbox". */
    job: text().primaryKey(),
    lastRunAt: at().notNull(),
    lastStatus: text().$type<(typeof CRON_RUN_STATUSES)[number]>().notNull().default("ok"),
    /** Truncated failure text, for the operator. */
    lastError: text(),
    /** Consecutive failures, so a job that runs but never succeeds is visible. */
    consecutiveFailures: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    check("cron_runs_last_status_check", oneOf(t.lastStatus, CRON_RUN_STATUSES)),
    check("cron_runs_consecutive_failures_check", sql`${t.consecutiveFailures} >= 0`),
  ],
);
