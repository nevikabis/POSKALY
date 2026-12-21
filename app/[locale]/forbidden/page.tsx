import Link from "@/components/language/link";
import type { Metadata } from "next";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { Lock } from "@/components/icons/i/lock";
import { Mail } from "@/components/icons/i/mail";
import { Home } from "@/components/icons/i/home";
import { LogIn } from "@/components/icons/i/log-in";
import { StatusPageShell } from "@/components/errors/status-page-shell";
import { Button } from "@/components/ui/button";
import { appConfig } from "@/config/app.config";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ cause?: string | string[] }>;
}

export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale });
  const wrongType = (await searchParams).cause === "type";

  return {
    title: t(wrongType ? "errors.businessTypeUnavailable" : "errors.unauthorized"),
    description: t(wrongType ? "errors.businessTypeUnavailableDescription" : "errors.unauthorizedDescription"),
    robots: { index: false, follow: false },
  };
}

export default async function ForbiddenPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale });
  const wrongType = (await searchParams).cause === "type";

  const supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL;

  const homeHref = "/";
  const loginHref = `${appConfig.urls.login}`;

  return (
    <StatusPageShell
      title={t(wrongType ? "errors.businessTypeUnavailable" : "errors.unauthorized")}
      description={t(wrongType ? "errors.businessTypeUnavailableDescription" : "errors.unauthorizedDescription")}
      icon={<Lock className="size-5" />}
      primaryAction={
        <Button asChild className="w-full sm:w-auto">
          <Link href={homeHref}>
            <Home className="size-4" aria-hidden="true" />
            {t("errors.backToHome")}
          </Link>
        </Button>
      }
      secondaryAction={
        wrongType ? undefined : <Button asChild variant="secondary" className="w-full sm:w-auto">
          <Link href={loginHref}>
            <LogIn className="size-4" aria-hidden="true" />
            {t("common.login")}
          </Link>
        </Button>
      }
    >
      {supportEmail && !wrongType ? (
        <div className="rounded-lg border bg-muted/20 p-4">
          <div className="flex items-start gap-3">
            <div
              className="grid size-9 place-items-center rounded-md bg-muted text-foreground"
              aria-hidden="true"
            >
              <Mail className="size-4" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium">
                {t("errors.needAccessTitle")}
              </p>
              <p className="text-sm text-muted-foreground">
                {t("errors.needAccessDescription", {
                  email: supportEmail,
                })}
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </StatusPageShell>
  );
}
