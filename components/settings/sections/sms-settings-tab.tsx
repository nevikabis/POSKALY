"use client";

import { useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Send } from "@/components/icons/i/send";
import type { LucideIcon } from "@/components/icons/types";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { SecretInput } from "@/components/settings/fields/secret-input";
import { EnvSourceHint } from "@/components/settings/fields/env-source-hint";
import { Segmented } from "@/components/settings/fields/segmented";
import {
  SettingList,
  SettingRow,
  SettingSwitchItem,
  SETTING_WARNING,
} from "@/components/settings/fields/setting-row";
import { useCredentialMeta } from "@/components/settings/fields/use-credential-meta";
import { isSmsConfigured } from "@/components/settings/settings-sections";
import type { Settings } from "@/components/settings/types";
import type { SmsTestResult } from "@/components/settings/use-settings";
import {
  isAlphanumericSender,
  isMessagingServiceSid,
  isTwilioAccountSid,
  isValidSmsSender,
} from "@/lib/sms/sms-format";
import { cn } from "@/lib/utils";
import { useAppSettings } from "@/providers/app-settings-provider";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";
import { DeliveryLogLink } from "@/components/settings/delivery-logs/delivery-log-link";
import { BANGLADESH_SMS_GATEWAY } from "@/lib/sms/sms-gateway-presets";

const linkClass = "text-action-ink font-medium hover:underline";
type Twilio = NonNullable<Settings["sms"]["twilio"]>;
type SmsEnv = { accountSid?: boolean; authToken?: boolean; messagingServiceSid?: boolean; fromNumber?: boolean };
type SenderMode = "service" | "number";

/**
 * Settings → SMS (Twilio): the switch, the Twilio account texts go out
 * through, and how a text reads. The outbox's log and which events text
 * land with the notifications core.
 *
 * With SMS off the page is its header. The sender is one choice and one
 * field: a Messaging Service SID and a From number used to sit side by side
 * as if both were needed, while a saved service quietly won over any number.
 * A test answers on the page, with Twilio's reason when it refuses.
 */
export function SmsSettingsTab(props: {
  settings: Settings;
  /** The copy last saved: what Twilio is set up with right now. */
  savedSettings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  isTestingSms: boolean;
  testSmsTo: string;
  setTestSmsTo: (value: string) => void;
  updateNestedField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
  onDiscard?: () => void;
  onTestSms: () => Promise<SmsTestResult | undefined>;
}) {
  const t = useTranslations("admin.settings.sms");
  const tSettings = useTranslations("admin.settings");
  const { settings, savedSettings, updateNestedField } = props;
  const sms = settings.sms ?? { enabled: false };
  const twilio: Twilio = sms.twilio ?? {};
  const env: SmsEnv | undefined = settings._meta?.envSources?.sms;
  const credential = useCredentialMeta(settings);
  const enabled = Boolean(sms.enabled);
  const provider: "twilio" | "http" = sms.provider === "http" ? "http" : "twilio";
  // Gym & Club fixes (G27): the Bangladesh SMS gateway is the HTTP gateway set to BulkSMSBD's request (no new stored provider).
  const choice: "twilio" | "bd" | "http" = provider === "twilio" ? "twilio" : (sms.http?.url ?? "").trim() === BANGLADESH_SMS_GATEWAY.url ? "bd" : "http";
  const choose = (next: string) => {
    if (next === "twilio") return updateNestedField("sms.provider", "twilio");
    updateNestedField("sms.provider", "http");
    if (next === "bd") for (const [key, value] of Object.entries(BANGLADESH_SMS_GATEWAY)) updateNestedField(`sms.http.${key}`, value);
  };
  // What the test goes through: the saved copy.
  const ready = isSmsConfigured(savedSettings);
  const envReady = Boolean(
    env?.accountSid && env?.authToken && (env?.messagingServiceSid || env?.fromNumber),
  );

  const sidMeta = credential("sms.twilio.accountSid");
  const tokenMeta = credential("sms.twilio.authToken");
  const [sidTouched, setSidTouched] = useState(false);
  const sid = twilio.accountSid || "";
  const sidInvalid = sidTouched && sid.trim() !== "" && !isTwilioAccountSid(sid);

  const headerNote =
    !enabled && envReady ? <HeaderNote icon={Lock}>{t("offEnvReady")}</HeaderNote> : null;

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={t("title")}
        description={enabled ? t("description") : t("descriptionOff")}
        control={
          <Switch
            className="mt-1"
            checked={enabled}
            aria-label={t("title")}
            onCheckedChange={(on) => updateNestedField("sms.enabled", on)}
          />
        }
      >
        {headerNote}
      </SettingsTabHeader>

      {enabled ? (
        <>
          <Card>
            <CardContent>
              <SettingList>
                <SettingRow
                  inputId="smsProvider"
                  label={<span id="smsProviderLabel">{t("provider")}</span>}
                  hint={t("providerHint")}
                  align="start"
                >
                  <Segmented
                    labelledBy="smsProviderLabel"
                    value={choice}
                    options={[
                      { id: "twilio", label: t("providerTwilio") },
                      { id: "bd", label: t("providerBangladesh") },
                      { id: "http", label: t("providerHttp") },
                    ]}
                    onChange={choose}
                    className="grid-cols-3"
                  />
                </SettingRow>
              </SettingList>
            </CardContent>
          </Card>

          {provider === "http" ? (
            <HttpGatewayCard
              settings={settings}
              updateNestedField={updateNestedField}
              test={
                <TestRow
                  blocked={props.isDirty ? "dirty" : !ready ? "setup" : null}
                  isTesting={props.isTestingSms}
                  to={props.testSmsTo}
                  setTo={props.setTestSmsTo}
                  onTest={() => props.onTestSms()}
                />
              }
            />
          ) : (
          <Card>
            <CardHeader>
              <CardTitle>{t("accountTitle")}</CardTitle>
              <CardDescription>
                {t.rich("accountDescription", {
                  link: (chunks) => (
                    <a
                      href="https://console.twilio.com"
                      target="_blank"
                      rel="noreferrer"
                      className={linkClass}
                    >
                      {chunks}
                    </a>
                  ),
                })}
              </CardDescription>
              {sidMeta.set || tokenMeta.set ? (
                <CardAction>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      // null removes a stored secret on save; Discard brings it back.
                      updateNestedField("sms.twilio.accountSid", null);
                      updateNestedField("sms.twilio.authToken", null);
                    }}
                  >
                    {t("disconnect")}
                  </Button>
                </CardAction>
              ) : null}
            </CardHeader>
            <CardContent>
              <SettingList>
                <SettingRow inputId="twilioAccountSid" label={t("accountSid")} align="start">
                  <div className="w-full space-y-1.5">
                    <SecretInput
                      id="twilioAccountSid"
                      value={sid}
                      onChange={(value) => updateNestedField("sms.twilio.accountSid", value)}
                      onBlur={() => setSidTouched(true)}
                      invalid={sidInvalid}
                      secretSet={sidMeta.set}
                      maskedHint={sidMeta.hint}
                      placeholderWhenUnset="AC…"
                      revealTyped
                    />
                    {sidInvalid ? (
                      <p className="text-destructive text-xs">{t("accountSidInvalid")}</p>
                    ) : null}
                    <EnvSourceHint show={Boolean(env?.accountSid)} />
                  </div>
                </SettingRow>

                <SettingRow
                  inputId="twilioAuthToken"
                  label={t("authToken")}
                  hint={t("authTokenHint")}
                  align="start"
                >
                  <div className="w-full space-y-1.5">
                    <SecretInput
                      id="twilioAuthToken"
                      value={twilio.authToken || ""}
                      onChange={(value) => updateNestedField("sms.twilio.authToken", value)}
                      secretSet={tokenMeta.set}
                      maskedHint={tokenMeta.hint}
                      placeholderWhenUnset={t("authTokenPlaceholder")}
                    />
                    <EnvSourceHint show={Boolean(env?.authToken)} />
                  </div>
                </SettingRow>

                <SenderRow
                  twilio={twilio}
                  env={env}
                  isDirty={props.isDirty}
                  updateNestedField={updateNestedField}
                />

                <TestRow
                  blocked={props.isDirty ? "dirty" : !ready ? "setup" : null}
                  isTesting={props.isTestingSms}
                  to={props.testSmsTo}
                  setTo={props.setTestSmsTo}
                  onTest={() => props.onTestSms()}
                />
              </SettingList>
            </CardContent>
          </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>{t("messagesTitle")}</CardTitle>
            </CardHeader>
            <CardContent>
              <SettingList>
                <SettingRow
                  inputId="smsDefaultCountry"
                  label={t("defaultCountry")}
                  hint={t("defaultCountryHint")}
                  align="start"
                >
                  <Input
                    id="smsDefaultCountry"
                    value={sms.defaultCountry || ""}
                    onChange={(event) =>
                      updateNestedField(
                        "sms.defaultCountry",
                        event.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2),
                      )
                    }
                    placeholder={t("defaultCountryNone")}
                    maxLength={2}
                    autoComplete="off"
                    spellCheck={false}
                    className="w-24 uppercase"
                  />
                </SettingRow>
                <SettingSwitchItem
                  title={t("includeLinks")}
                  description={t("includeLinksHint")}
                  checked={sms.includeLinks !== false}
                  onCheckedChange={(on) => updateNestedField("sms.includeLinks", on)}
                />
                <SettingRow inputId="smsAuthDailyCap" label={t("authDailyCap")} hint={t("authDailyCapHint")} align="start">
                  <Input
                    id="smsAuthDailyCap"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={10000}
                    value={sms.authDailyCap ?? 50}
                    onChange={(event) =>
                      updateNestedField("sms.authDailyCap", Math.max(0, Math.min(10000, Math.floor(Number(event.target.value) || 0))))
                    }
                    className="w-28"
                  />
                </SettingRow>
              </SettingList>
            </CardContent>
          </Card>
        </>
      ) : null}

      {/* The outbox's log: what went out, what the carrier said, and a resend. */}
      <DeliveryLogLink kind="sms" />

      <StickySaveFooter
        label={tSettings("general.save")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={props.onSave}
        onDiscard={props.onDiscard}
      />
    </div>
  );
}

function HeaderNote(props: { icon: LucideIcon; children: ReactNode }) {
  const Icon = props.icon;
  return (
    <p className="text-muted-foreground flex items-start gap-2 text-sm">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{props.children}</span>
    </p>
  );
}

/**
 * Who a text comes from: a Messaging Service (Twilio picks a number for each
 * country), or one number or name. A saved service is used whenever one is
 * set (`sendTwilioMessage`), so choosing a number takes the service out of
 * the form, and choosing the service again before saving puts it back.
 */
/** The business's name as an alphanumeric sender ID: letters and digits, at most 11. */
function senderIdExample(storeName: string) {
  return storeName.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 11) || "MYSHOP";
}

function SenderRow(props: {
  twilio: Twilio;
  env: SmsEnv | undefined;
  isDirty: boolean;
  updateNestedField: (path: string, value: unknown) => void;
}) {
  const t = useTranslations("admin.settings.sms");
  const { storeName } = useAppSettings();
  const { env, updateNestedField } = props;
  const serviceSid = props.twilio.messagingServiceSid || "";
  const fromNumber = props.twilio.fromNumber || "";
  const stored: SenderMode = serviceSid.trim()
    ? "service"
    : fromNumber.trim() || (env?.fromNumber && !env?.messagingServiceSid)
      ? "number"
      : "service";

  const [choice, setChoice] = useState<SenderMode | null>(null);
  const [wasDirty, setWasDirty] = useState(props.isDirty);
  if (wasDirty !== props.isDirty) {
    setWasDirty(props.isDirty);
    // Saved or discarded: the form holds stored values again, and so does this.
    if (!props.isDirty) setChoice(null);
  }
  const mode: SenderMode = serviceSid.trim() ? "service" : (choice ?? stored);
  const parkedServiceSid = useRef("");
  const [touched, setTouched] = useState(false);

  const value = mode === "service" ? serviceSid : fromNumber;
  const invalid =
    touched &&
    value.trim() !== "" &&
    (mode === "service" ? !isMessagingServiceSid(value) : !isValidSmsSender(value));
  const isName = mode === "number" && isAlphanumericSender(fromNumber);

  const pick = (next: SenderMode) => {
    if (next === mode) return;
    setChoice(next);
    setTouched(false);
    if (next === "number" && serviceSid) {
      parkedServiceSid.current = serviceSid;
      updateNestedField("sms.twilio.messagingServiceSid", "");
    }
    if (next === "service" && !serviceSid && parkedServiceSid.current) {
      updateNestedField("sms.twilio.messagingServiceSid", parkedServiceSid.current);
    }
  };

  return (
    <SettingRow
      inputId="twilioSender"
      label={<span id="twilioSenderLabel">{t("sender")}</span>}
      hint={
        <>
          <span className="block">
            {mode === "service" ? t("senderServiceHint") : t("senderNumberHint")}
          </span>
          {isName ? (
            <span className="text-foreground mt-2 flex items-start gap-2">
              <Info aria-hidden className="text-muted-foreground mt-0.5 size-4 shrink-0" />
              <span>{t("senderNameNote")}</span>
            </span>
          ) : null}
        </>
      }
      align="start"
    >
      <div className="w-full space-y-2">
        <Segmented
          labelledBy="twilioSenderLabel"
          value={mode}
          options={[
            { id: "service", label: t("senderService") },
            { id: "number", label: t("senderNumber") },
          ]}
          onChange={pick}
          className="grid-cols-2"
        />
        <Input
          id="twilioSender"
          value={value}
          onChange={(event) =>
            updateNestedField(
              mode === "service" ? "sms.twilio.messagingServiceSid" : "sms.twilio.fromNumber",
              event.target.value,
            )
          }
          onBlur={() => setTouched(true)}
          aria-invalid={invalid || undefined}
          placeholder={mode === "service" ? "MG…" : t("senderNumberPlaceholder", { senderId: senderIdExample(storeName) })}
          autoComplete="off"
          spellCheck={false}
        />
        {invalid ? (
          <p className="text-destructive text-xs">
            {mode === "service" ? t("senderServiceInvalid") : t("senderNumberInvalid")}
          </p>
        ) : null}
        <EnvSourceHint
          show={mode === "service" ? Boolean(env?.messagingServiceSid) : Boolean(env?.fromNumber)}
        />
        {mode === "number" && env?.messagingServiceSid ? (
          <p className={cn("text-xs", SETTING_WARNING)}>{t("senderEnvServiceWins")}</p>
        ) : null}
      </div>
    </SettingRow>
  );
}

const JSON_BODY_EXAMPLE = '{"to": "{{to}}", "from": "{{from}}", "text": "{{body}}"}';
const FORM_BODY_EXAMPLE = "to={{to_digits}}&sender={{from}}&message={{body}}";

/**
 * G8: any SMS service with an HTTP API — the local gateway a business already
 * uses. Templates with {{to}}, {{to_digits}}, {{from}} and {{body}}; the key
 * goes in a header and is stored like every other credential.
 */
function HttpGatewayCard(props: {
  settings: Settings;
  updateNestedField: (path: string, value: unknown) => void;
  test: ReactNode;
}) {
  const t = useTranslations("admin.settings.sms");
  const { updateNestedField } = props;
  const http = props.settings.sms?.http ?? {};
  const credential = useCredentialMeta(props.settings);
  const keyMeta = credential("sms.http.authHeaderValue");
  const method = http.method === "GET" ? "GET" : "POST";
  const encoding = http.encoding === "form" ? "form" : "json";
  const url = http.url || "";
  const urlInvalid = url.trim() !== "" && !/^https:\/\//i.test(url.trim());

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("httpTitle")}</CardTitle>
        <CardDescription>{t("httpDescription")}</CardDescription>
      </CardHeader>
      <CardContent>
        <SettingList>
          <SettingRow inputId="smsHttpUrl" label={t("httpUrl")} hint={t("httpUrlHint")} align="start">
            <div className="w-full space-y-1.5">
              <Input
                id="smsHttpUrl"
                value={url}
                onChange={(event) => updateNestedField("sms.http.url", event.target.value)}
                placeholder="https://api.example-sms.com/send"
                aria-invalid={urlInvalid || undefined}
                autoComplete="off"
                spellCheck={false}
              />
              {urlInvalid ? <p className="text-destructive text-xs">{t("httpUrlInvalid")}</p> : null}
            </div>
          </SettingRow>
          <SettingRow inputId="smsHttpMethod" label={<span id="smsHttpMethodLabel">{t("httpMethod")}</span>} align="start">
            <div className="w-full space-y-2">
              <Segmented
                labelledBy="smsHttpMethodLabel"
                value={method}
                options={[
                  { id: "POST", label: "POST" },
                  { id: "GET", label: "GET" },
                ]}
                onChange={(next) => updateNestedField("sms.http.method", next)}
                className="grid-cols-2"
              />
              {method === "POST" ? (
                <Segmented
                  labelledBy="smsHttpMethodLabel"
                  value={encoding}
                  options={[
                    { id: "json", label: t("httpEncodingJson") },
                    { id: "form", label: t("httpEncodingForm") },
                  ]}
                  onChange={(next) => updateNestedField("sms.http.encoding", next)}
                  className="grid-cols-2"
                />
              ) : null}
            </div>
          </SettingRow>
          <SettingRow inputId="smsHttpHeader" label={t("httpHeaderName")} hint={t("httpHeaderNameHint")} align="start">
            <Input
              id="smsHttpHeader"
              value={http.authHeaderName || ""}
              onChange={(event) => updateNestedField("sms.http.authHeaderName", event.target.value)}
              placeholder="Authorization"
              autoComplete="off"
              spellCheck={false}
            />
          </SettingRow>
          <SettingRow inputId="smsHttpKey" label={t("httpKey")} hint={t("httpKeyHint")} align="start">
            <SecretInput
              id="smsHttpKey"
              value={http.authHeaderValue || ""}
              onChange={(value) => updateNestedField("sms.http.authHeaderValue", value)}
              secretSet={keyMeta.set}
              maskedHint={keyMeta.hint}
              placeholderWhenUnset={t("httpKeyPlaceholder")}
            />
          </SettingRow>
          {method === "POST" ? (
            <SettingRow inputId="smsHttpBody" label={t("httpBody")} hint={t("httpBodyHint")} align="start">
              <Textarea
                id="smsHttpBody"
                rows={4}
                value={http.bodyTemplate || ""}
                onChange={(event) => updateNestedField("sms.http.bodyTemplate", event.target.value)}
                placeholder={encoding === "form" ? FORM_BODY_EXAMPLE : JSON_BODY_EXAMPLE}
                className="font-mono text-xs"
                spellCheck={false}
              />
            </SettingRow>
          ) : null}
          <SettingRow inputId="smsHttpFrom" label={t("httpFrom")} hint={t("httpFromHint")} align="start">
            <Input
              id="smsHttpFrom"
              value={http.from || ""}
              onChange={(event) => updateNestedField("sms.http.from", event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </SettingRow>
          <SettingRow inputId="smsHttpId" label={t("httpMessageIdPath")} hint={t("httpMessageIdPathHint")} align="start">
            <Input
              id="smsHttpId"
              value={http.messageIdPath || ""}
              onChange={(event) => updateNestedField("sms.http.messageIdPath", event.target.value)}
              placeholder="data.id"
              autoComplete="off"
              spellCheck={false}
            />
          </SettingRow>
          {props.test}
        </SettingList>
      </CardContent>
    </Card>
  );
}

/**
 * One real text through the saved settings. It is refused while the form
 * holds an edit (the credentials never reach the browser, so the old ones
 * would be tested), and the button says so up front instead of a toast after.
 */
function TestRow(props: {
  blocked: "dirty" | "setup" | null;
  isTesting: boolean;
  to: string;
  setTo: (value: string) => void;
  onTest: () => Promise<SmsTestResult | undefined>;
}) {
  const t = useTranslations("admin.settings.sms");
  const [result, setResult] = useState<SmsTestResult | null>(null);
  const { blocked } = props;

  return (
    <div>
      <SettingRow
        inputId="smsTestTo"
        label={t("testLabel")}
        hint={
          blocked ? (
            <span className={SETTING_WARNING}>
              {blocked === "dirty" ? t("testSaveFirst") : t("testSetupFirst")}
            </span>
          ) : (
            t("testHint")
          )
        }
        align="start"
      >
        <div className="flex w-full items-center gap-2">
          <Input
            id="smsTestTo"
            type="tel"
            className="min-w-0 flex-1"
            value={props.to}
            onChange={(event) => {
              props.setTo(event.target.value);
              setResult(null);
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={Boolean(blocked) || props.isTesting || !props.to.trim()}
            onClick={async () => setResult((await props.onTest()) ?? null)}
          >
            {props.isTesting ? <Loader2 className="animate-spin" /> : <Send />}
            {t("testButton")}
          </Button>
        </div>
      </SettingRow>
      {result && !blocked ? (
        <p
          role={result.ok ? "status" : "alert"}
          className={cn(
            "flex items-start gap-2 px-4 pb-4 text-sm",
            result.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive",
          )}
        >
          {result.ok ? (
            <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
          ) : (
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          )}
          <span>{result.ok ? t("testSent", { to: result.to || props.to }) : result.message}</span>
        </p>
      ) : null}
    </div>
  );
}
