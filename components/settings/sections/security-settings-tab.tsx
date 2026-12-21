"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { Settings } from "@/components/settings/types";
// The same limits the settings API enforces and each consumer clamps to. Typed
// in by hand, this screen offered a seven-day lockout the storage cut to one and
// a six-character password minimum the policy raised to eight.
import {
  DEFAULT_LOCKOUT_MINUTES,
  DEFAULT_MAX_LOGIN_ATTEMPTS,
  DEFAULT_SESSION_MAX_AGE_DAYS,
  MAX_LOCKOUT_MINUTES,
  MAX_LOGIN_ATTEMPTS,
  MAX_SESSION_MAX_AGE_DAYS,
  MIN_LOCKOUT_MINUTES,
  MIN_LOGIN_ATTEMPTS,
  MIN_SESSION_MAX_AGE_DAYS,
} from "@/lib/security-limits";
import {
  MAX_ALLOWED_PASSWORD_LENGTH,
  MIN_ALLOWED_PASSWORD_LENGTH,
} from "@/lib/auth/password-rules";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * Lift a failed-sign-in lock.
 *
 * The lock expires on its own, but it is keyed per host — so a cashier who
 * mistyped their password at the till cannot escape it by switching browser,
 * and "wait fifteen minutes" is the whole of the support answer without this.
 * Deliberately not part of the section's save: it acts immediately and has
 * nothing to do with the settings draft.
 */
function UnlockAccountRow({
  tSafe,
}: {
  tSafe: (key: string, fallback: string) => string;
}) {
  const [email, setEmail] = useState("");
  const [isUnlocking, setIsUnlocking] = useState(false);

  const unlock = async () => {
    const address = email.trim();
    if (!address) return;
    try {
      setIsUnlocking(true);
      const result = await apiClient.request<{
        cleared: number;
        wasLocked: boolean;
      }>("POST", "/api/security/unlock", { email: address });
      toast.success(
        result.data?.wasLocked === false
          ? tSafe("admin.settings.security.unlock.notLocked",
              "That address was not locked. Nothing to clear.",
            )
          : tSafe("admin.settings.security.unlock.done",
              "Account unlocked. They can sign in again now.",
            ),
      );
      setEmail("");
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : tSafe("admin.settings.security.unlock.failed",
              "Could not unlock that account",
            ),
      );
    } finally {
      setIsUnlocking(false);
    }
  };

  return (
    <div className="space-y-2">
      <Label htmlFor="unlock-email" required>
        {tSafe("admin.settings.security.unlock.label", "Unlock an account")}
      </Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="unlock-email"
          type="text"
          value={email}
          placeholder="owner@example.com"
          autoComplete="off"
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void unlock();
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          onClick={() => void unlock()}
          disabled={isUnlocking || !email.trim()}
          className="sm:w-40"
        >
          {isUnlocking
            ? tSafe("common.loading", "Working…")
            : tSafe("admin.settings.security.unlock.action", "Unlock")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {tSafe("admin.settings.security.unlock.hint",
          "Clears the failed sign-in count for this address on every device it was locked from. Takes effect immediately — no save needed.",
        )}
      </p>
    </div>
  );
}

/**
 * G8: "Forgot password?" also offers a code texted to a number the person
 * verified on their profile. Needs SMS set up and tested; the countries a
 * code may go to keep a flood of requests from running up the bill.
 */
function SmsRecoveryBlock({
  settings,
  updateField,
  tSafe,
}: {
  settings: Settings;
  updateField: (path: string, value: unknown) => void;
  tSafe: (key: string, fallback: string, values?: Record<string, string | number>) => string;
}) {
  const security = settings.security;
  const smsReady = Boolean(settings._meta?.smsReady);
  const [countries, setCountries] = useState((security.smsRecoveryCountries ?? []).join(", "));
  return (
    <div className="space-y-3">
      <Separator />
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-0.5">
          <span className="text-sm font-medium">
            {tSafe("admin.settings.security.smsRecovery.title", "Password reset by text message")}
          </span>
          <p className="text-xs text-muted-foreground">
            {smsReady
              ? tSafe(
                  "admin.settings.security.smsRecovery.hint",
                  "Forgot password? also offers a code by text, to a number the person verified on their profile. The owner can use it only with two-step verification on.",
                )
              : tSafe(
                  "admin.settings.security.smsRecovery.needsSms",
                  "Set up SMS and send a test text first (Settings → SMS).",
                )}
          </p>
        </div>
        <Switch
          checked={Boolean(security.passwordResetBySms)}
          disabled={!smsReady && !security.passwordResetBySms}
          aria-label={tSafe("admin.settings.security.smsRecovery.title", "Password reset by text message")}
          onCheckedChange={(on) => updateField("security.passwordResetBySms", on)}
        />
      </div>
      {security.passwordResetBySms ? (
        <div className="space-y-1.5">
          <Label htmlFor="smsRecoveryCountries">
            {tSafe("admin.settings.security.smsRecovery.countries", "Countries codes may be texted to")}
          </Label>
          <Input
            id="smsRecoveryCountries"
            value={countries}
            placeholder="GB, IE"
            autoComplete="off"
            spellCheck={false}
            className="uppercase"
            onChange={(event) => {
              setCountries(event.target.value);
              updateField(
                "security.smsRecoveryCountries",
                event.target.value
                  .toUpperCase()
                  .split(/[\s,;]+/)
                  .filter((code) => /^[A-Z]{2}$/.test(code)),
              );
            }}
          />
          <p className="text-xs text-muted-foreground">
            {tSafe(
              "admin.settings.security.smsRecovery.countriesHint",
              "Two-letter country codes, separated by commas. Empty: only your business's own country. Premium-rate and other non-mobile numbers are always refused.",
            )}
          </p>
        </div>
      ) : null}
    </div>
  );
}

export function SecuritySettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const t = useTranslations();
  const security = props.settings.security;

  const tSafe = useFallbackTranslator(t);

  const rateLimiting = security.rateLimiting ?? {
    enabled: true,
    ipPreset: "default",
    userPreset: "default",
    authPreset: "default",
  };

  const presetOptions: Array<{ value: string; label: string }> = [
    {
      value: "default",
      label: tSafe("admin.settings.security.rateLimiting.presets.default", "Default"),
    },
    {
      value: "lenient",
      label: tSafe("admin.settings.security.rateLimiting.presets.lenient",
        "Lenient (100/15m)",
      ),
    },
    {
      value: "moderate",
      label: tSafe("admin.settings.security.rateLimiting.presets.moderate",
        "Moderate (20/15m)",
      ),
    },
    {
      value: "strict",
      label: tSafe("admin.settings.security.rateLimiting.presets.strict",
        "Strict (5/15m)",
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("admin.settings.security.title", "Security & Access Control")}
        description={tSafe("admin.settings.security.description",
          "Sessions, sign-in lockout, rate limits, two-factor and password rules",
        )}
      />
      <Card>
        <CardContent className="space-y-4">
        <div className="grid gap-4 md:grid-cols-3">
          <div className="space-y-2">
            <Label>
              {tSafe("admin.settings.security.session.duration", "Session Duration (days)")}
            </Label>
            <NumberInput
              min={MIN_SESSION_MAX_AGE_DAYS}
              max={MAX_SESSION_MAX_AGE_DAYS}
              step={1}
              value={security.sessionMaxAgeDays ?? DEFAULT_SESSION_MAX_AGE_DAYS}
              whenEmpty="keep"
              normalize={Math.trunc}
              onValueChange={(next) => {
                if (next !== undefined) props.updateField("security.sessionMaxAgeDays", next);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label>
              {tSafe("admin.settings.security.session.maxAttempts", "Max Login Attempts")}
            </Label>
            {/* 0 is reachable on purpose — it switches the lockout off, and
                this screen has no other toggle for it. */}
            <NumberInput
              min={MIN_LOGIN_ATTEMPTS}
              max={MAX_LOGIN_ATTEMPTS}
              step={1}
              value={security.maxLoginAttempts ?? DEFAULT_MAX_LOGIN_ATTEMPTS}
              whenEmpty="keep"
              normalize={Math.trunc}
              onValueChange={(next) => {
                if (next !== undefined) props.updateField("security.maxLoginAttempts", next);
              }}
            />
          </div>
          <div className="space-y-2">
            <Label>
              {tSafe("admin.settings.security.session.lockout", "Lockout Duration (min)")}
            </Label>
            <NumberInput
              min={MIN_LOCKOUT_MINUTES}
              max={MAX_LOCKOUT_MINUTES}
              step={1}
              value={security.lockoutDurationMinutes ?? DEFAULT_LOCKOUT_MINUTES}
              whenEmpty="keep"
              normalize={Math.trunc}
              onValueChange={(next) => {
                if (next !== undefined) props.updateField("security.lockoutDurationMinutes", next);
              }}
            />
          </div>
        </div>
        <Separator />
        <UnlockAccountRow tSafe={tSafe} />
        <Separator />
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm">
              {tSafe("admin.settings.security.rateLimiting.enabled",
                "Enable Rate Limiting",
              )}
            </span>
            <Switch
              checked={Boolean(rateLimiting.enabled)}
              onCheckedChange={(v) =>
                props.updateField("security.rateLimiting.enabled", v)
              }
            />
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {(
              [
                ["userPreset", "admin.settings.security.rateLimiting.userPreset", "Signed-in accounts"],
                ["authPreset", "admin.settings.security.rateLimiting.authPreset", "Sign-in"],
                ["ipPreset", "admin.settings.security.rateLimiting.ipPreset", "Signed-out (by address)"],
              ] as const
            ).map(([key, labelKey, fallback]) => (
              <div key={key} className="space-y-2">
                <Label>{tSafe(labelKey, fallback)}</Label>
                <Select
                  value={String(rateLimiting[key] ?? "default")}
                  onValueChange={(v) => props.updateField(`security.rateLimiting.${key}`, v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {presetOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        </div>
        <Separator />
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1">
            <span className="text-sm font-medium">
              {tSafe("admin.settings.security.twoFactor.enable", "Offer two-factor sign-in")}
            </span>
            <p className="text-xs text-muted-foreground">
              {tSafe("admin.settings.security.twoFactor.hint",
                "Accounts can protect their sign-in with an authenticator app from their profile. Nobody is forced to; switching this off hides the option without un-enrolling anyone.",
              )}
            </p>
          </div>
          <Switch
            checked={Boolean(security.twoFactorEnabled)}
            onCheckedChange={(v) => props.updateField("security.twoFactorEnabled", v)}
            aria-label={tSafe("admin.settings.security.twoFactor.enable", "Offer two-factor sign-in")}
          />
        </div>
        <Separator />
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label>
              {tSafe("admin.settings.security.passwordPolicy.minLength",
                "Minimum Password Length",
              )}
            </Label>
            <NumberInput
              min={MIN_ALLOWED_PASSWORD_LENGTH}
              max={MAX_ALLOWED_PASSWORD_LENGTH}
              step={1}
              value={security.minPasswordLength ?? MIN_ALLOWED_PASSWORD_LENGTH}
              whenEmpty="keep"
              normalize={Math.trunc}
              onValueChange={(next) => {
                if (next !== undefined) props.updateField("security.minPasswordLength", next);
              }}
            />
          </div>
        </div>
        <Separator />
        <div className="grid gap-3">
          <div className="flex items-center justify-between">
            <span className="text-sm">
              {tSafe("admin.settings.security.passwordPolicy.uppercase", "Require Uppercase")}
            </span>
            <Switch
              checked={Boolean(security.requireUppercase)}
              onCheckedChange={(v) =>
                props.updateField("security.requireUppercase", v)
              }
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm">
              {tSafe("admin.settings.security.passwordPolicy.lowercase", "Require Lowercase")}
            </span>
            <Switch
              checked={Boolean(security.requireLowercase)}
              onCheckedChange={(v) =>
                props.updateField("security.requireLowercase", v)
              }
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {tSafe("admin.settings.security.passwordPolicy.caseHint",
              "Letters from scripts without upper and lower case, such as Arabic, Chinese or Hindi, count toward both case rules.",
            )}
          </p>
          <div className="flex items-center justify-between">
            <span className="text-sm">
              {tSafe("admin.settings.security.passwordPolicy.numbers", "Require Numbers")}
            </span>
            <Switch
              checked={Boolean(security.requireNumbers)}
              onCheckedChange={(v) =>
                props.updateField("security.requireNumbers", v)
              }
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm">
              {tSafe("admin.settings.security.passwordPolicy.specialChars",
                "Require Special Characters",
              )}
            </span>
            <Switch
              checked={Boolean(security.requireSpecialChars)}
              onCheckedChange={(v) =>
                props.updateField("security.requireSpecialChars", v)
              }
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {tSafe("admin.settings.security.passwordPolicy.alwaysOnHint",
              "Always refused, whatever the switches: common passwords, a person's own name or email address, the store name, and simple patterns like 12345678 or aaaaaaaa.",
            )}
          </p>
        </div>
        <SmsRecoveryBlock settings={props.settings} updateField={props.updateField} tSafe={tSafe} />
          <StickySaveFooter
            label={tSafe("admin.settings.security.save", "Save Security Settings")}
            isSaving={props.isSaving}
            isDirty={props.isDirty}
            onSave={props.onSave}
          />
        </CardContent>
      </Card>
    </div>
  );
}
