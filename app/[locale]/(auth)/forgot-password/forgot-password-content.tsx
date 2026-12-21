"use client";

import { useState } from "react";
import Link from "@/components/language/link";
import { useTranslations } from "next-intl";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Mail } from "@/components/icons/i/mail";
import { MailX } from "@/components/icons/i/mail-x";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { CheckCircle } from "@/components/icons/i/check-circle";
import { PASSWORD_RESET_EMAIL_UNAVAILABLE } from "@/lib/auth/password-reset-by-email";
import { ForgotPasswordByPhone } from "@/components/auth/forgot-password-phone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

const ForgotPasswordSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
});

type ForgotPasswordInput = z.infer<typeof ForgotPasswordSchema>;

export function ForgotPasswordPageClient({
  passwordResetByEmail,
  passwordResetBySms = false,
  defaultCountry = null,
}: {
  /** Whether the store can email a reset link (Settings → Email), read on the server. */
  passwordResetByEmail: boolean;
  /** G8: whether a code can be texted to a verified number (Settings → Security), read on the server. */
  passwordResetBySms?: boolean;
  /** ISO-2 for a phone number typed without its country code. */
  defaultCountry?: string | null;
}) {
  const t = useTranslations();

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  // Each also set when the server refuses for it: switched off after the
  // page loaded (or, for texts, the day's codes used up).
  const [emailOff, setEmailOff] = useState(!passwordResetByEmail);
  const [smsOff, setSmsOff] = useState(!passwordResetBySms);
  const unavailable = emailOff && smsOff;
  const [method, setMethod] = useState<"email" | "phone">(passwordResetByEmail ? "email" : "phone");
  const shownMethod = emailOff ? "phone" : smsOff ? "email" : method;

  const form = useForm<ForgotPasswordInput>({
    resolver: zodResolver(ForgotPasswordSchema),
    defaultValues: {
      email: "",
    },
  });

  const onSubmit = async (data: ForgotPasswordInput) => {
    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: data.email }),
      });

      const result = await response.json();

      if (!response.ok) {
        if (result.code === PASSWORD_RESET_EMAIL_UNAVAILABLE) {
          setEmailOff(true);
        } else if (response.status === 429) {
          // The server words the wait in this page's language.
          setError(result.message || t("errors.tooManyRequests"));
        } else {
          setError(result.message || t("common.error"));
        }
        return;
      }

      setSuccess(true);
    } catch {
      setError(t("common.error"));
    } finally {
      setIsLoading(false);
    }
  };

  if (unavailable) {
    return (
      <Card className="shadow-lg">
        <CardHeader className="space-y-1 text-center">
          <div className="flex justify-center mb-2">
            <MailX aria-hidden className="h-12 w-12 text-muted-foreground" />
          </div>
          <CardTitle className="text-2xl font-bold">
            {t("auth.forgotPassword")}
          </CardTitle>
          <CardDescription>
            {t("auth.passwordResetByEmailUnavailable")}
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex flex-col gap-4">
          <Button variant="outline" className="w-full" asChild>
            <Link href="/login">
              <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
              {t("auth.backToLogin")}
            </Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (success) {
    return (
      <Card className="shadow-lg">
        <CardHeader className="space-y-1 text-center">
          <div className="flex justify-center mb-2">
            <CheckCircle className="h-12 w-12 text-green-500" />
          </div>
          <CardTitle className="text-2xl font-bold">
            {t("auth.checkYourEmail")}
          </CardTitle>
          <CardDescription>
            {t("auth.passwordResetEmailSent")}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-center text-sm text-muted-foreground">
          <p>
            {t("auth.didntReceiveEmail")}
          </p>
        </CardContent>
        <CardFooter className="flex flex-col gap-4">
          <Button variant="outline" className="w-full" asChild>
            <Link href="/login">
              <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
              {t("auth.backToLogin")}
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
          {t("auth.forgotPassword")}
        </CardTitle>
        <CardDescription>
          {shownMethod === "phone" ? t("auth.phoneReset.description") : t("auth.forgotPasswordDescription")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!emailOff && !smsOff ? (
          <div role="tablist" aria-label={t("auth.phoneReset.howLabel")} className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
            {(["email", "phone"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="tab"
                aria-selected={method === option}
                onClick={() => {
                  setMethod(option);
                  setError(null);
                }}
                className={
                  method === option
                    ? "rounded-md bg-background px-3 py-1.5 text-sm font-medium shadow-sm"
                    : "rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
                }
              >
                {option === "email" ? t("auth.phoneReset.byEmail") : t("auth.phoneReset.byPhone")}
              </button>
            ))}
          </div>
        ) : null}
        {shownMethod === "phone" ? (
          <ForgotPasswordByPhone defaultCountry={defaultCountry} onUnavailable={() => setSmsOff(true)} />
        ) : (
        <Form {...form}>
          <form method="post" onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            {error && (
              <div className="p-3 text-sm text-destructive bg-destructive/10 rounded-md">
                {error}
              </div>
            )}

            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t("auth.email")}
                  </FormLabel>
                  <FormControl>
                    <div className="relative">
                      <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        {...field}
                        type="email"
                        placeholder="name@example.com"
                        className="pl-10"
                        disabled={isLoading}
                      />
                    </div>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Button type="submit" className="w-full" disabled={isLoading}>
              {isLoading ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  {t("common.loading")}
                </>
              ) : (
                t("auth.sendResetLink")
              )}
            </Button>
          </form>
        </Form>
        )}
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
