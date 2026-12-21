import { setRequestLocale } from "next-intl/server";
import { TemplatesContent } from "@/components/marketing/templates/templates-content";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { isAutomaticTemplateEvent } from "@/lib/marketing/template-catalog";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { smsStoreName } from "@/lib/sms/sms-text";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ event?: string }>;
}

/**
 * Marketing → Templates (docs/CRM_PLAN.md §4.4): the words of the messages
 * posify sends on its own, and the offers. Seeing them is marketing.view;
 * changing one is marketing.manage. `?event=` opens one message's editor (the
 * "Edit the words" link in Settings → Notifications).
 */
export default async function MarketingTemplatesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "marketing.view");
  const [{ event }, settings] = await Promise.all([searchParams, getSettingsLean()]);
  return (
    <TemplatesContent
      canManage={hasPermission(session.user.permissions, "marketing.manage")}
      openEvent={isAutomaticTemplateEvent(event) ? event : null}
      business={{
        name: smsStoreName(settings.general?.storeName),
        phone: settings.general?.storePhone?.trim() || "",
        currency: String(settings.general?.defaultCurrency || "USD").toUpperCase(),
      }}
    />
  );
}
