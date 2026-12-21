"use client";

import { Suspense, useState, useEffect } from "react";
import Link from "@/components/language/link";
import { useSearchParams } from "next/navigation";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useTranslations } from "next-intl";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { CheckCircle } from "@/components/icons/i/check-circle";
import { XCircle } from "@/components/icons/i/x-circle";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/auth/password-input";
import { PasswordRulesList, usePasswordProblemMessage } from "@/components/auth/password-rules-list";
import {
  checkPasswordRules,
  DEFAULT_PASSWORD_POLICY,
  normalizePasswordPolicy,
  passwordRuleStatus,
  type PasswordPolicy,
} from "@/lib/auth/password-rules";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import * as z from "zod";

// Length and the rest are the store's rules, checked against `policy` in the
// form; the schema only words "missing" and "not the same" in the page's language.
const resetPasswordSchema = (t: (key: string) => string) =>
  z
    .object({
      password: z.string().min(1, t("account.passwordRequired")),
      confirmPassword: z.string().min(1, t("account.passwordRequired")),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: t("profile.passwordsDoNotMatch"),
      path: ["confirmPassword"],
    });

type ResetPasswordInput = z.infer<ReturnType<typeof resetPasswordSchema>>;

function ResetPasswordContent() {
  const t = useTranslations();
  const router = useRouter();
  const searchParams = useSearchParams();
  // Kept from the first render, then taken out of the address bar: the token
  // is a password for the account until it is used, and an address lingers in
  // history and in analytics.
  const [token] = useState(() => searchParams.get("token"));
  useEffect(() => {
    if (!token) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("token");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [token]);

  const [isLoading, setIsLoading] = useState(false);
  const [isValidating, setIsValidating] = useState(true);
  const [isValidToken, setIsValidToken] = useState(false);
  // An invitation sets a first password: "Set your password", not "Reset".
  const [isInvite, setIsInvite] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  // G5: the store's rules, from the link check; the floor until then.
  const [policy, setPolicy] = useState<PasswordPolicy>(DEFAULT_PASSWORD_POLICY);
  const problemMessage = usePasswordProblemMessage();

  const form = useForm<ResetPasswordInput>({
    resolver: zodResolver(resetPasswordSchema(t)),
    defaultValues: {
      password: "",
      confirmPassword: "",
    },
  });
  const typedPassword = form.watch("password");
  const rulesMet = passwordRuleStatus(typedPassword, policy).every((row) => row.met);

  // Validate token on mount
  useEffect(() => {
    async function validateToken() {
      if (!token) {
        setIsValidating(false);
        setIsValidToken(false);
        return;
      }

      try {
        // In the body, not the query string: an address is written to every
        // access log the request passes, and the token opens the account.
        const response = await fetch("/api/auth/reset-password/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const result = await response.json();
        setIsValidToken(Boolean(result.valid));
        setIsInvite(result.purpose === "invite");
        if (result.policy) setPolicy(normalizePasswordPolicy(result.policy));
      } catch {
        setIsValidToken(false);
      } finally {
        setIsValidating(false);
      }
    }

    validateToken();
  }, [token]);

  const onSubmit = async (data: ResetPasswordInput) => {
    if (!token) return;
    // The same rules the server runs, but for the common-password list.
    const ruleProblem = checkPasswordRules(data.password, policy);
    if (ruleProblem) {
      setError(problemMessage(ruleProblem, t("common.error")));
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password: data.password }),
      });

      const result = await response.json();

      if (!response.ok) {
        if (response.status === 429) {
          // Too many tries with one link means the link is spent: show the
          // invalid-link screen and its "Request a new link" button.
          setIsValidToken(false);
        } else {
          setError(problemMessage(result, t("common.error")));
        }
        return;
      }

      setSuccess(true);
      // Redirect to login after 3 seconds
      setTimeout(() => {
        router.push("/login");
      }, 3000);
    } catch {
      setError(t("common.error"));
    } finally {
      setIsLoading(false);
    }
  };

  // Loading state
  if (isValidating) {
    return (
      <Card className="shadow-lg">
        <CardContent className="flex flex-col items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground mb-4" />
          <p className="text-muted-foreground">{t("auth.validatingResetLink")}</p>
        </CardContent>
      </Card>
    );
  }

  // Invalid or missing token
  if (!token || !isValidToken) {
    return (
      <Card className="shadow-lg">
        <CardHeader className="space-y-1 text-center">
          <div className="flex justify-center mb-2">
            <XCircle className="h-12 w-12 text-destructive" />
          </div>
          <CardTitle className="text-2xl font-bold">
            {t("auth.invalidResetLink")}
          </CardTitle>
          <CardDescription>
            {t("auth.invalidResetLinkDescription")}
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex flex-col gap-4">
          <Button className="w-full" asChild>
            <Link href="/forgot-password">
              {t("auth.requestNewLink")}
            </Link>
          </Button>
          <Button variant="link" className="w-full" asChild>
            <Link href="/login">
              <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
              {t("auth.backToLogin")}
            </Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  // Success state
  if (success) {
    return (
      <Card className="shadow-lg">
        <CardHeader className="space-y-1 text-center">
          <div className="flex justify-center mb-2">
            <CheckCircle className="h-12 w-12 text-green-500" />
          </div>
          <CardTitle className="text-2xl font-bold">
            {isInvite ? t("auth.passwordSetSuccess") : t("auth.passwordResetSuccess")}
          </CardTitle>
          <CardDescription>
            {isInvite
              ? t("auth.passwordSetSuccessDescription")
              : t("auth.passwordResetSuccessDescription")}
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button className="w-full" asChild>
            <Link href="/login">
              {t("auth.goToLogin")}
            </Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  return (
    <Card className="shadow-lg">
      <CardHeader className="space-y-1 text-center">
        <CardTitle className="text-2xl font-bold">
          {isInvite ? t("auth.setYourPassword") : t("auth.resetPassword")}
        </CardTitle>
        <CardDescription>
          {isInvite
            ? t("auth.setYourPasswordDescription")
            : t("auth.resetPasswordDescription")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form method="post" onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            {error && (
              <div className="p-3 text-sm text-destructive bg-destructive/10 rounded-md">
                {error}
              </div>
            )}

            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t("auth.newPassword")}
                  </FormLabel>
                  <FormControl>
                    <PasswordInput
                      {...field}
                      autoComplete="new-password"
                      placeholder="••••••••"
                      disabled={isLoading}
                    />
                  </FormControl>
                  <FormMessage />
                  <PasswordRulesList policy={policy} password={typedPassword} />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="confirmPassword"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t("auth.confirmPassword")}
                  </FormLabel>
                  <FormControl>
                    <PasswordInput
                      {...field}
                      autoComplete="new-password"
                      placeholder="••••••••"
                      disabled={isLoading}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Button type="submit" className="w-full" disabled={isLoading || !rulesMet}>
              {isLoading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t("common.loading")}
                </>
              ) : isInvite ? (
                t("auth.setPassword")
              ) : (
                t("auth.resetPassword")
              )}
            </Button>
          </form>
        </Form>
      </CardContent>
      <CardFooter>
        <Button variant="link" className="w-full" asChild>
          <Link href="/login">
            <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
            {t("auth.backToLogin")}
          </Link>
        </Button>
      </CardFooter>
    </Card>
  );
}

function ResetPasswordFallback() {
  const t = useTranslations();
  return (
    <Card className="shadow-lg">
      <CardContent className="flex flex-col items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground mb-4" />
        <p className="text-muted-foreground">{t("common.loading")}</p>
      </CardContent>
    </Card>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<ResetPasswordFallback />}>
      <ResetPasswordContent />
    </Suspense>
  );
}
