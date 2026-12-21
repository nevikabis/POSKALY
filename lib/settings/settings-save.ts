import "server-only";

import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { featureUnavailableMessage, hasFeature } from "@/lib/business-type";
import { reloadAuthInstance } from "@/lib/auth/auth";
import {
  getSettings,
  loadSettingsDraft,
  SettingsRevisionConflictError,
} from "@/lib/settings/settings-store";
import { audit, auditSettingsChange, type AuditContext } from "@/lib/audit";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { extendGiftCardsAfterPause, giftCardsPausedSince, giftCardSwitchChange } from "@/lib/gift-cards/gift-card-switch";
import { addTableRowToReceiptTemplates } from "@/lib/invoice-templates/receipt-table-row";
import { runTransaction } from "@/lib/pg/transaction";
import { bumpAllBranchChanges } from "@/lib/restaurant/notify";
import { assertNoOpenTabsToSwitchOff, switchesRestaurantOff } from "@/lib/restaurant/restaurant-switch";
import { setRateLimitSettingsFromSecurity } from "@/lib/api/rate-limit-config";
import { resolveSmsSender, resolveSmtpConfig } from "@/lib/settings/credentials";
import { getSmtpConfigurationFingerprint } from "@/lib/email/smtp-verification";
import { sanitizeSettings, sanitizeSettingsFor } from "@/lib/settings/sanitize-settings";
import { invalidateSettingsCache } from "@/lib/cache-invalidation";
import { isPlainObject } from "@/lib/utils";
import {
  applyCredentialUpdateMarkers,
  applySectionAllowList,
  type SettingsSectionKey,
} from "@/lib/settings/section-registry";
import { assertSectionVersions, settingsConflictError } from "@/lib/settings/section-versions";
import { validateSection } from "@/lib/settings/section-validation";
import { pointsExpirySwitchChange } from "@/lib/settings/sections/loyalty";
import { restaurantSwitchedOn } from "@/lib/settings/sections/restaurant";
import { assertAccountingMapping, assertBooksSettingsChange } from "@/lib/accounting/accounting-settings";

/**
 * The settings row, read and written a section at a time for the settings
 * API (app/api/settings/route.ts). The route decides which sections a request
 * writes and whether the caller may; this reads, checks, saves, audits, and
 * answers with what the caller may see.
 */

function toPlainRecord(value: unknown): Record<string, unknown> {
  if (isPlainObject(value)) return value;

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const maybeDoc = value as { toObject?: () => unknown };
    if (typeof maybeDoc.toObject === "function") {
      const obj = maybeDoc.toObject();
      return isPlainObject(obj) ? obj : {};
    }
    try {
      const obj = JSON.parse(JSON.stringify(value)) as unknown;
      return isPlainObject(obj) ? obj : {};
    } catch {
      return {};
    }
  }

  return {};
}

/**
 * A section's data as dot-path writes, so a save touches only the keys it
 * sent and never replaces a sibling block it did not mention.
 */
function flattenToDotPaths(
  basePath: string,
  value: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  const walk = (prefix: string, current: unknown) => {
    if (isPlainObject(current)) {
      for (const [k, v] of Object.entries(current)) {
        walk(`${prefix}.${k}`, v);
      }
      return;
    }
    out[prefix] = current;
  };

  for (const [k, v] of Object.entries(value)) {
    walk(`${basePath}.${k}`, v);
  }

  return out;
}

/** The settings as GET /api/settings answers them: no secrets, only the sections the permissions open. */
export async function readSettingsFor(permissions: readonly string[]): Promise<Record<string, unknown>> {
  const settings = await getSettings();
  return sanitizeSettingsFor(settings, permissions);
}

/**
 * Writes each section of `writes` (already allowed for the caller) through
 * its allow-list, its validator and the credential markers, only while each
 * still holds the save count read here; `expectedVersions` without `force`
 * refuses a section someone else changed since the form loaded it (409).
 * Answers with the saved settings as `readSettingsFor` would.
 */
export async function saveSettingsSections(params: {
  writes: ReadonlyArray<readonly [SettingsSectionKey, unknown]>;
  expectedVersions?: Record<string, string>;
  force?: boolean;
  userId: string;
  permissions: readonly string[];
  auditContext: AuditContext;
}): Promise<Record<string, unknown>> {
  const { writes, expectedVersions, force, auditContext } = params;

  // Read past the request's memo, creating the row on a brand-new business:
  // two people saving different sections there must not each make their own.
  const settings = await loadSettingsDraft();
  // Each section this request writes is written only while it still holds
  // the save count read here. The fingerprints below compare what the form
  // loaded with this read; this closes the moment between that check and
  // the save, when two saves of one section could both pass it and the
  // second silently undo the first. A save of another section, or a write
  // outside this API (the email test's proof), does not stand in the way.
  const expectRevisions: Record<string, number | null> = {};
  for (const [key] of writes) expectRevisions[key] = settings.data.sectionRevisions?.[key] ?? null;

  // Stale-copy guard: the form vouches for the fingerprints it loaded; a
  // section someone else changed since then is not overwritten unnoticed.
  if (!force && expectedVersions) {
    const current = sanitizeSettings(settings.data)._meta as {
      sectionVersions?: Record<string, string>;
    };
    assertSectionVersions(current.sectionVersions ?? {}, expectedVersions);
  }

  // Capture before state for audit logging
  const beforeSettings = settings.toObject();

  // Settings → Restaurant is a restaurant-type shop's alone (restaurant, cafe, quick service, catering).
  if (writes.some(([key]) => key === "restaurant") && !(await hasFeature("restaurant"))) throw new AuthorizationError(featureUnavailableMessage("restaurant"));

  for (const [key, rawValue] of writes) {
    const sectionData = applySectionAllowList(key, rawValue);
    const stored = beforeSettings as {
      general?: { defaultCurrency?: string; timezone?: string; storePhone?: string };
      appearance?: { primaryColor?: string };
      sms?: { defaultCountry?: string };
    };
    validateSection(key, sectionData, {
      currentCurrency: stored.general?.defaultCurrency,
      currentTimezone: stored.general?.timezone,
      currentPhone: stored.general?.storePhone,
      currentPrimaryColor: stored.appearance?.primaryColor,
      phoneCountry: stored.sms?.defaultCountry,
    });
    applyCredentialUpdateMarkers(key, sectionData);
    const updates = flattenToDotPaths(key, sectionData);
    for (const [path, value] of Object.entries(updates)) {
      settings.set(path, value);
    }
  }

  const written = new Set(writes.map(([key]) => key));

  // G1: the accounts Settings → Accounting names must exist, be active and be of the right kind.
  if (written.has("accounting")) {
    await assertAccountingMapping(settings.toObject().accounting);
  }
  // G1: the books are kept in one currency and dated in one time zone: once they depend on them, they stay.
  if (written.has("general")) {
    await assertBooksSettingsChange(beforeSettings.general, settings.toObject().general);
  }
  // O4 (docs/port-v1.1/ui-spec.md 11): the restaurant is not switched off while orders are open on the floor. They are
  // counted in the save's own transaction, behind a lock an order being opened respects (below).
  const restaurantGoesOff = written.has("restaurant") && switchesRestaurantOff(beforeSettings.restaurant, settings.toObject().restaurant);

  // Switched on without a login, email would fail on its first message.
  if (written.has("email") && settings.data.email?.enabled && !resolveSmtpConfig(settings.data)) {
    throw new ValidationError(
      "SMTP username and password are required. Enter a password or configure SMTP_USER and SMTP_PASS.",
    );
  }
  if (written.has("sms") && settings.data.sms?.enabled && !resolveSmsSender(settings.data)) {
    throw new ValidationError(
      settings.data.sms?.provider === "http"
        ? "To turn SMS on through another provider, enter the gateway's https address and its message template."
        : "To turn SMS on, enter the Twilio Account SID and Auth Token (or set TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN) and a Messaging Service SID or From number.",
    );
  }

  // 2026-10-27: Settings → Gift cards → Gift cards. Off remembers when; on
  // gives every card the days it was off, in the save's own transaction.
  const giftCardSwitch = written.has("giftCards") ? giftCardSwitchChange(beforeSettings.giftCards, settings.data.giftCards) : null;
  const giftCardsPaused = giftCardSwitch === "on" ? giftCardsPausedSince(beforeSettings.giftCards) : null;
  if (giftCardSwitch === "off") settings.set("giftCards.pausedSince", new Date());
  if (giftCardSwitch === "on") settings.set("giftCards.pausedSince", undefined);

  // CRM 2 P31: Settings → Loyalty → points expiry. On remembers the day, so
  // nobody's points are counted as idle from before it; off forgets it.
  const pointsExpirySwitch = written.has("loyalty") ? pointsExpirySwitchChange(beforeSettings.loyalty, settings.data.loyalty) : null;
  if (pointsExpirySwitch === "on") settings.set("loyalty.pointsExpirySince", new Date());
  if (pointsExpirySwitch === "off") settings.set("loyalty.pointsExpirySince", undefined);

  // A changed mail server is an untested one: the proof goes with it.
  const beforeFingerprint = getSmtpConfigurationFingerprint(beforeSettings);
  const currentFingerprint = getSmtpConfigurationFingerprint(settings.data);
  if (written.has("email") && beforeFingerprint !== currentFingerprint) {
    settings.set("security.smtpVerifiedAt", undefined);
    settings.set("security.smtpVerificationFingerprint", undefined);
  }

  const saveOptions = {
    expectRevisions,
    bumpRevisions: writes.map(([key]) => key),
    updatedBy: params.userId,
  };
  let giftCardsResumed: { cards: number; days: number } | null = null;
  // Settings → Restaurant (Late after, the accept step, the courses) is read by the kitchen display and the tills: the save
  // moves every branch's change counter in its own transaction, so the screens read it again on their next poll.
  const tellScreens = written.has("restaurant");
  // v1.1 (W5-T2): Settings → Restaurant → Restaurant switched on. A restaurant's receipts name the sale's table, so every
  // saved receipt template gains the table's row and its room, in the save's own transaction. Not on the upgrade and not
  // while the switch stays off: a retail business's receipts are never touched (docs/port-v1.1/PLAN.md A-30).
  const restaurantTurnedOn =
    written.has("restaurant") && !restaurantSwitchedOn(beforeSettings.restaurant) && restaurantSwitchedOn(settings.data.restaurant);
  let receiptsGivenTheTable: string[] = [];
  try {
    if (giftCardsPaused || tellScreens) {
      ({ giftCardsResumed, receiptsGivenTheTable } = await runTransaction(
        "settings.save",
        async (tx) => {
          if (restaurantGoesOff) await assertNoOpenTabsToSwitchOff(tx);
          await settings.save({ ...saveOptions, tx });
          if (tellScreens) await bumpAllBranchChanges(tx, new Date());
          return {
            receiptsGivenTheTable: restaurantTurnedOn ? await addTableRowToReceiptTemplates(tx) : [],
            giftCardsResumed: giftCardsPaused
              ? await extendGiftCardsAfterPause({
                  pausedSince: giftCardsPaused,
                  now: new Date(),
                  timeZone: resolveTimeZone(settings.data.general?.timezone),
                  tx,
                })
              : null,
          };
        },
        // The count of open orders must see what committed while this save waited for its lock.
        restaurantGoesOff ? { isolationLevel: "read committed" } : {},
      ));
    } else {
      await settings.save(saveOptions);
    }
  } catch (error) {
    if (error instanceof SettingsRevisionConflictError) throw settingsConflictError(writes[0]![0]);
    throw error;
  }

  invalidateSettingsCache();

  // Audit log the settings change
  const sectionToAudit = writes.length === 1 ? writes[0]![0] : "multiple";
  const beforeObj = beforeSettings as unknown as Record<string, unknown>;
  const afterObj = settings.toObject() as unknown as Record<string, unknown>;
  const beforeSection =
    sectionToAudit === "multiple" ? beforeObj : toPlainRecord(beforeObj[sectionToAudit]);
  const afterSection =
    sectionToAudit === "multiple" ? afterObj : toPlainRecord(afterObj[sectionToAudit]);
  await auditSettingsChange(auditContext, sectionToAudit, beforeSection, afterSection);
  if (giftCardsResumed && giftCardsResumed.cards > 0) {
    const { cards, days } = giftCardsResumed;
    await audit(auditContext, {
      action: "UPDATE",
      resource: "giftCard",
      changes: {
        summary: `Gift cards switched back on after ${days} ${days === 1 ? "day" : "days"} off: ${cards} ${cards === 1 ? "card lasts" : "cards last"} ${days} ${days === 1 ? "day" : "days"} longer`,
      },
      metadata: { cards, days },
    });
  }
  if (receiptsGivenTheTable.length > 0) {
    const count = receiptsGivenTheTable.length;
    await audit(auditContext, {
      action: "UPDATE",
      resource: "invoiceTemplate",
      changes: {
        summary: `Restaurant switched on: ${count} receipt ${count === 1 ? "template now lists" : "templates now list"} the table`,
      },
      metadata: { templates: receiptsGivenTheTable },
    });
  }

  // The session length, password rules and rate limits are read into the
  // auth instance and the limiter once; a security save refreshes them.
  if (written.has("security")) {
    setRateLimitSettingsFromSecurity(settings.data.security);
    await reloadAuthInstance();
  }

  return sanitizeSettingsFor(settings.data, params.permissions);
}
