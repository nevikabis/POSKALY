"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Suspense } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Shield } from "@/components/icons/i/shield";
import { IconTile } from "@/components/common/icon-tile";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AUTH_CARD_CLASS } from "@/components/auth/auth-frame";
import { sanitizeReturnPath } from "@/lib/auth/return-path";
import { useParams, useSearchParams } from "next/navigation";
import {
  DemoCredentialsList,
  LoginFields,
  TwoFactorFields,
  useLoginForm,
  type DemoCredential,
} from "@/components/auth/login-form";

interface LoginPageProps {
  /** Empty unless the deployment runs with DEMO_MODE — see `demoLoginCredentials`. */
  demoCredentials: DemoCredential[];
}

function LoginContent({ demoCredentials }: LoginPageProps) {
  const t = useTranslations();
  const params = useParams();
  const locale = params.locale as string;
  const searchParams = useSearchParams();

  const showDemoCredentials = demoCredentials.length > 0;

  /**
   * `redirect` is this page's own convention, but the page guard links here
   * with `?callbackUrl=`. Both are accepted so a return-to target is never
   * silently dropped. Sanitized to same-origin paths so a crafted link can't
   * bounce a fresh login to an external site.
   */
  const redirectParam = sanitizeReturnPath(
    searchParams.get("redirect") || searchParams.get("callbackUrl"),
  );

  const state = useLoginForm({ locale, redirectTo: redirectParam });

  // 2FA Verification Screen
  if (state.requires2FA) {
    return (
      <Card className={AUTH_CARD_CLASS}>
        <CardHeader className="space-y-1.5 text-center">
          <div className="mb-2 flex justify-center">
            <IconTile icon={<Shield />} size="lg" />
          </div>
          <CardTitle className="text-2xl font-bold tracking-tight">
            {t("auth.twoFactorTitle")}
          </CardTitle>
          <CardDescription>{t("auth.twoFactorDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <TwoFactorFields state={state} error={state.error} />
        </CardContent>
        <CardFooter>
          <Button variant="link" className="w-full" onClick={state.cancel2FA}>
            {t("auth.backToLogin")}
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <div className="w-full max-w-[22rem] lg:max-w-[19.75rem]">
      <h1 className="mb-7 text-center text-[1.72rem] font-bold tracking-tight text-foreground">{t("authFlow.welcomeBack")}</h1>
      <LoginFields state={state} error={state.error} />
      {showDemoCredentials && (
        <>
          <div className="my-5 flex items-center gap-4 px-8 text-[11px] text-muted-foreground" aria-hidden>
            <span className="h-px flex-1 bg-border" />
            {t("authFlow.or")}
            <span className="h-px flex-1 bg-border" />
          </div>
          <section aria-labelledby="login-directly" className="rounded-[1.75rem] bg-[#efefef] dark:bg-muted p-5 pt-6">
            <h2 id="login-directly" className="text-lg font-light tracking-tight text-foreground">{t("authFlow.loginDirectly")}</h2>
            <p className="mt-1 text-[10px] text-muted-foreground">{t("auth.demoCredentialsDescription")}</p>
            <div className="mt-6">
              <DemoCredentialsList state={state} credentials={demoCredentials} />
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function LoginFallback() {
  const t = useTranslations();
  return (
    <Card className={AUTH_CARD_CLASS}>
      <CardContent className="flex flex-col items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground mb-4" />
        <p className="text-muted-foreground">{t("common.loading")}</p>
      </CardContent>
    </Card>
  );
}

export function LoginPageClient(props: LoginPageProps) {
  return (
    <Suspense fallback={<LoginFallback />}>
      <LoginContent {...props} />
    </Suspense>
  );
}
