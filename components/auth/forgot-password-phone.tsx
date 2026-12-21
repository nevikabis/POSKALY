"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "@/components/language/link";
import { useTranslations } from "next-intl";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { CheckCircle } from "@/components/icons/i/check-circle";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Smartphone } from "@/components/icons/i/smartphone";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/auth/password-input";
import { PasswordRulesList, usePasswordProblemMessage } from "@/components/auth/password-rules-list";
import { PASSWORD_RESET_SMS_UNAVAILABLE } from "@/lib/auth/password-reset-by-sms";
import {
  DEFAULT_PASSWORD_POLICY,
  normalizePasswordPolicy,
  passwordRuleStatus,
  type PasswordPolicy,
} from "@/lib/auth/password-rules";

type Step = "number" | "code" | "password" | "done";

/** One a minute, as the server allows. */
const RESEND_AFTER_S = 60;

async function post(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { response, result };
}

/**
 * G8: "Forgot password?" by a code texted to the number the person verified
 * on their profile. The code buys a short-lived reset token, kept in this
 * component only (never in an address), and the new password is set through
 * the same `/api/auth/reset-password` an emailed link uses.
 */
export function ForgotPasswordByPhone({
  defaultCountry,
  onUnavailable,
}: {
  /** ISO-2 for a number typed without its country code: the business's. */
  defaultCountry?: string | null;
  /** The server says codes by text are off (switched off, or today's used up). */
  onUnavailable: () => void;
}) {
  const t = useTranslations();
  const problemMessage = usePasswordProblemMessage();
  const [step, setStep] = useState<Step>("number");
  const [phone, setPhone] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [policy, setPolicy] = useState<PasswordPolicy>(DEFAULT_PASSWORD_POLICY);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((left) => left - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  // Android Chrome reads the code straight out of the text (its last line
  // names this site); elsewhere the field's one-time-code autofill does.
  useEffect(() => {
    if (step !== "code" || typeof window === "undefined" || !("OTPCredential" in window)) return;
    const abort = new AbortController();
    (navigator.credentials as unknown as { get: (o: unknown) => Promise<{ code?: string } | null> })
      .get({ otp: { transport: ["sms"] }, signal: abort.signal })
      .then((otp) => {
        if (otp?.code) setCode(otp.code);
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [step]);

  const requestCode = async (event?: FormEvent) => {
    event?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { response, result } = await post("/api/auth/forgot-password/phone", { phone, country: defaultCountry ?? undefined });
      if (!response.ok) {
        if (result.code === PASSWORD_RESET_SMS_UNAVAILABLE) return onUnavailable();
        if (result.code === "INVALID_PHONE") return setError(t("auth.phoneReset.invalidPhone"));
        return setError(typeof result.message === "string" ? result.message : t("common.error"));
      }
      setSentTo(typeof result.phone === "string" ? result.phone : phone);
      setCode("");
      setResendIn(RESEND_AFTER_S);
      setStep("code");
    } catch {
      setError(t("common.error"));
    } finally {
      setBusy(false);
    }
  };

  const checkCode = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { response, result } = await post("/api/auth/forgot-password/phone/verify", { phone: sentTo, code });
      if (!response.ok || typeof result.token !== "string") {
        if (result.code === PASSWORD_RESET_SMS_UNAVAILABLE) return onUnavailable();
        return setError(
          response.status === 429 && typeof result.message === "string" ? result.message : t("auth.phoneReset.invalidCode"),
        );
      }
      setToken(result.token);
      if (result.policy) setPolicy(normalizePasswordPolicy(result.policy as Parameters<typeof normalizePasswordPolicy>[0]));
      setStep("password");
    } catch {
      setError(t("common.error"));
    } finally {
      setBusy(false);
    }
  };

  const savePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!token) return;
    if (password !== confirm) return setError(t("auth.phoneReset.mismatch"));
    setBusy(true);
    setError(null);
    try {
      const { response, result } = await post("/api/auth/reset-password", { token, password });
      if (!response.ok) {
        // The token is spent or ran out (ten minutes): a 400 without a
        // password rule's code, or too many tries. Start again with a new code.
        if (response.status === 429 || (response.status === 400 && !result.code)) {
          setToken(null);
          setStep("number");
          return setError(t("auth.phoneReset.expired"));
        }
        return setError(problemMessage(result, t("common.error")));
      }
      setToken(null);
      setStep("done");
    } catch {
      setError(t("common.error"));
    } finally {
      setBusy(false);
    }
  };

  const errorBox = error ? (
    <div role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </div>
  ) : null;

  if (step === "done") {
    return (
      <div className="space-y-4 text-center" data-testid="phone-reset-done">
        <CheckCircle aria-hidden className="mx-auto h-12 w-12 text-green-500" />
        <p className="font-semibold">{t("auth.passwordResetSuccess")}</p>
        <p className="text-sm text-muted-foreground">{t("auth.passwordResetSuccessDescription")}</p>
        <Button className="w-full" asChild>
          <Link href="/login">{t("auth.goToLogin")}</Link>
        </Button>
      </div>
    );
  }

  if (step === "password") {
    const rulesMet = passwordRuleStatus(password, policy).every((row) => row.met);
    return (
      <form method="post" onSubmit={savePassword} className="space-y-4" data-testid="phone-reset-password">
        {errorBox}
        <div className="space-y-2">
          <Label htmlFor="phone-reset-new">{t("auth.newPassword")}</Label>
          <PasswordInput
            id="phone-reset-new"
            name="password"
            autoComplete="new-password"
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
          <PasswordRulesList policy={policy} password={password} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="phone-reset-confirm">{t("auth.confirmPassword")}</Label>
          <PasswordInput
            id="phone-reset-confirm"
            name="confirmPassword"
            autoComplete="new-password"
            value={confirm}
            disabled={busy}
            onChange={(event) => setConfirm(event.target.value)}
          />
        </div>
        <Button type="submit" className="w-full" disabled={busy || !rulesMet || !confirm}>
          {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
          {t("auth.resetPassword")}
        </Button>
      </form>
    );
  }

  if (step === "code") {
    return (
      <form method="post" onSubmit={checkCode} className="space-y-4" data-testid="phone-reset-code">
        <p className="text-sm text-muted-foreground">{t("auth.phoneReset.codeSent", { phone: sentTo })}</p>
        {errorBox}
        <div className="space-y-2">
          <Label htmlFor="phone-reset-code-input">{t("auth.phoneReset.codeLabel")}</Label>
          <Input
            id="phone-reset-code-input"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={12}
            value={code}
            disabled={busy}
            onChange={(event) => setCode(event.target.value)}
            placeholder="000000"
            className="text-center font-mono text-2xl tracking-widest"
          />
        </div>
        <Button type="submit" className="w-full" disabled={busy || code.replace(/\s/g, "").length < 6}>
          {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
          {t("auth.phoneReset.verifyCode")}
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <Button
            type="button"
            variant="link"
            className="h-auto p-0"
            disabled={busy}
            onClick={() => {
              setStep("number");
              setError(null);
            }}
          >
            {t("auth.phoneReset.differentNumber")}
          </Button>
          <Button type="button" variant="link" className="h-auto p-0" disabled={busy || resendIn > 0} onClick={() => void requestCode()}>
            {resendIn > 0 ? t("auth.phoneReset.resendIn", { seconds: resendIn }) : t("auth.phoneReset.resend")}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form method="post" onSubmit={requestCode} className="space-y-4" data-testid="phone-reset-number">
      {errorBox}
      <div className="space-y-2">
        <Label htmlFor="phone-reset-number-input">{t("auth.phoneReset.phoneLabel")}</Label>
        <div className="relative">
          <Smartphone aria-hidden className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="phone-reset-number-input"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            disabled={busy}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="+…"
            className="ps-10"
          />
        </div>
        <p className="text-xs text-muted-foreground">{t("auth.phoneReset.phoneHint")}</p>
      </div>
      <Button type="submit" className="w-full" disabled={busy || phone.replace(/\D/g, "").length < 6}>
        {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
        {t("auth.phoneReset.sendCode")}
      </Button>
    </form>
  );
}

/** For the forgot page's footer and tests. */
export function BackToLogin() {
  const t = useTranslations();
  return (
    <Button variant="link" className="w-full" asChild>
      <Link href="/login">
        <ArrowLeft className="me-2 h-4 w-4 rtl:rotate-180" />
        {t("auth.backToLogin")}
      </Link>
    </Button>
  );
}
