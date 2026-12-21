"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MessageSquareText } from "@/components/icons/i/message-square-text";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, ApiClientError, describeApiError } from "@/lib/api/client";

/** G8: the verify route's refusals, in English; `profile.phoneVerify.errors.<code>` words them. */
const VERIFY_ERRORS: Record<string, string> = {
  RECENT_SIGN_IN_REQUIRED: "For your account's safety, sign out and sign in again, then verify within ten minutes.",
  PHONE_COUNTRY_NOT_ALLOWED: "Codes can't be texted to this country. Ask your administrator.",
  PHONE_NOT_MOBILE: "Codes can be texted only to a mobile number.",
  SMS_DAILY_CAP: "No more codes by text today. Try again tomorrow.",
  PHONE_TAKEN: "This number is already the recovery number of another account.",
  INVALID_CODE: "That code is not right, or it has expired. Ask for a new one.",
};

/**
 * The number the person's text notifications go to (N1). Which events go by
 * text is Settings → Notifications; nothing is texted until SMS is set up and
 * its sender verified, whatever is entered here.
 */
export function ProfilePhoneCard({
  phone: initial,
  verified: initialVerified = false,
  recovery = null,
  disabled,
  disabledMessage,
}: {
  phone: string | null;
  /** G8: the saved number is the proved recovery number. */
  verified?: boolean;
  /** G8: present while "Forgot password?" offers a code by text; null hides the proving. */
  recovery?: { ownerNeedsTwoFactor: boolean } | null;
  disabled?: boolean;
  disabledMessage?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [phone, setPhone] = useState(initial ?? "");
  const [saved, setSaved] = useState(initial ?? "");
  const [saving, setSaving] = useState(false);
  const [verified, setVerified] = useState(initialVerified);
  // The code step: open once a code went out to the saved number.
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);

  // A known refusal in the page's language; anything else (a worded wait) as the server put it.
  const verifyError = (error: unknown) => {
    const code = error instanceof ApiClientError ? error.code : undefined;
    if (code && VERIFY_ERRORS[code]) return tSafe(`profile.phoneVerify.errors.${code}`, VERIFY_ERRORS[code]);
    return describeApiError(error, tSafe("profile.phoneVerify.failed", "That did not work. Try again."));
  };

  const sendCode = async () => {
    setVerifying(true);
    try {
      const result = await apiClient.post<{ phone: string }>("/api/profile/phone/verify", {});
      setCodeSentTo(result.phone);
      setCode("");
    } catch (error) {
      toast.error(verifyError(error));
    } finally {
      setVerifying(false);
    }
  };

  const confirmCode = async () => {
    setVerifying(true);
    try {
      await apiClient.post("/api/profile/phone/verify", { code });
      setVerified(true);
      setCodeSentTo(null);
      toast.success(tSafe("profile.phoneVerify.done", "Your number is verified for password recovery"));
    } catch (error) {
      toast.error(verifyError(error));
    } finally {
      setVerifying(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const result = await apiClient.put<{ phone: string | null }>("/api/profile/phone", { phone: phone.trim() || null });
      setPhone(result.phone ?? "");
      // A changed number has to be proved again before it can recover the account.
      if ((result.phone ?? "") !== saved) {
        setVerified(false);
        setCodeSentTo(null);
      }
      setSaved(result.phone ?? "");
      toast.success(tSafe("profile.phoneSaved", "Your number is saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("profile.phoneFailed", "Your number was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="profile-phone">
      <CardHeader>
        <div className="flex items-center gap-3">
          <IconTile icon={<MessageSquareText />} size="sm" />
          <div className="min-w-0">
            <CardTitle className="text-lg">{tSafe("profile.phoneTitle", "Text alerts")}</CardTitle>
            <CardDescription>
              {tSafe("profile.phoneDescription", "The number your notifications go to when they are sent by text.")}
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor="profile-phone">{tSafe("profile.phone", "Mobile number")}</Label>
          <Input
            id="profile-phone"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            dir="ltr"
            value={phone}
            disabled={disabled || saving}
            onChange={(event) => setPhone(event.target.value)}
          />
        </div>
        {disabled && disabledMessage ? <p className="text-sm text-muted-foreground">{disabledMessage}</p> : null}
        <Button type="button" onClick={() => void save()} disabled={disabled || saving || phone.trim() === saved}>
          {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
          {tSafe("profile.phoneSave", "Save number")}
        </Button>
        {recovery && saved ? (
          <div className="space-y-3 border-t pt-4" data-testid="profile-phone-recovery">
            {verified && phone.trim() === saved ? (
              <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
                <ShieldCheck aria-hidden className="h-4 w-4" />
                {tSafe("profile.phoneVerify.verified", "Verified: you can reset your password with a code sent to this number.")}
              </p>
            ) : codeSentTo ? (
              <div className="space-y-2">
                <Label htmlFor="profile-phone-code" required>
                  {tSafe("profile.phoneVerify.codeLabel", "Code sent to {phone}", { phone: codeSentTo })}
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="profile-phone-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={12}
                    value={code}
                    disabled={verifying}
                    onChange={(event) => setCode(event.target.value)}
                    className="w-36 font-mono tracking-widest"
                  />
                  <Button type="button" onClick={() => void confirmCode()} disabled={verifying || code.replace(/\s/g, "").length < 6}>
                    {verifying ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                    {tSafe("profile.phoneVerify.confirm", "Confirm")}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  {tSafe(
                    "profile.phoneVerify.hint",
                    "Verify this number to be able to reset a forgotten password with a code by text.",
                  )}
                </p>
                <Button type="button" variant="outline" onClick={() => void sendCode()} disabled={disabled || verifying || phone.trim() !== saved}>
                  {verifying ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="me-2 h-4 w-4" />}
                  {tSafe("profile.phoneVerify.send", "Verify for password recovery")}
                </Button>
              </div>
            )}
            {recovery.ownerNeedsTwoFactor ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {tSafe(
                  "profile.phoneVerify.ownerTwoFactor",
                  "As the owner, a code by text resets your password only while two-step verification is on.",
                )}
              </p>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
