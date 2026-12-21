"use client";

import { useLocale, useTranslations } from "next-intl";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { TwoFactorEnrollment } from "@/components/account/two-factor-enrollment";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { signOutAndReload } from "@/lib/auth/auth-client";

/**
 * The setup itself: the profile's enrolment flow (password → QR → code →
 * backup codes). Once the backup codes are put away the app opens as a new
 * document, so every page reads the session that now has two-step on.
 */
export function TwoFactorSetupClient({ email, home }: { email: string; home: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();

  return (
    <Card>
      <CardHeader className="space-y-2 text-center">
        <div className="bg-primary/10 text-primary mx-auto flex h-12 w-12 items-center justify-center rounded-full">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <CardTitle>{tSafe("auth.twoFactorSetup.title", "Set up two-step verification")}</CardTitle>
        <CardDescription>
          {tSafe(
            "auth.twoFactorSetup.description",
            "Your role requires two-step verification. Set it up with an authenticator app to continue as {email}.",
            { email },
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <TwoFactorEnrollment
          description={tSafe("auth.twoFactorSetup.passwordStep", "Type your password to start.")}
          doneLabel={tSafe("auth.twoFactorSetup.continue", "Continue")}
          onDone={() => window.location.assign(new URL(home, window.location.origin).href)}
        />
        <Button type="button" variant="ghost" className="w-full" onClick={() => void signOutAndReload(locale)}>
          {tSafe("auth.twoFactorSetup.signOut", "Sign out")}
        </Button>
      </CardContent>
    </Card>
  );
}
