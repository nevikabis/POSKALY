import { getTranslations } from "next-intl/server";
import { SearchX } from "@/components/icons/i/search-x";
import { Home } from "@/components/icons/i/home";
import Link from "@/components/language/link";
import { StatusPageShell } from "@/components/errors/status-page-shell";
import { Button } from "@/components/ui/button";

/**
 * A page that is not there. PSY-007 (card N): the pin draws this in the kit's `NotFoundView` with a Posmic illustration
 * (`/illustrations/not-found-till.webp`), a binary Posify does not have and does not take from Posmic's branding; the status page's
 * icon tile stands in for the picture, with the same words and the way home.
 */
export default async function NotFound() {
  const t = await getTranslations();
  return (
    <StatusPageShell
      title={t("errors.pageNotFound")}
      description={t("errors.pageNotFoundDescription")}
      icon={<SearchX />}
      primaryAction={
        <Button asChild>
          <Link href="/">
            <Home aria-hidden="true" />
            {t("common.backToHome")}
          </Link>
        </Button>
      }
    />
  );
}
