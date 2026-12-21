import { getTranslations, setRequestLocale } from "next-intl/server";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { NotificationList } from "@/components/notifications/notification-list";
import { requireOwnAccount } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Every notification of the signed-in person (N1): the bell's drawer shows
 * the newest, "See all" opens this. Everyone has a bell, so every account
 * opens it, whatever its role holds (as the profile page).
 */
export default async function NotificationsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireOwnAccount(locale);
  const t = await getTranslations();
  const text = (key: string, fallback: string) => (t.has(key as never) ? t(key as never) : fallback);
  return (
    <PageShell width="form">
      <PageHeader
        title={text("notifications.title", "Notifications")}
        description={text("notifications.pageLead", "What the app told you about.")}
        info={text("notifications.pageSubtitle", "What the app told you about: stock, orders, bills, dues, registers and background jobs.")}
      />
      <NotificationList />
    </PageShell>
  );
}
