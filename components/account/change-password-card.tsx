"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { LockKeyhole } from "@/components/icons/i/lock-keyhole";
import { PasswordInput } from "@/components/auth/password-input";
import {
  PasswordRulesList,
  passwordProblemOf,
  usePasswordProblemMessage,
} from "@/components/auth/password-rules-list";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { WarningBanner } from "@/components/ui/warning-banner";
import {
  DEFAULT_PROFILE_DEMO_MODE,
  type DemoModeState,
} from "@/lib/demo-mode-shared";
import {
  checkPasswordRules,
  DEFAULT_PASSWORD_POLICY,
  passwordRuleStatus,
  type PasswordPolicy,
} from "@/lib/auth/password-rules";

const PASSWORD_FIELD_CLASS =
  "h-11 bg-background/50 transition-colors focus:bg-background";

interface PasswordFormData {
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
}

/**
 * `demoMode` comes from the page's server render (the env flag). The card used
 * to fetch /api/user/profile for it and hold the form disabled until that
 * answered, on every visit to Security.
 */
// i18n-keys: profile.passwordMinLength, profile.passwordsDoNotMatch, profile.changePassword, profile.oldPassword, profile.newPassword, profile.confirmPassword, profile.updatePassword, account.security, auth.confirmPassword, account.passwordRequired
export function ChangePasswordCard({
  demoMode = DEFAULT_PROFILE_DEMO_MODE,
  passwordPolicy = DEFAULT_PASSWORD_POLICY,
  user,
}: {
  demoMode?: DemoModeState;
  /** The store's rules, from the page's server render (G5). */
  passwordPolicy?: PasswordPolicy;
  /** Whose password: refused, and scored low, when built from these (G1, G2). */
  user?: { email?: string | null; name?: string | null };
} = {}) {
  const t = useTranslations();
  const translateWithFallback = (key: string, fallbackKey: string) =>
    typeof t.has !== "function" || t.has(key) ? t(key) : t(fallbackKey);
  const changePasswordLabel = translateWithFallback(
    "profile.changePassword",
    "account.security",
  );
  const oldPasswordLabel = translateWithFallback(
    "profile.oldPassword",
    "auth.password",
  );
  const newPasswordLabel = translateWithFallback(
    "profile.newPassword",
    "auth.password",
  );
  const confirmPasswordLabel = translateWithFallback(
    "profile.confirmPassword",
    "auth.confirmPassword",
  );
  const updatePasswordLabel = translateWithFallback(
    "profile.updatePassword",
    "common.save",
  );
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const problemMessage = usePasswordProblemMessage();
  const isDemoMode = demoMode.enabled;

  const passwordForm = useForm<PasswordFormData>({
    defaultValues: {
      oldPassword: "",
      newPassword: "",
      confirmPassword: "",
    },
  });
  const typedNewPassword = passwordForm.watch("newPassword");
  const rulesMet = passwordRuleStatus(typedNewPassword, passwordPolicy).every((row) => row.met);

  const onPasswordSubmit = async (data: PasswordFormData) => {
    if (isDemoMode) {
      toast.error(demoMode.message);
      return;
    }

    setIsChangingPassword(true);
    try {
      // Sent exactly as typed: sign-in never trims, so trimming here refused
      // a password that ends in a space even though it signs in fine.
      const currentPassword = data.oldPassword;
      const res = await fetch("/api/user/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword:
            currentPassword.length > 0 ? currentPassword : undefined,
          newPassword: data.newPassword,
        }),
      });

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const errors = json?.errors as Record<string, string[]> | undefined;
        if (errors?.currentPassword?.[0]) {
          passwordForm.setError("oldPassword", {
            type: "server",
            message: errors.currentPassword[0],
          });
        }
        // G5: a policy refusal comes with its code, said in the page's language.
        const newPasswordProblem = passwordProblemOf(json)
          ? problemMessage(json, t("account.genericTryAgain"))
          : errors?.newPassword?.[0];
        if (newPasswordProblem) {
          passwordForm.setError("newPassword", {
            type: "server",
            message: newPasswordProblem,
          });
        }
        throw new Error(
          newPasswordProblem ||
            errors?.currentPassword?.[0] ||
            json?.error ||
            json?.message ||
            t("account.genericTryAgain"),
        );
      }

      toast.success(json?.message || t("common.saved"));
      passwordForm.reset();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.error"));
    } finally {
      setIsChangingPassword(false);
    }
  };

  const validationMessage = (key: string) =>
    translateWithFallback(key, "common.error");

  return (
    <Card className="shadow-sm">
      <CardHeader>
        <CardTitle>
          <h2 className="text-lg">{changePasswordLabel}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isDemoMode && (
          <WarningBanner icon={LockKeyhole} className="mb-6">
            {demoMode.message}
          </WarningBanner>
        )}

        <Form {...passwordForm}>
          <form
            onSubmit={passwordForm.handleSubmit(onPasswordSubmit)}
            className="space-y-6"
          >
            <fieldset
              disabled={isDemoMode || isChangingPassword}
              className="space-y-6"
            >
              <FormField
                control={passwordForm.control}
                name="oldPassword"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="font-medium" required>
                      {oldPasswordLabel}
                    </FormLabel>
                    <FormControl>
                      <PasswordInput
                        {...field}
                        autoComplete="current-password"
                        className={PASSWORD_FIELD_CLASS}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={passwordForm.control}
                name="newPassword"
                rules={{
                  required: translateWithFallback(
                    "account.passwordRequired",
                    "common.error",
                  ),
                  // G5: the store's rules, as the server runs them but for
                  // the common-password list, which stays on the server.
                  validate: (value) => {
                    const problem = checkPasswordRules(value, passwordPolicy, user);
                    return problem ? problemMessage(problem, validationMessage("profile.passwordMinLength")) : true;
                  },
                }}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="font-medium" required>
                      {newPasswordLabel}
                    </FormLabel>
                    <FormControl>
                      <PasswordInput
                        {...field}
                        autoComplete="new-password"
                        className={PASSWORD_FIELD_CLASS}
                      />
                    </FormControl>
                    <FormMessage />
                    <PasswordRulesList
                      policy={passwordPolicy}
                      password={typedNewPassword}
                      userInputs={[user?.email, user?.name]}
                    />
                  </FormItem>
                )}
              />

              <FormField
                control={passwordForm.control}
                name="confirmPassword"
                rules={{
                  required: translateWithFallback(
                    "account.passwordRequired",
                    "common.error",
                  ),
                  validate: (value) =>
                    value === passwordForm.getValues("newPassword") ||
                    validationMessage(
                      "profile.passwordsDoNotMatch",
                    ),
                }}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="font-medium" required>
                      {confirmPasswordLabel}
                    </FormLabel>
                    <FormControl>
                      <PasswordInput
                        {...field}
                        autoComplete="new-password"
                        className={PASSWORD_FIELD_CLASS}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <Button
                type="submit"
                disabled={isDemoMode || isChangingPassword || !rulesMet}
                className="h-11 w-full sm:w-auto"
              >
                {isChangingPassword && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                {updatePasswordLabel}
              </Button>
            </fieldset>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
