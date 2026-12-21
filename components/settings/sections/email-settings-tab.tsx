"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { CircleX } from "@/components/icons/i/circle-x";
import { KeyRound } from "@/components/icons/i/key-round";

import { DEFAULT_STORE_NAME } from "@/config/branding.config";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import type { Settings } from "@/components/settings/types";
import type { EmailTestResult } from "@/components/settings/use-settings";
import { credentialMeta } from "@/components/settings/fields/use-credential-meta";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";
import { EmailSetupGuide } from "./email/email-setup-guide";
import { MailServerCard } from "./email/mail-server-card";
import { SenderCard } from "./email/sender-card";
import { StuckEmailsBanner } from "./email/stuck-emails-banner";
import { TestEmailPopover } from "./email/test-email-popover";
import { useEmailQueueHealth } from "./email/use-email-queue";
import { DeliveryLogLink } from "@/components/settings/delivery-logs/delivery-log-link";

/**
 * Settings → Email: the switch, the mail server with its test and setup guide,
 * and the sender recipients see, and the way to the outbox's delivery log
 * (Settings → Email → Delivery log).
 *
 * The page says up front what the server enforces on save: a test proves the
 * saved server, and an edit to it needs a new test.
 */
export function EmailSettingsTab(props: {
  settings: Settings;
  /** The copy last loaded or saved: the test goes by it. */
  savedSettings: Settings;
  isSaving: boolean;
  /** Unsaved edits to the email block (server, sender, switch). */
  isEmailDirty: boolean;
  isTestingEmail: boolean;
  /** The signed-in account's address, offered for the test email. */
  adminEmail: string;
  updateNestedField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
  onDiscard: () => void;
  onTestSmtp: (to: string) => Promise<EmailTestResult | undefined>;
}) {
  const t = useTranslations("admin.settings.email");
  const tSettings = useTranslations("admin.settings");
  const locale = useLocale();
  const { settings, savedSettings } = props;
  const email = settings.email;
  const { health, reload } = useEmailQueueHealth();

  // The test run on this visit. It ends with the next save: a pass or a
  // failure describes the settings as they were.
  const [lastTest, setLastTest] = useState<(EmailTestResult & { for: Settings }) | null>(
    null,
  );
  const test = lastTest?.for === savedSettings ? lastTest : null;

  const enabled = Boolean(email.enabled);
  const env = settings._meta?.envSources?.email;
  const envLogin = Boolean(env?.user && env?.password);
  // Whether the SAVED settings hold a login: the status and the guide go by
  // the saved copy, so typing into the form folds nothing under the cursor.
  const hasLogin =
    Boolean(savedSettings.email.smtp.user?.trim() || env?.user) &&
    Boolean(credentialMeta(savedSettings, "email.smtp.password").set || env?.password);

  // The server's own rule (isEmailDeliveryConfigured) on the saved copy:
  // switched on with a login, or a login in `.env`. Without it nobody can
  // reset a forgotten password from the sign-in page.
  const resetByEmail = savedSettings.email.enabled ? hasLogin : envLogin;

  const saved = savedSettings.security;
  const verifiedAt = test?.ok
    ? (test.verifiedAt ?? new Date().toISOString())
    : test
      ? undefined
      : saved?.smtpVerifiedAt;
  const tested = Boolean(verifiedAt);

  // The newest email failed after these settings passed a test: say so,
  // rather than "Tested" over a password revoked since. A failure before the
  // pass, or with settings never tested, belongs to settings that are gone;
  // "Not tested" asks for the test that tells.
  const lastAttempt = health?.lastAttempt;
  const sendingFails = Boolean(
    lastAttempt &&
      !lastAttempt.ok &&
      verifiedAt &&
      new Date(lastAttempt.at) > new Date(verifiedAt),
  );

  const moment = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(value));

  // What is unfinished in the saved settings opens in the guide: the steps
  // until a test passes, the fixes after one fails. Not edits in progress.
  const guideOpen: Array<"setup" | "fix"> =
    (test && !test.ok) || sendingFails ? ["fix"] : tested && hasLogin ? [] : ["setup"];

  let status: ReactNode;
  if (props.isEmailDirty) {
    status = t("server.saveFirst");
  } else if (test && !test.ok) {
    status = <Failure>{t("server.failed", { error: test.message })}</Failure>;
  } else if (sendingFails && lastAttempt) {
    status = (
      <Failure>
        {t("server.lastFailed", {
          date: moment(lastAttempt.at),
          error: lastAttempt.error ?? "",
        })}
      </Failure>
    );
  } else if (!hasLogin) {
    status = t("server.notSetUp");
  } else if (tested && verifiedAt) {
    status = (
      <span className="flex items-center gap-1.5">
        <CircleCheck aria-hidden className="size-4 shrink-0 text-status-success-ink" />
        {test?.ok ? t("server.testedNow") : t("server.tested", { date: moment(verifiedAt) })}
      </span>
    );
  } else {
    status = (
      <span className="text-status-warning-ink">{t("server.untested")}</span>
    );
  }

  const sendTest = async (to: string) => {
    const result = await props.onTestSmtp(to);
    if (!result) return;
    setLastTest({ ...result, for: savedSettings });
    if (result.ok) toast.success(t("test.sent", { email: to }));
    // The test is the newest email for the status.
    void reload();
  };


  const storeName = settings.general?.storeName?.trim() || DEFAULT_STORE_NAME;

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={t("title")}
        description={
          enabled
            ? t("description")
            : envLogin
              ? t("descriptionOffEnv")
              : t("descriptionOff")
        }
        control={
          <Switch
            className="mt-1"
            checked={enabled}
            aria-label={t("switchLabel")}
            onCheckedChange={(on) => props.updateNestedField("email.enabled", on)}
          />
        }
      />

      <StuckEmailsBanner health={health} onCancelled={() => reload()} />

      {resetByEmail ? null : (
        <p className="text-muted-foreground flex items-start gap-2 rounded-md border p-3 text-sm">
          <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t("passwordResetOff")}
        </p>
      )}

      {enabled ? (
        <>
          <MailServerCard
            settings={settings}
            tested={tested}
            status={status}
            action={
              <TestEmailPopover
                defaultTo={props.adminEmail}
                disabled={props.isEmailDirty || props.isTestingEmail}
                busy={props.isTestingEmail}
                onSend={sendTest}
              />
            }
            guide={
              <EmailSetupGuide
                // Keyed on what is unfinished, so a passing test folds the
                // steps and a failing one opens "If the test fails".
                key={guideOpen.join() || "done"}
                host={email.smtp.host || ""}
                defaultOpen={guideOpen}
              />
            }
            updateField={props.updateNestedField}
          />
          <SenderCard
            settings={settings}
            storeName={storeName}
            updateField={props.updateNestedField}
          />
        </>
      ) : null}

      {/* The outbox's log: what went out, what failed and why, and a resend. */}
      <DeliveryLogLink kind="email" />

      <StickySaveFooter
        label={tSettings("general.save")}
        isSaving={props.isSaving}
        isDirty={props.isEmailDirty}
        onSave={props.onSave}
        onDiscard={props.onDiscard}
      />
    </div>
  );
}

function Failure({ children }: { children: ReactNode }) {
  return (
    <span className="text-destructive flex items-start gap-1.5">
      <CircleX aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}
