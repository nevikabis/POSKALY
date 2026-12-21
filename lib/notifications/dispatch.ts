import { and, asc, eq, sql } from "drizzle-orm";
import { hasPermission, resolvePermissions, type PermissionRequirement } from "@/lib/access/permissions";
import type { LocationScope } from "@/lib/access/scope";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { absoluteUrl, brandedEmailHtml } from "@/lib/email/email-layout";
import { isEmailDeliveryConfigured, sendEmail } from "@/lib/email/email";
import type { CustomerMessageDraft } from "@/lib/marketing/customer-messages";
import { NOTIFICATION_EVENTS } from "@/lib/notifications/notification-events";
import { fitDedupeKey, fitLink } from "@/lib/notifications/notification-limits";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { sendPushToUser } from "@/lib/notifications/push-notifications";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import {
  normalizeNotificationSettings,
  type CustomerNoticeKey,
  type EventChannels,
  type NotificationEventKey,
} from "@/lib/settings/sections/notifications";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { sendSms } from "@/lib/sms/sms";
import { buildNotificationSmsBody, smsStoreName } from "@/lib/sms/sms-text";
import { isSmsReady } from "@/lib/sms/sms-verification";
import type { NotificationType } from "@/lib/notifications/notification-types";
import { db } from "@/lib/pg/client";
import { notifications, roles, userExtraRoles, userLocations, users } from "@/lib/pg/schema/identity";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * Every notification the app sends goes through ONE function,
 * `dispatchNotification` (N1, on F1's in-app core): the in-app row in the
 * bell, then the email, then the text — each only where Settings →
 * Notifications switched that channel on for the event, email only once SMTP
 * is set up, a text only once SMS is on AND its sender passed a test.
 *
 * Each recipient reads it in their own language: the content is rendered per
 * locale (the account's own, else the business's default) by the caller's
 * `render(t)`, from the locale files.
 *
 * `dedupeKey` makes an event reach a person once: the in-app row's unique
 * index stops a repeat for an account, and each outbox's own key stops a
 * repeat email or text (also for a customer, who has no row). A repeat stops
 * at the row, so an event that fires twice never mails or texts twice.
 *
 * A customer recipient's email and text are kept in their message history
 * (docs/CRM_PLAN.md P19) when the caller names the message (`customerMessage`)
 * and the recipient (`customerId`): the outbox writes it.
 *
 * Never throws: a notification must not fail the sale, receipt or job that
 * raised it. Failures are logged and counted in the result.
 */

export interface NotificationRecipient {
  /** An account: gets the in-app row. A customer has none. */
  userId?: string;
  name?: string;
  email?: string;
  phone?: string;
  /** The language to write in; the business's default when absent. */
  locale?: string;
  /** A staff recipient's branches (`staffRecipients`): null for every branch. */
  branches?: readonly string[] | null;
  /** A customer: what they are sent is kept in their message history. */
  customerId?: string;
}

export interface NotificationContent {
  title: string;
  message: string;
  /** The email's body paragraphs; `[message]` when absent. */
  paragraphs?: string[];
  /** Extra HTML after the paragraphs (a table of rows). Escape its values. */
  bodyHtml?: string;
  /** The text message's words; the message when absent. */
  sms?: string;
  /** The email button's label; "Open" when absent. */
  actionLabel?: string;
  /** "Hello {name}," for a customer. */
  greeting?: string;
  /** A line under the email's card. */
  note?: string;
  /** The email's button when the notice has no link of its own: a template's (docs/CRM_PLAN.md P12). */
  button?: { label: string; url: string } | null;
  /** The message template whose words went out, for the customer's history. */
  templateId?: string | null;
}

export interface DispatchOptions {
  type: NotificationType;
  /** The staff event whose Settings → Notifications row picks the channels. */
  event?: NotificationEventKey;
  /** A customer notice: email and text by Settings → Notifications → Customers; never in-app. */
  customerNotice?: CustomerNoticeKey;
  /** Channels for a system event that has no settings row (default: in-app only). */
  channels?: Partial<EventChannels>;
  recipients: readonly NotificationRecipient[];
  render: (t: NotificationTranslator, recipient: NotificationRecipient) => NotificationContent;
  /** App-relative (`/purchases/orders/…`) or absolute. */
  link?: string;
  data?: Record<string, unknown>;
  /** `${type}:${subject}` — one event reaches one person once. */
  dedupeKey?: string;
  settings?: ISettingsData;
  /** The message a customer recipient's history records (the template event, and who pressed send). */
  customerMessage?: Pick<CustomerMessageDraft, "kind" | "event" | "sentBy">;
}

export interface DispatchResult {
  /** In-app rows written. */
  created: number;
  /** Recipients who already had this event. */
  duplicates: number;
  emails: number;
  texts: number;
  failed: number;
}

const EMPTY: DispatchResult = { created: 0, duplicates: 0, emails: 0, texts: 0, failed: 0 };

/**
 * The business's settings, for a dispatch whose caller passed none.
 */
async function currentSettings(): Promise<ISettingsData> {
  return await getSettingsLean();
}

/**
 * The bell row's id, or null when this event already reached the person:
 * the (user, dedupe key) unique index turns the insert into nothing.
 */
async function insertNotificationRow(row: typeof notifications.$inferInsert): Promise<string | null> {
  const [created] = await db
    .insert(notifications)
    .values(row)
    .onConflictDoNothing({
      target: [notifications.userId, notifications.dedupeKey],
      where: sql`${notifications.dedupeKey} is not null`,
    })
    .returning({ _id: notifications._id });
  return created?._id ?? null;
}

function clip(value: string, max: number): string {
  const text = value.trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The channels an event goes out on, from Settings → Notifications. */
export function channelsFor(
  options: Pick<DispatchOptions, "event" | "customerNotice" | "channels">,
  settings: Pick<ISettingsData, "notifications"> | null | undefined,
): EventChannels {
  const configured = normalizeNotificationSettings(settings?.notifications);
  if (options.event) return configured.events[options.event];
  if (options.customerNotice) return { inApp: false, push: false, ...configured.customers[options.customerNotice] } as EventChannels;
  return { inApp: true, email: false, sms: false, push: false, ...options.channels };
}

export async function dispatchNotification(options: DispatchOptions): Promise<DispatchResult> {
  const result: DispatchResult = { ...EMPTY };
  // A key or link longer than the row holds is shortened, never refused: the alert still goes out.
  const dedupeKey = options.dedupeKey ? fitDedupeKey(options.dedupeKey) : undefined;
  const rowLink = fitLink(options.link);
  const recipients = dedupeRecipients(options.recipients);
  if (recipients.length === 0) return result;

  let settings: ISettingsData;
  try {
    settings = options.settings ?? (await currentSettings());
  } catch (error) {
    console.error("dispatchNotification: no database", error);
    return { ...EMPTY, failed: recipients.length };
  }

  const channels = channelsFor(options, settings);
  const wantsEmail = channels.email && isEmailDeliveryConfigured(settings);
  const wantsSms = channels.sms && isSmsReady(settings);
  if (!channels.inApp && !wantsEmail && !wantsSms && !channels.push) return result;

  const fallbackLocale = settings.general?.defaultLanguage;
  const storeName = smsStoreName(settings.general?.storeName);
  const defaultCountry = partyDefaultsFrom(settings).defaultCountry ?? undefined;
  const includeLinks = settings.sms?.includeLinks !== false;

  await Promise.all(
    recipients.map(async (recipient) => {
      try {
        const t = notificationTranslator(recipient.locale || fallbackLocale);
        const content = options.render(t, recipient);

        let notificationId: string | undefined;
        if (recipient.userId && channels.inApp) {
          notificationId =
            (await insertNotificationRow({
              userId: recipient.userId,
              type: options.type,
              title: clip(content.title, 100),
              message: clip(content.message, 500),
              link: rowLink,
              data: options.data ?? null,
              dedupeKey: dedupeKey || null,
            })) ?? undefined;
          if (!notificationId) {
            // This event already reached this person: no second email or text.
            result.duplicates += 1;
            return;
          }
          result.created += 1;
        }

        const deliveryKey = (channel: "email" | "sms", address: string) =>
          dedupeKey ? `${dedupeKey}:${channel}:${recipient.userId || address.toLowerCase()}` : undefined;
        const customerMessage =
          options.customerMessage && recipient.customerId && !recipient.userId
            ? { ...options.customerMessage, customerId: recipient.customerId, templateId: content.templateId ?? null }
            : undefined;

        if (wantsEmail && recipient.email) {
          const sent = await sendEmail({
            to: recipient.email,
            subject: content.title,
            html: brandedEmailHtml({
              settings,
              t,
              title: content.title,
              greeting: content.greeting,
              paragraphs: content.paragraphs ?? [content.message],
              bodyHtml: content.bodyHtml,
              action: options.link
                ? { label: content.actionLabel || t("notifications.email.open", "Open"), url: options.link }
                : (content.button ?? null),
              note: content.note,
            }),
            settings,
            category: options.type,
            dedupeKey: deliveryKey("email", recipient.email),
            customerMessage,
          });
          if (sent) result.emails += 1;
        }

        if (wantsSms && recipient.phone) {
          const to = normalizePhoneNumber(recipient.phone, { defaultCountry });
          if (to) {
            const link = includeLinks && options.link ? absoluteUrl(options.link) ?? undefined : undefined;
            const sent = await sendSms({
              to,
              body: buildNotificationSmsBody({ storeName, message: content.sms ?? content.message, link }),
              category: options.type,
              dedupeKey: deliveryKey("sms", to),
              settings,
              customerMessage,
            });
            if (sent.status === "sent" || sent.status === "retrying") result.texts += 1;
          }
        }

        // An account is staff; a customer/contact has no userId and can never
        // be sent browser push. The usual in-app row remains the dedupe gate
        // whenever it is enabled, while push can still be used on its own.
        if (channels.push && recipient.userId) {
          await sendPushToUser(recipient.userId, {
            title: content.title,
            body: content.message,
            url: options.link,
            tag: dedupeKey ? `${dedupeKey}:${recipient.userId}` : undefined,
            type: options.type,
            notificationId,
          });
        }
      } catch (error) {
        result.failed += 1;
        console.error(`dispatchNotification: ${options.type} to ${recipient.userId ?? "a contact"} failed:`, error);
      }
    }),
  );
  return result;
}

function dedupeRecipients(recipients: readonly NotificationRecipient[]): NotificationRecipient[] {
  const seen = new Set<string>();
  return recipients.filter((recipient) => {
    const key = recipient.userId ? `u:${recipient.userId}` : `c:${recipient.email ?? ""}|${recipient.phone ?? ""}`;
    if (key === "c:|" || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------

/** The columns a recipient is built from; never a PIN or a note. */
const RECIPIENT_COLUMNS = {
  id: users.id,
  name: users.name,
  email: users.email,
  phone: users.phone,
  isOwner: users.isOwner,
  roleId: users.roleId,
  preferences: users.preferences,
};

const ACTIVE = eq(users.status, USER_ACCOUNT_STATUS.ACTIVE);

/** An account's branches or extra roles, from their rows in the order they were saved. */
function idsByUser(rows: ReadonlyArray<{ userId: string; id: string }>): Map<string, string[]> {
  const byUser = new Map<string, string[]>();
  for (const row of rows) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row.id]);
  return byUser;
}

/**
 * Everyone active who holds the permission (the Owner holds every one) and,
 * for an event at a branch, works at it (no branches = every branch). Reads
 * users and roles once per call; notifications are rare enough that no cache
 * is kept.
 */
export async function staffRecipients(params: {
  permission: PermissionRequirement;
  mode?: "any" | "all";
  locationId?: string | null;
}): Promise<NotificationRecipient[]> {
  const [people, roleRows, branchRows, extraRoleRows] = await Promise.all([
    // In the order the accounts were made, as MongoDB's natural order had them.
    db.select(RECIPIENT_COLUMNS).from(users).where(ACTIVE).orderBy(asc(users.id)),
    db.select({ _id: roles._id, permissions: roles.permissions }).from(roles),
    db
      .select({ userId: userLocations.userId, id: userLocations.locationId })
      .from(userLocations)
      .innerJoin(users, and(eq(users.id, userLocations.userId), ACTIVE))
      .orderBy(asc(userLocations.userId), asc(userLocations.position)),
    db
      .select({ userId: userExtraRoles.userId, id: userExtraRoles.roleId })
      .from(userExtraRoles)
      .innerJoin(users, and(eq(users.id, userExtraRoles.userId), ACTIVE))
      .orderBy(asc(userExtraRoles.userId), asc(userExtraRoles.position)),
  ]);
  const branchesByUser = idsByUser(branchRows);
  const extraRolesByUser = idsByUser(extraRoleRows);
  const permissionsByRole = new Map(roleRows.map((role) => [role._id, role.permissions]));
  const branch = params.locationId ? String(params.locationId) : null;

  return people
    .filter((user) => {
      const granted = resolvePermissions({
        isOwner: user.isOwner,
        role: user.roleId ? { permissions: permissionsByRole.get(user.roleId) } : null,
        // Roles review 20: what their extra roles grant counts too.
        extraRoles: (extraRolesByUser.get(user.id) ?? []).map((id) => ({ permissions: permissionsByRole.get(id) })),
      });
      if (!hasPermission(granted, params.permission, params.mode ?? "any")) return false;
      const branches = branchesByUser.get(user.id) ?? [];
      return !branch || user.isOwner || branches.length === 0 || branches.includes(branch);
    })
    .map((user) => {
      const branches = branchesByUser.get(user.id) ?? [];
      return {
        userId: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone || undefined,
        locale: user.preferences?.language || undefined,
        branches: user.isOwner || branches.length === 0 ? null : branches,
      };
    });
}

/** The people a staff event in the catalogue reaches (lib/notifications/notification-events.ts). */
export function eventRecipients(event: NotificationEventKey, locationId?: string | null) {
  return staffRecipients({ permission: [...NOTIFICATION_EVENTS[event].permissions], locationId });
}

/** The Owners: the people a broken deployment or a security event concerns. */
export async function ownerRecipients(): Promise<NotificationRecipient[]> {
  const owners = await db
    .select(RECIPIENT_COLUMNS)
    .from(users)
    .where(and(eq(users.isOwner, true), ACTIVE))
    .orderBy(asc(users.id));
  return owners.map((owner) => ({
    userId: owner.id,
    name: owner.name,
    email: owner.email,
    phone: owner.phone || undefined,
    locale: owner.preferences?.language || undefined,
  }));
}

/**
 * A staff event that gathers many branches (a digest, a cron's batch): the
 * people it concerns are grouped by the branches they work at, and each group
 * gets what `build` makes for that scope — null when there is nothing in their
 * branches. Someone limited to the mall never reads the main branch's figures
 * in a notice the screens would not show them (RV-REL-E).
 */
export async function dispatchEventByScope(
  options: Omit<DispatchOptions, "recipients" | "type" | "render" | "data" | "dedupeKey"> & {
    event: NotificationEventKey;
    build: (scope: LocationScope) => Promise<Pick<DispatchOptions, "render" | "data" | "dedupeKey"> | null>;
  },
): Promise<DispatchResult> {
  const { build, ...rest } = options;
  try {
    const groups = new Map<string, { scope: LocationScope; recipients: NotificationRecipient[] }>();
    for (const recipient of await eventRecipients(options.event)) {
      const ids = recipient.branches ? [...recipient.branches].sort() : null;
      const key = ids ? ids.join(",") : "*";
      const group = groups.get(key) ?? { scope: { locationIds: ids, registerIds: null }, recipients: [] };
      group.recipients.push(recipient);
      groups.set(key, group);
    }
    const total = { ...EMPTY };
    for (const group of groups.values()) {
      const content = await build(group.scope);
      if (!content) continue;
      const result = await dispatchNotification({
        ...rest,
        ...content,
        type: NOTIFICATION_EVENTS[options.event].type,
        recipients: group.recipients,
      });
      for (const field of Object.keys(total) as Array<keyof DispatchResult>) total[field] += result[field];
    }
    return total;
  } catch (error) {
    console.error(`dispatchEventByScope ${options.event} failed:`, error);
    return { ...EMPTY, failed: 1 };
  }
}

/** A staff event to everyone it concerns at a branch, in one call. */
export async function dispatchEvent(
  options: Omit<DispatchOptions, "recipients" | "type"> & { event: NotificationEventKey; locationId?: string | null },
): Promise<DispatchResult> {
  try {
    const recipients = await eventRecipients(options.event, options.locationId);
    return await dispatchNotification({ ...options, type: NOTIFICATION_EVENTS[options.event].type, recipients });
  } catch (error) {
    console.error(`dispatchEvent ${options.event} failed:`, error);
    return { ...EMPTY, failed: 1 };
  }
}
