import { getTranslations } from "next-intl/server";
import { Utensils } from "@/components/icons/i/utensils";
import { EmptyState } from "@/components/common/empty-state";
import { PageShell } from "@/components/common/page-shell";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";

/**
 * What every page under `/restaurant` answers while Settings → Restaurant is off (UI spec S3, D-52, D-59): a plain page,
 * not a 404, that says why and, for whoever may switch it on (`settings.restaurant`), the way to the switch. Anyone else
 * is told to ask an owner and gets no button.
 */
export async function RestaurantOff({ canSwitchOn }: { canSwitchOn: boolean }) {
  const t = await getTranslations("restaurant.off");
  return (
    <PageShell data-restaurant-off="">
      <EmptyState
        kind="empty"
        icon={<Utensils />}
        title={t("title")}
        description={canSwitchOn ? t("body") : `${t("body")} ${t("askOwner")}`}
        primary={
          canSwitchOn ? (
            <Button asChild>
              <Link href="/settings/restaurant">{t("openSettings")}</Link>
            </Button>
          ) : undefined
        }
      />
    </PageShell>
  );
}
