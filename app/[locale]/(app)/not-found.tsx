import { getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/common/empty-state";
import { HistoryBackLink } from "@/components/common/history-back-link";
import { Home } from "@/components/icons/i/home";
import { SearchX } from "@/components/icons/i/search-x";
import Link from "@/components/language/link";
import { Button, buttonVariants } from "@/components/ui/button";

/**
 * A page that is not there inside the back office: a page's own `notFound()` (a module or feature the business does not
 * have, an id no record has). Drawn inside the shell, so the menu and the header stay and the person goes on from there.
 * It is the same calm frame as the signed-out page (`app/[locale]/not-found.tsx`): the kit's empty state, centred in the
 * content area. The pin shows a Posmic picture beside the words; Posify has none, so the words stand alone.
 */
export default async function AppNotFound() {
  const t = await getTranslations();
  return (
    <div
      data-not-found="inline"
      className="flex min-h-[calc(100svh-var(--dashboard-header-height,4rem)-3rem)] w-full items-center justify-center"
    >
      <h1 className="sr-only">{t("errors.pageNotFound")}</h1>
      <EmptyState
        kind="empty"
        size="sm"
        icon={<SearchX />}
        title={<span aria-hidden="true">{t("errors.pageNotFound")}</span>}
        description={t("errors.pageNotFoundDescription")}
        primary={
          <Button asChild>
            <Link href="/">
              <Home aria-hidden="true" />
              {t("common.backToHome")}
            </Link>
          </Button>
        }
        secondary={<HistoryBackLink label={t("common.back")} fallbackHref="/" className={buttonVariants({ variant: "ghost" })} />}
      />
    </div>
  );
}
