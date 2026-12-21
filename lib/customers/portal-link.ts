import "server-only";

import { eq } from "drizzle-orm";
import { appBaseUrl } from "@/lib/app-url";
import { createFeedbackToken, createPortalToken } from "@/lib/customers/portal-token";
import { isValidId } from "@/lib/ids";
import { buildLocalePath, resolveLocaleRouting } from "@/lib/i18n/locale-prefix";
import type { LoadedTemplate } from "@/lib/marketing/templates";
import { db } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * The addresses of the pages a customer opens signed out (docs/CRM_PLAN.md
 * P45, P46), as a message carries them: `{portal_link}` in a receipt, a due
 * reminder or a points notice, and `{feedback_link}` in the ask for feedback.
 *
 * A link opens in the customer's own language (P5) when the business serves
 * it, else in the business's: the language is the path's prefix, as every
 * other page's.
 */

type SettingsLike = Pick<ISettingsData, "general">;

/** The page's address for a reader of `language`; the business's own language has no prefix. */
function pageUrl(settings: SettingsLike, language: string | null | undefined, path: string): string {
  const routing = resolveLocaleRouting(settings.general);
  const locale = routing.enabled.find((code) => code === language) ?? routing.storeDefault;
  return `${appBaseUrl()}${buildLocalePath(locale, path, routing.storeDefault)}`;
}

/** Whether the owner's words for a message use a blank (`{portal_link}`) anywhere. */
export function templateUses(template: LoadedTemplate | null | undefined, field: string): boolean {
  if (!template) return false;
  return JSON.stringify(template.content ?? {}).includes(`{${field}}`);
}

/**
 * A fresh link to the customer's own page, or "" when none can be made (no
 * such customer, no secret to seal it): a blank never stays in the words.
 */
export async function portalLinkFor(customerId: string | null | undefined, settings: SettingsLike, now = new Date()): Promise<string> {
  if (!customerId || !isValidId(customerId)) return "";
  try {
    const [row] = await db
      .select({ version: customers.portalTokenVersion, language: customers.language })
      .from(customers)
      .where(eq(customers._id, customerId.toLowerCase()))
      .limit(1);
    if (!row) return "";
    const token = createPortalToken({ customerId, version: row.version }, now);
    return token ? pageUrl(settings, row.language, `/c/${token}`) : "";
  } catch (error) {
    // A message must still go, without the link.
    console.error(`the page link for customer ${customerId} could not be made:`, error);
    return "";
  }
}

/**
 * `{portal_link}`'s value for a message whose template is `template`: the link
 * when the owner's words use it, else "" without reading anything (today's
 * words never name it).
 */
export async function portalLinkValue(
  template: LoadedTemplate | null | undefined,
  customerId: string | null | undefined,
  settings: SettingsLike,
): Promise<{ portal_link: string }> {
  return { portal_link: templateUses(template, "portal_link") ? await portalLinkFor(customerId, settings) : "" };
}

/** The feedback page's link for a sale, in the reader's language; "" when none can be made. */
export function feedbackLinkFor(saleId: string, language: string | null | undefined, settings: SettingsLike, now = new Date()): string {
  const token = createFeedbackToken(saleId, now);
  return token ? pageUrl(settings, language, `/f/${token}`) : "";
}
