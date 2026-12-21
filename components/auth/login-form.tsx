"use client";

import Link from "@/components/language/link";
import { useState, type ComponentType } from "react";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useForm } from "react-hook-form";
import { useTranslations } from "next-intl";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { User } from "@/components/icons/i/user";
import { Star } from "@/components/icons/filled/star";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { CreditCard } from "@/components/icons/filled/credit-card";
import { Utensils } from "@/components/icons/i/utensils";

import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/auth/password-input";
import { Button } from "@/components/ui/button";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { authClient, signIn } from "@/lib/auth/auth-client";
import { LoginSchema, type LoginInput } from "@/lib/validations/auth";
import {
  describeAuthError,
  type AuthErrorPayload,
  type FormatInstant,
  type Translate,
} from "@/lib/auth/auth-error-message";

/**
 * Sign-in, minus any chrome. The /login page wraps these in its card layout,
 * so the flow — email and password, the two-factor step, the demo quick-login,
 * and the landing afterwards — is written once here.
 */

/**
 * One row of the demo quick-login card. The list itself comes from the server
 * (`demoLoginCredentials`), and only on a DEMO_MODE deployment: imported here,
 * it would sit in every visitor's JavaScript — a working login on any
 * deployment seeded with the demo accounts, demo mode or not.
 */
export interface DemoCredential {
  role: string;
  label: string;
  email: string;
  password: string;
}

interface UseLoginFormOptions {
  locale: string;
  /**
   * Sanitized same-origin path to return to once signed in. Null — the default
   * — lands on the dashboard.
   */
  redirectTo?: string | null;
  /** Runs before each attempt, so a host can clear banners it owns. */
  onAttempt?: () => void;
  /** Runs once auth succeeds, just before the route change. */
  onSuccess?: () => void;
}

export function useLoginForm({
  locale,
  redirectTo = null,
  onAttempt,
  onSuccess,
}: UseLoginFormOptions) {
  const t = useTranslations();
  const router = useRouter();
  // Roles review 12: "you can sign in from Monday 09:00", in the page's language.
  const formatInstant: FormatInstant = (iso, timeZone) =>
    new Intl.DateTimeFormat(locale, { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));

  const [isLoading, setIsLoading] = useState(false);
  const [activeDemoRole, setActiveDemoRole] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 2FA state
  const [requires2FA, setRequires2FA] = useState(false);
  const [is2FALoading, setIs2FALoading] = useState(false);
  const [twoFactorCode, setTwoFactorCode] = useState("");
  // The authenticator app's six digits, or one of the backup codes saved when
  // two-step was turned on: the way back in for someone whose phone is gone.
  const [twoFactorMethod, setTwoFactorMethod] = useState<TwoFactorMethod>("totp");
  const [backupCode, setBackupCode] = useState("");
  // Trusting the device skips the second factor here for 30 days, so it is the
  // user's call — on a shared or public machine it must stay off.
  const [trustDevice, setTrustDevice] = useState(false);

  const redirectAfterLogin = () => {
    // A deep return target wins over the home page. Home callbacks never
    // reach here — sanitizeReturnPath drops them so a sign-in with nothing
    // to return to lands on the locale root, which sends the account to its
    // role's home: the dashboard, or the till (cashier dashboard audit G10).
    onSuccess?.();
    router.push(redirectTo ?? `/${locale}`);
    router.refresh();
  };

  const form = useForm<LoginInput>({
    resolver: zodResolver(LoginSchema),
    defaultValues: {
      email: "",
      password: "",
    },
  });

  const onSubmit = async (data: LoginInput) => {
    setIsLoading(true);
    setError(null);
    onAttempt?.();

    try {
      const result = await signIn.email({
        email: data.email,
        password: data.password,
      });

      if (result.error) {
        // The server sends the facts; the sentence is built here so it lands in
        // the visitor's own language.
        setError(
          describeAuthError(
            result.error as unknown as AuthErrorPayload,
            t as unknown as Translate,
            formatInstant,
          ),
        );
        return;
      }

      const signInData = result.data as unknown as {
        twoFactorRedirect?: boolean;
      };
      if (signInData?.twoFactorRedirect) {
        setRequires2FA(true);
        return;
      }

      redirectAfterLogin();
    } catch {
      setError(t("common.error"));
    } finally {
      setIsLoading(false);
    }
  };

  const quickLogin = async (credential: DemoCredential) => {
    setActiveDemoRole(credential.role);
    form.setValue("email", credential.email, { shouldDirty: true });
    form.setValue("password", credential.password, { shouldDirty: true });

    try {
      await onSubmit({
        email: credential.email,
        password: credential.password,
      });
    } finally {
      setActiveDemoRole(null);
    }
  };

  const handle2FAVerify = async () => {
    const usingBackup = twoFactorMethod === "backup";
    const code = usingBackup ? normalizeBackupCode(backupCode) : twoFactorCode;
    if (usingBackup ? !isBackupCodeShape(code) : code.length !== 6) return;

    setIs2FALoading(true);
    setError(null);

    try {
      const verifyResult = usingBackup
        ? await authClient.twoFactor.verifyBackupCode({ code, trustDevice })
        : await authClient.twoFactor.verifyTotp({ code, trustDevice });
      if (verifyResult.error) {
        setError(
          // A refusal by a limit (roles review 12 + 14) lands at this step too.
          verifyResult.error.status === 429 || verifyResult.error.status === 403
            ? describeAuthError(
                verifyResult.error as unknown as AuthErrorPayload,
                t as unknown as Translate,
                formatInstant,
              )
            : t(usingBackup ? "auth.errors.invalidBackupCode" : "auth.errors.invalidTwoFactorCode"),
        );
        return;
      }

      redirectAfterLogin();
    } catch {
      setError(t("common.error"));
    } finally {
      setIs2FALoading(false);
    }
  };

  const cancel2FA = () => {
    setRequires2FA(false);
    setTwoFactorCode("");
    setBackupCode("");
    setTwoFactorMethod("totp");
    setError(null);
  };

  const switchTwoFactorMethod = () => {
    setTwoFactorMethod((method) => (method === "totp" ? "backup" : "totp"));
    setError(null);
  };

  return {
    locale,
    redirectTo,
    form,
    error,
    setError,
    isLoading,
    /** Any auth request in flight — every trigger disables on this. */
    busy: isLoading,
    activeDemoRole,
    requires2FA,
    is2FALoading,
    twoFactorCode,
    setTwoFactorCode,
    twoFactorMethod,
    switchTwoFactorMethod,
    backupCode,
    setBackupCode,
    trustDevice,
    setTrustDevice,
    onSubmit,
    quickLogin,
    handle2FAVerify,
    cancel2FA,
  };
}

export type TwoFactorMethod = "totp" | "backup";

/**
 * A backup code as Better Auth issued it: ten letters and digits shown as
 * "AbC12-dE345", matched exactly (case included). People retype them with
 * spaces, or without the dash, so both are put back; the case is left alone.
 */
export function normalizeBackupCode(raw: string): string {
  const compact = raw.replace(/\s+/g, "");
  return /^[A-Za-z0-9]{10}$/.test(compact) ? `${compact.slice(0, 5)}-${compact.slice(5)}` : compact;
}

export function isBackupCodeShape(code: string): boolean {
  return /^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/.test(code);
}

type LoginFormState = ReturnType<typeof useLoginForm>;

/**
 * Email + password + submit. `error` is passed in rather than read off the
 * state so the page can show its own banner in the same place.
 */
export function LoginFields({
  state,
  error,
}: {
  state: LoginFormState;
  error?: string | null;
}) {
  const t = useTranslations();
  const { form, isLoading } = state;

  return (
    <Form {...form}>
      <form method="post" onSubmit={form.handleSubmit(state.onSubmit)} className="space-y-7">
        {error && (
          <div role="alert" className="p-3 text-sm text-destructive bg-destructive/10 rounded-md">
            {error}
          </div>
        )}

        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("auth.email")}</FormLabel>
              <FormControl>
                <div className="relative">
                  <Mail className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  {/* `type="text"`, not `type="email"`: browsers refuse the
                      selection API on email inputs (selectionStart is null,
                      setSelectionRange throws), so React cannot restore the
                      caret after a re-render and any edit in the middle of the
                      address snaps back to the end. inputMode keeps the email
                      keyboard on mobile and LoginSchema still validates the
                      address. */}
                  <Input
                    {...field}
                    type="text"
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="name@example.com"
                    className="ps-10"
                    disabled={isLoading}
                  />
                </div>
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("auth.password")}</FormLabel>
              <FormControl>
                <PasswordInput
                  {...field}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  disabled={isLoading}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="-mt-2 flex items-center justify-start">
          <Link
            href={`/${state.locale}/forgot-password`}
            className="text-[10px] font-semibold text-action-ink hover:underline"
          >
            {t("auth.forgotPassword")}
          </Link>
        </div>

        <Button type="submit" className="mt-1.5 w-full text-sm font-semibold" disabled={isLoading}>
          {isLoading ? (
            <>
              <Loader2 className="me-2 h-4 w-4 animate-spin" />
              {t("common.loading")}
            </>
          ) : (
            t("authFlow.continue")
          )}
        </Button>
      </form>
    </Form>
  );
}

/** The code entry that replaces the form once a 2FA-enrolled account signs in. */
export function TwoFactorFields({
  state,
  error,
}: {
  state: LoginFormState;
  error?: string | null;
}) {
  const t = useTranslations();
  const usingBackup = state.twoFactorMethod === "backup";
  const codeReady = usingBackup
    ? isBackupCodeShape(normalizeBackupCode(state.backupCode))
    : state.twoFactorCode.length === 6;

  return (
    <div className="space-y-4">
      {error && (
        <div role="alert" className="p-3 text-sm text-destructive bg-destructive/10 rounded-md">
          {error}
        </div>
      )}
      {usingBackup ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{t("auth.backupCodeDescription")}</p>
          <Input
            type="text"
            autoComplete="one-time-code"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={16}
            aria-label={t("auth.backupCode")}
            value={state.backupCode}
            onChange={(e) => state.setBackupCode(e.target.value)}
            placeholder="xxxxx-xxxxx"
            className="text-center text-xl tracking-widest font-mono"
            disabled={state.is2FALoading}
          />
        </div>
      ) : (
        <Input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="one-time-code"
          maxLength={6}
          aria-label={t("auth.twoFactorCode")}
          value={state.twoFactorCode}
          onChange={(e) => state.setTwoFactorCode(e.target.value.replace(/\D/g, ""))}
          placeholder="000000"
          className="text-center text-2xl tracking-widest font-mono"
          disabled={state.is2FALoading}
        />
      )}
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        <input
          type="checkbox"
          className="size-4 rounded border-input accent-primary"
          checked={state.trustDevice}
          onChange={(event) => state.setTrustDevice(event.target.checked)}
          disabled={state.is2FALoading}
        />
        {t("auth.trustThisDevice")}
      </label>
      <Button
        className="w-full"
        onClick={state.handle2FAVerify}
        disabled={state.is2FALoading || !codeReady}
      >
        {state.is2FALoading ? (
          <>
            <Loader2 className="me-2 h-4 w-4 animate-spin" />
            {t("common.loading")}
          </>
        ) : (
          t("auth.verify")
        )}
      </Button>
      <Button
        type="button"
        variant="link"
        className="w-full h-auto p-0 text-sm"
        onClick={state.switchTwoFactorMethod}
        disabled={state.is2FALoading}
      >
        {usingBackup ? t("auth.useAuthenticatorCode") : t("auth.useBackupCode")}
      </Button>
    </div>
  );
}

/** Each demo account's icon in the "Login directly" rows; a role without one gets the user icon. */
const DEMO_ROLE_ICONS: Record<string, ComponentType<{ className?: string; filled?: boolean }>> = {
  owner: Star,
  manager: SlidersHorizontal,
  cashier: CreditCard,
  waiter: Utensils,
};

/** The demo account rows: one button each, its role's icon, its name and an arrow. Chrome-free: /login frames them in a card under the form. */
export function DemoCredentialsList({
  state,
  credentials,
}: {
  state: LoginFormState;
  credentials: DemoCredential[];
}) {
  const t = useTranslations();
  return (
    <div className="grid gap-[13px]">
      {credentials.map((item) => {
        const isActive = state.activeDemoRole === item.role;
        const Icon = DEMO_ROLE_ICONS[item.role] ?? User;
        return (
          <button
            key={`${item.role}-${item.email}`}
            type="button"
            disabled={state.busy}
            onClick={() => state.quickLogin(item)}
            aria-label={`${item.label}: ${t("auth.quickLogin")}`}
            className="flex h-[47px] w-full items-center gap-3 rounded-[9px] bg-card px-5 text-start text-[15px] font-medium text-foreground shadow-sm transition-[transform,box-shadow] duration-200 ease-out enabled:hover:-translate-y-1 enabled:hover:shadow-[0_17.53px_26.21px_0_rgba(48,0,85,0.12)] motion-reduce:transition-none motion-reduce:enabled:hover:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Icon filled className="size-5 shrink-0" />
            <span className="flex-1 truncate">{item.label}</span>
            {isActive ? (
              <Loader2 className="size-4 shrink-0 animate-spin" />
            ) : (
              <ChevronRight className="size-4 shrink-0 rtl:rotate-180" />
            )}
          </button>
        );
      })}
    </div>
  );
}
